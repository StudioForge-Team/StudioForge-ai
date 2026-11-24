import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/**
 * The built-in Local AI add-on. It downloads a llama.cpp server and one GGUF model into the
 * app's own data folder, runs the server on loopback, and is then used as an ordinary
 * OpenAI-compatible provider. Nothing is installed system-wide and no key is involved.
 */
export type LocalModelId = "qwen3b" | "qwen7b";

export type LocalModel = {
  id: LocalModelId;
  name: string;
  /** Shown in the picker and in the download line. */
  summary: string;
  file: string;
  alias: string;
  url: string;
  bytes: number;
  /** What this machine needs free, with room for the runtime and the temporary download. */
  note: string;
};

export const LOCAL_MODELS: LocalModel[] = [
  {
    id: "qwen3b",
    name: "Qwen2.5 Coder 3B",
    summary: "Fast on a normal PC, good at Luau and short edits",
    file: "Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf",
    alias: "studioforge-qwen2.5-coder-3b",
    url: "https://huggingface.co/bartowski/Qwen2.5-Coder-3B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf",
    bytes: 1_929_903_360,
    note: "About 2 GB of disk space",
  },
  {
    id: "qwen7b",
    name: "Qwen2.5 Coder 7B",
    summary: "Slower, stronger at longer scripts and bigger changes",
    file: "Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf",
    alias: "studioforge-qwen2.5-coder-7b",
    url: "https://huggingface.co/bartowski/Qwen2.5-Coder-7B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf",
    bytes: 4_683_074_336,
    note: "About 5 GB of disk space",
  },
];

export const LOCAL_AI_PORT = 11435;
export const LOCAL_AI_BASE_URL = `http://127.0.0.1:${LOCAL_AI_PORT}/v1`;
const RELEASES_URL = "https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10";
const RUNTIME_ASSET = /^llama-b\d+-bin-win-cpu-x64\.zip$/;
const CONTEXT_SIZE = 16_384;

export type LocalAIProgress = {
  stage: "runtime" | "extract" | "model" | "start" | "done" | "error" | "cancelled";
  percent: number;
  message: string;
  received?: number;
  total?: number;
};

export type LocalAIStatus = {
  supported: boolean;
  installed: boolean;
  running: boolean;
  starting: boolean;
  modelId: LocalModelId | null;
  modelName: string | null;
  alias: string | null;
  baseUrl: string;
  dir: string;
  bytes: number;
  progress: LocalAIProgress | null;
  message: string | null;
};

type RuntimeAsset = { name: string; url: string; size: number; digest?: string };
type State = { model?: LocalModelId; port?: number; installedAt?: number };

export function modelById(id: string): LocalModel | undefined {
  return LOCAL_MODELS.find((m) => m.id === id);
}

/** Pick the CPU build from a release list. Versions are `bNNNNN`; other tags are not builds. */
export function pickRuntimeAsset(releases: unknown): RuntimeAsset | null {
  if (!Array.isArray(releases)) return null;
  for (const release of releases) {
    const r = release as { tag_name?: unknown; assets?: unknown };
    if (typeof r.tag_name !== "string" || !/^b\d+$/.test(r.tag_name)) continue;
    if (!Array.isArray(r.assets)) continue;
    for (const raw of r.assets) {
      const a = raw as { name?: unknown; browser_download_url?: unknown; size?: unknown; digest?: unknown };
      if (typeof a.name !== "string" || !RUNTIME_ASSET.test(a.name)) continue;
      if (typeof a.browser_download_url !== "string") continue;
      return {
        name: a.name,
        url: a.browser_download_url,
        size: typeof a.size === "number" ? a.size : 0,
        digest: typeof a.digest === "string" && /^sha256:[a-f0-9]{64}$/i.test(a.digest) ? a.digest.slice(7).toLowerCase() : undefined,
      };
    }
  }
  return null;
}

