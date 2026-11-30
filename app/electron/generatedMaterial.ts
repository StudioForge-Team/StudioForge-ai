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
import { synthesizeMaterial } from "./materialModel";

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
  /** Strength of the fine, texel-scale normal layer on top of the macro relief. */
  microNormal: number;
  /** How strongly exposed convex edges lighten and polish. */
  edgeWear: number;
  /** How strongly recessed creases collect grime and darken. */
  cavityDirt: number;
  /** Independent roughness break-up, so a finish is not one flat scalar. */
  roughnessVariation: number;
  /** Relative size of the micro-normal layer, in texels at the 512 px reference bake. */
  detailScale: number;
  grain: number;
  albedoRange: number;
  /**
   * How much of the relief becomes albedo tone. A normal map carries relief on its own, so a
   * material whose pattern is mostly geometry (masonry courses, panel bevels) can keep its
   * full normal and cavity response while reading calmer in colour.
   */
  toneDepth?: number;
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
  // Direct corner hashes: a per-sample closure allocated millions of functions in a bake.
  // Keep the historical x-interpolation of the z=1 layer (c01/c11) so existing materials do not
  // shift; this is a performance change, not a noise redesign.
  const z0 = zi * 7919;
  const z1 = z0 + 7919;
  const y0 = yi + zi * 104729;
  const y1 = y0 + 104729;
  const c000 = texelNoise(xi + z0, y0);
  const c100 = texelNoise(xi + 1 + z0, y0);
  const c010 = texelNoise(xi + z0, y0 + 1);
  const c110 = texelNoise(xi + 1 + z0, y0 + 1);
  const c001 = texelNoise(xi + z1, y1);
  const c011 = texelNoise(xi + z1, y1 + 1);
  const c111 = texelNoise(xi + 1 + z1, y1 + 1);
  const c00 = c000 + (c100 - c000) * sx;
  const c10 = c010 + (c110 - c010) * sx;
  const c01 = c001 + (c011 - c001) * sx;
  const c11 = c011 + (c111 - c011) * sx;
  const low = c00 + (c10 - c00) * sy;
  const high = c01 + (c11 - c01) * sy;
  return low + (high - low) * sz;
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
  // Plate cells used to reach 0.16 and, after the relief normalisation, stamped hard squares on
  // the chair's back and the dragon's flank. They are now a whisper, present only as a faint
  // unevenness under the cloud and veins.
  const plate = between(0, 0.05);
  const vein = between(0.03, 0.36);
  // Weave used to reach 0.18 at 7.5 cycles per model unit, which the relief normalisation turned
  // into a visible grid of square plates on the chair's back and the dragon's flank. It is now a
  // fine fibre, only strong enough to read on cloth-like builds.
  const weave = between(0, 0.07);
  const cloud = between(0.22, 0.58);
  return {
    id: `own-${materialSeed.toString(36)}`,
    seed: materialSeed,
    shadow,
    light,
    roughness: between(0.3, 0.9),
    metalness: rng() < 0.32 ? between(0.28, 0.62) : between(0.01, 0.2),
    slope: between(1.15, 2.9),
    occlusion: between(0.28, 0.62),
    porosity: between(0.02, 0.18),
    normalScale: between(0.55, 1.35),
    // Modern PBR finish controls, generated per build like every other material property.
    microNormal: between(0.28, 0.68),
    edgeWear: between(0.12, 0.58),
    cavityDirt: between(0.16, 0.58),
    roughnessVariation: between(0.18, 0.52),
    detailScale: between(0.7, 2.2),
    // The first bake's grain sat under a one-texel step, so a 1024 map read almost flat: 52–68%
    // of its texels were within 0.02 of the neutral normal. Wider ranges and a coarser step give
    // the surface a gradient a normal map can actually show.
    grain: between(0.05, 0.115),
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
    microNormal: clamp01(base.microNormal * (0.86 + n * 0.28)),
    edgeWear: clamp01(base.edgeWear * (0.82 + m * 0.36)),
    cavityDirt: clamp01(base.cavityDirt * (0.82 + n * 0.36)),
    roughnessVariation: clamp01(base.roughnessVariation * (0.86 + m * 0.3)),
    detailScale: base.detailScale * (0.86 + n * 0.28),
  };
}

/**
 * What the plan says a surface is made of. `meshMaker` writes these codes into the mesh, so a bake
 * can give a stone well's ring stone and its roof timber instead of one material over the whole prop.
 */
export type SurfaceFamily = "plain" | "wood" | "stone" | "metal" | "cloth" | "leaf" | "roof" | "membrane" | "scale" | "fur" | "lava" | "marble";

/** Index = the surface code written by the planner; 0 is a part the plan did not classify. */
export const SURFACE_FAMILY: SurfaceFamily[] = ["plain", "wood", "stone", "metal", "cloth", "leaf", "roof", "membrane"];

/** The family a surface code asks for, including the separate brushed-metal slot. */
export function familyForSurfaceCode(code: number, promptFamily: SurfaceFamily): SurfaceFamily {
  // A prompt that names a volcanic/heat material describes the whole body, even when the body
  // plan classified its parts as generic stone or rock. This keeps a masonry stencil from
  // turning lava into a grey block wall.
  if (promptFamily === "lava") return "lava";
  // Marble owns the unclassified body and the generic masonry codes; explicit metal/wood
  // fittings on a marble statue keep their own planned finishes.
  if (promptFamily === "marble"
    && (code === 0 || code === 2 || code === 14 || code === 18 || code === 19 || code === 20)) {
    return "marble";
  }
  if (code === 11) return "metal";
  // New compact material classes borrow the closest trained family for the network forward pass.
  // The class correction below then gives them their own PBR response; this keeps the trained
  // weights in use rather than replacing the model with a new unlabeled material table.
  if (code === 12) return "membrane"; // glass
  if (code === 13) return "cloth";    // leather
  if (code === 14) return "stone";    // ceramic
  if (code === 15) return "cloth";    // rubber
  if (code === 16) return "cloth";    // plastic
  if (code === 17) return "plain";    // painted
  if (code === 18) return "stone";    // weathered
  if (code === 19) return "stone";    // concrete
  if (code === 20) return "stone";    // brick
  if (code === 21 || code === 22) return "wood";
  if (code === 23 || code === 24) return "metal";
  return code > 0 && code < SURFACE_FAMILY.length ? SURFACE_FAMILY[code] : promptFamily;
}

