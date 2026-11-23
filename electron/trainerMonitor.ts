/**
 * In-app training monitor: everything the separate local dashboard used to show, read straight
 * from this PC. A trainer (manual or a contribution pass) writes run-status.json next to its
 * export; those files, the installed model, the GPUs and the contribution settings are enough to
 * draw the whole picture, so no web server or browser tab is needed.
 */
import { app } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { contributionStatus } from "./contribute";
import { modelStatus } from "./modelStore";
import { savedDisplayName } from "./profile";
import { scanRunFiles, type RunStatus } from "./runStatus";
import { trainingDataStatus } from "./trainingData";
import { contributeDir, downloadsDir, importsDir, trainerDir } from "./storagePaths";

export type MonitorHistoryPoint = { t: number; steps: number; smooth: number; block: number; scenes?: number; run?: string };

export type MonitorRun = {
  label: string;
  /** Opt-in public name from the status file, or this PC's saved name for its own run. */
  displayName: string;
  me: boolean;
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
  amp: string;
  note: string;
  updated: string;
  modelPath: string;
  modelMB: number;
  live: boolean;
};

export type MonitorGpu = {
  luid: string;
  name: string;
  usedMB: number | null;
  totalMB: number | null;
  utilisation: number;
  apps: Array<{ name: string; util: number }>;
};

export type MonitorLog = { path: string; label: string; text: string; at: string };

/** The lightweight state used by the in-app Training tab. No GPU/WMI probe, model or log reads. */
export type MonitorRunsState = {
  live: boolean;
  displayName: string;
  active: MonitorRun | null;
  runs: MonitorRun[];
  history: MonitorHistoryPoint[];
  updatedAt: string;
};

export type MonitorState = {
  live: boolean;
  /** This PC's saved public name. Empty means Anonymous. */
  displayName: string;
  active: MonitorRun | null;
  runs: MonitorRun[];
  history: MonitorHistoryPoint[];
  gpus: MonitorGpu[];
  cpu: { cores: number; model: string };
  model: {
    steps: number;
    source: string;
    trainedAt: string;
    mb: number;
    styles: string[];
    summary: string;
    installed: boolean;
  } | null;
  contribution: {
    enabled: boolean;
    share: number;
    startAtLogin: boolean;
    running: boolean;
    steps: number;
    target: number;
    rate: number;
    cpuThreads: number;
    message: string;
    cores: number;
  };
  trainingData: { scenes: number; waiting: number; lastImport: { file: string; added: number; scenes: number; at: string } | null };
  log: MonitorLog | null;
  folders: { contribute: string; trainer: string };
  updatedAt: string;
};

const LIVE_SECONDS = 120;
const HISTORY_LIMIT = 720;

const historyFile = () => path.join(app.getPath("userData"), "trainer-history.json");

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function sizeMb(file: string): number {
  try {
    return Math.round((fs.statSync(file).size / 1_048_576) * 10) / 10;
  } catch {
    return 0;
  }
}

function mtimeIso(file: string): string {
  try {
    return new Date(fs.statSync(file).mtimeMs).toISOString();
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* History: the chart's points, kept across launches.                  */
/* ------------------------------------------------------------------ */

let history: MonitorHistoryPoint[] | null = null;
let lastWrite = 0;

function isPoint(value: unknown): value is MonitorHistoryPoint {
  if (!value || typeof value !== "object") return false;
  const point = value as Record<string, unknown>;
  return Number.isFinite(Number(point.steps)) && Number.isFinite(Number(point.t));
}

function readHistoryFile(file: string): MonitorHistoryPoint[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed)
      ? parsed
        .filter(isPoint)
        .filter((point) => typeof point.run === "string" && point.run)
        .map((point) => ({
          t: Number(point.t),
          steps: Number(point.steps),
          smooth: Number(point.smooth ?? 0),
          block: Number(point.block ?? 0),
          run: String(point.run),
          ...(Number.isFinite(Number(point.scenes)) ? { scenes: Number(point.scenes) } : {}),
        }))
      : [];
  } catch {
    return [];
  }
}