/** llama-server arguments: loopback only, one slot, CPU, tool calls through the chat template. */
export function serverArgs(input: {
  modelPath: string;
  port: number;
  alias: string;
  threads: number;
  context?: number;
}): string[] {
  return [
    "-m",
    input.modelPath,
    "--host",
    "127.0.0.1",
    "--port",
    String(input.port),
    "-c",
    String(input.context ?? CONTEXT_SIZE),
    "-t",
    String(input.threads),
    "--alias",
    input.alias,
    "--jinja",
    "--no-webui",
    "--parallel",
    "1",
    "-ngl",
    "0",
  ];
}

function defaultThreads(): number {
  const cores = os.cpus()?.length ?? 4;
  // Leave a core or two for Studio; more than eight threads buys little on a 3B at Q4.
  return Math.max(2, Math.min(8, Math.floor(cores * 0.75)));
}

/** A loopback port that nothing is listening on yet. */
export function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function abortError(): Error {
  const err = new Error("Install cancelled.");
  err.name = "AbortError";
  return err;
}

/** Download with a resumable `.part` file and throttled progress. */
export async function downloadFile(
  url: string,
  dest: string,
  options: {
    signal: AbortSignal;
    expectedBytes?: number;
    fetchImpl?: typeof fetch;
    onProgress?: (received: number, total: number) => void;
    check?: (file: string) => Promise<void>;
    hash?: boolean;
  },
): Promise<{ bytes: number; sha256?: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const part = `${dest}.part`;
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  let start = 0;
  try {
    start = (await fsp.stat(part)).size;
  } catch {
    start = 0;
  }
  // A completed earlier download is still checked, because a partial file is never renamed.
  if (start > 0 && options.expectedBytes && start > options.expectedBytes) {
    await fsp.rm(part, { force: true });
    start = 0;
  }

  let res = await fetchImpl(url, {
    headers: start > 0 ? { Range: `bytes=${start}-` } : {},
    signal: options.signal,
    redirect: "follow",
  });
  if (start > 0 && res.status !== 206) {
    // The server ignored the range, so the old bytes cannot be trusted.
    await fsp.rm(part, { force: true });
    start = 0;
    res = await fetchImpl(url, { signal: options.signal, redirect: "follow" });
  }
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}).`);
  if (!res.body) throw new Error("Download failed: the server sent no data.");

  const length = Number(res.headers.get("content-length") ?? 0) || undefined;
  const total = options.expectedBytes ?? (length ? length + start : undefined);
  const hasher = options.hash ? crypto.createHash("sha256") : null;
  const handle = await fsp.open(part, start > 0 ? "a" : "w");
  let received = start;
  let lastReport = 0;
  try {
    if (hasher && start > 0) {
      // A resumed hash needs the earlier bytes too.
      const prior = fs.createReadStream(part, { end: Math.max(0, start - 1) });
      for await (const chunk of prior) hasher.update(chunk as Buffer);
    }
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      await handle.write(value);
      hasher?.update(value);
      received += value.byteLength;
      const now = Date.now();
      if (now - lastReport > 200) {
        lastReport = now;
        options.onProgress?.(received, total ?? received);
      }
    }
  } finally {
    await handle.close();
  }
  if (options.signal.aborted) throw abortError();
  if (total && received !== total) {
    throw new Error(`Download stopped at ${received.toLocaleString()} of ${total.toLocaleString()} bytes. Retry to resume.`);
  }
  await fsp.rename(part, dest);
  if (options.check) await options.check(dest);
  options.onProgress?.(received, total ?? received);
  return { bytes: received, sha256: hasher?.digest("hex") };
}

/** GGUF files start with these four bytes; checking catches an HTML error page saved as a model. */
async function assertGguf(file: string): Promise<void> {
  const handle = await fsp.open(file, "r");
  try {
    const buf = Buffer.alloc(4);
    await handle.read(buf, 0, 4, 0);
    if (buf.toString("ascii") !== "GGUF") {
      await fsp.rm(file, { force: true });
      throw new Error("The downloaded model is not a GGUF file. Check the download and try again.");
    }
  } finally {
    await handle.close();
  }
}

/** Expand the runtime zip with Windows' own Expand-Archive; no extra dependency ships with the app. */
async function extractZip(zip: string, dest: string, signal: AbortSignal): Promise<void> {
  await fsp.rm(dest, { recursive: true, force: true });
  await fsp.mkdir(dest, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`],
      { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
    );
    let err = "";
    child.stderr?.on("data", (chunk) => {
      err += String(chunk);
    });
    child.once("error", (error) => reject(new Error(`Could not unpack the local AI runtime: ${error.message}`)));
    child.once("exit", (code) => {
      if (signal.aborted) return reject(abortError());
      if (code === 0) resolve();
      else reject(new Error(`Could not unpack the local AI runtime.${err.trim() ? ` ${err.trim().slice(-300)}` : ""}`));
    });
  });
}

