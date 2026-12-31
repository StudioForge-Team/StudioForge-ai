/*
 * Trainer: an automatic, user-sized training loop for two separate local targets. Forge 3D is
 * the 3D modeler: one spatial U-Net trained on every 3D scene in the corpus. Forge chat is the
 * local chat memory, trained from finished chats only. Turning the switch on starts passes
 * immediately and successful passes repeat with no cooldown; chat-only training runs at once
 * when new chat lessons arrive. Turning it off stops the current pass and the queue. The slider
 * is an average share of the machine, spent as a duty cycle so the trainer never pins a core or
 * spins the fans.
 *
 * The packaged trainer uses its own CPU PyTorch runtime, so this works on a clean PC. If a
 * system Python already has CUDA torch or torch-directml, the same trainer uses that GPU instead.
 */
import { app } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { trainerEnv, trainerPython } from "./trainerRuntime";
import { flushForgeChatLearning, forgeChatHasLessons, retrainForgeChat, setForgeChatTrainingEnabled } from "./forgeChatTraining";
import { cancelForgeOwnModelTraining, isForgeOwnModelTraining, OWN_MODEL_THREAD_CAP, runForgeOwnModelTraining } from "./forgeStudentTrainer";
import { detectGpuRuntime } from "./trainerGpu";
import { gpuTrainerBudget, trainerBudget } from "./trainerBudget";
import { savedDisplayName } from "./profile";
import { buildFocusScene, normalizeFocusPrompt, type FocusScene } from "./focusScene";
import { contributeDir, trainerDir } from "./storagePaths";
import { parseTrainerStepLine } from "./trainerOutput";
import {
  DEFAULT_TRAINING_TARGETS,
  normalizeTrainingTargets,
  trainingTargetArg,
  trainingTargetLabel,
  type TrainingTargets,
} from "./trainingTargets";

export type TrainingDeviceMode = "auto" | "gpu" | "cuda" | "directml" | "cpu";
export type ContributionSettings = {
  enabled: boolean;
  share: number;
  startAtLogin: boolean;
  runWhenClosed: boolean;
  /** Auto is the default; the other modes are deliberate hardware overrides. */
  deviceMode: TrainingDeviceMode;
  /** 0 allocates threads from the budget; a positive value pins the CPU thread count. */
  cpuThreadsOverride: number;
  /** VRAM ceiling for a GPU pass, capped at 80% so the desktop keeps headroom. */
  gpuMemoryShare: number;
  /** 0 uses the GPU/CPU default; otherwise a fixed training batch size. */
  batchSize: number;
  /** Forge 3D trains the 3D modeler; Forge chat trains local chat memory from finished chats only. */
  targets: TrainingTargets;
};
export type ContributionState = "off" | "starting" | "training" | "waiting" | "paused" | "blocked" | "background";
export type ContributionPoint = { at: number; step: number; loss: number; run?: string };
export type ContributionValidation = {
  at: number;
  step: number;
  text: number;
  image: number;
  emaText: number | null;
  emaImage: number | null;
};
export type ContributionStatus = ContributionSettings & {
  /** The Windows-only Python trainer is the only implementation of a contribution pass. */
  supported: boolean;
  /** The lifecycle of the automatic loop, separate from the persisted on/off switch. */
  state: ContributionState;
  /** Epoch time of the next scheduled pass; 0 while running, off, immediate, or chat-only idle. */
  nextRunAt: number;
  /** Epoch time of the last pass that exited, or 0 before the first one. */
  lastPassAt: number;
  /** Exit code of the last pass, or null before the first one. */
  lastExitCode: number | null;
  running: boolean;
  steps: number;
  target: number;
  /** Training loss from the most recent progress line. */
  loss: number | null;
  /** The latest held-out validation for this pass. */
  validation: ContributionValidation | null;
  /** Loss points from the current (or most recently finished) pass, oldest first. */
  history: ContributionPoint[];
  passStartedAt: number;
  batch: number;
  rate: number;
  gpu: string;
  device: "CPU" | "GPU";
  cpuThreads: number;
  /** Fraction of each step's compute time the trainer spends working; the rest sleeps. */
  duty: number;
  /** Average share of the whole machine, in percent. */
  machineShare: number;
  message: string;
  lastModel: string;
  /** The prompt a focused pass is training toward; blank for ordinary contribution passes. */
  focusPrompt: string;
  focusMatches: number;
  focusIou: number | null;
  /** A one-off prompt pass can run while the automatic training switch is off. */
  manual: boolean;
  focusSubject: string;
  focusFamily: string;
  focusRecognised: boolean;
};

// 10% of the machine is enough for a pass to make steady progress and still be invisible in Task
// Manager; the slider can raise it.
const DEFAULTS: ContributionSettings = {
  enabled: false,
  share: 10,
  startAtLogin: false,
  runWhenClosed: false,
  deviceMode: "auto",
  cpuThreadsOverride: 0,
  gpuMemoryShare: 80,
  batchSize: 0,
  targets: { ...DEFAULT_TRAINING_TARGETS },
};
const MAX_SHARE = 80;
/** The packaged trainer, its Python runtime and the Contribute launcher are Windows-only. */
const TRAINER_SUPPORTED = process.platform === "win32";
const DEVICE_MODES: TrainingDeviceMode[] = ["auto", "gpu", "cuda", "directml", "cpu"];
const BATCH_SIZES = new Set([0, 4, 8, 16, 32]);

function normalizeDeviceMode(value: unknown): TrainingDeviceMode {
  return DEVICE_MODES.includes(value as TrainingDeviceMode) ? value as TrainingDeviceMode : DEFAULTS.deviceMode;
}

function normalizeCpuThreads(value: unknown): number {
  return Math.min(64, Math.max(0, Math.round(Number(value)) || 0));
}

function normalizeGpuMemory(value: unknown): number {
  return Math.min(80, Math.max(20, Math.round(Number(value) / 5) * 5 || DEFAULTS.gpuMemoryShare));
}

