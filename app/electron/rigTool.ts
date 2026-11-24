import { app } from "electron";
import path from "node:path";
import { MESH_DETAILS, type MeshDetail } from "./meshBuild";
import { buildRobloxRig, buildStudioRigCode, rigCompatibility, type RigKind, type RobloxRig } from "./meshRig";
import { writeMeshOutput } from "./meshOutput";
import { buildRobloxSculpt } from "./robloxSculptor";

/**
 * The chat tool for actual rigging. Unlike generate_3d_model, this does not need the optional
 * Local 3D add-on: the built-in Roblox sculptor creates the geometry, then meshRig splits it into
 * jointed parts and the script inserts the result into the open place.
 */
export const AI_RIG_TOOL_NAME = "rig_3d_model";

export const AI_RIG_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_RIG_TOOL_NAME,
    description:
      "Build and insert a real rigged Roblox character or creature: segmented MeshParts with per-part materials, Motor6D joints, a Humanoid (humanoid) or AnimationController (quadruped), and a self-contained client-side idle/walk preview script. Use when the user asks to rig a 3D model, add a skeleton or bones, or make a character/creature animatable. The built-in local sculptor creates the model first; no Local 3D add-on is required. Static props, weapons and accessories are not riggable: build them from live primitives or generate a mesh instead. Saves a .glb reference and the exact .luau builder in Downloads/StudioForge AI/Rigs and returns the Studio result.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "A complete visual description of the character or creature to build and rig, including silhouette, materials and defining details. Maximum 800 characters.",
        },
        kind: {
          type: "string",
          enum: ["humanoid", "quadruped"],
          description: "humanoid for a two-legged character, robot or mech; quadruped for a four-legged creature such as a dog, dragon or horse. Defaults to the sculptor's body plan (quadruped for Creature geometry). Birds and bipedal dinosaurs are not quadruped rigs.",
        },
        detail: {
          type: "string",
          enum: MESH_DETAILS,
          description: "Topology detail. Balanced is the normal choice; Game-ready is faster with less surface detail; Detailed takes longer.",
        },
      },
      required: ["prompt"],
    },
  },
};

export type AiRigToolResult = {
  kind: RigKind;
  path: string;
  scriptPath: string;
  code: string;
  parts: number;
  joints: number;
  triangles: number;
  vertices: number;
  subject: string;
  category: string;
  notes: string[];
  rig: RobloxRig;
};

export function normalizeRigKind(value: unknown, fallback: RigKind = "humanoid"): RigKind {
  if (value === "quadruped") return "quadruped";
  if (value === "humanoid") return "humanoid";
  return fallback;
}

export function normalizeRigDetail(value: unknown): MeshDetail {
  return typeof value === "string" && (MESH_DETAILS as readonly string[]).includes(value)
    ? value as MeshDetail
    : "Balanced";
}

/**
 * Builds the exact rig payload and writes both local files. Studio insertion is performed by the
 * caller so this function cannot claim a place was changed when no Studio call happened.
 */
export function runAiRigTool(input: { prompt: unknown; kind?: unknown; detail?: unknown }): AiRigToolResult {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw new Error("Describe the character or creature you want to rig.");
  if (prompt.length > 800) throw new Error("The rig prompt must be 800 characters or shorter.");

  const detail = normalizeRigDetail(input.detail);
  const built = buildRobloxSculpt({ prompt, detail });
  // With no explicit kind, let the sculptor's body plan choose; a dragon should not default to a
  // humanoid rig just because the model omitted an optional argument.
  const kind = normalizeRigKind(input.kind, built.studio.category === "Creature" ? "quadruped" : "humanoid");
  const incompatible = rigCompatibility(kind, built.studio.category, built.studio.insertAs, built.plan.labels);
  if (incompatible) throw new Error(incompatible);

  const rig = buildRobloxRig(built.studio, kind);
  const code = buildStudioRigCode(rig, prompt);
  const output = writeMeshOutput({
    glb: built.glb,
    prompt,
    directory: path.join(app.getPath("downloads"), "StudioForge AI", "Rigs"),
    studioCode: code,
  });
  if (!output.scriptPath) throw new Error("The rig Luau file was not written.");

  return {
    kind,
    path: output.glbPath,
    scriptPath: output.scriptPath,
    code,
    parts: rig.parts.length,
    joints: rig.joints.length,
    triangles: rig.triangles,
    vertices: built.studio.vertices,
    subject: rig.parts.length ? `${built.studio.subject} (${rig.parts.length} rig parts)` : built.studio.subject,
    category: built.studio.category,
    notes: rig.notes,
    rig,
  };
}

export function aiRigToolResultText(prompt: string, result: AiRigToolResult): string {
  return [
    `Built and inserted a ${result.kind} rig for: ${prompt}`,
    `Rig: ${result.parts} segmented MeshParts with per-part materials, ${result.joints} Motor6D joints, ${result.triangles.toLocaleString()} triangles.`,
    `Controller: ${result.kind === "humanoid" ? "Humanoid + Animator (R6-style part names)" : "AnimationController + Animator"}.`,
    `Materials: ${[...new Set(result.rig.parts.map((part) => part.material))].join(", ")}.`,
    "Animation: a client-side StudioForgePreview script gives the rig a procedural idle and walk cycle. It is live Motor6D motion, not an uploaded animation asset; set DisablePreviewAnimation on the model to turn it off.",
    `Saved unrigged reference GLB: ${result.path}`,
    `Saved rig builder: ${result.scriptPath}`,
    "The rig is segmented at anatomical pivots, not one rigid skinned MeshPart. The root starts anchored; unanchor it to use physics. The GLB is the visual reference and the .luau recreates the jointed version. Run a playtest to see the client preview in motion.",
    ...result.notes,
  ].join("\n");
}