function loadHistory(): MonitorHistoryPoint[] {
  if (history) return history;
  history = readHistoryFile(historyFile());
  return history;
}

function persistHistory(force = false): void {
  if (!history) return;
  if (!force && Date.now() - lastWrite < 4_000) return;
  lastWrite = Date.now();
  try {
    fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
    fs.writeFileSync(historyFile(), JSON.stringify(history.slice(-HISTORY_LIMIT)));
  } catch {
    // The chart is a convenience; failing to persist it must not break the monitor.
  }
}

/**
 * Every run-status.json is a real loss point; append it when it moves. Only the freshest run is
 * charted, so points from an older run cannot interleave with the current one. A pass that starts
 * back at a lower step count begins a new curve instead of drawing a jump across the old one.
 */
function ingest(runs: MonitorRun[]): MonitorHistoryPoint[] {
  const points = loadHistory();
  const freshest = [...runs]
    .filter((run) => run.updated && (run.smooth != null || run.block != null))
    .sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated))[0];
  if (!freshest) return points;
  const key = freshest.modelPath || freshest.label;
  const point: MonitorHistoryPoint = {
    t: Date.now(),
    steps: freshest.steps,
    smooth: freshest.smooth ?? 0,
    block: freshest.block ?? 0,
    scenes: freshest.scenes,
    run: key,
  };
  const last = points[points.length - 1];
  let next = points;
  if (!last) {
    next = [point];
  } else if (last.run !== key || point.steps + 200 < last.steps) {
    // A different run (or one that restarted lower) begins its own curve.
    next = [point];
  } else if (point.steps === last.steps) {
    if (last.smooth === point.smooth && last.block === point.block) return points;
    next = [...points.slice(0, -1), point];
  } else {
    next = [...points, point];
  }
  history = next.slice(-HISTORY_LIMIT);
  persistHistory();
  return history;
}

/* ------------------------------------------------------------------ */
/* GPU inventory, memory and real utilisation (Windows).               */
/* ------------------------------------------------------------------ */

let gpuCache: { at: number; value: MonitorGpu[] } = { at: 0, value: [] };
const GPU_PROBE = `
$video = @(Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM)
$mem = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -ErrorAction SilentlyContinue | Select-Object Name, DedicatedUsage)
$eng = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -ErrorAction SilentlyContinue | Where-Object { $_.UtilizationPercentage -gt 0 })
$agg = @{}
foreach ($e in $eng) {
  if ($e.Name -match 'pid_(\\d+)_luid_0x[0-9A-Fa-f]+_0x([0-9A-Fa-f]+)_phys_\\d+_eng_\\d+_engtype_(.+)$') {
    $procId = [int]$Matches[1]; $luid = $Matches[2].ToUpper();
    if (-not $agg.ContainsKey($luid)) { $agg[$luid] = @{ util = 0.0; apps = @{} } }
    $agg[$luid].util += [double]$e.UtilizationPercentage
    if (-not $agg[$luid].apps.ContainsKey($procId)) { $agg[$luid].apps[$procId] = 0.0 }
    $agg[$luid].apps[$procId] += [double]$e.UtilizationPercentage
  }
}
$out = @()
foreach ($luid in $agg.Keys) {
  $apps = @()
  foreach ($procId in $agg[$luid].apps.Keys) {
    $name = try { (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch { "pid $procId" }
    $apps += [pscustomobject]@{ name = $name; util = [Math]::Round($agg[$luid].apps[$procId]) }
  }
  $out += [pscustomobject]@{ luid = $luid; utilisation = [Math]::Min(100, [Math]::Round($agg[$luid].util)); apps = @($apps | Sort-Object util -Descending | Select-Object -First 4) }
}
@{ video = $video; memory = $mem; usage = $out } | ConvertTo-Json -Depth 6 -Compress
`;

