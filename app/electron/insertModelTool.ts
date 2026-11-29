import fs from "node:fs";
import path from "node:path";
import { resolveAiAssetPath } from "./aiFileAccess";
import { MESH_IMPORT_MAX_TRIANGLES, buildMeshImportCode, countGlbTriangles, readGlbMesh, type MeshImportPlacement } from "./meshImport";
import { decodeImage, simplifyGlbToBudget } from "./meshTexture";

/** The app tool that puts a saved .glb into the open place without an upload. */
export const AI_INSERT_TOOL_NAME = "insert_3d_model";

export const AI_INSERT_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_INSERT_TOOL_NAME,
    description:
      "Import a saved .glb into the connected Roblox Studio place as a real MeshPart, without uploading anything and without the 3D Importer. It reads the model's own triangles and colours on this PC, rebuilds them with EditableMesh + CreateMeshPartAsync inside Studio, and parents the finished Model to Workspace.GeneratedMeshes. Before calling it, inspect the place and decide the model's size, base position and facing direction; pass them so it lands where the game needs it, not in a default grid. If you omit position, Studio looks for clear ground near the current view. It needs an open place in Edit mode.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Absolute path of the .glb to import, usually the path reported by generate_3d_model.",
        },
        name: {
          type: "string",
          description: "Name for the imported Model in Studio, for example \"Rusted Axe\". Defaults to the file name.",
        },
        size: {
          type: "number",
          description: "Largest side of the finished model in studs, 2 to 64. Default 8. Choose this from nearby objects and the player, not from the file.",
        },
        position: {
          type: "array",
          items: { type: "number" },
          minItems: 3,
          maxItems: 3,
          description: "Bottom-centre of the model in world studs, [x, y, z]. The mesh sits on this point, so a ground placement is the ground's Y. Pick an open, reachable spot after inspecting the place.",
        },
        rotation: {
          type: "number",
          description: "Yaw in degrees, 0 faces positive Z. Turn the front toward the play area, camera or approach direction. Default 0.",
        },
      },
      required: ["path"],
    },
  },
};

export type InsertModelResult = {
  code: string;
  path: string;
  name: string;
  bytes: number;
  triangles: number;
  vertices: number;
  colourSource: string;
  simplified: boolean;
  warnings: string[];
  /** The planned base point, or null when Studio chose a clear spot. */
  position: [number, number, number] | null;
  rotation: number;
};

const MAX_GLB_BYTES = 64 * 1024 * 1024;

/** Reads the bottom-centre point an inspecting model chose for the asset. */
function readPosition(value: unknown): [number, number, number] | null {
  if (value === undefined || value === null) return null;
  const list = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? [(value as { x?: unknown }).x, (value as { y?: unknown }).y, (value as { z?: unknown }).z]
      : null;
  if (!list || list.length !== 3) {
    throw new Error("position must be [x, y, z] in world studs. Omit it to let Studio find clear ground.");
  }
  const point = list.map((entry) => typeof entry === "number" ? entry : Number.NaN);
  if (point.some((entry) => !Number.isFinite(entry))) {
    throw new Error("position needs three finite numbers: [x, y, z] in world studs.");
  }
  if (point.some((entry) => Math.abs(entry) > 100_000)) {
    throw new Error("That position is outside the place. Use world coordinates within 100,000 studs.");
  }
  return [point[0], point[1], point[2]];
}

function readRotation(value: unknown): number {
  if (value === undefined || value === null) return 0;
  const degrees = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(degrees)) throw new Error("rotation must be a finite number of degrees.");
  return ((degrees % 360) + 360) % 360;
}

/**
 * Reads the saved model and returns the exact Luau main.ts runs in Studio. Doing the file work
 * here, before the write is approved, means a bad path fails as a normal tool error instead of
 * looking like a Studio write that may have partially applied.
 */
export async function runInsertModelTool(
  input: { path: unknown; name?: unknown; size?: unknown; position?: unknown; rotation?: unknown },
): Promise<InsertModelResult> {
  const raw = typeof input.path === "string" ? input.path.trim().replace(/^"|"$/g, "") : "";
  if (!raw) throw new Error("No .glb path was given. Pass the path that generate_3d_model reported.");
  const file = resolveAiAssetPath(raw);
  if (!/\.glb$/i.test(file)) throw new Error(`"${raw}" is not a .glb file. Only binary glTF models can be imported.`);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(file);
  } catch {
    throw new Error(`There is no file at ${file}. Use the exact path generate_3d_model reported.`);
  }
  if (!stats.isFile() || stats.size === 0) throw new Error(`${file} is empty.`);
  if (stats.size > MAX_GLB_BYTES) throw new Error("That model is larger than 64 MB and cannot be sent to Studio.");

  const original = fs.readFileSync(file);
  if (original.length < 20 || original.readUInt32LE(0) !== 0x46546c67) {
    throw new Error(`${path.basename(file)} is not a binary glTF model.`);
  }

  const size = typeof input.size === "number" && Number.isFinite(input.size)
    ? Math.min(64, Math.max(2, input.size))
    : 8;
  const plannedPosition = readPosition(input.position);
  const rotation = readRotation(input.rotation);
  const placement: MeshImportPlacement | undefined = plannedPosition
    ? { position: plannedPosition, rotation }
    : undefined;
  // Studio rejects a MeshPart above 20,000 triangles, so dense models are decimated first.
  let glb: Buffer = original;
  let simplified = false;
  if (countGlbTriangles(glb) > MESH_IMPORT_MAX_TRIANGLES) {
    const reduced = await simplifyGlbToBudget(glb, MESH_IMPORT_MAX_TRIANGLES);
    if (reduced !== glb) {
      glb = reduced;
      simplified = true;
    }
  }

  const mesh = await readGlbMesh(glb, {
    maxStuds: size,
    decode: (bytes) => decodeImage(bytes, 1024),
  });
  const fallback = typeof input.name === "string" ? input.name.trim() : "";
  const name = fallback || path.basename(file, path.extname(file));
  const warnings = [...mesh.warnings];
  if (simplified) warnings.push("The model was reduced to 20,000 triangles so Studio would accept it.");

  return {
    code: buildMeshImportCode(mesh, { name, prompt: name, ...(placement ? { placement } : {}) }),
    path: file,
    name,
    bytes: glb.length,
    triangles: mesh.triangles,
    vertices: mesh.vertices,
    colourSource: mesh.colourSource,
    simplified,
    warnings,
    position: plannedPosition,
    rotation,
  };
}

export function insertModelResultText(result: InsertModelResult): string {
  const lines = [
    `Imported ${path.basename(result.path)} into Roblox Studio as a real MeshPart.`,
    `${result.triangles.toLocaleString()} triangles, ${result.vertices.toLocaleString()} vertices, colours from ${result.colourSource === "texture" ? "the model's texture" : result.colourSource === "vertex" ? "the model's vertex colours" : "its material"}.`,
    result.position
      ? `Placed with its base at (${result.position.map((value) => value.toFixed(1)).join(", ")}) and yaw ${result.rotation.toFixed(1)}°.`
      : "Studio placed it on clear ground near the current view. Move it if the intended spot was occupied.",
    "No upload and no asset id were needed. The model is a live MeshPart, so it can be moved, scaled, scripted or rigged like any other part.",
  ];
  if (result.warnings.length) lines.push(`Notes: ${result.warnings.join(" ")}`);
  return lines.join("\n");
}
