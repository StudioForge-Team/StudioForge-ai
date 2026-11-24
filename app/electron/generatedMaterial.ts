/**
 * A surface material invented for one build.
 *
 * The old baker picked a family from a fixed list (wood, rock, metal, cloth…) and stamped that
 * family's courses, planks or weave onto every model. A prompt that did not name a material still
 * got one of those stock looks, and repeated builds of the same prompt repeated it exactly.
 *
 * This module derives a continuous material from the build seed: its frequency, direction, domain
 * warp, plate/vein/weave mix, palette and PBR response are all generated. The result is sampled in
 * world space, so it follows the geometry through the box unwrap and no two builds share the same
 * surface, even when their shape plans are the same.
 */

export type GeneratedMaterial = {
  /** Stable id for notes and tests; not a stock material name. */
  id: string;
  seed: number;
  shadow: [number, number, number];
  light: [number, number, number];
  roughness: number;
  metalness: number;
  slope: number;
  occlusion: number;
  porosity: number;
  normalScale: number;
  grain: number;
  albedoRange: number;
  repeat: number;
  swapAxes: boolean;
  patternDepth: number;
  /** Cycles per model unit, always anisotropic enough to have a direction of its own. */
  frequency: [number, number, number];
  /** How far the broad noise bends the bands and plates. */
  warp: number;
  phase: number;
  /** Continuous weights, never a named family. */
  flow: number;
  plate: number;
  vein: number;
  weave: number;
  cloud: number;
  contrast: number;
  relief: number;
  /** Size of a plate cell in model units. */
  cell: number;
  micro: number;
};

const TAU = Math.PI * 2;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** Tiny deterministic hash; every number in a material comes from one of these. */
function hash(a: number, b = 0, c = 0): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function seedFromPrompt(prompt: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < prompt.length; index += 1) {
    value ^= prompt.charCodeAt(index);
    value = Math.imul(value, 0x01000193) >>> 0;
  }
  return value >>> 0;
}

