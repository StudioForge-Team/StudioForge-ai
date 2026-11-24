import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { randomInt, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildRobloxSculpt, type RobloxStudioMesh } from "./robloxSculptor";
import { buildLocalMeshGlb } from "./meshGeneratorLocal";
import { produceReferenceImage, produceReferenceView } from "./meshGeneratorImage";
import { MESH_DETAILS, glbTriangles, type MeshDetail } from "./meshBuild";
import { generateTextureModel, normalizeTextureStyleOverride, resolveTextureStyle } from "./textureModel";
import { describeQuality, detectQuality } from "./quality";
import { generatePromptReference, generateTextureViews, sdxsAvailable } from "./textureModelSDXS";
import { silhouetteFromImage, textureFromViews, visualHullFromViews } from "./meshConditioning";
import { buildStudioMeshCode } from "./meshStudio";
import { meshSlug, writeMeshOutput, type MeshOutput } from "./meshOutput";
import { researchSubject, type SubjectReference } from "./reference";
import { appendMeshTraining, buildMeshBrief, readMeshTraining, type MeshBrief } from "./meshUnderstanding";
import { resolveWorldKnowledge } from "./worldKnowledge";
import { makeVoxelModel, planPromptField, withHumanoidIntent, type MakerDetail } from "./meshMaker";
import { scoreMeshShape } from "./meshRevision";
import { recordOutcome, studySubject, type StudyApplication } from "./subjectStudy";
import { researchPending, warmCourse } from "./researchQueue";
import { availableStyles, getActiveModel, smoothField } from "./ownVoxelModel";
import { generateMeshShapeInWorker, generateMeshSurfaceInWorker } from "./meshCpuClient";
import { stepsOf } from "./modelFile";
import { trainingRuns } from "./runStatus";
import { contributeDir, ensureImportsFolder, importModelFile, importsDir, installedPath, modelStatus, removeInstalledModel, trainerPaths } from "./modelStore";
import { downloadsDir } from "./storagePaths";
import { isPathWithin } from "./pathSafety";

import { buildMeshImportCode, readGlbMesh } from "./meshImport";
import { decodeImage, paintMeshFromViews, type RgbaImage, type Texture360Views } from "./meshTexture";
import { conditioningFromUpload } from "./meshConditioning";
import { meshFromField } from "./surfaceNets";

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
  /** The AI-painted orbit the surface came from, so a humanoid rebuild can keep its texture. */
  views360?: Texture360Views;
  /** The AI-painted front used as the albedo when no orbit views exist. */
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

function previewPayload(file: string): string | undefined {
  try {
    const stat = fs.statSync(file);
    if (stat.size > PREVIEW_LIMIT) return undefined;
    return fs.readFileSync(file).toString("base64");
  } catch {
    return undefined;
  }
}

