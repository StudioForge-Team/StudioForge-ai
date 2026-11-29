/**
 * Main-process client for the background mesh CPU process.
 *
 * One utility process is reused across builds. The model checkpoint is sent with each shape job,
 * so a newly installed/imported model takes effect immediately; the worker keeps the decoded
 * weights only while the model key is unchanged.
 */
import { app, utilityProcess, type UtilityProcess } from "electron";
import os from "node:os";
import path from "node:path";
import type { OwnModel } from "./ownVoxelModel";
import type { MakerResult } from "./meshMaker";
import type { SurfaceTextureOptions, SurfaceTextureResult } from "./surfaceTexture";
import type { TextureModelOptions, TextureModelResult } from "./textureModel";
import type { MeshCpuRequest, MeshCpuResponse, MeshShapeJob, MeshTextureJob, MeshCpuJob, TextureQaPayload } from "./meshCpuTypes";
import type { AtlasUnwrapOptions, AtlasUnwrapResult } from "./meshAtlas";

type Pending = {
  resolve: (response: MeshCpuResponse & { ok: true }) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const REQUEST_TIMEOUT_MS = 180_000;
const IDLE_SHUTDOWN_MS = 60_000;
const SPAWN_TIMEOUT_MS = 20_000;
/** A second shape process is useful only when it has a core of its own. */
const PARALLEL_SHAPE_MIN_CORES = 4;

let child: UtilityProcess | null = null;
let spawning: Promise<UtilityProcess> | null = null;
let pending = new Map<number, Pending>();
let nextId = 1;
let idleTimer: NodeJS.Timeout | null = null;
let diagnostics = "";
const oneShotWorkers = new Set<UtilityProcess>();

function clearIdle(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
}

function rejectAll(message: string): void {
  for (const entry of pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(message));
  }
  pending = new Map();
}

function scheduleIdle(): void {
  clearIdle();
  if (!child) return;
  idleTimer = setTimeout(() => {
    // Keeping a 4k-bake heap alive after the preview is ready wastes memory. The next build
    // starts this small process again instead.
    disposeMeshCpu();
  }, IDLE_SHUTDOWN_MS);
  idleTimer.unref?.();
}

function onMessage(message: unknown): void {
  if (!message || typeof message !== "object") return;
  const response = message as MeshCpuResponse;
  if (typeof response.id !== "number") return;
  const entry = pending.get(response.id);
  if (!entry) return;
  pending.delete(response.id);
  clearTimeout(entry.timer);
  if (response.ok) entry.resolve(response);
  else entry.reject(new Error(response.message || "The local mesh worker failed."));
  if (!pending.size) scheduleIdle();
}

function spawn(): Promise<UtilityProcess> {
  // Check the in-flight spawn before the child slot: the child is assigned immediately, but it
  // cannot receive messages until its "spawn" event fires.
  if (spawning) return spawning;
  if (child) return Promise.resolve(child);
  const creation = new Promise<UtilityProcess>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout;
    let proc: UtilityProcess;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
    };
    try {
      proc = utilityProcess.fork(path.join(__dirname, "meshCpuWorker.js"), [], {
        serviceName: "StudioForge Model CPU",
        env: process.env,
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    child = proc;
    diagnostics = "";
    proc.stdout?.on("data", (chunk: Buffer | string) => {
      diagnostics = `${diagnostics}${String(chunk)}`.slice(-2_000);
    });
    proc.stderr?.on("data", (chunk: Buffer | string) => {
      diagnostics = `${diagnostics}${String(chunk)}`.slice(-2_000);
    });
    proc.on("message", onMessage);
    proc.on("exit", (code) => {
      const wasCurrent = child === proc;
      if (wasCurrent) child = null;
      clearIdle();
      if (wasCurrent) {
        const suffix = diagnostics.trim() ? ` ${diagnostics.trim().slice(-1_000)}` : "";
        rejectAll(`The local mesh CPU process stopped before it returned a result (exit ${code ?? "unknown"}).${suffix}`);
      }
    });
    proc.on("error", (_type, location, report) => {
      if (child !== proc) return;
      const suffix = `${location ?? "worker"}: ${report ?? "unknown error"}`;
      child = null;
      clearIdle();
      rejectAll(`The local mesh CPU process failed (${suffix}).`);
      try {
        proc.kill();
      } catch {
        // Already gone.
      }
    });
    timer = setTimeout(() => {
      if (settled) return;
      try {
        proc.kill();
      } catch {
        // The process may not have started.
      }
      child = null;
      finish(new Error("The local mesh CPU process did not start. Try again."));
    }, SPAWN_TIMEOUT_MS);
    proc.once("spawn", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(proc);
    });
  });
  spawning = creation;
  // A fork that throws settles inside the executor, before `spawning` was assigned. Clear the
  // rejected promise so a later build retries instead of failing with the first error forever.
  void creation.catch(() => {
    if (spawning === creation) spawning = null;
  });
  return creation;
}

