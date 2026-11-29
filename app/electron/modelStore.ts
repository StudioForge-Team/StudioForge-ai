import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { headsOf, modelSummary, parseModelFile, shouldUpgrade, stepsOf, validateModel, validationAllows, ModelFileError } from "./modelFile";
import { getActiveModel, setActiveModel, type OwnModel } from "./ownVoxelModel";
import { getTextModel } from "./ownTextModelRuntime";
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

const IMPORTS_README = `StudioForge AI - model imports

Drop a trained model file here (own-model.json) and the app installs it live; no restart.
The newest valid local export wins. A model from another PC is installed when it is at
least 500 steps newer, so a half-finished run cannot replace a better one.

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

/** A corrupt installed checkpoint is surfaced instead of silently pretending it loaded. */
let installedModelError = "";

/**
 * A model is ~55 MB, so parsing one is expensive. The import watcher sees every training status
 * write and polls every 20 seconds; without this signature check it re-reads every model in the
 * staging folders each time, which balloons the main process and eventually stalls the app.
 */
const seenModelFiles = new Map<string, string>();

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

/** The model JSON puts metadata at the end, so a few KB is enough to avoid parsing 55 MB. */
function stepsFromMeta(file: string): number | null {
  try {
    const stat = fs.statSync(file);
    const length = Math.min(8_192, stat.size);
    if (length <= 0) return null;
    const buffer = Buffer.alloc(length);
    const handle = fs.openSync(file, "r");
    try {
      fs.readSync(handle, buffer, 0, length, stat.size - length);
    } finally {
      fs.closeSync(handle);
    }
    const matches = [...buffer.toString("utf8").matchAll(/"steps"\s*:\s*(\d+)/g)];
    const value = matches.at(-1)?.[1];
    return value === undefined ? null : Number(value);
  } catch {
    return null;
  }
}

/** Every valid model in one staging folder. Half-written exports and status files are skipped. */
function modelsInFolder(dir: string, label: string, local: boolean, minSteps = 0): FoundModel[] {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(dir).filter((name) => /\.json$/i.test(name)).slice(0, 20);
  } catch {
    return [];
  }
  const models: FoundModel[] = [];
  for (const name of entries) {
    const file = path.join(dir, name);
    // Read the trailing metadata first. Parsing every 55 MB export just to discover that it is
    // not newer than the installed model was the startup memory spike.
    const candidateSteps = stepsFromMeta(file);
    // A local contribution is allowed to replace the installed copy even when it selected the
    // same starting checkpoint (same step count), because it is the user's newest export. Cross-PC
    // and stale copies still need to beat the installed step count.
    if (candidateSteps !== null && candidateSteps <= minSteps && !(local && newerThanInstalled(file))) continue;
    try {
      const model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
      // Only the 64³ spatial model is eligible; an older 32³ file must not quietly downgrade
      // the modeler when it is dropped into an imports folder.
      if (!isHighDetail(model)) continue;
      models.push({ file, model: { ...model, meta: { ...model.meta, source: `${label}${path.sep}${name}` } }, local });
    } catch {
      // A run-status.json or a half-written export in the folder is simply skipped.
    }
  }
  return models.sort((a, b) => stepsOf(b.model) - stepsOf(a.model));
}

/** The imports folder, plus the app's own contribution output folder. */
function modelsInImportsFolder(minSteps = 0): FoundModel[] {
  ensureImportsFolder();
  return [
    ...modelsInFolder(importsDir(), "StudioForge imports", false, minSteps),
    ...modelsInFolder(contributeDir(), "StudioForge contribution", true, minSteps),
  ].sort((a, b) => stepsOf(b.model) - stepsOf(a.model));
}

const newerThanInstalled = (file: string): boolean => {
  const installed = safeStat(installedPath());
  const candidate = safeStat(file);
  return Boolean(candidate && (!installed || candidate.mtimeMs > installed.mtimeMs + 1_000));
};

/**
 * The MLP predates the spatial model's held-out score, so it uses the measured baseline for the
 * bundled text model: 0.6948 mean occupancy IoU on the 393 held-out scenes from
 * trainer/eval_models.py. A spatial model is only adopted when its exported meta reports at least
 * 0.005 above this, so a U-Net that measures below the text model never displaces it.
 */
const MLP_IMAGE_IOU = 0.6948;

/** The shipped modeler runs the high-detail 64³ spatial U-Net, not an older 32³ file. */
const HIGH_DETAIL_GRID = 64;

function isHighDetail(model: OwnModel | null): boolean {
  return Boolean(model && model.arch === "spatial-unet" && Number(model.grid) >= HIGH_DETAIL_GRID);
}

/**
 * A new architecture replaces an older one only when it is demonstrably better on held-out
 * image+text IoU. Step counts from two different architectures are not comparable.
 */
function architecturePreferred(current: OwnModel | null, candidate: OwnModel): boolean {
  if (candidate.arch !== "spatial-unet" || current?.arch === "spatial-unet") return false;
  const candidateScore = Number(candidate.meta?.imageIou);
  const currentScore = Number(current?.meta?.imageIou);
  const baseline = Number.isFinite(currentScore) ? currentScore : MLP_IMAGE_IOU;
  return Number.isFinite(candidateScore) && candidateScore >= baseline + 0.005;
}

const architectureOf = (model: OwnModel | null): string | null => (model ? model.arch ?? "mlp" : null);

/** Step counts from two architectures are not comparable, so only equal ones may be raced. */
function sameArchitecture(current: OwnModel | null, candidate: OwnModel): boolean {
  const arch = architectureOf(current);
  return arch === null || arch === architectureOf(candidate);
}

/**
 * A local file that is merely newer must not replace a better-installed model. A fresh training
 * run starts its step count at zero, so without this a 500-step first pass could install over a
 * bundled 7,000-step spatial model. A short continuation is still welcome when its held-out score
 * is at least as good; otherwise it needs the normal +500-step margin.
 */
function localModelBeats(current: OwnModel | null, candidate: OwnModel): boolean {
  if (!current || !sameArchitecture(current, candidate) || !validationAllows(current, candidate)) return false;
  if (shouldUpgrade(stepsOf(current), stepsOf(candidate))) return true;
  const currentScore = Number(current?.meta?.imageIou);
  const candidateScore = Number(candidate.meta?.imageIou);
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

/**
 * Whether a candidate may replace the installed model. Inside one architecture the 500-step rule
 * applies; across architectures the candidate has to win on measured held-out IoU instead, or a
 * long text-model run would outrank a better spatial model purely by step count.
 */
function compatibleUpgrade(current: OwnModel | null, candidate: OwnModel): boolean {
  if (!sameArchitecture(current, candidate)) return architecturePreferred(current, candidate);
  return shouldUpgrade(stepsOf(current), stepsOf(candidate));
}

export type ModelStatus = {
  installed: boolean;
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

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export function modelStatus(): ModelStatus {
  const paths = trainerPaths();
  const state = readJson<TrainerState>(paths.state);
  const model = getActiveModel();
  const file = installedPath();
  const exportStat = safeStat(paths.export);
  const updated = state?.updated ? Date.parse(state.updated) : 0;
  const running = Number.isFinite(updated) && Date.now() - updated < 120_000;
  const hasWeights = Boolean(model.weights) && Array.isArray(model.vocab) && model.vocab.length > 0;
  return {
    installed: hasWeights,
    source: model.meta?.source ?? (hasWeights ? "bundled" : ""),
    summary: hasWeights ? modelSummary(model) : "",
    bytes: hasWeights ? model.weights.length : 0,
    steps: model.meta?.steps ?? 0,
    loss: model.meta?.loss ?? 0,
    scenes: model.meta?.scenes ?? 0,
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

const safeStat = (file: string): fs.Stats | null => {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
};

/**
 * Called once at startup. Sources, newest wins:
 *  - the model bundled into this build (so a fresh install from the setup starts trained)
 *  - the trainer's latest export and contribution exports on this PC
 *  - models dropped in Downloads
 *  - whatever was installed before
 */
export function loadInstalledModel(): void {
  const file = installedPath();
  installedModelError = "";
  let installed: OwnModel | null = null;
  if (fs.existsSync(file)) {
    try {
      const parsed = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
      if (isHighDetail(parsed)) installed = parsed;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      installedModelError = `The installed 3D model could not be loaded (${reason}). The bundled trained checkpoint is active instead; import a valid model to replace it.`;
      console.error("Stored 3D model could not be loaded:", reason);
    }
  }

  const installedSteps = stepsOf(installed);
  const dropped = modelsInImportsFolder(installedSteps);
  const candidates: OwnModel[] = dropped.map((item) => item.model);
  const bundled = getTextModel();
  if (bundled.trained && bundled.weights && bundled.vocab?.length && isHighDetail(bundled)) candidates.push(bundled);
  const spatial = SPATIAL_UNET as OwnModel;
  if (spatial.trained && spatial.weights && spatial.vocab?.length && isHighDetail(spatial)) candidates.push(spatial);
  const exportFile = trainerPaths().export;
  let exportModel: OwnModel | null = null;
  const exportSteps = stepsFromMeta(exportFile);
  const freshExport = fs.existsSync(exportFile) && newerThanInstalled(exportFile);
  if (fs.existsSync(exportFile) && (exportSteps === null || exportSteps > installedSteps || freshExport)) {
    try {
      exportModel = validateModel(parseModelFile(fs.readFileSync(exportFile, "utf8")));
      candidates.push(exportModel);
    } catch {
      // A half-written export is ignored; the installed model stays.
    }
  }

  // A local export written after the installed copy may be a short continuation. It still has to
  // pass localModelBeats, so a fresh run cannot replace a better model on file age alone.
  const localRecent = [
    ...dropped.filter((item) => item.local && newerThanInstalled(item.file)).map((item) => item.model),
    ...(exportModel && newerThanInstalled(exportFile) ? [exportModel] : []),
  ].filter((model) => localModelBeats(installed, model))
    .sort((a, b) => stepsOf(b) - stepsOf(a));

  const currentSteps = stepsOf(installed);
  const architectureUpgrade = candidates
    .filter((model) => architecturePreferred(installed, model))
    .sort((a, b) => stepsOf(b) - stepsOf(a))[0];
  const newest = architectureUpgrade ?? localRecent[0] ?? candidates
    .filter((model) => sameArchitecture(installed, model) && shouldUpgrade(currentSteps, stepsOf(model))
      && validationAllows(installed, model))
    .sort((a, b) => stepsOf(b) - stepsOf(a))[0];

  if (newest) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(newest));
    } catch (error) {
      console.error("Could not persist the newer model:", error instanceof Error ? error.message : error);
    }
    setActiveModel(newest);
    return;
  }
  if (installed) setActiveModel(installed);
  else if (isHighDetail(spatial)) setActiveModel(spatial);
}

/**
 * Uses a fresh local trainer export during the same session. The modeler used to pick one up only
 * on the next launch, so training appeared to have no effect on what the generator built.
 */
export function adoptTrainerModel(): ModelStatus | null {
  const file = trainerPaths().export;
  const stamp = modelFileStamp(file);
  if (!stamp || alreadyHandled(file, stamp)) return null;
  const candidateSteps = stepsFromMeta(file);
  const current = getActiveModel();
  const candidateArch = (() => {
    try {
      return validateModel(parseModelFile(fs.readFileSync(file, "utf8"))).arch;
    } catch {
      return undefined;
    }
  })();
  const maySwitchArchitecture = candidateArch === "spatial-unet" && current.arch !== "spatial-unet";
  if (!maySwitchArchitecture && candidateSteps !== null && candidateSteps <= stepsOf(current) && !newerThanInstalled(file)) return null;
  let model: OwnModel;
  try {
    model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
  const sameArch = sameArchitecture(current, model);
  if (!architecturePreferred(current, model) && !sameArch) return null;
  if (sameArch && !localModelBeats(current, model)) return null;
  if (!validationAllows(current, model)) return null;
  try {
    return installModelObject(model, "trainer export: own-model.json");
  } catch {
    return null;
  }
}

/**
 * Watches every place a model can land: the imports folder, the contribution output, loose
 * Downloads, and the trainer export. It installs newer local training without a restart and
 * harvests loose Downloads files into the imports folder. Called on a debounce plus a slow poll,
 * because folder watching can miss fast renames.
 */
export function adoptDownloadedModel(): ModelStatus | null {
  ensureImportsFolder();
  const downloads = downloadsDir();
  const found: Array<FoundModel & { move: boolean }> = [];
  for (const { dir, local } of [
    { dir: importsDir(), local: false },
    { dir: contributeDir(), local: true },
    { dir: downloads, local: false },
  ]) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(dir).filter((name) => /^own[-_ ]?model.*\.json$/i.test(name));
    } catch {
      continue;
    }
    for (const name of names) {
      const file = path.join(dir, name);
      const stamp = modelFileStamp(file);
      if (!stamp || alreadyHandled(file, stamp)) continue;
      // A contribution export can have the same step count as the installed model (the trainer
      // keeps the best-validation checkpoint). There is nothing to install in that case, and
      // parsing the 55 MB payload is what made the whole app hitch at the end of every pass.
      const candidateSteps = stepsFromMeta(file);
      if (candidateSteps !== null && candidateSteps <= stepsOf(getActiveModel()) && !(local && newerThanInstalled(file))) continue;
      try {
        const model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
        found.push({ file, model, local, move: dir === downloads });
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
  found.sort((a, b) => stepsOf(b.model) - stepsOf(a.model)
    || Number(b.local) - Number(a.local)
    || mtimeOf(b.file) - mtimeOf(a.file));
  const current = getActiveModel();
  // A file from a different architecture has to win on held-out IoU, and a bigger step count in
  // another architecture must not decide it.
  const usable = found.filter((item) => sameArchitecture(current, item.model) || architecturePreferred(current, item.model));
  if (!usable.length) return null;
  const best = usable[0];
  let status: ModelStatus | null = null;
  // A local contribution or a fresh trainer output is the model this PC just made. It may be a
  // short first run, so a newer file can install even below the cross-PC 500-step threshold.
  const installable = (compatibleUpgrade(current, best.model)
    || (best.local && newerThanInstalled(best.file) && localModelBeats(current, best.model)))
    && validationAllows(current, best.model);
  if (installable) {
    try {
      status = installModelObject(best.model, `auto-import: ${path.basename(best.file)}`);
    } catch {
      status = null;
    }
  }
  // Keep harvested files together in the imports folder instead of loose in Downloads.
  for (const item of found) {
    if (!item.move) continue;
    try {
      fs.renameSync(item.file, path.join(importsDir(), path.basename(item.file)));
    } catch {
      // A locked file just stays where it is; the next poll tries again.
    }
  }
  return status;
}

/** Starts the auto-import loop and reports each installed model. Returns a stop function. */
export function startModelImportWatcher(onInstalled: (status: ModelStatus) => void): () => void {
  let timer: NodeJS.Timeout | null = null;
  const adopt = () => {
    const imported = adoptDownloadedModel();
    const trained = adoptTrainerModel();
    return trained ?? imported;
  };
  const run = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      const status = adopt();
      if (status) onInstalled(status);
    }, 1500);
  };
  const watchers: fs.FSWatcher[] = [];
  const isModelEvent = (name: string | Buffer | null): boolean =>
    !name || /^own[-_ ]?model.*\.json$/i.test(String(name));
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

function installModelObject(model: OwnModel, source: string): ModelStatus {
  if (!isHighDetail(model)) {
    throw new ModelFileError("This build uses the high-detail 64³ model; that file is a 32³ model.");
  }
  installedModelError = "";
  const file = installedPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload: OwnModel = { ...model, meta: { ...model.meta, source, trainedAt: new Date().toISOString() } };
  fs.writeFileSync(file, JSON.stringify(payload));
  setActiveModel(payload);
  return modelStatus();
}

export function importModelText(text: string, source: string): ModelStatus {
  return installModelObject(validateModel(parseModelFile(text)), source);
}

/**
 * Installs a downloaded/remote model only when it is a real upgrade. Public trained-data
 * releases can lag behind the model bundled with the app; letting them overwrite the active
 * model unconditionally made a fresh install briefly load an older checkpoint (and its old
 * validation split) before the local export watcher corrected it.
 */
export function importModelTextIfPreferred(text: string, source: string): ModelStatus | null {
  const candidate = validateModel(parseModelFile(text));
  if (!isHighDetail(candidate)) return null;
  const current = getActiveModel();
  if (!compatibleUpgrade(current, candidate)) return null;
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

export function removeInstalledModel(): ModelStatus {
  installedModelError = "";
  try {
    fs.rmSync(installedPath(), { force: true });
  } catch {
    // A locked file just stays; the bundled model is used either way.
  }
  setActiveModel(isHighDetail(SPATIAL_UNET as OwnModel) ? SPATIAL_UNET as OwnModel : null);
  return modelStatus();
}
