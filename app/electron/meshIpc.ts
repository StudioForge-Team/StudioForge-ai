import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { randomInt, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRobloxSculpt, type RobloxStudioMesh } from "./robloxSculptor";
import { buildLocalMeshGlb } from "./meshGeneratorLocal";
import { produceReferenceImage } from "./meshGeneratorImage";
import { MESH_DETAILS, glbTriangles, type MeshDetail } from "./meshBuild";
import { normalizeTextureStyleOverride, resolveTextureStyle } from "./textureModel";
import { describeQuality, detectQuality } from "./quality";
import { chooseMeshProfile } from "./meshProfile";
import { cancelSdxsDownload, downloadSdxsModel, removeSdxsModel, sdxsAvailable, sdxsModelDir, sdxsStatus } from "./textureModelSDXS";
import { conditioningFromUpload, depthReliefForMask, silhouetteFromImage, textureFromViews, visualHullFromViews } from "./meshConditioning";
import { buildStudioMeshCode } from "./meshStudio";
import { meshSlug, writeMeshOutput, type MeshOutput } from "./meshOutput";
import { researchSubject, type SubjectReference } from "./reference";
import { appendMeshTraining, buildMeshBrief, readMeshTraining, type MeshBrief } from "./meshUnderstanding";
import { resolveWorldKnowledge } from "./worldKnowledge";
import { hasPromptSurfaceHints, makeVoxelModel, planPromptField, withHumanoidIntent, type MakerDetail } from "./meshMaker";
import { scoreMeshShape } from "./meshRevision";
import { editMeshGlb } from "./meshEdit";
import { recordOutcome, studySubject, type StudyApplication } from "./subjectStudy";
import { researchPending, warmCourse } from "./researchQueue";
import { availableStyles, getActiveModel } from "./ownVoxelModel";
import {
  generateMeshShapeInParallel,
  generateMeshShapeInWorker,
  generateMeshSurfaceInWorker,
  generateMeshTextureModelInWorker,
  verifyMeshTextureInWorker,
  unwrapMeshAtlasInWorker,
} from "./meshCpuClient";
import { generateReferenceInWorker } from "./sdxsClient";
import { stepsOf } from "./modelFile";
import { trainingRuns } from "./runStatus";
import { contributeDir, ensureImportsFolder, importModelFileAsync, importsDir, installedPath, listModels, modelStatus, removeInstalledModel, selectModel, trainerPaths, useAutoModel } from "./modelStore";
import { downloadsDir } from "./storagePaths";
import { isPathWithin } from "./pathSafety";

import { buildMeshImportCode, readGlbMesh } from "./meshImport";
import { decodeImage, paintMeshFromViews, type RgbaImage, type Texture360Views } from "./meshTexture";

import { exportModel, type ExportFormat } from "./meshExport";
import { explicitSurfaceFamily, familyForPrompt, promptSurfaceClass } from "./generatedMaterial";
import { estimateDepth, monocularDepthAvailable } from "./monocularDepth";

export type MeshEngine = "local";

/** What mesh generation needs from the settings store, so this file keeps no state of its own. */
export type MeshSettings = {
  get: () => { engine?: unknown };
  setEngine: (engine: MeshEngine) => void;
};

/** The Studio bridge, injected so the mesh IPC does not own the connection. */
export type MeshStudioBridge = {
  connected: () => boolean;
  runLuau: (code: string) => Promise<string>;
};

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** The rear view of a centred object is its front view mirrored horizontally. */
function mirrorSilhouette(mask: number[], size: number): number[] {
  const out = new Array<number>(mask.length);
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      out[row * size + column] = mask[row * size + (size - 1 - column)] ?? 0;
    }
  }
  return out;
}
type UploadedReference = { bytes: Buffer; mimeType: string; name: string };
type SurfaceSettings = {
  resolution?: number;
  quality?: "standard" | "high" | "ultra";
  materialDetail?: number;
  roughness?: number;
  realism?: number;
  variation?: number;
};

/** Validate the optional texture controls without trusting any field from the renderer. */
function readSurfaceSettings(raw: unknown): SurfaceSettings {
  const value = raw && typeof raw === "object"
    ? raw as { resolution?: unknown; quality?: unknown; materialDetail?: unknown; roughness?: unknown; realism?: unknown; variation?: unknown }
    : {};
  return {
    resolution: typeof value.resolution === "number" && Number.isFinite(value.resolution)
      ? Math.max(256, Math.min(4096, Math.round(value.resolution))) : undefined,
    quality: value.quality === "high" || value.quality === "ultra" || value.quality === "standard"
      ? value.quality : undefined,
    materialDetail: typeof value.materialDetail === "number" ? Math.max(0, Math.min(1, value.materialDetail)) : undefined,
    roughness: typeof value.roughness === "number" ? Math.max(-0.45, Math.min(0.45, value.roughness)) : undefined,
    realism: typeof value.realism === "number" ? Math.max(0, Math.min(1, value.realism)) : undefined,
    variation: typeof value.variation === "number" ? Math.max(0, Math.min(1, value.variation)) : undefined,
  };
}