async function send(job: MeshCpuJob): Promise<MeshCpuResponse & { ok: true }> {
  const proc = await spawn();
  clearIdle();
  const id = nextId;
  nextId = (nextId + 1) >>> 0 || 1;
  const request: MeshCpuRequest = { ...job, id } as MeshCpuRequest;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("The local mesh build took longer than 3 minutes and was stopped."));
      // A worker blocked in one build cannot answer later messages. Kill it so the next press
      // starts from a clean process instead of queueing behind the stuck one.
      if (child) {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        child = null;
      }
      rejectAll("The local mesh build was stopped.");
    }, REQUEST_TIMEOUT_MS);
    timer.unref?.();
    pending.set(id, { resolve, reject, timer });
    try {
      proc.postMessage(request);
    } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

type ShapeWorkerOptions = {
  model: OwnModel;
  prompt: string;
  detail: string;
  style: MeshShapeJob["style"];
  silhouette?: ArrayLike<number>;
  imageTint?: [number, number, number] | null;
  textureInput?: ArrayLike<number>;
  hull?: ArrayLike<number>;
  imageInput?: ArrayLike<number>;
  study?: MeshShapeJob["study"];
  variationSeed?: number;
  referencePriority?: boolean;
  shapeSilhouette?: ArrayLike<number>;
  shapeSilhouetteSize?: number;
  preferReferenceShape?: boolean;
  preferPlan?: boolean;
  applyCoarse?: boolean;
  relief?: ArrayLike<number>;
};

function shapeJob(options: ShapeWorkerOptions): MeshShapeJob {
  return {
    type: "shape",
    model: options.model,
    prompt: options.prompt,
    detail: options.detail,
    style: options.style,
    silhouette: options.silhouette,
    imageTint: options.imageTint,
    textureInput: options.textureInput,
    hull: options.hull,
    imageInput: options.imageInput,
    study: options.study,
    variationSeed: options.variationSeed,
    referencePriority: options.referencePriority,
    shapeSilhouette: options.shapeSilhouette,
    shapeSilhouetteSize: options.shapeSilhouetteSize,
    preferReferenceShape: options.preferReferenceShape,
    preferPlan: options.preferPlan,
    applyCoarse: options.applyCoarse,
    relief: options.relief,
  };
}

function shapeResult(response: MeshCpuResponse & { ok: true }): MakerResult {
  if (response.kind !== "shape") throw new Error("The local mesh worker returned the wrong result.");
  return { ...response.result, glb: Buffer.from(response.result.glb) };
}

export async function generateMeshShapeInWorker(options: ShapeWorkerOptions): Promise<MakerResult> {
  return shapeResult(await send(shapeJob(options)));
}

/** A second shape build can run while the first one is still busy. */
export function canRunShapePassesInParallel(): boolean {
  return (os.availableParallelism?.() ?? os.cpus().length) >= PARALLEL_SHAPE_MIN_CORES;
}

/**
 * Runs an independent shape candidate in a short-lived utility process. The draft/revision pairs
 * share no mutable model state and their winners are still compared by the caller, so this only
 * overlaps the two CPU-bound passes; it does not change their inputs or the selection rule.
 */
