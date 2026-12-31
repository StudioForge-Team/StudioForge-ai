import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { isWebLink, resolveAiAssetPath } from "./aiFileAccess";
import { MESH_DETAILS, type MeshDetail } from "./meshBuild";
import { writeMeshOutput } from "./meshOutput";
import { MESH_EDIT_HELP, editMeshGlb } from "./meshEdit";
import { cleanMeshPrompt } from "./meshUnderstanding";
import type { MakerResult } from "./meshMaker";
import { scoreMeshShape } from "./meshRevision";
import { recordOutcome, studySubject } from "./subjectStudy";
import { getActiveModel } from "./ownVoxelModel";
import { generateMeshShapeInWorker, generateMeshSurfaceInWorker } from "./meshCpuClient";
import { conditioningFromUpload, depthReliefForMask, silhouetteFromImage, visualHullFromViews } from "./meshConditioning";
import type { Texture360Views } from "./meshTexture";
import { estimateDepth, monocularDepthAvailable } from "./monocularDepth";

const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const REFERENCE_VIEWS = ["front", "right", "back", "left"] as const;
type ReferenceView = (typeof REFERENCE_VIEWS)[number];

/** Reads a local reference image the same way the app's own picker does. */
function readReferenceFile(value: unknown): Buffer | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const file = resolveAiAssetPath(value);
  if (!/\.(?:png|jpe?g|webp|gif)$/i.test(file)) {
    throw new Error(`${path.basename(file)} is not a PNG, JPEG, WebP or GIF image.`);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new Error(`There is no image at ${file}.`);
  }
  if (!stat.isFile() || stat.size < 64) throw new Error(`${path.basename(file)} is not a usable image.`);
  if (stat.size > MAX_REFERENCE_BYTES) throw new Error(`${path.basename(file)} is larger than 20 MB.`);
  return fs.readFileSync(file);
}

function readReferenceViews(raw: unknown, problems: string[]): Array<{ view: ReferenceView; bytes: Buffer }> {
  if (!Array.isArray(raw)) return [];
  const views: Array<{ view: ReferenceView; bytes: Buffer }> = [];
  const seen = new Set<ReferenceView>();
  for (const entry of raw.slice(0, REFERENCE_VIEWS.length)) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as { path?: unknown; view?: unknown };
    if (isWebLink(record.path)) {
      problems.push(`"${String(record.path).trim()}" is a web link, not a local image`);
      continue;
    }
    let bytes: Buffer | null = null;
    try {
      bytes = readReferenceFile(record.path);
    } catch (error) {
      if (record.path) problems.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    if (!bytes) continue;
    const named = typeof record.view === "string" ? record.view.toLowerCase() : "";
    const view: ReferenceView = (REFERENCE_VIEWS as readonly string[]).includes(named)
      ? named as ReferenceView
      : "front";
    if (seen.has(view)) continue;
    seen.add(view);
    views.push({ view, bytes });
  }
  return views;
}

/** The opt-in app tool that lets the assistant build 3D models on this PC. */
export const AI_MESH_TOOL_NAME = "generate_3d_model";