/** Validate an uploaded data URL before it reaches either sculptor. */
function uploadedReference(raw: unknown): { image?: UploadedReference; error?: string } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") return { error: "The uploaded reference image was not understood." };
  const value = raw as { dataUrl?: unknown; name?: unknown };
  if (typeof value.dataUrl !== "string") return { error: "The uploaded reference image was not understood." };
  const match = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(value.dataUrl);
  if (!match) return { error: "Upload a PNG, JPEG, WebP or GIF image." };
  const mimeType = match[1].toLowerCase().replace("image/jpg", "image/jpeg");
  const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (bytes.length < 64) return { error: "That image file is empty or too small to sculpt." };
  if (bytes.length > MAX_UPLOAD_BYTES) return { error: "Reference images must be 20 MB or smaller." };
  const head = bytes.subarray(0, 12);
  const png = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  const webp = head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP";
  const gif = head.subarray(0, 6).toString("latin1") === "GIF87a" || head.subarray(0, 6).toString("latin1") === "GIF89a";
  if (!png && !jpeg && !webp && !gif) return { error: "That upload is not a readable PNG, JPEG, WebP or GIF image." };
  const rawName = typeof value.name === "string" ? value.name : "";
  const name = rawName.replace(/[\u0000-\u001f<>\"]/g, "").trim().slice(0, 120) || "uploaded image";
  return { image: { bytes, mimeType, name } };
}

const REFERENCE_VIEWS = ["front", "right", "back", "left"] as const;
type ReferenceView = (typeof REFERENCE_VIEWS)[number];
type UploadedView = { view: ReferenceView; image: UploadedReference };

/** Validate the labeled front/right/back/left upload list without trusting any field. */
function uploadedReferenceViews(raw: unknown): { views: UploadedView[]; error?: string } {
  if (raw === undefined || raw === null) return { views: [] };
  if (!Array.isArray(raw)) return { views: [], error: "The uploaded reference views were not understood." };
  const views: UploadedView[] = [];
  for (let index = 0; index < Math.min(raw.length, REFERENCE_VIEWS.length); index += 1) {
    const parsed = uploadedReference(raw[index]);
    if (parsed.error) return { views: [], error: `Reference view ${index + 1}: ${parsed.error}` };
    if (!parsed.image) continue;
    const value = raw[index] as { view?: unknown } | null;
    const fallbackView = REFERENCE_VIEWS[index] ?? "front";
    const requested = value && typeof value.view === "string" && (REFERENCE_VIEWS as readonly string[]).includes(value.view)
      ? value.view as ReferenceView
      : fallbackView;
    const view = views.some((entry) => entry.view === requested)
      ? REFERENCE_VIEWS.find((candidate) => !views.some((entry) => entry.view === candidate)) ?? "front"
      : requested;
    views.push({ view, image: parsed.image });
  }
  // Keep the label the user chose. A Back-only upload stays Back instead of being relabelled
  // Front just to satisfy the single-image compatibility argument.
  return { views };
}

/*
 * xatlas packs in a normalised 0–1 UV square, so its resolution only sets how finely the charts
 * are rasterised, not how many texels the finished map has. Packing at the output size was pure
 * waste: 1024 packing for a 1024 bake cost 12.6 s on the metal door where 512 packing cost 6.0 s,
 * packed tighter (89% vs 82% utilisation) and changed the rendered image by under one 8-bit level
 * on average. Half the output size, clamped to 512–1024, is the useful range; the gutter stays
 * the same fraction of UV space because it is scaled with the packing grid.
 */
function atlasPacking(size: number): { resolution: number; padding: number } {
  const resolution = Math.max(512, Math.min(1024, Math.round(size / 2)));
  const padding = resolution >= 1024 ? (size >= 4096 ? 8 : 6) : 4;
  return { resolution, padding };
}

function engineOf(_value: unknown): MeshEngine {
  return "local";
}

/** A readable file name from the prompt, without trusting any of its characters. */
function fileName(prompt: string): string {
  return `${meshSlug(prompt)}.glb`;
}

/** Every local build lands here automatically, even when Studio is not connected. */
function localOutputDirectory(): string {
  return path.join(app.getPath("downloads"), "StudioForge AI");
}

/** Free bytes on the output volume; null keeps Auto conservative if the OS cannot report it. */
function freeDiskGb(directory: string): number | null {
  try {
    const stats = fs.statfsSync(directory);
    const free = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(free) ? free / 1024 ** 3 : null;
  } catch {
    return null;
  }
}

/** Resolve links before checking them, so a symlink cannot escape an allowed folder. */
function canonicalPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

/** Imported models may come from the imports, contribution, trainer, profile or Downloads roots. */
function isAllowedModelPath(file: string): boolean {
  const roots = [importsDir(), contributeDir(), trainerPaths().dir, app.getPath("userData"), app.getPath("downloads"), downloadsDir()];
  return roots.map((root) => canonicalPath(root)).some((root) => isPathWithin(root, file));
}

/**
 * Meshes built since launch, so the app can animate a finished model before the user decides
 * where to save it. Only a few are kept: this is scratch space, not a library. The build
 * settings travel with each mesh so a conversion or retexture keeps the chosen detail and style.
 */
type HeldMesh = {
  glb: Buffer;
  baseGlb?: Buffer;
  /** The uploaded orbit the surface came from, so a humanoid rebuild can keep its texture. */
  views360?: Texture360Views;
  /** The uploaded front used as the albedo when no orbit views exist. */
  referenceImage?: RgbaImage;
  prompt: string;
  reference: SubjectReference | null;
  brief?: MeshBrief | null;
  studio?: RobloxStudioMesh;
  script?: string;
  detail: MeshDetail;
  style: "smooth" | "block";
};
const builtMeshes = new Map<string, HeldMesh>();
const MAX_KEPT = 4;
/** The local neural rebuild currently running, so Stop can abort the worker instead of waiting. */
let activePcBuild: AbortController | null = null;

function keepBuilt(id: string, glb: Buffer, prompt: string, options: Partial<Omit<HeldMesh, "glb" | "prompt">> = {}) {
  builtMeshes.set(id, {
    glb,
    prompt,
    reference: options.reference ?? null,
    baseGlb: options.baseGlb,
    views360: options.views360,
    referenceImage: options.referenceImage,
    brief: options.brief,
    studio: options.studio,
    script: options.script,
    detail: options.detail ?? "Balanced",
    style: options.style ?? "smooth",
  });
  while (builtMeshes.size > MAX_KEPT) {
    const oldest = builtMeshes.keys().next().value;
    if (!oldest) break;
    builtMeshes.delete(oldest);
  }
}

/** A preview payload is only worth sending when the file is small enough to decode quickly. */
const PREVIEW_LIMIT = 12 * 1024 * 1024;

async function previewPayload(file: string): Promise<string | undefined> {
  try {
    const stat = await fs.promises.stat(file);
    if (stat.size > PREVIEW_LIMIT) return undefined;
    return (await fs.promises.readFile(file)).toString("base64");
  } catch {
    return undefined;
  }
}

export function registerMeshIpc(settings: MeshSettings, studio: MeshStudioBridge): void {

  // The trained model is imported at runtime, so a fresh export takes effect without a rebuild.
  ipcMain.handle("model:status", () => modelStatus());
  ipcMain.handle("model:list", () => listModels());
  ipcMain.handle("model:select", (_event, id: unknown) => {
    if (typeof id !== "string" || !id.trim()) return { ok: false as const, message: "Pick a model to use.", status: modelStatus() };
    try {
      return { ok: true as const, status: selectModel(id) };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error), status: modelStatus() };
    }
  });
  ipcMain.handle("model:auto", () => {
    try {
      return { ok: true as const, status: useAutoModel() };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error), status: modelStatus() };
    }
  });
  ipcMain.handle("model:import", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const paths = trainerPaths();
    const options: Electron.OpenDialogOptions = {
      title: "Import a trained 3D model",
      defaultPath: fs.existsSync(paths.export) ? paths.export : paths.dir,
      properties: ["openFile"],
      filters: [{ name: "Forge 3D model", extensions: ["json", "ts"] }],
    };
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths.length) return { ok: false as const, canceled: true, status: modelStatus() };
    try {
      const status = await importModelFileAsync(picked.filePaths[0]);
      return { ok: true as const, status };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error), status: modelStatus() };
    }
  });
  ipcMain.handle("model:remove", () => ({ ok: true as const, status: removeInstalledModel() }));
  ipcMain.handle("model:styles", () => ({ styles: availableStyles() }));
  // The 0.9 GB SDXS painter is no longer bundled. Settings downloads it only when asked;
  // the build path falls back to the remote painter while it is absent.
  ipcMain.handle("reference:status", () => sdxsStatus());
  ipcMain.handle("reference:download", async (event) => {
    const send = (progress: { stage: string; message: string; percent: number; received?: number; total?: number }) => {
      if (!event.sender.isDestroyed()) event.sender.send("reference:progress", progress);
    };
    try {
      await downloadSdxsModel({
        onBytes: (received, total) => send({
          stage: "download",
          message: "Downloading the on-PC reference model…",
          percent: total > 0 ? Math.round((received / total) * 100) : 0,
          received,
          total,
        }),
      });
      return { ok: true as const, message: "The on-PC reference model is installed.", status: sdxsStatus() };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error), status: sdxsStatus() };
    }
  });
  ipcMain.handle("reference:cancel", () => {
    const result = cancelSdxsDownload();
    return { ...result, status: sdxsStatus() };
  });
  ipcMain.handle("reference:remove", () => {
    try {
      const result = removeSdxsModel();
      return {
        ok: true as const,
        message: result.bundled
          ? "This build includes the reference model; it cannot be removed from the installer."
          : "The on-PC reference model was removed.",
        status: sdxsStatus(),
      };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error), status: sdxsStatus() };
    }
  });
  ipcMain.handle("reference:reveal", async () => {
    const status = sdxsStatus();
    if (!status.dir) return { ok: false, message: "The reference model folder is unavailable." };
    const error = await shell.openPath(status.dir);
    return { ok: !error, message: error || undefined };
  });
  ipcMain.handle("model:importPath", async (_event, file: unknown) => {
    if (typeof file !== "string" || !/\.(json|ts)$/i.test(file)) return { ok: false as const, message: "Pick a model .json or .ts file." };
    try {
      const canonical = canonicalPath(file);
      if (!fs.existsSync(canonical) || !fs.statSync(canonical).isFile() || !isAllowedModelPath(canonical)) {
        return { ok: false as const, message: "Pick a model from the StudioForge imports, training, profile, or Downloads folder." };
      }
      return { ok: true as const, status: await importModelFileAsync(canonical) };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error) };
    }
  });
  ipcMain.handle("runs:list", () => trainingRuns());
  ipcMain.handle("model:reveal", () => {
    shell.showItemInFolder(installedPath());
    return { ok: true };
  });
  ipcMain.handle("model:revealImports", async () => {
    const dir = ensureImportsFolder();
    const failure = await shell.openPath(dir);
    return { ok: !failure, message: failure || undefined, path: dir };
  });

  ipcMain.handle("mesh:status", () => ({
    engine: engineOf(settings.get().engine),
    localSculptor: true,
  }));

  // The renderer's Auto mode reads this before a build, so topology and texture size follow the
  // machine that will actually do the work. It is recalculated on every request; disk space can
  // change while the app is open.
  ipcMain.handle("mesh:capabilities", () => {
    const output = localOutputDirectory();
    const target = fs.existsSync(output) ? output : app.getPath("downloads");
    return chooseMeshProfile({
      cores: os.availableParallelism?.() ?? os.cpus()?.length ?? 4,
      memoryGb: os.totalmem() / 1024 ** 3,
      freeDiskGb: freeDiskGb(target),
    });
  });


  ipcMain.handle("mesh:setEngine", (_event, raw: unknown) => {
    if (raw !== "local") return { ok: false, message: "StudioForge uses its own on-PC 3D model." };
    settings.setEngine("local");
    return { ok: true };
  });

  ipcMain.handle("mesh:reveal", (_event, file: unknown) => {
    if (typeof file !== "string") return { ok: false };
    const canonical = canonicalPath(file);
    if (!isPathWithin(canonicalPath(localOutputDirectory()), canonical)) return { ok: false, message: "Only files in the StudioForge output folder can be shown." };
    if (!fs.existsSync(canonical) || !fs.statSync(canonical).isFile()) return { ok: false, message: "That file is no longer where it was saved." };
    shell.showItemInFolder(canonical);
    return { ok: true };
  });

  /**
   * The Brick Maker finishes in milliseconds, so there is nothing to cancel. The handler stays
   * so an older renderer asking to stop a build gets an answer instead of an error.
   */
  ipcMain.handle("mesh:cancel", () => {
    if (!activePcBuild) return { ok: false, canceled: false, message: "No local build is running." };
    activePcBuild.abort();
    return { ok: true, canceled: true, message: "Stopping the local 3D build…" };
  });

  /**
   * Builds the offline mesh without asking where to put it, so the window can show the model
   * assembling first. Saving is a separate, deliberate step (`mesh:save`).
   */
  ipcMain.handle("mesh:build", async (event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "Those mesh settings were not understood." };
    const input = rawInput as { prompt?: unknown; detail?: unknown; engine?: unknown; referenceImage?: unknown; referenceImages?: unknown; texture?: unknown; style?: unknown; skipReference?: unknown; textureSettings?: unknown };
    const textureSettings = readSurfaceSettings(input.textureSettings);
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    const reference = input.referenceImage as { dataUrl?: unknown } | undefined;
    const referenceUrl = typeof reference?.dataUrl === "string" ? reference.dataUrl : "";
    // An image on its own is a valid request: the model shapes it from the description plus the photo.
    if (!prompt && !referenceUrl) return { ok: false, message: "Describe the 3D model you want to create, or attach a reference image." };
    if (prompt.length > 800) return { ok: false, message: "Model descriptions must be 800 characters or shorter." };
    if (typeof input.detail !== "string" || !MESH_DETAILS.includes(input.detail as MeshDetail)) {
      return { ok: false, message: "Choose a supported mesh detail level." };
    }
    const detail = input.detail as MeshDetail;
    const report = (stage: string, progress: number, message: string) => {
      if (!event.sender.isDestroyed()) event.sender.send("mesh:progress", { stage, progress, message });
    };
    const uploadedFront = uploadedReference(input.referenceImage);
    if (uploadedFront.error) return { ok: false, message: uploadedFront.error };
    const uploadedList = uploadedReferenceViews(input.referenceImages);
    if (uploadedList.error) return { ok: false, message: uploadedList.error };
    // `referenceImages` is the multi-view request; `referenceImage` remains the single-image
    // contract older callers use. A labeled front view is the authority when present.
    const uploadedViews: UploadedView[] = uploadedList.views.length
      ? uploadedList.views
      : uploadedFront.image ? [{ view: "front", image: uploadedFront.image }] : [];
    const uploaded = { image: uploadedViews.find((entry) => entry.view === "front")?.image ?? uploadedFront.image };
    const textureEnabled = input.texture !== false;
    // Internal verification path: build the prompt-only result without invoking either 2D
    // painter. The normal UI never sends this; it exists so the offline fallback can be
    // exercised deterministically when the reference service happens to be available.
    const skipReference = input.skipReference === true;

    // Study the subject before shaping anything. The lookup says which part is made of what and
    // which part is oversized; the study book remembers it, so the same prompt is never looked
    // up twice and every build teaches the next one how far to trust what it read.
    const studyFile = path.join(app.getPath("userData"), "mesh-study.json");
    let studied: StudyApplication | null = null;
    if (prompt) {
      report("study", 3, "Looking up what this is…");
      const found = await studySubject(prompt, {
        studyFile,
        cacheFile: path.join(app.getPath("userData"), "mesh-knowledge.json"),
      });
      if (found) {
        studied = { study: found.record.study, lesson: found.record.lesson };
        report("study", 5, `${found.fromMemory ? "Recalled" : "Studied"} ${found.record.study.title} on ${found.record.study.source}: ${found.summary}.`);
      } else {
        report("study", 5, "No description was available; shaping the parts from the prompt alone.");
      }
      // The build must not wait on the internet, but the app should keep learning: research the
      // subject and every content word in it in the background, so the next build of this prompt
      // (or any phrase that shares a word) starts with what the reference said.
      const terms = warmCourse(prompt, { studyFile, cacheFile: path.join(app.getPath("userData"), "mesh-knowledge.json") });
      if (terms.length) {
        report("study", 6, `Learning ${terms.length === 1 ? terms[0] : `${terms.length} terms`} in the background while this builds${researchPending() ? ` (${researchPending()} queued)` : ""}.`);
      }
    }

    // The plan supplies authored materials when the user explicitly names a colour/material.
    // Whether the plan also supplies composition is decided after the trained shape is built, by
    // comparing the painted silhouette with the plan (and by the absence of painted evidence).
    const authoredSurface = hasPromptSurfaceHints(prompt);
    const surfacePlan = prompt && input.style !== "block" ? planPromptField(prompt, detail as MakerDetail, Math.max(32, getActiveModel().grid), {
        ...(studied ? { study: studied } : {}),
        ...(studied ? { description: studied.study.extract } : {}),
      }) : null;
    const keepPlanMaterials = Boolean(
      surfacePlan?.recognised && authoredSurface,
    );

    // One modeler: StudioForge own. Any engine a caller names is ignored, so there is a single
    // 3D path in the product - no third-party reconstruction model and no cloud sculptor.
    // A text-only build can still carry a real image texture. Paint one prompt-specific
    // reference, then feed its silhouette and pixels through the trained image branch. This is
    // still the StudioForge model doing the 3D work; the painter only supplies the 2D reference.
    let generatedReference: { bytes: Buffer; mimeType: string } | null = null;
    let paintedReference = false;
    let referenceSource: "local" | "remote" | null = null;
    if (!uploaded.image && prompt && !skipReference) {
      // The on-PC painter is fast and works offline. Its silhouette is the shape evidence, so the
      // prompt asks for a pure-white cutout; the remote painter stays as the fallback when the
      // local model is unavailable. The trained shape model reads this reference either way.
      report("image", 6, sdxsAvailable() ? "Painting a reference on this PC…" : "Painting a reference image from the prompt…");
      if (sdxsAvailable()) {
        try {
          const local = await generateReferenceInWorker({
            prompt,
            seed: randomInt(1, 0x7fffffff),
            modelDir: sdxsModelDir(),
            onProgress: (message, percent) => report("image", percent, message),
          });
          generatedReference = { bytes: local.bytes, mimeType: local.mimeType };
          paintedReference = true;
          referenceSource = "local";
          report("image", 9, `Local reference ready in ${(local.generatedInMs / 1000).toFixed(1)}s; reading its silhouette and colour…`);
        } catch (error) {
          report("image", 8, `The on-PC reference model did not finish (${error instanceof Error ? error.message : String(error)}); trying the painted reference service…`);
        }
      }
      if (!generatedReference) {
        try {
          const chosen = await produceReferenceImage(
            { prompt, preferPainted: true, compare: true, variationSeed: randomInt(1, 0x7fffffff) },
            { onProgress: (progress) => report(progress.stage, progress.progress, progress.message) },
          );
          generatedReference = { bytes: chosen.bytes, mimeType: chosen.mimeType };
          paintedReference = chosen.painted;
          referenceSource = "remote";
          report("image", 8, `Reference ready (${chosen.selected}); reading its silhouette and colour…`);
        } catch {
          // The own model can still build from text if both painters are unavailable.
          report("image", 8, "Reference painting was unavailable; building from the prompt on this PC.");
        }
      }
    }
    const referenceImage = uploaded.image ?? generatedReference;
    const activeModel = getActiveModel();
    const imageSize = activeModel.image?.size ?? 32;
    const textureSize = activeModel.texture;
    const conditioning = referenceImage
      ? await conditioningFromUpload(referenceImage.bytes, imageSize, textureSize?.width, textureSize?.height, !uploaded.image)
      : null;
    if (!prompt && !conditioning) {
      return { ok: false, message: "That image could not be read well enough to shape a model. Try a clearer image or describe the model." };
    }
    if (conditioning && (activeModel.image?.channels ?? 1) > 1) {
      // A multi-view model always receives a full-width image input. If local view painting is
      // unavailable, keep the front channel and use a mirrored front for the rear; repeating the
      // same front mask in all three channels measured much worse than this fallback.
      const front = conditioning.silhouette;
      conditioning.imageInput = [
        ...front,
        ...front,
        ...mirrorSilhouette(front, imageSize),
      ];
    }
    // The user's own multi-view upload is stronger evidence than a generated reference: it
    // supplies a real visual hull and the actual pixels for every side of the texture.
    let hasUploadedOrbit = false;
    if (conditioning?.image && uploadedViews.length > 1 && uploadedViews.some((entry) => entry.view === "front")) {
      const views360: Texture360Views = { front: conditioning.image };
      const masks = new Map<ReferenceView, number[]>();
      masks.set("front", conditioning.silhouette);
      for (const entry of uploadedViews) {
        if (entry.view === "front") continue;
        const parsed = await conditioningFromUpload(entry.image.bytes, imageSize);
        if (!parsed?.image) continue;
        views360[entry.view] = parsed.image;
        masks.set(entry.view, parsed.silhouette);
      }
      hasUploadedOrbit = Object.keys(views360).length > 1;
      if (hasUploadedOrbit) {
        conditioning.views360 = views360;
        if (textureSize) {
          const values = textureFromViews(views360, textureSize.width, textureSize.height);
          conditioning.texture = values.values;
          conditioning.textureWidth = values.width;
          conditioning.textureHeight = values.height;
        }
        // 128 is the highest mask size silhouetteFromImage accepts. The hull used to stop at 80,
        // which rounded ears, hands and thin props before the 144³ surface pass saw them.
        const hullSize = detail === "Detailed" ? 128 : detail === "Balanced" ? 112 : 96;
        const high: { front?: number[]; back?: number[]; right?: number[]; left?: number[] } = {};
        for (const view of REFERENCE_VIEWS) {
          const image = views360[view];
          if (!image) continue;
          const parsed = silhouetteFromImage(image, hullSize);
          if (parsed) high[view] = parsed.silhouette;
        }
        if (high.front) {
          const hull = visualHullFromViews({
            front: high.front,
            back: high.back,
            right: high.right,
            left: high.left,
          }, hullSize);
          if (hull) conditioning.hull = hull;
        }
        if ((activeModel.image?.channels ?? 1) > 1) {
          const front = conditioning.silhouette;
          conditioning.imageInput = [
            ...front,
            ...(masks.get("right") ?? front),
            ...(masks.get("back") ?? mirrorSilhouette(front, imageSize)),
          ];
        }
        report("texture", 56, `Using ${Object.keys(views360).length} uploaded views; ${conditioning.hull ? "depth hull and " : ""}colour texture ready.`);
      }
    }
    // The trained image branch is fed the model's own 32px mask, while the silhouette volume is
    // traced from the same matted photo at 96px. A 32-cell mask turns a face, ear or blade into a
    // staircase; the higher-resolution copy keeps those shapes readable in the finished mesh.
    const shapeSample = conditioning?.shapeImage ? silhouetteFromImage(conditioning.shapeImage, 96) : null;
    const shapeSilhouette = shapeSample?.silhouette ?? conditioning?.silhouette;
    const shapeSilhouetteSize = shapeSample?.size ?? imageSize;
    // One uploaded image has no second view to measure depth. The optional local depth graph
    // recovers relief inside the exact outline; it never changes the silhouette and never runs
    // for a multi-view hull, where real views are stronger evidence. If the model is absent or
    // its prediction is flat, the existing rounded volume is kept unchanged.
    let depthRelief: number[] | undefined;
    if (!hasUploadedOrbit && uploaded.image && conditioning?.image && shapeSample?.frame && monocularDepthAvailable()) {
      report("plan", 10, "Reading surface depth from the reference on this PC…");
      const depth = await estimateDepth(conditioning.image, shapeSample.frame);
      if (depth) {
        const sampled = depthReliefForMask(depth, conditioning.image, shapeSample.frame, shapeSample.size);
        if (sampled) {
          depthRelief = sampled;
          report("plan", 11, "Depth relief ready; shaping the surface inside the reference outline…");
        }
      }
    }
    // A generated reference is a guess about the subject, and a bad matte can leave only a handle
    // or a few highlights. Those fragments used to become the whole mesh. Trace a generated
    // reference only when its cleaned subject covers a plausible share of the frame; otherwise
    // keep the reference for texture and let the prompt plan own the shape. An uploaded image is
    // the user's own evidence and is never downgraded here.
    const shapeCoverage = shapeSample?.coverage ?? conditioning?.coverage ?? 0;
    const referenceShapeUsable = !generatedReference || (shapeCoverage >= 0.05 && shapeCoverage <= 0.95);
    // A trained model decides every cell. There is deliberately no block-library fallback: silently
    // building a default shape is what made generation look like it ignored the prompt.
    try {
      report("plan", 12, conditioning ? "Reading the reference silhouette, 360° texture and prompt…" : "The model is shaping the parts…");
      let made: ReturnType<typeof makeVoxelModel> | null = null;
      let shapePasses = 0;
      // One seed for this build: every pass and the texture bake share it, so the result is a
      // single coherent model while the next press gets a different one.
      const variationSeed = randomInt(1, 0x7fffffff);
      const style = input.style === "block" ? "block" : "smooth";
      // An uploaded image is still an image-driven build when the installed checkpoint has no
      // image branch: the mesh now traces the uploaded outline directly instead of only painting.
      const imageDriven = Boolean(conditioning && (getActiveModel().image || uploaded.image));
      // Pass 1: every prompt starts from the trained field. The plan supplies colours and
      // materials only, never a shape. This is a draft, not the answer; every build then gets a
      // revision and a scored choice.
      const shapeOptions: Parameters<typeof generateMeshShapeInWorker>[0] = {
        model: getActiveModel(),
        prompt,
        detail,
        style,
        silhouette: referenceShapeUsable ? conditioning?.silhouette : undefined,
        // A generated reference's average tint is not better evidence than the public corpus
        // prior; an uploaded image is the user's own subject and keeps priority.
        imageTint: uploaded.image ? conditioning?.tint : undefined,
        textureInput: conditioning?.texture,
        hull: conditioning?.hull,
        imageInput: referenceShapeUsable ? conditioning?.imageInput : undefined,
        study: studied,
        variationSeed,
        referencePriority: Boolean(uploaded.image),
        shapeSilhouette: referenceShapeUsable ? shapeSilhouette : undefined,
        shapeSilhouetteSize: referenceShapeUsable ? shapeSilhouetteSize : imageSize,
        preferReferenceShape: referenceShapeUsable && Boolean(generatedReference),
        preferPlan: Boolean(generatedReference),
        // Generated references still get the measured prompt prior; the user's uploaded
        // image is the authority and must keep the untouched reference path.
        applyCoarse: !uploaded.image,
        relief: depthRelief,
      };
      // The revision is independent of the draft: same model, same prompt and the same evidence,
      // only the detailed extractor differs. Start it beside the draft so the two CPU-bound
      // passes can use separate utility processes; the existing score still picks the winner.
      const revisionOptions: Parameters<typeof generateMeshShapeInParallel>[0] = {
        ...shapeOptions,
        detail: "Detailed",
        // The revision has always used the raw reference inputs rather than the draft's
        // silhouette-usability gate; keep that candidate contract unchanged.
        silhouette: conditioning?.silhouette,
        imageInput: conditioning?.imageInput,
        shapeSilhouette,
        shapeSilhouetteSize,
        preferReferenceShape: Boolean(generatedReference),
        applyCoarse: undefined,
      };
      const revisionPromise = detail !== "Detailed"
        ? generateMeshShapeInParallel(revisionOptions).catch(() => null)
        : Promise.resolve(null);
      try {
        made = await generateMeshShapeInWorker(shapeOptions);
        shapePasses = 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          message: `The trained 3D model could not build this one: ${reason}`,
        };
      }
      if (!made) return { ok: false, message: "The trained 3D model did not return a surface." };
      const draftMade = made;
      const draftPlanGuided = draftMade.planGuided === true;
      const draftScore = scoreMeshShape(draftMade.glb, conditioning?.silhouette, {
        parts: draftMade.parts,
        triangles: draftMade.triangles,
        referenceSize: imageSize,
      });
      report("revision", 62, `Checking the draft (${draftMade.parts} parts, ${draftMade.triangles.toLocaleString()} triangles) and planning a revision…`);
      type RevisionCandidate = {
        made: ReturnType<typeof makeVoxelModel>;
        kind: "local";
        score?: ReturnType<typeof scoreMeshShape>;
      };
      const candidates: RevisionCandidate[] = [];
      if (detail !== "Detailed") {
        // Offline revision: a second local build at the detailed field resolution. This still
        // gives every project a draft/revised comparison when both learned paths are busy.
        try {
          const refined = await revisionPromise;
          if (refined) candidates.push({ made: refined, kind: "local" });
        } catch {
          // The revision was started optimistically and failed; the draft is still valid.
        }
      }
      let selected = { ...draftScore, candidate: null as RevisionCandidate | null };
      for (const candidate of candidates) {
        // Every candidate is the trained field at a different extraction resolution; no
        // generated silhouette or prompt plan gets a scoring preference here.
        const score = scoreMeshShape(candidate.made.glb, conditioning?.silhouette, {
          parts: candidate.made.parts,
          triangles: candidate.made.triangles,
          referenceSize: imageSize,
        });
        candidate.score = score;
        if (score.score > selected.score) selected = { ...score, candidate };
      }
      // A plan-guided draft is the planner's composition. A higher-scoring detailed candidate must
      // not silently replace it with a trained shape that lost the plan's structure.
      if (draftPlanGuided && selected.candidate && selected.candidate.made.planGuided !== true) {
        made = draftMade;
        selected = { ...draftScore, candidate: null };
        made.notes.unshift("Kept the recognised plan's composition; the detailed candidate did not preserve its structure.");
      }
      if (selected.candidate) {
        const { candidate } = selected;
        made = candidate.made;
        shapePasses = 1 + candidates.length;
        made.notes.unshift(`Selected the detailed trained-field revision from ${1 + candidates.length} shape candidates (${(selected.score * 100).toFixed(0)}%).`);
      } else {
        shapePasses = 1 + candidates.length;
        made.notes.unshift(`Evaluated ${1 + candidates.length} shape candidates; kept the draft.`);
      }
      made.notes.unshift(shapePasses > 1
        ? `Multi-step shape: draft plus ${candidates.length} revision candidate${candidates.length === 1 ? "" : "s"}, selected by a ${conditioning?.silhouette ? "reference-silhouette" : "structure"} score.`
        : "Shape pass: no revision candidate was available; the draft was kept.");
      if (depthRelief) {
        made.notes.unshift("Surface depth: the local Depth Anything V2 Small model ran on this PC and shifted the front surface inside the reference outline; no image left the computer.");
      }
      // Feed the build's real score back into the study book. A subject whose studied facts keep
      // scoring better gets them applied harder on the next prompt; one that scores worse hands
      // some of the plan back to the authored recipe. This is the loop that makes it better each
      // time, so it runs before the notes are returned to the window.
      if (studied && prompt) {
        try {
          const record = recordOutcome(studyFile, prompt, {
            score: selected.score,
            detail,
            triangles: made.triangles,
            parts: made.parts,
            applied: made.notes.filter((note) => note.startsWith("Studied ")),
          });
          if (record) {
            made.notes.unshift(
              `Study book: ${record.lesson.runs} build${record.lesson.runs === 1 ? "" : "s"} of ${record.study.title}; its facts count for ${Math.round(record.lesson.strength * 100)}% of the plan (best score ${Math.round(record.lesson.bestScore * 100)}%).`,
            );
          }
        } catch {
          // The mesh is built and textured; bookkeeping must not fail the build.
        }
      }
      report("blocks", 75, `Meshing one continuous surface from a ${made.resolution}³ StudioForge field…`);
      // Only an explicit colour/material request keeps the authored palette. Every other build
      // uses the trained colour/material outputs instead of the recipe's category defaults.
      // Uploaded references always paint their own colours.
      // The planner is a second opinion, not a one-object fallback: generateOwnModel compares the
      // painted reference with the recognised plan and reports when the plan supplied composition.
      const plannedShape = keepPlanMaterials || made.planGuided === true;
      // Only an uploaded reference paints the mesh: front-facing vertices read its front and,
      // when the upload carries an orbit, the rear and profile read their matching view. Text
      // builds skip this and go straight to the trained material maps.
      let output = made.glb;
      let baseGlb: Buffer | undefined;
      let painted = false;
      let textured = false;
      let surfaceKind: string | undefined;
      let texturePasses = 0;
      let heldViews = conditioning?.views360;
      let atlasReady = !textureEnabled;
      let atlasCharts = 0;
      // The pre-atlas painted mesh is kept so a failed QA pass can try a different unwrap
      // without rebuilding the shape or losing the painted vertex colours.
      let preAtlasGlb: Buffer | undefined;
      let textureDiagnostic: string | undefined;
      let texturePreview: string | undefined;
      let textureQa: { ok: boolean; triangles: number; uvTriangles: number; charts: number; maxStretch: number; overlapRatio?: number; views?: Array<{ name: string; triangles: number; uvArea: number }>; issues: string[] } | undefined;
      // Only a user's uploaded orbit reaches the atlas. Text builds take the trained material
      // maps instead, so no rear or side view is painted for them.
      const orbitViews = conditioning?.views360;
      // Only a user's own photo paints the surface. Text builds keep the trained albedo,
      // normal and ORM maps instead of projecting a painted view onto the mesh.
      const paintReferenceColours = Boolean(uploaded.image);
      if (textureEnabled && conditioning?.image && paintReferenceColours) {
        report("texture", 88, "Painting the uploaded reference onto the surface…");
        const paintedMesh = paintMeshFromViews(
          made.glb,
          conditioning.views360 ?? { front: conditioning.image },
          // An uploaded image is the user's subject, so let its colour carry the surface. A
          // painted prompt reference stays a minority accent over the trained material finishes.
          // A pure image build should look like the photo. When a prompt also shaped the body, the
          // photo still carries the subject's colours, so it stays the majority of the surface
          // instead of the near-white wash the old 0.16 weight produced.
          { baseWeight: uploaded.image ? (prompt ? 0.55 : 0.86) : 0.1, wrapMissingFromFront: plannedShape },
        );
        if (paintedMesh.changed) {
          output = paintedMesh.glb;
          baseGlb = paintedMesh.glb;
          painted = true;
          made.notes.unshift(conditioning.views360
            ? "Painted from the front, rear and side references; no single-view texture was baked."
            : plannedShape
              ? "Painted from the front reference and wrapped across the missing angles; no flat texture was baked onto the surface."
              : "Painted from the front reference; no flat texture was baked onto the surface.");
        }
      }
      // A real atlas must exist before the bake. The old box projection was generated inside
      // addTextureToGlb, so the UVs were only created after the material had already been
      // sampled; this pass runs first and makes every export share the one packed layout.
      if (textureEnabled) {
        report("texture", 91, "Unwrapping every surface into one packed UV atlas with xatlas…");
        try {
          preAtlasGlb = output;
          // Padding must follow the map the build will actually bake. The old test looked only at
          // an explicit setting, so the default quality size got a 4 px gutter while the same size
          // chosen in the panel got 6 px, and mip filtering could pull the gutter into the surface.
          const requestedSize = textureSettings.resolution ?? detectQuality().textureSize;
          const packing = atlasPacking(requestedSize);
          const unwrapped = await unwrapMeshAtlasInWorker(output, {
            resolution: packing.resolution,
            padding: packing.padding,
            splitByMaterial: true,
          });
          output = unwrapped.glb;
          baseGlb = output;
          atlasReady = true;
          atlasCharts = unwrapped.charts;
          made.notes.unshift(`UV atlas: xatlas packed ${unwrapped.charts.toLocaleString()} chart${unwrapped.charts === 1 ? "" : "s"} for ${unwrapped.triangles.toLocaleString()} triangles at ${Math.round(unwrapped.utilization * 100)}% utilization, with ${unwrapped.padding} px padding.`);
        } catch (error) {
          made.notes.push(`UV unwrap was unavailable (${error instanceof Error ? error.message : String(error)}); texture maps were not written, so the GLB keeps its vertex colours.`);
        }
      }
      // Every build gets material maps, including reference-painted ones. The painted vertex
      // colours stay as the albedo; the grayscale detail, normal, ORM and emission maps are
      // layered over them so the viewport matches the exported GLB instead of plain clay.
      if (textureEnabled && atlasReady) {
        report("texture", 92, "Baking the surface into colour, normal, occlusion and roughness maps…");
        try {
          let surfaceBase = output;
          // Uploaded views use the full-colour unwrap atlas. A text build bakes the trained
          // material maps, which is the surface the exported GLB ships.
          const textureOptions = {
            materialSeed: variationSeed,
            ...(orbitViews ? { views360: orbitViews } : {}),
            ...(uploaded.image && conditioning?.image ? { reference: conditioning.image } : {}),
            // An uploaded orbit carries the user's full-colour surface; never reduce it to a
            // luminance detail map.
            atlasColor: (orbitViews ? "full" : "detail") as "detail" | "full",
            // Surface codes carry the user's named materials. Cells without one use an explicit
            // material noun from the prompt (lava, stone, wood…). An object-only prompt falls
            // back to the subject's own family (chair → wood, robot → metal, castle → stone),
            // so the albedo reads as one material instead of a patchwork of per-cell greys.
            promptFamily: explicitSurfaceFamily(prompt) ?? familyForPrompt(prompt),
            // The trained shape model can leave body cells at code 0 even when the prompt names
            // glass or leather; carry the compact class into the bake rather than falling back to
            // a generic body finish.
            promptSurfaceClass: promptSurfaceClass(prompt),
            materialDetail: textureSettings.materialDetail,
            surfaceRoughness: textureSettings.roughness,
            realism: textureSettings.realism,
            textureVariation: textureSettings.variation,
          };
          // One final-resolution bake instead of the old 512 draft plus a 1024 revision: the
          // quality tier supersamples this bake, so a second pass at the same size only repeated
          // the work. The tier comes from the machine's cores and memory (quality.ts), while the
          // settings panel can request a larger map up to the export limit.
          const quality = detectQuality();
          const bakeSize = textureSettings.resolution ?? quality.textureSize;
          const bakeSupersample = Math.min(
            // A 2× 4K bake would be an 8K intermediate and four times the memory. Keep 4K at
            // one sample; 2K keeps the old two, and smaller maps can still use three.
            bakeSize >= 4096 ? 1 : bakeSize >= 2048 ? 2 : 3,
            textureSettings.quality === "standard" ? 1 : textureSettings.quality === "high" ? 2 : textureSettings.quality === "ultra" ? 3 : quality.supersample,
          );
          report("texture", 95, `Resolving surface pass 1/2 at ${bakeSize} px · ${bakeSupersample}× samples…`);
          let surface = await generateMeshSurfaceInWorker(surfaceBase, prompt, {
            ...textureOptions,
            size: bakeSize,
            supersample: bakeSupersample,
          });
          output = surface.glb;
          baseGlb = surfaceBase;
          textured = true;
          surfaceKind = surface.kind;
          texturePasses = 1;
          // The atlas is checked from the written GLB, not from the baker's in-memory buffers.
          // A failed check gets a second unwrap with chart joining enabled, followed by a larger
          // re-bake. Re-baking alone cannot repair collapsed UVs, so the retry starts at xatlas.
          let qa = await verifyMeshTextureInWorker(output, 512);
          if ((!qa.report.ok || qa.maps.issues.length > 0) && preAtlasGlb) {
            const retrySize = Math.min(4096, Math.max(bakeSize, 2048));
            const retryPacking = atlasPacking(retrySize);
            report("texture", 96, `Texture QA found ${qa.report.issues.join(", ")}; re-unwrapping and retrying at ${retrySize} px…`);
            try {
              const retryUnwrap = await unwrapMeshAtlasInWorker(preAtlasGlb, {
                resolution: retryPacking.resolution,
                padding: retryPacking.padding,
                // Joining material boundaries into shared charts trades a little bleed risk for
                // far fewer seam edges on a fragmented shape. The bake still records each
                // triangle's own surface code, so the material itself does not change.
                splitByMaterial: false,
              });
              surfaceBase = retryUnwrap.glb;
              atlasCharts = retryUnwrap.charts;
              const retried = await generateMeshSurfaceInWorker(surfaceBase, prompt, {
                ...textureOptions,
                size: retrySize,
                supersample: Math.min(2, bakeSupersample),
              });
              output = retried.glb;
              baseGlb = surfaceBase;
              surface = retried;
              surfaceKind = retried.kind;
              texturePasses += 1;
              qa = await verifyMeshTextureInWorker(output, 512);
              made.notes.push(`Texture QA retry: re-unwrapped to ${retryUnwrap.charts} charts and baked at ${retrySize} px (${qa.report.issues.length ? qa.report.issues.join(", ") : "clean"}).`);
            } catch (retryError) {
              made.notes.push(`Texture QA retry could not complete (${retryError instanceof Error ? retryError.message : String(retryError)}); keeping the first bake.`);
            }
          }
          textureDiagnostic = qa.diagnostic ?? undefined;
          texturePreview = qa.preview ?? undefined;
          textureQa = {
            ok: qa.report.ok,
            triangles: qa.report.triangles,
            uvTriangles: qa.report.uvTriangles,
            charts: atlasCharts || qa.report.charts,
            maxStretch: Number(qa.report.maxStretch.toFixed(2)),
            overlapRatio: Number(qa.report.overlapRatio.toFixed(3)),
            views: qa.report.views,
            issues: qa.report.issues,
          };
          made.notes.push(qa.report.ok
            ? `Texture QA: all ${qa.report.uvTriangles.toLocaleString()} triangles have UV coverage across ${qa.report.charts} chart${qa.report.charts === 1 ? "" : "s"}; worst density ${qa.report.maxStretch.toFixed(2)}× median.`
            : `Texture QA: ${qa.report.issues.join(", ")} (${qa.report.uvTriangles.toLocaleString()} / ${qa.report.triangles.toLocaleString()} triangles covered).`);
          made.notes.push(qa.maps.issues.length
            ? `Texture map QA: ${qa.maps.issues.join(", ")}.`
            : `Texture map QA: albedo ${qa.maps.albedo?.width ?? 0} px, normal tilt ${(qa.maps.normal?.tilt ?? 0).toFixed(3)}, ORM roughness variation ${(qa.maps.orm?.roughnessSd ?? 0).toFixed(1)} levels${qa.maps.emissive ? `, emission coverage ${(qa.maps.emissive.coverage * 100).toFixed(1)}%` : ""}.`);
          made.notes.push(`Surface maps: ${surface.method} · ${surface.aiPainted ? (surface.method.startsWith("ai-views-360") ? "uploaded front, rear and side views baked into every xatlas island" : surface.method === "ai-views" ? "uploaded reference views projected onto the full surface" : surface.method.includes("-detail") ? "uploaded view detail over the authored materials" : surface.method.startsWith("ai-360") ? "uploaded 360° albedo wrapped around the full mesh" : "uploaded front reference wrapped around the mesh") : "material albedo"} · ${surface.uv} UV · ${describeQuality({ ...quality, textureSize: bakeSize, supersample: bakeSupersample })}${surface.emissive ? " + emission" : ""}.`);
        } catch (error) {
          made.notes.push(`Surface maps were unavailable (${error instanceof Error ? error.message : String(error)}); keeping vertex colours.`);
        }
      } else if (textureEnabled) {
        made.notes.push("Texture was requested, but the UV unwrap did not complete. The GLB keeps its vertex colours rather than claiming a baked atlas it does not contain.");
      } else {
        made.notes.push("Texture is off for this build; the GLB keeps its vertex colours. Turn Texture back on in Mesh settings to bake the maps.");
      }
      const id = randomUUID();
      keepBuilt(id, output, prompt, {
        baseGlb,
        detail,
        style,
        views360: heldViews,
        referenceImage: conditioning?.image,
      });
      const warnings = [...made.notes];
      const checkpointError = modelStatus().loadError;
      if (checkpointError) warnings.unshift(checkpointError);
      if (paintedReference) {
        const whatHappened = made.planGuided
          ? made.planReason === "field"
            ? "the produced shape disagreed with the recognised planner composition, so the plan supplied the shape and the trained material model supplied the finish"
            : made.planReason === "reference"
              ? "its painted silhouette disagreed with the recognised planner composition, so the plan supplied the shape and the trained material model supplied the finish"
              : "the recognised planner composition supplied the shape and the trained material model supplied the finish"
          : uploaded.image
          ? (plannedShape
            ? painted
              ? "the prompt-shaped body stayed connected, its trained material finishes stayed as the base, and its reference views were painted over them"
              : "the prompt-shaped body stayed connected, its generated materials stayed as the surface, and its reference views supplied fine detail"
            : "its silhouette constrained the StudioForge field, and its painted front, rear and side views were projected directly onto the full surface")
          : "its silhouette constrained the StudioForge field, and the trained material maps supplied the finish";
        warnings.unshift(
          referenceSource === "local"
            ? `A local SDXS reference was painted on this PC; ${whatHappened}.`
            : `A reference was generated for this prompt; ${whatHappened}.`,
        );
      }
      if ((uploaded.image || generatedReference) && !conditioning) {
        warnings.push("The reference image had no clear subject to trace, so the prompt shaped this build. A plain background helps.");
      } else if ((uploaded.image || generatedReference) && !imageDriven) {
        warnings.push("The installed model has no image branch yet, so the reference image could not guide this build. Update the model in Settings → 3D model.");
      }
      return {
        ok: true,
        id,
        engine: "offline",
        model: `StudioForge Model · Multi-step${imageDriven ? " Image" : style === "block" ? " Brick" : " Smooth"}${made.family === "humanoid" ? " · Rig-ready" : ""} · ${made.subject} · ${shapePasses} shape/${textureEnabled ? texturePasses || 1 : 0} texture passes · ${stepsOf(getActiveModel()).toLocaleString()} steps`,
        modelSteps: stepsOf(getActiveModel()),
        preview: output.toString("base64"),
        bytes: output.length,
        parts: made.parts,
        painted,
        textured,
        palette: surfaceKind,
        textureQa,
        visualQa: made.visualQa,
        textureDiagnostic,
        texturePreview,
        subject: made.subject,
        category: made.family === "Multi-view" ? "Sculpt" : made.family === "humanoid" ? "Character" : undefined,
        insertAs: "model",
        triangles: made.triangles,
        vertices: made.vertices || undefined,
        family: made.family,
        size: made.size,
        warnings,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  /**
   * Rebuilds the held model from its original description with rig-ready anatomy. The held GLB
   * is replaced in place, so the existing preview, insert and save actions all use the new mesh.
   */
  ipcMain.handle("mesh:humanoid", async (event, rawInput: unknown) => {
    const humanoidInput = rawInput && typeof rawInput === "object" ? rawInput as { id?: unknown; texture?: unknown; textureSettings?: unknown } : {};
    const id = String(humanoidInput.id ?? "");
    const textureEnabled = humanoidInput.texture !== false;
    const humanoidTextureSettings = readSurfaceSettings(humanoidInput.textureSettings);
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again before converting it." };
    const prompt = withHumanoidIntent(held.prompt);
    const report = (stage: string, progress: number, message: string) => {
      if (!event.sender.isDestroyed()) event.sender.send("mesh:progress", { stage, progress, message });
    };
    report("plan", 16, held.prompt ? `Building a rig-ready body for ${held.prompt}…` : "Building a rig-ready body…");
    const variationSeed = randomInt(1, 0x7fffffff);
    // The trained field is a texture and material model first. The humanoid body is authored by
    // the planner, so ask it to own composition and only fall back to the neural field if the
    // planner cannot supply a recognised humanoid. Without preferPlan the conversion used the
    // generic field, which is why humanoids came back as lumps with an occasional head.
    let trainedReason = "";
    const buildHumanoid = async (detail: MeshDetail): Promise<ReturnType<typeof makeVoxelModel>> => {
      try {
        const built = await generateMeshShapeInWorker({
          model: getActiveModel(),
          prompt,
          detail,
          style: held.style,
          variationSeed,
          preferPlan: true,
        });
        if (built.family === "humanoid" && built.planGuided) return built;
        trainedReason = built.family === "humanoid"
          ? "the trained surface did not use the humanoid body plan"
          : `the trained surface came back as ${built.family}`;
      } catch (error) {
        trainedReason = error instanceof Error ? error.message : String(error);
      }
      // Every object can be converted, even when the installed checkpoint is missing, empty or
      // disagrees with the body plan. The authored recipe is deterministic and needs no weights.
      report("plan", 34, "The trained model missed the body plan; using the built-in body sculptor…");
      try {
        const fallback = makeVoxelModel(prompt, detail as MakerDetail);
                  fallback.notes.unshift(`The trained model could not own this rig-ready body (${trainedReason}); the built-in anatomy recipe supplied the shape.`);
        return fallback;
      } catch (error) {
        const fallbackReason = error instanceof Error ? error.message : String(error);
        throw new Error(`${trainedReason || "the trained model failed"}; the built-in sculptor also failed: ${fallbackReason}`);
      }
    };
    let made: ReturnType<typeof makeVoxelModel>;
    let humanoidShapePasses = 1;
    try {
      made = await buildHumanoid(held.detail);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, message: `The rig-ready body could not be built: ${reason}` };
    }
    if (held.detail !== "Detailed") {
      try {
        const revised = await buildHumanoid("Detailed");
        const draftScore = scoreMeshShape(made.glb, null, { parts: made.parts, triangles: made.triangles, bias: 0.04 });
        const revisedScore = scoreMeshShape(revised.glb, null, { parts: revised.parts, triangles: revised.triangles, bias: 0.04 });
        if (revisedScore.score >= draftScore.score) made = revised;
        humanoidShapePasses = 2;
      } catch {
        // The first humanoid build remains valid.
      }
    }
    // A humanoid rebuild replaces the held GLB, so its maps must be rebuilt too.
    let humanoidGlb = made.glb;
    let humanoidBase: Buffer | undefined;
    let humanoidTextured = false;
    let humanoidTexturePasses = 0;
    if (textureEnabled) {
    try {
      const quality = detectQuality();
      const bakeSize = humanoidTextureSettings.resolution ?? quality.textureSize;
      const bakeSupersample = humanoidTextureSettings.quality === "standard" ? 1
        : humanoidTextureSettings.quality === "high" ? 2
          : humanoidTextureSettings.quality === "ultra" ? 3
            : quality.supersample;
      const samples = Math.min(bakeSize >= 4096 ? 1 : bakeSize >= 2048 ? 2 : 3, bakeSupersample);
      const humanoidTextureOptions = {
        materialSeed: variationSeed,
        ...(held.views360 ? { views360: held.views360 } : {}),
        ...(held.referenceImage ? { reference: held.referenceImage } : {}),
        atlasColor: "detail" as const,
        promptFamily: explicitSurfaceFamily(prompt) ?? familyForPrompt(prompt),
        promptSurfaceClass: promptSurfaceClass(prompt),
        materialDetail: humanoidTextureSettings.materialDetail,
        surfaceRoughness: humanoidTextureSettings.roughness,
        realism: humanoidTextureSettings.realism,
        textureVariation: humanoidTextureSettings.variation,
      };
      const humanoidPacking = atlasPacking(bakeSize);
      const unwrapped = await unwrapMeshAtlasInWorker(made.glb, {
        resolution: humanoidPacking.resolution,
        padding: humanoidPacking.padding,
        splitByMaterial: true,
      });
      humanoidBase = unwrapped.glb;
      humanoidGlb = (await generateMeshSurfaceInWorker(unwrapped.glb, prompt, {
        ...humanoidTextureOptions,
        size: bakeSize,
        supersample: samples,
      })).glb;
      humanoidTexturePasses = 1;
      humanoidTextured = true;
    } catch {
      // Keep the valid sculpt even if a map bake fails.
    }
    }
    const texturePasses = textureEnabled ? humanoidTexturePasses || 1 : 0;
    const humanoidFallback = made.notes.some((note) => note.includes("built-in anatomy recipe supplied the shape"));
    const output = humanoidGlb;
    // The old studio payload and base texture describe the previous silhouette; insert and
    // retexture must rebuild from the converted GLB instead of silently using those.
    held.glb = output;
    held.baseGlb = humanoidTextured ? humanoidBase : undefined;
    held.studio = undefined;
    held.script = undefined;
    held.brief = null;
    report("blocks", 88, "Rig-ready anatomy and materials are ready.");
    return {
      ok: true,
      id,
      engine: "offline",
      model: `StudioForge Model · Multi-step${held.style === "block" ? " Brick" : " Smooth"} · Rig-ready · ${made.subject} · ${humanoidShapePasses} shape/${texturePasses} texture passes · ${stepsOf(getActiveModel()).toLocaleString()} steps`,
      preview: output.toString("base64"),
      bytes: output.length,
      parts: made.parts,
      triangles: made.triangles,
      vertices: made.vertices,
      quads: made.quads,
      family: "humanoid",
      textured: humanoidTextured,
      subject: made.subject,
      category: "Character",
      insertAs: "model",
      size: made.size,
      notes: [
        `Rig-ready body for “${held.prompt || "this model"}”: head, torso, two arms and two legs, using the prompt's colours and material cues.${humanoidFallback ? " The built-in anatomy recipe supplied the body after the trained model could not." : ""}`,
        `Multi-step conversion: ${humanoidShapePasses} shape pass${humanoidShapePasses === 1 ? "" : "es"}, ${texturePasses} texture pass${texturePasses === 1 ? "" : "es"}.`,
        ...(textureEnabled ? [] : ["Texture is off for this conversion; the GLB keeps its vertex colours."]),
        ...made.notes,
      ],
    };
  });

  /**
   * Saves a reviewed result as teaching direction. Future briefs for similar prompts retrieve
   * it; the model files themselves are never modified.
   */
  ipcMain.handle("mesh:teach", async (_event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "Those teaching notes were not understood." };
    const input = rawInput as { id?: unknown; verdict?: unknown; notes?: unknown };
    const id = typeof input.id === "string" ? input.id : "";
    const verdict = input.verdict === "corrected" ? "corrected" : input.verdict === "approved" ? "approved" : null;
    const notes = typeof input.notes === "string" ? input.notes.trim() : "";
    if (!verdict) return { ok: false, message: "Choose whether this result is right or needs changes." };
    if (notes.length > 400) return { ok: false, message: "Keep the correction under 400 characters." };
    if (verdict === "corrected" && !notes) return { ok: false, message: "Describe what should change next time." };
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again before teaching it." };
    if (!held.brief) return { ok: false, message: "This build has no design brief to learn from. Rebuild it with the current version." };
    try {
      const saved = appendMeshTraining(path.join(app.getPath("userData"), "mesh-training.json"), {
        id: randomUUID(),
        prompt: held.prompt,
        subject: held.brief.subject,
        category: held.brief.category,
        verdict,
        notes,
        look: held.brief.look,
        construction: held.brief.construction,
        createdAt: Date.now(),
      });
      return {
        ok: true,
        count: saved.length,
        message: verdict === "approved"
          ? `Saved this as an approved example for similar prompts. ${saved.length} teaching example${saved.length === 1 ? "" : "s"} stored locally.`
          : `Correction saved. Future ${held.brief.category.toLowerCase()} prompts with a similar subject will use it.`,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  /**
   * Repaints an already-built sculpt in place. The geometry is untouched, so a retexture can
   * never silently replace the model the user approved.
   */
  ipcMain.handle("mesh:retexture", async (event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "Those retexture settings were not understood." };
    const input = rawInput as { id?: unknown; prompt?: unknown; style?: unknown; size?: unknown };
    const id = typeof input.id === "string" ? input.id : "";
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) return { ok: false, message: "Describe the new texture you want." };
    if (prompt.length > 300) return { ok: false, message: "Texture descriptions must be 300 characters or shorter." };
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again to retexture it." };
    const style = normalizeTextureStyleOverride(input.style);
    const size = typeof input.size === "number" && Number.isFinite(input.size)
      ? Math.max(64, Math.min(2048, Math.round(input.size)))
      : undefined;
    const report = (stage: string, progress: number, message: string) => {
      if (!event.sender.isDestroyed()) event.sender.send("mesh:progress", { stage, progress, message });
    };
    try {
      report("texture", 15, "Reading the texture prompt…");
      const result = await generateMeshTextureModelInWorker(held.baseGlb ?? held.glb, prompt, { size, style });
      report("texture", 100, "Local texture maps baked onto the mesh.");
      held.glb = result.glb;
      held.baseGlb = result.baseGlb;
      return {
        ok: true,
        id,
        preview: result.glb.toString("base64"),
        bytes: result.glb.length,
        triangles: glbTriangles(result.glb),
        method: result.method,
        message: result.message,
      };
    } catch (error) {
      report("error", 100, "The new texture could not be applied.");
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  /**
   * Generates a texture preview without touching the held mesh. The texture editor uses its
   * pixels as a prompt-driven material patch around a spot the user marked.
   */
  ipcMain.handle("mesh:texturePreview", async (_event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "Those patch settings were not understood." };
    const input = rawInput as { id?: unknown; prompt?: unknown; style?: unknown; size?: unknown };
    const id = typeof input.id === "string" ? input.id : "";
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) return { ok: false, message: "Describe the material patch you want." };
    if (prompt.length > 300) return { ok: false, message: "Texture descriptions must be 300 characters or shorter." };
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again to patch its texture." };
    const size = typeof input.size === "number" && Number.isFinite(input.size)
      ? Math.max(64, Math.min(2048, Math.round(input.size)))
      : undefined;
    try {
      const result = await generateMeshTextureModelInWorker(held.baseGlb ?? held.glb, prompt, {
        size,
        style: normalizeTextureStyleOverride(input.style),
      });
      return {
        ok: true,
        id,
        preview: result.glb.toString("base64"),
        bytes: result.glb.length,
        method: result.method,
        message: result.message,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  /**
   * Word-based edits of the held mesh: size, colour, rotation, mirror, smoothing and grounding.
   * The shape is changed in place (never rebuilt); when a retexture left an untextured base
   * copy behind, the same edit is applied to it so a later retexture keeps the new geometry.
   */
  ipcMain.handle("mesh:edit", (_event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "That edit was not understood." };
    const input = rawInput as { id?: unknown; change?: unknown };
    const id = typeof input.id === "string" ? input.id : "";
    const change = typeof input.change === "string" ? input.change.trim() : "";
    if (!change) return { ok: false, message: "Describe how to change the model, for example \"make it taller and red\"." };
    if (change.length > 200) return { ok: false, message: "Keep the change note under 200 characters." };
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again to edit it." };
    try {
      const edited = editMeshGlb(held.glb, change);
      const baseEdited = held.baseGlb ? editMeshGlb(held.baseGlb, change) : null;
      held.glb = edited.glb;
      if (baseEdited) held.baseGlb = baseEdited.glb;
      return {
        ok: true,
        id,
        preview: edited.glb.toString("base64"),
        bytes: edited.glb.length,
        triangles: edited.triangles,
        size: edited.size,
        applied: edited.applied,
        message: edited.summary,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  /** Stores a texture map the renderer painted or patched into the held GLB. */
  ipcMain.handle("mesh:replaceGlb", (_event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "That edited mesh was not understood." };
    const input = rawInput as { id?: unknown; glb?: unknown };
    const id = typeof input.id === "string" ? input.id : "";
    const encoded = typeof input.glb === "string" ? input.glb : "";
    if (!encoded) return { ok: false, message: "The edited texture was empty." };
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again to edit its texture." };
    let glb: Buffer;
    try {
      glb = Buffer.from(encoded, "base64");
    } catch {
      return { ok: false, message: "The edited texture could not be read." };
    }
    if (glb.length < 20 || glb.readUInt32LE(0) !== 0x46546c67) {
      return { ok: false, message: "The edited texture is not a valid GLB mesh." };
    }
    if (glb.length > 64 * 1024 * 1024) return { ok: false, message: "The edited mesh is too large to keep in memory." };
    held.glb = glb;
    return {
      ok: true,
      id,
      preview: glb.toString("base64"),
      bytes: glb.length,
      triangles: glbTriangles(glb),
    };
  });

  /**
   * Resolves the same prompt palette the texture model would use, so the editor opens on the
   * material the user just described instead of an unrelated default swatch set.
   */
  ipcMain.handle("mesh:textureStyle", async (_event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "Those texture settings were not understood." };
    const input = rawInput as { prompt?: unknown };
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) return { ok: false, message: "Describe the texture you want to edit." };
    if (prompt.length > 300) return { ok: false, message: "Texture descriptions must be 300 characters or shorter." };
    try {
      const style = resolveTextureStyle(prompt);
      return {
        ok: true,
        style: {
          label: style.label,
          pattern: style.pattern,
          colors: style.colors,
          roughness: style.roughness,
          metallic: style.metallic,
          relief: style.relief,
        },
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  /**
   * Creates the built topology as a real MeshPart inside Studio. This is the only local mesh
   * path that writes to the place, and it reports success only when Studio returns its own
   * confirmation from the Luau that created the MeshPart.
   */
  ipcMain.handle("mesh:insert", async (_event, rawInput: unknown) => {
    const id = rawInput && typeof rawInput === "object" ? String((rawInput as { id?: unknown }).id ?? "") : "";
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again to insert it." };
    if (!held.studio) {
      if (!studio.connected()) return { ok: false, message: "Connect Roblox Studio to create the MeshPart, or save the .glb and import it yourself." };
      // Brick Maker builds carry no pre-baked sculptor payload, so the Luau is rebuilt from the
      // held .glb: the same no-upload EditableMesh path the chat's insert tool uses.
      try {
        const mesh = await readGlbMesh(held.glb, { maxStuds: 8, decode: (bytes) => decodeImage(bytes, 1024) });
        const code = buildMeshImportCode(mesh, { name: held.prompt.slice(0, 60), prompt: held.prompt });
        const text = await studio.runLuau(code);
        return {
          ok: true,
          message: text.trim() || `Created a MeshPart with ${mesh.triangles} triangles.`,
          family: "StudioForge Brick Maker",
          parts: 1,
          triangles: mesh.triangles,
          vertices: mesh.vertices,
          size: mesh.size,
        };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (!studio.connected()) return { ok: false, message: "Connect Roblox Studio to create the Roblox object, or save the .glb and import it yourself." };
    const mesh = held.studio;
    try {
      const code = held.script ?? buildStudioMeshCode(mesh, held.prompt);
      const text = await studio.runLuau(code);
      return {
        ok: true,
        message: text.trim() || `Created a Roblox ${mesh.insertAs} with ${mesh.vertices} welded vertices and ${mesh.quads} quads.`,
        family: "Roblox sculptor",
        parts: mesh.parts,
        triangles: mesh.triangles,
        quads: mesh.quads,
        vertices: mesh.vertices,
        faces: mesh.quads,
        size: mesh.size,
        subject: mesh.subject,
        category: mesh.category,
        insertAs: mesh.insertAs,
        material: mesh.material,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Roblox gates EditableMesh behind the place's security setting. Say so plainly instead
      // of leaving the user with a failed insert and no way forward.
      const needsMeshApi = /EditableMesh API function not available|Allow Mesh|not enabled|mesh.*api/i.test(message);
      return { ok: false, message, needsMeshApi };
    }
  });

  /** Writes a mesh that was already built and previewed to a location the user picks. */
  ipcMain.handle("mesh:save", async (_event, rawInput: unknown) => {
    const input = rawInput && typeof rawInput === "object" ? rawInput as { id?: unknown; format?: unknown } : {};
    const id = String(input.id ?? "");
    const format: ExportFormat = input.format === "obj" || input.format === "fbx" ? input.format : "glb";
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again to save it." };
    const extension = format;
    const chosen = await dialog.showSaveDialog({
      title: `Save the generated mesh as ${extension.toUpperCase()}`,
      defaultPath: path.join(app.getPath("downloads"), `${fileName(held.prompt).replace(/\.glb$/i, "")}.${extension}`),
      filters: [{ name: `${extension.toUpperCase()} mesh`, extensions: [extension] }],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
    if (chosen.canceled || !chosen.filePath) return { ok: false, canceled: true };
    try {
      const exported = exportModel(held.glb, chosen.filePath, format);
      return { ok: true, path: exported.path, bytes: exported.bytes, sidecars: exported.sidecars };
    } catch (error) {
      return { ok: false, message: `Could not write the mesh file: ${error instanceof Error ? error.message : String(error)}` };
    }
  });

  ipcMain.handle("mesh:generate", async (event, rawInput: unknown) => {
    if (!rawInput || typeof rawInput !== "object") return { ok: false, message: "Those mesh settings were not understood." };
    const input = rawInput as { prompt?: unknown; detail?: unknown; engine?: unknown };
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) return { ok: false, message: "Describe the 3D model you want to create." };
    if (prompt.length > 800) return { ok: false, message: "Model descriptions must be 800 characters or shorter." };
    if (typeof input.detail !== "string" || !MESH_DETAILS.includes(input.detail as MeshDetail)) {
      return { ok: false, message: "Choose a supported mesh detail level." };
    }
    const detail = input.detail as MeshDetail;

    const report = (stage: string, progress: number, message: string, draft?: unknown) => {
      if (!event.sender.isDestroyed()) event.sender.send("mesh:progress", { stage, progress, message, draft });
    };

    let glb: Buffer;
    let extra: { parts?: number; triangles?: number; family?: string; size?: { x: number; y: number; z: number }; preview?: string; warnings?: string[] } = {};
    try {
      // One modeler for every route. This legacy handler builds the same StudioForge model the
      // generator screen does, so there is no second 3D engine left to fall back to.
      report("sculpt", 12, "Reading the prompt and planning the object…");
      const built = await generateMeshShapeInWorker({
        model: getActiveModel(),
        prompt,
        detail,
        style: "smooth",
        variationSeed: randomInt(1, 0x7fffffff),
      });
      report("sculpt", 88, "Resolving the surface…");
      glb = built.glb;
      extra = {
        parts: built.parts,
        triangles: built.triangles,
        family: built.family,
        size: built.size,
        preview: glb.length <= PREVIEW_LIMIT ? glb.toString("base64") : undefined,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }

    // Nothing is claimed until the bytes are actually on disk: the save dialog is the last step.
    const suggested = path.join(app.getPath("downloads"), fileName(prompt));
    const chosen = await dialog.showSaveDialog({
      title: "Save the generated mesh",
      defaultPath: suggested,
      filters: [{ name: "glTF binary mesh", extensions: ["glb"] }],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
    if (chosen.canceled || !chosen.filePath) {
      return { ok: false, message: "The mesh was generated but not saved. Run it again to choose a location." };
    }

    try {
      fs.writeFileSync(chosen.filePath, glb);
    } catch (error) {
      return { ok: false, message: `Could not write the mesh file: ${error instanceof Error ? error.message : String(error)}` };
    }

    return {
      ok: true,
      path: chosen.filePath,
      engine: "studioforge",
      bytes: glb.length,
      preview: extra.preview ?? await previewPayload(chosen.filePath),
      ...extra,
    };
  });
}
