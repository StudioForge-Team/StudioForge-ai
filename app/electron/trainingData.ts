/**
 * Training data auto-import: a `.npz` dropped into the app's training data folder is merged into
 * the trainer's scene cache without a dialog, then a training pass is nudged so it learns it.
 */
import { app } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { trainerEnv, trainerPython } from "./trainerRuntime";
import { contributeDir, downloadsDir, trainerDir, trainingDataDir } from "./storagePaths";

export type TrainingImport = {
  file: string;
  added: number;
  dropped: number;
  /** Scenes the importer refused because they were empty, debris, or wrongly labelled. */
  rejected: number;
  scenes: number;
  at: string;
};
/** Compact view of the last automatic quality report, shown in the Training monitor. */
export type QualitySummary = {
  passed: boolean;
  at: string;
  step: number;
  geometryIou: number | null;
  textOnlyIou: number | null;
  colourMae: number | null;
  viewIou: number | null;
  meshOkRate: number | null;
  failures: string[];
};
export type TrainingDataStatus = {
  folder: string;
  cache: string;
  scenes: number;
  waiting: number;
  running: boolean;
  growing: boolean;
  lastImport: TrainingImport | null;
  /** Timestamp of the last automatic rolling refresh, or 0 before the first one. */
  lastRefreshAt: number;
  /** When the next automatic refresh is due. */
  nextRefreshAt: number;
  /** Last pass's automatic quality report, or null before the first tested pass. */
  quality: QualitySummary | null;
  message: string;
};

/** Default batch for one refresh. The library is append-only, so the corpus has no cap. */
export const MORE_SCENES = 1_000;

/** Automatic growth: fetch a fresh batch and append every new object. */
const AUTO_SCENES = 1_000;
/** A shard can run out of unseen objects; try this many consecutive shards per refresh. */
const AUTO_SCAN = 4;
const AUTO_REFRESH_MS = 24 * 60 * 60_000;
const AUTO_RETRY_MS = 6 * 60 * 60_000;
const AUTO_POLL_MS = 10 * 60_000;
const SHARD_COUNT = 47;

const statePath = () => path.join(app.getPath("userData"), "training-data.json");
export const trainingDataFolder = trainingDataDir;
const archiveDir = () => path.join(trainingDataFolder(), "imported");
const cachePath = () => path.join(trainerDir(), "scenes_cache.npz");

const README = `StudioForge AI - training data

Drop a .npz scene pack here. The app merges it into the trainer's corpus automatically,
deletes the pack once every scene is merged, and the next training pass learns the new scenes.

The pack must hold:
  occ    occupancy (packed bits with a "packed" flag, or plain bool/uint8)
  col    colours (float16 or float32)
  texts  one caption per scene

Other .npz files are ignored until they have those arrays.

Every incoming scene is checked before it enters the corpus: empty volumes, solid blocks,
disconnected debris and rows without a real caption are refused instead of trained on.
The count is reported in Training. To review the weakest rows already in the corpus, run
  python trainer/audit_scenes.py --cache <cache.npz> --out audit --worst 10
which exports their images, angles, mesh and caption.

StudioForge also grows the library automatically: it streams a fresh Cap3D Objaverse batch
from Hugging Face and appends every object the library does not already have. A pack is deleted
as soon as its scenes are in the corpus, so nothing but the corpus itself stays on disk;
the caption table is removed once the source has no unseen objects left.
About 1 GB is downloaded per 1,000 fresh scenes, and it never downloads a whole source shard.
The source object id is the identity, so two different objects with the same caption are both
kept. Each item carries its description, a reference image, four rendered angles and the
voxel mesh it was built from.
`;