export function registerMeshIpc(settings: MeshSettings, studio: MeshStudioBridge): void {

  // The trained model is imported at runtime, so a fresh export takes effect without a rebuild.
  ipcMain.handle("model:status", () => modelStatus());
  ipcMain.handle("model:import", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const paths = trainerPaths();
    const options: Electron.OpenDialogOptions = {
      title: "Import a trained 3D model",
      defaultPath: fs.existsSync(paths.export) ? paths.export : paths.dir,
      properties: ["openFile"],
      filters: [{ name: "StudioForge model", extensions: ["json", "ts"] }],
    };
    const picked = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (picked.canceled || !picked.filePaths.length) return { ok: false as const, canceled: true, status: modelStatus() };
    try {
      const status = importModelFile(picked.filePaths[0]);
      return { ok: true as const, status };
    } catch (error) {
      return { ok: false as const, message: error instanceof Error ? error.message : String(error), status: modelStatus() };
    }
  });
  ipcMain.handle("model:remove", () => ({ ok: true as const, status: removeInstalledModel() }));
  ipcMain.handle("model:styles", () => ({ styles: availableStyles() }));
  ipcMain.handle("model:importPath", (_event, file: unknown) => {
    if (typeof file !== "string" || !/\.json$/i.test(file)) return { ok: false as const, message: "Pick a model .json file." };
    try {
      const canonical = canonicalPath(file);
      if (!fs.existsSync(canonical) || !fs.statSync(canonical).isFile() || !isAllowedModelPath(canonical)) {
        return { ok: false as const, message: "Pick a model from the StudioForge imports, training, profile, or Downloads folder." };
      }
      return { ok: true as const, status: importModelFile(canonical) };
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
    const input = rawInput as { prompt?: unknown; detail?: unknown; engine?: unknown; referenceImage?: unknown; referenceImages?: unknown; texture?: unknown; style?: unknown; skipReference?: unknown };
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

    // One modeler: StudioForge own. Any engine a caller names is ignored, so there is a single
    // 3D path in the product - no third-party reconstruction model and no cloud sculptor.
    // A text-only build can still carry a real image texture. Paint one prompt-specific
    // reference, then feed its silhouette and pixels through the trained image branch. This is
    // still the StudioForge model doing the 3D work; the painter only supplies the 2D reference.
    let generatedReference: { bytes: Buffer; mimeType: string } | null = null;
    let paintedReference = false;
    let referenceSource: "local" | "remote" | null = null;
    if (!uploaded.image && prompt && !skipReference) {
      report("image", 6, sdxsAvailable() ? "Painting a reference on this PC…" : "Asking the free painter for a reference…");
      if (sdxsAvailable()) {
        try {
          const local = await generatePromptReference({
            prompt,
            seed: randomInt(1, 0x7fffffff),
            onProgress: (message, percent) => report("image", percent, message),
          });
          generatedReference = { bytes: local.bytes, mimeType: local.mimeType };
          paintedReference = true;
          referenceSource = "local";
          report("image", 9, `Local reference ready in ${(local.generatedInMs / 1000).toFixed(1)}s; reading its silhouette and colour…`);
        } catch (error) {
          report("image", 8, `The on-PC reference model did not finish (${error instanceof Error ? error.message : String(error)}); trying the free painter…`);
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
          // The own model can still build from text if both painters are unavailable. A busy
          // remote painter has already failed fast instead of holding the build in cooldown.
          report("image", 8, "Reference painting was unavailable; building from the prompt on this PC.");
        }
      }
    }
    const referenceImage = uploaded.image ?? generatedReference;
    const activeModel = getActiveModel();
    const imageSize = activeModel.image?.size ?? 32;
    const textureSize = activeModel.texture;
    const conditioning = referenceImage
      ? await conditioningFromUpload(referenceImage.bytes, imageSize, textureSize?.width, textureSize?.height)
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
    // The user's own multi-view upload is stronger evidence than any painted rear view: it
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
        const hullSize = 80;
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
    // A painted text reference can be extended into real rear and profile views locally. Those
    // views do two jobs: they constrain depth through a visual hull, and they supply the rear /
    // side pixels for the 360° texture. This is still the StudioForge field doing the 3D surface.
    if (conditioning?.image && sdxsAvailable() && !hasUploadedOrbit) {
      try {
        report("texture", 16, "Painting rear and side references on this PC…");
        const generated = await generateTextureViews({
          front: conditioning.image,
          prompt,
          views: ["back", "right", "left"],
          onProgress: (message, percent) => report("texture", Math.min(54, 16 + Math.max(0, percent)), message),
        });
        const available = (["back", "right", "left"] as const).filter((view) => generated.images[view]);
        if (available.length) {
          const views360: Texture360Views = { front: conditioning.image, ...generated.images };
          const values = textureFromViews(views360, textureSize?.width ?? 32, textureSize?.height ?? 16);
          conditioning.views360 = views360;
          conditioning.texture = values.values;
          conditioning.textureWidth = values.width;
          conditioning.textureHeight = values.height;
          const backMask = generated.images.back ? silhouetteFromImage(generated.images.back, imageSize) : null;
          const rightMask = generated.images.right ? silhouetteFromImage(generated.images.right, imageSize) : null;
          const leftMask = generated.images.left ? silhouetteFromImage(generated.images.left, imageSize) : null;
          const hull = visualHullFromViews({
            front: conditioning.silhouette,
            back: backMask?.silhouette,
            right: rightMask?.silhouette,
            left: leftMask?.silhouette,
          }, imageSize);
          if (hull) conditioning.hull = hull;
          if ((activeModel.image?.channels ?? 1) > 1) {
            // The trainer's three-channel image branch is ordered front, right, rear. Missing
            // views repeat the front mask so a new model still gets a defined input instead of
            // a black channel; the visual hull remains the depth authority.
            const right = rightMask?.silhouette ?? conditioning.silhouette;
            const back = backMask?.silhouette ?? mirrorSilhouette(conditioning.silhouette, imageSize);
            conditioning.imageInput = [...conditioning.silhouette, ...right, ...back];
          }
          report("texture", 56, `Painted ${available.length} extra view${available.length === 1 ? "" : "s"}; ${hull ? "depth hull and " : ""}rear texture ready.`);
        }
      } catch (error) {
        // A failed rear view must not lose the usable front reference. The front projection below
        // is the fallback; the own model still builds from the front silhouette and prompt.
        report("texture", 20, `Rear and side views were unavailable (${error instanceof Error ? error.message : String(error)}); using the front view.`);
      }
    }
    // A multiview stage: one front mask cannot see depth.
    // When the on-PC view painter is absent, paint orthogonal right and rear references. Their
    // silhouettes carve an 80³ visual hull, which is meshed as its own candidate. This is the
    // workaround for not having a billion-parameter reconstruction model: actual views instead of
    // a learned guess, at a resolution high enough to preserve the silhouette.
    let multiViewMade: ReturnType<typeof meshFromField> | null = null;
    if (conditioning?.image && prompt && !conditioning.views360) {
      const hullSize = 80;
      const views: Texture360Views = { front: conditioning.image };
      const masks: { right?: number[]; back?: number[] } = {};
      for (const view of ["right", "back"] as const) {
        try {
          report("image", 10, `Painting the ${view} reference for multi-view depth…`);
          const painted = await produceReferenceView({ prompt, view }, {
            onProgress: (progress) => report("image", Math.min(11, Math.max(10, progress.progress)), progress.message),
          });
          const sideConditioning = await conditioningFromUpload(painted.bytes, imageSize);
          if (!sideConditioning?.image) continue;
          const high = silhouetteFromImage(sideConditioning.image, hullSize);
          if (view === "right") {
            views.right = sideConditioning.image;
            masks.right = high?.silhouette;
          } else {
            views.back = sideConditioning.image;
            masks.back = high?.silhouette;
          }
          if ((activeModel.image?.channels ?? 1) > 1) {
            const right = view === "right" ? sideConditioning.silhouette : conditioning.silhouette;
            const back = view === "back" ? sideConditioning.silhouette : mirrorSilhouette(conditioning.silhouette, imageSize);
            conditioning.imageInput = [...conditioning.silhouette, ...right, ...back];
          }
        } catch (error) {
          report("image", 12, `${view[0].toUpperCase() + view.slice(1)} reference unavailable (${error instanceof Error ? error.message : String(error)}); continuing with the views that succeeded.`);
        }
      }
      if (views.right || views.back) {
        conditioning.views360 = views;
        if (textureSize) {
          const values = textureFromViews(views, textureSize.width, textureSize.height);
          conditioning.texture = values.values;
          conditioning.textureWidth = values.width;
          conditioning.textureHeight = values.height;
        }
        const frontHigh = silhouetteFromImage(conditioning.image, hullSize);
        const hull = frontHigh
          ? visualHullFromViews({
            front: frontHigh.silhouette,
            right: masks.right,
            back: masks.back,
          }, hullSize)
          : null;
        if (hull) {
          conditioning.hull = hull;
          const field = smoothField({ size: hullSize, values: Float32Array.from(hull) }, 1);
          multiViewMade = meshFromField(
            field,
            () => conditioning.tint ?? [190, 190, 190],
            `${prompt} (multi-view)`,
          );
          multiViewMade.family = "Multi-view";
          multiViewMade.notes.unshift(
            `Multi-view reconstruction: front${views.right ? ", right" : ""}${views.back ? ", rear" : ""} silhouettes carved at ${hullSize}³ and meshed at surface resolution.`,
          );
        }
        report("image", 13, hull
          ? "Multi-view silhouette hull ready; adding it to the candidate comparison."
          : "Extra views ready for texture; the silhouettes disagreed too much to carve a hull.");
      }
    }
    // The trained image branch is fed the model's own 32px mask, while the silhouette volume is
    // traced from the same matted photo at 80px. A 32-cell mask turns a face, ear or blade into a
    // staircase; the higher-resolution copy keeps those shapes readable in the finished mesh.
    const shapeSample = conditioning?.image ? silhouetteFromImage(conditioning.image, 96) : null;
    const shapeSilhouette = shapeSample?.silhouette ?? conditioning?.silhouette;
    const shapeSilhouetteSize = shapeSample?.size ?? imageSize;
    // A trained model decides every cell. There is deliberately no block-library fallback: silently
    // building a default shape is what made generation look like it ignored the prompt.
    try {
      report("plan", 12, conditioning ? "Reading the reference silhouette, 360° texture and prompt…" : "The model is shaping the parts…");
      let made: ReturnType<typeof makeVoxelModel> | null = null;
      let shapePasses = 0;
      const trained = true;
      // One seed for this build: every pass and the texture bake share it, so the result is a
      // single coherent model while the next press gets a different one.
      const variationSeed = randomInt(1, 0x7fffffff);
      const style = input.style === "block" ? "block" : "smooth";
      // An uploaded image is still an image-driven build when the installed checkpoint has no
      // image branch: the mesh now traces the uploaded outline directly instead of only painting.
      const imageDriven = Boolean(conditioning && (getActiveModel().image || uploaded.image));
      // Pass 1: the user's requested build. A recognised prompt starts from its authored plan;
      // an unrecognised one starts from the trained field and its silhouette volume. This is a
      // draft, not the answer. Every build then gets a revision and a scored choice.
      const planForBias = style === "smooth" && prompt ? planPromptField(prompt, detail as MakerDetail, 24) : null;
      // Archetypes the tables can build exactly are not guesses: a Roblox noob is a blocky person,
      // a saxophone is a tube with a bell. Letting an invented part plan replace those is what put
      // floating feet on a noob. The designer still runs for everything else.
      const exactFamilies = new Set(["avatar", "vessel", "instrument", "machine", "food", "wearable", "boat", "weapon", "mushroom", "furniture"]);
      const knownShape = Boolean(planForBias?.recognised && exactFamilies.has(planForBias.family));
      try {
        made = await generateMeshShapeInWorker({
          model: getActiveModel(),
          prompt,
          detail,
          style,
          silhouette: conditioning?.silhouette,
          imageTint: conditioning?.tint,
          textureInput: conditioning?.texture,
          hull: conditioning?.hull,
          imageInput: conditioning?.imageInput,
          study: studied,
          variationSeed,
          referencePriority: Boolean(uploaded.image),
          shapeSilhouette,
          shapeSilhouetteSize,
        });
        shapePasses = 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          message: `The trained 3D model could not build this one: ${reason} Open Settings → 3D model to install or import a model.`,
        };
      }
      if (!made) return { ok: false, message: "The trained 3D model did not return a surface." };
      const draftMade = made;
      const planBias = knownShape ? 0.32 : planForBias ? 0.12 : 0;
      const draftScore = scoreMeshShape(draftMade.glb, conditioning?.silhouette, {
        parts: draftMade.parts,
        triangles: draftMade.triangles,
        bias: planBias,
        referenceSize: imageSize,
      });
      report("revision", 62, `Checking the draft (${draftMade.parts} parts, ${draftMade.triangles.toLocaleString()} triangles) and planning a revision…`);
      type RevisionCandidate = {
        made: ReturnType<typeof makeVoxelModel>;
        kind: "multiview" | "local";
        score?: ReturnType<typeof scoreMeshShape>;
      };
      const candidates: RevisionCandidate[] = [];
      if (multiViewMade) candidates.push({ made: multiViewMade, kind: "multiview" });
      if (!candidates.length && detail !== "Detailed") {
        // Offline revision: a second local build at the detailed field resolution. This still
        // gives every project a draft/revised comparison when both learned paths are busy.
        try {
          const refined = await generateMeshShapeInWorker({
            model: getActiveModel(),
            prompt,
            detail: "Detailed",
            style,
            silhouette: conditioning?.silhouette,
            imageTint: conditioning?.tint,
            textureInput: conditioning?.texture,
            hull: conditioning?.hull,
            imageInput: conditioning?.imageInput,
            study: studied,
            variationSeed,
            referencePriority: Boolean(uploaded.image),
            shapeSilhouette,
            shapeSilhouetteSize,
          });
          candidates.push({ made: refined, kind: "local" });
        } catch {
          // The draft is still valid.
        }
      }
      let selected = { ...draftScore, candidate: null as RevisionCandidate | null };
      for (const candidate of candidates) {
        // The multi-view candidate is built from actual orthogonal evidence, so it starts ahead
        // of an LLM's primitive placement for an unrecognised subject. A recognised authored
        // plan still keeps its own small preference.
        const bias = candidate.kind === "multiview" ? 0.32 : planBias;
        const score = scoreMeshShape(candidate.made.glb, conditioning?.silhouette, {
          parts: candidate.made.parts,
          triangles: candidate.made.triangles,
          bias,
          referenceSize: imageSize,
        });
        candidate.score = score;
        if (score.score > selected.score) selected = { ...score, candidate };
      }
      if (selected.candidate) {
        const { candidate } = selected;
        made = candidate.made;
        shapePasses = 1 + candidates.length;
        made.notes.unshift(`Selected ${candidate.kind === "multiview" ? "the multi-view reconstruction" : "the detailed local revision"} from ${1 + candidates.length} shape candidates (${(selected.score * 100).toFixed(0)}%).`);
      } else {
        shapePasses = 1 + candidates.length;
        made.notes.unshift(`Evaluated ${1 + candidates.length} shape candidates; kept the draft.`);
      }
      made.notes.unshift(shapePasses > 1
        ? `Multi-step shape: draft plus ${candidates.length} revision candidate${candidates.length === 1 ? "" : "s"}, selected by a ${conditioning?.silhouette ? "reference-silhouette" : "structure"} score.`
        : "Shape pass: no revision candidate was available; the draft was kept.");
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
      report("blocks", 75, `Meshing ${made.parts.toLocaleString()} parts from a ${made.resolution}³ StudioForge field…`);
      const plannedShape = made.notes.some((note) => /shape planned from the prompt/i.test(note));
      // Paint the surface from every painted reference instead of baking one image into an
      // atlas. Front-facing vertices read the front, rear-facing vertices read the rear, and the
      // profile vertices read their matching side. This keeps the texture painted on all sides
      // without stretching a single crop around the model.
      let output = made.glb;
      let baseGlb: Buffer | undefined;
      let painted = false;
      let textured = false;
      let surfaceKind: string | undefined;
      let texturePasses = 0;
      // A prompt-shaped body already has deliberate part materials and a generated surface. The
      // locally painted orbit views are independent images, so using each one as a different
      // face's vertex colour put a different palette on the front, side and top of one part.
      // That is the mismatched-seam / cross-part-colour failure. Keep those views for silhouette
      // scoring and fine map detail, but do not repaint the authored materials with them. An
      // uploaded reference is still allowed to colour the plan because it is the user's own
      // single, consistent image.
      const paintReferenceColours = !plannedShape || Boolean(uploaded.image);
      if (textureEnabled && conditioning?.image && paintReferenceColours) {
        report("texture", 88, "Painting the front, rear and side references onto the surface…");
        const paintedMesh = paintMeshFromViews(
          made.glb,
          conditioning.views360 ?? { front: conditioning.image },
          // An uploaded image is the user's subject, so let its colour carry the surface. A
          // painted prompt reference stays a minority accent over the planned materials.
          // A pure image build should look like the photo. When a prompt also shaped the body, the
          // photo still carries the subject's colours, so it stays the majority of the surface
          // instead of the near-white wash the old 0.16 weight produced.
          { baseWeight: uploaded.image ? (prompt ? 0.55 : 0.86) : plannedShape ? 0.82 : 0.1, wrapMissingFromFront: plannedShape },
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
      // Every build gets material maps, including reference-painted ones. The painted vertex
      // colours stay as the albedo; the grayscale detail, normal, ORM and emission maps are
      // layered over them so the viewport matches the exported GLB instead of plain clay.
      if (textureEnabled) {
        report("texture", 92, "Baking surface colour, normals, occlusion and roughness maps…");
        try {
          const surfaceBase = output;
          const textureOptions = {
            materialSeed: variationSeed,
            ...(conditioning?.views360 ? { views360: conditioning.views360 } : {}),
            ...(conditioning?.image ? { reference: conditioning.image } : {}),
            // Planned subjects use the reference as fine detail over their authored materials.
            // An uploaded image is the subject itself, so its full colour becomes the atlas.
            atlasColor: (plannedShape && !uploaded.image ? "detail" : "full") as "detail" | "full",
          };
          // One final-resolution bake instead of the old 512 draft plus a 1024 revision: the
          // quality tier supersamples this bake, so a second pass at the same size only repeated
          // the work. The tier comes from the machine's cores and memory (quality.ts).
          const quality = detectQuality();
          report("texture", 95, `Resolving the surface maps at ${quality.textureSize} px…`);
          const surface = await generateMeshSurfaceInWorker(surfaceBase, prompt, {
            ...textureOptions,
            size: quality.textureSize,
            supersample: quality.supersample,
          });
          output = surface.glb;
          baseGlb = surfaceBase;
          textured = true;
          surfaceKind = surface.kind;
          texturePasses = 1;
          made.notes.push(`Surface maps: ${surface.method} · ${surface.aiPainted ? (surface.method.includes("-detail") ? "AI-painted view detail over the authored materials" : surface.method.startsWith("ai-360") ? "AI-painted 360° albedo" : "AI-painted front albedo wrapped around the mesh") : "material albedo"} · ${surface.uv} UV · ${describeQuality(quality)}${surface.emissive ? " + emission" : ""}.`);
        } catch (error) {
          made.notes.push(`Surface maps were unavailable (${error instanceof Error ? error.message : String(error)}); keeping vertex colours.`);
        }
      } else {
        made.notes.push("Texture is off for this build; the GLB keeps its vertex colours. Turn Texture back on in Mesh settings to bake the maps.");
      }
      const id = randomUUID();
      keepBuilt(id, output, prompt, {
        baseGlb,
        detail,
        style,
        views360: conditioning?.views360,
        referenceImage: conditioning?.image,
      });
      const warnings = [...made.notes];
      if (paintedReference) {
        const whatHappened = plannedShape
          ? painted
            ? "the prompt-shaped body stayed connected, its planned materials stayed as the base, and its reference views were painted over them"
            : "the prompt-shaped body stayed connected, its generated materials stayed as the surface, and its reference views supplied fine detail"
          : "its silhouette constrained the StudioForge field, and its views were painted directly onto the surface";
        warnings.unshift(
          referenceSource === "local"
            ? `A local SDXS reference and rear/side views were painted on this PC; ${whatHappened} from every side.`
            : `A reference was painted for this prompt; ${whatHappened}.`,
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
        model: `StudioForge Model · Multi-step${imageDriven ? " Image" : style === "block" ? " Brick" : " Smooth"}${made.family === "humanoid" ? " · Humanoid" : ""} · ${made.subject} · ${shapePasses} shape/${textureEnabled ? texturePasses || 1 : 0} texture passes · ${stepsOf(getActiveModel()).toLocaleString()} steps`,
        modelSteps: stepsOf(getActiveModel()),
        preview: output.toString("base64"),
        bytes: output.length,
        parts: made.parts,
        painted,
        textured,
        palette: surfaceKind,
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
   * Rebuilds the held model from its original description with humanoid anatomy. The held GLB
   * is replaced in place, so the existing preview, insert and save actions all use the new mesh.
   */
  ipcMain.handle("mesh:humanoid", async (event, rawInput: unknown) => {
    const humanoidInput = rawInput && typeof rawInput === "object" ? rawInput as { id?: unknown; texture?: unknown } : {};
    const id = String(humanoidInput.id ?? "");
    const textureEnabled = humanoidInput.texture !== false;
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again before converting it." };
    const prompt = withHumanoidIntent(held.prompt);
    const report = (stage: string, progress: number, message: string) => {
      if (!event.sender.isDestroyed()) event.sender.send("mesh:progress", { stage, progress, message });
    };
    report("plan", 16, held.prompt ? `Turning ${held.prompt} into a humanoid…` : "Turning this model into a humanoid…");
    let made: ReturnType<typeof makeVoxelModel>;
    let trained = true;
    let humanoidShapePasses = 1;
    const variationSeed = randomInt(1, 0x7fffffff);
    try {
      made = await generateMeshShapeInWorker({
        model: getActiveModel(),
        prompt,
        detail: held.detail,
        style: held.style,
        variationSeed,
      });
    } catch {
      trained = false;
      try {
        made = makeVoxelModel(prompt, held.detail);
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    }
    if (held.detail !== "Detailed") {
      try {
        const revised = await generateMeshShapeInWorker({
          model: getActiveModel(),
          prompt,
          detail: "Detailed",
          style: held.style,
          variationSeed,
        });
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
    let humanoidTextured = false;
    let humanoidTexturePasses = 0;
    if (textureEnabled) {
    try {
      const humanoidTextureOptions = {
        materialSeed: variationSeed,
        ...(held.views360 ? { views360: held.views360 } : {}),
        ...(held.referenceImage ? { reference: held.referenceImage } : {}),
        atlasColor: "detail" as const,
      };
      const quality = detectQuality();
      humanoidGlb = (await generateMeshSurfaceInWorker(made.glb, prompt, {
        ...humanoidTextureOptions,
        size: quality.textureSize,
        supersample: quality.supersample,
      })).glb;
      humanoidTexturePasses = 1;
      humanoidTextured = true;
    } catch {
      // Keep the valid sculpt even if a map bake fails.
    }
    }
    const texturePasses = textureEnabled ? humanoidTexturePasses || 1 : 0;
    const output = humanoidGlb;
    // The old studio payload and base texture describe the previous silhouette; insert and
    // retexture must rebuild from the converted GLB instead of silently using those.
    held.glb = output;
    held.baseGlb = humanoidTextured ? made.glb : undefined;
    held.studio = undefined;
    held.script = undefined;
    held.brief = null;
    report("blocks", 88, "Humanoid anatomy and materials are ready.");
    return {
      ok: true,
      id,
      engine: "offline",
      model: `StudioForge Model · Multi-step${trained ? (held.style === "block" ? " Brick" : " Smooth") : " Local"} · Humanoid · ${made.subject} · ${humanoidShapePasses} shape/${texturePasses} texture passes${trained ? ` · ${stepsOf(getActiveModel()).toLocaleString()} steps` : ""}`,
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
        `Humanoid conversion of “${held.prompt || "this model"}”: head, torso, two arms and two legs, using the prompt's colours and material cues.`,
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
      const result = generateTextureModel(held.baseGlb ?? held.glb, prompt, { size, style });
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
  ipcMain.handle("mesh:texturePreview", (_event, rawInput: unknown) => {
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
      const result = generateTextureModel(held.baseGlb ?? held.glb, prompt, {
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
    const id = rawInput && typeof rawInput === "object" ? String((rawInput as { id?: unknown }).id ?? "") : "";
    const held = builtMeshes.get(id);
    if (!held) return { ok: false, message: "That mesh is no longer in memory. Build it again to save it." };
    const chosen = await dialog.showSaveDialog({
      title: "Save the generated mesh",
      defaultPath: path.join(app.getPath("downloads"), fileName(held.prompt)),
      filters: [{ name: "glTF binary mesh", extensions: ["glb"] }],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
    if (chosen.canceled || !chosen.filePath) return { ok: false, canceled: true };
    try {
      fs.writeFileSync(chosen.filePath, held.glb);
    } catch (error) {
      return { ok: false, message: `Could not write the mesh file: ${error instanceof Error ? error.message : String(error)}` };
    }
    return { ok: true, path: chosen.filePath, bytes: held.glb.length };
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
      preview: extra.preview ?? previewPayload(chosen.filePath),
      ...extra,
    };
  });
}