/**
 * Class-specific correction applied after the trained material is synthesized. The network gives
 * the family's palette/relief, and these values pin down what makes the named material itself:
 * glass is smooth and dielectric, gold is fully metallic and warm, brick has deep courses. This
 * is a small parameter overlay, not a new pipeline and not a random-noise fallback.
 */
function applySurfaceClass(code: number, material: GeneratedMaterial): GeneratedMaterial {
  const patch = (values: Partial<GeneratedMaterial>, suffix: string): GeneratedMaterial => ({
    ...material,
    ...values,
    id: `${material.id}-${suffix}`,
  });
  switch (code) {
    case 12:
      return patch({
        shadow: [0.78, 0.88, 0.98], light: [1, 1, 1], roughness: 0.08, metalness: 0,
        normalScale: 0.22, microNormal: 0.06, edgeWear: 0.04, cavityDirt: 0.02, roughnessVariation: 0.04, detailScale: 0.6,
        grain: 0.012, albedoRange: 0.05, toneDepth: 0.4, patternDepth: 0.16,
        frequency: [2.2, 2.2, 2.2], flow: 0.04, plate: 0, vein: 0.02, weave: 0, cloud: 0.08,
        porosity: 0.01, occlusion: 0.24, cell: 0.2, micro: 0.2, repeat: 1,
      }, "glass");
    case 13:
      return patch({
        shadow: [0.7, 0.55, 0.42], light: [1, 0.94, 0.86], roughness: 0.55, metalness: 0.01,
        normalScale: 0.7, microNormal: 0.58, edgeWear: 0.22, cavityDirt: 0.4, roughnessVariation: 0.44, detailScale: 1.4,
        grain: 0.07, albedoRange: 0.18, patternDepth: 0.7,
        frequency: [13, 4.6, 13], flow: 0.36, plate: 0, vein: 0.08, weave: 0.06, cloud: 0.26,
        porosity: 0.1, occlusion: 0.5, cell: 0.1, micro: 0.8,
      }, "leather");
    case 14:
      return patch({
        shadow: [0.88, 0.9, 0.94], light: [1, 1, 1], roughness: 0.18, metalness: 0.02,
        normalScale: 0.36, microNormal: 0.2, edgeWear: 0.12, cavityDirt: 0.08, roughnessVariation: 0.1, detailScale: 1.1,
        grain: 0.025, albedoRange: 0.06, patternDepth: 0.25,
        frequency: [4.5, 4.5, 4.5], flow: 0.05, plate: 0, vein: 0.06, weave: 0, cloud: 0.14,
        porosity: 0.02, occlusion: 0.35, cell: 0.15, micro: 0.4,
      }, "ceramic");
    case 15:
      return patch({
        shadow: [0.78, 0.8, 0.82], light: [1, 1, 1], roughness: 0.82, metalness: 0,
        normalScale: 0.5, microNormal: 0.36, edgeWear: 0.05, cavityDirt: 0.24, roughnessVariation: 0.4, detailScale: 1.2,
        grain: 0.045, albedoRange: 0.1, patternDepth: 0.4,
        frequency: [8, 8, 8], flow: 0.08, plate: 0, vein: 0.03, weave: 0.03, cloud: 0.28,
        porosity: 0.06, occlusion: 0.45, cell: 0.12, micro: 0.75,
      }, "rubber");
    case 16:
      return patch({
        shadow: [0.88, 0.9, 0.94], light: [1, 1, 1], roughness: 0.34, metalness: 0.02,
        normalScale: 0.3, microNormal: 0.14, edgeWear: 0.08, cavityDirt: 0.08, roughnessVariation: 0.08, detailScale: 1,
        grain: 0.025, albedoRange: 0.06, patternDepth: 0.25,
        frequency: [5.5, 5.5, 5.5], flow: 0.04, plate: 0, vein: 0.02, weave: 0.01, cloud: 0.1,
        porosity: 0.01, occlusion: 0.3, cell: 0.15, micro: 0.35,
      }, "plastic");
    case 17:
      return patch({
        shadow: [0.9, 0.9, 0.92], light: [1, 1, 1], roughness: 0.56, metalness: 0.02,
        normalScale: 0.26, microNormal: 0.1, edgeWear: 0.12, cavityDirt: 0.14, roughnessVariation: 0.12, detailScale: 1,
        grain: 0.018, albedoRange: 0.05, patternDepth: 0.25,
        flow: 0.04, plate: 0, vein: 0.02, weave: 0, cloud: 0.08, porosity: 0.01,
      }, "painted");
    case 18:
      return patch({
        shadow: [0.66, 0.62, 0.55], light: [1, 0.97, 0.92], roughness: 0.86, metalness: 0.05,
        normalScale: 0.95, microNormal: 0.7, edgeWear: 0.3, cavityDirt: 0.75, roughnessVariation: 0.55, detailScale: 1.6,
        grain: 0.1, albedoRange: 0.24, contrast: 1.2, relief: 1, porosity: 0.2,
        vein: 0.25, plate: 0.14, flow: 0.14, cloud: 0.45,
      }, "weathered");
    case 19:
      return patch({
        shadow: [0.78, 0.79, 0.8], light: [1, 1, 1], roughness: 0.9, metalness: 0.01,
        normalScale: 0.9, microNormal: 0.64, edgeWear: 0.12, cavityDirt: 0.66, roughnessVariation: 0.5, detailScale: 1.8,
        grain: 0.07, albedoRange: 0.18, plate: 0.06, vein: 0.12, cloud: 0.5,
        cell: 0.2, micro: 1, patternDepth: 0.85,
      }, "concrete");
    case 20:
      return patch({
        shadow: [0.78, 0.56, 0.46], light: [1, 0.93, 0.86], roughness: 0.84, metalness: 0.01,
        normalScale: 0.95, microNormal: 0.62, edgeWear: 0.18, cavityDirt: 0.7, roughnessVariation: 0.54, detailScale: 1.7,
        grain: 0.06, albedoRange: 0.25, plate: 0.58, vein: 0.18, flow: 0.18,
        cell: 0.1, micro: 1, patternDepth: 0.9,
      }, "brick");
    case 21:
      return patch({
        shadow: [0.48, 0.32, 0.2], light: [0.86, 0.66, 0.46], roughness: 0.62, metalness: 0.01,
        normalScale: 0.8, microNormal: 0.46, edgeWear: 0.56, cavityDirt: 0.34, roughnessVariation: 0.32, detailScale: 1.25,
        grain: 0.05, albedoRange: 0.18, frequency: [16, 2.3, 16],
      }, "dark-wood");
    case 22:
      return patch({
        shadow: [0.82, 0.75, 0.62], light: [1, 0.98, 0.92], roughness: 0.66, metalness: 0.01,
        normalScale: 0.75, microNormal: 0.42, edgeWear: 0.5, cavityDirt: 0.3, roughnessVariation: 0.3, detailScale: 1.2,
        grain: 0.04, albedoRange: 0.16, frequency: [15, 2.8, 15],
      }, "pale-wood");
    case 23:
      return patch({
        shadow: [0.88, 0.68, 0.25], light: [1, 0.95, 0.68], roughness: 0.2, metalness: 0.98,
        normalScale: 0.4, microNormal: 0.42, edgeWear: 0.66, cavityDirt: 0.08, roughnessVariation: 0.12, detailScale: 2.6,
        grain: 0.02, albedoRange: 0.08, flow: 0.4, plate: 0, vein: 0.03,
        weave: 0, cloud: 0.1, porosity: 0.01,
      }, "gold");
    case 24:
      return patch({
        shadow: [0.5, 0.3, 0.18], light: [0.9, 0.65, 0.42], roughness: 0.86, metalness: 0.22,
        normalScale: 0.9, microNormal: 0.68, edgeWear: 0.2, cavityDirt: 0.74, roughnessVariation: 0.56, detailScale: 1.5,
        grain: 0.1, albedoRange: 0.24, plate: 0.18, vein: 0.25, cloud: 0.45,
        porosity: 0.22,
      }, "rust");
    default:
      return material;
  }
}