let status: TrainingDataStatus = {
  folder: trainingDataFolder(),
  cache: cachePath(),
  scenes: 0,
  waiting: 0,
  running: false,
  growing: false,
  lastImport: null,
  lastRefreshAt: 0,
  nextRefreshAt: 0,
  quality: null,
  message: "",
};
let child: ChildProcessWithoutNullStreams | null = null;
let growth: ChildProcessWithoutNullStreams | null = null;
let importing = false;
let poll: NodeJS.Timeout | null = null;
let lastRefreshAt = 0;
let nextRefreshAt = 0;
let refreshShard = 0;
let refreshSeed = 17;
let autoChecking = false;
// Shards that reported no unseen captioned objects. Without this, a refresh rotates back onto
// them forever and spends four shard scans a day to learn the same thing again.
let exhaustedShards = new Set<number>();

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function qualitySummary(): QualitySummary | null {
  const report = readJson(path.join(contributeDir(), "quality-report.json"));
  if (!report || report.kind !== "studioforge-quality-report") return null;
  const metrics = report.metrics && typeof report.metrics === "object"
    ? report.metrics as Record<string, unknown>
    : {};
  const numberOrNull = (value: unknown): number | null =>
    Number.isFinite(Number(value)) ? Number(value) : null;
  return {
    passed: report.passed === true,
    at: String(report.generatedAt ?? ""),
    step: numberOrNull(report.step) ?? 0,
    geometryIou: numberOrNull(metrics.geometryIou),
    textOnlyIou: numberOrNull(metrics.textOnlyIou),
    colourMae: numberOrNull(metrics.colourMae),
    viewIou: numberOrNull(metrics.viewIou),
    meshOkRate: numberOrNull(metrics.meshOkRate),
    failures: Array.isArray(report.failures) ? report.failures.map(String) : [],
  };
}

function corpusScenes(): number {
  // The installed model records the corpus size it trained on; trainer state.json only counts
  // scenes processed, so it is not a corpus total.
  const model = readJson(path.join(app.getPath("userData"), "own-model", "model.json"));
  const meta = model?.meta;
  const scenes = Number(meta && typeof meta === "object" ? (meta as Record<string, unknown>).scenes ?? 0 : 0);
  return Number.isFinite(scenes) ? scenes : 0;
}

function loadState() {
  const saved = readJson(statePath());
  const last = saved?.lastImport;
  if (last && typeof last === "object") {
    const entry = last as Record<string, unknown>;
    status.lastImport = {
      file: String(entry.file ?? ""),
      added: Number(entry.added ?? 0),
      dropped: Number(entry.dropped ?? 0),
      rejected: Number(entry.rejected ?? 0),
      scenes: Number(entry.scenes ?? 0),
      at: String(entry.at ?? ""),
    };
    status.scenes = Number(entry.scenes ?? 0) || status.scenes;
  }
  lastRefreshAt = Number(saved?.lastRefreshAt ?? 0) || 0;
  nextRefreshAt = Number(saved?.nextRefreshAt ?? 0) || 0;
  refreshShard = Math.max(0, Math.min(SHARD_COUNT - 1, Number(saved?.refreshShard ?? 0) || 0));
  refreshSeed = Math.max(1, Number(saved?.refreshSeed ?? 17) || 17);
  const exhausted = Array.isArray(saved?.exhaustedShards) ? saved.exhaustedShards : [];
  exhaustedShards = new Set(
    exhausted
      .map((value) => Number(value))
      .filter((value) => Number.isInteger(value) && value >= 0 && value < SHARD_COUNT),
  );
  status.lastRefreshAt = lastRefreshAt;
  status.nextRefreshAt = nextRefreshAt;
  // The installed model and the last import can describe different moments. The larger
  // count is the real corpus after a pack or a copied cache, so never report a stale total.
  status.scenes = Math.max(status.scenes, corpusScenes());
}

function persist() {
  try {
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify({
      lastImport: status.lastImport,
      lastRefreshAt,
      nextRefreshAt,
      refreshShard,
      refreshSeed,
      exhaustedShards: [...exhaustedShards].sort((a, b) => a - b),
    }, null, 2));
  } catch {
    // Losing the last-import badge is harmless.
  }
}

