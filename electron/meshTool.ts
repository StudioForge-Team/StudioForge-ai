import { app } from "electron";
import path from "node:path";
import { MESH_DETAILS, type MeshDetail } from "./meshBuild";
import { writeMeshOutput } from "./meshOutput";
import { cleanMeshPrompt } from "./meshUnderstanding";
import { makeVoxelModel, type MakerResult } from "./meshMaker";
import { scoreMeshShape } from "./meshRevision";
import { recordOutcome, studySubject } from "./subjectStudy";
import { getActiveModel } from "./ownVoxelModel";
import { generateMeshShapeInWorker } from "./meshCpuClient";

/** The opt-in app tool that lets the assistant build 3D models on this PC. */
export const AI_MESH_TOOL_NAME = "generate_3d_model";

export const AI_MESH_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_MESH_TOOL_NAME,
    description:
      "Build ONE 3D object and save it as a .glb with StudioForge's AI Brick Maker. A text model works out what the subject is actually made of — head and limbs, four legs and a snout, grip and blade, walls and a roof — and the block engine turns those parts into one painted, blocky mesh in Roblox style. Nothing is downloaded and no add-on is needed. One call makes one object: never a scene, a level or several objects; call it once per object. It does not rig (use rig_3d_model for a character that has to move) and does not insert itself: call insert_3d_model with the saved path to put it in the place with no upload and no 3D Importer.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "One object described so a modeller could build it without asking questions: what it is; its overall shape and silhouette; its parts in order (head, torso, legs, tail, handle, blade, wheels); the colour and material of each part; and the style (realistic, stylized, low-poly, cartoon). Give a pose or facing direction when it matters. No scene, no background, no text. Example: \"A rusted medieval hand axe: dark wooden handle wrapped in leather, chipped iron head with a broad curved blade and a short back spike, a red paint band below the head, chunky stylized game proportions.\" Maximum 800 characters.",
        },
        detail: {
          type: "string",
          enum: MESH_DETAILS,
          description: "How much block detail the model gets. Game-ready is fastest and lightest for a prop seen from a distance; Balanced is the normal choice; Detailed spends longer on surface detail.",
        },
      },
      required: ["prompt"],
    },
  },
};

/** The Brick Maker is bundled, so the tool needs no add-on or downloaded model. */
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
  notes: string[];
};

export function normalizeMeshDetail(value: unknown): MeshDetail {
  return typeof value === "string" && (MESH_DETAILS as readonly string[]).includes(value)
    ? value as MeshDetail
    : "Balanced";
}

/**
 * Builds the model with the Brick Maker and writes one .glb. This is the app's only 3D engine:
 * fully local and instant, so the chat never waits on a download or a GPU.
 */
export async function runAiMeshTool(
  input: { prompt: unknown; detail?: unknown },
  options: AiMeshToolOptions = {},
): Promise<AiMeshToolResult> {
  const prompt = cleanMeshPrompt(typeof input.prompt === "string" ? input.prompt : "");
  if (!prompt) throw new Error("The 3D model prompt was empty.");
  if (prompt.length > 800) throw new Error("The 3D model prompt must be 800 characters or shorter.");
  if (options.signal?.aborted) throw new Error("Stopped by the user.");
  const detail = normalizeMeshDetail(input.detail);

  // Study the subject first: the description decides which part is made of what and which part is
  // oversized, and the study book means the next prompt about this subject starts from what was
  // learned here instead of looking it up again.
  const studyFile = path.join(app.getPath("userData"), "mesh-study.json");
  options.onProgress?.({ stage: "study", progress: 10, message: "Looking up what this is" });
  const studied = await studySubject(prompt, {
    studyFile,
    cacheFile: path.join(app.getPath("userData"), "mesh-knowledge.json"),
    signal: options.signal,
  });
  if (studied) {
    options.onProgress?.({ stage: "study", progress: 14, message: `Studied ${studied.record.study.title}: ${studied.summary}` });
  }
  options.onProgress?.({ stage: "plan", progress: 18, message: "The model is shaping the parts" });
  let made: MakerResult;
  let trained = true;
  let fallbackNote = "";
  try {
    made = await generateMeshShapeInWorker({
      model: getActiveModel(),
      prompt,
      detail,
      style: "smooth",
      study: studied ? { study: studied.record.study, lesson: studied.record.lesson } : null,
      // A tool call is a new build, not a repeat of the previous one.
      variationSeed: Math.floor(Math.random() * 0x7fffffff) || 1,
    });
  } catch (error) {
    trained = false;
    fallbackNote = error instanceof Error ? error.message : String(error);
    made = makeVoxelModel(prompt, detail);
  }
  if (options.signal?.aborted) throw new Error("Stopped by the user.");
  options.onProgress?.({ stage: "save", progress: 85, message: "Writing the .glb" });

  const output = writeMeshOutput({
    glb: made.glb,
    prompt,
    directory: path.join(app.getPath("downloads"), "StudioForge AI"),
  });
  if (studied) {
    try {
      const score = scoreMeshShape(made.glb, null, { parts: made.parts, triangles: made.triangles }).score;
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
  return {
    path: output.glbPath,
    bytes: made.glb.length,
    triangles: made.triangles,
    vertices: made.vertices,
    model: `${trained ? "StudioForge Model" : "Brick Maker"} · ${made.subject}`,
    detail,
    parts: made.parts,
    resolution: made.resolution,
    subject: made.subject,
    notes: fallbackNote ? [...made.notes, `The trained model is not installed yet (${fallbackNote}), so the built-in block library built this one.`] : made.notes,
  };
}

export function aiMeshToolResultText(prompt: string, result: AiMeshToolResult, canInsert = false): string {
  return [
    `Generated a local 3D model for: ${prompt}`,
    `Saved: ${result.path}`,
    `Geometry: ${result.triangles.toLocaleString()} triangles, ${result.vertices.toLocaleString()} vertices.`,
    `Built from ${result.parts} parts placed by the app's own trained model, on a ${result.resolution}-block grid, painted on every face.`,
    `File: ${(result.bytes / 1_048_576).toFixed(2)} MB, GLB with baked colours.`,
    ...result.notes,
    canInsert
      ? `Nothing is in the place yet. Call insert_3d_model with path "${result.path}" to import it as a real MeshPart without uploading anything.`
      : "The GLB was not inserted into Roblox Studio. The user can import it with Studio's 3D Importer.",
  ].join("\n");
}