/** "luid_0x00000000_0x0000C122_phys_0" -> "C122"; the last 0x segment is the adapter LUID. */
const luidOf = (name: unknown): string => {
  const parts = [...String(name ?? "").matchAll(/0x([0-9A-Fa-f]+)/g)];
  return (parts.at(-1)?.[1] ?? String(name ?? "")).toUpperCase();
};

function readGpus(): Promise<MonitorGpu[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  if (Date.now() - gpuCache.at < 4_000) return Promise.resolve(gpuCache.value);
  return new Promise((resolve) => {
    execFile("powershell", ["-NoProfile", "-Command", GPU_PROBE], { timeout: 8_000, windowsHide: true }, (error, stdout) => {
      let value: MonitorGpu[] = [];
      if (!error && stdout) {
        try {
          const parsed = JSON.parse(stdout) as { video?: unknown; memory?: unknown; usage?: unknown };
          const asArray = <T,>(input: unknown): T[] => (Array.isArray(input) ? input as T[] : input ? [input as T] : []);
          const video = asArray<{ Name?: string; AdapterRAM?: number }>(parsed.video);
          const memory = asArray<{ Name?: string; DedicatedUsage?: number }>(parsed.memory);
          const usage = asArray<{ luid?: string; utilisation?: number; apps?: Array<{ name?: string; util?: number }> }>(parsed.usage);
          const memByLuid = new Map(memory.map((row) => [luidOf(row.Name), Math.round(Number(row.DedicatedUsage ?? 0) / 1_048_576)]));
          const luids = [...new Set([...usage.map((row) => String(row.luid ?? "")), ...memByLuid.keys()])].filter(Boolean);
          const cards: MonitorGpu[] = luids.map((luid) => {
            const use = usage.find((row) => row.luid === luid);
            return {
              luid,
              name: "",
              usedMB: memByLuid.get(luid) ?? null,
              totalMB: null,
              utilisation: use ? Number(use.utilisation ?? 0) : 0,
              apps: asArray<{ name?: string; util?: number }>(use?.apps).map((app) => ({
                name: String(app.name ?? "app"),
                util: Number(app.util ?? 0),
              })),
            };
          });
          cards.sort((a, b) => (b.usedMB ?? 0) - (a.usedMB ?? 0));
          cards.forEach((card, index) => {
            const named = video[index];
            card.name = named?.Name ? String(named.Name).trim() : `GPU ${card.luid.slice(-4)}`;
            card.totalMB = named?.AdapterRAM ? Math.round(Number(named.AdapterRAM) / 1_048_576) : null;
          });
          // Windows exposes a software adapter LUID with no memory and no load; it is not a GPU.
          value = cards.filter((card) => Boolean(card.name) && ((card.usedMB ?? 0) > 0 || card.utilisation > 0 || card.totalMB !== null));
        } catch {
          value = [];
        }
      }
      gpuCache = { at: Date.now(), value };
      resolve(value);
    });
  });
}

/* ------------------------------------------------------------------ */
/* Runs and log.                                                       */
/* ------------------------------------------------------------------ */

let runsCache: { at: number; value: RunStatus[] } = { at: 0, value: [] };

function scanRuns(): RunStatus[] {
  if (Date.now() - runsCache.at < 1_500) return runsCache.value;
  const found = scanRunFiles(downloadsDir());
  for (const dir of [importsDir(), contributeDir(), trainerDir()]) {
    found.push(...scanRunFiles(dir, 0));
  }
  // A status file can be seen through more than one watched folder; one row per file.
  const unique = new Map(found.map((run) => [run.statusPath.toLowerCase(), run]));
  const value = [...unique.values()];
  runsCache = { at: Date.now(), value };
  return value;
}

const myRunDirs = () => [contributeDir(), importsDir(), trainerDir()].map((dir) => path.resolve(dir).toLowerCase());

