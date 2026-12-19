import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FORGE_TRANSPORT } from "./forgeChat";
import { trainerBudget } from "./trainerBudget";

/**
 * Forge AI's local chat engine.
 *
 * The app ships the runner and the small code model in the user's local app-data folder.
 * Nothing is sent off this PC. The runner exposes an OpenAI-compatible endpoint, so the
 * normal Forge chat path can read it without a second chat implementation.
 *
 * The local chat teacher uses a second instance on its own port. That keeps normal Forge chat
 * responsive while the teacher runs with the Trainer's CPU thread and GPU memory limits.
 */
const CHAT_PORT = 11435;
export const LOCAL_FORGE_TEACHER_PORT = 11436;
const CHAT_CONTEXT = 16_384;
const TEACHER_CONTEXT = 8_192;
const MODEL_FILE = "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf";
/** Qwen2.5-Coder-1.5B has 28 blocks in the bundled GGUF. */
export const LOCAL_MODEL_LAYERS = 28;
const DEFAULT_SHARE = 10;
const DEFAULT_GPU_MEMORY_SHARE = 80;
const CHAT_THREAD_CAP = 10;
const TEACHER_IDLE_STOP_MS = 120_000;

export type LocalEngineDeviceMode = "auto" | "gpu" | "cuda" | "directml" | "cpu";
export type LocalEngineResourceSettings = {
  deviceMode?: LocalEngineDeviceMode;
  /** Training budget share, 5-80%. For Local AI this sets and caps the CPU thread budget. */
  share?: number;
  /** 0 allocates threads from the budget; a positive value pins the CPU thread count. */
  cpuThreadsOverride?: number;
  /** VRAM ceiling for GPU offload, 20-80% of the model layers. */
  gpuMemoryShare?: number;
};
export type LocalEngineLaunchPlan = {
  threads: number;
  gpuLayers: number;
  gpuRequested: boolean;
  gpuAvailable: boolean;
  gpuMemoryShare: number;
  share: number;
  machineShare: number;
  device: "CPU" | "GPU";
  fallbackFromGpu?: boolean;
  args: string[];
  label: string;
};
export type LocalEngineGpuInfo = { available: boolean; devices: string[] };

export function localForgeEngineDir(): string {
  return path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "StudioForge",
    "local-engine",
  );
}
function serverPath(): string {
  return path.join(localForgeEngineDir(), "llama", "llama-server.exe");
}
function modelPath(): string {
  return path.join(localForgeEngineDir(), MODEL_FILE);
}

/** True when both the llama.cpp server and the local Qwen model are present. */
export function localForgeEngineAvailable(): boolean {
  try {
    return fs.existsSync(serverPath()) && fs.existsSync(modelPath());
  } catch {
    return false;
  }
}

function clampShare(value: unknown, fallback: number): number {
  return Math.min(80, Math.max(5, Math.round(Number(value)) || fallback));
}
function clampGpuMemory(value: unknown): number {
  return Math.min(80, Math.max(20, Math.round(Number(value) / 5) * 5 || DEFAULT_GPU_MEMORY_SHARE));
}
function clampOverride(value: unknown): number {
  return Math.min(64, Math.max(0, Math.round(Number(value)) || 0));
}

function engineArgs(model: string, port: number, contextSize: number, threads: number, gpuLayers: number): string[] {
  return [
    "-m", model,
    "--host", "127.0.0.1",
    "--port", String(port),
    "-c", String(contextSize),
    "-t", String(threads),
    "-tb", String(threads),
    "-ngl", String(gpuLayers),
    "--jinja",
    "--alias", FORGE_TRANSPORT.model,
  ];
}

/**
 * Turn Trainer resource settings into engine limits. CPU threads use the training budget share;
 * a pinned count can lower that number, but the budget still caps it. GPU memory maps to layers of
 * the 28-layer Qwen model; the maximum 80% leaves about a fifth of the model on the CPU for
 * headroom. When no GPU backend is present (or the device is CPU only), the plan is CPU with zero
 * GPU layers.
 */
