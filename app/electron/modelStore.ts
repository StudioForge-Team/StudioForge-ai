import { app } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ModelFileError,
  coarseScaleFromText,
  headsOf,
  isSupportedSpatial,
  modelLayoutKey,
  modelSummary,
  parseModelFile,
  shouldUpgrade,
  stepsOf,
  supportsSpatialLayout,
  validateModel,
  validationAllows,
} from "./modelFile";
import { FORGE_3D_NAME } from "./modelBrand";
import { getActiveModel, setActiveModel, type OwnModel } from "./ownVoxelModel";
import { SPATIAL_UNET } from "./ownUnetWeights";
import { contributeDir, downloadsDir, importsDir, trainerDir } from "./storagePaths";

// Kept as exports for the modules that already import these paths from the model store.
export { contributeDir, importsDir, trainerDir };

export function trainerPaths() {
  const dir = trainerDir();
  return {
    dir,
    checkpoint: path.join(dir, "checkpoint.pt"),
    state: path.join(dir, "state.json"),
    export: path.join(dir, "own-model.json"),
    stop: path.join(dir, "stop.flag"),
    log: path.join(dir, "trainer.log"),
  };
}

/** The installed model lives outside the app bundle so importing needs no rebuild. */
export function installedPath(): string {
  return path.join(app.getPath("userData"), "own-model", "model.json");
}

/** Remembers which checkpoint the owner picked, so auto-upgrade cannot silently undo it. */
function selectionPath(): string {
  return path.join(path.dirname(installedPath()), "selection.json");
}

const IMPORTS_README = `StudioForge AI - model imports

Drop a trained model file here (own-model.json, or a legacy own-model.ts) and the app installs it live; no restart.
The newest valid local export wins. A model from another PC is installed when it is at
least 500 steps newer, so a half-finished run cannot replace a better one.

Every 32³ and 64³ checkpoint is a Forge 3D model. Switch
between them in Settings -> Forge 3D; the choice is remembered across restarts.

Contribution exports and the trainer's own folder are watched too.

Also drop a run-status.json from another PC here (or anywhere in Downloads) and the
training dashboard will show that GPU, its steps and its rate.

Nothing is deleted from the imports folder.
`;

export function ensureImportsFolder(): string {
  const dir = importsDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
    const readme = path.join(dir, "README.txt");
    if (!fs.existsSync(readme)) fs.writeFileSync(readme, IMPORTS_README);
  } catch {
    // A missing app-data folder is not fatal: importing still works through the file dialog.
  }
  return dir;
}

type FoundModel = { file: string; model: OwnModel; local: boolean };
type Candidate = { model: OwnModel; file?: string; local?: boolean };

/** A corrupt installed checkpoint is surfaced instead of silently pretending it loaded. */
let installedModelError = "";

/**
 * A model is up to ~55 MB, so parsing one is expensive. The import watcher sees every training
 * status write and polls every 20 seconds; without this signature check it re-reads every model in
 * the staging folders each time, which balloons the main process and eventually stalls the app.
 */
const seenModelFiles = new Map<string, string>();

/** Header reads are cheap; the cache keeps a 5-second Settings refresh from touching every file. */
const headCache = new Map<string, { stamp: string; head: ModelHead | null }>();

export type ModelKind = "bundled" | "trainer" | "contribution" | "import" | "installed";

export type ModelEntry = {
  /** Stable for this source, so Settings can select it again after a restart. */
  id: string;
  name: string;
  kind: ModelKind;
  file: string;
  fingerprint: string;
  summary: string;
  arch: string;
  grid: number;
  colourGrid: number;
  steps: number;
  scenes: number;
  imageIou: number | null;
  textIou: number | null;
  /** Evaluation protocol version; scores are only comparable within one revision. */
  modelRevision: number;
  trainedAt: string;
  updatedAt: string;
  bytes: number;
  active: boolean;
  builtIn: boolean;
  source: string;
};

export type ModelList = {
  models: ModelEntry[];
  mode: "auto" | "pinned";
  activeId: string;
};

export type ModelStatus = {
  installed: boolean;
  /** True when a removable installed copy exists on disk (even if the built-in model is active). */
  hasInstalledCopy: boolean;
  /** Friendly name of the active checkpoint. Every local checkpoint is called Forge 3D. */
  name: string;
  grid: number;
  mode: "auto" | "pinned";
  selectionId: string;
  imageIou: number | null;
  textIou: number | null;
  source: string;
  summary: string;
  bytes: number;
  steps: number;
  loss: number;
  scenes: number;
  trainedAt: string;
  trainerRunning: boolean;
  trainerExportPath: string;
  trainerExportAt: string;
  trainerSteps: number;
  trainerLoss: number;
  styles: string[];
  blockLoss: number;
  texturePrior: boolean;
  modelRevision: number;
  /** Set when an installed checkpoint existed but could not be parsed or validated. */
  loadError: string;
};

type TrainerState = { steps?: number; loss?: number; blockLoss?: number; scenes?: number; updated?: string };

type ModelMeta = {
  name?: string;
  steps?: number;
  loss?: number;
  scenes?: number;
  trainedAt?: string;
  source?: string;
  valLoss?: number;
  bestStep?: number;
  imageIou?: number;
  textIou?: number;
  focusPrompt?: string;
  focusIou?: number;
  frame?: string;
  modelRevision?: number;
};

type ModelHead = {
  arch: string;
  grid: number;
  colourGrid: number;
  weightCount: number;
  hidden: number;
  embed: number;
  subwords: number;
  vocabLength: number;
  image: { size: number; channels: number };
  textVolume: boolean;
  textCoarse: boolean;
  textFeat: boolean;
  coarseScale?: number;
  meta: ModelMeta;
};