export function ensureTrainingDataFolder() {
  try {
    fs.mkdirSync(trainingDataFolder(), { recursive: true });
    const readme = path.join(trainingDataFolder(), "README.txt");
    if (!fs.existsSync(readme)) fs.writeFileSync(readme, README);
    fs.mkdirSync(archiveDir(), { recursive: true });
  } catch {
    // The folder is a convenience; the watcher simply finds nothing.
  }
}

function waitingFiles(): string[] {
  const downloads = downloadsDir();
  const names: string[] = [];
  for (const dir of [trainingDataFolder(), downloads]) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.toLowerCase().endsWith(".npz")) continue;
      if (dir === trainingDataFolder()) {
        names.push(path.join(dir, name));
      } else if (/^scenes[-_ ]|^data[-_ ]|training[-_ ]/i.test(name)) {
        // Downloads itself only for clearly-named packs, so a stray cache copy is not swallowed.
        names.push(path.join(dir, name));
      }
    }
  }
  return [...new Set(names)];
}

function scriptPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "trainer", "import_training_data.py")
    : path.join(app.getAppPath(), "trainer", "import_training_data.py");
}

function fetchScriptPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "trainer", "fetch_more_scenes.py")
    : path.join(app.getAppPath(), "trainer", "fetch_more_scenes.py");
}

function runOne(file: string, keep?: number): Promise<{ ok: boolean; added: number; dropped: number; rejected: number; scenes: number; error?: string }> {
  return new Promise((resolve) => {
    const script = scriptPath();
    if (!fs.existsSync(script)) {
      resolve({ ok: false, added: 0, dropped: 0, rejected: 0, scenes: 0, error: `import script missing at ${script}` });
      return;
    }
    let out = "";
    let err = "";
    const args = [script, "--cache", status.cache];
    if (keep && keep > 0) args.push("--keep", String(Math.round(keep)));
    args.push(file);
    const proc = spawn(trainerPython(), args, {
      cwd: app.isPackaged ? os.homedir() : app.getAppPath(),
      windowsHide: true,
      env: trainerEnv(),
    });
    child = proc;
    proc.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    proc.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });
    proc.on("error", (error) => {
      child = null;
      resolve({ ok: false, added: 0, dropped: 0, rejected: 0, scenes: 0, error: String(error) });
    });
    proc.on("exit", (code) => {
      child = null;
      const lines = out.trim().split(/\r?\n/).filter(Boolean);
      let parsed: { ok?: boolean; added?: number; dropped?: number; rejected?: number; scenes?: number; error?: string } = {};
      for (const line of lines.reverse()) {
        try {
          parsed = JSON.parse(line);
          break;
        } catch {
          // Keep looking for the JSON summary.
        }
      }
      if (code === 0 && parsed.ok !== false) {
        resolve({
          ok: true,
          added: Number(parsed.added ?? 0),
          dropped: Number(parsed.dropped ?? 0),
          rejected: Number(parsed.rejected ?? 0),
          scenes: Number(parsed.scenes ?? 0),
        });
      } else {
        resolve({ ok: false, added: 0, dropped: 0, rejected: 0, scenes: 0, error: parsed.error || err.trim().split(/\r?\n/).at(-1) || `exit ${code ?? "?"}` });
      }
    });
  });
}