type FamilyLook = {
  shadow: [number, number, number];
  light: [number, number, number];
  frequency: [number, number, number];
  flow: number;
  plate: number;
  vein: number;
  weave: number;
  cloud: number;
  slope: number;
  grain: number;
  normalScale: number;
  albedoRange: number;
  contrast: number;
  relief: number;
  metalness: number;
  roughness: number;
  porosity: number;
  occlusion: number;
  toneDepth?: number;
  cell: number;
  micro: number;
  patternDepth: number;
};

/**
 * One look per surface family. These are not stock materials with a name: they are the layer mix and
 * PBR response that the geometry's own code asks for, and every field is jittered per part so two
 * wooden parts of one model are not stamped from the same texel.
 */
const FAMILY_LOOKS: Record<Exclude<SurfaceFamily, "plain">, FamilyLook> = {
  // Grain runs along Y: low frequency along that axis stretches the bands into lengths of timber.
  wood: {
    shadow: [0.42, 0.30, 0.20], light: [0.98, 0.78, 0.55], frequency: [18, 3.2, 18],
    flow: 0.58, plate: 0.03, vein: 0.1, weave: 0.01, cloud: 0.12,
    slope: 1.95, grain: 0.07, normalScale: 0.92, albedoRange: 0.2, contrast: 0.9, relief: 0.9,
    metalness: 0.02, roughness: 0.72, porosity: 0.1, occlusion: 0.34,
    toneDepth: 0.65, cell: 0.12, micro: 0.35, patternDepth: 0.55,
  },
  // Courses and pitting rather than one directional grain.
  stone: {
    shadow: [0.52, 0.53, 0.56], light: [0.94, 0.93, 0.92], frequency: [4.2, 4.6, 4.2],
    flow: 0.1, plate: 0.24, vein: 0.16, weave: 0, cloud: 0.46,
    slope: 1.65, grain: 0.075, normalScale: 1.0, albedoRange: 0.32, contrast: 1.25, relief: 1.0,
    metalness: 0.02, roughness: 0.9, porosity: 0.18, occlusion: 0.4,
    toneDepth: 0.78, cell: 0.075, micro: 1.2, patternDepth: 0.8,
  },
  // Brushed: long fine streaks along Y, almost no relief, and a metal response.
  metal: {
    shadow: [0.42, 0.46, 0.54], light: [0.9, 0.94, 1.0], frequency: [26, 7, 26],
    flow: 0.55, plate: 0.02, vein: 0.04, weave: 0, cloud: 0.22,
    slope: 2.4, grain: 0.075, normalScale: 1.08, albedoRange: 0.2, contrast: 1.0, relief: 1.05,
    metalness: 0.55, roughness: 0.34, porosity: 0.03, occlusion: 0.5,
    cell: 0.12, micro: 0.5, patternDepth: 0.45,
  },
  // A weave is the whole surface here; it stays soft so cloth does not read as carved wood.
  cloth: {
    shadow: [0.48, 0.46, 0.52], light: [0.9, 0.88, 0.94], frequency: [6, 6, 6],
    flow: 0.12, plate: 0, vein: 0.04, weave: 0.62, cloud: 0.30,
    slope: 1.55, grain: 0.075, normalScale: 1.45, albedoRange: 0.18, contrast: 0.92, relief: 1.0,
    metalness: 0.01, roughness: 0.82, porosity: 0.26, occlusion: 0.5,
    cell: 0.09, micro: 0.95, patternDepth: 0.9,
  },
  // Veins carry foliage: a ridged network with real relief between them.
  leaf: {
    shadow: [0.38, 0.55, 0.30], light: [0.85, 0.95, 0.70], frequency: [5.8, 5.8, 5.8],
    flow: 0.22, plate: 0.04, vein: 0.66, weave: 0, cloud: 0.4,
    slope: 2.3, grain: 0.12, normalScale: 1.2, albedoRange: 0.22, contrast: 1.0, relief: 1.05,
    metalness: 0.02, roughness: 0.62, porosity: 0.1, occlusion: 0.4,
    cell: 0.03, micro: 1.1, patternDepth: 0.85,
  },
  // Shingles: plate courses, but weathered rather than tiled.
  roof: {
    shadow: [0.45, 0.35, 0.28], light: [0.85, 0.72, 0.60], frequency: [6.5, 6.5, 6.5],
    flow: 0.16, plate: 0.38, vein: 0.12, weave: 0, cloud: 0.4,
    slope: 2, grain: 0.1, normalScale: 1.1, albedoRange: 0.3, contrast: 1.1, relief: 1.0,
    metalness: 0.04, roughness: 0.86, porosity: 0.14, occlusion: 0.38,
    cell: 0.06, micro: 1, patternDepth: 0.9,
  },
  membrane: {
    shadow: [0.50, 0.58, 0.65], light: [0.95, 1, 1], frequency: [3.5, 3.5, 3.8],
    flow: 0.1, plate: 0.03, vein: 0.45, weave: 0, cloud: 0.5,
    slope: 1.15, grain: 0.08, normalScale: 0.8, albedoRange: 0.18, contrast: 0.9, relief: 1.0,
    metalness: 0.03, roughness: 0.42, porosity: 0.04, occlusion: 0.6,
    cell: 0.11, micro: 0.55, patternDepth: 0.4,
  },
  // Overlapping scales: plate cells with a raised edge, the way a reptile's skin reads.
  scale: {
    shadow: [0.35, 0.50, 0.38], light: [0.80, 0.92, 0.78], frequency: [6.2, 6.2, 6.2],
    flow: 0.18, plate: 0.4, vein: 0.34, weave: 0, cloud: 0.36,
    slope: 2.1, grain: 0.11, normalScale: 1.15, albedoRange: 0.26, contrast: 1.15, relief: 1.0,
    metalness: 0.05, roughness: 0.55, porosity: 0.06, occlusion: 0.45,
    cell: 0.05, micro: 1, patternDepth: 0.95,
  },
  // Fur: soft clumps with no hard edges and a wide tonal range.
  fur: {
    shadow: [0.55, 0.45, 0.38], light: [0.95, 0.85, 0.75], frequency: [10, 4.2, 10],
    flow: 0.52, plate: 0, vein: 0.04, weave: 0.06, cloud: 0.46,
    slope: 1.9, grain: 0.14, normalScale: 1.05, albedoRange: 0.16, contrast: 0.95, relief: 0.85,
    metalness: 0.01, roughness: 0.9, porosity: 0.06, occlusion: 0.55,
    cell: 0.1, micro: 1, patternDepth: 0.6,
  },
  // Heat material: dark basalt with a bright, connected fracture network. The network is
  // deliberately the dominant layer; the baker turns its ridges into orange emission and the
  // albedo stays dark between them so the result reads as cooling lava instead of a lit rock.
  lava: {
    shadow: [0.055, 0.035, 0.03], light: [0.30, 0.10, 0.04], frequency: [4.8, 4.8, 4.8],
    flow: 0.16, plate: 0.02, vein: 0.72, weave: 0, cloud: 0.22,
    slope: 2.8, grain: 0.06, normalScale: 1.2, albedoRange: 0.35, contrast: 1.25, relief: 1.1,
    metalness: 0.06, roughness: 0.72, porosity: 0.28, occlusion: 0.54,
    toneDepth: 0.95, cell: 0.08, micro: 1.05, patternDepth: 1,
  },
  // Marble is its own finished stone: a cool near-white body crossed by long, thin veins,
  // rather than the broad plates and pitting of construction stone. Keeping it separate lets
  // the trained model learn the difference instead of averaging both into one grey rock.
  marble: {
    shadow: [0.58, 0.61, 0.66], light: [1.01, 1.0, 1.0], frequency: [7.5, 2.5, 7.5],
    flow: 0.12, plate: 0.015, vein: 0.8, weave: 0, cloud: 0.12,
    slope: 2.3, grain: 0.05, normalScale: 1.35, albedoRange: 0.24, contrast: 1.2, relief: 1.1,
    metalness: 0.02, roughness: 0.32, porosity: 0.035, occlusion: 0.36,
    toneDepth: 0.78, cell: 0.055, micro: 0.95, patternDepth: 0.95,
  },
};