export function planLocalEngine(
  settings: LocalEngineResourceSettings = {},
  options: { cores?: number; gpuAvailable?: boolean; purpose?: "chat" | "teacher" } = {},
): LocalEngineLaunchPlan {
  const cores = Math.max(1, Math.round(options.cores ?? os.cpus()?.length ?? 4));
  const purpose = options.purpose ?? "teacher";
  const share = clampShare(settings.share, DEFAULT_SHARE);
  const gpuMemoryShare = clampGpuMemory(settings.gpuMemoryShare);
  const override = clampOverride(settings.cpuThreadsOverride);
  const deviceMode = settings.deviceMode ?? "auto";
  const budgetThreads = trainerBudget(cores, share, 0).threads;
  const threads = purpose === "teacher"
    ? override > 0
      ? Math.min(override, budgetThreads)
      : budgetThreads
    : override > 0
      ? Math.min(cores, Math.max(1, override))
      : Math.max(1, Math.min(cores, CHAT_THREAD_CAP));
  const gpuRequested = deviceMode !== "cpu";
  const gpuAvailable = gpuRequested && options.gpuAvailable === true;
  const gpuLayers = gpuAvailable
    ? Math.max(1, Math.min(LOCAL_MODEL_LAYERS, Math.round((LOCAL_MODEL_LAYERS * gpuMemoryShare) / 100)))
    : 0;
  const machineShare = Math.round((threads / cores) * 1000) / 10;
  const device = gpuLayers > 0 ? "GPU" : "CPU";
  const label = gpuLayers > 0
    ? `${gpuLayers} of ${LOCAL_MODEL_LAYERS} layers on GPU · ${threads} CPU thread${threads === 1 ? "" : "s"} · ${gpuMemoryShare}% GPU memory target`
    : `CPU only · ${threads} thread${threads === 1 ? "" : "s"} · about ${machineShare}% of this PC`;
  const port = purpose === "teacher" ? LOCAL_FORGE_TEACHER_PORT : CHAT_PORT;
  const contextSize = purpose === "teacher" ? TEACHER_CONTEXT : CHAT_CONTEXT;
  return {
    threads,
    gpuLayers,
    gpuRequested,
    gpuAvailable,
    gpuMemoryShare,
    share,
    machineShare,
    device,
    args: engineArgs(modelPath(), port, contextSize, threads, gpuLayers),
    label,
  };
}

let gpuProbe: Promise<LocalEngineGpuInfo> | null = null;
let gpuInfoCache: LocalEngineGpuInfo | null = null;

/** The last GPU probe result, or null before the engine has been probed. */
export function localEngineGpuInfo(): LocalEngineGpuInfo | null {
  return gpuInfoCache ? { ...gpuInfoCache, devices: [...gpuInfoCache.devices] } : null;
}

function parseGpuDevices(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line
      && !/^available devices:?$/i.test(line)
      && !/^\(none\)$/i.test(line)
      && !/^no devices?$/i.test(line)
      && !/^cpu$/i.test(line)
      && !/\bllvm\b/i.test(line));
}

/** Ask the local engine which offload devices it has. A CPU-only build reports none. */
export function detectLocalEngineGpu(): Promise<LocalEngineGpuInfo> {
  if (gpuProbe) return gpuProbe;
  const server = serverPath();
  if (!fs.existsSync(server)) {
    return Promise.resolve({ available: false, devices: [] });
  }
  gpuProbe = new Promise<LocalEngineGpuInfo>((resolve) => {
    execFile(
      server,
      ["--list-devices"],
      { timeout: 8_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          gpuInfoCache = { available: false, devices: [] };
          resolve({ available: false, devices: [] });
          return;
        }
        const devices = parseGpuDevices(`${stdout ?? ""}\n${stderr ?? ""}`);
        gpuInfoCache = { available: devices.length > 0, devices };
        resolve({ ...gpuInfoCache, devices: [...devices] });
      },
    );
  }).catch(() => ({ available: false, devices: [] }));
  return gpuProbe;
}

async function healthy(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1_500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForUnhealthy(port: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await healthy(port))) return;
    await delay(100);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let starting: Promise<void> | null = null;
let server: ChildProcess | null = null;
let ownsServer = false;