async function importAll(
  onImported: (status: TrainingDataStatus) => void,
  keep?: number,
  direct?: string,
): Promise<TrainingDataStatus> {
  ensureTrainingDataFolder();
  status.waiting = waitingFiles().length;
  if (child || growth || importing) return status;
  importing = true;
  try {
    for (const file of direct ? [direct] : waitingFiles()) {
      status.running = true;
      status.message = `importing ${path.basename(file)}…`;
      const result = await runOne(file, keep);
      status.running = false;
      if (!result.ok) {
        status.message = `could not import ${path.basename(file)}: ${result.error ?? "unknown error"}`;
        persist();
        return status;
      }
      // Every row is in the corpus now, so the pack is a duplicate. Delete it instead of
      // archiving it; a delete the filesystem refuses (a scanner holding the file) falls back
      // to the archive, which the next prune clears.
      try {
        fs.rmSync(file, { force: true });
      } catch {
        try {
          fs.renameSync(file, path.join(archiveDir(), path.basename(file)));
        } catch {
          try {
            fs.copyFileSync(file, path.join(archiveDir(), path.basename(file)));
            fs.unlinkSync(file);
          } catch {
            // It stays in place; a later poll retries, and the merge above is idempotent.
          }
        }
      }
      status.lastImport = {
        file: path.basename(file),
        added: result.added,
        dropped: result.dropped,
        rejected: result.rejected,
        scenes: result.scenes,
        at: new Date().toISOString(),
      };
      status.scenes = result.scenes;
      // Naming the refused scenes is the point of the gate: a silent drop looks like a bug,
      // and a user whose pack was mostly broken needs to know why nothing changed.
      const refused = result.rejected
        ? `, refused ${result.rejected.toLocaleString()} unusable scene${result.rejected === 1 ? "" : "s"}`
        : "";
      status.message = result.added
        ? `added ${result.added.toLocaleString()} new scene${result.added === 1 ? "" : "s"}${refused}${result.dropped ? ` and removed ${result.dropped.toLocaleString()} oldest` : ""} — ${result.scenes.toLocaleString()} in the corpus`
        : refused
          ? `no new scenes: ${result.rejected.toLocaleString()} refused by the quality check (empty, debris, or no usable caption)`
          : "no new scenes (captions already in the corpus)";
      persist();
      onImported({ ...status });
    }
  } finally {
    importing = false;
    pruneMergedPacks();
    status.waiting = waitingFiles().length;
  }
  return status;
}

type GrowOptions = {
  /** Optional trim for a manual job. 0/undefined keeps every old scene (the default). */
  keep?: number;
  /** Automatic refresh bookkeeping and cleanup; manual drops never delete the user's files. */
  automatic?: boolean;
  shard?: number;
  seed?: number;
  /** Consecutive shards to try when one has no unseen objects left. */
  scan?: number;
};

function markRefresh(ok: boolean): void {
  lastRefreshAt = ok ? Date.now() : lastRefreshAt;
  nextRefreshAt = Date.now() + (ok ? AUTO_REFRESH_MS : AUTO_RETRY_MS);
  status.lastRefreshAt = lastRefreshAt;
  status.nextRefreshAt = nextRefreshAt;
  persist();
}

/**
 * Packs and half-written copies are redundant once their scenes live in the cache.
 *
 * The corpus keeps the occupancy, colours, views and caption of every scene, so a merged pack
 * is only a duplicate: about 100 MB per refresh, or tens of GB over the life of the library.
 * A failed import leaves its pack alone; this only clears packs whose rows are already merged
 * (the archive only ever receives files after a successful merge).
 */
function pruneMergedPacks(): void {
  try {
    for (const name of fs.readdirSync(archiveDir())) {
      if (/\.npz$/i.test(name)) fs.rmSync(path.join(archiveDir(), name), { force: true });
    }
  } catch {
    // The archive may not exist yet.
  }
  try {
    for (const name of fs.readdirSync(trainerDir())) {
      if (/^more-scenes-.*\.npz$/i.test(name)) {
        fs.rmSync(path.join(trainerDir(), name), { force: true });
      }
    }
  } catch {
    // Nothing staged.
  }
  // The SQLite mirror is kept: open_scene_store appends only the new rows, so a refresh does
  // not rebuild the whole corpus. A trim still rebuilds because the row order changes.
}

/**
 * Half-written copies a killed merge or store build left behind are corpus-sized in the worst
 * case. Startup is the only safe time to clear them: during a pass, `<cache>.sqlite.tmp` is a
 * store rebuild that may have been running for minutes.
 */
function pruneStaleTemporaries(): void {
  try {
    for (const name of fs.readdirSync(trainerDir())) {
      if (/^scenes_cache\.(?:npz|sqlite)\.tmp/i.test(name)) {
        fs.rmSync(path.join(trainerDir(), name), { force: true });
      }
    }
  } catch {
    // Nothing half-written.
  }
}