/**
 * A roof's colour belongs to the building under it, not to a single global roof palette.
 *
 * The trained roof family settles on a warm copper-brown, which is right for a timber or clay
 * roof and wrong for a stone tower: a masonry shaft came back with a copper cap. These are the
 * roof palettes per host material - slate over stone, tin over metal, thatch over foliage,
 * timber over wood - and `materialForSurface` picks one from the host the part sits on. The
 * recipe's own strongly coloured roof tone still wins in the bake (a terracotta well cap, a red
 * tiled house), so this only decides the cases the prompt never coloured on purpose.
 */
const ROOF_HOST_PALETTES: Record<Exclude<SurfaceFamily, "plain">, { shadow: [number, number, number]; light: [number, number, number] }> = {
  // Blue-grey slate, darker than the wall it covers.
  stone: { shadow: [0.30, 0.32, 0.34], light: [0.58, 0.62, 0.66] },
  marble: { shadow: [0.32, 0.34, 0.37], light: [0.62, 0.66, 0.70] },
  // Weathered tin, cool and a little darker than brushed panels.
  metal: { shadow: [0.26, 0.29, 0.33], light: [0.56, 0.60, 0.66] },
  // Timber shingles keep the warm brown the trained roof family already had.
  wood: { shadow: [0.45, 0.35, 0.28], light: [0.85, 0.72, 0.60] },
  // Reed thatch: yellow-brown, low contrast.
  leaf: { shadow: [0.52, 0.44, 0.30], light: [0.88, 0.79, 0.57] },
  // Painted canvas awnings.
  cloth: { shadow: [0.48, 0.45, 0.41], light: [0.86, 0.82, 0.75] },
  fur: { shadow: [0.42, 0.36, 0.30], light: [0.78, 0.70, 0.60] },
  scale: { shadow: [0.34, 0.39, 0.36], light: [0.70, 0.76, 0.71] },
  membrane: { shadow: [0.34, 0.37, 0.40], light: [0.70, 0.73, 0.77] },
  lava: { shadow: [0.20, 0.16, 0.14], light: [0.52, 0.40, 0.32] },
  roof: { shadow: [0.36, 0.33, 0.30], light: [0.76, 0.70, 0.63] },
};