function normalizeBatchSize(value: unknown): number {
  const batch = Math.round(Number(value)) || 0;
  return BATCH_SIZES.has(batch) ? batch : DEFAULTS.batchSize;
}
const settingsPath = () => path.join(app.getPath("userData"), "contribution.json");
let settings: ContributionSettings = { ...DEFAULTS };
let child: ChildProcessWithoutNullStreams | null = null;
let nextRunAt = 0;
let timer: NodeJS.Timeout | null = null;
/** A wake-up arrived during an in-flight start; run it as soon as that start settles. */
let nudgePending = false;
let status: ContributionStatus = {
  ...DEFAULTS,
  supported: TRAINER_SUPPORTED,
  state: "off",
  nextRunAt: 0,
  lastPassAt: 0,
  lastExitCode: null,
  running: false,
  steps: 0,
  target: 0,
  loss: null,
  validation: null,
  history: [],
  passStartedAt: 0,
  batch: 8,
  rate: 0,
  gpu: "",
  device: "CPU",
  cpuThreads: 1,
  duty: 1,
  machineShare: DEFAULTS.share,
  message: "",
  lastModel: "",
  focusPrompt: "",
  focusMatches: 0,
  focusIou: null,
  manual: false,
  focusSubject: "",
  focusFamily: "",
  focusRecognised: false,
};

type FocusRequest = FocusScene & { requestedAt: number };
let focusRequest: FocusRequest | null = null;
// A prompt pass is a deliberate one-off, so it may run even when the automatic loop is off.
let manualFocus = false;
/** True while a chat-only pass is rebuilding memory or training the own model. */
let chatPassRunning = false;
/** New chat lessons wait here until the next pass trains Forge V1.0, even when Forge 3D is on. */
let chatTrainPending = false;
/** Set by "Train own model" so the next automatic chat pass trains even when the lessons match. */
let chatTrainForce = false;
let gpuDisabled = false;
let starting = false;
let lockServer: net.Server | null = null;
let lockAcquiring = false;
let childSeq = 0;
let stopSeq = -1;
let runEpoch = 0;

function historyPath(): string {
  return path.join(contributeDir(), "history.json");
}

const backgroundMarkerPath = (): string => path.join(contributeDir(), "background-pass.json");

/**
 * A pass started before the window closed has no Electron parent. Its Python process writes a
 * marker with its PID and removes it on normal exit. Checking the PID prevents the next launch
 * from starting a second trainer on top of it; a dead PID means the marker is stale.
 */
function backgroundPassPid(): number | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(backgroundMarkerPath(), "utf8")) as Record<string, unknown>;
    const pid = Number(parsed.pid);
    const started = Number(parsed.started);
    if (!Number.isInteger(pid) || pid <= 0) {
      fs.rmSync(backgroundMarkerPath(), { force: true });
      return null;
    }
    // A pass is bounded to 15 minutes; a much older marker cannot be a live trainer.
    if (Number.isFinite(started) && Date.now() / 1_000 - started > 2_400) {
      fs.rmSync(backgroundMarkerPath(), { force: true });
      return null;
    }
    try {
      process.kill(pid, 0);
      return pid;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") return pid;
      fs.rmSync(backgroundMarkerPath(), { force: true });
      return null;
    }
  } catch {
    return null;
  }
}

function stopBackgroundPass(): void {
  const pid = backgroundPassPid();
  if (!pid) return;
  try { process.kill(pid); } catch { /* It may have just exited. */ }
  try { fs.rmSync(backgroundMarkerPath(), { force: true }); } catch { /* A read-only folder is harmless. */ }
}

function loadHistory() {
  try {
    const parsed = JSON.parse(fs.readFileSync(historyPath(), "utf8")) as Record<string, unknown>;
    const points = Array.isArray(parsed.history) ? parsed.history : [];
    status.history = points
      .filter((point): point is ContributionPoint => {
        if (!point || typeof point !== "object") return false;
        const row = point as Record<string, unknown>;
        return Number.isFinite(Number(row.at)) && Number.isFinite(Number(row.step)) && Number.isFinite(Number(row.loss));
      })
      .map((point) => ({ at: Number(point.at), step: Number(point.step), loss: Number(point.loss) }))
      .slice(-240);
    const validation = parsed.validation;
    if (validation && typeof validation === "object") {
      const row = validation as Record<string, unknown>;
      const image = Number(row.image);
      if (Number.isFinite(image)) {
        status.validation = {
          at: Number(row.at) || 0,
          step: Number(row.step) || 0,
          text: Number(row.text) || 0,
          image,
          emaText: row.emaText == null ? null : Number(row.emaText),
          emaImage: row.emaImage == null ? null : Number(row.emaImage),
        };
      }
    }
  } catch {
    // No history yet, or an older install wrote an incompatible file.
  }
}

function persistHistory() {
  try {
    fs.mkdirSync(path.dirname(historyPath()), { recursive: true });
    fs.writeFileSync(historyPath(), JSON.stringify({
      history: status.history.slice(-240),
      validation: status.validation,
      savedAt: new Date().toISOString(),
    }));
  } catch {
    // The chart is a convenience; a read-only folder must not break training.
  }
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath(), "utf8"));
    settings = {
      enabled: parsed.enabled === true,
      share: Math.min(MAX_SHARE, Math.max(5, Number(parsed.share) || DEFAULTS.share)),
      startAtLogin: parsed.startAtLogin === true,
      runWhenClosed: parsed.runWhenClosed === true,
      deviceMode: normalizeDeviceMode(parsed.deviceMode),
      cpuThreadsOverride: normalizeCpuThreads(parsed.cpuThreadsOverride),
      gpuMemoryShare: normalizeGpuMemory(parsed.gpuMemoryShare),
      batchSize: normalizeBatchSize(parsed.batchSize),
      targets: normalizeTrainingTargets(parsed.targets),
    };
  } catch {
    settings = { ...DEFAULTS };
  }
  setForgeChatTrainingEnabled(settings.targets.chat);
  // Catch up on saved chat lessons at launch, but do not train the bank alone on a fresh PC.
  chatTrainPending = settings.targets.chat && forgeChatHasLessons();
  loadHistory();
  status = { ...status, ...settings, state: settings.enabled ? "waiting" : "off", nextRunAt: 0 };
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
  } catch {
    // Settings live next to the app's other preferences; failing to write them is not fatal.
  }
}

/**
 * Windows shows the Run value's name in Task Manager and Settings, and Electron defaults that name
 * to its own AppUserModelId ("electron.app.<name>"). Use the product name instead, and clear the
 * Electron-branded values older builds registered so the startup list never exposes the runtime.
 */