type Selection = { mode: "auto" | "pinned"; id?: string; pinnedAt?: string };

const KIND_RANK: Record<ModelKind, number> = {
  bundled: 0,
  trainer: 1,
  contribution: 2,
  import: 3,
  installed: 4,
};

function safeStat(file: string): fs.Stats | null {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function modelFileStamp(file: string): string | null {
  const stat = safeStat(file);
  return stat ? `${stat.mtimeMs}:${stat.size}` : null;
}

function alreadyHandled(file: string, stamp: string): boolean {
  const key = path.resolve(file).toLowerCase();
  if (seenModelFiles.get(key) === stamp) return true;
  seenModelFiles.set(key, stamp);
  return false;
}

function finiteOrNull(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Reads a byte range without pulling a 55 MB checkpoint into memory. */
function readSlice(file: string, start: number, length: number): string | null {
  try {
    const stat = fs.statSync(file);
    if (!stat.size) return null;
    const offset = Math.max(0, start < 0 ? stat.size + start : start);
    const size = Math.min(length, stat.size - offset);
    if (size <= 0) return null;
    const buffer = Buffer.alloc(size);
    const handle = fs.openSync(file, "r");
    try {
      fs.readSync(handle, buffer, 0, size, offset);
    } finally {
      fs.closeSync(handle);
    }
    return buffer.toString("utf8");
  } catch {
    return null;
  }
}

function numberFrom(text: string, key: string): number {
  // JSON quotes the key; a legacy TypeScript literal does not. `\b` keeps "grid" from matching
  // the tail of "colourGrid".
  const match = text.match(new RegExp(`(?:["']${key}["']|\\b${key})\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`));
  return match ? Number(match[1]) : 0;
}

/** The metadata block is the last key in a trainer export, so the tail is enough. */
function metaFrom(text: string): ModelMeta {
  const matches = [...text.matchAll(/(?:["']meta["']|\bmeta)\s*:/g)];
  const marker = matches.length ? matches[matches.length - 1].index ?? -1 : -1;
  if (marker >= 0) {
    const colon = text.indexOf("{", marker);
    const end = text.lastIndexOf("}");
    if (colon >= 0 && end > colon) {
      try {
        const parsed = JSON.parse(text.slice(colon, end)) as ModelMeta;
        if (parsed && typeof parsed === "object") return parsed;
      } catch {
        // A truncated tail or a hand-edited export: fall back to the scalar fields below.
      }
    }
  }
  const meta: ModelMeta = {};
  const steps = numberFrom(text, "steps");
  if (steps) meta.steps = steps;
  const scenes = numberFrom(text, "scenes");
  if (scenes) meta.scenes = scenes;
  const valLoss = numberFrom(text, "valLoss");
  if (valLoss) meta.valLoss = valLoss;
  const imageIou = numberFrom(text, "imageIou");
  if (imageIou) meta.imageIou = imageIou;
  const textIou = numberFrom(text, "textIou");
  if (textIou) meta.textIou = textIou;
  const modelRevision = numberFrom(text, "modelRevision");
  if (modelRevision) meta.modelRevision = modelRevision;
  return meta;
}

/** Counts the vocabulary array without parsing the multi-megabyte weight payload. */
function vocabCountFrom(text: string): number {
  const match = text.match(/\bvocab["']?\s*:\s*\[([\s\S]*?)\]/);
  if (!match) return 0;
  try {
    const list = JSON.parse(`[${match[1]}]`) as unknown;
    return Array.isArray(list) ? list.length : 0;
  } catch {
    return match[1].split(",").filter((part) => part.trim()).length;
  }
}

/** The layout fields are at the start; the training metadata is at the end. */
function readModelHead(file: string): ModelHead | null {
  // The layout follows the 606-word vocabulary in trainer exports, so 4 KB is not always enough.
  const headText = readSlice(file, 0, 65_536);
  if (!headText) return null;
  if (!/\bvocab["']?\s*:/.test(headText) && !/\bweights["']?\s*:/.test(headText) && !/\barch["']?\s*:\s*["']spatial-unet["']/.test(headText)) {
    return null;
  }
  const arch = headText.match(/\barch["']?\s*:\s*["']([^"']+)["']/)?.[1] ?? "mlp";
  const grid = numberFrom(headText, "grid");
  const colourGrid = numberFrom(headText, "colourGrid");
  const weightCount = numberFrom(headText, "weightCount");
  if (!grid || !colourGrid || !weightCount) return null;
  const coarseScale = coarseScaleFromText(headText);
  const image = headText.match(/\bimage["']?\s*:\s*\{\s*["']?size["']?\s*:\s*(\d+)(?:\s*,\s*["']?channels["']?\s*:\s*(\d+))?/);
  return {
    arch,
    grid,
    colourGrid,
    weightCount,
    hidden: numberFrom(headText, "hidden"),
    embed: numberFrom(headText, "embed"),
    subwords: numberFrom(headText, "subwords"),
    vocabLength: vocabCountFrom(headText),
    image: { size: image ? Number(image[1]) : 0, channels: image && image[2] ? Number(image[2]) : 1 },
    textVolume: /\btextVolume["']?\s*:\s*true/.test(headText),
    textCoarse: /\btextCoarse["']?\s*:\s*true/.test(headText),
    textFeat: /\btextFeat["']?\s*:\s*true/.test(headText),
    ...(coarseScale !== null ? { coarseScale } : {}),
    meta: metaFrom(readSlice(file, -32_768, 32_768) ?? ""),
  };
}

function modelHead(file: string): ModelHead | null {
  const stamp = modelFileStamp(file);
  if (!stamp) return null;
  const cached = headCache.get(file);
  if (cached?.stamp === stamp) return cached.head;
  const head = readModelHead(file);
  headCache.set(file, { stamp, head });
  return head;
}

function headSupported(head: ModelHead | null): head is ModelHead {
  return Boolean(head && supportsSpatialLayout(head));
}

function fingerprintOfHead(head: ModelHead): string {
  return [
    head.arch,
    head.grid,
    head.colourGrid,
    head.weightCount,
    head.image.size,
    head.image.channels,
    Number(head.meta.steps ?? 0),
    Number(head.meta.valLoss ?? 0),
  ].join(":");
}

function fingerprintOfModel(model: OwnModel | null): string {
  if (!model) return "";
  return [
    modelLayoutKey(model),
    Number(model.meta?.steps ?? 0),
    Number(model.meta?.valLoss ?? 0),
  ].join(":");
}

function isBundledModel(model: OwnModel | null): boolean {
  return Boolean(model && fingerprintOfModel(model) === fingerprintOfModel(SPATIAL_UNET as OwnModel));
}

function kindLabel(kind: ModelKind): string {
  switch (kind) {
    case "bundled":
      return "Built into this build";
    case "trainer":
      return "Training export on this PC";
    case "contribution":
      return "Contribution export";
    case "import":
      return "Imported file";
    default:
      return "Installed copy";
  }
}

function nameFor(): string {
  // The user asked for one name for every local 3D checkpoint. The row's grid, step count and
  // kind still separate two Forge 3D models; a file or trainer cannot inject another name.
  return FORGE_3D_NAME;
}

function descriptorFromHead(
  head: ModelHead,
  file: string,
  kind: ModelKind,
  id: string,
  bytes: number,
  updatedAt: string,
): ModelEntry {
  const steps = Number(head.meta.steps ?? 0) || 0;
  const scenes = Number(head.meta.scenes ?? 0) || 0;
  return {
    id,
    name: nameFor(),
    kind,
    file,
    fingerprint: fingerprintOfHead(head),
    summary: `${head.grid}³ occupancy · ${head.colourGrid}³ colour · ${head.weightCount.toLocaleString()} weights`,
    arch: head.arch,
    grid: head.grid,
    colourGrid: head.colourGrid,
    steps,
    scenes,
    imageIou: finiteOrNull(head.meta.imageIou),
    textIou: finiteOrNull(head.meta.textIou),
    modelRevision: Number(head.meta.modelRevision ?? 0) || 0,
    trainedAt: typeof head.meta.trainedAt === "string" ? head.meta.trainedAt : "",
    updatedAt,
    bytes,
    active: false,
    builtIn: kind === "bundled",
    source: typeof head.meta.source === "string" && head.meta.source ? head.meta.source : kindLabel(kind),
  };
}

function descriptorFromModel(model: OwnModel, kind: ModelKind, id: string): ModelEntry {
  const head: ModelHead = {
    arch: model.arch ?? "mlp",
    grid: Number(model.grid) || 0,
    colourGrid: Number(model.colourGrid) || 0,
    weightCount: Number(model.weightCount) || 0,
    hidden: Number(model.hidden) || 0,
    embed: Number(model.embed) || 0,
    subwords: Number(model.subwords) || 0,
    vocabLength: model.vocab?.length ?? 0,
    image: { size: Number(model.image?.size) || 0, channels: Number(model.image?.channels) || 1 },
    textVolume: model.textVolume === true,
    textCoarse: model.textCoarse === true,
    textFeat: model.textFeat === true,
    ...(model.coarseScale !== undefined ? { coarseScale: Number(model.coarseScale) } : {}),
    meta: model.meta ?? {},
  };
  return descriptorFromHead(
    head,
    "",
    kind,
    id,
    model.weights?.length ?? 0,
    typeof model.meta?.trainedAt === "string" ? model.meta.trainedAt : "",
  );
}

function fileEntry(file: string, kind: ModelKind, id: string): ModelEntry | null {
  const head = modelHead(file);
  if (!headSupported(head)) return null;
  const stat = safeStat(file);
  if (!stat) return null;
  return descriptorFromHead(head, file, kind, id, stat.size, new Date(stat.mtimeMs).toISOString());
}

function fileId(file: string): string {
  return crypto.createHash("sha1").update(path.resolve(file).toLowerCase()).digest("hex").slice(0, 12);
}

function bundledEntry(): ModelEntry | null {
  const model = SPATIAL_UNET as OwnModel;
  if (!isSupportedSpatial(model) || !model.weights || !model.vocab?.length) return null;
  return descriptorFromModel(model, "bundled", "bundled");
}

function readSelection(): Selection | null {
  const value = readJson<Partial<Selection>>(selectionPath());
  if (!value) return null;
  if (value.mode === "auto") return { mode: "auto" };
  if (value.mode === "pinned" && typeof value.id === "string" && value.id) {
    return {
      mode: "pinned",
      id: value.id,
      ...(typeof value.pinnedAt === "string" ? { pinnedAt: value.pinnedAt } : {}),
    };
  }
  return null;
}

function writeSelection(selection: Selection | null): void {
  const file = selectionPath();
  try {
    if (!selection) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temporary, JSON.stringify(selection), "utf8");
    fs.renameSync(temporary, file);
  } catch (error) {
    console.error("Could not save the 3D model choice:", error instanceof Error ? error.message : error);
  }
}

export function modelStatus(): ModelStatus {
  const paths = trainerPaths();
  const state = readJson<TrainerState>(paths.state);
  const model = getActiveModel();
  const exportStat = safeStat(paths.export);
  const updated = state?.updated ? Date.parse(state.updated) : 0;
  const running = Number.isFinite(updated) && Date.now() - updated < 120_000;
  const hasWeights = Boolean(model.weights) && Array.isArray(model.vocab) && model.vocab.length > 0;
  const installedStat = safeStat(installedPath());
  const selection = readSelection();
  const grid = Number(model.grid) || 0;
  const scenes = Number(model.meta?.scenes ?? 0) || 0;
  return {
    installed: hasWeights,
    hasInstalledCopy: Boolean(installedStat && installedStat.size > 0),
    name: nameFor(),
    grid,
    mode: selection?.mode === "pinned" ? "pinned" : "auto",
    selectionId: selection?.id ?? "",
    imageIou: finiteOrNull(model.meta?.imageIou),
    textIou: finiteOrNull(model.meta?.textIou),
    source: model.meta?.source ?? (hasWeights ? "bundled" : ""),
    summary: hasWeights ? modelSummary(model) : "",
    bytes: hasWeights ? model.weights.length : 0,
    steps: model.meta?.steps ?? 0,
    loss: model.meta?.loss ?? 0,
    scenes,
    trainedAt: model.meta?.trainedAt ?? "",
    trainerRunning: running,
    trainerExportPath: paths.export,
    trainerExportAt: exportStat ? new Date(exportStat.mtimeMs).toISOString() : "",
    trainerSteps: state?.steps ?? 0,
    trainerLoss: state?.loss ?? 0,
    blockLoss: state?.blockLoss ?? 0,
    styles: hasWeights ? headsOf(model).map((head) => head.style) : [],
    texturePrior: model.texturePrior === true,
    modelRevision: Number(model.meta?.modelRevision ?? 0) || 0,
    loadError: installedModelError,
  };
}

/**
 * Every model Settings can switch to. The same checkpoint can exist in the installed mirror, the
 * trainer export and an import folder; it is listed once, preferring the live source so a pinned
 * choice follows new training exports instead of a frozen copy.
 */
export function listModels(): ModelList {
  ensureImportsFolder();
  const selection = readSelection();
  const mode = selection?.mode === "pinned" ? "pinned" : "auto";
  const activeFingerprint = fingerprintOfModel(getActiveModel());
  const entries: ModelEntry[] = [];

  const bundled = bundledEntry();
  if (bundled) entries.push(bundled);

  const trainer = fileEntry(trainerPaths().export, "trainer", "trainer");
  if (trainer) entries.push(trainer);

  for (const { dir, kind } of [
    { dir: contributeDir(), kind: "contribution" as const },
    { dir: importsDir(), kind: "import" as const },
  ]) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((name) => /\.(json|ts)$/i.test(name)).slice(0, 30);
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      const entry = fileEntry(file, kind, `file-${fileId(file)}`);
      if (entry) entries.push(entry);
    }
  }

  const installed = fileEntry(installedPath(), "installed", "installed");
  if (installed) entries.push(installed);

  const byFingerprint = new Map<string, ModelEntry>();
  for (const entry of entries) {
    if (!entry.fingerprint) continue;
    const seen = byFingerprint.get(entry.fingerprint);
    if (!seen || KIND_RANK[entry.kind] < KIND_RANK[seen.kind]) byFingerprint.set(entry.fingerprint, entry);
  }

  const models = [...byFingerprint.values()].map((entry) => ({
    ...entry,
    active: entry.fingerprint === activeFingerprint,
  }));
  models.sort((left, right) =>
    Number(right.active) - Number(left.active)
    || KIND_RANK[left.kind] - KIND_RANK[right.kind]
    || right.steps - left.steps);
  return {
    models,
    mode,
    activeId: models.find((model) => model.active)?.id ?? "",
  };
}

function loadEntryModel(entry: ModelEntry): OwnModel {
  const model = entry.builtIn
    ? SPATIAL_UNET as OwnModel
    : validateModel(parseModelFile(fs.readFileSync(entry.file, "utf8")));
  if (!isSupportedSpatial(model)) {
    throw new ModelFileError("That file is not a supported StudioForge spatial model. Use a 32³ or 64³ trainer export.");
  }
  return model;
}

function resolvePinned(id: string): OwnModel | null {
  // The installed mirror can be hidden by the "same checkpoint, live source first" de-duplication,
  // so resolve it by its real path instead of requiring a list entry.
  if (id === "installed") {
    const file = installedPath();
    if (fs.existsSync(file)) {
      try {
        const model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
        if (isSupportedSpatial(model)) return model;
      } catch {
        // Fall through to the list and then the automatic choice.
      }
    }
  }
  const models = listModels().models;
  const direct = models.find((model) => model.id === id);
  if (direct) {
    try {
      return loadEntryModel(direct);
    } catch (error) {
      installedModelError = `The chosen 3D model could not be loaded (${error instanceof Error ? error.message : String(error)}).`;
    }
  }
  if (id !== "installed") {
    const installed = models.find((model) => model.id === "installed");
    if (installed) {
      try {
        return loadEntryModel(installed);
      } catch {
        // Fall through to the automatic choice.
      }
    }
  }
  return null;
}

function mirrorInstalledModel(model: OwnModel): void {
  const file = installedPath();
  const current = fileEntry(file, "installed", "installed");
  if (current && current.fingerprint === fingerprintOfModel(model)) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(model));
    headCache.delete(file);
    seenModelFiles.delete(path.resolve(file).toLowerCase());
  } catch (error) {
    console.error("Could not persist the active model:", error instanceof Error ? error.message : error);
  }
}

function modelsInFolder(dir: string, label: string, local: boolean, minSteps = 0): FoundModel[] {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir).filter((name) => /\.(json|ts)$/i.test(name)).slice(0, 20);
  } catch {
    return [];
  }
  const models: FoundModel[] = [];
  for (const name of entries) {
    const file = path.join(dir, name);
    const head = modelHead(file);
    if (!headSupported(head)) continue;
    const candidateSteps = Number(head.meta.steps ?? 0) || 0;
    // A local contribution is allowed to replace the installed copy even when it selected the
    // same starting checkpoint (same step count), because it is the user's newest export. Cross-PC
    // and stale copies still need to beat the installed step count.
    if (candidateSteps <= minSteps && !(local && newerThanInstalled(file))) continue;
    try {
      const model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
      if (!isSupportedSpatial(model)) continue;
      models.push({ file, model: { ...model, meta: { ...model.meta, source: `${label}${path.sep}${name}` } }, local });
    } catch {
      // A run-status.json or a half-written export in the folder is simply skipped.
    }
  }
  return models.sort((left, right) => stepsOf(right.model) - stepsOf(left.model));
}

/** The imports folder, plus the app's own contribution output folder. */
function modelsInImportsFolder(minSteps = 0): FoundModel[] {
  ensureImportsFolder();
  return [
    ...modelsInFolder(importsDir(), "StudioForge imports", false, minSteps),
    ...modelsInFolder(contributeDir(), "StudioForge contribution", true, minSteps),
  ].sort((left, right) => stepsOf(right.model) - stepsOf(left.model));
}

function newerThanInstalled(file: string): boolean {
  const installed = safeStat(installedPath());
  const candidate = safeStat(file);
  return Boolean(candidate && (!installed || candidate.mtimeMs > installed.mtimeMs + 1_000));
}

/**
 * A local file that is merely newer must not replace a better-installed model. A fresh training
 * run starts its step count at zero, so without this a 500-step first pass could install over a
 * bundled 7,000-step spatial model. A short continuation is still welcome when its held-out score
 * is at least as good; otherwise it needs the normal +500-step margin.
 */
function localModelBeats(current: OwnModel | null, candidate: OwnModel): boolean {
  if (!current || !validationAllows(current, candidate)) return false;
  const currentRevision = Number(current.meta?.modelRevision ?? 0) || 0;
  const candidateRevision = Number(candidate.meta?.modelRevision ?? 0) || 0;
  const sameGrid = Number(current.grid ?? 0) === Number(candidate.grid ?? 0);
  if (candidateRevision > currentRevision && sameGrid) return true;
  if (shouldUpgrade(stepsOf(current), stepsOf(candidate))) return true;
  const currentScore = Number(current?.meta?.imageIou);
  const candidateScore = Number(candidate.meta?.imageIou);
  const currentText = Number(current.meta?.textIou);
  const candidateText = Number(candidate.meta?.textIou);
  if (Number.isFinite(currentScore) && Number.isFinite(candidateScore)
    && Number.isFinite(currentText) && Number.isFinite(candidateText)
    && candidateScore >= currentScore - 0.002 && candidateText >= currentText + 0.005) return true;
  // A prompted correction is allowed the same 0.002 general-quality tolerance the focused
  // trainer uses. Without this, a pass that clearly improved its prompt could be exported and
  // then silently rejected because general IoU moved by a thousandth.
  const focusPrompt = candidate.meta?.focusPrompt;
  const focusScore = Number(candidate.meta?.focusIou);
  if (typeof focusPrompt === "string" && focusPrompt.trim().length > 0
    && Number.isFinite(focusScore) && focusScore >= 0.55
    && Number.isFinite(currentScore) && Number.isFinite(candidateScore)
    && candidateScore >= currentScore - 0.002) return true;
  if (Number.isFinite(currentScore) && Number.isFinite(candidateScore)) return candidateScore >= currentScore;
  return stepsOf(candidate) >= stepsOf(current);
}

function compatibleUpgrade(current: OwnModel | null, candidate: OwnModel): boolean {
  if (!isSupportedSpatial(candidate)) return false;
  if (!current) return true;
  const currentRevision = Number(current.meta?.modelRevision ?? 0) || 0;
  const candidateRevision = Number(candidate.meta?.modelRevision ?? 0) || 0;
  const sameGrid = Number(current.grid ?? 0) === Number(candidate.grid ?? 0);
  if (candidateRevision > currentRevision && sameGrid) return true;
  return shouldUpgrade(stepsOf(current), stepsOf(candidate));
}

/**
 * Models trained on different devices keep separate step counters, so a public checkpoint from
 * another PC can have fewer steps yet a better held-out score. Accept it only when the layout is
 * identical, image IoU improves by the publisher's margin, and text IoU stays within the same
 * tolerance the trainer uses. A different grid or layout still needs the normal step margin, so a
 * fresh 64³ install is never swapped for an old 32³ checkpoint just because their scores differ.
 */
function trainedDataUpgrade(current: OwnModel | null, candidate: OwnModel): boolean {
  if (!isSupportedSpatial(candidate)) return false;
  if (!current) return true;
  const currentRevision = Number(current.meta?.modelRevision ?? 0) || 0;
  const candidateRevision = Number(candidate.meta?.modelRevision ?? 0) || 0;
  const sameGrid = Number(current.grid ?? 0) === Number(candidate.grid ?? 0);
  if (candidateRevision > currentRevision && sameGrid) return true;
  if (modelLayoutKey(current) !== modelLayoutKey(candidate)) return false;
  const currentScore = Number(current.meta?.imageIou);
  const candidateScore = Number(candidate.meta?.imageIou);
  if (!Number.isFinite(currentScore) || !Number.isFinite(candidateScore)) return false;
  const currentText = Number(current.meta?.textIou);
  const candidateText = Number(candidate.meta?.textIou);
  if (Number.isFinite(currentText) && Number.isFinite(candidateText) && candidateText < currentText - 0.003) return false;
  const imageBetter = candidateScore >= currentScore + 0.002;
  const textBetter = Number.isFinite(currentText) && Number.isFinite(candidateText)
    && candidateText >= currentText + 0.005 && candidateScore >= currentScore - 0.002;
  return imageBetter || textBetter;
}

function candidatesForAuto(installed: OwnModel | null): Candidate[] {
  const candidates: Candidate[] = modelsInImportsFolder(stepsOf(installed)).map((item) => ({
    model: item.model,
    file: item.file,
    local: item.local,
  }));
  // A model downloaded before launch must be considered at startup, not only after the first
  // watcher poll. The watcher still moves it into the imports folder later.
  candidates.push(...modelsInFolder(downloadsDir(), "Downloads", false, stepsOf(installed)).map((item) => ({
    model: item.model,
    file: item.file,
    local: item.local,
  })));

  const spatial = SPATIAL_UNET as OwnModel;
  if (isSupportedSpatial(spatial) && spatial.weights && spatial.vocab?.length) candidates.push({ model: spatial });

  const exportFile = trainerPaths().export;
  const exportHead = modelHead(exportFile);
  if (headSupported(exportHead)) {
    const exportSteps = Number(exportHead.meta.steps ?? 0) || 0;
    if (exportSteps > stepsOf(installed) || newerThanInstalled(exportFile)) {
      try {
        const model = validateModel(parseModelFile(fs.readFileSync(exportFile, "utf8")));
        if (isSupportedSpatial(model)) candidates.push({ model, file: exportFile, local: true });
      } catch {
        // A half-written export is ignored; the installed model stays.
      }
    }
  }
  return candidates;
}

function chooseAuto(installed: OwnModel | null, candidates: Candidate[]): OwnModel | null {
  const currentSteps = stepsOf(installed);
  const localRecent = candidates
    .filter((candidate) => candidate.file && candidate.local && newerThanInstalled(candidate.file)
      && localModelBeats(installed, candidate.model))
    .sort((left, right) => stepsOf(right.model) - stepsOf(left.model))[0];
  if (localRecent) return localRecent.model;
  const currentRevision = Number(installed?.meta?.modelRevision ?? 0) || 0;
  const installedGrid = Number(installed?.grid ?? 0);
  const upgraded = candidates
    .filter((candidate) => (shouldUpgrade(currentSteps, stepsOf(candidate.model))
      || ((Number(candidate.model.meta?.modelRevision ?? 0) || 0) > currentRevision
        && installedGrid > 0 && Number(candidate.model.grid ?? 0) === installedGrid))
      && validationAllows(installed, candidate.model))
    .sort((left, right) => stepsOf(right.model) - stepsOf(left.model))[0];
  return upgraded?.model ?? null;
}

/**
 * Called once at startup. A remembered choice wins; otherwise the model bundled into this build,
 * the trainer's latest export, contribution output, imports and the previous install are ranked by
 * training progress. Both 32³ and 64³ spatial checkpoints are valid.
 */
export function loadInstalledModel(): void {
  const file = installedPath();
  installedModelError = "";
  let installed: OwnModel | null = null;
  if (fs.existsSync(file)) {
    try {
      const parsed = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
      if (isSupportedSpatial(parsed)) installed = parsed;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      installedModelError = `The installed 3D model could not be loaded (${reason}). The bundled trained checkpoint is active instead; import a valid model to replace it.`;
      console.error("Stored 3D model could not be loaded:", reason);
    }
  }

  const selection = readSelection();
  // "Built-in" is a real choice, not an update of the old installed copy. Resolve it directly:
  // the quality guard below is only for a pinned source that training overwrote, and it would
  // otherwise keep a higher-step installed 32³ model after the user chose the built-in 64³.
  if (selection?.mode === "pinned" && selection.id === "bundled") {
    const bundled = SPATIAL_UNET as OwnModel;
    if (isSupportedSpatial(bundled)) {
      installedModelError = "";
      setActiveModel(bundled);
      return;
    }
  }
  if (selection?.mode === "pinned" && selection.id) {
    const pinned = resolvePinned(selection.id);
    if (pinned) {
      installedModelError = "";
      // A pinned source can be overwritten by a later training run. Do not let a restart bypass
      // the validation guard the live watcher applies: a worse continuation keeps the installed
      // checkpoint until the user explicitly picks the newer file in Settings.
      if (installed && fingerprintOfModel(pinned) !== fingerprintOfModel(installed) && !localModelBeats(installed, pinned)) {
        setActiveModel(installed);
        return;
      }
      mirrorInstalledModel(pinned);
      setActiveModel(pinned);
      return;
    }
    // The chosen file moved or was deleted. Keep its installed copy if there is one, otherwise
    // fall back to the automatic choice.
    if (selection.id !== "installed") {
      const installedChoice = resolvePinned("installed");
      if (installedChoice) {
        writeSelection({ mode: "pinned", id: "installed", pinnedAt: new Date().toISOString() });
        installedModelError = "";
        setActiveModel(installedChoice);
        return;
      }
    }
    writeSelection(null);
  }

  const newest = chooseAuto(installed, candidatesForAuto(installed));
  if (newest && fingerprintOfModel(newest) !== fingerprintOfModel(installed)) {
    if (!isBundledModel(newest)) mirrorInstalledModel(newest);
    setActiveModel(newest);
    return;
  }
  if (installed) {
    setActiveModel(installed);
    return;
  }
  const spatial = SPATIAL_UNET as OwnModel;
  if (isSupportedSpatial(spatial)) {
    // The built-in checkpoint lives in the app bundle; mirroring 16 MB of it into userData is
    // unnecessary and makes Settings offer a no-op "Show file" / "Remove installed copy".
    setActiveModel(spatial);
  } else {
    setActiveModel(null);
  }
}

function installModelObject(model: OwnModel, source: string, selectionId?: string): ModelStatus {
  if (!isSupportedSpatial(model)) {
    throw new ModelFileError("That file is not a supported StudioForge spatial model. Use a 32³ or 64³ trainer export.");
  }
  installedModelError = "";
  const payload: OwnModel = selectionId === "bundled"
    ? model
    : { ...model, meta: { ...model.meta, source } };
  // Preserve the checkpoint's training date: rewriting it on every switch made the Settings card
  // claim the model had just been trained. Selecting the built-in model must not overwrite the
  // owner's installed library checkpoint; pinned "bundled" already ignores that file on restart.
  if (selectionId !== "bundled") mirrorInstalledModel(payload);
  setActiveModel(payload);
  if (selectionId) {
    writeSelection({ mode: "pinned", id: selectionId, pinnedAt: new Date().toISOString() });
  }
  return modelStatus();
}

export function importModelText(text: string, source: string): ModelStatus {
  return installModelObject(validateModel(parseModelFile(text)), source, "installed");
}

/**
 * Installs a downloaded/remote model only when it is a real upgrade and the owner has not pinned a
 * specific model. Public trained-data releases can lag behind the model bundled with the app;
 * letting them overwrite the active model unconditionally made a fresh install briefly load an
 * older checkpoint (and its old validation split) before the local export watcher corrected it.
 */
export function importModelTextIfPreferred(text: string, source: string): ModelStatus | null {
  if (readSelection()?.mode === "pinned") return null;
  const candidate = validateModel(parseModelFile(text));
  if (!isSupportedSpatial(candidate)) return null;
  const current = getActiveModel();
  if (!compatibleUpgrade(current, candidate) && !trainedDataUpgrade(current, candidate)) return null;
  if (!validationAllows(current, candidate)) return null;
  return installModelObject(candidate, source);
}

export function importModelFile(file: string): ModelStatus {
  const stat = safeStat(file);
  if (!stat || stat.size < 1024) throw new ModelFileError("That file is empty or missing.");
  return importModelText(fs.readFileSync(file, "utf8"), path.basename(file));
}

/** The window stays answerable while a 55 MB checkpoint is read; parsing then installs it. */
export async function importModelFileAsync(file: string): Promise<ModelStatus> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    throw new ModelFileError("That file is empty or missing.");
  }
  if (!stat || stat.size < 1024) throw new ModelFileError("That file is empty or missing.");
  return importModelText(await fs.promises.readFile(file, "utf8"), path.basename(file));
}

/** Switch to one of the checkpoints listed by `listModels`. */
export function selectModel(id: string): ModelStatus {
  const entry = listModels().models.find((model) => model.id === id);
  if (!entry) throw new ModelFileError("That model is no longer available. Refresh the list and try again.");
  return installModelObject(loadEntryModel(entry), `selected: ${entry.name}`, entry.id);
}

/** Return to the automatic newest-model policy. */
export function useAutoModel(): ModelStatus {
  writeSelection({ mode: "auto" });
  loadInstalledModel();
  return modelStatus();
}

/** Remove the installed copy and pin the bundled 64³ Forge 3D model. */
export function removeInstalledModel(): ModelStatus {
  installedModelError = "";
  const file = installedPath();
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // A locked file just stays; the bundled model is used either way.
  }
  headCache.delete(file);
  seenModelFiles.delete(path.resolve(file).toLowerCase());
  writeSelection({ mode: "pinned", id: "bundled", pinnedAt: new Date().toISOString() });
  const spatial = SPATIAL_UNET as OwnModel;
  setActiveModel(isSupportedSpatial(spatial) ? spatial : null);
  return modelStatus();
}

/**
 * Uses a fresh local trainer export during the same session. The modeler used to pick one up only
 * on the next launch, so training appeared to have no effect on what the generator built.
 */
export function adoptTrainerModel(): ModelStatus | null {
  if (readSelection()?.mode === "pinned") return null;
  const file = trainerPaths().export;
  const stamp = modelFileStamp(file);
  if (!stamp || alreadyHandled(file, stamp)) return null;
  const head = modelHead(file);
  if (!headSupported(head)) return null;
  const current = getActiveModel();
  const candidateSteps = Number(head.meta.steps ?? 0) || 0;
  if (candidateSteps <= stepsOf(current) && !newerThanInstalled(file)) return null;
  let model: OwnModel;
  try {
    model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
  if (!isSupportedSpatial(model)) return null;
  if (fingerprintOfModel(model) === fingerprintOfModel(current)) return null;
  if (!localModelBeats(current, model)) return null;
  try {
    return installModelObject(model, "trainer export: own-model.json");
  } catch {
    return null;
  }
}

/**
 * When the owner pinned a file-backed model, reload that same source when training replaces it.
 * Quality guards still apply, so a worse continuation cannot silently downgrade the build.
 */
export function adoptPinnedModel(): ModelStatus | null {
  const selection = readSelection();
  if (selection?.mode !== "pinned" || !selection.id || selection.id === "bundled") return null;
  const entry = listModels().models.find((model) => model.id === selection.id);
  if (!entry || !entry.file) return null;
  const stamp = modelFileStamp(entry.file);
  if (!stamp) return null;
  const key = `pinned:${entry.file.toLowerCase()}`;
  if (seenModelFiles.get(key) === stamp) return null;
  seenModelFiles.set(key, stamp);
  let model: OwnModel;
  try {
    model = loadEntryModel(entry);
  } catch {
    return null;
  }
  const current = getActiveModel();
  if (fingerprintOfModel(model) === fingerprintOfModel(current)) return null;
  if (!localModelBeats(current, model)) return null;
  try {
    return installModelObject(model, `updated: ${entry.name}`, entry.id);
  } catch {
    return null;
  }
}

function harvestDownloads(): void {
  let names: string[] = [];
  try {
    names = fs.readdirSync(downloadsDir()).filter((name) => /^own[-_ ]?model.*\.(json|ts)$/i.test(name));
  } catch {
    return;
  }
  for (const name of names) {
    const source = path.join(downloadsDir(), name);
    const target = path.join(importsDir(), name);
    if (source === target) continue;
    try {
      const from = safeStat(source);
      const to = safeStat(target);
      // A download with the same name as an older import used to stay in Downloads forever.
      // Replace the staged copy when the new file is different, then move it into place.
      const newer = !to || Boolean(from && from.mtimeMs > to.mtimeMs);
      if (!newer) continue;
      fs.mkdirSync(importsDir(), { recursive: true });
      fs.rmSync(target, { force: true });
      fs.renameSync(source, target);
      headCache.delete(target);
      seenModelFiles.delete(path.resolve(target).toLowerCase());
    } catch {
      // A locked file just stays where it is; the next poll tries again. The adoption loop also
      // scans Downloads directly, so a newer model is still usable in the meantime.
    }
  }
}

/**
 * Watches every place a model can land: the imports folder, the contribution output, loose
 * Downloads, and the trainer export. It installs newer local training without a restart.
 */
export function adoptDownloadedModel(): ModelStatus | null {
  ensureImportsFolder();
  harvestDownloads();
  if (readSelection()?.mode === "pinned") return null;
  const found: FoundModel[] = [];
  for (const { dir, local } of [
    { dir: importsDir(), local: false },
    { dir: contributeDir(), local: true },
    { dir: downloadsDir(), local: false },
  ]) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((name) => /\.(json|ts)$/i.test(name));
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      const stamp = modelFileStamp(file);
      if (!stamp) continue;
      const head = modelHead(file);
      if (!headSupported(head)) {
        alreadyHandled(file, stamp);
        continue;
      }
      // A contribution export can have the same step count as the installed model (the trainer
      // keeps the best-validation checkpoint). Parsing the 55 MB payload is what made the whole
      // app hitch at the end of every pass.
      const candidateSteps = Number(head.meta.steps ?? 0) || 0;
      const currentRevision = Number(getActiveModel().meta?.modelRevision ?? 0) || 0;
      const candidateRevision = Number(head.meta.modelRevision ?? 0) || 0;
      const sameGrid = Number(head.grid ?? 0) === Number(getActiveModel().grid ?? 0);
      if (candidateSteps <= stepsOf(getActiveModel())
        && !(sameGrid && candidateRevision > currentRevision)
        && !(local && newerThanInstalled(file))) {
        alreadyHandled(file, stamp);
        continue;
      }
      if (alreadyHandled(file, stamp)) continue;
      try {
        const model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
        if (isSupportedSpatial(model)) found.push({ file, model, local });
      } catch {
        // Not a model file (or still downloading); skip it.
      }
    }
  }
  if (!found.length) return null;
  const mtimeOf = (file: string): number => safeStat(file)?.mtimeMs ?? 0;
  // A tie on total steps is common when the trainer keeps the best-validation checkpoint. The
  // local contribution must win that tie over the older imports copy, otherwise the newest
  // export is parsed and then silently ignored.
  found.sort((left, right) => stepsOf(right.model) - stepsOf(left.model)
    || Number(right.local) - Number(left.local)
    || mtimeOf(right.file) - mtimeOf(left.file));
  const current = getActiveModel();
  const best = found[0];
  if (fingerprintOfModel(best.model) === fingerprintOfModel(current)) return null;
  // A local contribution or a fresh trainer output is the model this PC just made. It may be a
  // short first run, so a newer file can install even below the cross-PC 500-step threshold.
  const installable = (compatibleUpgrade(current, best.model)
    || (best.local && newerThanInstalled(best.file) && localModelBeats(current, best.model)))
    && validationAllows(current, best.model);
  if (!installable) return null;
  try {
    return installModelObject(best.model, `auto-import: ${path.basename(best.file)}`);
  } catch {
    return null;
  }
}

/** Starts the auto-import loop and reports each installed model. Returns a stop function. */
export function startModelImportWatcher(onInstalled: (status: ModelStatus) => void): () => void {
  let timer: NodeJS.Timeout | null = null;
  const adopt = () => {
    const pinned = adoptPinnedModel();
    const imported = adoptDownloadedModel();
    const trained = adoptTrainerModel();
    return pinned ?? trained ?? imported;
  };
  const run = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const status = adopt();
      if (status) onInstalled(status);
    }, 1500);
  };
  const watchers: fs.FSWatcher[] = [];
  const isModelEvent = (name: string | Buffer | null): boolean => !name || /\.(json|ts)$/i.test(String(name));
  for (const dir of [importsDir(), contributeDir(), downloadsDir(), trainerDir()]) {
    try {
      watchers.push(fs.watch(dir, { persistent: false }, (_event, name) => {
        if (isModelEvent(name)) run();
      }));
    } catch {
      // Watching is a convenience; the poll below still covers it.
    }
  }
  const poll = setInterval(() => {
    const status = adopt();
    if (status) onInstalled(status);
  }, 20_000);
  poll.unref?.();
  return () => {
    if (timer) clearTimeout(timer);
    clearInterval(poll);
    for (const watcher of watchers) watcher.close();
  };
}