/** Roof palette for the material a roof actually sits on. */
export function roofPaletteForHost(host: SurfaceFamily): { shadow: [number, number, number]; light: [number, number, number] } {
  return ROOF_HOST_PALETTES[host === "plain" ? "stone" : host] ?? ROOF_HOST_PALETTES.stone;
}


/**
 * Modern finish layers learned alongside the palette: fine normal tooth, worn convex edges,
 * grime in geometric creases and roughness break-up. These are teacher distributions, not
 * runtime stock looks; the network is trained on them and predicts them per part.
 */
const FAMILY_DETAIL: Record<Exclude<SurfaceFamily, "plain">, {
  microNormal: number;
  edgeWear: number;
  cavityDirt: number;
  roughnessVariation: number;
  detailScale: number;
}> = {
  wood: { microNormal: 0.46, edgeWear: 0.58, cavityDirt: 0.34, roughnessVariation: 0.34, detailScale: 1.25 },
  stone: { microNormal: 0.66, edgeWear: 0.14, cavityDirt: 0.74, roughnessVariation: 0.52, detailScale: 1.7 },
  metal: { microNormal: 0.54, edgeWear: 0.72, cavityDirt: 0.16, roughnessVariation: 0.2, detailScale: 2.4 },
  // Cloth is where a garment shows its age: cuffs, hems and shoulder peaks lighten, while
  // seams and folds collect dust. The old near-zero edge wear left every coat a flat colour.
  cloth: { microNormal: 0.44, edgeWear: 0.18, cavityDirt: 0.44, roughnessVariation: 0.66, detailScale: 1.35 },
  leaf: { microNormal: 0.3, edgeWear: 0.06, cavityDirt: 0.2, roughnessVariation: 0.44, detailScale: 1.15 },
  roof: { microNormal: 0.56, edgeWear: 0.28, cavityDirt: 0.62, roughnessVariation: 0.46, detailScale: 1.5 },
  membrane: { microNormal: 0.18, edgeWear: 0.02, cavityDirt: 0.12, roughnessVariation: 0.24, detailScale: 0.8 },
  scale: { microNormal: 0.44, edgeWear: 0.18, cavityDirt: 0.26, roughnessVariation: 0.3, detailScale: 1.4 },
  fur: { microNormal: 0.6, edgeWear: 0.02, cavityDirt: 0.1, roughnessVariation: 0.5, detailScale: 0.95 },
  lava: { microNormal: 0.56, edgeWear: 0.08, cavityDirt: 0.56, roughnessVariation: 0.6, detailScale: 1.6 },
  marble: { microNormal: 0.24, edgeWear: 0.08, cavityDirt: 0.16, roughnessVariation: 0.15, detailScale: 1.0 },
};

/**
 * The family a prompt names for its unclassified parts. The planner already tags the parts it can
 * (wood, stone, metal…); this covers bodies, fur and scales, which arrive as code 0.
 */
