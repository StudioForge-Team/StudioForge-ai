/**
 * Trains Forge V1.0's own student model on this PC inside StudioForge.
 *
 * The chat target used to rebuild only its lesson index, so nothing visible trained and the
 * Trainer looked stuck. This job does real training: it builds a local lesson file from the
 * bundled lesson bank plus the user's finished chat lessons, continues the student model with
 * PyTorch on the bundled CPU runtime, runs the code/logic/plain-answer gate, and promotes the
 * new checkpoint only when it passes. The next chat then loads the new checkpoint.
 *
 * One job runs at a time. Progress is exposed in forgeOwnModelJobStatus() and through the
 * onProgress callback the automatic chat pass uses to show steps and loss.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { app } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readForgeChatLessonsForTraining } from "./forgeChatTraining";
import { planForgeChatLesson } from "./forgeChatTeacher";
import { localForgeStudentDir, localForgeStudentCheckpoint, trainerResourceDir } from "./localForgeEngine";
import { portableTrainerPython, trainerEnv, trainerPython } from "./trainerRuntime";
import { detectGpuRuntime } from "./trainerGpu";
import type { ForgeOwnModelInfo, ForgeOwnModelPass, ForgeOwnModelVerifyResult } from "./forgeTypes";

/** Steps and learning rate of one bounded local training pass (about 290 seconds on 6 threads
 * for the 25M-parameter own model; the earlier 3M model took about 75 seconds).
 * A gentle continuation keeps the gate passing; 60 steps at 1e-4 passed it in the measured run. */
export const OWN_MODEL_PASS_STEPS = 60;
/** Chat lessons get extra sampling weight so new speech and thinking plans move the weights. */
export const OWN_MODEL_CHAT_WEIGHT = 8;
const OWN_MODEL_OWN_WEIGHT = 8;
/** Room for new words from chats and lessons, so plans train as words instead of byte fallback. */
export const OWN_MODEL_VOCAB_LIMIT = 2048;
const OWN_MODEL_LR = "0.0001";
// The 25M model needs about 5 minutes for 60 steps on 6 threads; leave room for slower CPUs.
const OWN_MODEL_MAX_MINUTES = 15;
// A GPU pass gets a shorter budget. If a small card cannot finish all steps in this time,
// the same pass runs again on the CPU, which finishes the full 60 steps reliably.
const OWN_MODEL_GPU_MINUTES = 6;
const OWN_MODEL_CONTEXT = 1536;
const CHECKPOINT_FILE = "forge-student.pt";
const NEXT_CHECKPOINT_FILE = "forge-student.next.pt";
const LESSONS_FILE = "lessons.local.jsonl";
const STATE_FILE = "training-state.json";
const LOG_FILE = "training.log";
/** Recent finished passes kept in training-state.json, newest first. */
const HISTORY_MAX = 12;

export type ForgeOwnModelJobPhase = "idle" | "training" | "checking" | "done" | "error";

export type ForgeOwnModelJobState = {
  running: boolean;
  phase: ForgeOwnModelJobPhase;
  /** Current optimizer step of the running pass. */
  step: number;
  /** Steps the running pass aims for. */
  target: number;
  loss: number | null;
  rate: number;
  /** Lessons in the local training file: bank plus chat lessons. */
  lessons: number;
  /** Lessons that came from the user's finished chats. */
  chatLessons: number;
  /** Chat lessons whose kind is speech. */
  chatSpeech: number;
  /** Chat lessons with a first-person thinking plan. */
  chatPlans: number;
  threads: number;
  startedAt: number;
  finishedAt: number;
  /** Gate result of the last finished pass: true passed, false rejected, null not checked. */
  passed: boolean | null;
  /** True when the last finished pass replaced the active checkpoint. */
  promoted: boolean | null;
  message: string;
};

export type ForgeOwnModelProgress =
  | { phase: "training"; step: number; target: number; loss: number | null; rate: number; message: string }
  | { phase: "checking"; step: number; target: number; loss: number | null; rate: number; message: string };

export type ForgeOwnModelTrainResult = {
  /** True when the job ended normally: it trained and checked, or found nothing new to train. */
  ok: boolean;
  /** True when PyTorch training ran in this job. */
  trained: boolean;
  /** True when a new checkpoint passed the gate and is now the active one. */
  promoted: boolean;
  cancelled?: boolean;
  message: string;
};

export type ForgeOwnModelTrainOptions = {
  force?: boolean;
  threads: number;
  onProgress?: (progress: ForgeOwnModelProgress) => void;
};

type LessonRow = { messages: Array<{ role: string; content: string }>; stage: string; think?: string; weight?: number };
type TrainingState = {
  hash: string;
  at: number;
  lessons: number;
  chatLessons: number;
  steps: number;
  passed: boolean;
  chatSpeech: number;
  chatPlans: number;
  loss: number | null;
  message: string;
  /** Recent finished passes, newest first, so the Trainer shows results after a restart. */
  history?: ForgeOwnModelPass[];
};