export type LocalAIOptions = {
  /** The add-on's own folder. Everything it downloads lives below this path. */
  root: string;
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
  platform?: NodeJS.Platform;
  arch?: string;
  threads?: number;
};

export class LocalAI {
  private readonly root: string;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: typeof spawn;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly threads: number;
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private stopping = false;
  private ready = false;
  private error: string | null = null;
  private progress: LocalAIProgress | null = null;
  private installing = false;
  private abort: AbortController | null = null;
  private log = "";
  onProgress: ((p: LocalAIProgress) => void) | null = null;

  constructor(options: LocalAIOptions) {
    this.root = path.resolve(options.root);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.threads = options.threads ?? defaultThreads();
  }

  get supported(): boolean {
    return this.platform === "win32" && this.arch === "x64";
  }

  get directory(): string {
    return this.root;
  }

  private get runtimeDir(): string {
    return path.join(this.root, "runtime");
  }

  private get serverExe(): string {
    return path.join(this.runtimeDir, "llama-server.exe");
  }

  private get modelsDir(): string {
    return path.join(this.root, "models");
  }

  private get stateFile(): string {
    return path.join(this.root, "state.json");
  }

  private readState(): State {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, "utf8")) as State;
    } catch {
      return {};
    }
  }

  private writeState(state: State): void {
    fs.mkdirSync(this.root, { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2));
  }

  private modelFile(model: LocalModel): string {
    return path.join(this.modelsDir, model.file);
  }

  private installedModel(): LocalModel | null {
    const state = this.readState();
    const model = modelById(state.model ?? "");
    if (!model) return null;
    try {
      return fs.statSync(this.modelFile(model)).size === model.bytes ? model : null;
    } catch {
      return null;
    }
  }

  isInstalled(): boolean {
    return !!this.installedModel() && fs.existsSync(this.serverExe);
  }

  status(): LocalAIStatus {
    const model = this.installedModel();
    let bytes = 0;
    if (model) {
      try {
        bytes = fs.statSync(this.modelFile(model)).size;
      } catch {
        bytes = 0;
      }
    }
    return {
      supported: this.supported,
      installed: !!model && fs.existsSync(this.serverExe),
      running: this.ready && !!this.child,
      starting: !!this.starting,
      modelId: model?.id ?? null,
      modelName: model?.name ?? null,
      alias: model?.alias ?? null,
      baseUrl: LOCAL_AI_BASE_URL,
      dir: this.root,
      bytes,
      progress: this.progress,
      message: this.error,
    };
  }

  private report(progress: LocalAIProgress): void {
    this.progress = progress;
    this.onProgress?.(progress);
  }

  private setError(message: string): void {
    this.error = message;
    this.report({ stage: "error", percent: this.progress?.percent ?? 0, message });
  }

  /** Install or replace the model. The runtime is reused when it is already present. */
  async install(modelId: LocalModelId): Promise<{ model: LocalModel; baseUrl: string }> {
    if (!this.supported) throw new Error("The built-in Local AI add-on is available on Windows x64 only.");
    if (this.installing) throw new Error("The Local AI add-on is already installing.");
    const model = modelById(modelId);
    if (!model) throw new Error("Choose a local model to install.");
    this.installing = true;
    this.error = null;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    try {
      await fsp.mkdir(this.modelsDir, { recursive: true });
      this.report({ stage: "runtime", percent: 0, message: "Finding the local AI runtime…" });
      let asset: RuntimeAsset | null = null;
      if (!fs.existsSync(this.serverExe)) {
        const res = await this.fetchImpl(RELEASES_URL, {
          headers: { "User-Agent": "StudioForge-AI", Accept: "application/vnd.github+json" },
          signal,
          redirect: "follow",
        });
        if (!res.ok) throw new Error(`Could not reach the local AI download server (HTTP ${res.status}). Check your connection, then retry.`);
        asset = pickRuntimeAsset(await res.json());
        if (!asset) throw new Error("No Windows runtime was found in the latest local AI release. Try again later.");
      }

      if (asset) {
        const zip = path.join(this.root, "runtime.zip");
        this.report({ stage: "runtime", percent: 2, message: `Downloading the local AI runtime (${Math.round(asset.size / 1_048_576)} MB)…` });
        const result = await downloadFile(asset.url, zip, {
          signal,
          expectedBytes: asset.size || undefined,
          fetchImpl: this.fetchImpl,
          hash: true,
          onProgress: (received, total) =>
            this.report({
              stage: "runtime",
              percent: 2 + Math.round((received / Math.max(1, total)) * 8),
              message: `Downloading the local AI runtime… ${Math.round((received / Math.max(1, total)) * 100)}%`,
              received,
              total,
            }),
        });
        if (asset.digest && result.sha256 !== asset.digest) {
          await fsp.rm(zip, { force: true });
          throw new Error("The local AI runtime download was damaged. Retry the install.");
        }
        this.report({ stage: "extract", percent: 11, message: "Unpacking the runtime…" });
        await extractZip(zip, this.runtimeDir, signal);
        await fsp.rm(zip, { force: true });
        if (!fs.existsSync(this.serverExe)) throw new Error("The local AI runtime unpacked without its server. Retry the install.");
        this.report({ stage: "extract", percent: 15, message: "Runtime ready." });
      } else {
        this.report({ stage: "extract", percent: 15, message: "Runtime already installed." });
      }

      const target = this.modelFile(model);
      let complete = false;
      try {
        complete = fs.statSync(target).size === model.bytes;
      } catch {
        complete = false;
      }
      if (!complete) {
        this.report({
          stage: "model",
          percent: 15,
          message: `Downloading ${model.name} (${(model.bytes / 1_073_741_824).toFixed(1)} GB)…`,
        });
        await downloadFile(model.url, target, {
          signal,
          expectedBytes: model.bytes,
          fetchImpl: this.fetchImpl,
          check: assertGguf,
          onProgress: (received, total) => {
            const fraction = received / Math.max(1, total);
            this.report({
              stage: "model",
              percent: 15 + Math.round(fraction * 78),
              message: `Downloading ${model.name}… ${Math.round(fraction * 100)}% (${(received / 1_073_741_824).toFixed(2)} of ${(model.bytes / 1_073_741_824).toFixed(1)} GB)`,
              received,
              total,
            });
          },
        });
      }

      // One model is enough: keeping the other one would silently double the add-on's disk use.
      for (const other of LOCAL_MODELS) {
        if (other.id === model.id) continue;
        await fsp.rm(this.modelFile(other), { force: true });
        await fsp.rm(`${this.modelFile(other)}.part`, { force: true });
      }
      this.writeState({ model: model.id, port: LOCAL_AI_PORT, installedAt: Date.now() });
      this.report({ stage: "start", percent: 94, message: "Starting the local model…" });
      this.progress = { stage: "start", percent: 95, message: "Starting the local model…" };
      await this.start();
      this.report({ stage: "done", percent: 100, message: `${model.name} is ready.` });
      return { model, baseUrl: LOCAL_AI_BASE_URL };
    } catch (error) {
      if (signal.aborted) {
        this.report({ stage: "cancelled", percent: this.progress?.percent ?? 0, message: "Install cancelled." });
        throw new Error("Install cancelled.");
      }
      const message = error instanceof Error ? error.message : String(error);
      this.setError(message);
      throw new Error(message);
    } finally {
      this.installing = false;
      this.abort = null;
    }
  }

  cancel(): { ok: boolean } {
    if (!this.abort) return { ok: false };
    this.abort.abort();
    return { ok: true };
  }

  private appendLog(chunk: unknown): void {
    this.log = `${this.log}${String(chunk)}`.slice(-4000);
  }

  private async health(): Promise<boolean> {
    try {
      const res = await this.fetchImpl(`http://127.0.0.1:${LOCAL_AI_PORT}/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { status?: string };
      return body.status === "ok";
    } catch {
      return false;
    }
  }

  /** Start the server if it is not already answering, and wait until it can take a request. */
  async start(): Promise<void> {
    if (!this.supported) throw new Error("The built-in Local AI add-on is available on Windows x64 only.");
    const model = this.installedModel();
    if (!model || !fs.existsSync(this.serverExe)) throw new Error("Install the local AI add-on first.");
    if (this.ready && this.child) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      this.error = null;
      if (!(await portIsFree(LOCAL_AI_PORT))) {
        // A previous run of this same server may still be alive. Adopt it only if it lists our model.
        if (await this.health()) {
          try {
            const res = await this.fetchImpl(`http://127.0.0.1:${LOCAL_AI_PORT}/v1/models`, { signal: AbortSignal.timeout(2000) });
            const body = (await res.json()) as { data?: Array<{ id?: string }> };
            if (body.data?.some((m) => m.id === model.alias)) {
              this.ready = true;
              return;
            }
          } catch {
            /* fall through to the error below */
          }
        }
        throw new Error(`Port ${LOCAL_AI_PORT} is already in use, so the local AI cannot start. Close the other program and try again.`);
      }
      this.report({ stage: "start", percent: 96, message: "Loading the model into memory…" });
      const child = this.spawnImpl(this.serverExe, serverArgs({ modelPath: this.modelFile(model), port: LOCAL_AI_PORT, alias: model.alias, threads: this.threads }), {
        cwd: this.runtimeDir,
        windowsHide: true,
        stdio: ["ignore", "ignore", "pipe"],
      });
      this.child = child;
      this.stopping = false;
      this.log = "";
      child.stderr?.on("data", (chunk) => this.appendLog(chunk));
      child.once("error", (err) => this.appendLog(`Server error: ${err.message}\n`));
      child.once("exit", (code) => {
        if (this.child !== child) return;
        this.child = null;
        this.ready = false;
        if (!this.stopping) {
          const tail = this.log.trim().split(/\r?\n/).slice(-4).join(" ");
          this.setError(`The local AI server stopped unexpectedly${code === null ? "" : ` (exit code ${code})`}.${tail ? ` ${tail.slice(-300)}` : ""}`);
        }
      });

      const deadline = Date.now() + 240_000;
      while (Date.now() < deadline) {
        if (!this.child) throw new Error(`The local AI server did not start.${this.log.trim() ? ` ${this.log.trim().slice(-300)}` : ""}`);
        if (await this.health()) {
          this.ready = true;
          this.error = null;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      this.child?.kill();
      this.child = null;
      throw new Error("The local AI took too long to load. This model may be too large for this PC; try the 3B model.");
    })();

    try {
      await this.starting;
    } finally {
      this.starting = null;
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.ready = false;
    if (!child) return;
    this.stopping = true;
    this.child = null;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      child.once("exit", finish);
      child.kill();
      const timer = setTimeout(() => {
        // A wedged llama-server can ignore the polite signal; kill only this known PID.
        try {
          if (this.platform === "win32") {
            spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
          } else {
            child.kill("SIGKILL");
          }
        } catch {
          /* best effort */
        }
        finish();
      }, 4000);
      timer.unref?.();
    });
  }

  /** Start the installed server after a restart, without blocking the window. */
  async autoStart(): Promise<void> {
    if (!this.supported || !this.isInstalled()) return;
    try {
      await this.start();
    } catch (error) {
      this.setError(error instanceof Error ? error.message : String(error));
    }
  }

  async remove(): Promise<void> {
    this.cancel();
    await this.stop();
    await fsp.rm(this.root, { recursive: true, force: true });
    this.progress = null;
    this.error = null;
  }
}
