/**
 * Main-process client for the background reference painter.
 *
 * One utility process paints one reference at a time, then exits after a short idle period so its
 * ONNX sessions and ~700 MB of weights are not held while the user is modelling. A failed spawn
 * rejects the job; the caller already knows how to fall back to the remote painter.
 */
import { app, utilityProcess, type UtilityProcess } from "electron";
import path from "node:path";
import type { PromptReferenceResult } from "./textureModelSDXS";

type Pending = {
  resolve: (result: PromptReferenceResult) => void;
  reject: (error: Error) => void;
  onProgress?: (message: string, percent: number) => void;
  timer: NodeJS.Timeout;
};

type WorkerReply =
  | {
    id: number;
    ok: true;
    result: {
      bytes: Uint8Array;
      mimeType: "image/png";
      prompt: string;
      seed: number;
      generatedInMs: number;
      gpu: boolean;
    };
  }
  | { id: number; ok: false; message: string }
  | { id: number; progress: { message: string; percent: number } };

/** CPU inference is the slow fallback, so give it room without ever blocking the window. */
const REQUEST_TIMEOUT_MS = 15 * 60_000;
const IDLE_SHUTDOWN_MS = 30_000;
const SPAWN_TIMEOUT_MS = 20_000;

let child: UtilityProcess | null = null;
let spawning: Promise<UtilityProcess> | null = null;
let pending = new Map<number, Pending>();
let nextId = 1;
let idleTimer: NodeJS.Timeout | null = null;
let diagnostics = "";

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
    // The next reference starts a clean process; the ONNX graphs are not worth keeping warm for
    // an editor that may sit idle for minutes.
    disposeReferenceWorker();
  }, IDLE_SHUTDOWN_MS);
  idleTimer.unref?.();
}

function onMessage(message: unknown): void {
  if (!message || typeof message !== "object") return;
  const reply = message as WorkerReply;
  if (typeof reply.id !== "number") return;
  const entry = pending.get(reply.id);
  if (!entry) return;
  if ("progress" in reply) {
    entry.onProgress?.(reply.progress.message, reply.progress.percent);
    return;
  }
  pending.delete(reply.id);
  clearTimeout(entry.timer);
  if (reply.ok) {
    entry.resolve({ ...reply.result, bytes: Buffer.from(reply.result.bytes) });
  } else {
    entry.reject(new Error(reply.message || "The local reference painter failed."));
  }
  if (!pending.size) scheduleIdle();
}

function spawn(): Promise<UtilityProcess> {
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
      proc = utilityProcess.fork(path.join(__dirname, "sdxsWorker.js"), [], {
        serviceName: "StudioForge Local Painter",
        env: { ...process.env, SF_USER_DATA: app.getPath("userData") },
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
        rejectAll(`The local reference painter stopped before it returned a result (exit ${code ?? "unknown"}).${suffix}`);
      }
    });
    proc.on("error", (_type, location, report) => {
      if (child !== proc) return;
      child = null;
      clearIdle();
      rejectAll(`The local reference painter failed (${location ?? "worker"}: ${report ?? "unknown error"}).`);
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
      finish(new Error("The local reference painter did not start. Try again."));
    }, SPAWN_TIMEOUT_MS);
    proc.once("spawn", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(proc);
    });
  });
  spawning = creation;
  // A fork that throws settles inside the executor, before `spawning` above was assigned. Clear
  // the rejected promise so the next reference gets a real retry instead of the same failure.
  void creation.catch(() => {
    if (spawning === creation) spawning = null;
  });
  return creation;
}

export async function generateReferenceInWorker(options: {
  prompt: string;
  seed?: number;
  modelDir: string;
  onProgress?: (message: string, percent: number) => void;
}): Promise<PromptReferenceResult> {
  const proc = await spawn();
  clearIdle();
  const id = nextId;
  nextId = (nextId + 1) >>> 0 || 1;
  return new Promise<PromptReferenceResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("The local reference painter took longer than 15 minutes and was stopped."));
      if (child) {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        child = null;
      }
      rejectAll("The local reference painter was stopped.");
    }, REQUEST_TIMEOUT_MS);
    timer.unref?.();
    pending.set(id, { resolve, reject, onProgress: options.onProgress, timer });
    try {
      proc.postMessage({ id, prompt: options.prompt, seed: options.seed ?? 7, modelDir: options.modelDir });
    } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function disposeReferenceWorker(): void {
  clearIdle();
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
  rejectAll("The local reference painter was stopped.");
}

app.on("before-quit", disposeReferenceWorker);