const IDLE_MESSAGE = "No own-model training has run yet in this app.";

let job: ForgeOwnModelJobState = {
  running: false,
  phase: "idle",
  step: 0,
  target: 0,
  loss: null,
  rate: 0,
  lessons: 0,
  chatLessons: 0,
  chatSpeech: 0,
  chatPlans: 0,
  threads: 0,
  startedAt: 0,
  finishedAt: 0,
  passed: null,
  promoted: null,
  message: IDLE_MESSAGE,
};

let activeChild: ChildProcessWithoutNullStreams | null = null;
let cancelRequested = false;
let running: Promise<ForgeOwnModelTrainResult> | null = null;

export function forgeOwnModelJobStatus(): ForgeOwnModelJobState {
  return { ...job };
}

export function isForgeOwnModelTraining(): boolean {
  return running !== null;
}

/** Ask the running pass and its gate to stop. They resolve with cancelled: true. */
export function cancelForgeOwnModelTraining(): void {
  if (!running) return;
  cancelRequested = true;
  const child = activeChild;
  if (child) {
    try {
      child.kill();
    } catch {
      // The child already exited.
    }
  }
}

/** Start one training job, or return the job that is already running. */
export function runForgeOwnModelTraining(options: ForgeOwnModelTrainOptions): Promise<ForgeOwnModelTrainResult> {
  if (running) return running;
  cancelRequested = false;
  const task = executeTraining(options)
    .catch((error: unknown): ForgeOwnModelTrainResult => {
      const message = `Forge V1.0 own-model training failed: ${error instanceof Error ? error.message : String(error)}`;
      job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
      return { ok: false, trained: true, promoted: false, message };
    })
    .finally(() => {
      activeChild = null;
      running = null;
    });
  running = task;
  return task;
}

function trainerDir(): string {
  return trainerResourceDir();
}

/** The bundled lesson bank: beside the trainer scripts when packaged, resources/ in a checkout. */
function bankPath(): string {
  const candidates = [
    path.join(trainerDir(), "forge-lessons.json"),
    path.join(trainerDir(), "..", "resources", "forge-lessons.json"),
    path.join(path.dirname(trainerDir()), "resources", "forge-lessons.json"),
  ];
  try {
    candidates.push(path.join(app.getAppPath(), "resources", "forge-lessons.json"));
  } catch {
    // The app path is unavailable outside Electron.
  }
  return candidates.find((file) => fs.existsSync(file)) ?? "";
}

function studentDir(): string {
  const folder = localForgeStudentDir();
  fs.mkdirSync(folder, { recursive: true });
  return folder;
}

function logLine(folder: string, text: string): void {
  try {
    fs.appendFileSync(path.join(folder, LOG_FILE), text);
  } catch {
    // A read-only student folder must not stop training; the status message still reports it.
  }
}

function lessonRow(user: unknown, answer: unknown, think: unknown, stage: string, weight = 1): LessonRow | null {
  const ask = String(user ?? "").trim();
  const reply = String(answer ?? "").trim();
  if (!ask || !reply) return null;
  const row: LessonRow = {
    messages: [{ role: "user", content: ask }, { role: "assistant", content: reply }],
    stage,
  };
  const plan = String(think ?? "").trim();
  if (plan) row.think = plan;
  if (weight > 1) row.weight = weight;
  return row;
}

function chatLessonNote(lessons: { chatLessons: number; chatSpeech: number; chatPlans: number }): string {
  if (lessons.chatLessons <= 0) return "0 from your chats";
  return `${lessons.chatLessons} from your chats, including ${lessons.chatSpeech} speech and ${lessons.chatPlans} thinking plans`;
}

