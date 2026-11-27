/**
 * The numeric contract between the trained material model and the texture engine.
 *
 * The model does not select a stock material family. It emits one continuous PBR
 * descriptor for the requested surface: palette, scale, directional finish, relief,
 * metalness, roughness and the layer weights the field renderer consumes. Keeping the
 * schema in one place lets the trainer and the runtime share exactly the same ranges.
 */
import type { GeneratedMaterial, SurfaceFamily } from "./generatedMaterial";

export const MATERIAL_PARAM_COUNT = 36;

/** One output per field below, in this exact order. */
export const MATERIAL_SPECS: ReadonlyArray<{ min: number; max: number }> = [
  { min: 0, max: 1.08 }, // shadow r
  { min: 0, max: 1.08 }, // shadow g
  { min: 0, max: 1.08 }, // shadow b
  { min: 0, max: 1.08 }, // light r
  { min: 0, max: 1.08 }, // light g
  { min: 0, max: 1.08 }, // light b
  { min: 1, max: 32 }, // frequency x
  { min: 1, max: 32 }, // frequency y
  { min: 1, max: 32 }, // frequency z
  { min: 0, max: 1 }, // flow
  { min: 0, max: 1 }, // plate
  { min: 0, max: 1 }, // vein
  { min: 0, max: 1 }, // weave
  { min: 0, max: 1 }, // cloud
  { min: 0.2, max: 3.6 }, // slope
  { min: 0, max: 0.2 }, // grain
  { min: 0.2, max: 1.5 }, // normal scale
  { min: 0, max: 0.5 }, // albedo range
  { min: 0.5, max: 1.5 }, // contrast
  { min: 0.2, max: 1.4 }, // relief
  { min: 0, max: 1 }, // metalness
  { min: 0, max: 1 }, // roughness
  { min: 0, max: 0.4 }, // porosity
  { min: 0, max: 0.8 }, // occlusion
  { min: 0.3, max: 1.2 }, // tone depth
  { min: 0.02, max: 0.25 }, // plate cell
  { min: 0, max: 2 }, // micro grit
  { min: 0.2, max: 1.2 }, // pattern depth
  { min: 0, max: 1.2 }, // warp
  { min: 1, max: 5 }, // repeat
  { min: 0, max: 1 }, // swap axes
  { min: 0, max: 1 }, // micro normal
  { min: 0, max: 1 }, // edge wear
  { min: 0, max: 1 }, // cavity dirt
  { min: 0, max: 1 }, // roughness variation
  { min: 0.5, max: 3.5 }, // detail scale
];

const TAU = Math.PI * 2;

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

const clamp01 = (value: number): number => clamp(value, 0, 1);

function hash(a: number, b: number): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Normalise a teacher material into the model's 0..1 output space. */
export function encodeMaterial(material: GeneratedMaterial): Float32Array {
  const raw = [
    ...material.shadow,
    ...material.light,
    ...material.frequency,
    material.flow,
    material.plate,
    material.vein,
    material.weave,
    material.cloud,
    material.slope,
    material.grain,
    material.normalScale,
    material.albedoRange,
    material.contrast,
    material.relief,
    material.metalness,
    material.roughness,
    material.porosity,
    material.occlusion,
    material.toneDepth ?? 1,
    material.cell,
    material.micro,
    material.patternDepth,
    material.warp,
    material.repeat,
    material.swapAxes ? 1 : 0,
    material.microNormal,
    material.edgeWear,
    material.cavityDirt,
    material.roughnessVariation,
    material.detailScale,
  ];
  const encoded = new Float32Array(MATERIAL_PARAM_COUNT);
  for (let index = 0; index < MATERIAL_PARAM_COUNT; index += 1) {
    const spec = MATERIAL_SPECS[index];
    encoded[index] = clamp01((raw[index] - spec.min) / (spec.max - spec.min));
  }
  return encoded;
}

/** Decode one model output into the material descriptor the baker renders. */
export function decodeMaterial(
  values: ArrayLike<number>,
  seed: number,
  family: SurfaceFamily,
  code: number,
): GeneratedMaterial {
  const read = (index: number): number => {
    const spec = MATERIAL_SPECS[index];
    return spec.min + clamp01(values[index] ?? 0) * (spec.max - spec.min);
  };
  const frequency: [number, number, number] = [read(6), read(7), read(8)];
  const repeat = Math.round(read(29));
  return {
    id: `trained-${seed.toString(36)}-${family}-${code.toString(36)}`,
    seed,
    shadow: [read(0), read(1), read(2)],
    light: [read(3), read(4), read(5)],
    frequency,
    flow: read(9),
    plate: read(10),
    vein: read(11),
    weave: read(12),
    cloud: read(13),
    slope: read(14),
    grain: read(15),
    normalScale: read(16),
    albedoRange: read(17),
    contrast: read(18),
    relief: read(19),
    metalness: read(20),
    roughness: read(21),
    porosity: read(22),
    occlusion: read(23),
    toneDepth: read(24),
    cell: read(25),
    micro: read(26),
    patternDepth: read(27),
    warp: read(28),
    repeat: Math.max(1, Math.min(5, repeat)),
    swapAxes: read(30) >= 0.5,
    microNormal: read(31),
    edgeWear: read(32),
    cavityDirt: read(33),
    roughnessVariation: read(34),
    detailScale: read(35),
    // The phase is a deterministic property of the build seed, not a material
    // statistic the network has to memorise. It keeps two seeds from sharing
    // the exact same domain warp even when their predicted descriptors are close.
    phase: hash(seed, code + 1) * TAU,
  };
}
