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

type InstalledState = {
  version: string;
  installedAt: string;
};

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
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<InstalledState>;
    if (typeof value.version !== "string" || !value.version) return null;
    return { version: value.version, installedAt: typeof value.installedAt === "string" ? value.installedAt : "" };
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
export async function syncTrainedData(): Promise<TrainedDataSyncResult> {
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
    const downloaded = new Map<TrainedDataFileName, string>();
    for (const file of manifest.files) {
      downloaded.set(file.name, await downloadFile(baseUrl, file, directory));
    }

    // Validate both JSON models before replacing anything the app is already using.
    const activeText = fs.readFileSync(downloaded.get("own-model.json")!, "utf8");
    validateModel(parseModelFile(activeText));
    const textModel = validateModel(parseModelFile(fs.readFileSync(downloaded.get("text-model.json")!, "utf8")));

    replaceFile(downloaded.get("own-field.bin")!, paths.ownField);
    replaceFile(downloaded.get("text-model.json")!, paths.textModel);
    // Public trained data must not downgrade a newer bundled/local model. The text model and
    // field are still updated; only the main checkpoint is gated by the same upgrade rules as
    // user imports and the trainer watcher.
    importModelTextIfPreferred(activeText, "GitHub trained data");
    setRuntimeTextModel(textModel);
    forgetOwnField();
    writeState(paths.state, { version: manifest.version, installedAt: new Date().toISOString() });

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
 * Startup entry point. The network work starts after the window paints; a failed sync is never
 * fatal and the next launch retries it.
 */
export function startTrainedDataSync(onInstalled: (status: ModelStatus) => void): void {
  if (started) return;
  started = true;
  const timer = setTimeout(() => {
    void syncTrainedData().then((result) => {
      if (result.changed) onInstalled(modelStatus());
      if (result.status === "error" || result.status === "offline") {
        console.warn(`[trained-data] ${result.status}: ${result.message ?? "no details"}`);
      }
    }).catch((error: unknown) => {
      console.warn("[trained-data] sync failed:", error instanceof Error ? error.message : error);
    });
  }, 1_000);
  timer.unref?.();
}