/**
 * The 255 MB Cap3D caption table is a fetch-time lookup, not training data. Once every shard
 * has given all it has, no refresh will read it again, so keeping it would be pure storage.
 */
function pruneCaptionTable(): void {
  const data = path.join(trainerDir(), "data");
  try {
    for (const name of fs.readdirSync(data)) {
      if (/^Cap3D_.*\.csv(\.part)?$/i.test(name) || /\.csv\.part$/i.test(name)) {
        fs.rmSync(path.join(data, name), { force: true });
      }
    }
  } catch {
    // No table was downloaded on this PC.
  }
}

function trainingEnabled(): boolean {
  const saved = readJson(path.join(app.getPath("userData"), "contribution.json"));
  return saved?.enabled !== false;
}

/** The next shard with data left, or -1 when every shard is in the library already. */
function nextShard(from: number): number {
  for (let offset = 0; offset < SHARD_COUNT; offset += 1) {
    const shard = (from + offset) % SHARD_COUNT;
    if (!exhaustedShards.has(shard)) return shard;
  }
  return -1;
}

/** Remember shards the fetcher found empty so later refreshes skip them. */
function markShardsExhausted(first: number, scan: number, quiet = false): void {
  const added: number[] = [];
  for (let offset = 0; offset < Math.max(1, scan); offset += 1) {
    const shard = (first + offset) % SHARD_COUNT;
    if (!exhaustedShards.has(shard)) {
      exhaustedShards.add(shard);
      added.push(shard);
    }
  }
  if (!added.length) return;
  persist();
  if (exhaustedShards.size >= SHARD_COUNT) pruneCaptionTable();
  if (quiet) return;
  status.message = exhaustedShards.size >= SHARD_COUNT
    ? "the scene source is exhausted: every Cap3D shard is already in the library, and its caption table was removed"
    : `shard${added.length === 1 ? "" : "s"} ${added.join(", ")} had no unseen scenes left; ${SHARD_COUNT - exhaustedShards.size} still have data`;
}

async function waitForTrainerIdle(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!trainerBusy()) return true;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  return !trainerBusy();
}

