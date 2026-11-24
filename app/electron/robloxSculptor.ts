/**
 * The Roblox sculptor: the local, offline text-to-mesh engine.
 *
 * It follows the same broad stages as the leading hosted text-to-3D services, but every
 * stage runs on this computer and the result is shaped for Roblox from the start:
 *
 *   1. understand the prompt and plan a shape          (sculptPlan.ts)
 *   2. sample an implicit distance field               (sculptField.ts)
 *   3. dual-contour a quad surface inside Roblox's 20k triangle budget
 *   4. bake Roblox-sized vertex colours and a material
 *   5. emit a GLB for the viewport and an indexed payload for EditableMesh
 *
 * Nothing is uploaded, and no key is needed. The output is always a welded mesh with real
 * topology, never a folder of Parts.
 */
import {
  buildSculptPlan,
  type PaintPattern,
  type SculptDetail,
  type SculptMaterial,
  type SculptPlan,
} from "./sculptPlan";
import {
  buildField,
  countSurfaceEdges,
  extractSurface,
  type FieldPart,
  type FieldSkin,
  type SculptSurface,
  type Vec3,
} from "./sculptField";

export type RobloxSculptOptions = {
  prompt: string;
  detail: SculptDetail;
};

/** Attachment points the Studio script needs when the mesh becomes a Tool or Accessory. */
export type SculptAttachment = { name: string; position: Vec3 };

/** The indexed mesh sent to Studio. Positions are studs, faces are quads. */
export type RobloxStudioMesh = {
  subject: string;
  category: string;
  insertAs: "tool" | "accessory" | "model";
  /** Average colour, as 0..255, for MeshPart.Color. */
  color: [number, number, number];
  /** Number of authored shape sections in the plan. */
  parts: number;
  /** The Roblox material enum this mesh should use. */
  material: string;
  /** Roblox material for each authored sculpt section, in plan-part order. */
  partMaterials?: string[];
  /** Authored sculpt section index for each mesh vertex, for per-part material selection. */
  vertexParts?: number[];
  size: { x: number; y: number; z: number };
  vertices: number;
  quads: number;
  triangles: number;
  positions: number[];
  /** Four vertex indices per quad. */
  faces: number[];
  /** RGB per face corner, 0..255; always four corners per quad. */
  cornerColors: number[];
  attachments: SculptAttachment[];
  notes: string[];
};

export type RobloxSculptStats = {
  subject: string;
  category: string;
  insertAs: "tool" | "accessory" | "model";
  palette: string;
  parts: number;
  triangles: number;
  quads: number;
  vertices: number;
  bytes: number;
  studs: { x: number; y: number; z: number };
  resolution: number;
  materials: Array<{ material: SculptMaterial; parts: number }>;
  notes: string[];
};

export type RobloxSculpt = {
  glb: Buffer;
  plan: SculptPlan;
  studio: RobloxStudioMesh;
  stats: RobloxSculptStats;
};

const MAX_TRIANGLES = 20_000;

