/**
 * Material-aware surface maps for the StudioForge modeler.
 *
 * The planned body already knows what every part is made of: steel, leather, fur, scales,
 * bronze or cloth. Repainting that with a single prompt palette destroyed those decisions.
 * The procedural bake turns those part colours into a full-colour albedo with generated
 * surface detail, plus a tangent-space normal map, an ORM map and (for hot materials) an
 * emissive crack map. Keeping the colour in the texture means importers that ignore COLOR_0
 * still receive a textured model.
 *
 * When the local image model has painted rear and side views, those views become a real
 * full-colour 360° atlas instead of being averaged down into vertex colours. That is the
 * AI's own composition and detail reaching the mesh at texture resolution; the procedural
 * path remains the offline fallback when no orbit views are available.
 */
import { addTextureToGlb, boxAtlas, boxFaceOf, boxSlotUv, build360Atlas, buildWrapAtlas, encodePng, materialOfTriangle, meshBakeGeometry, meshSurfaceInfo, type MeshBakeGeometry, type RgbaImage, type Texture360Views } from "./meshTexture";
import { meshTextureValue, type MeshTextureKind } from "./meshTextures";
import { generateMaterial, generatedField, generatedMicro, materialVariant, type GeneratedMaterial } from "./generatedMaterial";

export type SurfaceTextureOptions = {
  /** Seed for the build's own generated material. Omit only for deterministic diagnostics. */
  materialSeed?: number;
  size?: number;
  /**
   * Bake at `size × supersample` and box-filter down. The output stays at `size`, so the maps
   * still fit Roblox's 1024 limit while gaining the anti-aliasing and micro-detail of a larger
   * render. Machines with more cores afford more samples (see quality.ts).
   */
  supersample?: number;
  uvRepeat?: number;
  /** AI-painted front/rear/side views. An orbit is preferred; a front-only set falls back. */
  views360?: Texture360Views;
  /** The AI-painted front reference, used when no orbit views are installed or available. */
  reference?: RgbaImage;
  /**
   * Full colour is right when the geometry followed the reference. Planned bodies keep their
   * authored part materials, so the same view is baked as a near-white luminance detail map
   * instead of replacing steel, cloth and leather with the camera's background.
   */
  atlasColor?: "full" | "detail";
};