export const AI_MESH_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_MESH_TOOL_NAME,
    description:
      "Build ONE 3D object and save it as a .glb with StudioForge's own modeler. It works from a text description, from a local reference image, or from labelled front/right/back/left reference views, using the same image-to-mesh pipeline as the app: the image's silhouette shapes the volume, related views carve a tighter depth hull, and its colours are baked into the surface. Text builds work out what the subject is made of — head and limbs, four legs and a snout, grip and blade — and turn those parts into one painted mesh in Roblox style. Nothing is downloaded and no add-on is needed. One call makes one object: never a scene, a level or several objects; call it once per object. It does not rig (use rig_3d_model for a character that has to move) and does not insert itself: call insert_3d_model with the saved path to put it in the place with no upload and no 3D Importer.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "One object described so a modeller could build it without asking questions: what it is; its overall shape and silhouette; its parts in order (head, torso, legs, tail, handle, blade, wheels); the colour and material of each part; and the style (realistic, stylized, low-poly, cartoon). Give a pose or facing direction when it matters. No scene, no background, no text. Optional when referenceImage or referenceViews is supplied, but a short description still helps. Example: \"A rusted medieval hand axe: dark wooden handle wrapped in leather, chipped iron head with a broad curved blade and a short back spike, a red paint band below the head, chunky stylized game proportions.\" Maximum 800 characters.",
        },
        detail: {
          type: "string",
          enum: MESH_DETAILS,
          description: "How much surface detail the model gets. Game-ready is fastest and lightest for a prop seen from a distance; Balanced is the normal choice; Detailed spends longer on surface detail.",
        },
        style: {
          type: "string",
          enum: ["smooth", "block"],
          description: "Smooth is the normal sculpted look; block builds the chunky brick/Stud style. Defaults to smooth.",
        },
        texture: {
          type: "boolean",
          description: "Bake colour, normal, roughness and occlusion maps into the GLB. Defaults to true. A reference image's colours are baked when it is supplied.",
        },
        referenceImage: {
          type: "string",
          description: "Absolute local path to a PNG, JPEG, WebP or GIF on this PC, up to 20 MB. Use only the exact path returned by generate_image or the attachment note in the user's message. Never invent a path and never pass a web link or an example URL: links are not files. Omit this field when there is no local image; a text prompt builds the model on its own. The image's subject should fill the frame with a plain background for the best silhouette.",
        },
        referenceViews: {
          type: "array",
          description: "Optional labelled views of the same object for a tighter depth hull and a full 360° texture. Supply only local image paths from the user's attachments; never web links or example URLs. Omit this field when there are no local view files.",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Absolute local path to the image on this PC. Never a web link." },
              view: { type: "string", enum: ["front", "right", "back", "left"], description: "Which side this image shows." },
            },
            required: ["path"],
          },
        },
      },
      required: [],
    },
  },
};

/** The trained StudioForge model is bundled, so the tool needs no add-on or downloaded model. */
export function aiMeshToolAvailable(): boolean {
  return true;
}

export type AiMeshToolOptions = {
  signal?: AbortSignal;
  onProgress?: (progress: { stage: string; progress: number; message: string }) => void;
};

export type AiMeshToolResult = {
  path: string;
  bytes: number;
  triangles: number;
  vertices: number;
  model: string;
  detail: MeshDetail;
  /** Authored parts that became the model. */
  parts: number;
  /** Block cells on the longest axis. */
  resolution: number;
  subject: string;
  /** True when a reference image shaped this build. */
  reference: boolean;
  /** True when a surface map bake succeeded. */
  textured: boolean;
  notes: string[];
};

export function normalizeMeshDetail(value: unknown): MeshDetail {
  return typeof value === "string" && (MESH_DETAILS as readonly string[]).includes(value)
    ? value as MeshDetail
    : "Balanced";
}

/**
 * Builds the model with the app's own modeler and writes one .glb. Text builds are fully local
 * and instant. When the assistant passes a reference image, the same silhouette, hull and texture
 * path the app uses runs here too, so the chat and the generator produce comparable models.
 */