/** Build the local lesson file from the bundled bank, the chat lessons and any own lessons. */
function buildLessonFile(folder: string): { file: string; hash: string; lessons: number; chatLessons: number; chatSpeech: number; chatPlans: number; bankLessons: number } {
  const rows: LessonRow[] = [];
  const seen = new Set<string>();
  const add = (row: LessonRow | null): boolean => {
    if (!row) return false;
    const key = row.messages[0].content.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    rows.push(row);
    return true;
  };
  let bankLessons = 0;
  try {
    const bankFile = bankPath();
    if (bankFile) {
      const bank = JSON.parse(fs.readFileSync(bankFile, "utf8")) as {
        lessons?: Array<Record<string, unknown>>;
      };
      for (const item of bank.lessons ?? []) {
        if (add(lessonRow(item.user, item.answer, item.think, String(item.stage || "bank")))) bankLessons += 1;
      }
    }
  } catch {
    // A missing or damaged bank is reported before training starts.
  }
  let chatLessons = 0;
  let chatSpeech = 0;
  let chatPlans = 0;
  try {
    // Both the chat index and the neural trainer now read the same normalized lessons.
    for (const lesson of readForgeChatLessonsForTraining()) {
      const kind = lesson.kind;
      // Coding chat lessons keep their script placement prose; speech, planning and building
      // lessons are never cut down to a code block.
      const stage = kind === "coding" ? "roblox-chat" : kind;
      const think = lesson.think.trim() || planForgeChatLesson(lesson.question, kind, lesson.answer);
      if (add(lessonRow(lesson.question, lesson.answer, think, stage, OWN_MODEL_CHAT_WEIGHT))) {
        chatLessons += 1;
        if (kind === "speech") chatSpeech += 1;
        if (think) chatPlans += 1;
      }
    }
  } catch {
    // No finished chat lessons yet.
  }
  try {
    const own = path.join(folder, "lessons.jsonl");
    if (fs.existsSync(own)) {
      for (const line of fs.readFileSync(own, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        const item = JSON.parse(line) as { messages?: Array<{ role?: string; content?: string }>; think?: string; stage?: string };
        const messages = item.messages ?? [];
        const ask = messages.find((m) => m.role === "user")?.content;
        const reply = messages.find((m) => m.role === "assistant")?.content;
        add(lessonRow(ask, reply, item.think, String(item.stage || "own"), OWN_MODEL_OWN_WEIGHT));
      }
    }
  } catch {
    // A damaged own lesson file is skipped; the bank and chat lessons still train.
  }
  const content = rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : "");
  const file = path.join(folder, LESSONS_FILE);
  fs.writeFileSync(file, content, "utf8");
  const hash = crypto.createHash("sha1").update(content).digest("hex");
  return { file, hash, lessons: rows.length, chatLessons, chatSpeech, chatPlans, bankLessons };
}

/** Build the exact local lesson file a training pass uses; exposed for verification checks. */
export function buildForgeOwnModelLessonFile(folder: string): ReturnType<typeof buildLessonFile> {
  fs.mkdirSync(folder, { recursive: true });
  return buildLessonFile(folder);
}

/** One pass record from a state file, or null when the record is damaged. */
function cleanPass(value: unknown): ForgeOwnModelPass | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const at = typeof raw.at === "number" ? raw.at : NaN;
  if (!Number.isFinite(at) || at <= 0) return null;
  const loss = raw.loss == null ? null : Number(raw.loss);
  const count = (input: unknown): number => {
    const number = Math.round(Number(input) || 0);
    return Number.isFinite(number) && number > 0 ? number : 0;
  };
  return {
    at,
    steps: count(raw.steps),
    lessons: count(raw.lessons),
    chatLessons: count(raw.chatLessons),
    chatSpeech: count(raw.chatSpeech),
    chatPlans: count(raw.chatPlans),
    loss: loss != null && Number.isFinite(loss) ? loss : null,
    passed: raw.passed === true,
  };
}

/** Newest first, one valid entry per finish time, capped. */
function cleanHistory(rows: unknown, max = HISTORY_MAX): ForgeOwnModelPass[] {
  if (!Array.isArray(rows)) return [];
  const seen = new Set<number>();
  const result: ForgeOwnModelPass[] = [];
  for (const row of rows) {
    const pass = cleanPass(row);
    if (!pass || seen.has(pass.at)) continue;
    seen.add(pass.at);
    result.push(pass);
  }
  return result.sort((a, b) => b.at - a.at).slice(0, max);
}

/** Add a finished pass to the recent list: newest first, one entry per time, capped. */
export function appendForgeOwnModelPass(
  history: ForgeOwnModelPass[],
  pass: ForgeOwnModelPass,
  max = HISTORY_MAX,
): ForgeOwnModelPass[] {
  const clean = cleanPass(pass);
  const rows = cleanHistory(history, max);
  if (!clean) return rows;
  return cleanHistory([clean, ...rows.filter((item) => item.at !== clean.at)], max);
}

/** Every finished pass saved in training-state.json, newest first. */
export function readForgeOwnModelHistory(folder: string): ForgeOwnModelPass[] {
  return readState(folder)?.history ?? [];
}

function readState(folder: string): TrainingState | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(folder, STATE_FILE), "utf8")) as Partial<TrainingState> & { history?: unknown };
    if (typeof parsed.hash !== "string" || typeof parsed.message !== "string") return null;
    const count = (input: unknown): number => {
      const number = Math.round(Number(input) || 0);
      return Number.isFinite(number) && number > 0 ? number : 0;
    };
    const at = Number(parsed.at) || 0;
    const state: TrainingState = {
      hash: parsed.hash,
      at,
      lessons: count(parsed.lessons),
      chatLessons: count(parsed.chatLessons),
      chatSpeech: count(parsed.chatSpeech),
      chatPlans: count(parsed.chatPlans),
      steps: count(parsed.steps),
      passed: parsed.passed === true,
      loss: parsed.loss == null ? null : Number(parsed.loss),
      message: parsed.message,
    };
    let history = cleanHistory(parsed.history);
    if (!history.length && at > 0) {
      // A state file from before pass history existed still shows its last pass.
      const pass = cleanPass({
        at,
        steps: state.steps,
        lessons: state.lessons,
        chatLessons: state.chatLessons,
        chatSpeech: state.chatSpeech,
        chatPlans: state.chatPlans,
        loss: state.loss,
        passed: state.passed,
      });
      history = pass ? [pass] : [];
    }
    state.history = history;
    return state;
  } catch {
    return null;
  }
}