function toRun(run: RunStatus, now = Date.now()): MonitorRun {
  const me = Boolean(run.statusPath) && myRunDirs().includes(path.resolve(path.dirname(run.statusPath)).toLowerCase());
  return {
    label: run.label,
    displayName: run.displayName,
    me,
    provider: run.provider,
    gpu: run.gpu,
    gpus: run.gpus,
    steps: run.steps,
    smooth: run.smooth,
    block: run.block,
    scenes: run.scenes,
    rate: run.rate,
    batch: run.batch,
    samplesPerSec: run.samplesPerSec,
    amp: "",
    note: "",
    updated: run.updated,
    modelPath: run.modelPath,
    modelMB: sizeMb(run.modelPath),
    live: run.updated ? now - Date.parse(run.updated) < LIVE_SECONDS * 1_000 : false,
  };
}

export function monitorFolders(): { contribute: string; trainer: string } {
  return { contribute: contributeDir(), trainer: trainerDir() };
}

function readLog(): MonitorLog | null {
  const candidates = [
    { path: path.join(contributeDir(), "contribute.log"), label: "Contribution log" },
    { path: path.join(trainerDir(), "trainer.log"), label: "Trainer log" },
  ];
  let best: { path: string; label: string; at: number } | null = null;
  for (const candidate of candidates) {
    try {
      const at = fs.statSync(candidate.path).mtimeMs;
      if (!best || at > best.at) best = { ...candidate, at };
    } catch {
      // Not written yet.
    }
  }
  if (!best) return null;
  try {
    return {
      path: best.path,
      label: best.label,
      at: new Date(best.at).toISOString(),
      text: fs.readFileSync(best.path, "utf8").slice(-6_000).replace(/\u0000/g, ""),
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Public state.                                                       */
/* ------------------------------------------------------------------ */

function collectRuns(now = Date.now()): MonitorRunsState {
  const runs = scanRuns().map((run) => toRun(run, now));
  const byRecency = [...runs].sort((a, b) => Date.parse(b.updated || "0") - Date.parse(a.updated || "0"));
  const active = byRecency.find((run) => run.updated) ?? null;
  return {
    live: Boolean(active?.live),
    displayName: savedDisplayName(),
    active,
    runs: [...runs].sort((a, b) => Number(b.live) - Number(a.live) || b.steps - a.steps),
    history: ingest(runs).slice(-360),
    updatedAt: new Date().toISOString(),
  };
}

/** Used by the Training tab every few seconds; deliberately skips the WMI GPU probe. */
export function trainerMonitorRuns(): MonitorRunsState {
  return collectRuns();
}

export async function trainerMonitorState(): Promise<MonitorState> {
  const now = Date.now();
  const base = collectRuns(now);
  const contribution = contributionStatus();
  const data = trainingDataStatus();
  const model = (() => {
    try {
      const status = modelStatus();
      return {
        steps: status.steps,
        source: status.source,
        trainedAt: status.trainedAt,
        mb: Math.round((status.bytes / 1_048_576) * 10) / 10,
        styles: status.styles,
        summary: status.summary,
        installed: status.installed,
      };
    } catch {
      return null;
    }
  })();
  const cores = os.cpus()?.length ?? 1;
  return {
    ...base,
    gpus: await readGpus(),
    cpu: { cores, model: os.cpus()?.[0]?.model?.trim() ?? "" },
    model,
    contribution: {
      enabled: contribution.enabled,
      share: contribution.share,
      startAtLogin: contribution.startAtLogin,
      running: contribution.running,
      steps: contribution.steps,
      target: contribution.target,
      rate: contribution.rate,
      cpuThreads: contribution.cpuThreads,
      message: contribution.message,
      cores,
    },
    trainingData: {
      scenes: data.scenes,
      waiting: data.waiting,
      lastImport: data.lastImport,
    },
    log: readLog(),
    folders: monitorFolders(),
  };
}

/** Kept for callers that only need the log tail (the panel polls state, which includes it). */
export function trainerMonitorLog(): MonitorLog | null {
  return readLog();
}