const LOGIN_ITEM_NAME = "StudioForge AI";
const LEGACY_LOGIN_ITEM_NAMES = ["electron.app.StudioForge AI", "electron.app.Electron"];

function removeLegacyLoginItems() {
  const runKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
  for (const name of LEGACY_LOGIN_ITEM_NAMES) {
    try {
      spawn("reg.exe", ["delete", runKey, "/v", name, "/f"], { windowsHide: true, stdio: "ignore" }).on("error", () => {
        // A locked-down registry must not prevent the app from starting.
      });
    } catch {
      // Same: startup housekeeping is best effort.
    }
  }
}

function applyLoginItem() {
  if (!TRAINER_SUPPORTED) return;
  try {
    // A development copy runs from node_modules; registering it at login would start a bare
    // Electron with no app loaded. Only the installed build may own the startup entry.
    if (process.platform === "win32" && !app.isPackaged) return;
    app.setLoginItemSettings({
      openAtLogin: settings.startAtLogin,
      path: process.execPath,
      args: ["--contribute"],
      name: LOGIN_ITEM_NAME,
    });
    if (process.platform === "win32") removeLegacyLoginItems();
  } catch {
    // Login items are not available on every platform build.
  }
}

/**
 * The trainer lock is an OS-owned named pipe (or loopback socket). It is held for the whole
 * enabled session, not just while a child is alive, so the gap between passes cannot let a second
 * StudioForge copy start a competing pass. The operating system releases it if this app crashes or
 * is killed, which is why the next launch is not stuck behind a stale file.
 */
function acquireTrainerLock(): Promise<boolean> {
  if (lockServer?.listening) return Promise.resolve(true);
  if (lockAcquiring) return Promise.resolve(false);
  lockAcquiring = true;
  return new Promise((resolve) => {
    const target = process.platform === "win32"
      ? "\\\\.\\pipe\\studioforge-ai-trainer-v1"
      : { host: "127.0.0.1", port: 47_821 };
    const server = net.createServer((socket) => socket.end("busy"));
    let settled = false;
    const finish = (acquired: boolean) => {
      if (settled) return;
      settled = true;
      lockAcquiring = false;
      if (acquired) {
        lockServer = server;
        // The lock must not keep an otherwise idle Electron process alive.
        server.unref?.();
      } else {
        try { server.close(); } catch { /* The failed listener is already gone. */ }
      }
      resolve(acquired);
    };
    server.once("error", () => finish(false));
    server.listen(target, () => finish(true));
  });
}

function releaseTrainerLock() {
  const server = lockServer;
  lockServer = null;
  if (server) {
    try { server.close(); } catch { /* Already closed with the process. */ }
  }
}

function schedule(delayMs: number) {
  if (timer) clearTimeout(timer);
  const wait = Math.max(0, delayMs);
  nextRunAt = wait > 0 ? Date.now() + wait : 0;
  status.nextRunAt = nextRunAt;
  timer = setTimeout(() => {
    timer = null;
    void startRun();
  }, wait);
}

export async function startRun() {
  // GPU detection is asynchronous. Without this guard a second schedule fired while the first
  // probe is in flight can start a duplicate trainer before `child` exists.
  if ((!settings.enabled && !manualFocus) || child) return;
  if (starting) {
    // An in-flight start is between the asynchronous GPU probe and the spawn. Remember the
    // wake-up and run it as soon as that start settles, so no extra cooldown is added.
    nudgePending = true;
    return;
  }
  const backgroundPid = backgroundPassPid();
  if (backgroundPid) {
    status.running = false;
    status.state = "background";
    status.message = "a pass started before StudioForge closed is still training; the next pass starts when it finishes";
    schedule(10_000);
    return;
  }
  starting = true;
  const epoch = runEpoch;
  try {
    if (!(await acquireTrainerLock())) {
      if (epoch !== runEpoch || !settings.enabled) return;
      status.running = false;
      status.state = "blocked";
      status.message = "another StudioForge window is already training; this window will not start a second pass";
      schedule(15_000);
      return;
    }
    if (epoch !== runEpoch) return;
    if (!settings.enabled) {
      releaseTrainerLock();
      return;
    }
    await runPass(epoch);
  } finally {
    starting = false;
    if (nudgePending) {
      nudgePending = false;
      if (settings.enabled) schedule(0);
    }
  }
}

/**
 * Policy A: a pass inherits only the best accepted checkpoint, never an unfinished
 * experiment. Snapshot that checkpoint first so a bad pass, a crash or a corrupted write can
 * always be rolled back. The newest snapshot is kept.
 */