/** A live trainer locks the corpus; replacing it mid-pass would validate on disappearing rows. */
function trainerBusy(): boolean {
  const marker = path.join(contributeDir(), "background-pass.json");
  if (!fs.existsSync(marker)) return false;
  const saved = readJson(marker);
  const pid = Number(saved?.pid ?? 0);
  if (!Number.isFinite(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    try { fs.rmSync(marker, { force: true }); } catch { /* stale marker */ }
    return false;
  }
}

/** Fetch a fresh pack and append every object the library does not already have. */
async function maybeAutoRefresh(onImported: (status: TrainingDataStatus) => void): Promise<void> {
  if (autoChecking || growth || child || importing) return;
  if (!trainingEnabled()) {
    nextRefreshAt = Date.now() + AUTO_REFRESH_MS;
    status.nextRefreshAt = nextRefreshAt;
    persist();
    return;
  }
  if (Date.now() < nextRefreshAt) return;
  if (!fs.existsSync(status.cache)) return;
  // The download can run alongside a pass. Only the cache swap waits for the gap between
  // passes, so a continuously-training app still rotates instead of deferring forever.
  if (trainerBusy()) status.message = "Downloading fresh scenes while the current training pass finishes.";
  autoChecking = true;
  try {
    const shard = nextShard(refreshShard);
    if (shard < 0) {
      status.message = `the scene source is exhausted: all ${SHARD_COUNT} Cap3D shards are in the library`;
      // Do not ask again for a month: the source has no new objects to give.
      nextRefreshAt = Date.now() + 30 * 24 * 60 * 60_000;
      status.nextRefreshAt = nextRefreshAt;
      persist();
      pruneCaptionTable();
      return;
    }
    const seed = refreshSeed;
    // Advance before downloading: a shard with no unseen objects must not wedge every future
    // refresh on the same shard.
    refreshShard = (shard + 1) % SHARD_COUNT;
    refreshSeed = refreshSeed + 1;
    persist();
    // No keep: the corpus is the library, and the library never forgets a scene.
    await growMoreScenes(AUTO_SCENES, onImported, { automatic: true, shard, seed, scan: AUTO_SCAN });
  } finally {
    autoChecking = false;
  }
}

/**
 * Fetch a fresh pack from Cap3D Objaverse and merge it. The source shards are ~48 GB, so the
 * Python helper reads the zip index over HTTP ranges and downloads only the PLY entries it
 * needs. Automatic refreshes append; only an explicit `keep` trims the oldest rows.
 */
export function growMoreScenes(
  count = MORE_SCENES,
  onImported: (status: TrainingDataStatus) => void = () => undefined,
  options: GrowOptions = {},
): Promise<TrainingDataStatus> {
  ensureTrainingDataFolder();
  if (growth || child || importing) {
    status.message = "another training-data job is already running";
    return Promise.resolve({ ...status });
  }
  // The caption table is deleted once every shard is used up. Refusing here keeps a manual
  // request from spending 255 MB to download it again just to learn the same thing.
  if (exhaustedShards.size >= SHARD_COUNT) {
    status.message = `the scene source is exhausted: all ${SHARD_COUNT} Cap3D shards are in the library`;
    return Promise.resolve({ ...status });
  }
  const wanted = Math.max(100, Math.round(Number(count) || MORE_SCENES));
  const script = fetchScriptPath();
  if (!fs.existsSync(script)) {
    status.message = `scene fetcher missing at ${script}`;
    return Promise.resolve({ ...status });
  }
  const pack = path.join(trainerDir(), `more-scenes-${Date.now()}.npz`);
  status.growing = true;
  status.message = `getting ${wanted.toLocaleString()} more scenes (about ${Math.max(1, Math.round(wanted / 1_000)).toLocaleString()} GB)…`;
  const proc = spawn(
    trainerPython(),
    [
      script,
      "--cache", status.cache,
      "--count", String(wanted),
      "--shard", String(options.shard ?? 0),
      "--scan", String(Math.max(1, Math.round(options.scan ?? 1))),
      "--seed", String(options.seed ?? 17),
      "--data", path.join(trainerDir(), "data"),
      "--out", pack,
    ],
    {
      cwd: app.isPackaged ? os.homedir() : app.getAppPath(),
      windowsHide: true,
      env: trainerEnv(),
    },
  );
  growth = proc;
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let progress = "";
    let settled = false;
    const finish = async (code: number | null) => {
      if (settled) return;
      settled = true;
      growth = null;
      status.growing = false;
      if (code !== 0) {
        let detail = "the scene source failed";
        for (const line of out.trim().split(/\r?\n/).reverse()) {
          try {
            const parsed = JSON.parse(line) as { error?: string };
            if (parsed.error) { detail = parsed.error; break; }
          } catch {
            // Keep looking for the helper's final JSON summary.
          }
        }
        if (detail === "the scene source failed") {
          detail = err.trim().split(/\r?\n/).at(-1) || detail;
        }
        status.message = `could not get more scenes: ${detail}`;
        try { fs.rmSync(pack, { force: true }); } catch { /* nothing to clean */ }
        // "No new captioned scenes remain" is the source saying these shards are used up, not a
        // network failure. Remember it so the next refresh moves on instead of rescanning.
        if (options.automatic && /no new captioned scenes remain/i.test(detail)) {
          markShardsExhausted(options.shard ?? 0, options.scan ?? 1);
        }
        if (options.automatic) markRefresh(false);
        onImported({ ...status });
        resolve({ ...status });
        return;
      }
      if (options.automatic) {
        // Never swap the corpus underneath a pass. Training restarts 10 seconds after the last
        // step, so wait for that short gap; the npz replace itself is atomic in the importer.
        status.message = "Fresh scenes downloaded; waiting for the gap between training passes…";
        const idle = await waitForTrainerIdle(20 * 60_000);
        if (!idle) {
          status.message = "Fresh scenes are ready but the app stayed busy training. They will be retried.";
          try { fs.rmSync(pack, { force: true }); } catch { /* nothing to clean */ }
          markRefresh(false);
          onImported({ ...status });
          resolve({ ...status });
          return;
        }
        status.message = `downloaded up to ${wanted.toLocaleString()} scenes; appending them to the library…`;
        const beforeImportAt = status.lastImport?.at ?? "";
        // No nudge until the pack is merged and the old packs are pruned.
        await importAll(() => undefined, options.keep, pack);
        const fresh = status.lastImport?.at !== beforeImportAt && Number(status.lastImport?.added ?? 0) > 0;
        if (fresh) {
          pruneMergedPacks();
          markRefresh(true);
        } else {
          try { fs.rmSync(pack, { force: true }); } catch { /* nothing to clean */ }
          markRefresh(false);
        }
        onImported({ ...status });
        resolve({ ...status });
        return;
      }
      try {
        fs.renameSync(pack, path.join(trainingDataFolder(), path.basename(pack)));
      } catch (error) {
        status.message = `could not stage the new scenes: ${error instanceof Error ? error.message : String(error)}`;
        onImported({ ...status });
        resolve({ ...status });
        return;
      }
      status.message = `downloaded up to ${wanted.toLocaleString()} scenes; adding them to the corpus…`;
      await importAll(onImported, options.keep);
      resolve({ ...status });
    };
    proc.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      out += text;
      // The helper names each shard it skips on the way to one with data; remember them so the
      // next refresh does not pay to scan them again.
      for (const match of text.matchAll(/shard (\d+): no new captioned scenes/gi)) {
        markShardsExhausted(Number(match[1]), 1, true);
      }
      const matches = [...out.matchAll(/progress (\d+)\/(\d+)/g)];
      const match = matches.at(-1);
      if (match && match[0] !== progress) {
        progress = match[0];
        status.message = `getting more scenes: ${Number(match[1]).toLocaleString()} of ${Number(match[2]).toLocaleString()}…`;
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => { err += chunk.toString(); });
    proc.on("error", (error) => {
      err += String(error);
      void finish(1);
    });
    proc.on("exit", (code) => { void finish(code); });
  });
}