export type SurfaceTextureResult = {
  glb: Buffer;
  /** Id of the generated material, not a stock material family. */
  kind: string;
  method: string;
  emissive: boolean;
  /** Whether the mesh's own authored UV layout survived, or a generated unwrap was added. */
  uv: "preserved" | "cylindrical" | "front" | "box" | "mixed";
  /** True when the base colour came from the local AI's painted views. */
  aiPainted: boolean;
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/** Deterministic per-texel noise: the fine grit that gives a smooth height field any gradient. */
function texelNoise(x: number, y: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth 3D value noise: the procedural pattern lives in space, not on the unwrap. */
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
  const c01 = corner(0, 0, 1) * (1 - sx) + corner(1, 0, 1) * sx;
  const c11 = corner(0, 1, 1) * (1 - sx) + corner(1, 1, 1) * sx;
  return (c00 * (1 - sy) + c10 * sy) * (1 - sz) + (c01 * (1 - sy) + c11 * sy) * sz;
}

/**
 * Cycles per model unit for each material, per axis. The model is one unit tall, so these are
 * the feature sizes a hand would feel: wood grain runs vertically (a low vertical frequency with
 * high horizontal ones), steel is brushed, rock is isotropic.
 */
const PATTERN_SCALE: Record<MeshTextureKind, [number, number, number]> = {
  metal: [7, 0.9, 7],
  wood: [7.5, 0.32, 7.5],
  rock: [4.5, 4.5, 4.5],
  fabric: [7, 7, 7],
  foliage: [5, 5, 5],
  bark: [8, 0.5, 8],
  hide: [14, 55, 14],
  scale: [5, 5, 5],
  membrane: [8, 8, 8],
  lava: [4, 4, 4],
};

/** Two octaves of world-space noise shaped by the material's own frequency. */
function pattern3(kind: MeshTextureKind, x: number, y: number, z: number): number {
  const [fx, fy, fz] = PATTERN_SCALE[kind];
  const broad = noise3(x * fx, y * fy, z * fz);
  const fine = noise3(x * fx * 2.9 + 11.3, y * fy * 2.9 + 5.7, z * fz * 2.9 + 3.1);
  const value = broad * 0.68 + fine * 0.32;
  // Wood and bark are lines along the grain, not clouds. Folding the noise around its midpoint
  // turns the same field into parallel ridges, which is what a growth ring actually looks like.
  if (kind === "wood" || kind === "bark") {
    const ridge = 1 - Math.abs(value * 2 - 1);
    return ridge ** 2.6;
  }
  return value;
}

/** Integer hash for the block, plank and scale variation. */
function hash2(a: number, b: number): number {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const fract = (value: number): number => value - Math.floor(value);

/**
 * Structured material detail, sampled in world space.
 *
 * Noise alone reads as dirt at any resolution: a stone wall, a wooden roof and a cloth shirt all
 * baked into the same grey cloud, which is why a finished model looked like painted foam next to
 * a hand-made asset. These are the features a player recognises from arm's length — courses of
 * stone with mortar, boards with seams, woven tartan, overlapping scales, bark fissures — laid
 * out in the model's own coordinates so they follow the geometry through the unwrap instead of
 * sliding over it like a decal.
 *
 * The dimensions are in model units (the finished model is one unit tall), so a brick is about
 * 8 cm, a plank 15, a mortar joint 1.2. `detail` is the material's own noise, used to jitter
 * edges so nothing reads as a printed grid.
 */
function structuredField(
  kind: MeshTextureKind,
  x: number, y: number, z: number,
  detail: number,
  /** Dominant outward axis of the face being baked, so horizontal faces get their own pattern. */
  normal?: [number, number, number] | null,
): { tone: number; relief: number } {
  // Masonry courses, board seams and weave all run along world Y on a wall. Read the same pattern
  // straight onto a horizontal face and every course collapses into one row — that is why the
  // well's rim and the car's roof baked as blank bands. A flat face instead uses its two in-plane
  // axes, which reads as the tops of the blocks rather than their fronts.
  const horizontal = normal ? Math.abs(normal[1]) > 0.55 : false;
  switch (kind) {
    case "rock": {
      // Coursed rubble: rows of blocks, each course offset from the one below, with a recessed
      // mortar joint. This is the difference between "stone wall" and "grey lump".
      const course = horizontal ? 0.055 : 0.082;
      const rowAxis = horizontal ? z : y;
      const row = Math.floor(rowAxis / course);
      // Smaller block tops on a flat face, because a rim or a plinth is only a few centimetres
      // wide: a wall-sized course leaves it with no joint to read at all.
      const column = horizontal ? 0.112 : 0.17;
      const along = (x + (horizontal ? 0 : z * 0.62)) / (horizontal ? 1 : 1.62) + hash2(row, 7) * 0.9;
      const col = Math.floor(along / column);
      const inRow = fract(rowAxis / course);
      const inCol = fract(along / column);
      const jitter = (detail - 0.5) * 0.06;
      const joint = Math.min(inRow, 1 - inRow) * course;
      const side = Math.min(inCol, 1 - inCol) + jitter;
      const mortar = Math.max(0, Math.min(joint, side * column));
      // A joint thinner than a texel disappears at bake resolution, which is most of what made
      // distant masonry read as flat paint.
      const face = smoothstep(0.004, 0.022, mortar);
      const block = 0.58 + hash2(row, col) * 0.42;
      const pit = (detail - 0.5) * 0.1;
      const tone = block * (0.32 + 0.68 * face) + pit * 0.7;
      const relief = 0.22 + 0.78 * face * block + pit;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "wood": {
      // Boards with a dark seam, growth rings running along the grain, and the occasional knot.
      const board = 0.155;
      const acrossAxis = horizontal ? z : y;
      const along = (x + (horizontal ? 0 : z * 0.4)) / 1.4;
      const index = Math.floor(along / board);
      const inBoard = fract(along / board);
      const seam = Math.min(inBoard, 1 - inBoard) * board;
      const seamTone = smoothstep(0.003, 0.019, seam);
      const rings = Math.sin((acrossAxis * 46 + detail * 5.2 + hash2(index, 5) * 9) * 1.7);
      const grain = 0.84 + (rings * 0.5 + 0.5) * 0.16;
      const knotX = fract(along * 3.7 + 0.31) - 0.5;
      const knotY = fract(acrossAxis * 3.1 + 0.17) - 0.5;
      const knot = Math.max(0, 1 - Math.hypot(knotX, knotY) * 9) * (hash2(index, 11) > 0.82 ? 1 : 0);
      const boardTone = 0.56 + hash2(index, 3) * 0.44;
      const tone = boardTone * grain * (0.34 + 0.66 * seamTone) * (1 - knot * 0.4);
      const relief = (0.24 + 0.76 * seamTone) * grain - knot * 0.26;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "fabric": {
      // Tartan: two crossing band sets of differing widths, plus the weave lattice underneath.
      const bands = (value: number, seed: number): number => {
        const period = 0.115;
        const cell = Math.floor(value / period);
        const local = fract(value / period);
        return local < 0.2 + hash2(cell, seed) * 0.52 ? 1 : 0;
      };
      const warm = bands(x + z * 0.34, 11);
      const cool = bands(z - x * 0.27, 23);
      const weave = (Math.sin(x * 720) * Math.sin((horizontal ? z : y) * 720) * 0.5 + 0.5) * 0.12;
      const crossing = warm * cool;
      const tone = 0.44 + warm * 0.28 + cool * 0.26 - crossing * 0.16 + weave;
      const relief = 0.36 + warm * 0.13 + cool * 0.13 + weave * 0.4;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "metal": {
      // Brushed plate: long streaks, a subtle panel seam and a bright bevel along it. On a
      // horizontal panel the streaks run across the face; on a body side they run vertically,
      // which is how brushed and rolled sheet actually reads.
      const plate = 0.28;
      const along = (x + z) * 0.5;
      const seam = Math.min(fract(along / plate), 1 - fract(along / plate)) * plate;
      const edge = smoothstep(0.003, 0.016, seam);
      const brush = horizontal
        ? 0.9 + (noise3(x * 26, 3.7, z * 7) - 0.5) * 0.22
        : 0.9 + (noise3(x * 7, y * 30, z * 7) - 0.5) * 0.22;
      const tone = brush * (0.66 + 0.34 * edge);
      const relief = 0.4 + 0.6 * edge + (brush - 0.9) * 0.8;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "scale": {
      // Overlapping plates in offset rows, with a shadow under each free edge.
      const row = Math.floor(y / 0.055);
      const cell = (x + z * 0.5) / 0.062 + (row % 2) * 0.5;
      const inRow = fract(y / 0.055);
      const inCell = fract(cell);
      const lip = Math.min(inRow, (1 - inCell) * 0.9, inCell * 0.9);
      const plate = smoothstep(0.02, 0.2, lip);
      const tone = 0.62 + plate * 0.38;
      const relief = 0.3 + 0.7 * plate;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "bark": {
      // Vertical fissures between raised ridges, deep enough to catch a shadow.
      const ridge = 1 - Math.abs(fract((x + z) * 7.5 + detail * 0.9) - 0.5) * 2;
      const fissure = ridge ** 2.4;
      const lenticel = noise3(x * 26, y * 9, z * 26);
      const tone = 0.4 + fissure * 0.55 + (lenticel - 0.5) * 0.12;
      return { tone: clamp01(tone), relief: clamp01(0.18 + fissure * 0.82) };
    }
    case "foliage": {
      // Leaf clusters: blobs on a coarse lattice with gaps between them.
      const cell = 0.075;
      const cluster = noise3(Math.floor(x / cell) * 0.7, Math.floor(y / cell) * 0.7, Math.floor(z / cell) * 0.7);
      const tone = 0.55 + cluster * 0.45;
      return { tone: clamp01(tone), relief: clamp01(0.35 + cluster * 0.65) };
    }
    case "hide": {
      // Fur clumps: strands along the body, grouped into tufts. A plush toy has visible soft
      // clumps, not a flat cream coat, so the contrast here is much wider than a paint layer.
      const tuft = noise3(x * 12.5, y * 4.4, z * 12.5);
      const strand = noise3(x * 52, y * 7.5, z * 52);
      const clump = smoothstep(0.35, 0.65, tuft * 0.7 + strand * 0.3);
      const tone = 0.45 + clump * 0.55;
      return { tone: clamp01(tone), relief: clamp01(0.18 + clump * 0.72 + strand * 0.1) };
    }
    case "membrane": {
      // Wing membrane: cells of a jittered lattice, their walls the veins. Like masonry, the
      // lattice has to be read in the face's own plane, or a flat wing bakes as stripes.
      const step = 0.062;
      const across = horizontal ? z : y;
      const cx = (x + (horizontal ? 0 : z * 0.25) + (detail - 0.5) * step) / step;
      const cy = (across + (detail - 0.5) * step * 0.8) / step;
      const fx = fract(cx);
      const fy = fract(cy);
      const edge = Math.min(fx, 1 - fx, fy, 1 - fy);
      const wall = smoothstep(0.02, 0.13, edge);
      const iris = pattern3("membrane", x, y, z);
      const tone = (0.58 + 0.42 * wall) * (0.92 + iris * 0.12);
      return { tone: clamp01(tone), relief: clamp01(0.18 + 0.62 * wall + iris * 0.16) };
    }
    default: {
      const broad = pattern3(kind, x, y, z);
      return { tone: broad, relief: broad };
    }
  }
}

/**
 * Structured relief beneath the pattern: brushed strokes, woven threads, fibres, strands and
 * pits. White noise alone reads as dirt; a stretched per-material lattice reads as the material.
 * `scale` is bake pixels per 512-texel so the feature keeps its size at any resolution.
 */
function microRelief(kind: MeshTextureKind, x: number, y: number, scale: number): number {
  const s = Math.max(1, Math.round(scale));
  const cell = (across: number, down: number): number =>
    texelNoise(Math.floor(x / across), Math.floor(y / down));
  switch (kind) {
    // Long horizontal strokes: a lathe or a belt grinder leaves them, not pits.
    case "metal": return cell(9 * s, s) * 0.62 + cell(3 * s, s) * 0.38;
    // Fibres running down the grain, stretched along v where the pattern's lines run.
    case "wood": return cell(s, 9 * s) * 0.66 + cell(2 * s, 4 * s) * 0.34;
    case "bark": return cell(s, 6 * s) * 0.5 + cell(2 * s, 2 * s) * 0.5;
    // A woven grid: two crossing thread frequencies, not a random field.
    case "fabric": {
      const warp = Math.sin((x / s) * Math.PI);
      const weft = Math.sin((y / s) * Math.PI);
      return 0.5 + (warp * 0.5 + weft * 0.5) * 0.32 + (texelNoise(Math.floor(x / s), Math.floor(y / s)) - 0.5) * 0.36;
    }
    // Short strands lying along the body.
    case "hide": return cell(5 * s, s) * 0.7 + cell(2 * s, 2 * s) * 0.3;
    case "scale": return cell(3 * s, 3 * s) * 0.58 + cell(s, s) * 0.42;
    case "foliage": return cell(2 * s, 3 * s) * 0.6 + cell(s, s) * 0.4;
    // A thin sheet, so almost none: the veins come from the pattern, not from the grain.
    case "membrane": return cell(3 * s, 3 * s) * 0.5 + cell(s, s) * 0.5;
    default: return cell(2 * s, 2 * s) * 0.6 + cell(s, s) * 0.4;
  }
}

/** Box-filters a supersampled map down; normal maps are averaged as vectors, then renormalised. */
function downsample(image: Buffer, width: number, height: number, factor: number, normalMap: boolean): Buffer {
  const outWidth = Math.floor(width / factor);
  const outHeight = Math.floor(height / factor);
  const out = Buffer.alloc(outWidth * outHeight * 4);
  const samples = factor * factor;
  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      let red = 0, green = 0, blue = 0;
      for (let dy = 0; dy < factor; dy += 1) {
        const row = (y * factor + dy) * width;
        for (let dx = 0; dx < factor; dx += 1) {
          const at = (row + x * factor + dx) * 4;
          if (normalMap) {
            red += image[at] / 127.5 - 1;
            green += image[at + 1] / 127.5 - 1;
            blue += image[at + 2] / 127.5 - 1;
          } else {
            red += image[at];
            green += image[at + 1];
            blue += image[at + 2];
          }
        }
      }
      const to = (y * outWidth + x) * 4;
      if (normalMap) {
        const length = Math.hypot(red, green, blue) || 1;
        out[to] = Math.round((red / length) * 127.5 + 127.5);
        out[to + 1] = Math.round((green / length) * 127.5 + 127.5);
        out[to + 2] = Math.round((blue / length) * 127.5 + 127.5);
      } else {
        out[to] = Math.round(red / samples);
        out[to + 1] = Math.round(green / samples);
        out[to + 2] = Math.round(blue / samples);
      }
      out[to + 3] = 255;
    }
  }
  return out;
}

/** A separable box blur: wraps in x like the tiled map, clamps in y at the poles. */
function boxBlur(source: Float32Array, width: number, height: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const span = r * 2 + 1;
  const horizontal = new Float32Array(source.length);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let dx = -r; dx <= r; dx += 1) sum += source[row + ((dx % width) + width) % width];
    for (let x = 0; x < width; x += 1) {
      horizontal[row + x] = sum / span;
      sum += source[row + ((x + r + 1) % width)] - source[row + ((x - r + width) % width)];
    }
  }
  const output = new Float32Array(source.length);
  const rowAt = (y: number) => Math.min(height - 1, Math.max(0, y)) * width;
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let dy = -r; dy <= r; dy += 1) sum += horizontal[rowAt(dy) + x];
    for (let y = 0; y < height; y += 1) {
      output[y * width + x] = sum / span;
      sum += horizontal[rowAt(y + r + 1) + x] - horizontal[rowAt(y - r) + x];
    }
  }
  return output;
}

type Finish = {
  /** Colour in a crevice and on an exposed edge; multiplies a near-white detail map. */
  shadow: [number, number, number];
  light: [number, number, number];
  roughness: number;
  metalness: number;
  /** How much of the height field becomes normal-map relief. */
  slope: number;
  /** Occlusion written into a deep crevice. 1 would mean no occlusion at all. */
  occlusion: number;
  /** Extra roughness in crevices: rock, bark and cloth hold shadow, polished steel does not. */
  porosity: number;
  normalScale: number;
  /** Amplitude of the texel-level grit. Steel is nearly smooth; rock and bark are not. */
  grain: number;
  /** How far the albedo artefact may fall below white at the darkest part of the pattern. */
  albedoRange: number;
  /**
   * How many times the procedural pattern tiles around the model. Chosen against each pattern's
   * own frequency: tiling a 46-cycle fur pattern nine times puts it past the texel rate, where
   * it aliases into speckle instead of reading as fur.
   */
  repeat: number;
  /** Fur runs along the body, so its strand axis has to follow u rather than the height v. */
  swapAxes?: boolean;
  /**
   * How much of the pattern survives as relief after normalisation. Steel's noise is a polish
   * mark, not a landform; normalising every material to full range turned brushed metal into
   * carved wood.
   */
  patternDepth: number;
};

/**
 * One material finish per surface family. These are deliberately not neutral greys: a detail
 * map that only varies by a few percent is exactly what made every bake read as matte plastic.
 */
const FINISH: Record<MeshTextureKind, Finish> = {
  // A 5% albedo swing is invisible once it multiplies the plan's own paint, so every vehicle baked
  // as a flat colour. Panel lines and brushed streaks need a real value range; the low metalness
  // and tight normal scale keep it reading as painted metal, not sculpture.
  metal: { shadow: [0.70, 0.74, 0.82], light: [1.0, 1.0, 1.0], roughness: 0.34, metalness: 0.42, slope: 0.9, occlusion: 0.5, porosity: 0.04, normalScale: 0.4, grain: 0.05, albedoRange: 0.24, repeat: 6, patternDepth: 0.3 },
  wood: { shadow: [0.84, 0.7, 0.5], light: [1.02, 0.98, 0.9], roughness: 0.72, metalness: 0.02, slope: 2.2, occlusion: 0.42, porosity: 0.1, normalScale: 0.95, grain: 0.05, albedoRange: 0.2, repeat: 4, patternDepth: 0.85 },
  // Warm grey, not blue: the old crevice tint was [0.84, 0.88, 0.96], which painted every piece
  // of stone with a cold cast that read as plastic next to the authored sandstone and ochre.
  // Slope and grain were also three times what the height field carries, so the normal map
  // saturated into crushed-foil noise instead of reading as a carved surface.
  // Stone is mid-grey, not white: the old near-white tint left a 27% spread that vanished once
  // the detail map was multiplied by the plan's own stone colour, so every well and wall baked
  // as a smooth pale lump. Deep mortar shadow plus a wider albedo range is what makes courses
  // readable on a rim seen from above.
  rock: { shadow: [0.5, 0.5, 0.5], light: [0.97, 0.96, 0.93], roughness: 0.84, metalness: 0.03, slope: 1.5, occlusion: 0.34, porosity: 0.14, normalScale: 0.7, grain: 0.07, albedoRange: 0.42, repeat: 2, patternDepth: 0.68 },
  fabric: { shadow: [0.86, 0.86, 0.95], light: [1.0, 1.0, 1.0], roughness: 0.88, metalness: 0.01, slope: 1.6, occlusion: 0.52, porosity: 0.08, normalScale: 0.8, grain: 0.05, albedoRange: 0.1, repeat: 3, patternDepth: 0.6 },
  foliage: { shadow: [0.76, 0.89, 0.72], light: [1.01, 1.0, 0.93], roughness: 0.7, metalness: 0.01, slope: 2.6, occlusion: 0.38, porosity: 0.12, normalScale: 1.05, grain: 0.09, albedoRange: 0.16, repeat: 3, patternDepth: 0.85 },
  bark: { shadow: [0.72, 0.62, 0.5], light: [1.0, 0.98, 0.93], roughness: 0.82, metalness: 0.01, slope: 3.2, occlusion: 0.32, porosity: 0.16, normalScale: 1.25, grain: 0.13, albedoRange: 0.26, repeat: 3, patternDepth: 1 },
  hide: { shadow: [0.9, 0.84, 0.79], light: [1.0, 0.99, 0.96], roughness: 0.78, metalness: 0.02, slope: 1.2, occlusion: 0.55, porosity: 0.05, normalScale: 0.7, grain: 0.09, albedoRange: 0.2, repeat: 1, swapAxes: true, patternDepth: 0.46 },
  // A wing, fin or veil: pale and cool rather than warm like hide, with a light sheen instead of
  // fibrous roughness. On its own this is what stops a wing from baking as plush.
  membrane: { shadow: [0.8, 0.86, 0.95], light: [1.0, 1.0, 1.0], roughness: 0.4, metalness: 0.03, slope: 0.8, occlusion: 0.62, porosity: 0.02, normalScale: 0.45, grain: 0.03, albedoRange: 0.14, repeat: 2, patternDepth: 0.38 },
  scale: { shadow: [0.78, 0.89, 0.8], light: [1.0, 1.0, 0.96], roughness: 0.52, metalness: 0.06, slope: 2.2, occlusion: 0.44, porosity: 0.07, normalScale: 1.1, grain: 0.07, albedoRange: 0.2, repeat: 2, patternDepth: 0.9 },
  lava: { shadow: [0.76, 0.64, 0.54], light: [1.0, 0.97, 0.93], roughness: 0.6, metalness: 0.18, slope: 2.8, occlusion: 0.36, porosity: 0.18, normalScale: 1.15, grain: 0.09, albedoRange: 0.2, repeat: 2, patternDepth: 1 },
};

/**
 * The material family a prompt and body plan imply.
 *
 * The keyword nearest the head noun wins, not the first rule in the list. "A stone well with a
 * wooden roof" is a stone object; the old fixed priority saw "wooden" and painted masonry as
 * planks. Scanning for the earliest match is what lets a compound prompt describe one main
 * material and a different trim.
 */
export function textureKindForPrompt(prompt: string, family?: string): MeshTextureKind {
  const words = prompt.toLowerCase().replace(/[^a-z\s-]/g, " ").split(/\s+/).filter(Boolean);
  const rules: Array<[MeshTextureKind, RegExp]> = [
    ["lava", /^(lava|magma|molten|volcanic|ember|inferno|fire|flame)$/],
    ["scale", /^(dragon|drake|wyvern|lizard|reptile|serpent|snake|crocodile|scales?|scaly)$/],
    ["hide", /^(fox|wolf|dog|cat|bear|rabbit|bunny|horse|deer|sheep|animal|fur|furry|mane|plush|teddy|beast|creature|critter|brute|predator|mount|quadruped|horned|tailed|monster|hairy)$/],
    ["metal", /^(knight|armor|armour|armoured|armored|helmet|helm|bust|statue|bronze|steel|iron|silver|gold|golden|metal|metallic|sword|blade|shield|spear|axe|gauntlet|pauldron|car|truck|vehicle|robot|mech|engine|chrome|glossy)$/],
    ["wood", /^(wood|wooden|timber|plank|planks|crate|barrel|cottage|cabin|house|door|table|chair|bench)$/],
    ["bark", /^(tree|bark|trunk|log|branch|oak|pine)$/],
    ["foliage", /^(leaves|leaf|foliage|bush|shrub|hedge|vine|moss|grass)$/],
    ["fabric", /^(cloth|fabric|robe|tabard|cape|cloak|banner|flag|tent|sail|sweater|shirt|plaid|dress|coat)$/],
    ["rock", /^(rock|stone|boulder|golem|cliff|mountain|granite|rubble|castle|marble|well)$/],
  ];
  let best: { kind: MeshTextureKind; at: number } | null = null;
  for (const [kind, rule] of rules) {
    const at = words.findIndex((word) => rule.test(word));
    if (at >= 0 && (!best || at < best.at)) best = { kind, at };
  }
  if (best) return best.kind;
  if (family === "quadruped") return "hide";
  if (family === "weapon") return "metal";
  if (family === "tree") return "bark";
  if (family === "vehicle") return "metal";
  if (family === "humanoid") return "fabric";
  if (family === "building" || family === "furniture" || family === "crate") return "wood";
  return "rock";
}

function glowColor(prompt: string): [number, number, number] {
  const text = prompt.toLowerCase();
  if (/\b(lava|magma|molten|ember|inferno|fire|flame|volcanic)\b/.test(text)) return [255, 88, 14];
  if (/\b(galaxy|nebula|cosmic|star)\b/.test(text)) return [172, 96, 255];
  if (/\b(crystal|ice|frost|diamond)\b/.test(text)) return [116, 226, 255];
  if (/\b(circuit|hologram|neon|plasma|energy)\b/.test(text)) return [62, 218, 255];
  return [255, 150, 54];
}

function wantsEmission(prompt: string): boolean {
  return /\b(lava|magma|molten|ember|inferno|volcanic|fire|flame|glow|glowing|emissive|plasma|crystal|galaxy|nebula|cosmic|hologram|circuit|neon|energy)\b/i.test(prompt);
}

type BoxSamples = {
  /** The surface point each texel actually lands on, xyz. */
  positions: Float32Array;
  /** 1 where a triangle covers the texel. */
  coverage: Uint8Array;
  /** Surface code of the part that owns each covered texel; 0 means "plain". */
  materials: Uint8Array;
  /** Unit axis of the tile each texel was projected from. */
  normals: Float32Array;
  /** Interpolated authored colour of the surface behind each texel. */
  colors: Float32Array | null;
};

/** Unit outward axis of each box tile, in atlas order. */
const BOX_NORMALS: Array<[number, number, number]> = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

/**
 * Finds the real surface point behind every texel of the generated box unwrap.
 *
 * The cylindrical bake assumed the material wrapped around a vertical axis, so a horizontal face
 * got one texel row stretched across its whole area: the stone well's rim and the car's roof baked
 * into horizontal streaks. Here every triangle is projected onto the tile its normal faces, so a
 * flat top is rasterised at the same texel density as a wall. Each texel also records which part
 * owns it, which is what lets one bake put stone on a ring and wood on its roof.
 */
function rasteriseBox(
  geometry: MeshBakeGeometry,
  min: [number, number, number],
  max: [number, number, number],
  width: number,
  height: number,
): BoxSamples {
  const count = geometry.positions.length / 3;
  // The same layout addTextureToGlb writes, including the per-material slots, so the bake and
  // the exported UVs agree texel for texel.
  const atlas = boxAtlas(geometry.positions, geometry.indices, geometry.materials, min, max);
  const { centre, extent } = atlas;
  const positions = new Float32Array(width * height * 3);
  const radius = new Float32Array(width * height).fill(-Infinity);
  const coverage = new Uint8Array(width * height);
  const materials = new Uint8Array(width * height);
  const normals = new Float32Array(width * height * 3);
  const colors = geometry.colors ? new Float32Array(width * height * 3) : null;
  const vertexColors = geometry.colors;
  const indices = geometry.indices;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a >= count || b >= count || c >= count) continue;
    const ax = geometry.positions[a * 3], ay = geometry.positions[a * 3 + 1], az = geometry.positions[a * 3 + 2];
    const bx = geometry.positions[b * 3], by = geometry.positions[b * 3 + 1], bz = geometry.positions[b * 3 + 2];
    const cx = geometry.positions[c * 3], cy = geometry.positions[c * 3 + 1], cz = geometry.positions[c * 3 + 2];
    const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const face = boxFaceOf(nx, ny, nz);
    const norm = BOX_NORMALS[face];
    // The triangle's own material decides which slot it is painted in, so a texel can never
    // belong to two parts at once.
    const code = geometry.materials ? materialOfTriangle(geometry.materials, a, b, c) : 0;
    const rect = atlas.slots[face].get(code);
    if (!rect) continue;
    const [au, av] = boxSlotUv(ax, ay, az, face, rect, centre, extent);
    const [bu, bv] = boxSlotUv(bx, by, bz, face, rect, centre, extent);
    const [cu, cv] = boxSlotUv(cx, cy, cz, face, rect, centre, extent);
    // Texture space has v up, image rows grow downward.
    const pxA = au * width, pyA = (1 - av) * height;
    const pxB = bu * width, pyB = (1 - bv) * height;
    const pxC = cu * width, pyC = (1 - cv) * height;
    const area = (pxB - pxA) * (pyC - pyA) - (pxC - pxA) * (pyB - pyA);
    // A degenerate triangle covers no texel of this tile.
    if (Math.abs(area) < 1e-6) continue;
    const minX = Math.max(0, Math.floor(Math.min(pxA, pxB, pxC)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(pxA, pxB, pxC)));
    const minY = Math.max(0, Math.floor(Math.min(pyA, pyB, pyC)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(pyA, pyB, pyC)));
    for (let y = minY; y <= maxY; y += 1) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const w0 = ((pxB - px) * (pyC - py) - (pxC - px) * (pyB - py)) / area;
        const w1 = ((pxC - px) * (pyA - py) - (pxA - px) * (pyC - py)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
        const sx = w0 * ax + w1 * bx + w2 * cx;
        const sy = w0 * ay + w1 * by + w2 * cy;
        const sz = w0 * az + w1 * bz + w2 * cz;
        const index = y * width + x;
        // Where the body folds, several surfaces share one texel. The one furthest along the
        // tile's own axis is the one a camera would have seen.
        const outward = (sx - centre[0]) * norm[0] + (sy - centre[1]) * norm[1] + (sz - centre[2]) * norm[2];
        if (coverage[index] && outward <= radius[index]) continue;
        radius[index] = outward;
        coverage[index] = 1;
        positions[index * 3] = sx;
        positions[index * 3 + 1] = sy;
        positions[index * 3 + 2] = sz;
        normals[index * 3] = norm[0];
        normals[index * 3 + 1] = norm[1];
        normals[index * 3 + 2] = norm[2];
        materials[index] = code;
        if (colors && vertexColors) {
          for (let channel = 0; channel < 3; channel += 1) {
            colors[index * 3 + channel] = w0 * vertexColors[a * 3 + channel]
              + w1 * vertexColors[b * 3 + channel]
              + w2 * vertexColors[c * 3 + channel];
          }
        }
      }
    }
  }
  return { positions, coverage, materials, normals, colors };
}

