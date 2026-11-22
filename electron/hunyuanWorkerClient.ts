/**
 * Process-isolated Hunyuan builds.
 *
 * The utility process owns every ONNX session for one job and is killed before the next job
 * starts. That caps the app at one model worker, releases the native arenas after the build, and
 * prevents two windows from loading the 2.6 GB of weights at the same time.
 */
import { app, BrowserWindow, utilityProcess, type UtilityProcess } from "electron";
import os from "node:os";
import path from "node:path";
import type { HunyuanInput } from "./meshGeneratorHunyuan";
import type { NeuralBuild, NeuralProgress } from "./meshGeneratorNeural";
import { decodeImage, type RgbaImage } from "./meshTexture";

type WorkerResult = {
  type: "result";
  glb: Uint8Array;
  baseGlb: Uint8Array;
  size: { x: number; y: number; z: number };
  triangles: number;
  vertices: number;
};

type WorkerMessage =
  | { type: "progress"; progress: NeuralProgress }
  | { type: "error"; message: string }
  | WorkerResult;

type WorkerInput = Omit<HunyuanInput, "image" | "decodedImage"> & {
  image: { bytes: Uint8Array; mimeType: string };
  decodedImage?: RgbaImage;
};

const BUILD_TIMEOUT_MS = 20 * 60 * 1_000;
const SPAWN_TIMEOUT_MS = 20_000;
const PROGRESS_STALL_MS = 5 * 60_000;
const STOP_GRACE_MS = 3_000;

let queue: Promise<unknown> = Promise.resolve();
let active: UtilityProcess | null = null;

function setProcessPriority(pid: number | undefined, priority: number): void {
  if (!pid) return;
  try {
    os.setPriority(pid, priority);
  } catch {
    // Priority control is best effort; a build must still run on platforms that reject it.
  }
}

/**
 * Keeps the local build from freezing the rest of the computer. The model worker always runs
 * below normal priority so a CPU fallback cannot take every core from a foreground app, even
 * while StudioForge still has focus. The focused renderer is raised above normal for the build
 * so its progress and controls stay responsive. Scheduling only: no inference step, thread
 * count, resolution, geometry or texture work is changed by this function.
 */
function applyBuildPriority(): void {
  const focused = BrowserWindow.getAllWindows().some((win) => !win.isDestroyed() && win.isFocused());
  const building = active !== null;
  if (active?.pid) {
    setProcessPriority(active.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  }
  // The main process handles window messages and progress IPC; it also needs to stay responsive
  // while a build saturates the CPU. Only raise the renderer that is actually in front.
  setProcessPriority(
    process.pid,
    building && focused ? os.constants.priority.PRIORITY_ABOVE_NORMAL : os.constants.priority.PRIORITY_NORMAL,
  );
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    setProcessPriority(
      win.webContents.getOSProcessId(),
      building && win.isFocused()
        ? os.constants.priority.PRIORITY_ABOVE_NORMAL
        : os.constants.priority.PRIORITY_NORMAL,
    );
  }
}

app.on("browser-window-focus", applyBuildPriority);
app.on("browser-window-blur", applyBuildPriority);

function isNeuralProgress(value: unknown): value is NeuralProgress {
  if (!value || typeof value !== "object") return false;
  const progress = value as Partial<NeuralProgress>;
  return typeof progress.stage === "string"
    && typeof progress.progress === "number"
    && typeof progress.message === "string";
}

function isWorkerResult(value: unknown): value is WorkerResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<WorkerResult>;
  return result.type === "result"
    && result.glb instanceof Uint8Array
    && result.baseGlb instanceof Uint8Array
    && !!result.size
    && typeof result.size.x === "number"
    && typeof result.size.y === "number"
    && typeof result.size.z === "number"
    && typeof result.triangles === "number"
    && typeof result.vertices === "number";
}