export async function runAiMeshTool(
  input: {
    prompt?: unknown;
    detail?: unknown;
    style?: unknown;
    texture?: unknown;
    referenceImage?: unknown;
    referenceViews?: unknown;
  },
  options: AiMeshToolOptions = {},
): Promise<AiMeshToolResult> {
  const prompt = cleanMeshPrompt(typeof input.prompt === "string" ? input.prompt : "");
  if (prompt.length > 800) throw new Error("The 3D model prompt must be 800 characters or shorter.");
  if (options.signal?.aborted) throw new Error("Stopped by the user.");
  const detail = normalizeMeshDetail(input.detail);
  const style = input.style === "block" ? "block" : "smooth";
  const textureEnabled = input.texture !== false;

  // A web link, a missing file or an unreadable reference must not waste a model round when a
  // text prompt can build the model. Record the problem, drop the reference and build from the
  // prompt; only fail when there is neither a usable reference nor a prompt.
  const referenceProblems: string[] = [];
  let views = readReferenceViews(input.referenceViews, referenceProblems);
  let single: Buffer | null = null;
  if (isWebLink(input.referenceImage)) {
    referenceProblems.push(`"${String(input.referenceImage).trim()}" is a web link, not a local image`);
  } else {
    try {
      single = readReferenceFile(input.referenceImage);
    } catch (error) {
      if (typeof input.referenceImage === "string" && input.referenceImage.trim()) {
        referenceProblems.push(error instanceof Error ? error.message : String(error));
      }
    }
  }
  if (single && !views.some((entry) => entry.view === "front")) {
    views.unshift({ view: "front", bytes: single });
  }
  if (!prompt && !views.length) {
    if (referenceProblems.length) {
      throw new Error(`${referenceProblems[0]} Describe the 3D model you want, or attach a local image path.`);
    }
    throw new Error("Describe the 3D model you want, or pass a reference image path.");
  }
  const variationSeed = Math.floor(Math.random() * 0x7fffffff) || 1;

  // Study the subject first: the description decides which part is made of what and which part is
  // oversized, and the study book means the next prompt about this subject starts from what was
  // learned here instead of looking it up again.
  const studyFile = path.join(app.getPath("userData"), "mesh-study.json");
  let studied: Awaited<ReturnType<typeof studySubject>> = null;
  if (prompt) {
    options.onProgress?.({ stage: "study", progress: 10, message: "Looking up what this is" });
    studied = await studySubject(prompt, {
      studyFile,
      cacheFile: path.join(app.getPath("userData"), "mesh-knowledge.json"),
      signal: options.signal,
    });
    if (studied) {
      options.onProgress?.({ stage: "study", progress: 14, message: `Studied ${studied.record.study.title}: ${studied.summary}` });
    }
  }

  const activeModel = getActiveModel();
  const imageSize = activeModel.image?.size ?? 32;
  const textureSize = activeModel.texture;
  const frontView = views.find((entry) => entry.view === "front") ?? views[0] ?? null;
  let conditioning = frontView
    ? await conditioningFromUpload(frontView.bytes, imageSize, textureSize?.width, textureSize?.height)
    : null;
  if (views.length && !conditioning) {
    if (!prompt) {
      throw new Error("That reference image had no clear subject to trace. Use a plain background or describe the model.");
    }
    referenceProblems.push("the reference image had no clear subject to trace");
    views = [];
  }

  // Labels the user actually supplied carve the depth hull; a single front image gets the
  // rounded silhouette volume instead, exactly like the generator.
  let views360: Texture360Views | undefined;
  let hull: number[] | undefined;
  if (conditioning?.image && views.length > 1) {
    const hullSize = detail === "Detailed" ? 128 : detail === "Balanced" ? 128 : 96;
    const masks = new Map<ReferenceView, number[]>();
    const frontMask = silhouetteFromImage(conditioning.image, hullSize);
    if (frontMask) masks.set("front", frontMask.silhouette);
    const orbit: Texture360Views = { front: conditioning.image };
    for (const entry of views) {
      if (entry.view === "front") continue;
      const parsed = await conditioningFromUpload(entry.bytes, imageSize);
      if (!parsed?.image) continue;
      orbit[entry.view] = parsed.image;
      const mask = silhouetteFromImage(parsed.image, hullSize);
      if (mask) masks.set(entry.view, mask.silhouette);
    }
    const frontSilhouette = masks.get("front");
    if (Object.keys(orbit).length > 1 && frontSilhouette) {
      views360 = orbit;
      hull = visualHullFromViews({
        front: frontSilhouette,
        right: masks.get("right"),
        back: masks.get("back"),
        left: masks.get("left"),
      }, hullSize) ?? undefined;
    }
  }

  options.onProgress?.({ stage: "plan", progress: 18, message: "The model is shaping the parts" });
  const shapeSample = conditioning?.image ? silhouetteFromImage(conditioning.image, 96) : null;
  let relief: number[] | undefined;
  if (conditioning?.image && views.length <= 1 && shapeSample?.frame && monocularDepthAvailable()) {
    options.onProgress?.({ stage: "plan", progress: 16, message: "Reading surface depth from the reference on this PC" });
    const depth = await estimateDepth(conditioning.image, shapeSample.frame);
    if (depth) {
      relief = depthReliefForMask(depth, conditioning.image, shapeSample.frame, shapeSample.size) ?? undefined;
    }
  }
  let made: MakerResult;
  try {
    made = await generateMeshShapeInWorker({
      model: activeModel,
      prompt,
      detail,
      style,
      silhouette: conditioning?.silhouette,
      imageTint: conditioning?.tint,
      hull,
      shapeSilhouette: shapeSample?.silhouette,
      shapeSilhouetteSize: shapeSample?.size,
      referencePriority: Boolean(conditioning),
      study: studied ? { study: studied.record.study, lesson: studied.record.lesson } : null,
      // A tool call is a new build, not a repeat of the previous one.
      variationSeed,
      relief,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`The trained 3D model could not build this one: ${reason}`);
  }
  if (options.signal?.aborted) throw new Error("Stopped by the user.");

  let glb = made.glb;
  let textured = false;
  if (textureEnabled && conditioning?.image) {
    options.onProgress?.({ stage: "texture", progress: 86, message: "Baking the reference colours onto the surface" });
    try {
      const surface = await generateMeshSurfaceInWorker(glb, prompt, {
        materialSeed: variationSeed,
        ...(views360 ? { views360 } : {}),
        reference: conditioning.image,
        atlasColor: "full",
      });
      glb = surface.glb;
      textured = true;
    } catch {
      made.notes.push("The surface maps were unavailable; the model keeps its traced vertex colours.");
    }
  }
  if (options.signal?.aborted) throw new Error("Stopped by the user.");
  options.onProgress?.({ stage: "save", progress: 92, message: "Writing the .glb" });

  const output = writeMeshOutput({
    glb,
    prompt: prompt || "reference model",
    directory: path.join(app.getPath("downloads"), "StudioForge AI"),
  });
  if (studied) {
    try {
      const score = scoreMeshShape(glb, null, { parts: made.parts, triangles: made.triangles }).score;
      const record = recordOutcome(studyFile, prompt, {
        score,
        detail,
        triangles: made.triangles,
        parts: made.parts,
        applied: made.notes.filter((note) => note.startsWith("Studied ")),
      });
      if (record) {
        made.notes.unshift(
          `Study book: ${record.lesson.runs} build${record.lesson.runs === 1 ? "" : "s"} of ${record.study.title}; its facts count for ${Math.round(record.lesson.strength * 100)}% of the plan.`,
        );
      }
    } catch {
      // A finished model must not fail on bookkeeping.
    }
  }
  if (referenceProblems.length) {
    const reason = referenceProblems[0].replace(/[.\s]+$/, "");
    made.notes.unshift(
      conditioning
        ? `Some reference views were skipped (${reason}); the model used the valid reference image.`
        : `Reference image was not used (${reason}); built from the prompt instead.`,
    );
  } else if (conditioning) {
    made.notes.unshift(
      views360
        ? `Shaped from ${Object.keys(views360).length} labelled reference views; their silhouettes carved the depth and their colours were baked into the surface.`
        : "Shaped from the reference image's silhouette, with its colours baked into the surface. Add right/back views for a tighter depth hull.",
    );
  }
  return {
    path: output.glbPath,
    bytes: glb.length,
    triangles: made.triangles,
    vertices: made.vertices,
    model: `StudioForge Model · ${made.subject}`,
    detail,
    parts: made.parts,
    resolution: made.resolution,
    subject: made.subject,
    reference: Boolean(conditioning),
    textured,
    notes: made.notes,
  };
}

export function aiMeshToolResultText(prompt: string, result: AiMeshToolResult, canInsert = false): string {
  return [
    `Generated a local 3D model for: ${prompt || result.subject}`,
    `Saved: ${result.path}`,
    `Geometry: ${result.triangles.toLocaleString()} triangles, ${result.vertices.toLocaleString()} vertices.`,
    `Built as one continuous surface by the app's own trained model, sampled on a ${result.resolution}³ field${result.textured ? ", with baked surface maps" : ", painted on every face"}.`,
    `File: ${(result.bytes / 1_048_576).toFixed(2)} MB, GLB with baked colours.`,
    ...result.notes,
    `To change this model instead of rebuilding it, call edit_3d_model with path "${result.path}" and a short whole-model change note such as "make it taller and red", "mirror it" or "smoother".`,
    canInsert
      ? `Nothing is in the place yet. Call insert_3d_model with path "${result.path}" to import it as a real MeshPart without uploading anything.`
      : "The GLB was not inserted into Roblox Studio. The user can import it with Studio's 3D Importer.",
  ].join("\n");
}

/** The app tool that edits a saved .glb with words (size, colour, rotation, mirror, smoothing). */
export const AI_MESH_EDIT_TOOL_NAME = "edit_3d_model";

export const AI_MESH_EDIT_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_MESH_EDIT_TOOL_NAME,
    description:
      "Edit an existing saved .glb on this PC with words, without rebuilding it. It changes the whole model: size (\"30% taller\", \"bigger\", \"slimmer\", \"longer\"), colour (\"red\", \"gold\", \"darker\"), rotation (\"turn it around\", \"lay it down\", \"turn left\"), mirror (\"mirror it\"), smoothing (\"smoother\") and grounding. It writes a new <name>-edited.glb next to the original and leaves the original untouched. It cannot change one part (wings, head) or add or remove parts; rebuild with generate_3d_model for those.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Absolute path of the .glb to edit, usually the path generated by generate_3d_model or an earlier edit_3d_model.",
        },
        change: {
          type: "string",
          description: "A short note of whole-model changes, such as \"make it 30% taller and red\", \"mirror it, smoother\" or \"turn it around and gold\".",
        },
      },
      required: ["path", "change"],
    },
  },
};

