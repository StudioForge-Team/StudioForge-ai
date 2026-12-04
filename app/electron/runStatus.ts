import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { modelStatus } from "./modelStore";
import { cleanDisplayName } from "./nameModeration";
import { contributeDir, downloadsDir, importsDir, trainerDir } from "./storagePaths";

/**
 * Training runs the app can see without any account or API key:
 *  - this PC's trainer (state.json + checkpoint in the app-data folder)
 *  - this PC's private exports, plus runs from other PCs shared in Downloads
 * A trainer writes its own status file next to the model it exports.
 */

export type RunStatus = {
  kind: "studioforge-run";
  label: string;
  /** The contributor's opt-in public name. Empty means Anonymous. */
  displayName: string;
  provider: string;
  gpu: string;
  gpus: number;
  steps: number;
  smooth: number | null;
  block: number | null;
  scenes: number;
  rate: number;
  batch: number;
  samplesPerSec: number;
  updated: string;
  started: string;
  modelPath: string;
  /** Absolute status file path, used to tell this PC's contribution from a copied run. */
  statusPath: string;
};

export type TrainingRun = {
  id: string;
  kind: "local" | "shared";
  label: string;
  displayName: string;
  provider: string;
  gpu: string;
  steps: number;
  smooth: number | null;
  block: number | null;
  scenes: number;
  rate: number;
  batch: number;
  samplesPerSec: number;
  updated: string;
  modelPath: string;
  modelMB: number;
  stale: boolean;
};

const numberOrNull = (value: unknown): number | null => {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
};

/** A status file is only trusted when it identifies itself as one. */
export function parseRunStatus(text: string): RunStatus | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (raw.kind !== "studioforge-run") return null;
  const steps = numberOrNull(raw.steps);
  if (steps === null) return null;
  const modelPath = typeof raw.modelPath === "string" ? raw.modelPath : "";
  return {
    kind: "studioforge-run",
    label: typeof raw.label === "string" && raw.label ? raw.label.slice(0, 60) : "training run",
    displayName: cleanDisplayName(raw.displayName),
    provider: typeof raw.provider === "string" ? raw.provider.slice(0, 40) : "local",
    gpu: typeof raw.gpu === "string" ? raw.gpu.slice(0, 80) : "unknown GPU",
    gpus: numberOrNull(raw.gpus) ?? 1,
    steps,
    smooth: numberOrNull(raw.smooth),
    block: numberOrNull(raw.block),
    scenes: numberOrNull(raw.scenes) ?? 0,
    rate: numberOrNull(raw.rate) ?? 0,
    batch: numberOrNull(raw.batch) ?? 0,
    samplesPerSec: numberOrNull(raw.samplesPerSec) ?? 0,
    updated: typeof raw.updated === "string" ? raw.updated : "",
    started: typeof raw.started === "string" ? raw.started : "",
    modelPath,
    statusPath: "",
  };
}

/** Bounded scan for run-status files; Downloads can hold a lot of unrelated files. */
export function scanRunFiles(directory: string, depth = 3): RunStatus[] {
  const found: RunStatus[] = [];
  let visited = 0;
  const walk = (current: string, remaining: number) => {
    if (remaining < 0 || visited > 4000) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      visited += 1;
      if (visited > 4000) return;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        walk(full, remaining - 1);
        continue;
      }
      if (!/^run-status.*\.json$/i.test(entry.name)) continue;
      try {
        const parsed = parseRunStatus(fs.readFileSync(full, "utf8"));
        if (parsed) {
          const besideStatus = path.join(path.dirname(full), "own-model.json");
          found.push({
            ...parsed,
            // A migrated status file can still name the old Downloads export. Prefer the model
            // that was moved beside it when that path no longer exists.
            modelPath: parsed.modelPath && fs.existsSync(parsed.modelPath) ? parsed.modelPath : besideStatus,
            statusPath: full,
          });
        }
      } catch {
        // An unreadable status file is just skipped.
      }
    }
  };
  walk(directory, depth);
  return found.sort((a, b) => b.steps - a.steps);
}

let gpuCache: string | null = null;
export function localGpu(): Promise<string> {
  if (gpuCache) return Promise.resolve(gpuCache);
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      gpuCache = "";
      resolve("");
      return;
    }
    execFile(
      "powershell",
      ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name) -join ' | '"],
      { timeout: 8000, windowsHide: true },
      (error, stdout) => {
        gpuCache = error ? "" : String(stdout).trim().replace(/\s+/g, " ").slice(0, 120);
        resolve(gpuCache);
      },
    );
  });
}

function fileMb(file: string): number {
  try {
    return Math.round((fs.statSync(file).size / 1_048_576) * 10) / 10;
  } catch {
    return 0;
  }
}

/** Everything the Training panel shows: this PC's run first, then shared runs found. */
export async function trainingRuns(): Promise<TrainingRun[]> {
  // Model status needs Electron's app paths; if it is unavailable the shared list still works.
  let local: ReturnType<typeof modelStatus>;
  try {
    local = modelStatus();
  } catch {
    local = {
      installed: false, hasInstalledCopy: false, name: "", grid: 0, mode: "auto", selectionId: "", imageIou: null, textIou: null,
      source: "", summary: "", bytes: 0, steps: 0, loss: 0, scenes: 0, trainedAt: "",
      trainerRunning: false, trainerExportPath: "", trainerExportAt: "", trainerSteps: 0, trainerLoss: 0,
      blockLoss: 0, styles: [], texturePrior: false, modelRevision: 0, loadError: "",
    };
  }
  const state = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(trainerDir(), "state.json"), "utf8")) as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  })();
  const gpu = await localGpu();
  const runs: TrainingRun[] = [{
    id: "local",
    kind: "local",
    label: "This PC",
    displayName: "",
    provider: "local",
    gpu: gpu || "unknown GPU",
    steps: local.trainerSteps,
    smooth: numberOrNull(state.loss),
    block: numberOrNull(state.blockLoss),
    scenes: numberOrNull(state.scenes) ?? 0,
    rate: numberOrNull(state.rate) ?? 0,
    batch: numberOrNull(state.batch) ?? 0,
    samplesPerSec: numberOrNull(state.samplesPerSec) ?? 0,
    updated: typeof state.updated === "string" ? state.updated : "",
    modelPath: local.trainerExportPath,
    modelMB: fileMb(local.trainerExportPath),
    stale: !local.trainerRunning,
  }];

  const shared = scanRunFiles(downloadsDir());
  for (const dir of [importsDir(), contributeDir(), trainerDir()]) shared.push(...scanRunFiles(dir, 0));
  const unique = new Map(shared.map((run) => [run.statusPath.toLowerCase(), run]));
  for (const run of unique.values()) {
    runs.push({
      id: `${run.provider}:${run.label}:${run.modelPath}`,
      kind: "shared",
      label: run.label,
      displayName: run.displayName,
      provider: run.provider,
      gpu: run.gpus > 1 ? `${run.gpus} × ${run.gpu}` : run.gpu,
      steps: run.steps,
      smooth: run.smooth,
      block: run.block,
      scenes: run.scenes,
      rate: run.rate,
      batch: run.batch,
      samplesPerSec: run.samplesPerSec,
      updated: run.updated,
      modelPath: run.modelPath,
      modelMB: fileMb(run.modelPath),
      stale: run.updated ? Date.now() - Date.parse(run.updated) > 3_600_000 : true,
    });
  }
  return runs;
}
