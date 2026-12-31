import { execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { GpuRuntime } from "./trainerGpu";

/**
 * Hardware choices for Forge V1.0 chat: CPU threads for the own-model student server, and the
 * GPU device decision.
 *
 * The student server (trainer/forge_student_server.py) accepts --device cuda or --device directml.
 * A GPU is used only when the one-time chat speed check in trainer/gpu_runtime.py
 * (--benchmark-chat) shows short real generations on the GPU Python are within 15% of the bundled
 * CPU runtime, or when SF_STUDENT_DEVICE forces a GPU. gpu_runtime.py writes
 * gpu-chat-benchmark.json in the student folder; readChatGpuBenchmark() reads the same fields
 * (version, gpu, device, gpu_python, threads, checkpoint stamp), so a saved choice skips the
 * check on later starts. The formats must stay in step: test/trainerGpu.test.cjs checks the TS
 * reader against a file written by the real Python command.
 */
export type LocalStudentGpuDevice = "" | "cuda" | "directml";
export const GPU_DEVICE_LABELS: Record<Exclude<LocalStudentGpuDevice, "">, string> = {
  cuda: "CUDA",
  directml: "DirectML",
};

const CHAT_THREAD_CAP = 32;
/** CPUs up to this many threads give chat every thread; larger CPUs keep two free for the app. */
const CHAT_THREAD_FREE_UP_TO = 10;
const CHAT_THREAD_HEADROOM = 2;
const CHAT_GPU_BENCHMARK_FILE = "gpu-chat-benchmark.json";
const CHAT_GPU_BENCHMARK_VERSION = 1;
const CHAT_GPU_BENCHMARK_TIMEOUT_MS = 120_000;
/** The SF_STUDENT_DEVICE values that force a GPU without running the speed check (trainer parity). */
const FORCE_GPU_ENV = ["gpu", "auto", "cuda", "directml"];

/**
 * CPU threads for Forge V1.0 chat. Machines with up to 10 threads give chat every thread; larger
 * CPUs keep two threads free for the app and the desktop, with a ceiling of 32 threads. A 12-thread
 * CPU gets 10 (the old cap), a 16-thread CPU 14, a 24-thread CPU 22 and a 32-thread CPU 30.
 */
export function studentThreads(cores: number): number {
  const safe = Math.max(1, Math.round(Number(cores)) || 1);
  if (safe <= CHAT_THREAD_FREE_UP_TO) return safe;
  return Math.max(1, Math.min(CHAT_THREAD_CAP, safe - CHAT_THREAD_HEADROOM));
}

export type ChatGpuBenchmark = {
  ok?: boolean;
  version?: number;
  gpu?: string;
  device?: string;
  gpu_python?: string;
  threads?: number;
  checkpoint?: string;
  cpu_seconds?: number | null;
  gpu_seconds?: number | null;
  use_gpu?: boolean;
  cached?: boolean;
  error?: string;
};

/** The chat speed check that is still running, so a stop or quit can end it. */
let benchmarkChild: ChildProcess | null = null;

/** Kill a running chat speed check. The waiting engine start then sees the stop and ends. */
export function stopChatGpuBenchmark(): void {
  const child = benchmarkChild;
  benchmarkChild = null;
  if (!child) return;
  try {
    child.kill();
  } catch {
    // Already gone.
  }
}

/**
 * The saved chat speed check for this GPU, GPU Python, thread count and checkpoint stamp, or null
 * when it is missing, stale or not a v1 record. gpu_runtime.py --benchmark-chat writes the file.
 */
export function readChatGpuBenchmark(
  studentDir: string,
  gpu: Pick<GpuRuntime, "python" | "device" | "gpuName">,
  threads: number,
  checkpointStamp: string,
): ChatGpuBenchmark | null {
  try {
    const file = path.join(studentDir, CHAT_GPU_BENCHMARK_FILE);
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ChatGpuBenchmark;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (parsed.version !== CHAT_GPU_BENCHMARK_VERSION || typeof parsed.use_gpu !== "boolean") return null;
    if (parsed.gpu !== gpu.gpuName || parsed.device !== gpu.device || parsed.gpu_python !== gpu.python) return null;
    if (parsed.threads !== threads || parsed.checkpoint !== checkpointStamp) return null;
    return parsed;
  } catch {
    // No speed check saved yet, or it cannot be read.
    return null;
  }
}

/**
 * Time short real chat generations on the CPU (the chat runtime) and on the GPU Python. Returns
 * null when the helper script is missing, the check times out or its output has no JSON line.
 */
export function runChatGpuBenchmark(
  python: string,
  gpu: Pick<GpuRuntime, "python">,
  checkpoint: string,
  threads: number,
  script: string,
  cwd: string,
): Promise<ChatGpuBenchmark | null> {
  if (!script || !fs.existsSync(script)) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    let child: ChildProcess | null = null;
    const finish = (value: ChatGpuBenchmark | null) => {
      if (settled) return;
      settled = true;
      if (benchmarkChild === child) benchmarkChild = null;
      resolve(value);
    };
    try {
      child = execFile(
        python,
        [script, "--benchmark-chat", "--python", gpu.python, "--checkpoint", checkpoint, "--threads", String(threads)],
        {
          cwd,
          timeout: CHAT_GPU_BENCHMARK_TIMEOUT_MS,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          env: { ...process.env, PYTHONIOENCODING: "utf-8" },
        },
        (_error, stdout) => {
          const lines = String(stdout ?? "").trim().split(/\r?\n/).filter(Boolean);
          for (let index = lines.length - 1; index >= 0; index -= 1) {
            try {
              const value = JSON.parse(lines[index]) as ChatGpuBenchmark;
              if (value && typeof value === "object" && !Array.isArray(value)) {
                finish(value);
                return;
              }
            } catch {
              // Keep looking for the JSON line.
            }
          }
          finish(null);
        },
      );
    } catch {
      // A missing or blocked interpreter path (for example an empty file) only skips the check.
      finish(null);
      return;
    }
    benchmarkChild = child;
  });
}