function writeState(folder: string, state: TrainingState): void {
  const previous = readState(folder);
  const history = appendForgeOwnModelPass(previous?.history ?? [], {
    at: state.at,
    steps: state.steps,
    lessons: state.lessons,
    chatLessons: state.chatLessons,
    chatSpeech: state.chatSpeech,
    chatPlans: state.chatPlans,
    loss: state.loss,
    passed: state.passed,
  });
  try {
    fs.writeFileSync(path.join(folder, STATE_FILE), JSON.stringify({ ...state, history }, null, 2), "utf8");
  } catch {
    // The stamp is an optimization; training still works if it cannot be written.
  }
}

function formatLoss(value: number | null): string {
  return value == null ? "?" : value.toFixed(2);
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    child.once("error", () => finish(null));
    child.once("close", (code) => finish(code));
  });
}

function childEnv(threads: number, options: { portable?: boolean } = {}): NodeJS.ProcessEnv {
  const count = String(threads);
  return trainerEnv({
    OMP_NUM_THREADS: count,
    MKL_NUM_THREADS: count,
    OPENBLAS_NUM_THREADS: count,
    NUMEXPR_NUM_THREADS: count,
    VECLIB_MAXIMUM_THREADS: count,
    OMP_WAIT_POLICY: "PASSIVE",
    KMP_BLOCKTIME: "0",
  }, { portable: options.portable ?? Boolean(portableTrainerPython()) });
}

type GpuBenchmark = {
  ok?: boolean;
  gpu?: string;
  device?: string;
  gpu_python?: string;
  cpu_seconds?: number | null;
  gpu_seconds?: number | null;
  use_gpu?: boolean;
  cached?: boolean;
  error?: string;
};

const GPU_BENCHMARK_FILE = "gpu-benchmark.json";

function readGpuBenchmark(folder: string): GpuBenchmark | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(folder, GPU_BENCHMARK_FILE), "utf8")) as GpuBenchmark;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    // No speed check saved yet, or it cannot be read.
    return null;
  }
}

/** Time one real training step on the CPU and on the GPU Python, and log the check. */
function runGpuBenchmark(python: string, folder: string, dir: string, gpuPython: string, checkpoint: string, env: NodeJS.ProcessEnv): Promise<GpuBenchmark | null> {
  const script = path.join(dir, "gpu_runtime.py");
  if (!fs.existsSync(script)) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let timer: NodeJS.Timeout | undefined;
    const child = spawn(python, [script, "--benchmark", "--python", gpuPython, "--checkpoint", checkpoint], {
      cwd: dir,
      windowsHide: true,
      env,
    });
    const finish = (value: GpuBenchmark | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (activeChild === child) activeChild = null;
      resolve(value);
    };
    activeChild = child;
    timer = setTimeout(() => {
      try { child.kill(); } catch { /* Already gone. */ }
      logLine(folder, "--- GPU speed check timed out after 240 seconds\n");
      finish(null);
    }, 240_000);
    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout = `${stdout}${String(chunk)}`.slice(-40_000);
    });
    child.stderr.on("data", (chunk: Buffer | string) => logLine(folder, chunk.toString()));
    child.once("error", (error) => {
      logLine(folder, `--- GPU speed check could not start: ${error.message}\n`);
      finish(null);
    });
    child.once("close", () => {
      if (cancelRequested) {
        finish(null);
        return;
      }
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        try {
          const value = JSON.parse(lines[index]) as GpuBenchmark;
          if (value && typeof value === "object" && !Array.isArray(value)) {
            finish(value);
            return;
          }
        } catch {
          // Not the final JSON line.
        }
      }
      finish(null);
    });
  });
}

function emitProgress(options: ForgeOwnModelTrainOptions, progress: ForgeOwnModelProgress): void {
  try {
    options.onProgress?.(progress);
  } catch {
    // A status listener must never stop training.
  }
}

/** Own-model training threads: 16 on a modern many-core CPU (the training budget still sets the real share). */
export const OWN_MODEL_THREAD_CAP = 16;