export function familyForPrompt(prompt: string): SurfaceFamily {
  const value = prompt.toLowerCase();
  if (/\b(lava|magma|molten|ember|inferno|volcanic|fire|flame)\b/.test(value)) return "lava";
  if (/\bmarble\b/.test(value)) return "marble";
  if (/\b(dragon|wyrm|lizard|crocodile|serpent|reptile|scales?|fish|shark)\b/.test(value)) return "scale";
  if (/\b(fox|wolf|dog|cat|bear|rabbit|hare|plush|fur|furry|sheep|wool|reindeer|deer|horse|lion|tiger)\b/.test(value)) return "fur";
  if (/\b(robot|mech|spaceship|rocket|shuttle|car|truck|tank|armou?r|helmet|blade|sword|axe|dagger|hammer|gear|engine|drone|cyber)\b/.test(value)) return "metal";
  if (/\b(tree|leaf|leaves|bush|shrub|plant|fern|vine|flower|moss|palm|cactus)\b/.test(value)) return "leaf";
  if (/\b(cloth|fabric|cape|flag|banner|tent|sail|curtain|rug|scarf|robe)\b/.test(value)) return "cloth";
  if (/\b(stone|rock|boulder|well|temple|castle|wall|bridge|statue|monument|cliff|shrine|ruin)\b/.test(value)) return "stone";
  if (/\b(roof|thatch|shingle|tile)\b/.test(value)) return "roof";
  if (/\b(wood|wooden|timber|plank|crate|barrel|chair|table|bench|chest|boat|door|bow|staff)\b/.test(value)) return "wood";
  // Material nouns matter even when the subject noun does not: a ceramic mug
  // should not get the generic body finish just because "mug" has no family.
  if (/\b(ceramic|porcelain|pottery|clay|terracotta|brick|concrete|marble|granite)\b/.test(value)) return "stone";
  if (/\b(leather|denim|silk|wool|cotton|linen|canvas)\b/.test(value)) return "cloth";
  // A material noun with no structural noun of its own still names a family: a brass hinge, an
  // iron bracket. Kept after the subject nouns so "wooden door with brass hinges" stays wood.
  if (/\b(?:metal|metallic|steel|iron|brass|bronze|copper|chrome|silver)\b/.test(value)) return "metal";
  return "plain";
}

/**
 * The family for a body cell (code 0). `familyForPrompt` falls back to any material noun in the
 * sentence, so "a wizard holding a wooden staff" used to give the wizard's face the staff's wood
 * grain. A named character keeps a plain body unless the prompt explicitly names a body material;
 * props and animals still inherit their own family.
 */
export function bodyFamilyForPrompt(prompt: string): SurfaceFamily {
  const explicit = explicitSurfaceFamily(prompt);
  if (explicit) return explicit;
  const value = prompt.toLowerCase();
  if (/\b(student|wizard|witch|child|boy|girl|man|woman|person|human|knight|king|queen|prince|princess|hero|villager|farmer|pirate|ninja|soldier|gingerbread|snowman|scarecrow|mermaid|angel|demon|character|avatar|figure)\b/.test(value)) {
    const inferred = familyForPrompt(prompt);
    return inferred === "lava" || inferred === "marble" ? inferred : "plain";
  }
  return familyForPrompt(prompt);
}

/**
 * A compact material class selected by the words in the prompt. This is intentionally a
 * classifier rather than a texture: the trained material model still synthesises the finish,
 * and the class only tells it which of its material heads to use for an unclassified cell.
 */
export function promptSurfaceClass(prompt: string): number | null {
  const text = prompt.toLowerCase();
  if (/\b(?:glass|glaze|glazing|windowpane|window\s+pane|pane)\b/.test(text)) return 12;
  if (/\b(?:leather|suede|hide|upholstery)\b/.test(text)) return 13;
  if (/\b(?:ceramic|porcelain|pottery|terracotta|clay)\b/.test(text)) return 14;
  if (/\b(?:rubber|tyre|tire)\b/.test(text)) return 15;
  if (/\b(?:plastic|acrylic|resin|polycarbonate)\b/.test(text)) return 16;
  if (/\b(?:painted|enamel|lacquer|glossy)\b/.test(text)) return 17;
  if (/\b(?:weathered|aged|distressed|barn\s+wood|corroded|oxidized|oxidised)\b/.test(text)) return 18;
  if (/\b(?:concrete|cement)\b/.test(text)) return 19;
  if (/\b(?:brick|masonry|brickwork)\b/.test(text)) return 20;
  if (/\b(?:walnut|mahogany|ebony|teak|rosewood|dark\s+wood|oak)\b/.test(text)) return 21;
  if (/\b(?:pine|birch|maple|ash|bamboo|pale\s+wood|light\s+wood)\b/.test(text)) return 22;
  if (/\b(?:gold|golden|brass|bronze)\b/.test(text)) return 23;
  if (/\b(?:rust|rusted|rusty)\b/.test(text)) return 24;
  if (/\b(?:brushed|satin)\b/.test(text)) return 11;
  return null;
}

/**
 * Material nouns a prompt states explicitly, rather than a category inferred from the object.
 * The planner's surface codes still win per part; this is only the fallback for unclassified
 * cells, so "chair" stays plain while "lava" opens as a heat material. Keeping this separate
 * from `familyForPrompt` prevents a recipe's default wood/metal noun from leaking into a build
 * that never named a material.
 */
export function explicitSurfaceFamily(prompt: string): SurfaceFamily | null {
  const full = prompt.toLowerCase();
  // The body family belongs to the object before a "with/and" attachment. "a stone well with a
  // wooden roof" used to classify as wood because the first material word won, which painted
  // stonework with timber grain; the roof's own surface code still overrides this fallback.
  const main = full.split(/\b(?:with|and)\b/)[0].trim();
  const value = main.length > 0 ? main : full;
  if (/\b(lava|magma|molten|ember|inferno|volcanic)\b/.test(value)) return "lava";
  if (/\bmarble\b/.test(value)) return "marble";
  if (/\b(wood|wooden|timber|plank|planks|crate|barrel|oak|walnut|pine)\b/.test(value)) return "wood";
  if (/\b(stone|rock|granite|marble|boulder|slate|basalt|concrete|brick)\b/.test(value)) return "stone";
  if (/\b(metal|metallic|steel|iron|brass|bronze|copper|chrome|silver|gold|golden|rust|rusted)\b/.test(value)) return "metal";
  if (/\b(cloth|fabric|wool|cotton|linen|canvas|leather|silk|denim)\b/.test(value)) return "cloth";
  if (/\b(fur|furry|plush|wool|sheep|hide)\b/.test(value)) return "fur";
  if (/\b(scales?|scaly|reptile|dragon|drake|lizard|serpent|snake)\b/.test(value)) return "scale";
  if (/\b(leaf|leaves|foliage|moss|fern|vine)\b/.test(value)) return "leaf";
  if (/\b(roof|shingle|shingles|thatch|tile|tiles)\b/.test(value)) return "roof";
  if (/\b(membrane|wing|glass|glaze)\b/.test(value)) return "membrane";
  return null;
}

