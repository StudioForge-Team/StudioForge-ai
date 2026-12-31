import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chooseChatDevice, GPU_DEVICE_LABELS, stopChatGpuBenchmark, studentThreads, type LocalStudentGpuDevice } from "./forgeChatDevice";
import { trainerBudget } from "./trainerBudget";
import { detectGpuRuntime, type GpuRuntime } from "./trainerGpu";
export { studentThreads } from "./forgeChatDevice";
export type { LocalStudentGpuDevice } from "./forgeChatDevice";

/**
 * Local engines for Forge V1.0 chat and the Local AI teacher during training.
 *
 * Forge V1.0 chat runs StudioForge's own from-scratch student model (PyTorch) through its own
 * server on port 11435. It uses the PC's CPU threads, or a GPU PyTorch runtime when the one-time
 * chat speed check shows the GPU replies at least as fast, with a CPU fallback. Qwen2.5 Coder
 * 1.5B is never the Forge chat model: it is only the Local AI teacher, served by llama.cpp on
 * port 11436 with the Trainer's CPU thread and GPU memory limits, that refines lessons for
 * training. Nothing is sent off this PC. Other chat models use free remote routes and never
 * start these engines.
 */
export const LOCAL_FORGE_CHAT_PORT = 11435;
export const LOCAL_FORGE_TEACHER_PORT = 11436;
const TEACHER_CONTEXT = 8_192;
const MODEL_FILE = "qwen2.5-coder-1.5b-instruct-q4_k_m.gguf";
/** Teacher model name the llama.cpp server expects on port 11436. Qwen is teacher-only. */
export const LOCAL_FORGE_MODEL_ALIAS = "qwen2.5-coder-1.5b-instruct";
/** Forge V1.0's own student model name served on port 11435. */
export const LOCAL_FORGE_STUDENT_ALIAS = "forge-own-v1";
const STUDENT_SERVER_FILE = "forge_student_server.py";
const STUDENT_CHECKPOINT_FILE = "forge-student.pt";
/** Qwen2.5-Coder-1.5B has 28 blocks in the bundled GGUF. */
export const LOCAL_MODEL_LAYERS = 28;
const DEFAULT_SHARE = 10;
const DEFAULT_GPU_MEMORY_SHARE = 80;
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
export type LocalEnginePurpose = "teacher";
export type LocalStudentEnginePlan = {
  threads: number;
  machineShare: number;
  share: number;
  device: "CPU" | "GPU";
  gpuDevice: LocalStudentGpuDevice;
  label: string;
  args: string[];
  checkpoint: string;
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

/** Bundled trainer scripts and runtime: resources/trainer when packaged, app/trainer in dev. */
export function trainerResourceDir(): string {
  if (process.env.SF_RESOURCES_PATH) return path.join(process.env.SF_RESOURCES_PATH, "trainer");
  if (process.resourcesPath && !process.defaultApp) return path.join(process.resourcesPath, "trainer");
  return path.join(__dirname, "..", "trainer");
}

/** The folder where Train-Student.cmd saves the user's own trained checkpoint. */
export function localForgeStudentDir(): string {
  return path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "StudioForge AI",
    "student",
  );
}

/** The user-trained own-model checkpoint first, then the bundled seed checkpoint. */
export function localForgeStudentCheckpoint(): string {
  try {
    const trained = path.join(localForgeStudentDir(), STUDENT_CHECKPOINT_FILE);
    if (fs.existsSync(trained)) return trained;
    const seed = path.join(trainerResourceDir(), STUDENT_CHECKPOINT_FILE);
    if (fs.existsSync(seed)) return seed;
  } catch {
    // A missing or unreadable folder means no checkpoint yet.
  }
  return "";
}

/** True when the student server script and a student checkpoint are present. */
export function localForgeStudentAvailable(): boolean {
  try {
    return fs.existsSync(studentServerScript()) && Boolean(localForgeStudentCheckpoint());
  } catch {
    return false;
  }
}

function studentServerScript(): string {
  return path.join(trainerResourceDir(), STUDENT_SERVER_FILE);
}

/** Bundled portable Python when installed; otherwise the system Python on PATH. */
function studentPython(): string {
  const name = process.platform === "win32" ? "python.exe" : "python";
  const bundled = path.join(trainerResourceDir(), "runtime", name);
  if (fs.existsSync(bundled)) return bundled;
  return process.platform === "win32" ? "python" : "python3";
}