async function executeTraining(options: ForgeOwnModelTrainOptions): Promise<ForgeOwnModelTrainResult> {
  const folder = studentDir();
  const dir = trainerDir();
  const threads = Math.max(1, Math.min(OWN_MODEL_THREAD_CAP, Math.round(Number(options.threads)) || 2));
  const lessons = buildLessonFile(folder);
  if (lessons.bankLessons < 100) {
    const message = "The bundled Forge lesson bank was not found, so the own model did not train. Reinstall StudioForge, then retry.";
    job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
    return { ok: false, trained: false, promoted: false, message };
  }
  const previous = readState(folder);
  if (!options.force && previous && previous.hash === lessons.hash) {
    const message = previous.passed
      ? `Chat memory and the Forge V1.0 own model are up to date on ${lessons.lessons} lessons (${chatLessonNote(lessons)}); the last new checkpoint passed its check. New finished chats train them on the next automatic pass.`
      : `Chat memory is up to date on ${lessons.lessons} lessons (${chatLessonNote(lessons)}). The last new own-model checkpoint did not pass its check, so the previous checkpoint stays; new finished chats train it again on the next automatic pass.`;
    job = {
      ...job,
      running: false,
      phase: "done",
      step: 0,
      target: 0,
      loss: previous.loss,
      rate: 0,
      lessons: lessons.lessons,
      chatLessons: lessons.chatLessons,
      chatSpeech: lessons.chatSpeech,
      chatPlans: lessons.chatPlans,
      threads,
      finishedAt: Date.now(),
      passed: previous.passed,
      promoted: null,
      message,
    };
    return { ok: true, trained: false, promoted: false, message };
  }
  const userCheckpoint = path.join(folder, CHECKPOINT_FILE);
  const seedCheckpoint = path.join(dir, CHECKPOINT_FILE);
  const base = fs.existsSync(userCheckpoint) ? userCheckpoint : seedCheckpoint;
  const next = path.join(folder, NEXT_CHECKPOINT_FILE);
  const python = trainerPython();
  const trainScript = path.join(dir, "forge_student.py");
  const checkScript = path.join(dir, "check_student.py");
  if (!fs.existsSync(base)) {
    const message = "Forge V1.0's own model cannot train because no checkpoint file was found. Reinstall StudioForge, then retry.";
    job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
    return { ok: false, trained: false, promoted: false, message };
  }
  if (!fs.existsSync(trainScript) || !fs.existsSync(checkScript)) {
    const message = "The own-model trainer files are missing from this install. Reinstall StudioForge, then retry.";
    job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
    return { ok: false, trained: false, promoted: false, message };
  }
  for (const stale of [next, `${next}.tmp`, `${userCheckpoint}.tmp`]) {
    try { fs.rmSync(stale, { force: true }); } catch { /* Nothing to remove. */ }
  }
  const steps = OWN_MODEL_PASS_STEPS;
  // The bundled runtime is CPU-only. When another Python on this PC carries CUDA or
  // torch-directml, use it only when a one-time speed check shows the GPU is not slower
  // than the CPU; the saved result is reused on later passes. SF_STUDENT_DEVICE=cpu skips
  // the GPU, and SF_STUDENT_DEVICE=directml (or cuda / gpu) forces it. If a GPU attempt
  // fails or cannot finish all steps in its time budget, the pass runs again on the CPU.
  const deviceEnv = process.env.SF_STUDENT_DEVICE?.trim().toLowerCase() ?? "";
  const forceGpu = ["gpu", "auto", "cuda", "directml"].includes(deviceEnv);
  let gpu = deviceEnv === "cpu" ? null : await detectGpuRuntime();
  const startedAt = Date.now();
  if (gpu && !forceGpu) {
    const detected = gpu;
    let bench = readGpuBenchmark(folder);
    const cached = Boolean(bench && bench.gpu === detected.gpuName && bench.device === detected.device && typeof bench.use_gpu === "boolean");
    if (!cached) {
      job = {
        running: true,
        phase: "training",
        step: 0,
        target: steps,
        loss: null,
        rate: 0,
        lessons: lessons.lessons,
        chatLessons: lessons.chatLessons,
        chatSpeech: lessons.chatSpeech,
        chatPlans: lessons.chatPlans,
        threads,
        startedAt,
        finishedAt: 0,
        passed: null,
        promoted: null,
        message: `checking ${detected.device} GPU (${detected.gpuName}) speed once before training Forge V1.0 own model`,
      };
      emitProgress(options, { phase: "training", step: 0, target: steps, loss: null, rate: 0, message: job.message });
      logLine(folder, `\n--- ${new Date().toISOString()} GPU speed check: ${detected.device} GPU (${detected.gpuName}) with ${detected.python} against the CPU\n`);
      bench = await runGpuBenchmark(python, folder, dir, detected.python, base, childEnv(threads));
      if (cancelRequested) {
        const message = "Forge V1.0 own-model training stopped. The current checkpoint is unchanged.";
        job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
        return { ok: false, trained: false, promoted: false, cancelled: true, message };
      }
      if (bench && typeof bench.cpu_seconds === "number" && typeof bench.gpu_seconds === "number") {
        logLine(folder, `--- GPU speed check: GPU ${bench.gpu_seconds}s per step, CPU ${bench.cpu_seconds}s per step\n`);
      }
    }
    if (!bench) {
      logLine(folder, `--- GPU speed check failed; training on CPU (set SF_STUDENT_DEVICE=${detected.device} to force the GPU)\n`);
      gpu = null;
    } else if (bench.use_gpu !== true) {
      logLine(folder, `--- GPU is slower than the CPU; training on CPU (set SF_STUDENT_DEVICE=${detected.device} to force the GPU)\n`);
      gpu = null;
    } else {
      logLine(folder, `--- GPU speed check: using the ${detected.device} GPU\n`);
    }
  } else if (gpu && forceGpu) {
    logLine(folder, `--- SF_STUDENT_DEVICE=${deviceEnv}: using the ${gpu.device} GPU (${gpu.gpuName})\n`);
  }
  const gpuLabel = gpu ? `${gpu.device} GPU (${gpu.gpuName})` : "";
  job = {
    running: true,
    phase: "training",
    step: 0,
    target: steps,
    loss: null,
    rate: 0,
    lessons: lessons.lessons,
    chatLessons: lessons.chatLessons,
    chatSpeech: lessons.chatSpeech,
    chatPlans: lessons.chatPlans,
    threads,
    startedAt,
    finishedAt: 0,
    passed: null,
    promoted: null,
    message: `training Forge V1.0 own model: ${steps} steps on ${lessons.lessons} lessons (${chatLessonNote(lessons)})${gpu ? ` on ${gpuLabel}` : ""}`,
  };
  logLine(folder, `\n--- ${new Date().toISOString()} train ${steps} steps, lr ${OWN_MODEL_LR}, ${threads} threads, ${lessons.lessons} lessons (${chatLessonNote(lessons)}), device ${gpu ? `${gpuLabel} with ${gpu.python}` : "CPU"}, base ${base}\n`);
  emitProgress(options, { phase: "training", step: 0, target: steps, loss: null, rate: 0, message: job.message });

  // forge_student.py shuffles its lesson batches from --seed. A fixed seed made every pass on
  // the same lesson file train in the same order, so one failing order failed on every retry
  // even when the new weights only missed the gate by a little. Each pass now gets its own
  // seed, and the gate check still decides whether the new weights replace the checkpoint.
  const passSeed = Math.floor(Date.now() % 2147483647) || 1;
  logLine(folder, `pass seed ${passSeed}\n`);
  type TrainAttempt = { python: string; device: string; label: string; portable: boolean; maxMinutes: number; isGpu: boolean };
  const attempts: TrainAttempt[] = [];
  if (gpu) {
    attempts.push({ python: gpu.python, device: gpu.device, label: gpuLabel, portable: false, maxMinutes: OWN_MODEL_GPU_MINUTES, isGpu: true });
  }
  attempts.push({ python, device: "cpu", label: "CPU", portable: Boolean(portableTrainerPython()), maxMinutes: OWN_MODEL_MAX_MINUTES, isGpu: false });
  let trainCode: number | null = null;
  let lastLoss: number | null = null;
  let finalStep = 0;
  for (let index = 0; index < attempts.length && !cancelRequested; index += 1) {
    const attempt = attempts[index];
    lastLoss = null;
    finalStep = 0;
    try { fs.rmSync(next, { force: true }); } catch { /* Already gone. */ }
    const attemptStartedAt = Date.now();
    logLine(folder, `--- ${new Date().toISOString()} train on ${attempt.label} (${attempt.python})\n`);
    const args = [
      trainScript,
      "--lessons", lessons.file,
      "--checkpoint", next,
      "--resume", base,
      "--context", String(OWN_MODEL_CONTEXT),
      "--device", attempt.device,
      "--seed", String(passSeed),
      "--steps", String(steps),
      "--batch", "8",
      "--lr", OWN_MODEL_LR,
      "--warmup", "10",
      "--save-every", "50",
      "--keep-final",
      "--holdout-every", "0",
      "--eval-every", "10000",
      "--log-every", "10",
      "--threads", String(threads),
      "--max-minutes", String(attempt.maxMinutes),
      "--weight-decay", "0.01",
      "--length-weight", "1.0",
      "--prompt-dropout", "0.15",
      "--vocab-limit", String(OWN_MODEL_VOCAB_LIMIT),
    ];
    const trainChild = spawn(attempt.python, args, {
      cwd: dir,
      windowsHide: true,
      env: childEnv(threads, { portable: attempt.portable }),
    });
    activeChild = trainChild;
    let buffer = "";
    trainChild.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        logLine(folder, `${line}\n`);
        const match = /^step\s+(\d+)\s+loss\s+([0-9.]+)/i.exec(line);
        if (!match) continue;
        const step = Number(match[1]);
        const loss = Number(match[2]);
        if (!Number.isFinite(step) || step <= 0) continue;
        finalStep = step;
        if (Number.isFinite(loss)) lastLoss = loss;
        const elapsed = Math.max(0.05, (Date.now() - attemptStartedAt) / 1000);
        job = {
          ...job,
          step,
          loss: lastLoss,
          rate: Math.round((step / elapsed) * 100) / 100,
          message: `training Forge V1.0 own model (${attempt.label}): step ${step} of ${steps}, loss ${lastLoss == null ? "…" : lastLoss.toFixed(2)}`,
        };
        emitProgress(options, { phase: "training", step, target: steps, loss: lastLoss, rate: job.rate, message: job.message });
      }
    });
    trainChild.stderr.on("data", (chunk: Buffer) => logLine(folder, chunk.toString()));
    try {
      trainCode = await waitForExit(trainChild);
    } finally {
      activeChild = null;
    }
    if (cancelRequested) break;
    // A GPU attempt that hits its time budget still exits 0 with a partial checkpoint;
    // only a pass that reached every step counts as complete.
    const complete = trainCode === 0 && fs.existsSync(next) && (!attempt.isGpu || finalStep >= steps);
    if (complete) break;
    try { fs.rmSync(next, { force: true }); } catch { /* Already gone. */ }
    if (index + 1 < attempts.length) {
      const fallback = attempts[index + 1];
      const reason = trainCode === 0
        ? `finished ${finalStep} of ${steps} steps in ${attempt.maxMinutes} minutes`
        : `stopped early (exit ${trainCode ?? "?"})`;
      logLine(folder, `--- ${attempt.label} training ${reason}; retrying on ${fallback.label}\n`);
      job = {
        ...job,
        step: 0,
        loss: null,
        rate: 0,
        message: `retrying Forge V1.0 own model training on ${fallback.label}: ${steps} steps`,
      };
      emitProgress(options, { phase: "training", step: 0, target: steps, loss: null, rate: 0, message: job.message });
    }
  }
  if (cancelRequested) {
    try { fs.rmSync(next, { force: true }); } catch { /* Already gone. */ }
    const message = "Forge V1.0 own-model training stopped. The current checkpoint is unchanged.";
    job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
    return { ok: false, trained: true, promoted: false, cancelled: true, message };
  }
  if (trainCode !== 0 || !fs.existsSync(next)) {
    try { fs.rmSync(next, { force: true }); } catch { /* Already gone. */ }
    const message = `Forge V1.0 own-model training stopped early (exit ${trainCode ?? "?"}). The current checkpoint is unchanged.`;
    job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
    return { ok: false, trained: true, promoted: false, message };
  }
  const trainedSteps = finalStep || steps;
  const elapsed = Math.max(0.05, (Date.now() - startedAt) / 1000);
  job = {
    ...job,
    phase: "checking",
    step: trainedSteps,
    loss: lastLoss,
    rate: Math.round((trainedSteps / elapsed) * 100) / 100,
    message: `checking the new Forge V1.0 own model after ${trainedSteps} steps (loss ${lastLoss == null ? "…" : formatLoss(lastLoss)})`,
  };
  emitProgress(options, { phase: "checking", step: trainedSteps, target: steps, loss: lastLoss, rate: job.rate, message: job.message });

  logLine(folder, `--- ${new Date().toISOString()} gate check ${next}\n`);
  const gateChild = spawn(python, [checkScript, "--checkpoint", next, "--lessons", lessons.file], {
    cwd: dir,
    windowsHide: true,
    env: childEnv(threads),
  });
  activeChild = gateChild;
  gateChild.stdout.on("data", (chunk: Buffer) => logLine(folder, chunk.toString()));
  gateChild.stderr.on("data", (chunk: Buffer) => logLine(folder, chunk.toString()));
  let gateCode: number | null = null;
  try {
    gateCode = await waitForExit(gateChild);
  } finally {
    activeChild = null;
  }
  if (cancelRequested) {
    try { fs.rmSync(next, { force: true }); } catch { /* Already gone. */ }
    const message = "Forge V1.0 own-model training stopped during the check. The current checkpoint is unchanged.";
    job = { ...job, running: false, phase: "error", finishedAt: Date.now(), message };
    return { ok: false, trained: true, promoted: false, cancelled: true, message };
  }
  const passed = gateCode === 0;
  let promoted = false;
  let message: string;
  if (passed) {
    const temp = `${userCheckpoint}.tmp`;
    fs.copyFileSync(next, temp);
    fs.renameSync(temp, userCheckpoint);
    try { fs.rmSync(next, { force: true }); } catch { /* Already gone. */ }
    promoted = true;
    message = `Forge V1.0 own model trained ${trainedSteps} steps on ${lessons.lessons} lessons (${chatLessonNote(lessons)}), loss ${formatLoss(lastLoss)}, and passed its check. Your next chat uses the new checkpoint.`;
  } else {
    try { fs.rmSync(next, { force: true }); } catch { /* Already gone. */ }
    message = `Forge V1.0 own model ran ${trainedSteps} steps on ${lessons.lessons} lessons (${chatLessonNote(lessons)}; loss ${formatLoss(lastLoss)}), but the new weights did not pass the code, logic and plain-answer check, so the previous checkpoint stays.`;
  }
  logLine(folder, `--- ${new Date().toISOString()} result: ${passed ? "passed and promoted" : "rejected by the check"}\n`);
  writeState(folder, {
    hash: lessons.hash,
    at: Date.now(),
    lessons: lessons.lessons,
    chatLessons: lessons.chatLessons,
    chatSpeech: lessons.chatSpeech,
    chatPlans: lessons.chatPlans,
    steps: trainedSteps,
    passed,
    loss: lastLoss,
    message,
  });
  job = {
    ...job,
    running: false,
    phase: "done",
    finishedAt: Date.now(),
    passed,
    promoted,
    message,
  };
  return { ok: true, trained: true, promoted, message };
}