/**
 * Bakes one set of maps for a generated mesh. Two paths share the same material finish:
 *
 * - With AI orbit views, the base colour is the full 360° painted atlas. It is mapped onto a
 *   generated cylindrical unwrap once, so the AI's face, fabric and armour detail stay sharp.
 * - Without views, the base map combines the authored part colours with the generated surface
 *   detail. Unused atlas space is filled with each face's average colour so there are no white
 *   gaps for filtering to reveal. If the mesh already has a full authored UV layout, it is kept.
 */
export function generateSurfaceTexture(
  glb: Buffer,
  prompt: string,
  options: SurfaceTextureOptions = {},
): SurfaceTextureResult {
  // Every build invents its own material from the seed. No prompt word selects a stock family,
  // and a second build of the same prompt gets a different surface.
  const baseMaterial = generateMaterial(prompt, options.materialSeed);
  const size = Math.max(128, Math.min(2048, Math.round(options.size ?? 512)));
  // A generated cylindrical unwrap spans the full 360° around the model in u and the full
  // height in v, so every texel is one point in space. Sampling the material there is what
  // removes the angular pinch that turned a chair's flat back into concentric swirls, and it
  // only works when the map is not tiled (repeat 1). Authoring UVs, which may have islands,
  // keep the tiled 2D pattern instead.
  const surface = meshSurfaceInfo(glb);
  const worldSpace = !surface?.hasAuthoredUvs;
  const repeat = Math.max(1, Math.min(16, Math.round(options.uvRepeat ?? (worldSpace ? 1 : baseMaterial.repeat))));
  const views = options.views360;
  const hasOrbit = Boolean(views && (views.back || views.left || views.right));
  // An AI atlas is already a photograph: two samples per texel is plenty, and a three-times
  // supersampled 360° atlas would be a 6k-wide buffer for no visible gain.
  const willAtlas = hasOrbit || Boolean(options.reference);
  const supersample = Math.max(1, Math.min(4, Math.round(options.supersample ?? 1)));
  const factor = willAtlas ? Math.min(2, supersample) : supersample;
  const bake = size * factor;
  // A full orbit is the richest source. Without the optional local view model, the AI's front
  // reference still becomes a real wrapped albedo instead of only vertex paint: the front keeps
  // its painted detail and the unseen side uses the subject's dominant body material.
  const atlas = hasOrbit && views
    ? build360Atlas(views, { columns: bake * 2, rows: bake })
    : options.reference
      ? buildWrapAtlas(options.reference, { columns: bake * 2, rows: bake, backBody: true })
      : null;
  const detailAtlas = atlas !== null && options.atlasColor === "detail";
  // The box layout is three tiles across and two down, so the map must be 3:2 for those tiles
  // to be square in texels. Baking it square stretched every face by 50% and was a large part
  // of what read as a wrong wrap. Authored islands are tiled in 2D, so they keep a square map;
  // the atlas path already supplies its own 2:1 dimensions.
  const boxSpace = !atlas && !surface?.hasAuthoredUvs;
  const width = atlas?.width ?? (boxSpace ? Math.round(bake * 1.5) : bake);
  const height = atlas?.height ?? bake;
  const pixels = width * height;
  // A texel covers half the surface at 1024 that it does at 512, so every filter that works in
  // pixels has to scale with the map. Without this the 1024 revision measured *less* relief
  // than the 512 bake, because the same one-pixel step saw a coarser height field.
  const scale = Math.max(0.5, Math.min(4, width / 512));
  const field = new Float32Array(pixels);
  const relief = new Float32Array(pixels);
  // Painted into the albedo and roughness only: a fracture should read as a dark seam, not turn
  // the whole surface into a field of ridges the way a height term would.
  const crack = new Float32Array(pixels);
  const samples = !atlas && worldSpace && surface
    ? rasteriseBox(meshBakeGeometry(glb) ?? { positions: new Float32Array(0), normals: null, indices: new Uint32Array(0), materials: null, colors: null }, surface.min, surface.max, width, height)
    : null;
  // The old procedural map was a grayscale multiplier over COLOR_0, which made most of the
  // atlas look blank and left viewers without vertex-colour support with an untextured model.
  // When authored colours exist, bake them into the albedo and stop multiplying them a second
  // time in the shader.
  const bakedColors = Boolean(samples?.colors);
  // Surface codes still tell parts apart, but they no longer select a stock material. Each code
  // gets a small variation of the same build-generated material, so a roof and the wall under it
  // read as one object made in one sitting rather than as wood from one library and stone from
  // another.
  const materialForCode = (code: number): GeneratedMaterial => materialVariant(baseMaterial, code & 7);
  const kindIndex = new Uint8Array(pixels);
  // Reused per texel: generatedField reads it immediately and keeps nothing.
  const texelNormal: [number, number, number] = [0, 1, 0];
  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x += 1) {
        const u = (x + 0.5) / width;
        const index = y * width + x;
        const code = samples ? samples.materials[index] : 0;
        kindIndex[index] = code;
        const texMaterial = materialForCode(code);
        // Fur-like generated material can run along the body, so its pattern is sampled with
        // the axes swapped when the build's seed chose that orientation.
        const su = texMaterial.swapAxes ? v : u;
        const sv = texMaterial.swapAxes ? u : v;
        if (atlas) {
        const at = index * 4;
        const luminance = (atlas.data[at] * 0.2126 + atlas.data[at + 1] * 0.7152 + atlas.data[at + 2] * 0.0722) / 255;
        // A painted atlas carries the large shapes and colours, but its own surface is often a
        // smooth wash. The material's strand, weave or scale pattern still belongs on top: that
        // is what makes fur read as fur and steel as brushed metal at arm's length.
        if (detailAtlas) {
          const materialPattern = generatedField(texMaterial, su * 3.1, sv * 3.1, 0.5, [0, 0, 1]).tone;
          field[index] = clamp01(luminance * 0.7 + materialPattern * 0.3);
        } else {
          field[index] = luminance;
        }
      } else if (samples) {
        if (!samples.coverage[index]) {
          // Atlas space no triangle owns. Leaving it neutral keeps the unused half of the map
          // from bleeding noise onto the model through mip filtering.
          field[index] = 0.9;
          relief[index] = 0.5;
          continue;
        }
        // Evaluate the material at the surface point this texel actually covers, which is what
        // keeps the grain on the geometry instead of on an imagined cylinder.
        const px = samples.positions[index * 3];
        const py = samples.positions[index * 3 + 1];
        const pz = samples.positions[index * 3 + 2];
        // The generated field is sampled at the surface point this texel covers, so its flow,
        // plates and veins stay on the geometry instead of sliding across the unwrap.
        texelNormal[0] = samples.normals[index * 3];
        texelNormal[1] = samples.normals[index * 3 + 1];
        texelNormal[2] = samples.normals[index * 3 + 2];
        const surfaceField = generatedField(texMaterial, px, py, pz, texelNormal);
        field[index] = surfaceField.tone;
        relief[index] = surfaceField.relief;
        crack[index] = surfaceField.crack * texMaterial.porosity;
      } else {
        // Authored UV islands: sample the generated field on a plane in UV space and tile it.
        const generated = generatedField(texMaterial, su * 3.2 + 0.31, sv * 3.2 + 0.17, 0.5, [0, 0, 1]);
        field[index] = generated.tone;
        relief[index] = generated.relief;
      }
    }
  }
  if (atlas) {
    // A painted reference is a lit photograph: only its high-frequency detail is height. Using
    // raw luminance as height turned the studio key light into a ridge across the whole model.
    const broad = boxBlur(field, width, height, Math.max(2, Math.round(Math.min(width, height) * 0.02)));
    for (let index = 0; index < pixels; index += 1) relief[index] = clamp01(0.5 + (field[index] - broad[index]) * 2.6);
  } else {
    // Normalise to the pattern's own range. Metal's noise sits near 0.79 and bark's near 0.65,
    // so any fixed stretch around 0.5 saturated one material and flattened the other.
    const sampled: number[] = [];
    const stride = Math.max(1, Math.floor(pixels / 40_000));
    for (let index = 0; index < pixels; index += stride) {
      // Neutral filler is not part of the pattern's range, so it must not stretch the scale.
      if (samples && !samples.coverage[index]) continue;
      sampled.push(relief[index]);
    }
    sampled.sort((a, b) => a - b);
    const low = sampled.length ? sampled[Math.floor(sampled.length * 0.03)] : 0.4;
    const high = sampled.length ? sampled[Math.min(sampled.length - 1, Math.floor(sampled.length * 0.97))] : 0.6;
    const span = Math.max(0.05, high - low);
    // Normalisation gives every pattern the same range so the filters below behave; each texel's
    // own material then decides how much of that range becomes relief, which is why a steely panel
    // next to a fabric one no longer shares one landform.
    for (let index = 0; index < pixels; index += 1) {
      relief[index] = clamp01((relief[index] - low) / span);
    }
  }
  // Texel-scale grain. The generated field is smooth over tens of texels, so even three octaves
  // only vary over ~45 px per cell; without this there is no gradient at the scale a normal map
  // is read. The micro lattice is generated from the same material seed, so it varies per build.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const texMaterial = materialForCode(kindIndex[index]);
      if (!atlas) relief[index] = clamp01(0.5 + (relief[index] - 0.5) * texMaterial.patternDepth);
      const grain = atlas ? 0.05 : texMaterial.grain;
      const micro = (generatedMicro(texMaterial, x, y, scale) - 0.5) * grain * 1.7;
      const grit = (texelNoise(x, y) - 0.5) * grain * 0.7;
      relief[index] = clamp01(relief[index] + micro + grit);
    }
  }
  // Blurred just enough that the grain reads as surface rather than aliasing into speckle.
  const softened = boxBlur(relief, width, height, Math.max(1, Math.round(0.7 * scale)));
  // Two radii of cavity: fine pits, plus the broad grooves a hand could actually feel.
  const fineBlur = boxBlur(relief, width, height, Math.max(1, Math.round(1.6 * scale)));
  const midBlur = boxBlur(relief, width, height, Math.max(2, Math.round(7 * scale)));
  const cavity = new Float32Array(pixels);
  for (let index = 0; index < pixels; index += 1) {
    cavity[index] = clamp01(0.5 + (relief[index] - fineBlur[index]) * 2.4 + (relief[index] - midBlur[index]) * 1.8);
  }

  const base = atlas && !detailAtlas ? Buffer.from(atlas.data) : Buffer.alloc(pixels * 4);
  const normal = Buffer.alloc(pixels * 4);
  const orm = Buffer.alloc(pixels * 4);
  const emissive = Buffer.alloc(pixels * 4);
  const glow = wantsEmission(prompt) ? glowColor(prompt) : null;
  let emissivePixels = 0;

  const at = (x: number, y: number): number =>
    ((y % height + height) % height) * width + ((x % width + width) % width);
  // COLOR_0 values are linear in glTF. A PNG is interpreted as sRGB, so encode them before
  // writing; otherwise the full-colour atlas reads much darker than the painted mesh did.
  const encodeSrgb = (value: number): number => {
    const c = clamp01(value);
    const encoded = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(encoded * 255);
  };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = at(x, y);
      const offset = pixel * 4;
      if (samples && !samples.coverage[pixel]) {
        // Unused atlas space gets the face's average colour below. A neutral normal and no
        // occlusion make the filler safe for mipped samples at the edge of a UV island.
        base[offset] = 255;
        base[offset + 1] = 255;
        base[offset + 2] = 255;
        base[offset + 3] = 255;
        normal[offset] = 128;
        normal[offset + 1] = 128;
        normal[offset + 2] = 255;
        normal[offset + 3] = 255;
        orm[offset] = 255;
        orm[offset + 1] = Math.round(clamp01(baseMaterial.roughness) * 255);
        orm[offset + 2] = Math.round(clamp01(baseMaterial.metalness) * 255);
        orm[offset + 3] = 255;
        continue;
      }
      const value = field[pixel];
      // Each texel uses the generated variation of the part's surface code.
      const texMaterial = materialForCode(kindIndex[pixel]);
      // 0 is a deep crevice, 1 an exposed edge. This is what gives the surface readable form
      // at miniature scale; an even coat of paint is what the old bake produced.
      const exposure = cavity[pixel];
      // Hue follows the surface detail, not only the occlusion, using the build's own shadow and
      // light colours rather than a stock material ramp.
      const tone = clamp01(0.5 + (relief[pixel] - 0.5) * 1.1 + (exposure - 0.5) * 0.5);
      const tint = (channel: number): number =>
        texMaterial.shadow[channel] + (texMaterial.light[channel] - texMaterial.shadow[channel]) * tone;
      let hot = 0;
      if (glow) {
        // The AI's own highlights become the glow source on a painted atlas; the generated field
        // supplies the hot network on a procedural bake.
        hot = atlas
          ? smoothstep(0.72, 0.98, value) * 0.82
          : smoothstep(0.84, 0.99, value) * 0.9;
      }
      if (samples?.colors && !atlas) {
        // Bake the planned part colours and the generated surface finish into one complete
        // albedo. This is what makes the texture self-contained in Roblox Studio and any other
        // glTF viewer, instead of relying on COLOR_0 to turn a mostly white map into a model.
        const authored = samples.colors;
        const detail = clamp01(0.58 + relief[pixel] * 0.52);
        const carve = 1 - crack[pixel] * 0.35;
        const occlusionShade = 0.8 + exposure * 0.2;
        for (let channel = 0; channel < 3; channel += 1) {
          base[offset + channel] = encodeSrgb(authored[pixel * 3 + channel] * detail * carve * occlusionShade);
        }
        base[offset + 3] = 255;
      } else if (!atlas || detailAtlas) {
        // The detail map multiplies COLOR_0, so it stays near white — but "near white" still
        // needs real range. Contrast plus the generated material's hue in the crevices gives
        // the surface something to catch.
        const detail = clamp01(0.98 - texMaterial.albedoRange * (1 - relief[pixel]));
        const carve = 1 - crack[pixel] * 0.32;
        base[offset] = Math.round(clamp01(detail * tint(0) * carve) * 255);
        base[offset + 1] = Math.round(clamp01(detail * tint(1) * carve) * 255);
        base[offset + 2] = Math.round(clamp01(detail * tint(2) * carve) * 255);
        base[offset + 3] = 255;
      } else {
        // A painted atlas already carries the artist's colour. Only occlusion and a little
        // relief-driven luminance are added, so the paint is not shaded twice.
        const lift = 1 + (relief[pixel] - 0.5) * 0.12;
        const shade = 0.78 + 0.22 * exposure;
        base[offset] = Math.round(clamp01((atlas!.data[offset] / 255) * shade * lift) * 255);
        base[offset + 1] = Math.round(clamp01((atlas!.data[offset + 1] / 255) * shade * lift) * 255);
        base[offset + 2] = Math.round(clamp01((atlas!.data[offset + 2] / 255) * shade * lift) * 255);
        base[offset + 3] = 255;
      }

      // Normals come from the height field, never from the atlas's own lighting: a lit
      // photograph used as height turns the studio key light into a fake ridge across the model.
      const dx = (softened[at(x - 1, y)] - softened[at(x + 1, y)]) * texMaterial.slope * scale;
      const dy = (softened[at(x, y - 1)] - softened[at(x, y + 1)]) * texMaterial.slope * scale;
      const length = Math.hypot(-dx, -dy, 1);
      normal[offset] = Math.round((-dx / length) * 127.5 + 127.5);
      normal[offset + 1] = Math.round((-dy / length) * 127.5 + 127.5);
      normal[offset + 2] = Math.round((1 / length) * 127.5 + 127.5);
      normal[offset + 3] = 255;

      // glTF reads occlusion from red, roughness from green and metalness from blue. Occlusion is
      // multi-radius cavity occlusion, not a one-pixel difference: crevices hold shadow and
      // exposed edges stay clean, which is most of what makes a bake look expensive.
      const roughness = texMaterial.roughness
        + (0.5 - exposure) * (0.22 + texMaterial.porosity)
        + (relief[pixel] - 0.5) * 0.12
        + crack[pixel] * 0.14;
      orm[offset] = Math.round(clamp01(texMaterial.occlusion + (1 - texMaterial.occlusion) * exposure - crack[pixel] * 0.3) * 255);
      orm[offset + 1] = Math.round(clamp01(roughness) * 255);
      orm[offset + 2] = Math.round(clamp01(texMaterial.metalness + (relief[pixel] - 0.5) * 0.16) * 255);
      orm[offset + 3] = 255;

      if (hot > 0.01) {
        emissive[offset] = Math.round(glow![0] * hot);
        emissive[offset + 1] = Math.round(glow![1] * hot);
        emissive[offset + 2] = Math.round(glow![2] * hot);
        emissive[offset + 3] = 255;
        emissivePixels += 1;
      }
    }
  }

  if (samples) {
    // Box atlas space has six tiles. Fill every texel no triangle owns with that tile's average
    // baked colour, not white. This removes the large blank regions that read as missing
    // texture, and gives bilinear/mip taps around an island a matching colour to fade into.
    const sums = new Float64Array(18);
    const counts = new Uint32Array(6);
    for (let y = 0; y < height; y += 1) {
      const row = 1 - Math.min(1, Math.floor(((y + 0.5) / height) * 2));
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        if (!samples.coverage[pixel]) continue;
        const face = row * 3 + Math.min(2, Math.floor(((x + 0.5) / width) * 3));
        const offset = pixel * 4;
        counts[face] += 1;
        for (let channel = 0; channel < 3; channel += 1) sums[face * 3 + channel] += base[offset + channel];
      }
    }
    const filler = new Float64Array(18);
    for (let face = 0; face < 6; face += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        filler[face * 3 + channel] = counts[face]
          ? Math.round(sums[face * 3 + channel] / counts[face])
          : 255;
      }
    }
    for (let y = 0; y < height; y += 1) {
      const row = 1 - Math.min(1, Math.floor(((y + 0.5) / height) * 2));
      for (let x = 0; x < width; x += 1) {
        const pixel = y * width + x;
        if (samples.coverage[pixel]) continue;
        const face = row * 3 + Math.min(2, Math.floor(((x + 0.5) / width) * 3));
        const offset = pixel * 4;
        base[offset] = filler[face * 3];
        base[offset + 1] = filler[face * 3 + 1];
        base[offset + 2] = filler[face * 3 + 2];
        base[offset + 3] = 255;
      }
    }
  }

  // Resolve the supersampled bake. Everything above ran at `bake` pixels per tile, so the
  // downsample is what turns those extra samples into clean edges instead of softer ones.
  const outWidth = Math.floor(width / factor);
  const outHeight = Math.floor(height / factor);
  const resample = (image: Buffer, normalMap = false): Buffer =>
    factor > 1 ? downsample(image, width, height, factor, normalMap) : image;
  const basePng = encodePng(outWidth, outHeight, resample(base), 6);
  const normalPng = encodePng(outWidth, outHeight, resample(normal, true), 6);
  const ormPng = encodePng(outWidth, outHeight, resample(orm), 6);
  const emissivePng = emissivePixels > 0 ? encodePng(outWidth, outHeight, resample(emissive), 6) : undefined;
  const textured = addTextureToGlb(glb, basePng, {
    normalPng,
    ormPng,
    emissivePng,
    normalScale: baseMaterial.normalScale,
    // A painted 360 atlas is laid out for the cylindrical wrap it was built for. The procedural
    // bake uses the box unwrap, which is what keeps flat tops from collapsing to a texel row.
    projection: atlas ? "cylindrical" : "box",
    // Authored islands still win; without them the procedural bake now owns a box layout.
    uvMode: atlas ? "cylindrical" : surface?.hasAuthoredUvs ? "auto" : "box",
    // A painted atlas carries its own colours; the procedural atlas now bakes the planned
    // per-vertex colours too. Only a tiled detail map still needs COLOR_0 to supply colour.
    preserveVertexColors: bakedColors ? false : !atlas || detailAtlas,
    uvRepeat: atlas ? 1 : repeat,
  });
  if (!textured.changed) throw new Error("The surface maps could not be unwrapped onto that mesh.");
  if (textured.uvs === "none") throw new Error("The surface maps could not be assigned a UV layout.");
  return {
    glb: textured.glb,
    kind: baseMaterial.id,
    method: `${atlas ? `${hasOrbit ? "ai-360" : "ai-front"}${detailAtlas ? "-detail" : ""}` : `generated ${baseMaterial.id}`}${emissivePng ? "+emission" : ""}`,
    emissive: Boolean(emissivePng),
    uv: textured.uvs,
    aiPainted: Boolean(atlas),
  };
}