/**
 * Training-only teacher for one surface family. It is deliberately kept out of the
 * runtime material path: `scripts/train-material-model.cjs` distils this jittered
 * look into the shipped neural weights, and `materialForSurface` uses those weights.
 */
export function teacherFamilyMaterial(family: Exclude<SurfaceFamily, "plain">, seed: number, code: number): GeneratedMaterial {
  const look = FAMILY_LOOKS[family];
  const rng = random((seed ^ hash(code + 1, seedFromPrompt(family), 0x51ed270b)) >>> 0);
  // The teacher is a distribution, not one stamped look. A wider per-build/per-part spread gives
  // the network real texture variance to learn; the old 8% jitter made every seed's descriptor
  // nearly identical and let a low MAE hide a collapsed checkpoint.
  const jitter = (value: number, spread = 0.14): number => value * (1 - spread + rng() * spread * 2);
  const channel = (colour: [number, number, number]): [number, number, number] => [
    Math.min(1.06, jitter(colour[0], 0.06)),
    Math.min(1.06, jitter(colour[1], 0.06)),
    Math.min(1.06, jitter(colour[2], 0.06)),
  ];
  const detail = FAMILY_DETAIL[family];
  return {
    id: `own-${seed.toString(36)}-${family}-${code.toString(36)}`,
    seed,
    shadow: channel(look.shadow),
    light: channel(look.light),
    roughness: clamp01(jitter(look.roughness)),
    metalness: clamp01(jitter(look.metalness)),
    slope: jitter(look.slope, 0.12),
    occlusion: clamp01(jitter(look.occlusion)),
    porosity: clamp01(jitter(look.porosity)),
    normalScale: jitter(look.normalScale, 0.1),
    microNormal: clamp01(jitter(detail.microNormal, 0.16)),
    edgeWear: clamp01(jitter(detail.edgeWear, 0.16)),
    cavityDirt: clamp01(jitter(detail.cavityDirt, 0.16)),
    roughnessVariation: clamp01(jitter(detail.roughnessVariation, 0.16)),
    detailScale: jitter(detail.detailScale, 0.18),
    grain: jitter(look.grain, 0.12),
    albedoRange: clamp01(jitter(look.albedoRange)),
    toneDepth: look.toneDepth ?? 1,
    repeat: 3,
    swapAxes: false,
    patternDepth: jitter(look.patternDepth, 0.06),
    frequency: [
      jitter(look.frequency[0], 0.1),
      jitter(look.frequency[1], 0.1),
      jitter(look.frequency[2], 0.1),
    ],
    warp: jitter(0.34, 0.3),
    phase: rng() * TAU,
    flow: clamp01(jitter(look.flow, 0.1)),
    plate: clamp01(jitter(look.plate, 0.1)),
    vein: clamp01(jitter(look.vein, 0.1)),
    weave: clamp01(jitter(look.weave, 0.1)),
    cloud: clamp01(jitter(look.cloud, 0.1)),
    contrast: jitter(look.contrast, 0.1),
    relief: clamp01(jitter(look.relief, 0.08)),
    cell: jitter(look.cell, 0.1),
    micro: jitter(look.micro, 0.15),
  };
}

/**
 * Large, flat metal panels need a different finish from a blade or a bucket.
 *
 * The metal family's stock plate/cloud relief is scaled for small hardware. Across a ship hull or a
 * chest strap it became a field of craters and bark-like ridges, and the cavity term roughened the
 * whole surface. This variant keeps the metal palette and its directional flow, but flattens the
 * height field, narrows the frequency across the grain, and keeps roughness/metalness steady.
 */
function brushedMetalMaterial(seed: number, code: number): GeneratedMaterial {
  const base = materialVariant(teacherFamilyMaterial("metal", seed, code), code);
  return {
    ...base,
    id: `${base.id}-brushed`,
    slope: 0.55,
    roughness: 0.4,
    metalness: 0.8,
    normalScale: 0.55,
    microNormal: 0.34,
    edgeWear: 0.62,
    cavityDirt: 0.08,
    roughnessVariation: 0.12,
    detailScale: 2.8,
    grain: 0.035,
    albedoRange: 0.12,
    toneDepth: 0.6,
    contrast: 0.85,
    relief: 0.6,
    flow: 0.9,
    plate: 0.01,
    vein: 0.02,
    weave: 0,
    cloud: 0.12,
    porosity: 0.01,
    occlusion: 0.32,
    frequency: [30, 3.5, 30],
    warp: 0.12,
    cell: 0.02,
    micro: 0.35,
    patternDepth: 0.45,
  };
}

/**
 * The teacher used to fit the material network. The runtime never calls this; the
 * trainer uses it to create its own labelled examples from the app's material field.
 */
export function teacherMaterialForSurface(
  prompt: string,
  seed: number,
  code: number,
  promptFamily: SurfaceFamily,
): GeneratedMaterial {
  const family = familyForSurfaceCode(code, promptFamily);
  if (code === 11 && family === "metal") return brushedMetalMaterial(seed, code);
  if (family === "plain") return materialVariant(generateMaterial(prompt, seed), code);
  return materialVariant(teacherFamilyMaterial(family, seed, code), code);
}

/**
 * The material for one surface code. The plan's family and the prompt are inputs to
 * the trained network, which produces the actual palette and finish. There is no
 * fallback to the hand-authored family looks here: every runtime material is a
 * neural prediction, and a missing weight file is a loud error rather than a silent
 * return to the old tables.
 */