export type ChatDeviceChoice = { device: LocalStudentGpuDevice; python: string };

export type ChatDeviceInput = {
  /** The GPU PyTorch runtime found by detectGpuRuntime(), or null when there is none. */
  gpu: GpuRuntime | null;
  /** True after a GPU chat start failed in this app session: stay on the CPU at once. */
  decisionBlocked: boolean;
  /** True when the CPU was asked for (the CPU device mode or SF_STUDENT_DEVICE=cpu). */
  cpuOnly: boolean;
  /** The CPU interpreter Forge V1.0 chat runs on (the bundled runtime when present). */
  python: string;
  /** Absolute checkpoint path the student server loads. */
  checkpoint: string;
  /** studentCheckpointStamp(checkpoint): path, byte size and mtime in ms. */
  checkpointStamp: string;
  threads: number;
  /** Folder that holds gpu-chat-benchmark.json (the own-model student folder). */
  studentDir: string;
  /** Path to gpu_runtime.py; empty or missing skips the speed check. */
  benchmarkScript: string;
  /** Working folder for the speed check. */
  benchmarkCwd: string;
  /** False once the engine was stopped: no device is chosen and no check keeps running. */
  active: () => boolean;
};

/**
 * Choose the device for a Forge V1.0 chat start. Returns the CPU interpreter with device "" for
 * the CPU, or the GPU Python with "cuda" or "directml". The saved speed check is read first; when
 * it is missing or stale, the check runs once. SF_STUDENT_DEVICE=cuda|directml|gpu|auto forces
 * the GPU runtime without a check, the same values the own-model trainer accepts.
 */
export async function chooseChatDevice(input: ChatDeviceInput): Promise<ChatDeviceChoice> {
  const cpu: ChatDeviceChoice = { device: "", python: input.python };
  const deviceEnv = (process.env.SF_STUDENT_DEVICE ?? "").trim().toLowerCase();
  if (input.decisionBlocked || input.cpuOnly || deviceEnv === "cpu") return cpu;
  if (!input.gpu || !input.active()) return cpu;
  const device: LocalStudentGpuDevice = input.gpu.device === "cuda" ? "cuda" : "directml";
  const gpuChoice: ChatDeviceChoice = { device, python: input.gpu.python };
  if (FORCE_GPU_ENV.includes(deviceEnv)) return gpuChoice;
  const cached = readChatGpuBenchmark(input.studentDir, input.gpu, input.threads, input.checkpointStamp);
  if (cached) return cached.use_gpu ? gpuChoice : cpu;
  let bench: ChatGpuBenchmark | null = null;
  try {
    bench = await runChatGpuBenchmark(
      input.python,
      input.gpu,
      input.checkpoint,
      input.threads,
      input.benchmarkScript,
      input.benchmarkCwd,
    );
  } catch {
    bench = null;
  }
  if (!input.active()) return cpu;
  return bench?.use_gpu === true ? gpuChoice : cpu;
}