export async function generateMeshShapeInParallel(options: ShapeWorkerOptions): Promise<MakerResult> {
  if (!canRunShapePassesInParallel()) return generateMeshShapeInWorker(options);
  return new Promise<MakerResult>((resolve, reject) => {
    let proc: UtilityProcess;
    try {
      proc = utilityProcess.fork(path.join(__dirname, "meshCpuWorker.js"), [], {
        serviceName: "StudioForge Model CPU (parallel shape)",
        env: process.env,
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    oneShotWorkers.add(proc);
    let settled = false;
    let spawned = false;
    let spawnTimer: NodeJS.Timeout;
    let requestTimer: NodeJS.Timeout;
    const cleanup = () => {
      clearTimeout(spawnTimer);
      clearTimeout(requestTimer);
      oneShotWorkers.delete(proc);
      try {
        proc.kill();
      } catch {
        // Already gone.
      }
    };
    const finish = (error: Error | null, result?: MakerResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else if (result) resolve(result);
      else reject(new Error("The parallel shape worker returned no result."));
    };
    proc.on("message", (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const response = message as MeshCpuResponse;
      if (response.id !== 0) return;
      if (!response.ok) {
        finish(new Error(response.message || "The parallel shape worker failed."));
        return;
      }
      try {
        finish(null, shapeResult(response));
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
    proc.on("exit", (code) => {
      if (!settled) finish(new Error(`The parallel shape worker stopped before returning a result (exit ${code ?? "unknown"}).`));
    });
    proc.on("error", (_type, location, report) => {
      finish(new Error(`The parallel shape worker failed (${location ?? "worker"}: ${report ?? "unknown error"}).`));
    });
    proc.once("spawn", () => {
      if (settled) return;
      spawned = true;
      clearTimeout(spawnTimer);
      try {
        const job = { ...shapeJob(options), id: 0 };
        proc.postMessage(job);
        requestTimer = setTimeout(() => {
          finish(new Error("The parallel shape build took longer than 3 minutes and was stopped."));
        }, REQUEST_TIMEOUT_MS);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
    spawnTimer = setTimeout(() => {
      if (!spawned) finish(new Error("The parallel shape worker did not start. Try again."));
    }, SPAWN_TIMEOUT_MS);
  });
}

export async function generateMeshSurfaceInWorker(
  glb: Buffer,
  prompt: string,
  options: SurfaceTextureOptions,
): Promise<SurfaceTextureResult> {
  const job: MeshTextureJob = {
    type: "texture",
    glb: new Uint8Array(glb),
    prompt,
    options,
  };
  const response = await send(job);
  if (response.kind !== "texture") throw new Error("The local mesh worker returned the wrong texture result.");
  return { ...response.result, glb: Buffer.from(response.result.glb) };
}

export async function unwrapMeshAtlasInWorker(
  glb: Buffer,
  options: AtlasUnwrapOptions,
): Promise<AtlasUnwrapResult> {
  const response = await send({ type: "atlas", glb: new Uint8Array(glb), options });
  if (response.kind !== "atlas") throw new Error("The local mesh worker returned the wrong atlas result.");
  return { ...response.result, glb: Buffer.from(response.result.glb) };
}

/**
 * The procedural texture map is a per-pixel pass over up to 2048² texels. It used to run in the
 * main process, which froze the window for up to six seconds on a retexture; it now travels to
 * the same worker as the bake.
 */
export async function generateMeshTextureModelInWorker(
  glb: Buffer,
  prompt: string,
  options: TextureModelOptions,
): Promise<TextureModelResult> {
  const response = await send({ type: "textureModel", glb: new Uint8Array(glb), prompt, options });
  if (response.kind !== "textureModel") throw new Error("The local mesh worker returned the wrong texture-model result.");
  return {
    ...response.result,
    glb: Buffer.from(response.result.glb),
    baseGlb: Buffer.from(response.result.baseGlb),
  };
}

/** Reads the finished GLB and its maps in the worker so atlas QA never stalls the window. */
export async function verifyMeshTextureInWorker(glb: Buffer, size = 512): Promise<TextureQaPayload> {
  const response = await send({ type: "verifyTexture", glb: new Uint8Array(glb), size });
  if (response.kind !== "verifyTexture") throw new Error("The local mesh worker returned the wrong texture QA result.");
  return response.result;
}

/** Stops the background process. Pending builds reject rather than waiting forever. */
export function disposeMeshCpu(): void {
  clearIdle();
  for (const worker of oneShotWorkers) {
    try {
      worker.kill();
    } catch {
      // Already gone.
    }
  }
  oneShotWorkers.clear();
  const proc = child;
  child = null;
  spawning = null;
  if (proc) {
    try {
      proc.kill();
    } catch {
      // Already gone.
    }
  }
  rejectAll("The local mesh build was stopped.");
}

app.on("before-quit", disposeMeshCpu);
