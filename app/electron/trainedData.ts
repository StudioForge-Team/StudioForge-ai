import { app } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseModelFile, validateModel } from "./modelFile";
import { importModelTextIfPreferred, installedPath, modelStatus, type ModelStatus } from "./modelStore";
import { forgetOwnField } from "./ownTrainer";
import { setRuntimeTextModel, setRuntimeTextModelLoader } from "./ownTextModelRuntime";
import {
  MAX_TRAINED_DATA_FILE_BYTES,
  TRAINED_DATA_FILE_NAMES,
  parseTrainedDataManifest,
  type TrainedDataFileName,
  type TrainedDataManifest,
} from "./trainedDataManifest";

/**
 * Trained payloads live in their own public repository so the source repo can stay private.
 * Only these three learned artifacts are published; scene caches, checkpoints, images and the
 * trainer corpus never enter this release.
 */
export const TRAINED_DATA_REPOSITORY = "StudioForge-Team/studioforge-trained-data";

const RELEASE_MANIFEST_URL = `https://github.com/${TRAINED_DATA_REPOSITORY}/releases/latest/download/manifest.json`;
const RAW_MANIFEST_URL = `https://raw.githubusercontent.com/${TRAINED_DATA_REPOSITORY}/main/data/manifest.json`;

const MANIFEST_TIMEOUT_MS = 20_000;
const FILE_TIMEOUT_MS = 5 * 60_000;

export type TrainedDataSyncStatus = "updated" | "current" | "offline" | "error";

export type TrainedDataSyncResult = {
  status: TrainedDataSyncStatus;
  changed: boolean;
  version?: string;
  message?: string;
};

type InstalledFileState = { sha256: string; size: number };

type InstalledState = {
  version: string;
  installedAt: string;
  files?: Partial<Record<TrainedDataFileName, InstalledFileState>>;
};

/** How often a running app checks for a model trained and published by another device. */
const DEFAULT_SYNC_POLL_MS = 5 * 60_000;

export type TrainedDataSyncOptions = { pollMs?: number };

export type TrainedDataPaths = {
  dir: string;
  state: string;
  textModel: string;
  ownField: string;
  activeModel: string;
};

export function trainedDataPaths(): TrainedDataPaths {
  const userData = app.getPath("userData");
  const dir = path.join(userData, "trained-data");
  return {
    dir,
    state: path.join(dir, "installed.json"),
    textModel: path.join(dir, "text-model.json"),
    ownField: path.join(userData, "own-field.bin"),
    activeModel: installedPath(),
  };
}

function readState(file: string): InstalledState | null {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<InstalledState> & { files?: unknown };
    if (typeof value.version !== "string" || !value.version) return null;
    const files: Partial<Record<TrainedDataFileName, InstalledFileState>> = {};
    if (value.files && typeof value.files === "object" && !Array.isArray(value.files)) {
      const stored = value.files as Record<string, unknown>;
      for (const name of TRAINED_DATA_FILE_NAMES) {
        const entry = stored[name] as Partial<InstalledFileState> | undefined;
        if (entry && typeof entry.sha256 === "string" && /^[a-f0-9]{64}$/i.test(entry.sha256)
          && typeof entry.size === "number" && Number.isSafeInteger(entry.size) && entry.size > 0) {
          files[name] = { sha256: entry.sha256.toLowerCase(), size: entry.size };
        }
      }
    }
    return {
      version: value.version,
      installedAt: typeof value.installedAt === "string" ? value.installedAt : "",
      ...(Object.keys(files).length ? { files } : {}),
    };
  } catch {
    return null;
  }
}

function writeState(file: string, state: InstalledState): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, JSON.stringify(state), "utf8");
  fs.renameSync(temporary, file);
}

function sha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

async function fetchBuffer(url: string, timeout: number): Promise<Buffer> {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} from ${url}`);
  const length = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(length) && length > MAX_TRAINED_DATA_FILE_BYTES) {
    throw new Error(`Trained-data file is larger than the allowed limit: ${url}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_TRAINED_DATA_FILE_BYTES) {
    throw new Error(`Trained-data file is larger than the allowed limit: ${url}`);
  }
  return buffer;
}