/** Quads per detail level. Roblox counts triangles, so a quad costs two. */
const QUAD_BUDGET: Record<SculptDetail, number> = {
  "Game-ready": 3_600,
  Balanced: 8_200,
  Detailed: 9_800,
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Averages a vertex's colour with its quad neighbours, in place. */
function smoothColours(colors: Float32Array, quads: Uint32Array, iterations: number): void {
  const vertexCount = colors.length / 3;
  const sums = new Float32Array(colors.length);
  const counts = new Uint16Array(vertexCount);
  const copy = new Float32Array(colors.length);
  for (let pass = 0; pass < iterations; pass += 1) {
    sums.fill(0);
    counts.fill(0);
    copy.set(colors);
    for (let at = 0; at < quads.length; at += 4) {
      const ids = [quads[at], quads[at + 1], quads[at + 2], quads[at + 3]];
      for (let i = 0; i < 4; i += 1) {
        const from = ids[i];
        for (let j = 0; j < 4; j += 1) {
          if (i === j) continue;
          const to = ids[j];
          sums[from * 3] += copy[to * 3];
          sums[from * 3 + 1] += copy[to * 3 + 1];
          sums[from * 3 + 2] += copy[to * 3 + 2];
          counts[from] += 1;
        }
      }
    }
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      const count = counts[vertex];
      if (count === 0) continue;
      for (let channel = 0; channel < 3; channel += 1) {
        const own = copy[vertex * 3 + channel];
        const average = sums[vertex * 3 + channel] / count;
        colors[vertex * 3 + channel] = own * 0.62 + average * 0.38;
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Colour bake.                                                        */
/* ------------------------------------------------------------------ */

const shade = (color: Vec3, factor: number): Vec3 => [
  clamp(color[0] * factor, 0, 1),
  clamp(color[1] * factor, 0, 1),
  clamp(color[2] * factor, 0, 1),
];

/** A cheap cavity term from the distance field: concave areas sit in their own shadow. */
function cavity(field: ReturnType<typeof buildField>, p: Vec3, n: Vec3): number {
  const at = field.min;
  const sizeX = (field.nx - 1) * field.cell;
  const sizeY = (field.ny - 1) * field.cell;
  const sizeZ = (field.nz - 1) * field.cell;
  if (p[0] < at[0] + 0.02 || p[0] > at[0] + sizeX - 0.02 || p[1] < at[1] + 0.02 || p[1] > at[1] + sizeY - 0.02 || p[2] < at[2] + 0.02 || p[2] > at[2] + sizeZ - 0.02) return 0;
  const sample = (x: number, y: number, z: number) => {
    const fx = (x - field.min[0]) / field.cell;
    const fy = (y - field.min[1]) / field.cell;
    const fz = (z - field.min[2]) / field.cell;
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    const tx = fx - i, ty = fy - j, tz = fz - k;
    const at3 = (a: number, b: number, c: number) => field.values[clamp(a, 0, field.nx - 1) + field.nx * (clamp(b, 0, field.ny - 1) + field.ny * clamp(c, 0, field.nz - 1))];
    const lerp = (m: number, q: number, t: number) => m + (q - m) * t;
    return lerp(
      lerp(lerp(at3(i, j, k), at3(i + 1, j, k), tx), lerp(at3(i, j + 1, k), at3(i + 1, j + 1, k), tx), ty),
      lerp(lerp(at3(i, j, k + 1), at3(i + 1, j, k + 1), tx), lerp(at3(i, j + 1, k + 1), at3(i + 1, j + 1, k + 1), tx), ty),
      tz,
    );
  };
  const step = 0.16;
  const outside = sample(p[0] + n[0] * step, p[1] + n[1] * step, p[2] + n[2] * step);
  return clamp((0 - outside) / step, 0, 1) * 0.5;
}

/* ------------------------------------------------------------------ */
/* Budget-driven surface extraction.                                   */
/* ------------------------------------------------------------------ */

type SurfaceResult = { surface: SculptSurface; field: ReturnType<typeof buildField>; resolution: number };

/**
 * Picks the grid resolution from a cheap coarse probe of the surface area, then keeps
 * reducing it until the quad count fits the Roblox budget. A sculpt never leaves this
 * function above the 20k triangle limit, and it never silently drops a piece of the model.
 */
function sculptSurface(parts: FieldPart[], skins: FieldSkin[], detail: SculptDetail): SurfaceResult {
  const targetQuads = QUAD_BUDGET[detail];
  const coarse = buildField(parts, { resolution: 32 });
  const edges = countSurfaceEdges(coarse);
  // quads ≈ edges at the same resolution, so this inverts the area relationship directly.
  let resolution = clamp(Math.round(32 * Math.sqrt(targetQuads / Math.max(160, edges))), 24, 144);

  // Build at the chosen resolution first. The probe is only an estimate; returning it would
  // silently cap every model at 32 cells and make the detail levels meaningless.
  let field = buildField(parts, { resolution, skins });
  let surface = extractSurface(field, parts);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (surface.quadCount <= targetQuads * 1.3 && surface.triangleCount <= MAX_TRIANGLES - 200) break;
    const ratio = Math.sqrt(targetQuads / Math.max(1, surface.quadCount));
    resolution = Math.max(20, Math.round(resolution * Math.min(0.92, ratio)));
    field = buildField(parts, { resolution, skins });
    surface = extractSurface(field, parts);
  }
  if (surface.quadCount === 0) {
    throw new Error("The sculptor could not close a surface for this prompt. Try a simpler shape or a higher detail level.");
  }
  if (surface.triangleCount > MAX_TRIANGLES) {
    throw new Error("The generated surface is above Roblox's 20,000 triangle limit. Try Game-ready detail.");
  }
  return { surface, field, resolution };
}

/* ------------------------------------------------------------------ */
/* Roblox presentation.                                                */
/* ------------------------------------------------------------------ */

const ROBLOX_MATERIAL: Record<SculptMaterial, string> = {
  plastic: "SmoothPlastic",
  metal: "Metal",
  gold: "Metal",
  wood: "WoodPlanks",
  stone: "Slate",
  glass: "Glass",
  neon: "Neon",
  fabric: "Fabric",
  skin: "SmoothPlastic",
  fur: "Fabric",
  leaf: "Grass",
  gem: "Glass",
  ice: "Ice",
  water: "Water",
  food: "SmoothPlastic",
  bone: "Marble",
};

/** The material most of the surface area belongs to, so a metal sword reads as metal. */
function dominantMaterial(plan: SculptPlan): string {
  const counts = new Map<SculptMaterial, number>();
  for (const skin of plan.skins) counts.set(skin.material, (counts.get(skin.material) ?? 0) + 1);
  let best: SculptMaterial = "plastic";
  let bestCount = -1;
  for (const [material, count] of counts) {
    if (count > bestCount) { best = material; bestCount = count; }
  }
  return ROBLOX_MATERIAL[best];
}

function attachmentsFor(insertAs: RobloxStudioMesh["insertAs"], size: RobloxStudioMesh["size"]): SculptAttachment[] {
  if (insertAs === "tool") return [{ name: "Grip", position: [0, -size.y * 0.36, 0] }];
  if (insertAs === "accessory") return [{ name: "HatAttachment", position: [0, size.y * 0.45, 0] }];
  return [];
}

/* ------------------------------------------------------------------ */
/* GLB writer.                                                         */
/* ------------------------------------------------------------------ */

function pad4(buffer: Buffer): Buffer {
  const remainder = buffer.length % 4;
  return remainder === 0 ? buffer : Buffer.concat([buffer, Buffer.alloc(4 - remainder)]);
}

/**
 * A compact binary glTF: one primitive, one material, per-vertex colours from COLOR_0.
 * Colours are Uint8 so the file stays small enough to preview instantly.
 */
function encodeGlb(
  positions: Float32Array,
  normals: Float32Array,
  colors: Uint8Array,
  indices: Uint32Array,
  name: string,
  extras: Record<string, unknown>,
  metallic: number,
): Buffer {
  const positionBytes = pad4(Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength));
  const normalBytes = pad4(Buffer.from(normals.buffer, normals.byteOffset, normals.byteLength));
  const colorBytes = pad4(Buffer.from(colors.buffer, colors.byteOffset, colors.byteLength));
  const indexBytes = pad4(Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength));
  const bin = Buffer.concat([positionBytes, normalBytes, colorBytes, indexBytes]);

  const positionOffset = 0;
  const normalOffset = positionBytes.length;
  const colorOffset = normalOffset + normalBytes.length;
  const indexOffset = colorOffset + colorBytes.length;

  let min: Vec3 = [Infinity, Infinity, Infinity];
  let max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < positions.length; at += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[at + axis]);
      max[axis] = Math.max(max[axis], positions[at + axis]);
    }
  }
  const vertexCount = positions.length / 3;
  const json = {
    asset: { version: "2.0", generator: "StudioForge Roblox Sculptor" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0, mode: 4 }] }],
    materials: [{
      name: "StudioForge sculpt",
      pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: metallic, roughnessFactor: 0.78 },
      doubleSided: false,
    }],
    accessors: [
      { bufferView: 0, byteOffset: 0, componentType: 5126, count: vertexCount, type: "VEC3", min, max },
      { bufferView: 1, byteOffset: 0, componentType: 5126, count: vertexCount, type: "VEC3" },
      { bufferView: 2, byteOffset: 0, componentType: 5121, normalized: true, count: vertexCount, type: "VEC4" },
      { bufferView: 3, byteOffset: 0, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: positionOffset, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: normalOffset, byteLength: normals.byteLength, target: 34962 },
      { buffer: 0, byteOffset: colorOffset, byteLength: colors.byteLength, target: 34962 },
      { buffer: 0, byteOffset: indexOffset, byteLength: indices.byteLength, target: 34963 },
    ],
    buffers: [{ byteLength: bin.length }],
    extras,
  };
  // JSON chunks are padded with spaces (not zeroes), per the glTF specification.
  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPadding = (4 - (jsonBytes.length % 4)) % 4;
  const paddedJson = Buffer.concat([jsonBytes, Buffer.alloc(jsonPadding, 0x20)]);

  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + paddedJson.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(paddedJson.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, paddedJson, binHeader, bin]);
}