function snapshotRecoveryCheckpoint(checkpoint: string): void {
  try {
    const folder = path.join(trainerDir(), "recovery");
    fs.mkdirSync(folder, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(checkpoint, path.join(folder, `own-unet-${stamp}.pt`));
    const snapshots = fs.readdirSync(folder)
      .filter((name) => name.endsWith(".pt"))
      .sort()
      .reverse();
    for (const stale of snapshots.slice(1)) fs.rmSync(path.join(folder, stale), { force: true });
  } catch {
    // A recovery copy is insurance; a read-only trainer folder must not stop the pass.
  }
}

/**
 * A chat-only pass: rebuild the chat memory, then train Forge V1.0's own student model when the
 * lesson set changed (or when "Train own model" asked for a fresh pass). Training steps and loss
 * are reported in the same live status the 3D pass uses, so the Trainer shows real progress.
 */
type ChatPassOutcome = { ok: boolean; stopped: boolean };

async function runChatOnlyPass(share: number): Promise<ChatPassOutcome> {
  const previous = status;
  const seq = ++childSeq;
  chatPassRunning = true;
  status = {
    ...status,
    ...settings,
    state: "training",
    nextRunAt: 0,
    running: true,
    steps: 0,
    target: 0,
    loss: null,
    rate: 0,
    history: [],
    passStartedAt: Date.now(),
    message: "training Forge V1.0 from finished chats…",
    lastModel: "",
    manual: false,
    focusPrompt: "",
    focusMatches: 0,
    focusIou: null,
    focusSubject: "",
    focusFamily: "",
    focusRecognised: false,
  };
  let exitCode = 0;
  try {
    // A just-learned chat lesson already has a pending rebuild; flush it instead of training twice.
    const flushed = flushForgeChatLearning();
    const memoryMessage = flushed
      ? flushed.message || "Forge V1.0 chat memory is up to date."
      : retrainForgeChat().message || "Forge V1.0 chat memory is up to date.";
    status.message = memoryMessage;
    if (seq === stopSeq) return { ok: false, stopped: true };
    const cores = os.cpus()?.length ?? 4;
    const budget = trainerBudget(cores, share, settings.cpuThreadsOverride);
    const threads = Math.max(1, Math.min(OWN_MODEL_THREAD_CAP, budget.threads));
    const force = chatTrainForce;
    chatTrainForce = false;
    status.message = "training Forge V1.0 chat model…";
    const trained = await runForgeOwnModelTraining({
      force,
      threads,
      onProgress: (progress) => {
        if (seq === stopSeq) return;
        status.steps = progress.step;
        status.target = progress.target;
        status.loss = progress.loss;
        status.rate = progress.rate;
        status.message = progress.message;
        status.device = "CPU";
        status.cpuThreads = threads;
        if (progress.phase === "training" && progress.step > 0) {
          const point: ContributionPoint = { at: Date.now(), step: progress.step, loss: progress.loss ?? 0 };
          const last = status.history[status.history.length - 1];
          status.history = last?.step === point.step
            ? [...status.history.slice(0, -1), point].slice(-240)
            : [...status.history, point].slice(-240);
        }
      },
    });
    if (seq === stopSeq) return { ok: false, stopped: true };
    if (!trained.ok) {
      exitCode = 1;
      status.message = trained.message;
    } else {
      status.message = trained.message || memoryMessage;
    }
  } catch (error) {
    exitCode = 1;
    status.message = `Forge V1.0 training failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    chatPassRunning = false;
  }
  if (seq === stopSeq) return { ok: false, stopped: true };
  status = {
    ...status,
    // A finished chat pass leaves the last 3D steps, loss, validation and history untouched.
    steps: previous.steps,
    target: previous.target,
    loss: previous.loss,
    validation: previous.validation,
    history: previous.history,
    batch: previous.batch,
    rate: previous.rate,
    device: previous.device,
    gpu: previous.gpu,
    cpuThreads: previous.cpuThreads,
    duty: previous.duty,
    machineShare: previous.machineShare,
    running: false,
    state: settings.enabled ? "waiting" : "off",
    lastPassAt: Date.now(),
    lastExitCode: exitCode,
  };
  status.nextRunAt = 0;
  nextRunAt = 0;
  if (settings.enabled && exitCode === 0 && !status.message) {
    status.message = "Chat memory is up to date. New finished chats train it at once.";
  }
  // The caller owns any retry timer, so a chat failure cannot lose its retry behind a 3D pass.
  return { ok: exitCode === 0, stopped: false };
}

async function runPass(epoch: number) {
  if (epoch !== runEpoch || (!settings.enabled && !manualFocus) || child) return;
  if (Date.now() < nextRunAt) {
    schedule(nextRunAt - Date.now());
    return;
  }
  const cache = path.join(trainerDir(), "scenes_cache.npz");
  // A fresh PC has no corpus yet. The trainer can download and voxelise it itself, so the first
  // pass prepares the cache and the next pass trains. No manual setup or separate Python install.
  const preparing = !fs.existsSync(cache);
  const cores = os.cpus()?.length ?? 4;
  // The slider is an average share of this PC, not a number of cores to pin: the budget spends it
  // on one or two threads with a sleep between steps, so the machine stays quiet and cool.
  const share = Math.min(MAX_SHARE, Math.max(5, settings.share));
  const budget = trainerBudget(cores, share, settings.cpuThreadsOverride);
  const threads = budget.threads;
  // A pass may be shorter than the 500-step cross-PC rule. The model store accepts a short local
  // continuation only when its held-out score is at least as good, so a fresh run cannot replace
  // a better installed model just because its file is newer.
  const steps = budget.steps;
  // The U-Net is heavier than the old MLP. A 2,000-step pass is a realistic 15-minute slice on a
  // modest share; the trainer still stops at the wall-clock budget if the machine is slower.
  const unetSteps = Math.min(steps, 2_000);
  // A focused pass is deliberately shorter: it is a targeted correction, not a full day of
  // general training. The next automatic pass returns to the normal schedule.
  const focus = focusRequest && !preparing ? focusRequest : null;
  if (focus) focusRequest = null;
  const passSteps = focus ? Math.min(unetSteps, 1_200) : unetSteps;
  const targets = normalizeTrainingTargets(settings.targets);
  const targetLabel = trainingTargetLabel(targets);
  // With only Forge chat enabled, skip the 3D pass and the 3D corpus preparation. The chat pass
  // rebuilds chat memory and trains the Forge V1.0 own model on the local lessons.
  if (!targets.forge) {
    focusRequest = null;
    chatTrainPending = false;
    const chatPass = await runChatOnlyPass(share);
    if (chatPass.stopped || epoch !== runEpoch) return;
    if (!chatPass.ok && settings.enabled) schedule(30_000);
    return;
  }
  // A new chat lesson trains Forge V1.0's own model first, then the 3D pass continues. A queued
  // prompt pass keeps its place and chat training runs on the next pass.
  if (targets.chat && chatTrainPending && !focus) {
    chatTrainPending = false;
    const chatPass = await runChatOnlyPass(share);
    if (chatPass.stopped || epoch !== runEpoch || (!settings.enabled && !manualFocus) || child) return;
    // A hard chat failure stays pending so the next automatic pass retries it; 3D still runs.
    if (!chatPass.ok && targets.chat) chatTrainPending = true;
  }
  const outDir = contributeDir();
  fs.mkdirSync(outDir, { recursive: true });
  // A stale marker from a previous quit must never stop the next pass before it starts.
  const stopFile = path.join(outDir, "stop-request");
  try { fs.rmSync(stopFile, { force: true }); } catch { /* The folder may be new. */ }
  const runMarker = path.join(outDir, "background-pass.json");
  const out = path.join(outDir, "own-model.json");
  const qualityReport = path.join(outDir, "quality-report.json");
  const exportBefore = fs.existsSync(out) ? fs.statSync(out).mtimeMs : 0;
  const checkpoint = path.join(trainerDir(), "own-unet.pt");
  const installed = path.join(app.getPath("userData"), "own-model", "model.json");
  const trainerScript = (name: string): string => app.isPackaged
    ? path.join(process.resourcesPath, "trainer", name)
    : path.join(app.getAppPath(), "trainer", name);
  const prepareScript = trainerScript("train_anywhere.py");
  const unetScript = trainerScript("train_unet.py");
  const script = preparing ? prepareScript : unetScript;
  if (!fs.existsSync(script)) {
    status.state = "waiting";
    status.message = `trainer script missing at ${script}`;
    schedule(30 * 60_000);
    return;
  }

  // A system CUDA/DirectML Python trains the U-Net on the GPU. Corpus preparation also needs
  // scipy, so a GPU Python without it is used once the cache exists. Auto is the default; explicit
  // CPU/GPU/CUDA/DirectML modes restrict which runtime is eligible. Without a usable GPU runtime,
  // the packaged CPU runtime is still the complete offline fallback. A failed GPU pass retries CPU.
  const detected = settings.deviceMode !== "cpu" && !gpuDisabled ? await detectGpuRuntime() : null;
  const runtime = detected
    && settings.deviceMode !== "cpu"
    && (settings.deviceMode !== "cuda" || detected.device === "cuda")
    && (settings.deviceMode !== "directml" || detected.device === "directml")
    && (!preparing || detected.scipy)
    ? detected
    : null;
  if (epoch !== runEpoch || !settings.enabled || child) return;
  const gpu = runtime !== null;
  const deviceBudget = gpu ? gpuTrainerBudget(share) : budget;
  const batch = settings.batchSize > 0 ? settings.batchSize : gpu ? 16 : 8;
  // Force the Python selector to match the explicit preference. Auto and GPU let Python choose
  // CUDA before DirectML; a forced runtime is passed through so it cannot silently pick another.
  const deviceArg = !gpu
    ? "cpu"
    : settings.deviceMode === "cuda"
      ? "cuda"
      : settings.deviceMode === "directml"
        ? "directml"
        : "auto";
  const python = runtime?.python ?? trainerPython();
  const resume = fs.existsSync(checkpoint);
  // The checkpoint is the best accepted model. Starting from it is the whole of Policy A:
  // failed experiments never accumulate, and the previous accepted model is recoverable.
  if (resume) snapshotRecoveryCheckpoint(checkpoint);
  const args = preparing
    ? [
        prepareScript,
        "--steps", String(steps),
        "--batch", "16",
        "--amp", "off",
        "--loader-workers", "0",
        "--cache", cache,
        "--data", path.join(trainerDir(), "data"),
        "--gpu-share", String(settings.gpuMemoryShare),
        "--out", out,
        "--label", "community contribution",
        "--display-name", savedDisplayName(),
        "--provider", "local",
        "--workers", String(threads),
        "--duty", String(deviceBudget.duty),
        "--minutes", "15",
        "--run-marker", runMarker,
        "--prepare-only",
      ]
    : [
        unetScript,
        "--cache", cache,
        "--out", checkpoint,
        "--steps", String(passSteps),
        "--batch", String(batch),
        // A continuation needs a fine-tuning step. 4e-4 was strong enough to move the raw weights
        // down before EMA caught up; 1.5e-4 improved the held-out score in the measured run.
        "--lr", resume ? "0.00015" : "0.0008",
        "--threads", String(threads),
        // Auto and GPU let Python select CUDA, then DirectML. Explicit modes are passed through;
        // the budget's share controls duty while the GPU memory setting caps VRAM separately.
        "--device", deviceArg,
        "--gpu-share", String(settings.gpuMemoryShare),
        "--duty", String(deviceBudget.duty),
        "--label", focus ? "prompt training" : "community contribution",
        "--display-name", savedDisplayName(),
        "--provider", "local",
        // A prompt pass needs tighter feedback; a general pass can spend the saved validation
        // time on optimizer steps instead. A fifteen-minute pass only fits a few evaluations,
        // and each one runs both raw and EMA weights over the held-out split.
        "--eval-every", focus ? "250" : "750",
        ...(focus ? [
          "--focus-prompt", focus.prompt,
          "--focus-file", focus.file,
          "--focus-scenes", "96",
        ] : []),
        // Forge 3D is the single 3D modeler target; its Python pass trains on every 3D scene.
        "--targets", trainingTargetArg(targets), // always "forge" on this branch
        // A pass is a fixed, quiet slice of the day. Closing the app drops this marker; the
        // trainer stops at the next step, validates and saves instead of being killed mid-pass.
        "--stop-file", stopFile,
        // A pass is a fixed, quiet slice of the day. The trainer stops at this wall-clock budget,
        // validates, and exports only a checkpoint that actually improved held-out IoU.
        "--minutes", "15",
        "--run-marker", runMarker,
        "--export-json", out,
        // Automatic quality checks after the pass: geometry, texture, prompt/reference
        // agreement and whether the generated mesh is actually usable.
        "--test-report", qualityReport,
        "--test-samples", "8",
      ];
  if (!preparing) {
    if (resume) args.push("--resume", checkpoint);
    else if (fs.existsSync(installed)) args.push("--init-from-model", installed);
  }

  // Task Manager shows a bare python.exe as "Python". The launcher carries the
  // StudioForge Contribute name and its opt-out description, and forwards the trainer's output.
  // A system GPU Python cannot run through that CPU launcher, so it is spawned directly.
  const launcher = !gpu && app.isPackaged
    ? path.join(process.resourcesPath, "StudioForge Contribute.exe")
    : !gpu ? path.join(app.getAppPath(), "build", "StudioForge Contribute.exe") : "";
  const command = launcher && fs.existsSync(launcher) ? launcher : python;
  nextRunAt = 0;
  status = {
    ...status,
    ...settings,
    state: "training",
    nextRunAt: 0,
    running: true,
    steps: 0,
    target: preparing ? 0 : passSteps,
    loss: null,
    validation: null,
    history: [],
    passStartedAt: Date.now(),
    batch: preparing ? 16 : batch,
    rate: 0,
    device: gpu ? "GPU" : "CPU",
    gpu: gpu ? runtime?.gpuName ?? "GPU" : "",
    cpuThreads: threads,
    duty: deviceBudget.duty,
    machineShare: deviceBudget.machineShare,
    message: preparing
      ? `preparing the first training corpus on ${gpu ? runtime?.gpuName ?? "GPU" : budget.label}`
      : focus
        ? `prompt training · ${focus.prompt} · ${passSteps.toLocaleString()} steps · ${deviceBudget.label} · batch ${batch}`
        : `training ${targetLabel} · ${passSteps.toLocaleString()} steps · ${deviceBudget.label} · batch ${batch}`,
    lastModel: preparing ? "" : out,
    focusPrompt: focus?.prompt ?? "",
    focusMatches: 0,
    focusIou: null,
    manual: manualFocus && !settings.enabled,
    focusSubject: focus?.subject ?? "",
    focusFamily: focus?.family ?? "",
    focusRecognised: focus?.recognised ?? false,
  };
  // A new pass starts a new curve; clear the persisted previous-pass points immediately.
  persistHistory();
  const seq = ++childSeq;
  let thisChild: ChildProcessWithoutNullStreams | null = null;
  try {
    thisChild = spawn(command, args, {
      cwd: app.isPackaged ? os.homedir() : app.getAppPath(),
      windowsHide: true,
      // A pass may outlive the window when the user enables "Keep training after closing".
      // Detaching gives it its own process group; the normal close path still stops it unless
      // that option is on.
      detached: true,
      env: trainerEnv({
        OMP_NUM_THREADS: String(threads),
        MKL_NUM_THREADS: String(threads),
        OPENBLAS_NUM_THREADS: String(threads),
        NUMEXPR_NUM_THREADS: String(threads),
        VECLIB_MAXIMUM_THREADS: String(threads),
        OMP_WAIT_POLICY: "PASSIVE",
        KMP_BLOCKTIME: "0",
      }, { portable: !gpu }),
    });
    child = thisChild;
    // Keep the trainer below the UI. Windows schedules it with the normal process priority
    // otherwise, which is what made tab switches and typing hitch during a CPU pass.
    if (thisChild.pid) {
      try {
        os.setPriority(thisChild.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Priority control is a nicety; the thread cap still protects the app.
      }
    }
  } catch (error) {
    status.running = false;
    manualFocus = false;
    if (!settings.enabled) {
      status.state = "off";
      status.message = `could not start the prompt pass: ${String(error)}`;
      return;
    }
    status.state = "waiting";
    status.message = `could not start the trainer: ${String(error)}`;
    schedule(30_000);
    return;
  }
  if (!thisChild) return;
  const gpuLine = /gpu ([\w \-]+)/i;
  const deviceLine = /device (cuda(?::\d+)?|directml|privateuseone(?::\d+)?|cpu)\b/i;
  // A chunk can split a log line. Keep the tail until the newline arrives so a loss or validation
  // point is never lost (or counted twice) by the monitor.
  let stdoutBuffer = "";
  const inspect = (line: string) => {
    const step = parseTrainerStepLine(line);
    if (step) {
      status.steps = step.steps;
      status.target = step.target;
      status.rate = step.rate;
      status.loss = step.loss;
      const point: ContributionPoint = { at: Date.now(), step: step.steps, loss: step.loss };
      const last = status.history[status.history.length - 1];
      status.history = last?.step === point.step
        ? [...status.history.slice(0, -1), point].slice(-240)
        : [...status.history, point].slice(-240);
      persistHistory();
    }
    const validation = /(?:final\s+)?validation text IoU ([\d.]+)\s*·\s*image\+text IoU ([\d.]+)(?:\s*·\s*EMA text ([\d.]+)\s*\/\s*image\+text ([\d.]+))?/i.exec(line);
    if (validation) {
      status.validation = {
        at: Date.now(),
        step: status.steps,
        text: Number(validation[1]),
        image: Number(validation[2]),
        emaText: validation[3] === undefined ? null : Number(validation[3]),
        emaImage: validation[4] === undefined ? null : Number(validation[4]),
      };
      persistHistory();
    }
    const focusCount = /focus prompt .*? · ([\d,]+) matching scenes/i.exec(line);
    if (focusCount) status.focusMatches = Number(focusCount[1].replace(/,/g, "")) || 0;
    const focusScore = /focus IoU ([\d.]+)/i.exec(line);
    if (focusScore) status.focusIou = Number(focusScore[1]);
    const gpu = gpuLine.exec(line);
    if (gpu) status.gpu = gpu[1].trim();
    const selected = deviceLine.exec(line);
    if (selected) status.device = selected[1].toLowerCase() === "cpu" ? "CPU" : "GPU";
  };
  thisChild.stdout.on("data", (chunk: Buffer) => {
    stdoutBuffer += chunk.toString();
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() ?? "";
    for (const line of lines) inspect(line);
  });
  const logPath = path.join(outDir, "contribute.log");
  fs.appendFileSync(logPath, `\n--- ${new Date().toISOString()} ${preparing ? steps : unetSteps} steps, ${threads} threads, ${gpu ? `${runtime?.gpuName ?? "GPU"} (GPU)` : "CPU"} · ${Math.round(deviceBudget.duty * 100)}% duty ---\n`);
  thisChild.stdout.on("data", (chunk: Buffer) => fs.appendFileSync(logPath, chunk.toString()));
  thisChild.stderr.on("data", (chunk: Buffer) => fs.appendFileSync(logPath, chunk.toString()));
  thisChild.on("exit", (code) => {
    // A stop that this app requested is not a failed GPU pass. The stop handler already set the
    // paused/off state and the next wake-up; do not overwrite it or poison the GPU runtime.
    if (seq !== childSeq) return;
    if (child === thisChild) child = null;
    status.running = false;
    if (seq === stopSeq) return;
    status.lastPassAt = Date.now();
    status.lastExitCode = code;
    fs.appendFileSync(logPath, `exit ${code ?? "?"}\n`);
    if (!settings.enabled) {
      // The first prompt pass on a fresh PC prepares the corpus. Keep the queued prompt alive
      // for the training pass that follows instead of dropping it when preparation succeeds.
      if (manualFocus && focusRequest && code === 0) {
        status.state = "waiting";
        status.message = "training data is ready; starting the prompt pass";
        schedule(0);
        return;
      }
      manualFocus = false;
      status.state = "off";
      status.message = "Prompt pass finished. Automatic training is off.";
      status.nextRunAt = 0;
      nextRunAt = 0;
      return;
    }
    status.state = "waiting";
    if (code === 0 && preparing) {
      status.message = "training data is ready; starting the first training pass";
      schedule(0);
      return;
    }
    if (code === 0) {
      // The contribution folder is watched directly. Copying the 55 MB export into imports as
      // well made the watcher parse two identical models after every pass, which stalled the UI.
      const exported = fs.existsSync(out) && fs.statSync(out).mtimeMs > exportBefore + 500;
      status.message = exported
        ? "Trainer improved the model; the model is installing now"
        : "Trainer pass finished; kept the better checkpoint";
    } else {
      if (gpu) {
        gpuDisabled = true;
        status.message = `GPU pass stopped (exit ${code ?? "?"}); retrying on CPU`;
      } else {
        status.message = `training stopped (exit ${code ?? "?"}); retrying shortly`;
      }
    }
    // Continuous training while the switch is on, with no cooldown after a successful pass.
    // A failed pass waits 30 seconds before it retries.
    schedule(code === 0 ? 0 : 30_000);
  });
}

function stopRun() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (child) {
    // Mark this exact child as intentionally stopped before killing it. Its exit event must not
    // look like a failed GPU pass or overwrite the paused state set below.
    stopSeq = childSeq;
    try {
      child.kill();
    } catch {
      // Already gone.
    }
    child = null;
  }
  if (chatPassRunning) {
    // The chat pass is awaited in-process: mark it stopped and cancel its own-model job.
    stopSeq = childSeq;
    cancelForgeOwnModelTraining();
  }
  runEpoch += 1;
  status.running = false;
  // A manual stop pauses this pass; the persisted training switch is still on, so the loop
  // continues with the next pass. Turning the switch off is what stops training entirely.
  if (settings.enabled) {
    status.state = "paused";
    status.message = "paused; next pass starts now";
    schedule(0);
  } else {
    manualFocus = false;
    status.state = "off";
    status.message = "Training is off.";
    status.nextRunAt = 0;
    nextRunAt = 0;
  }
}

export function registerContribution() {
  load();
  applyLoginItem();
  if (!TRAINER_SUPPORTED) {
    status.state = "off";
    status.message = "Trainer is available on Windows only.";
    return;
  }
  // Enabled training is active for as long as StudioForge is open, not only after a button.
  if (settings.enabled) {
    status.state = "waiting";
    status.message = "training is on; starting the first pass";
    schedule(0);
  } else {
    status.state = "off";
    status.message = "Training is off.";
  }
}

export function contributionStatus(): ContributionStatus {
  return {
    ...status,
    ...settings,
    supported: TRAINER_SUPPORTED,
  };
}

/** Current Trainer hardware limits; Local AI reads these for its own engine server. */
export function trainingResourceSettings(): {
  deviceMode: TrainingDeviceMode;
  share: number;
  cpuThreadsOverride: number;
  gpuMemoryShare: number;
} {
  return {
    deviceMode: settings.deviceMode,
    share: settings.share,
    cpuThreadsOverride: settings.cpuThreadsOverride,
    gpuMemoryShare: settings.gpuMemoryShare,
  };
}

/**
 * Queue one prompt-specific pass. The planner creates the target shape here, while the UI is
 * waiting, so a bad prompt fails with a clear message before the trainer is restarted. Automatic
 * training remains the fallback: the focus request is consumed by one pass and then cleared.
 */
export async function startFocusTraining(rawPrompt: string): Promise<ContributionStatus> {
  if (!TRAINER_SUPPORTED) {
    status.message = "Trainer is available on Windows only.";
    return contributionStatus();
  }
  if (!normalizeTrainingTargets(settings.targets).forge) {
    status.message = "Turn on Forge 3D training to train a prompt.";
    return contributionStatus();
  }
  const prompt = normalizeFocusPrompt(rawPrompt);
  if (prompt.length < 3) {
    status.message = "Type a prompt with at least a subject.";
    return contributionStatus();
  }
  let scene: FocusScene;
  try {
    scene = await buildFocusScene(prompt);
  } catch (error) {
    status.message = error instanceof Error ? error.message : String(error);
    return contributionStatus();
  }
  focusRequest = { ...scene, requestedAt: Date.now() };
  manualFocus = !settings.enabled;
  status.focusPrompt = scene.prompt;
  status.focusMatches = 0;
  status.focusSubject = scene.subject;
  status.focusFamily = scene.family;
  status.focusRecognised = scene.recognised;
  status.state = "starting";
  const focusMessage = `prompt training queued for “${scene.prompt}”`;
  status.message = focusMessage;
  if (child || starting) {
    // A focused correction is more useful than finishing the current general pass. The current
    // child is stopped through the normal stop path; the queued pass starts as soon as it exits.
    stopRun();
    manualFocus = !settings.enabled;
    status.state = "starting";
    status.message = focusMessage;
  }
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  nextRunAt = 0;
  status.nextRunAt = 0;
  schedule(0);
  return contributionStatus();
}

export function saveContribution(next: Partial<ContributionSettings>): ContributionStatus {
  if (next.enabled === true && !TRAINER_SUPPORTED) {
    status.message = "Trainer is available on Windows only.";
    return contributionStatus();
  }
  const wasEnabled = settings.enabled;
  const deviceChanged = next.deviceMode !== undefined && next.deviceMode !== settings.deviceMode;
  const previousTargets = normalizeTrainingTargets(settings.targets);
  settings = {
    enabled: next.enabled ?? settings.enabled,
    share: next.share === undefined ? settings.share : Math.min(MAX_SHARE, Math.max(5, Math.round(next.share))),
    startAtLogin: next.startAtLogin ?? settings.startAtLogin,
    runWhenClosed: next.runWhenClosed ?? settings.runWhenClosed,
    deviceMode: normalizeDeviceMode(next.deviceMode ?? settings.deviceMode),
    cpuThreadsOverride: next.cpuThreadsOverride === undefined
      ? settings.cpuThreadsOverride
      : normalizeCpuThreads(next.cpuThreadsOverride),
    gpuMemoryShare: next.gpuMemoryShare === undefined
      ? settings.gpuMemoryShare
      : normalizeGpuMemory(next.gpuMemoryShare),
    batchSize: next.batchSize === undefined ? settings.batchSize : normalizeBatchSize(next.batchSize),
    targets: next.targets === undefined ? settings.targets : normalizeTrainingTargets(next.targets),
  };
  const targetsChanged = previousTargets.forge !== settings.targets.forge || previousTargets.chat !== settings.targets.chat;
  setForgeChatTrainingEnabled(settings.targets.chat);
  if (!settings.targets.chat) chatTrainPending = false;
  else if (!previousTargets.chat && forgeChatHasLessons()) chatTrainPending = true;
  if (!settings.targets.forge) {
    focusRequest = null;
    status.focusPrompt = "";
  }
  // A GPU failure disables GPU passes for the session so the next pass can finish on CPU. Choosing
  // a different explicit device is a user request to retry; do not keep the old failure stuck.
  if (deviceChanged && settings.deviceMode !== "cpu") gpuDisabled = false;
  persist();
  applyLoginItem();
  if (settings.enabled && !wasEnabled) {
    status.state = "starting";
    status.message = "training is on; starting the first pass";
    schedule(0);
  } else if (settings.enabled && targetsChanged && !child && !starting && status.state !== "training") {
    // A target change starts the next pass at once. A running pass finishes normally first.
    status.state = "starting";
    status.message = "training targets updated; starting the next pass";
    schedule(0);
  } else if (!settings.enabled) {
    focusRequest = null;
    manualFocus = false;
    stopRun();
    stopBackgroundPass();
    releaseTrainerLock();
    status.state = "off";
    status.message = "Training is off.";
    status.nextRunAt = 0;
    nextRunAt = 0;
    status.focusPrompt = "";
  }
  return contributionStatus();
}

export function stopContribution() {
  stopRun();
  // Stopping the loop cancels the fresh timer that stopRun queued for the next pass.
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  nextRunAt = 0;
  status = { ...status, state: "off", running: false, nextRunAt: 0, message: "Training stopped." };
  stopBackgroundPass();
  // Closing the app releases ownership so the next launch can train immediately.
  releaseTrainerLock();
}

/**
 * Quit path: ask the active trainer to stop after its current step, give it time to run the
 * normal final validation and checkpoint save, then kill it only if it overruns. Unlike
 * stopContribution this never schedules another pass, because the app is going away.
 */
export async function finishContribution(timeoutMs = 30_000): Promise<void> {
  // Explicit opt-in: leave one pass running after the window is gone. If a pass is already
  // active, it simply continues; if the loop is between passes, start the next one now. The
  // trainer has its own pass budget, so this cannot become an endless background process.
  if (settings.enabled && settings.runWhenClosed) {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    nextRunAt = 0;
    status.nextRunAt = 0;
    if (backgroundPassPid()) {
      status.state = "background";
      status.message = "a pass started before StudioForge closed is still training in the background";
      return;
    }
    if (!child && !starting) void startRun();
    const deadline = Date.now() + Math.min(10_000, Math.max(1_000, timeoutMs));
    while (starting && !child && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
    if (child) {
      status = {
        ...status,
        ...settings,
        state: "training",
        nextRunAt: 0,
        message: "the current pass continues after StudioForge closes",
      };
      return;
    }
    // The pass could not start (locked or disabled). Fall through to the normal stop path.
  }
  runEpoch += 1;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (chatPassRunning) {
    stopSeq = childSeq;
    cancelForgeOwnModelTraining();
  }
  stopSeq = childSeq;
  const marker = path.join(contributeDir(), "stop-request");
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, new Date().toISOString());
  } catch {
    // A read-only training folder should not prevent the app from closing.
  }
  const deadline = Date.now() + Math.max(500, timeoutMs);
  // Also wait out an in-flight start: it may be between GPU detection and spawn, where it
  // cannot see the marker yet.
  while ((starting || child) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  if (child) {
    try { child.kill(); } catch { /* Already gone. */ }
    child = null;
  }
  releaseTrainerLock();
  nextRunAt = 0;
  status = {
    ...status,
    ...settings,
    state: "off",
    running: false,
    nextRunAt: 0,
    message: "app closed; training stopped",
  };
}

/** A fresh data import or new chat lesson starts the next pass at once. */
export function nudgeContribution() {
  if (!settings.enabled || child) return;
  if (starting) {
    nudgePending = true;
    return;
  }
  schedule(0);
}

/**
 * "Train own model" button: train Forge V1.0's own student model now on this PC.
 * With chat-only automatic training on, the next chat pass does the training so its steps and loss
 * show in the Automatic training card. Otherwise a standalone job runs and reports in the own-model
 * card. Either way the new checkpoint replaces the active one only after it passes the check.
 */
export function startForgeStudentTraining(): { ok: boolean; message: string } {
  if (!TRAINER_SUPPORTED) {
    return { ok: false, message: "The own-model trainer runs on Windows only." };
  }
  if (isForgeOwnModelTraining()) {
    return {
      ok: true,
      message: "Forge V1.0 own-model training is already running. Steps, loss and the check result appear in the Automatic training card and in this card.",
    };
  }
  const targets = normalizeTrainingTargets(settings.targets);
  if (settings.enabled && targets.chat && !targets.forge) {
    chatTrainForce = true;
    if (starting) nudgePending = true;
    schedule(0);
    return {
      ok: true,
      message: "Forge V1.0 own-model training starts now. Steps, loss and the check result appear in the Automatic training card.",
    };
  }
  if (settings.targets.chat) chatTrainPending = false;
  const cores = os.cpus()?.length ?? 4;
  const share = Math.min(MAX_SHARE, Math.max(5, settings.share));
  const budget = trainerBudget(cores, share, settings.cpuThreadsOverride);
  const threads = Math.max(1, Math.min(OWN_MODEL_THREAD_CAP, budget.threads));
  void runForgeOwnModelTraining({ force: true, threads });
  return {
    ok: true,
    message: "Forge V1.0 own-model training started on this PC. Steps, loss and the check result appear in this card.",
  };
}

/** New chat lessons wake automatic training; chat lessons train even while Forge 3D is on. */
export function nudgeForgeChatContribution() {
  if (!settings.targets.chat) return;
  chatTrainPending = true;
  if (!settings.enabled) return;
  // A running 3D pass schedules the next pass when it exits, which trains the pending chats.
  if (child) return;
  if (starting) {
    nudgePending = true;
    return;
  }
  schedule(0);
}