function studentCheckpointStamp(checkpoint: string): string {
  try {
    const stat = fs.statSync(checkpoint);
    return `${checkpoint}|${stat.size}|${Math.round(stat.mtimeMs)}`;
  } catch {
    return checkpoint;
  }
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
 * Environment for the teacher engine process: the per-user key travels as LLAMA_API_KEY, never
 * on the command line. If the key file cannot be written the engine does not start, so it is
 * never left open to other programs by mistake.
 */
function teacherEngineEnv(key: string): NodeJS.ProcessEnv {
  return { ...process.env, LLAMA_API_KEY: key };
}

/** Environment for the own-model student server: the key travels as STUDIOFORGE_ENGINE_KEY. */
function studentEngineEnv(key: string): NodeJS.ProcessEnv {
  return { ...process.env, STUDIOFORGE_ENGINE_KEY: key, PYTHONUNBUFFERED: "1", PYTHONIOENCODING: "utf-8" };
}

/** True when both the llama.cpp server and the local Qwen teacher model are present. */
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
 * Turn Trainer resource settings into teacher engine limits. CPU threads use the training budget
 * share, and a pinned count can lower that number, but the budget still caps it. GPU memory maps
 * to layers of the 28-layer Qwen teacher model; the maximum 80% leaves about a fifth of the model
 * on the CPU for headroom. When no GPU backend is present (or the device is CPU only), the plan
 * is CPU with zero GPU layers. The teacher is Qwen; it never serves Forge chat.
 */
export function planLocalEngine(
  settings: LocalEngineResourceSettings = {},
  options: { cores?: number; gpuAvailable?: boolean; purpose?: LocalEnginePurpose } = {},
): LocalEngineLaunchPlan {
  const cores = Math.max(1, Math.round(options.cores ?? os.cpus()?.length ?? 4));
  const share = clampShare(settings.share, DEFAULT_SHARE);
  const gpuMemoryShare = clampGpuMemory(settings.gpuMemoryShare);
  const override = clampOverride(settings.cpuThreadsOverride);
  const deviceMode = settings.deviceMode ?? "auto";
  const budgetThreads = trainerBudget(cores, share, 0).threads;
  const threads = override > 0
    ? Math.min(override, budgetThreads)
    : budgetThreads;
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
  return {
    threads,
    gpuLayers,
    gpuRequested,
    gpuAvailable,
    gpuMemoryShare,
    share,
    machineShare,
    device,
    args: engineArgs(modelPath(), LOCAL_FORGE_TEACHER_PORT, TEACHER_CONTEXT, threads, gpuLayers),
    label,
  };
}

/**
 * Plan the Forge V1.0 chat engine: StudioForge's own student model in its local Python server.
 * The student is a small model and never waits for the Trainer's teacher budget. It uses the
 * PC's threads (studentThreads), or the pinned count capped by the core count. When the chat
 * speed check picks a GPU PyTorch runtime, the server gets --device cuda or --device directml;
 * otherwise it gets --device cpu.
 */
export function planStudentEngine(
  settings: LocalEngineResourceSettings = {},
  options: { cores?: number; gpuDevice?: LocalStudentGpuDevice } = {},
): LocalStudentEnginePlan {
  const cores = Math.max(1, Math.round(options.cores ?? os.cpus()?.length ?? 4));
  const share = clampShare(settings.share, DEFAULT_SHARE);
  const override = clampOverride(settings.cpuThreadsOverride);
  const threads = override > 0
    ? Math.min(cores, Math.max(1, override))
    : studentThreads(cores);
  const machineShare = Math.round((threads / cores) * 1000) / 10;
  const checkpoint = localForgeStudentCheckpoint() || path.join(localForgeStudentDir(), STUDENT_CHECKPOINT_FILE);
  const requested = options.gpuDevice;
  const gpuDevice: LocalStudentGpuDevice = requested === "cuda" || requested === "directml" ? requested : "";
  const deviceText = gpuDevice ? `GPU (${GPU_DEVICE_LABELS[gpuDevice]})` : "CPU";
  return {
    threads,
    machineShare,
    share,
    device: gpuDevice ? "GPU" : "CPU",
    gpuDevice,
    checkpoint,
    label: `Own model · ${deviceText} · ${threads} thread${threads === 1 ? "" : "s"} · about ${machineShare}% of this PC`,
    args: [
      studentServerScript(),
      "--checkpoint", checkpoint,
      "--port", String(LOCAL_FORGE_CHAT_PORT),
      "--threads", String(threads),
      "--device", gpuDevice || "cpu",
    ],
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
 *   Port 11435 must list the own student model with PyTorch verification metadata (verified: true,
 *   engine: "pytorch-transformer"); port 11436 must list the Qwen teacher model.
 * - "foreign": something answers without a key (an older keyless build or another program), or
 *   it refuses this app's key (another key file holds the port).
 * - "down": nothing answers yet, or a server is still starting.
 * The public /health endpoint is not used for this decision: it proves only that some server is
 * listening, not that it enforces this app's key.
 */
export async function probeLocalEngine(port: number, key: string): Promise<LocalEngineProbe> {
  const expectedAlias = port === LOCAL_FORGE_CHAT_PORT ? LOCAL_FORGE_STUDENT_ALIAS : LOCAL_FORGE_MODEL_ALIAS;
  const anonymous = await fetchEngine(port, "/v1/models");
  if (!anonymous) return "down";
  if (anonymous.status >= 200 && anonymous.status < 400) return "foreign";
  if (anonymous.status !== 401 && anonymous.status !== 403) return "down";
  const authed = await fetchEngine(port, "/v1/models", key);
  if (!authed) return "down";
  if (authed.status === 401 || authed.status === 403) return "foreign";
  if (!authed.ok) return "down";
  try {
    const body = await authed.json() as { data?: Array<{ id?: unknown; verified?: unknown; engine?: unknown }> };
    const entries = Array.isArray(body?.data) ? body.data : [];
    const match = entries.find((entry) => entry && entry.id === expectedAlias);
    if (!match) return "foreign";
    // Never reuse an older own-model server that has not passed PyTorch verification.
    if (port === LOCAL_FORGE_CHAT_PORT && (match.verified !== true || match.engine !== "pytorch-transformer")) {
      return "foreign";
    }
    return "ours";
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

/** Set when a GPU chat start failed: the rest of this app session starts chat on the CPU. */
let chatGpuBlocked = false;

/* ---- Forge V1.0 chat engine: StudioForge's own student model on its own port. ---- */
let chatStarting: Promise<void> | null = null;
let chatServer: ChildProcess | null = null;
let chatOwnsServer = false;
let chatCheckpointStamp = "";
/** Bumped by stopLocalForgeEngine so an in-flight start cancels before any fallback spawn. */
let chatGeneration = 0;

/** Spawn the own-model student server and wait until it answers. */
async function launchChatEngine(
  plan: LocalStudentEnginePlan,
  key: string,
  files: { python: string; script: string },
  cancelled: () => boolean = () => false,
): Promise<{ ok: boolean; detail?: string }> {
  if (cancelled()) return { ok: false };
  let exited = false;
  let stderr = "";
  const child = spawn(
    files.python,
    plan.args,
    {
      cwd: path.dirname(files.script),
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env: studentEngineEnv(key),
    },
  );
  chatServer = child;
  chatOwnsServer = true;
  chatCheckpointStamp = studentCheckpointStamp(plan.checkpoint);
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderr = `${stderr}${String(chunk)}`.slice(-2_000);
  });
  const forget = () => {
    exited = true;
    if (chatServer === child) {
      chatServer = null;
      chatOwnsServer = false;
      chatCheckpointStamp = "";
    }
  };
  child.on("error", forget);
  child.on("exit", forget);
  if (child.pid) {
    try {
      os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      // Priority control is a nicety; the thread limit still protects the app.
    }
    child.unref();
  }
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (cancelled()) break;
    const state = await probeLocalEngine(LOCAL_FORGE_CHAT_PORT, key);
    if (state === "ours") return { ok: true };
    if (state === "foreign") break;
    if (exited) break;
    await delay(300);
  }
  if (chatServer === child) {
    try { child.kill(); } catch { /* already gone */ }
    chatServer = null;
    chatOwnsServer = false;
    chatCheckpointStamp = "";
  }
  const lines = stderr.trim().split(/\r?\n/).filter(Boolean);
  return { ok: false, detail: lines.length ? lines[lines.length - 1].slice(0, 300) : undefined };
}

/**
 * Start the Forge V1.0 chat engine once, then reuse it for every Forge turn. It serves StudioForge's
 * own student model from a local Python process; Qwen is only the teacher and is never started
 * here. If the user trains a newer checkpoint, the next turn restarts the student server so it
 * loads the new weights. Chat never waits for the Trainer's training budget.
 */
export async function ensureLocalForgeEngine(
  settings: LocalEngineResourceSettings = {},
  options: { gpu?: GpuRuntime | null } = {},
): Promise<void> {
  const generation = chatGeneration;
  const stopped = () => generation !== chatGeneration;
  const stoppedError = () => new Error("Forge V1.0's local engine was stopped.");
  const key = engineKeyOrThrow();
  const checkpoint = localForgeStudentCheckpoint();
  const state = await probeLocalEngine(LOCAL_FORGE_CHAT_PORT, key);
  if (state === "foreign") throw foreignEngineError(LOCAL_FORGE_CHAT_PORT);
  const needsReload = state === "ours" && chatOwnsServer && Boolean(checkpoint)
    && Boolean(chatCheckpointStamp) && chatCheckpointStamp !== studentCheckpointStamp(checkpoint);
  if (state === "ours" && !needsReload) return;
  if (stopped()) throw stoppedError();
  if (chatStarting) return chatStarting;
  const activeGeneration = chatGeneration;
  const activeStopped = () => activeGeneration !== chatGeneration;
  const task = (async () => {
    const script = studentServerScript();
    if (!checkpoint) {
      throw new Error(
        `Forge V1.0's own model is not trained yet. Run Train-Model.cmd on this PC to train StudioForge's own model, or put ${STUDENT_CHECKPOINT_FILE} in ${localForgeStudentDir()}.`,
      );
    }
    if (!fs.existsSync(script)) {
      throw new Error(
        `Forge V1.0's model server is missing from ${script}. Reinstall StudioForge, then retry.`,
      );
    }
    if (needsReload) {
      // Fresh weights: stop only the server this app started and wait until the port is free
      // before one server loads the new checkpoint. Concurrent turns share this same task.
      killChatServer();
      await waitForEngineDown(LOCAL_FORGE_CHAT_PORT, key);
      if (activeStopped()) throw stoppedError();
    }
    const python = studentPython();
    const threads = planStudentEngine(settings).threads;
    const cpuOnly = settings.deviceMode === "cpu" || (process.env.SF_STUDENT_DEVICE ?? "").trim().toLowerCase() === "cpu";
    // A saved CPU choice or a failed GPU start never pays for GPU detection again.
    const gpu = chatGpuBlocked || cpuOnly
      ? null
      : options.gpu !== undefined ? options.gpu : await detectGpuRuntime();
    if (activeStopped()) throw stoppedError();
    const pick = await chooseChatDevice({
      gpu,
      decisionBlocked: chatGpuBlocked,
      cpuOnly,
      python,
      checkpoint,
      checkpointStamp: studentCheckpointStamp(checkpoint),
      threads,
      studentDir: localForgeStudentDir(),
      benchmarkScript: path.join(trainerResourceDir(), "gpu_runtime.py"),
      benchmarkCwd: trainerResourceDir(),
      active: () => !activeStopped(),
    });
    if (activeStopped()) throw stoppedError();
    let result = await launchChatEngine(planStudentEngine(settings, { gpuDevice: pick.device }), key, { python: pick.python, script }, activeStopped);
    if (!result.ok && pick.device) {
      // A stop cancels a GPU start without a failure, so only a real failure blocks the GPU.
      if (activeStopped()) throw stoppedError();
      // A GPU start that fails (driver reset, out of video memory, a torch build without the
      // device) goes back to the CPU once, and this app session keeps the CPU from then on.
      chatGpuBlocked = true;
      result = await launchChatEngine(planStudentEngine(settings, { gpuDevice: "" }), key, { python, script }, activeStopped);
    }
    if (result.ok) return;
    if (activeStopped()) throw stoppedError();
    if ((await probeLocalEngine(LOCAL_FORGE_CHAT_PORT, key)) === "foreign") {
      throw foreignEngineError(LOCAL_FORGE_CHAT_PORT);
    }
    const detail = result.detail ? ` (${result.detail})` : "";
    throw new Error(`Forge V1.0's own model did not start${detail}. Try again, or choose another model.`);
  })().finally(() => {
    if (chatStarting === task) chatStarting = null;
  });
  chatStarting = task;
  return task;
}

/** Stop the student server process this app started, without touching the start generation. */
function killChatServer(): void {
  const current = chatServer;
  chatServer = null;
  chatOwnsServer = false;
  chatCheckpointStamp = "";
  if (!current) return;
  try {
    current.kill();
  } catch {
    // The server already exited.
  }
}

/** Stop only a student server this app started. A reused server belongs to another run. */
export function stopLocalForgeEngine(): void {
  chatGeneration += 1;
  stopChatGpuBenchmark();
  killChatServer();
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
    { cwd: localForgeEngineDir(), windowsHide: true, stdio: "ignore", env: teacherEngineEnv(key) },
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