/* ------------------------------------------------------------------ */
/* Pipeline.                                                           */
/* ------------------------------------------------------------------ */

/**
 * Builds the complete sculpt. Pure and synchronous, so the tests can run it directly and the
 * IPC layer can report progress between stages without any hidden state.
 */
export function buildRobloxSculpt(options: RobloxSculptOptions): RobloxSculpt {
  const plan = buildSculptPlan(options.prompt, options.detail);
  const skins: FieldSkin[] = plan.skins.map((skin) => ({
    color: skin.color,
    paint: skin.paint,
    paintStrength: skin.paintStrength,
    emissive: skin.material === "neon",
  }));
  const { surface, field, resolution } = sculptSurface(plan.parts, skins, options.detail);

  // Seat the extracted surface on the ground and centre it. A uniform scale keeps normals valid.
  const raw = surface.positions;
  let low: Vec3 = [Infinity, Infinity, Infinity];
  let high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < raw.length; at += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis], raw[at + axis]);
      high[axis] = Math.max(high[axis], raw[at + axis]);
    }
  }
  const sourceHeight = Math.max(0.001, high[1] - low[1]);
  const factor = plan.targetHeight / sourceHeight;
  const offsetX = -(low[0] + high[0]) * 0.5 * factor;
  const offsetZ = -(low[2] + high[2]) * 0.5 * factor;
  const offsetY = -low[1] * factor;

  const vertexCount = raw.length / 3;
  const positions = new Float32Array(raw.length);
  for (let at = 0; at < raw.length; at += 3) {
    positions[at] = Math.round((raw[at] * factor + offsetX) * 1000) / 1000;
    positions[at + 1] = Math.round((raw[at + 1] * factor + offsetY) * 1000) / 1000;
    positions[at + 2] = Math.round((raw[at + 2] * factor + offsetZ) * 1000) / 1000;
  }
  const size = { x: (high[0] - low[0]) * factor, y: plan.targetHeight, z: (high[2] - low[2]) * factor };

  // The field already blended the section colours with the geometry, so this pass only
  // adds a little ambient occlusion and one final softening across the quad edges.
  const floatColours = new Float32Array(vertexCount * 3);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const p: Vec3 = [positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]];
    const n: Vec3 = [surface.normals[vertex * 3], surface.normals[vertex * 3 + 1], surface.normals[vertex * 3 + 2]];
    const occlusion = cavity(field, p, n);
    const colour = shade([surface.vertexColors[vertex * 3], surface.vertexColors[vertex * 3 + 1], surface.vertexColors[vertex * 3 + 2]], 1 - occlusion * 0.4);
    floatColours[vertex * 3] = colour[0];
    floatColours[vertex * 3 + 1] = colour[1];
    floatColours[vertex * 3 + 2] = colour[2];
  }
  smoothColours(floatColours, surface.quads, 1);

  // COLOR_0 is RGBA. Four bytes per vertex keeps every vertex attribute 4-byte aligned, as
  // glTF requires, and is what importers and the preview rasteriser expect.
  const colors = new Uint8Array(vertexCount * 4);
  const colourSums: Vec3 = [0, 0, 0];
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const r = clamp(floatColours[vertex * 3], 0, 1);
    const g = clamp(floatColours[vertex * 3 + 1], 0, 1);
    const b = clamp(floatColours[vertex * 3 + 2], 0, 1);
    colors[vertex * 4] = Math.round(r * 255);
    colors[vertex * 4 + 1] = Math.round(g * 255);
    colors[vertex * 4 + 2] = Math.round(b * 255);
    colors[vertex * 4 + 3] = 255;
    colourSums[0] += r;
    colourSums[1] += g;
    colourSums[2] += b;
  }

  // Triangles for the GLB: two per quad, sharing the quad's four vertices.
  const triangles = new Uint32Array(surface.quadCount * 6);
  for (let quad = 0; quad < surface.quadCount; quad += 1) {
    const a = surface.quads[quad * 4];
    const b = surface.quads[quad * 4 + 1];
    const c = surface.quads[quad * 4 + 2];
    const d = surface.quads[quad * 4 + 3];
    triangles[quad * 6] = a;
    triangles[quad * 6 + 1] = b;
    triangles[quad * 6 + 2] = c;
    triangles[quad * 6 + 3] = a;
    triangles[quad * 6 + 4] = c;
    triangles[quad * 6 + 5] = d;
  }

  const cornerColors: number[] = [];
  for (let quad = 0; quad < surface.quadCount; quad += 1) {
    for (let corner = 0; corner < 4; corner += 1) {
      const vertex = surface.quads[quad * 4 + corner];
      // colors is RGBA, so a vertex starts every four bytes. Using three here would
      // silently paint the Studio mesh from a neighbouring vertex.
      cornerColors.push(colors[vertex * 4], colors[vertex * 4 + 1], colors[vertex * 4 + 2]);
    }
  }

  const average: [number, number, number] = [
    Math.round((colourSums[0] / Math.max(1, vertexCount)) * 255),
    Math.round((colourSums[1] / Math.max(1, vertexCount)) * 255),
    Math.round((colourSums[2] / Math.max(1, vertexCount)) * 255),
  ];

  const studio: RobloxStudioMesh = {
    subject: plan.subject,
    category: plan.category,
    insertAs: plan.insertAs,
    color: average,
    parts: plan.parts.length,
    material: dominantMaterial(plan),
    partMaterials: plan.skins.map((skin) => ROBLOX_MATERIAL[skin.material]),
    vertexParts: Array.from(surface.vertexPart),
    size: { x: Math.round(size.x * 1000) / 1000, y: Math.round(size.y * 1000) / 1000, z: Math.round(size.z * 1000) / 1000 },
    vertices: vertexCount,
    quads: surface.quadCount,
    triangles: surface.triangleCount,
    positions: Array.from(positions, (value) => Math.round(value * 1000) / 1000),
    faces: Array.from(surface.quads),
    cornerColors,
    attachments: attachmentsFor(plan.insertAs, {
      x: Math.round(size.x * 1000) / 1000,
      y: Math.round(size.y * 1000) / 1000,
      z: Math.round(size.z * 1000) / 1000,
    }),
    notes: plan.notes,
  };

  const metallic = plan.materials.some((entry) => entry.material === "metal" || entry.material === "gold") ? 0.35 : 0.02;
  const glb = encodeGlb(
    positions,
    surface.normals,
    colors,
    triangles,
    plan.subject,
    {
      StudioForge: {
        subject: plan.subject,
        category: plan.category,
        insertAs: plan.insertAs,
        palette: plan.paletteName,
        triangles: surface.triangleCount,
        quads: surface.quadCount,
        studs: studio.size,
        resolution,
      },
    },
    metallic,
  );

  return {
    glb,
    plan,
    studio,
    stats: {
      subject: plan.subject,
      category: plan.category,
      insertAs: plan.insertAs,
      palette: plan.paletteName,
      parts: plan.parts.length,
      triangles: surface.triangleCount,
      quads: surface.quadCount,
      vertices: vertexCount,
      bytes: glb.length,
      studs: studio.size,
      resolution,
      materials: plan.materials.map((entry) => ({ material: entry.material, parts: entry.parts })),
      notes: plan.notes,
    },
  };
}
