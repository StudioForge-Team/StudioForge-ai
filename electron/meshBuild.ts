/** Shared mesh detail types and the triangle count read from a generated GLB. */

export type MeshDetail = "Balanced" | "Game-ready" | "Detailed";
export const MESH_DETAILS: MeshDetail[] = ["Balanced", "Game-ready", "Detailed"];

/** Triangle count from the glTF document, so a generated GLB reports a real number. */
export function glbTriangles(glb: Buffer): number {
  try {
    const jsonLength = glb.readUInt32LE(12);
    const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength)) as {
      accessors?: Array<{ count?: number }>;
      meshes?: Array<{ primitives?: Array<{ attributes?: Record<string, number>; indices?: number }> }>;
    };
    let rows = 0;
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        const index = primitive.indices;
        const count = index !== undefined ? json.accessors?.[index]?.count : json.accessors?.[primitive.attributes?.POSITION ?? -1]?.count;
        if (typeof count === "number" && Number.isFinite(count)) rows += count;
      }
    }
    return Math.round(rows / 3);
  } catch {
    return 0;
  }
}