export function materialForSurface(
  base: GeneratedMaterial,
  code: number,
  promptFamily: SurfaceFamily,
  prompt = "",
  bodyFamily?: SurfaceFamily,
): GeneratedMaterial {
  const family = code === 0 && bodyFamily ? bodyFamily : familyForSurfaceCode(code, promptFamily);
  const synthesized = synthesizeMaterial({
    prompt: prompt || family,
    family,
    code,
    seed: base.seed,
  });
  // Heat and finished-stone materials own every part of their response: the plan's brick/stone
  // code must not repaint lava as masonry or marble as construction stone, and view-preserving
  // class corrections would undo their palette and emissive ramp.
  const finished = family === "lava" || family === "marble" ? synthesized : applySurfaceClass(code, synthesized);
  // A roof takes the palette of the material it covers; see ROOF_HOST_PALETTES.
  const hostFamily = promptFamily !== "plain" ? promptFamily : bodyFamily ?? "stone";
  const hostPitched = family === "roof" ? roofPaletteForHost(hostFamily) : null;
  if (hostPitched) {
    return {
      ...finished,
      shadow: hostPitched.shadow,
      light: hostPitched.light,
    };
  }
  // Code 0 is the body cell the planner could not classify. On a character that is skin, hair,
  // scales or cloth rather than an unknown manufactured surface, so the random plate/weave mix
  // of the generic fallback reads as dirt on a face. Keep the generated palette and soft cloud,
  // but make the unclassified body a calm micro-surface instead of noise.
  if (code === 0 && family === "plain") {
    return {
      ...finished,
      normalScale: Math.min(0.7, finished.normalScale),
      microNormal: Math.min(0.18, finished.microNormal),
      grain: Math.min(0.025, finished.grain),
      plate: Math.min(0.01, finished.plate),
      vein: Math.min(0.12, finished.vein),
      weave: Math.min(0.02, finished.weave),
      roughnessVariation: Math.min(0.16, finished.roughnessVariation),
      albedoRange: Math.min(0.1, finished.albedoRange),
      relief: Math.min(0.78, finished.relief),
    };
  }
  // Wood grain is directional: a high-amplitude normal field turns the grain into a ridge of
  // random knots, especially on a thin leg. Keep the trained palette and flow, but take the
  // polish out of it. The raw material head is closer to lacquered honey-oak; real timber is
  // matte, has almost no isotropic micro-tooth, and its roughness varies along the grain rather
  // than in glossy islands. These are class corrections, not a replacement palette.
  if (family !== "wood") return finished;
  return {
    ...finished,
    metalness: Math.min(0.03, finished.metalness),
    roughness: Math.max(0.78, finished.roughness),
    roughnessVariation: Math.min(0.2, finished.roughnessVariation),
    microNormal: Math.min(0.22, finished.microNormal),
    normalScale: Math.min(0.9, finished.normalScale),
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
  // A third octave at arm's-length scale: two octaves left the surface a smooth wash between the
  // broad cloud and the per-texel grit.
  const fine = noise3(
    x * fx * 4.1 + 3.7,
    y * fy * 4.1 + 8.9,
    z * fz * 4.1 + 1.7,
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
  const plate = smoothstep(0.12, 0.68, Math.min(edgeU, edgeV));
  // Ridged veins: the contour where a smooth field crosses its midpoint.
  const veinField = noise3(x * fx * 1.25 + 11.7, y * fy * 1.25 + 5.3, z * fz * 1.25 + 3.1);
  const vein = Math.pow(1 - Math.abs(veinField * 2 - 1), 2.4);
  // A fine weave, read in the face plane and stretched with the material's own anisotropy.
  const weave = 0.5 + 0.5 * Math.sin((u * fx * 13 + warp * 3 + (horizontal ? 0 : 0.3)) * TAU)
    * Math.sin((v * fy * 13 + 0.7 + warp * 2) * TAU);

  const cloud = (broad * 0.60 + detail * 0.28 + fine * 0.12 - 0.5) * 2;
  const bands = (flow - 0.5) * 2;
  const plates = (plate - 0.5) * 2;
  const ridges = (vein - 0.45) * 2;
  const threads = (weave - 0.5) * 2;
  const weight = material.flow + material.plate + material.vein + material.weave + material.cloud;
  const signal = (
    bands * material.flow * 0.34
    + plates * material.plate * 0.2
    + ridges * material.vein * 0.28
    + threads * material.weave * 0.18
    + cloud * material.cloud * 0.42
  ) / Math.max(0.2, weight);
  const tone = clamp01(0.57 + signal * 0.38 * material.contrast);
  const relief = clamp01(0.5 + signal * 0.5 * material.relief + plate * material.plate * 0.3 + (fine - 0.5) * 0.22);
  return { tone, relief, crack: clamp01(vein * material.vein) };
}

/**
 * Fine material-specific grit, generated per build rather than selected by material name.
 *
 * This used to be hash noise indexed by `floor(x / scale)`, which is a field of hard squares:
 * every block boundary became a one-texel step, and the normal pass turned those steps into the
 * crushed foil speckle that made every bake read as compression noise. Two interpolated value
 * octaves give the same fine tooth with a real gradient, so a highlight rolls across the grain
 * instead of catching on cube edges. The stretch follows the material's own anisotropy, which is
 * why timber keeps long pores and brushed metal keeps its directional strokes.
 */
export function generatedMicro(material: GeneratedMaterial, x: number, y: number, scale: number): number {
  const s = Math.max(1, Math.round(scale));
  const stretch = Math.max(1, material.micro * 7);
  const nx = x / s;
  const ny = y / (s * stretch);
  const broad = noise3(nx * 0.62, ny * 0.62, 0.37);
  const fine = noise3(nx * 1.55 + 11.3, ny * 1.55 + 5.1, 4.7);
  return 0.5 + (broad - 0.5) * 0.62 + (fine - 0.5) * 0.38;
}
