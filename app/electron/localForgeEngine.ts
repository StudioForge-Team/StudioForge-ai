import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { trainerBudget } from "./trainerBudget";

/**
 * Local engine for Forge V1.0 chat and the Local AI teacher during training.
 *
 * The app looks for the llama.cpp runner and the small Qwen code model in the user's local
 * app-data folder. Nothing is sent off this PC. The runner exposes an OpenAI-compatible endpoint:
 * Forge V1.0 chat uses its own server on port 11435, and the Local AI teacher uses a second
 * server on port 11436 with the Trainer's CPU thread and GPU memory limits. Other chat models use
 * free remote routes and never start this engine.
 */
export const LOCAL_FORGE_CHAT_PORT = 11435;
export const LOCAL_FORGE_TEACHER_PORT = 11436;
const CHAT_CONTEXT = 16_384;
const TEACHER_CONTEXT = 8_192;
const MODEL_FILE = "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf";
/** Model name both local routes expect from the llama.cpp server. */
export const LOCAL_FORGE_MODEL_ALIAS = "qwen2.5-coder-1.5b-instruct";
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
export type LocalEnginePurpose = "chat" | "teacher";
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

const ENGINE_KEY_FILE = "local-engine.key";
const ENGINE_KEY_PATTERN = /^[a-f0-9]{64}$/;

/** The per-user key file that guards both local engine ports. It sits next to the engine folder. */
export function localForgeEngineKeyPath(): string {
  return path.join(path.dirname(localForgeEngineDir()), ENGINE_KEY_FILE);
}

/** Read the local engine key from disk without creating one. Empty means no valid key file. */
export function readLocalForgeEngineKey(): string {
  try {
    const saved = fs.readFileSync(localForgeEngineKeyPath(), "utf8").trim();
    return ENGINE_KEY_PATTERN.test(saved) ? saved : "";
  } catch {
    // First run, or the key file was removed.
    return "";
  }
}

/**
 * The per-user key for the two loopback local engine ports. It is made from 32 random bytes and
 * kept in the user's app-data folder. The engine gets it through the LLAMA_API_KEY environment
 * variable, so the key never shows up in the process command line. Web pages and programs that do
 * not have the key cannot call the engine; a program running as this Windows user can read the
 * key file, as the app does. A missing or damaged key file is replaced.
 */
export function localForgeEngineKey(): string {
  const existing = readLocalForgeEngineKey();
  if (existing) return existing;
  const file = localForgeEngineKeyPath();
  const key = randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${key}\n`, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      // Windows keeps the user's profile permissions.
    }
    return key;
  } catch {
    return "";
  }
}

/** The per-user engine key, or a clear error when the key file cannot be written. */
function engineKeyOrThrow(): string {
  const key = localForgeEngineKey();
  if (!key || !fs.existsSync(localForgeEngineKeyPath())) {
    throw new Error(
      `StudioForge could not write its local engine key file at ${localForgeEngineKeyPath()}. Fix the folder permissions, then retry.`,
    );
  }
  return key;
}

/**
 * Environment for the local engine process: the per-user key travels as LLAMA_API_KEY, never on
 * the command line. If the key file cannot be written the engine does not start, so it is never
 * left open to other programs by mistake.
 */
function engineAuthEnv(key: string): NodeJS.ProcessEnv {
  return { ...process.env, LLAMA_API_KEY: key };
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
    "--alias", LOCAL_FORGE_MODEL_ALIAS,
  ];
}

/**
 * Turn Trainer resource settings into engine limits. For the teacher, CPU threads use the
 * training budget share and a pinned count can lower that number, but the budget still caps it.
 * Chat runs on its own server: it takes up to 10 threads (or the pinned count, capped by the core
 * count) so normal chat does not wait on the training budget. GPU memory maps to layers of the
 * 28-layer Qwen model; the maximum 80% leaves about a fifth of the model on the CPU for headroom.
 * When no GPU backend is present (or the device is CPU only), the plan is CPU with zero GPU layers.
 */
export function planLocalEngine(
  settings: LocalEngineResourceSettings = {},
  options: { cores?: number; gpuAvailable?: boolean; purpose?: LocalEnginePurpose } = {},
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
  const port = purpose === "teacher" ? LOCAL_FORGE_TEACHER_PORT : LOCAL_FORGE_CHAT_PORT;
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

export type LocalEngineProbe = "ours" | "foreign" | "down";

async function fetchEngine(port: number, pathName: string, key?: string): Promise<Response | null> {
  try {
    return await fetch(`http://127.0.0.1:${port}${pathName}`, {
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
      signal: AbortSignal.timeout(1_500),
    });
  } catch {
    // Nothing listens on the port yet, or the server is still loading the model.
    return null;
  }
}