async function runWorker(
  input: HunyuanInput,
  onProgress?: (progress: NeuralProgress) => void,
  signal?: AbortSignal,
): Promise<NeuralBuild> {
  if (signal?.aborted) throw buildAbortError();
  // nativeImage is a main-process API. Decode here and hand the worker a plain RGBA buffer.
  const decodedImage = input.decodedImage ?? await decodeImage(input.image.bytes, 2048);
  if (signal?.aborted) throw buildAbortError();
  if (!decodedImage) throw new Error("Could not read the reference image.");
  return new Promise<NeuralBuild>((resolve, reject) => {
    let child: UtilityProcess;
    try {
      child = utilityProcess.fork(path.join(__dirname, "hunyuanWorker.js"), [], {
        serviceName: "StudioForge Local 3D",
        env: { ...process.env, SF_USER_DATA: app.getPath("userData") },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    active = child;
    let settled = false;
    let stopping = false;
    let result: NeuralBuild | null = null;
    let failure: Error | null = null;
    let diagnostics = "";
    let stopTimer: NodeJS.Timeout | null = null;
    let spawnTimer: NodeJS.Timeout | null = null;
    let progressTimer: NodeJS.Timeout | null = null;
    let lastProgressAt = Date.now();

    const finish = (exitCode?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (stopTimer) clearTimeout(stopTimer);
      if (spawnTimer) clearTimeout(spawnTimer);
      if (progressTimer) clearInterval(progressTimer);
      signal?.removeEventListener("abort", onAbort);
      if (active === child) active = null;
      applyBuildPriority();
      child.removeAllListeners();
      if (result) {
        resolve(result);
        return;
      }
      const suffix = diagnostics.trim() ? ` ${diagnostics.trim().slice(-1_500)}` : "";
      reject(failure ?? new Error(`The local 3D process stopped before it returned a mesh${typeof exitCode === "number" ? ` (exit ${exitCode})` : ""}.${suffix}`));
    };

    const stop = () => {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(timeout);
      let killed = false;
      try {
        killed = child.kill();
      } catch {
        // A process that failed before spawning has nothing left to kill.
      }
      if (!killed) {
        finish();
        return;
      }
      // The exit event normally arrives immediately. Do not leave the next queued build stuck
      // forever if Windows never reports it.
      stopTimer = setTimeout(() => finish(), STOP_GRACE_MS);
    };

    let timeout: NodeJS.Timeout;
    const onAbort = () => {
      if (settled || stopping) return;
      failure = buildAbortError();
      stop();
    };

    timeout = setTimeout(() => {
      failure = new Error("The local 3D build took longer than 20 minutes and was stopped.");
      stop();
    }, BUILD_TIMEOUT_MS);
    spawnTimer = setTimeout(() => {
      if (settled || stopping) return;
      failure = new Error("The local 3D process did not start within 20 seconds. Close other GPU-heavy apps, then try again.");
      stop();
    }, SPAWN_TIMEOUT_MS);
    progressTimer = setInterval(() => {
      if (settled || stopping) return;
      if (Date.now() - lastProgressAt < PROGRESS_STALL_MS) return;
      failure = new Error("The local 3D model stopped reporting progress for 5 minutes and was stopped. Try again; if it repeats, choose Game-ready detail.");
      stop();
    }, 30_000);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();

    const onData = (chunk: Buffer | string) => {
      diagnostics = `${diagnostics}${String(chunk)}`.slice(-4_000);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);

    child.on("message", (message: WorkerMessage) => {
      if (settled) return;
      if (message?.type === "progress" && isNeuralProgress(message.progress)) {
        lastProgressAt = Date.now();
        try {
          onProgress?.(message.progress);
        } catch {
          // A UI/progress callback must not abort a valid local build.
        }
        return;
      }
      if (message?.type === "error" && typeof message.message === "string") {
        failure = new Error(message.message);
        stop();
        return;
      }
      if (isWorkerResult(message)) {
        result = {
          glb: Buffer.from(message.glb),
          baseGlb: Buffer.from(message.baseGlb),
          size: message.size,
          triangles: message.triangles,
          vertices: message.vertices,
        };
        stop();
      }
    });

    child.on("exit", (code) => finish(code));
    child.on("error", (_type, location, report) => {
      diagnostics = `${diagnostics}\n${location}: ${report}`.slice(-4_000);
      if (settled || stopping) return;
      failure = new Error(`The local 3D process failed to start (${location}: ${report}). Try again.`);
      stop();
    });
    child.once("spawn", () => {
      if (spawnTimer) clearTimeout(spawnTimer);
      lastProgressAt = Date.now();
      applyBuildPriority();
      const workerInput: WorkerInput = {
        ...input,
        image: { bytes: input.image.bytes, mimeType: input.image.mimeType },
        decodedImage,
      };
      child.postMessage({ type: "generate", input: workerInput });
    });
  });
}

/**
 * Serializes builds. A second request waits for the first child to exit, so two model workers
 * can never coexist and multiply peak memory.
 */
export function generateHunyuanMeshInWorker(
  input: HunyuanInput,
  onProgress?: (progress: NeuralProgress) => void,
  signal?: AbortSignal,
): Promise<NeuralBuild> {
  if (signal?.aborted) return Promise.reject(buildAbortError());
  const job = queue.then(() => runWorker(input, onProgress, signal));
  queue = job.then(() => undefined, () => undefined);
  // Stop must reject a queued build immediately. Waiting for the previous worker to exit
  // first would leave the chat spinner alive even though the user already stopped.
  if (!signal) return job;
  return new Promise<NeuralBuild>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(buildAbortError());
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    job.then(
      (value) => { cleanup(); resolve(value); },
      (error) => { cleanup(); reject(error); },
    );
  });
}

function buildAbortError(): Error {
  const error = new Error("Build stopped.");
  error.name = "AbortError";
  return error;
}

/** Stops the active build so switching to the fallback engine cannot leave a model process alive. */
export function disposeHunyuanWorker(): void {
  const child = active;
  active = null;
  applyBuildPriority();
  if (!child) return;
  try {
    child.kill();
  } catch {
    // A process that already exited needs no cleanup.
  }
}

app.on("before-quit", () => disposeHunyuanWorker());