/** Spawn one chat engine plan and wait until it answers. Returns false when it exits or stalls. */
async function launchChatEngine(plan: LocalEngineLaunchPlan): Promise<boolean> {
  let exited = false;
  const child = spawn(
    serverPath(),
    plan.args,
    { cwd: localForgeEngineDir(), windowsHide: true, stdio: "ignore" },
  );
  server = child;
  ownsServer = true;
  child.on("error", () => {
    exited = true;
    if (server === child) {
      server = null;
      ownsServer = false;
    }
  });
  child.on("exit", () => {
    exited = true;
    if (server === child) {
      server = null;
      ownsServer = false;
    }
  });
  child.unref();
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await healthy(CHAT_PORT)) return true;
    if (exited) break;
    await delay(400);
  }
  if (server === child) {
    try { child.kill(); } catch { /* already gone */ }
    server = null;
    ownsServer = false;
  }
  return false;
}

/**
 * Start the normal Forge chat engine once, then reuse it for every Forge turn. It uses the GPU
 * when the engine reports one, which makes replies much faster, and falls back to CPU when a GPU
 * start fails so a weaker machine still answers.
 */
export async function ensureLocalForgeEngine(): Promise<void> {
  if (await healthy(CHAT_PORT)) return;
  if (starting) return starting;
  starting = (async () => {
    if (!localForgeEngineAvailable()) {
      throw new Error(
        "Forge AI's local engine is missing. Reinstall the app or add the local engine files.",
      );
    }
    let gpuAvailable = false;
    try {
      gpuAvailable = (await detectLocalEngineGpu()).available;
    } catch {
      gpuAvailable = false;
    }
    const plan = planLocalEngine(
      { deviceMode: gpuAvailable ? "auto" : "cpu" },
      { gpuAvailable, purpose: "chat" },
    );
    if (await launchChatEngine(plan)) return;
    if (plan.gpuLayers > 0) {
      const cpuPlan = planLocalEngine({ deviceMode: "cpu" }, { gpuAvailable: false, purpose: "chat" });
      if (await launchChatEngine(cpuPlan)) return;
    }
    throw new Error("Forge AI's local engine did not start. Try again, or reinstall the app.");
  })().finally(() => {
    starting = null;
  });
  return starting;
}

/** Stop only a normal chat server this app started. A reused server belongs to another run. */
export function stopLocalForgeEngine(): void {
  if (!ownsServer || !server) return;
  try {
    server.kill();
  } catch {
    // The server already exited.
  }
  server = null;
  ownsServer = false;
}

/* ---- Local teacher engine: its own port and the Trainer's CPU/GPU limits. ---- */
let teacherStarting: Promise<LocalEngineLaunchPlan> | null = null;
let teacherServer: ChildProcess | null = null;
let teacherOwnsServer = false;
let teacherPlanKey = "";
let teacherIdleTimer: NodeJS.Timeout | null = null;
let teacherStopping = false;
let teacherGpuDisabled = false;
let teacherGpuFailureKey = "";
let teacherActivePlan: LocalEngineLaunchPlan | null = null;

/** The active Local AI engine limits, or null when the local teacher server is not running. */
export function localTeacherEnginePlan(): LocalEngineLaunchPlan | null {
  return teacherActivePlan ? { ...teacherActivePlan } : null;
}

function clearTeacherIdleTimer(): void {
  if (teacherIdleTimer) {
    clearTimeout(teacherIdleTimer);
    teacherIdleTimer = null;
  }
}

/** Stop the Local AI teacher server. Normal Forge chat on the other port is not touched. */
export function stopLocalTeacherEngine(): void {
  clearTeacherIdleTimer();
  teacherActivePlan = null;
  const current = teacherServer;
  teacherServer = null;
  teacherOwnsServer = false;
  teacherPlanKey = "";
  if (!current) return;
  teacherStopping = true;
  try {
    current.kill();
  } catch {
    // The server already exited.
  }
}

/** Ask the Local AI teacher server to stop after a quiet period so it does not hold RAM while idle. */
export function releaseLocalTeacherEngine(idleMs = TEACHER_IDLE_STOP_MS): void {
  clearTeacherIdleTimer();
  teacherIdleTimer = setTimeout(() => {
    teacherIdleTimer = null;
    stopLocalTeacherEngine();
  }, idleMs);
  teacherIdleTimer.unref?.();
}