/**
 * Decide whether the server on a local engine port is this app's keyed engine.
 * - "ours": a request with no key is refused (401/403), and the keyed model list has our model.
 * - "foreign": something answers without a key (an older keyless build or another program), or
 *   it refuses this app's key (another key file holds the port).
 * - "down": nothing answers yet, or a server is still starting.
 * The public /health endpoint is not used for this decision: it proves only that some server is
 * listening, not that it enforces this app's key.
 */
export async function probeLocalEngine(port: number, key: string): Promise<LocalEngineProbe> {
  const anonymous = await fetchEngine(port, "/v1/models");
  if (!anonymous) return "down";
  if (anonymous.status >= 200 && anonymous.status < 400) return "foreign";
  if (anonymous.status !== 401 && anonymous.status !== 403) return "down";
  const authed = await fetchEngine(port, "/v1/models", key);
  if (!authed) return "down";
  if (authed.status === 401 || authed.status === 403) return "foreign";
  if (!authed.ok) return "down";
  try {
    const body = await authed.json() as { data?: Array<{ id?: unknown }> };
    const ids = Array.isArray(body?.data)
      ? body.data.map((entry) => (entry && typeof entry.id === "string" ? entry.id : ""))
      : [];
    return ids.includes(LOCAL_FORGE_MODEL_ALIAS) ? "ours" : "foreign";
  } catch {
    return "foreign";
  }
}

/** A clear error when another server holds a local engine port without this app's key. */
function foreignEngineError(port: number): Error & { code: string } {
  return Object.assign(
    new Error(
      `Another program or an older StudioForge engine is using port ${port} without this app's key. Close it and retry.`,
    ),
    { code: "ENGINE_FOREIGN" },
  );
}

async function waitForEngineDown(port: number, key: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await probeLocalEngine(port, key)) === "down") return;
    await delay(100);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ---- Forge V1.0 chat engine: its own port, so chat stays responsive during training. ---- */
let chatStarting: Promise<void> | null = null;
let chatServer: ChildProcess | null = null;
let chatOwnsServer = false;
/** Bumped by stopLocalForgeEngine so an in-flight start cancels before any fallback spawn. */
let chatGeneration = 0;