let verifying: Promise<ForgeOwnModelVerifyResult> | null = null;

function mapModelInfo(raw: Record<string, unknown>): ForgeOwnModelInfo {
  const checks = raw.checks && typeof raw.checks === "object"
    ? raw.checks as Record<string, unknown>
    : {};
  return {
    engine: String(raw.engine || ""),
    architecture: String(raw.architecture || ""),
    framework: String(raw.framework || ""),
    params: Number(raw.params) || 0,
    layers: Number(raw.layers) || 0,
    heads: Number(raw.heads) || 0,
    dim: Number(raw.dim) || 0,
    hidden: Number(raw.hidden) || 0,
    context: Number(raw.context) || 0,
    vocab: Number(raw.vocab) || 0,
    planStage: raw.plan_stage === true,
    initialization: String(raw.initialization || ""),
    baseModel: typeof raw.base_model === "string" ? raw.base_model : null,
    targetModel: String(raw.target_model || ""),
    method: String(raw.method || ""),
    trainedSteps: Number(raw.trained_steps) || 0,
    weightsSha256: String(raw.weights_sha256 || ""),
    forwardOk: checks.forward_pass === true,
    inputDependent: checks.input_dependent === true,
    generationOk: checks.generation === true,
    finiteWeights: checks.finite_weights === true,
    nonzeroWeights: checks.nonzero_weights === true,
    checkpoint: String(raw.checkpoint || ""),
  };
}