async function launchTeacher(
  plan: LocalEngineLaunchPlan,
  settingsKey: string,
): Promise<void> {
  const child = spawn(
    serverPath(),
    plan.args,
    { cwd: localForgeEngineDir(), windowsHide: true, stdio: "ignore" },
  );
  teacherServer = child;
  teacherOwnsServer = true;
  teacherStopping = false;
  teacherPlanKey = plan.args.join("|");
  let exited = false;
  child.on("error", () => {
    exited = true;
    if (teacherServer === child) {
      teacherServer = null;
      teacherOwnsServer = false;
      teacherPlanKey = "";
      teacherActivePlan = null;
    }
  });
  child.on("exit", (code) => {
    exited = true;
    if (teacherServer !== child) return;
    teacherServer = null;
    teacherOwnsServer = false;
    teacherPlanKey = "";
    teacherActivePlan = null;
    // A GPU offload that dies (for example out of VRAM) falls back to CPU on the next lesson.
    if (!teacherStopping && plan.gpuLayers > 0 && code !== 0) {
      teacherGpuDisabled = true;
      teacherGpuFailureKey = settingsKey;
    }
  });
  if (child.pid) {
    try {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Priority control is a nicety; thread and GPU limits still protect the app.
    }
    child.unref();
  }
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (exited) break;
    if (await healthy(LOCAL_FORGE_TEACHER_PORT)) return;
    await delay(300);
  }
  if (teacherServer === child) {
    teacherStopping = true;
    try { child.kill(); } catch { /* already gone */ }
    teacherServer = null;
    teacherOwnsServer = false;
    teacherPlanKey = "";
  }
  throw new Error(plan.gpuLayers > 0
    ? "Local AI engine did not start with GPU offload."
    : "Local AI engine did not start.");
}

/**
 * Start or reuse the Local AI teacher server with the current Trainer limits. A changed CPU
 * thread or GPU memory setting restarts the server on the next lesson. A GPU start failure
 * retries once on CPU so every user can still train.
 */
export async function ensureLocalTeacherEngine(
  settings: LocalEngineResourceSettings = {},
): Promise<LocalEngineLaunchPlan> {
  if (!localForgeEngineAvailable()) {
    throw new Error(
      "Local AI engine files are missing. Add llama-server and the Qwen model in the local-engine folder, or switch to Best keyless AI.",
    );
  }
  clearTeacherIdleTimer();
  const settingsKey = JSON.stringify([
    settings.deviceMode ?? "auto",
    clampShare(settings.share, DEFAULT_SHARE),
    clampOverride(settings.cpuThreadsOverride),
    clampGpuMemory(settings.gpuMemoryShare),
  ]);
  if (teacherGpuFailureKey && teacherGpuFailureKey !== settingsKey) {
    teacherGpuDisabled = false;
    teacherGpuFailureKey = "";
  }
  const deviceMode = settings.deviceMode ?? "auto";
  const gpuInfo = deviceMode !== "cpu" && !teacherGpuDisabled
    ? await detectLocalEngineGpu()
    : { available: false, devices: [] };
  let plan = planLocalEngine(settings, { gpuAvailable: gpuInfo.available, purpose: "teacher" });
  if (await healthy(LOCAL_FORGE_TEACHER_PORT)) {
    // A server on the teacher port that this app did not start is reused as-is.
    if (!teacherOwnsServer) {
      teacherActivePlan = plan;
      return plan;
    }
    if (teacherPlanKey === plan.args.join("|")) {
      teacherActivePlan = plan;
      return plan;
    }
    stopLocalTeacherEngine();
    await waitForUnhealthy(LOCAL_FORGE_TEACHER_PORT);
  }
  if (teacherStarting) {
    try {
      return await teacherStarting;
    } catch {
      // The previous start failed; try again with the current settings below.
    }
  }
  const start = async (): Promise<LocalEngineLaunchPlan> => {
    try {
      await launchTeacher(plan, settingsKey);
      return plan;
    } catch (error) {
      if (plan.gpuLayers === 0) throw error;
      teacherGpuDisabled = true;
      teacherGpuFailureKey = settingsKey;
      const cpuPlan = planLocalEngine(
        { ...settings, deviceMode: "cpu" },
        { gpuAvailable: false, purpose: "teacher" },
      );
      await launchTeacher(cpuPlan, settingsKey);
      return { ...cpuPlan, fallbackFromGpu: true };
    }
  };
  teacherStarting = start().finally(() => {
    teacherStarting = null;
  });
  const active = await teacherStarting;
  teacherActivePlan = active;
  return active;
}