/** Spawn one chat engine plan and wait until it answers. Returns false when it exits or stalls. */
async function launchChatEngine(plan: LocalEngineLaunchPlan, key: string, cancelled: () => boolean = () => false): Promise<boolean> {
  if (cancelled()) return false;
  let exited = false;
  const child = spawn(
    serverPath(),
    plan.args,
    { cwd: localForgeEngineDir(), windowsHide: true, stdio: "ignore", env: engineAuthEnv(key) },
  );
  chatServer = child;
  chatOwnsServer = true;
  child.on("error", () => {
    exited = true;
    if (chatServer === child) {
      chatServer = null;
      chatOwnsServer = false;
    }
  });
  child.on("exit", () => {
    exited = true;
    if (chatServer === child) {
      chatServer = null;
      chatOwnsServer = false;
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
    if (cancelled()) break;
    const state = await probeLocalEngine(LOCAL_FORGE_CHAT_PORT, key);
    if (state === "ours") return true;
    if (state === "foreign") break;
    if (exited) break;
    await delay(400);
  }
  if (chatServer === child) {
    try { child.kill(); } catch { /* already gone */ }
    chatServer = null;
    chatOwnsServer = false;
  }
  return false;
}

/**
 * Start the Forge V1.0 chat engine once, then reuse it for every Forge turn. It uses the GPU when
 * the engine reports one, which makes replies much faster, and falls back to CPU when a GPU start
 * fails so a weaker machine still answers. Chat never waits for the Trainer's training budget.
 */
export async function ensureLocalForgeEngine(): Promise<void> {
  const generation = chatGeneration;
  const stopped = () => generation !== chatGeneration;
  const stoppedError = () => new Error("Forge V1.0's local engine was stopped.");
  const key = engineKeyOrThrow();
  const state = await probeLocalEngine(LOCAL_FORGE_CHAT_PORT, key);
  if (state === "ours") return;
  if (state === "foreign") throw foreignEngineError(LOCAL_FORGE_CHAT_PORT);
  if (stopped()) throw stoppedError();
  if (chatStarting) return chatStarting;
  const task = (async () => {
    if (!localForgeEngineAvailable()) {
      throw new Error(
        `Forge V1.0's local engine files are missing. Put llama-server.exe in the llama subfolder and ${MODEL_FILE} in ${localForgeEngineDir()}, then retry, or choose another model.`,
      );
    }
    let gpuAvailable = false;
    try {
      gpuAvailable = (await detectLocalEngineGpu()).available;
    } catch {
      gpuAvailable = false;
    }
    if (stopped()) throw stoppedError();
    const plan = planLocalEngine(
      { deviceMode: gpuAvailable ? "auto" : "cpu" },
      { gpuAvailable, purpose: "chat" },
    );
    if (await launchChatEngine(plan, key, stopped)) return;
    if (stopped()) throw stoppedError();
    if (plan.gpuLayers > 0) {
      const cpuPlan = planLocalEngine({ deviceMode: "cpu" }, { gpuAvailable: false, purpose: "chat" });
      if (await launchChatEngine(cpuPlan, key, stopped)) return;
      if (stopped()) throw stoppedError();
    }
    if ((await probeLocalEngine(LOCAL_FORGE_CHAT_PORT, key)) === "foreign") {
      throw foreignEngineError(LOCAL_FORGE_CHAT_PORT);
    }
    throw new Error("Forge V1.0's local engine did not start. Try again, or choose another model.");
  })().finally(() => {
    if (chatStarting === task) chatStarting = null;
  });
  chatStarting = task;
  return task;
}

/** Stop only a chat server this app started. A reused server belongs to another run. */
export function stopLocalForgeEngine(): void {
  chatGeneration += 1;
  if (!chatOwnsServer || !chatServer) return;
  try {
    chatServer.kill();
  } catch {
    // The server already exited.
  }
  chatServer = null;
  chatOwnsServer = false;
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

/** Stop the Local AI teacher server. Forge chat has its own chat server on another port. */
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
  key: string,
): Promise<void> {
  const child = spawn(
    serverPath(),
    plan.args,
    { cwd: localForgeEngineDir(), windowsHide: true, stdio: "ignore", env: engineAuthEnv(key) },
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
  let foreign = false;
  while (Date.now() < deadline) {
    if (exited) break;
    const state = await probeLocalEngine(LOCAL_FORGE_TEACHER_PORT, key);
    if (state === "ours") return;
    if (state === "foreign") {
      foreign = true;
      break;
    }
    await delay(300);
  }
  if (teacherServer === child) {
    teacherStopping = true;
    try { child.kill(); } catch { /* already gone */ }
    teacherServer = null;
    teacherOwnsServer = false;
    teacherPlanKey = "";
  }
  if (foreign) throw foreignEngineError(LOCAL_FORGE_TEACHER_PORT);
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
  const key = engineKeyOrThrow();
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
  const plan = planLocalEngine(settings, { gpuAvailable: gpuInfo.available, purpose: "teacher" });
  const state = await probeLocalEngine(LOCAL_FORGE_TEACHER_PORT, key);
  if (state === "foreign") throw foreignEngineError(LOCAL_FORGE_TEACHER_PORT);
  if (state === "ours") {
    // A keyed server on the teacher port that this app did not start (for example from another
    // app run) is reused as-is.
    if (!teacherOwnsServer) {
      teacherActivePlan = plan;
      return plan;
    }
    if (teacherPlanKey === plan.args.join("|")) {
      teacherActivePlan = plan;
      return plan;
    }
    stopLocalTeacherEngine();
    await waitForEngineDown(LOCAL_FORGE_TEACHER_PORT, key);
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
      await launchTeacher(plan, settingsKey, key);
      return plan;
    } catch (error) {
      if (plan.gpuLayers === 0 || (error as { code?: string } | null)?.code === "ENGINE_FOREIGN") throw error;
      teacherGpuDisabled = true;
      teacherGpuFailureKey = settingsKey;
      const cpuPlan = planLocalEngine(
        { ...settings, deviceMode: "cpu" },
        { gpuAvailable: false, purpose: "teacher" },
      );
      await launchTeacher(cpuPlan, settingsKey, key);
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