function random(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 3D value noise, in space rather than on the unwrap. */
function texelNoise(x: number, y: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const tx = x - xi, ty = y - yi, tz = z - zi;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const sz = tz * tz * (3 - 2 * tz);
  const corner = (dx: number, dy: number, dz: number): number =>
    texelNoise(xi + dx + (zi + dz) * 7919, yi + dy + (zi + dz) * 104729);
  const c00 = corner(0, 0, 0) * (1 - sx) + corner(1, 0, 0) * sx;
  const c10 = corner(0, 1, 0) * (1 - sx) + corner(1, 1, 0) * sx;
  const c01 = corner(0, 0, 1) * (1 - sx) + corner(0, 1, 1) * sx;
  const c11 = corner(0, 1, 1) * (1 - sx) + corner(1, 1, 1) * sx;
  return (c00 * (1 - sy) + c10 * sy) * (1 - sz) + (c01 * (1 - sy) + c11 * sy) * sz;
}

/**
 * Builds the material for one prompt and seed. `variant` gives each surface code a slightly
 * different phase and frequency so parts do not look stamped from one texture, while keeping the
 * model's palette and overall character coherent.
 */
export function generateMaterial(prompt: string, seed?: number, variant = 0): GeneratedMaterial {
  const baseSeed = seed === undefined || !Number.isFinite(seed)
    ? seedFromPrompt(prompt)
    : Math.abs(Math.trunc(seed)) >>> 0;
  const materialSeed = (baseSeed ^ Math.imul(variant + 1, 0x9e3779b9)) >>> 0;
  const rng = random(materialSeed);
  const between = (low: number, high: number): number => low + rng() * (high - low);

  // The map multiplies the plan's own colours, so the palette stays near white; its job is to
  // give the generated material a temperature and a readable range, not to repaint the model.
  const warmth = rng();
  const cool = warmth < 0.34;
  const warm = warmth > 0.7;
  const shadow: [number, number, number] = [
    between(0.76, 0.9) + (warm ? 0.05 : 0) - (cool ? 0.02 : 0),
    between(0.76, 0.9) + (warm ? 0.01 : 0),
    between(0.78, 0.92) + (cool ? 0.05 : 0) - (warm ? 0.04 : 0),
  ];
  const light: [number, number, number] = [
    between(0.98, 1.03),
    between(0.98, 1.03),
    between(0.98, 1.03),
  ];

  // One dominant direction with a different frequency along it: that is what makes a generated
  // surface read as brushed, fibrous or grained without naming any of those materials.
  const anisotropy = between(0.22, 0.55);
  const frequency: [number, number, number] = [
    between(3.2, 8.5),
    between(3.2, 8.5),
    between(3.2, 8.5),
  ];
  const axis = Math.floor(rng() * 3);
  frequency[axis] *= anisotropy;

  const flow = between(0.2, 0.7);
  // Plate cells are one layer of the material, never its whole identity. The old range could
  // stamp a hard rectangular course across every face and read as a stock brick or stone tile.
  // Broad flow, veins and cloud carry the surface now; plate edges are deliberately softer.
  const plate = between(0.01, 0.16);
  const vein = between(0.03, 0.36);
  const weave = between(0.01, 0.18);
  const cloud = between(0.22, 0.58);
  return {
    id: `own-${materialSeed.toString(36)}`,
    seed: materialSeed,
    shadow,
    light,
    roughness: between(0.3, 0.9),
    metalness: rng() < 0.32 ? between(0.28, 0.62) : between(0.01, 0.2),
    slope: between(0.65, 2.2),
    occlusion: between(0.28, 0.62),
    porosity: between(0.02, 0.18),
    normalScale: between(0.45, 1.2),
    grain: between(0.035, 0.09),
    albedoRange: between(0.16, 0.34),
    repeat: Math.max(1, Math.round(between(2, 5))),
    swapAxes: rng() < 0.18,
    patternDepth: between(0.5, 0.9),
    frequency,
    warp: between(0.12, 0.58),
    phase: between(0, TAU),
    flow,
    plate,
    vein,
    weave,
    cloud,
    contrast: between(0.7, 1.25),
    relief: between(0.7, 1.15),
    cell: between(0.055, 0.16),
    micro: between(0.3, 1.4),
  };
}

/** A per-surface-code variation of the model's own material. */
export function materialVariant(base: GeneratedMaterial, code: number): GeneratedMaterial {
  if (code === 0) return base;
  const n = hash(base.seed, code * 7919, 17);
  const m = hash(base.seed, code * 104729, 29);
  const scale = 0.9 + n * 0.22;
  return {
    ...base,
    frequency: [
      base.frequency[0] * (0.88 + n * 0.24),
      base.frequency[1] * (0.88 + m * 0.24),
      base.frequency[2] * (0.88 + (n + m) * 0.12),
    ],
    phase: base.phase + n * TAU,
    flow: clamp01(base.flow * (0.82 + m * 0.36)),
    plate: clamp01(base.plate * scale),
    vein: clamp01(base.vein * (0.8 + n * 0.4)),
    weave: clamp01(base.weave * (0.8 + m * 0.4)),
    cell: base.cell * (0.9 + n * 0.2),
  };
}

type SurfaceAxes = {
  horizontal: boolean;
  u: number;
  v: number;
};

/** In-plane axes for a face, so a top gets the same pattern density as a wall. */
function axesFor(point: [number, number, number], normal?: [number, number, number] | null): SurfaceAxes {
  if (normal) {
    const [nx, ny, nz] = normal;
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    if (ay >= ax && ay >= az) return { horizontal: true, u: point[0], v: point[2] };
    if (ax >= az) return { horizontal: false, u: point[2], v: point[1] };
    return { horizontal: false, u: point[0], v: point[1] };
  }
  return { horizontal: false, u: point[0] + point[2] * 0.4, v: point[1] };
}

/**
 * The generated height/tonal field at one surface point.
 *
 * Four continuous layers — domain-warped bands, plate cells, ridged veins and a fine weave — are
 * mixed by the material's own weights. No branch picks a stock material; the values themselves
 * decide how much of each layer is present.
 */
export function generatedField(
  material: GeneratedMaterial,
  x: number, y: number, z: number,
  normal?: [number, number, number] | null,
): { tone: number; relief: number; crack: number } {
  const point: [number, number, number] = [x, y, z];
  const { horizontal, u, v } = axesFor(point, normal);
  const [fx, fy, fz] = material.frequency;
  const broad = noise3(
    x * fx * 0.62 + material.phase,
    y * fy * 0.62 + material.phase * 0.7,
    z * fz * 0.62 + material.phase * 1.3,
  );
  const detail = noise3(
    x * fx * 1.9 + 7.3,
    y * fy * 1.9 + 2.1,
    z * fz * 1.9 + 9.7,
  );
  const warp = (broad - 0.5) * material.warp * 4.2;

  // Directional bands: warp them so they never read as a printed stripe.
  const flow = 0.5 + 0.5 * Math.sin((u * fx * 0.72 + v * fy * 0.26 + warp) * TAU);
  // Plates/scales: jittered rectangular cells in the face's own plane.
  const cell = Math.max(0.02, material.cell);
  const plateU = u / cell + (broad - 0.5) * 0.8;
  const plateV = v / cell + (detail - 0.5) * 0.8;
  const edgeU = Math.min(plateU - Math.floor(plateU), 1 - (plateU - Math.floor(plateU)));
  const edgeV = Math.min(plateV - Math.floor(plateV), 1 - (plateV - Math.floor(plateV)));
  const plate = smoothstep(0.04, 0.4, Math.min(edgeU, edgeV));
  // Ridged veins: the contour where a smooth field crosses its midpoint.
  const veinField = noise3(x * fx * 1.25 + 11.7, y * fy * 1.25 + 5.3, z * fz * 1.25 + 3.1);
  const vein = Math.pow(1 - Math.abs(veinField * 2 - 1), 2.4);
  // A fine weave, read in the face plane and stretched with the material's own anisotropy.
  const weave = 0.5 + 0.5 * Math.sin((u * fx * 7.5 + (horizontal ? 0 : 0.3)) * TAU)
    * Math.sin((v * fy * 7.5 + 0.7) * TAU);

  const cloud = (broad * 0.68 + detail * 0.32 - 0.5) * 2;
  const bands = (flow - 0.5) * 2;
  const plates = (plate - 0.5) * 2;
  const ridges = (vein - 0.45) * 2;
  const threads = (weave - 0.5) * 2;
  const weight = material.flow + material.plate + material.vein + material.weave + material.cloud;
  const signal = (
    bands * material.flow * 0.34
    + plates * material.plate * 0.16
    + ridges * material.vein * 0.28
    + threads * material.weave * 0.18
    + cloud * material.cloud * 0.42
  ) / Math.max(0.2, weight);
  const tone = clamp01(0.57 + signal * 0.38 * material.contrast);
  const relief = clamp01(0.5 + signal * 0.5 * material.relief + plate * material.plate * 0.1);
  return { tone, relief, crack: clamp01(vein * material.vein) };
}

/** Fine material-specific grit, generated per build rather than selected by material name. */
export function generatedMicro(material: GeneratedMaterial, x: number, y: number, scale: number): number {
  const s = Math.max(1, Math.round(scale));
  const stretch = Math.max(1, Math.round(material.micro * 7));
  const a = texelNoise(Math.floor(x / s), Math.floor(y / (s * stretch)));
  const b = texelNoise(Math.floor(x / (s * 3)), Math.floor(y / (s * 3)));
  const c = texelNoise(Math.floor(x / (s * 7)), Math.floor(y / (s * 2)));
  return 0.5 + (a - 0.5) * 0.48 + (b - 0.5) * 0.34 + (c - 0.5) * 0.18;
}