/** Load the active checkpoint with bundled PyTorch and prove it is a real working transformer. */
export function verifyForgeOwnModel(): Promise<ForgeOwnModelVerifyResult> {
  if (verifying) return verifying;
  const task = runModelVerification()
    .catch((error: unknown): ForgeOwnModelVerifyResult => ({
      ok: false,
      message: `Forge V1.0 model verification failed: ${error instanceof Error ? error.message : String(error)}`,
    }))
    .finally(() => {
      verifying = null;
    });
  verifying = task;
  return task;
}

function runModelVerification(): Promise<ForgeOwnModelVerifyResult> {
  if (running) {
    return Promise.resolve({ ok: false, message: "Forge V1.0 is training now. Verify the model when training ends." });
  }
  const checkpoint = localForgeStudentCheckpoint();
  if (!checkpoint) {
    return Promise.resolve({ ok: false, message: "No Forge V1.0 checkpoint was found. Train the model or reinstall StudioForge." });
  }
  const dir = trainerDir();
  const script = path.join(dir, "forge_student.py");
  if (!fs.existsSync(script)) {
    return Promise.resolve({ ok: false, message: "The Forge V1.0 model script is missing from this install. Reinstall StudioForge." });
  }
  if (!fs.existsSync(checkpoint)) {
    return Promise.resolve({ ok: false, message: "The active Forge V1.0 checkpoint file was not found. Train the model or reinstall StudioForge." });
  }
  const python = trainerPython();
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn(python, [script, "--verify", "--load", checkpoint], {
      cwd: dir,
      windowsHide: true,
      env: childEnv(2),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const finish = (result: ForgeOwnModelVerifyResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* Already gone. */ }
      finish({ ok: false, message: "Forge V1.0 model verification timed out after 180 seconds." });
    }, 180_000);
    child.stdout.on("data", (chunk: Buffer | string) => {
      stdout = `${stdout}${String(chunk)}`.slice(-40_000);
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderr = `${stderr}${String(chunk)}`.slice(-4_000);
    });
    child.once("error", (error) => {
      finish({ ok: false, message: `Could not start the bundled PyTorch runtime: ${error.message}` });
    });
    child.once("close", (code) => {
      let parsed: Record<string, unknown> | null = null;
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      for (let index = lines.length - 1; index >= 0 && !parsed; index -= 1) {
        try {
          const value: unknown = JSON.parse(lines[index]);
          if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
        } catch {
          // Not the final JSON line.
        }
      }
      if (code !== 0 || !parsed || parsed.ok !== true || parsed.verified !== true) {
        const raw = parsed && typeof parsed.error === "string"
          ? parsed.error
          : (stderr.trim().split(/\r?\n/).filter(Boolean).pop() || `verification exited with code ${code ?? "?"}`);
        const reason = raw.replace(/\s+/g, " ").trim().slice(0, 240) || "verification failed";
        finish({ ok: false, message: `The active checkpoint did not pass verification: ${reason}` });
        return;
      }
      const info = mapModelInfo(parsed);
      const complete = info.engine === "pytorch-transformer" && info.params >= 20_000_000 && info.layers > 0
        && info.weightsSha256.length === 64 && info.forwardOk && info.inputDependent
        && info.generationOk && info.finiteWeights && info.nonzeroWeights;
      if (!complete) {
        finish({ ok: false, message: "The active checkpoint did not pass PyTorch verification." });
        return;
      }
      finish({
        ok: true,
        message: "Finite weights, forward pass, input dependence and generation probes all passed.",
        info,
      });
    });
  });
}