function manifestUrls(): string[] {
  const override = process.env.STUDIOFORGE_TRAINED_DATA_URL?.trim();
  if (override) return [override];
  return [RELEASE_MANIFEST_URL, RAW_MANIFEST_URL];
}

async function fetchManifest(): Promise<{ manifest: TrainedDataManifest; baseUrl: string }> {
  const errors: string[] = [];
  for (const url of manifestUrls()) {
    try {
      const raw = JSON.parse((await fetchBuffer(url, MANIFEST_TIMEOUT_MS)).toString("utf8")) as unknown;
      return { manifest: parseTrainedDataManifest(raw), baseUrl: new URL(".", url).toString().replace(/\/$/, "") };
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new Error(`Could not load the trained-data manifest. ${errors.join(" | ")}`);
}

function readCachedTextModel(): ReturnType<typeof validateModel> | null {
  try {
    return validateModel(parseModelFile(fs.readFileSync(trainedDataPaths().textModel, "utf8")));
  } catch {
    return null;
  }
}

/**
 * The text model is big, so a current install registers a lazy loader instead of parsing it while
 * the window is opening. The first ensemble build reads it, exactly when the weights are needed.
 */
function registerTextModelLoader(): void {
  setRuntimeTextModelLoader(readCachedTextModel);
}

function requiredFilesExist(paths: TrainedDataPaths): boolean {
  return fs.existsSync(paths.activeModel) && fs.existsSync(paths.textModel) && fs.existsSync(paths.ownField);
}

function downloadUrl(baseUrl: string, name: TrainedDataFileName): string {
  return `${baseUrl}/${encodeURIComponent(name)}`;
}

async function downloadFile(baseUrl: string, file: TrainedDataManifest["files"][number], directory: string): Promise<string> {
  const buffer = await fetchBuffer(downloadUrl(baseUrl, file.name), FILE_TIMEOUT_MS);
  if (buffer.length !== file.size) {
    throw new Error(`${file.name} has size ${buffer.length}, expected ${file.size}.`);
  }
  const digest = sha256(buffer);
  if (digest !== file.sha256) {
    throw new Error(`${file.name} failed its SHA-256 check.`);
  }
  const target = path.join(directory, file.name);
  fs.writeFileSync(target, buffer);
  return target;
}

function replaceFile(source: string, destination: string): void {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.tmp-${process.pid}-${Date.now()}`;
  fs.copyFileSync(source, temporary);
  fs.renameSync(temporary, destination);
}

/**
 * Downloads and installs only the public trained artifacts. The entire release is fetched and
 * verified before the installed model is replaced, so a dropped connection leaves the app with
 * its previous working weights. If GitHub is unavailable, the bundled model remains the fallback.
 */
let syncInFlight: Promise<TrainedDataSyncResult> | null = null;

/** One sync at a time, shared by the startup sync and the periodic background checks. */
export function syncTrainedData(): Promise<TrainedDataSyncResult> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = syncTrainedDataOnce().finally(() => { syncInFlight = null; });
  return syncInFlight;
}

async function syncTrainedDataOnce(): Promise<TrainedDataSyncResult> {
  const paths = trainedDataPaths();
  const previous = readState(paths.state);

  let fetched: { manifest: TrainedDataManifest; baseUrl: string };
  try {
    fetched = await fetchManifest();
  } catch (error) {
    if (fs.existsSync(paths.textModel)) registerTextModelLoader();
    return {
      status: "offline",
      changed: false,
      ...(previous?.version ? { version: previous.version } : {}),
      message: error instanceof Error ? error.message : String(error),
    };
  }

  const { manifest, baseUrl } = fetched;
  if (previous?.version === manifest.version && requiredFilesExist(paths)) {
    registerTextModelLoader();
    return { status: "current", changed: false, version: manifest.version };
  }

  const directory = path.join(paths.dir, `.download-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(directory, { recursive: true });
    const entries = new Map(manifest.files.map((file) => [file.name, file]));
    const local = new Map<TrainedDataFileName, { path: string; reused: boolean }>();
    for (const file of manifest.files) {
      // A training pass usually replaces only own-model.json. The 55 MB text model and the
      // silhouette field stay byte-identical, so keep the verified local copies instead of
      // downloading them again on every check.
      const known = file.name === "own-model.json" ? undefined : previous?.files?.[file.name];
      const existing = file.name === "text-model.json" ? paths.textModel : file.name === "own-field.bin" ? paths.ownField : "";
      let reused = false;
      if (known && existing && known.sha256 === file.sha256 && known.size === file.size) {
        try {
          reused = fs.statSync(existing).size === file.size;
        } catch {
          reused = false;
        }
      }
      if (reused) {
        local.set(file.name, { path: existing, reused: true });
      } else {
        local.set(file.name, { path: await downloadFile(baseUrl, file, directory), reused: false });
      }
    }

    // Validate changed JSON models before replacing anything the app is already using.
    const activeText = fs.readFileSync(local.get("own-model.json")!.path, "utf8");
    validateModel(parseModelFile(activeText));
    const textEntry = local.get("text-model.json")!;
    const textModel = textEntry.reused
      ? null
      : validateModel(parseModelFile(fs.readFileSync(textEntry.path, "utf8")));

    if (!local.get("own-field.bin")!.reused) replaceFile(local.get("own-field.bin")!.path, paths.ownField);
    if (!textEntry.reused) replaceFile(textEntry.path, paths.textModel);
    // Public trained data must not downgrade a newer bundled/local model. The text model and
    // field are still updated; only the main checkpoint is gated by the same upgrade rules as
    // user imports and the trainer watcher.
    importModelTextIfPreferred(activeText, "GitHub trained data");
    if (textModel) setRuntimeTextModel(textModel);
    else registerTextModelLoader();
    forgetOwnField();
    const files: Partial<Record<TrainedDataFileName, InstalledFileState>> = {};
    for (const name of TRAINED_DATA_FILE_NAMES) {
      const entry = entries.get(name)!;
      files[name] = { sha256: entry.sha256, size: entry.size };
    }
    writeState(paths.state, { version: manifest.version, installedAt: new Date().toISOString(), files });

    return { status: "updated", changed: true, version: manifest.version };
  } catch (error) {
    if (fs.existsSync(paths.textModel)) registerTextModelLoader();
    return {
      status: "error",
      changed: false,
      version: manifest.version,
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
    } catch {
      // A scanner can briefly hold a downloaded file on Windows; the next launch retries the
      // directory cleanup without affecting the installed, already-verified payload.
    }
  }
}

let started = false;

/**
 * Startup entry point and periodic poll. The first check starts after the window paints; a failed
 * check is never fatal and the next poll (or next launch) retries it. Other devices that publish
 * a newly trained model therefore update this install while it stays open.
 */
export function startTrainedDataSync(onInstalled: (status: ModelStatus) => void, options: TrainedDataSyncOptions = {}): void {
  if (started) return;
  started = true;
  const requestedPoll = Number(options.pollMs);
  const pollMs = Number.isFinite(requestedPoll) && requestedPoll >= 1_000 ? requestedPoll : DEFAULT_SYNC_POLL_MS;
  let busy = false;
  const run = () => {
    if (busy) return;
    busy = true;
    void syncTrainedData().then((result) => {
      if (result.changed) onInstalled(modelStatus());
      if (result.status === "error" || result.status === "offline") {
        console.warn(`[trained-data] ${result.status}: ${result.message ?? "no details"}`);
      }
    }).catch((error: unknown) => {
      console.warn("[trained-data] sync failed:", error instanceof Error ? error.message : error);
    }).finally(() => { busy = false; });
  };
  const first = setTimeout(run, 1_000);
  first.unref?.();
  const poll = setInterval(run, pollMs);
  poll.unref?.();
}