export function trainingDataStatus(): TrainingDataStatus {
  status.waiting = waitingFiles().length;
  status.quality = qualitySummary();
  return { ...status };
}

export function triggerTrainingImport(onImported?: (status: TrainingDataStatus) => void): Promise<TrainingDataStatus> {
  return importAll(onImported ?? (() => undefined));
}

/** Starts the watcher; returns a stop function. */
export function registerTrainingData(onImported: (status: TrainingDataStatus) => void): () => void {
  loadState();
  ensureTrainingDataFolder();
  // A pack left behind by a previous launch (or by a build that archived merged packs) is a
  // duplicate of corpus rows; clear it now rather than carrying it for the life of the profile.
  pruneMergedPacks();
  pruneStaleTemporaries();
  status.waiting = waitingFiles().length;
  // Anything left in the folder at launch is data the user expected to be used.
  setTimeout(() => void importAll(onImported), 4_000);
  poll = setInterval(() => void importAll(onImported), 8_000);
  poll.unref?.();
  // The corpus rotates by itself. The first check waits a minute so launch and the first trainer
  // preparation are not competing with a large download; later checks are infrequent.
  const autoKick = setTimeout(() => void maybeAutoRefresh(onImported), 60_000);
  const autoPoll = setInterval(() => void maybeAutoRefresh(onImported), AUTO_POLL_MS);
  autoKick.unref?.();
  autoPoll.unref?.();
  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(trainingDataFolder(), { persistent: false }, () => void importAll(onImported));
  } catch {
    // Polling covers it.
  }
  return () => {
    if (poll) clearInterval(poll);
    clearTimeout(autoKick);
    clearInterval(autoPoll);
    watcher?.close();
    for (const running of [child, growth]) {
      if (!running) continue;
      try {
        running.kill();
      } catch {
        // Already gone.
      }
    }
  };
}