export type AiMeshEditToolResult = {
  /** The new edited copy; the original file is untouched. */
  path: string;
  sourcePath: string;
  bytes: number;
  triangles: number;
  size: { x: number; y: number; z: number };
  applied: string[];
  summary: string;
};

export async function runAiMeshEditTool(input: { path?: unknown; change?: unknown }): Promise<AiMeshEditToolResult> {
  const raw = typeof input.path === "string" ? input.path.trim().replace(/^"|"$/g, "") : "";
  if (!raw) throw new Error("No .glb path was given. Pass the path that generate_3d_model or edit_3d_model reported.");
  const file = resolveAiAssetPath(raw);
  if (!/\.glb$/i.test(file)) throw new Error(`"${raw}" is not a .glb file. Only binary glTF models can be edited.`);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(file);
  } catch {
    throw new Error(`There is no file at ${file}. Use the exact path generate_3d_model reported.`);
  }
  if (!stats.isFile() || stats.size === 0) throw new Error(`${file} is empty.`);
  if (stats.size > 64 * 1024 * 1024) throw new Error("That model is larger than 64 MB and cannot be edited here.");
  const change = typeof input.change === "string" ? input.change.trim() : "";
  if (!change) throw new Error(`Describe how to change the model. ${MESH_EDIT_HELP}`);
  const original = fs.readFileSync(file);
  const edited = editMeshGlb(original, change);
  // Never overwrite the model the user approved: the edited copy sits next to it.
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file));
  let target = path.join(dir, `${base}-edited.glb`);
  for (let n = 2; fs.existsSync(target) && n < 50; n += 1) target = path.join(dir, `${base}-edited-${n}.glb`);
  fs.writeFileSync(target, edited.glb);
  return {
    path: target,
    sourcePath: file,
    bytes: edited.glb.length,
    triangles: edited.triangles,
    size: edited.size,
    applied: edited.applied,
    summary: edited.summary,
  };
}

export function aiMeshEditResultText(result: AiMeshEditToolResult, change: string, canInsert = false): string {
  return [
    `Edited the local 3D model with: ${change}`,
    `Saved: ${result.path}`,
    `Original kept at: ${result.sourcePath}`,
    `Changes: ${result.summary.replace(/^Edited the mesh: /, "").replace(/\.$/, "")}.`,
    `Geometry: ${result.triangles.toLocaleString()} triangles, same topology.`,
    `Size now: ${result.size.x} × ${result.size.y} × ${result.size.z} (X width, Y height, Z depth in GLB units).`,
    canInsert
      ? `Nothing is in the place yet. Call insert_3d_model with path "${result.path}" to import the edited model as a real MeshPart without uploading anything.`
      : "The edited model is a new GLB file; the original model is unchanged and was not inserted into Studio.",
  ].join("\n");
}
