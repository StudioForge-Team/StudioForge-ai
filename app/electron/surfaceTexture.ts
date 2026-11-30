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
 * When a build carries reference orbit views (an upload), they become a real full-colour
 * 360° atlas instead of being averaged down into vertex colours. Without one, the trained
 * material maps are the surface; no rear or side view is painted for a text build.
 */
import { addTextureToGlb, boxAtlas, boxFaceOf, boxSlotUv, build360Atlas, buildWrapAtlas, createOrbitSampler, encodePng, materialOfTriangle, meshBakeGeometry, meshSurfaceInfo, type MeshBakeGeometry, type RgbaImage, type Texture360Views } from "./meshTexture";
import { meshTextureValue, type MeshTextureKind } from "./meshTextures";
import { bodyFamilyForPrompt, familyForPrompt, familyForSurfaceCode, generateMaterial, generatedField, generatedMicro, materialForSurface, promptSurfaceClass, type GeneratedMaterial, type SurfaceFamily } from "./generatedMaterial";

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
  /** Reference orbit views from an upload. An orbit is preferred; a front-only set falls back. */
  views360?: Texture360Views;
  /** An uploaded front reference, used when no orbit views are installed or available. */
  reference?: RgbaImage;
  /**
   * Full colour is right when the geometry followed the reference. Planned bodies keep their
   * authored part materials, so the same view is baked as a near-white luminance detail map
   * instead of replacing steel, cloth and leather with the camera's background.
   */
  atlasColor?: "full" | "detail";
  /** Vertex colour has already been projected from the model's painted front/rear/side views. */
  aiViews?: boolean;
  /** 0–1 material detail: thin/soft surfaces at the low end, pronounced grain and weave at the high end. */
  materialDetail?: number;
  /** -1–1 roughness trim, applied after the trained material's own roughness. */
  surfaceRoughness?: number;
  /** 0–1 realism: calmer normals and subtler stylisation at the top end. */
  realism?: number;
  /** 0–1 variation: more per-texel breakup without changing the material family. */
  textureVariation?: number;
  /**
   * The family used for cells with no authored surface code. Omit to read the prompt; pass
   * "plain" when the prompt named no material so a recipe's category look cannot leak in.
   */
  promptFamily?: SurfaceFamily;
  /** Family for the planner's unclassified body cells, separate from accessory materials. */
  bodyFamily?: SurfaceFamily;
  /** Compact class for unclassified cells (glass 12, leather 13 …), selected from prompt words. */
  promptSurfaceClass?: number | null;
};

export type SurfaceTextureResult = {
  glb: Buffer;
  /** Id of the generated material, not a stock material family. */
  kind: string;
  method: string;
  emissive: boolean;
  /** Whether the mesh's own authored UV layout survived, or a generated unwrap was added. */
  uv: "preserved" | "cylindrical" | "front" | "box" | "mixed";
  /** True when the base colour came from reference views or a reference image. */
  aiPainted: boolean;
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * One median authored colour per surface code, ignoring unused atlas space. The trained colour
 * field carries several near shades per part; baking each face's own shade produced the flat
 * block mosaic, while one colour per part keeps the part identity and lets the material detail
 * supply the variation.
 */
export function medianColourByCode(
  colors: Float32Array,
  codes: Uint8Array,
  coverage: Uint8Array,
  count: number,
): Map<number, [number, number, number]> {
  const buckets = new Map<number, number[][]>();
  const stride = Math.max(1, Math.floor(count / 60_000));
  for (let index = 0; index < count; index += stride) {
    if (!coverage[index]) continue;
    const code = codes[index];
    let bucket = buckets.get(code);
    if (!bucket) {
      bucket = [[], [], []];
      buckets.set(code, bucket);
    }
    bucket[0].push(colors[index * 3]);
    bucket[1].push(colors[index * 3 + 1]);
    bucket[2].push(colors[index * 3 + 2]);
  }
  const median = (values: number[]): number => {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? 0;
  };
  const result = new Map<number, [number, number, number]>();
  for (const [code, channels] of buckets) {
    result.set(code, [median(channels[0]), median(channels[1]), median(channels[2])]);
  }
  return result;
}

/**
 * The colour field inside one unclassified surface code can contain a character's skin, hair,
 * shirt and shoes. Collapsing that code to one median turns all four into one flat red region.
 * Median-cut keeps the large authored colour regions and their boundaries while still removing
 * the per-face near-shade mosaic that direct COLOR_0 baking produced.
 */
export function quantiseColourByCode(
  colors: Float32Array,
  codes: Uint8Array,
  coverage: Uint8Array,
  count: number,
  code: number,
  maxColours = 20,
  minRange = 0.06,
): { palette: Array<[number, number, number]>; indices: Uint8Array } | null {
  const stride = Math.max(1, Math.floor(count / 160_000));
  const samples: number[] = [];
  for (let index = 0; index < count; index += stride) {
    if (coverage[index] && codes[index] === code) samples.push(index);
  }
  if (!samples.length) return null;
  type Bucket = { pixels: number[]; range: number };
  const channelRange = (pixels: number[], channel: number): [number, number] => {
    let low = Infinity;
    let high = -Infinity;
    for (const pixel of pixels) {
      const value = colors[pixel * 3 + channel];
      if (value < low) low = value;
      if (value > high) high = value;
    }
    return [low, high];
  };
  const bucketRange = (pixels: number[]): number => {
    let range = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const [low, high] = channelRange(pixels, channel);
      range = Math.max(range, high - low);
    }
    return range;
  };
  const buckets: Bucket[] = [{ pixels: samples, range: bucketRange(samples) }];
  while (buckets.length < maxColours) {
    let widest = -1;
    let widestRange = minRange;
    for (let index = 0; index < buckets.length; index += 1) {
      if (buckets[index].pixels.length >= 12 && buckets[index].range > widestRange) {
        widest = index;
        widestRange = buckets[index].range;
      }
    }
    if (widest < 0) break;
    const bucket = buckets[widest];
    let splitChannel = 0;
    let splitRange = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const [low, high] = channelRange(bucket.pixels, channel);
      if (high - low > splitRange) {
        splitRange = high - low;
        splitChannel = channel;
      }
    }
    bucket.pixels.sort((a, b) => colors[a * 3 + splitChannel] - colors[b * 3 + splitChannel]);
    const middle = Math.floor(bucket.pixels.length / 2);
    const left = bucket.pixels.slice(0, middle);
    const right = bucket.pixels.slice(middle);
    if (!left.length || !right.length) break;
    buckets.splice(widest, 1, { pixels: left, range: bucketRange(left) }, { pixels: right, range: bucketRange(right) });
  }
  const palette: Array<[number, number, number]> = buckets.map((bucket) => {
    const sum = [0, 0, 0];
    for (const pixel of bucket.pixels) {
      sum[0] += colors[pixel * 3];
      sum[1] += colors[pixel * 3 + 1];
      sum[2] += colors[pixel * 3 + 2];
    }
    const scale = 1 / bucket.pixels.length;
    return [sum[0] * scale, sum[1] * scale, sum[2] * scale];
  });
  const indices = new Uint8Array(count);
  for (let index = 0; index < count; index += 1) {
    if (!coverage[index] || codes[index] !== code) continue;
    let best = 0;
    let bestDistance = Infinity;
    for (let slot = 0; slot < palette.length; slot += 1) {
      const dr = colors[index * 3] - palette[slot][0];
      const dg = colors[index * 3 + 1] - palette[slot][1];
      const db = colors[index * 3 + 2] - palette[slot][2];
      const distance = dr * dr + dg * dg + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = slot;
      }
    }
    indices[index] = best;
  }
  return { palette, indices };
}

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
  // Eight direct hash calls. The obvious `corner(dx, dy, dz)` closure allocated a function for
  // every noise sample; the bake takes millions of samples, so that version spent a large part
  // of the profile in closure allocation and calls rather than in the hash itself.
  const z0 = zi * 7919;
  const z1 = z0 + 7919;
  const y0 = yi + zi * 104729;
  const y1 = y0 + 104729;
  const c000 = texelNoise(xi + z0, y0);
  const c100 = texelNoise(xi + 1 + z0, y0);
  const c010 = texelNoise(xi + z0, y0 + 1);
  const c110 = texelNoise(xi + 1 + z0, y0 + 1);
  const c001 = texelNoise(xi + z1, y1);
  const c101 = texelNoise(xi + 1 + z1, y1);
  const c011 = texelNoise(xi + z1, y1 + 1);
  const c111 = texelNoise(xi + 1 + z1, y1 + 1);
  const c00 = c000 + (c100 - c000) * sx;
  const c10 = c010 + (c110 - c010) * sx;
  const c01 = c001 + (c101 - c001) * sx;
  const c11 = c011 + (c111 - c011) * sx;
  const low = c00 + (c10 - c00) * sy;
  const high = c01 + (c11 - c01) * sy;
  return low + (high - low) * sz;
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

/**
 * Whether a face reads as horizontal for grain purposes.
 *
 * The old test was `|ny| > 0.55`. A voxel-built tabletop is terraced, so its slopes sit right on
 * that threshold and the grain axis flipped every few texels; once a renderer read the normal map
 * the tabletop baked as a waffle grid. The dominant axis is stable on a slope and still turns the
 * corner on a leg.
 */
const upwardFace = (normal: [number, number, number] | null | undefined): boolean =>
  !normal || Math.abs(normal[1]) >= Math.max(Math.abs(normal[0]), Math.abs(normal[2]));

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
  const horizontal = upwardFace(normal);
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
      // Geometry already carries the block structure on a wall, a plinth and every stone in a
      // well. Painting another full-contrast brick grid on top of it turned those stones into
      // striped candy; the stencil now only shades the joints and breaks the block value.
      const block = 0.74 + hash2(row, col) * 0.26;
      const pit = (detail - 0.5) * 0.08;
      const tone = block * (0.62 + 0.38 * face) + pit * 0.6;
      const relief = 0.42 + 0.58 * face * block + pit;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "wood": {
      // Broad timber first, boards second: a chair leg is not a stack of six short blocks. The
      // old 15.5 cm board pitch put several differently toned seams across every small part and
      // read as a pile of caramel chunks. A 32 cm pitch keeps seams on real panels while a leg
      // stays one continuous piece of timber.
      const board = 0.34;
      // Grain follows the long axis of the part, not the UV chart. A chair leg is vertical,
      // so its grain runs along Y; a tabletop is horizontal, so its grain runs along X. This
      // matters most on a multi-part prop where a fixed world axis would turn every leg into
      // a striped stump and every top into an untextured slab. The dominant normal selects the
      // face's in-plane cross-grain direction; `along` is the grain direction itself.
      const grainRunsUp = !horizontal;
      const acrossAxis = grainRunsUp
        ? (normal && Math.abs(normal[0]) > Math.abs(normal[2]) ? z : x)
        : z;
      const along = grainRunsUp ? y : x;
      // A board seam runs *with* the grain, not across it. Index by the cross-grain axis so
      // vertical parts get vertical seams and a tabletop gets seams between planks running
      // along its length. A narrow, shallow seam reads as a glue line, not a black grid.
      const index = Math.floor(acrossAxis / board);
      const inBoard = fract(acrossAxis / board);
      const seam = Math.min(inBoard, 1 - inBoard) * board;
      const seamTone = smoothstep(0.0015, 0.006, seam);
      // Real flat-sawn grain is a set of irregular latewood lines, not a smooth sine wave.
      // Warp the ring phase at two scales and make the dark latewood narrow, so the surface
      // reads as timber at arm's length instead of a caramel marble. The coarse phase is in
      // cycles across the grain; 46 rad/unit gives roughly seven rings in a 10 cm leg, which
      // is what survives a 512 px bake without aliasing into stripes.
      const ringWarp = (detail - 0.5) * 1.7
        + (noise3(acrossAxis * 2.3 + 5.1, along * 0.42 + 2.7, 0.9) - 0.5) * 2.4;
      const ringPhase = acrossAxis * 72 + ringWarp + hash2(index, 5) * 6.2;
      const ring = 0.5 + 0.5 * Math.sin(ringPhase);
      const latewood = Math.pow(ring, 5);
      // Long, low-frequency fibres follow the grain and break up the ring spacing without
      // becoming one-pixel grit. A second, much weaker fibre adds the fine pore direction.
      const fibre = grainRunsUp
        ? noise3(x * 16 + 4.1, y * 2.6, z * 16)
        : noise3(x * 2.6, y * 16 + 4.1, z * 16);
      const pore = grainRunsUp
        ? noise3(x * 56 + 8.3, y * 6.5, z * 56)
        : noise3(x * 6.5, y * 56 + 8.3, z * 56);
      const grain = clamp01(0.70 + (1 - latewood) * 0.28 + (fibre - 0.5) * 0.07 + (pore - 0.5) * 0.025);
      const knotX = fract(along * 3.7 + 0.31) - 0.5;
      const knotY = fract(acrossAxis * 3.1 + 0.17) - 0.5;
      const knot = Math.max(0, 1 - Math.hypot(knotX, knotY) * 9) * (hash2(index, 11) > 0.86 ? 1 : 0);
      // Neighbouring boards are the same species, not a patchwork of unrelated planks. Keep a
      // little tonal variation for a real panel glue-up, but no board-to-board colour jumps.
      const boardTone = 0.88 + hash2(index, 3) * 0.12;
      const tone = boardTone * grain * (0.84 + 0.16 * seamTone) * (1 - knot * 0.28);
      const relief = (0.54 + 0.46 * seamTone) * grain - knot * 0.18;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "fabric": {
      // Cloth is a soft, slightly irregular surface, not a printed lattice. A high-frequency
      // weave aliases into diagonal moiré when the map is viewed at any distance and reads as
      // burlap. Two low-frequency fibre fields give soft folds and a faint direction instead,
      // while the generated material's own micro-normal supplies the fine tooth up close.
      const across = horizontal ? z : y;
      const fold = noise3(x * 3.4 + 1.7, y * 5.2, z * 3.4);
      const fibre = noise3(x * 9.5, across * 9.5 + 4.3, z * 9.5);
      const tone = 0.84 + (fold - 0.5) * 0.09 + (fibre - 0.5) * 0.055 + (detail - 0.5) * 0.035;
      const relief = 0.48 + (fold - 0.5) * 0.22 + (fibre - 0.5) * 0.12;
      return { tone: clamp01(tone), relief: clamp01(relief) };
    }
    case "metal": {
      // Brushed plate: long streaks, a subtle panel seam and a bright bevel along it. On a
      // horizontal panel the streaks run across the face; on a body side they run vertically,
      // which is how brushed and rolled sheet actually reads.
      // Panel seams run vertically on a face, not diagonally; the old (x + z) / 2 axis turned
      // every door into a herringbone of joints that do not match its own frame.
      const plate = 0.34;
      const seamAxis = horizontal ? z : x;
      const seam = Math.min(fract(seamAxis / plate), 1 - fract(seamAxis / plate)) * plate;
      const edge = smoothstep(0.004, 0.018, seam);
      // Rolled sheet is read by its brush: thousands of thin lines along the roll direction,
      // not soft clouds. Squash the noise across the streak so each line is a texel or two wide
      // and centimetres long; the old 7/30 Hz field baked as denim.
      const brush = horizontal
        ? 0.9 + (noise3(x * 4, y * 320, z * 320) - 0.5) * 0.13
        : 0.9 + (noise3(x * 320, y * 4, z * 320) - 0.5) * 0.13;
      const tone = brush * (0.78 + 0.22 * edge);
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
 * A structured stencil for the compact material classes written by the planner. This is what
 * makes a wooden door read as boards instead of a brown cloud: the generated neural material
 * supplies the palette and PBR response, while this layer contributes the material's visible
 * structure. Codes without a meaningful stencil deliberately return null rather than forcing
 * planks or tartan onto leather, ceramic or glass.
 */
function structuredKindForCode(code: number): MeshTextureKind | null {
  switch (code) {
    // Wood is the one family where the stencil is useful on every part: planks and grain run
    // with the geometry and read correctly from a door or a chair leg. Keep the strong masonry
    // / brushed-panel stencils only for their dedicated classes; applying them to a chair's
    // accent stone and metal turned a leather armchair into a patchwork of grids.
    case 1: case 21: case 22: return "wood";
    case 20: return "rock";
    case 11: return "metal";
    case 13: return "hide";
    default: return null;
  }
}

/**
 * The structural stencil for a texel. An unclassified body cell (code 0) has no planner code,
 * but the prompt still names the object's material. Without this fallback a wooden chair was
 * mostly code 0 and therefore had no wood stencil at all: its grain came from the generic
 * warped field, which baked as brown fur. Family is the missing input, not a new material.
 */
function structuralStencil(code: number, family: SurfaceFamily): MeshTextureKind | null {
  const mapped = structuredKindForCode(code);
  if (mapped) return mapped;
  // The family is the material the part is actually made from, even when the planner only had a
  // broad code for it. Using it for every part is what gives cloth its weave and fur its strands;
  // before this only code 0/1/11 reached a stencil, so a cloth shirt and a leather shoe both fell
  // back to the same isotropic noise normal.
  if (family === "wood") return "wood";
  if (family === "stone") return "rock";
  if (family === "metal") return "metal";
  if (family === "cloth") return "fabric";
  if (family === "fur") return "hide";
  if (family === "scale") return "scale";
  if (family === "leaf") return "foliage";
  if (family === "membrane") return "membrane";
  return null;
}

/**
 * Overlapping roof courses.
 *
 * The generated material carries a `weave` term that is a product of two perpendicular sine
 * stripes - exactly a lattice - and on a roof it baked as woven basketwork instead of shingles.
 * This field replaces it for the roof family: staggered rows, a shadow under each course lip and
 * a narrow joint between neighbouring shingles. Rows follow world Y, which is how courses stack
 * on a pitched or conical roof, and the column axis runs around the roof.
 */
function roofCourseField(
  px: number, py: number, pz: number,
  detail: number,
): { tone: number; relief: number } {
  const rowHeight = 0.075;
  const shingleWidth = 0.15;
  // Slight wobble keeps the courses from reading as a ruler.
  const rowCoord = py / rowHeight + (noise3(px * 3.1 + 2.3, pz * 3.1 + 7.1, 1.7) - 0.5) * 0.22;
  const row = Math.floor(rowCoord);
  const inRow = rowCoord - row;
  // Columns run around the roof, so a cone's shingles fan like real courses instead of running
  // parallel to the view. Arc length at the mean radius keeps the width roughly even.
  const angle = Math.atan2(pz, px);
  const columnCoord = angle * 0.34 / shingleWidth + (row % 2) * 0.5
    + (noise3(px * 2.3 + 4.1, py * 1.7, pz * 2.3 + 5.9) - 0.5) * 0.18;
  const column = Math.floor(columnCoord);
  const inColumn = columnCoord - column;
  const slab = hash2(row, column);
  // The lip is the shadow line where the course above overlaps this one.
  const lip = smoothstep(0.0, 0.3, inRow);
  const joint = smoothstep(0.0, 0.12, Math.min(inColumn, 1 - inColumn));
  // The shadow line belongs mostly in albedo; the height field only needs enough slope to catch
  // a highlight on the lip, or every course reads as a barrel stave once a renderer reads the map.
  const tone = 0.56 + 0.24 * lip + 0.12 * (slab - 0.5) + 0.14 * joint + (detail - 0.5) * 0.05;
  const relief = clamp01(0.32 + 0.38 * lip + 0.1 * joint + (slab - 0.5) * 0.04);
  return { tone: clamp01(tone), relief };
}

/**
 * Texel-scale surface detail sampled in object space.
 *
 * Pixel-space noise changes direction at every UV island and cannot follow a grain: at 2K it
 * reads as sandpaper, and on a seam it visibly changes character. This field is sampled at the
 * surface point the texel actually covers, so latewood rings, brush marks and stone pits stay
 * aligned across charts and at the same physical size on every part. Frequencies are in cycles
 * per model unit (the finished object is one unit tall), which keeps the detail visible on a
 * chair leg without turning a door into corrugated card.
 */
function surfaceDetail(
  stencil: MeshTextureKind | null,
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
): number {
  const horizontal = upwardFace([nx, ny, nz]);
  switch (stencil) {
    case "wood": {
      // Fine latewood rings across the grain plus long pores along it. The coarse stencil above
      // supplies the boards; this is what a player sees when the camera gets close.
      const along = horizontal ? px : py;
      const across = horizontal ? pz : Math.abs(nx) > Math.abs(nz) ? pz : px;
      // Constant-frequency rings read as corduroy once the albedo carries them. Real timber has
      // uneven spacing, waviness and patches where the latewood fades out; all three are cheaper
      // than they look and are what separate grain from a striped shirt.
      const warp = (noise3(across * 34 + 2.1, along * 3.2, 0.7) - 0.5) * 4.2
        + (noise3(across * 9.3 + 7.4, along * 6.1, 4.8) - 0.5) * 2.6;
      const spacing = 250 + (noise3(across * 6.7 + 1.9, along * 2.4 + 3.1, 6.2) - 0.5) * 70;
      // Flat-sawn boards show cathedral arches: the rings are not parallel lines. A quadratic
      // phase term bends them toward the ends of the board, which is the single biggest visual
      // difference between timber and a striped texture. Sparse knot masks distort the rings
      // locally and leave a dark core instead of adding a separate decal.
      const arch = Math.pow((along - 0.5) * 2, 2) * 6.5;
      const knot = smoothstep(0.70, 0.82, noise3(across * 5.2 + 1.3, along * 2.8 + 9.2, 7.1));
      const ring = 0.5 + 0.5 * Math.sin(across * spacing + warp + arch + knot * 2.4
        + (noise3(along * 8.5 + 0.5, across * 14 + 3.7, 5.5) - 0.5) * 2.6);
      const ring2 = ring * ring;
      const latewood = ring2 * ring2;
      const breakup = smoothstep(0.26, 0.64, noise3(across * 42 + 8.2, along * 3.6 + 2.4, 1.7));
      const pores = noise3(across * 95 + 4.3, along * 11 + 1.7, 2.9);
      return clamp01(0.64 + (1 - latewood * breakup) * 0.24 + (pores - 0.5) * 0.2 - knot * 0.06);
    }
    case "bark": {
      const ridge = noise3(px * 120 + 3.7, py * 9, pz * 120 + 8.1);
      const fissure = Math.pow(0.5 + 0.5 * Math.sin((px - pz) * 180 + ridge * 3.1), 2.2);
      return clamp01(0.58 + fissure * 0.28 + (ridge - 0.5) * 0.22);
    }
    case "metal": {
      // Rolled sheet: long strokes along the plate, a finer cross-hatch from the finishing pass.
      const across = horizontal ? pz : Math.abs(nx) > Math.abs(nz) ? px : pz;
      const along = horizontal ? px : py;
      const brush = noise3(across * 160 + 1.3, along * 18, 3.7);
      const fine = noise3(across * 300 + 5.1, along * 48 + 2.3, 7.7);
      return clamp01(0.5 + (brush - 0.5) * 0.5 + (fine - 0.5) * 0.24);
    }
    case "rock": {
      const grain = noise3(px * 105, py * 105, pz * 105);
      const pit = noise3(px * 250 + 3.1, py * 250 + 5.7, pz * 250 + 1.3);
      return clamp01(0.5 + (grain - 0.5) * 0.46 + (pit - 0.5) * 0.26);
    }
    case "fabric": {
      const fibre = noise3(px * 145, py * 145, pz * 145);
      const thread = 0.5 + 0.5 * Math.sin((px + py + pz) * 240);
      return clamp01(0.5 + (fibre - 0.5) * 0.42 + (thread - 0.5) * 0.18);
    }
    case "hide": {
      const strand = noise3(px * 115, py * 24, pz * 115);
      const tuft = noise3(px * 38 + 4.1, py * 38, pz * 38 + 2.7);
      return clamp01(0.5 + (strand - 0.5) * 0.44 + (tuft - 0.5) * 0.22);
    }
    case "scale": {
      const cell = noise3(px * 90, py * 90, pz * 90);
      const rim = 0.5 + 0.5 * Math.sin((px + pz) * 210 + (cell - 0.5) * 4);
      return clamp01(0.5 + (cell - 0.5) * 0.4 + (rim - 0.5) * 0.16);
    }
    case "foliage": {
      const leaf = noise3(px * 70, py * 70, pz * 70);
      const vein = 0.5 + 0.5 * Math.sin((px - pz) * 190 + (leaf - 0.5) * 5);
      return clamp01(0.5 + (leaf - 0.5) * 0.4 + (vein - 0.5) * 0.16);
    }
    case "membrane": {
      const skin = noise3(px * 85, py * 85, pz * 85);
      return clamp01(0.5 + (skin - 0.5) * 0.34);
    }
    default:
      return clamp01(0.5
        + (noise3(px * 92, py * 92, pz * 92) - 0.5) * 0.55
        + (noise3(px * 210 + 4.7, py * 210 + 2.1, pz * 210 + 9.3) - 0.5) * 0.3);
  }
}

/**
 * Mid-scale damage and construction marks: the features a hand or a tool leaves at centimetre
 * scale, between the broad structural stencil and the texel-level tooth. A chair needs a check in
 * a leg, a steel plate needs a shallow scratch, and stone needs chipped corners; a normal map made
 * only of grain reads as a patterned fabric no matter how sharp the texels are.
 */
function surfaceMeso(
  stencil: MeshTextureKind | null,
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
): number {
  const horizontal = upwardFace([nx, ny, nz]);
  const along = horizontal ? px : py;
  const across = horizontal ? pz : Math.abs(nx) > Math.abs(nz) ? pz : px;
  switch (stencil) {
    case "wood": {
      // Shallow dents and scrapes along the board, plus sparse drying checks running across the
      // grain. The checks are thresholded and masked so they appear as individual splits, not as
      // another regular stripe family.
      const dent = noise3(across * 26 + 3.4, along * 13 + 1.2, 6.1);
      const checkWave = 0.5 + 0.5 * Math.cos(across * 74
        + (noise3(across * 6.2 + 1.1, along * 3.4, 8.3) - 0.5) * 5);
      const check2 = checkWave * checkWave;
      const check4 = check2 * check2;
      const check16 = check4 * check4 * check4 * check4;
      const check = check16 * check4;
      const checkMask = smoothstep(0.52, 0.74, noise3(across * 3.2 + 4.7, along * 2.1 + 8.2, 1.4));
      return clamp01(0.5 + (dent - 0.5) * 0.36 - check * checkMask * 0.24);
    }
    case "metal": {
      // Rolled plate picks up shallow dents and a few long finishing scratches between the fine
      // brush marks. Scratches are masked, because a uniform scratch field looks like corduroy.
      const dent = noise3(across * 18 + 2.7, along * 12 + 4.1, 5.5);
      const scratch = 0.5 + 0.5 * Math.sin(across * 130
        + (noise3(across * 8 + 1.6, along * 3.2, 2.2) - 0.5) * 5);
      const scratch2 = scratch * scratch;
      const scratch4 = scratch2 * scratch2;
      const scratchWave = scratch4 * scratch4 * scratch4 * scratch2;
      const scratchMask = smoothstep(0.56, 0.72, noise3(across * 4.3 + 1.8, along * 2.7 + 5.1, 8.8));
      return clamp01(0.5 + (dent - 0.5) * 0.3 - scratchWave * scratchMask * 0.16);
    }
    case "rock": {
      // Broad bedding variation and a sparse chipped facet; the fine pit field already exists in
      // surfaceDetail, this is the larger damage that catches a grazing highlight.
      const bedding = noise3(px * 14 + 2.1, py * 14 + 5.3, pz * 14 + 1.7);
      const chip = smoothstep(0.66, 0.8, noise3(px * 9 + 7.2, py * 9 + 2.4, pz * 9 + 6.6));
      return clamp01(0.5 + (bedding - 0.5) * 0.34 - chip * 0.16);
    }
    case "hide": {
      const wrinkle = 1 - Math.abs(noise3(px * 14 + 1.7, py * 8 + 4.2, pz * 14 + 2.9) * 2 - 1);
      return clamp01(0.5 + (wrinkle - 0.5) * 0.4);
    }
    case "fabric": {
      const fold = noise3(px * 8.5 + 3.1, py * 13 + 2.2, pz * 8.5 + 4.4);
      return clamp01(0.5 + (fold - 0.5) * 0.36);
    }
    default:
      return clamp01(0.5 + (noise3(px * 15 + 2.2, py * 15 + 4.4, pz * 15 + 6.6) - 0.5) * 0.3);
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

/**
 * Flood-fills every uncovered atlas texel from the nearest covered surface texel.
 *
 * xatlas reserves padding between charts, but a chart can also have small holes where the mesh
 * has no face, and the area between charts is never written. Leaving those pixels white makes
 * bilinear and mipped samples at an island edge pull a white fringe onto the model. Filling the
 * whole atlas from the nearest island is the conservative version of texture padding: every
 * exported texel is either real surface data or a copy of the closest real surface data.
 */
export function fillAtlasGutter(
  base: Buffer,
  normal: Buffer,
  orm: Buffer,
  emissive: Buffer,
  coverage: Uint8Array,
  width: number,
  height: number,
): void {
  const total = width * height;
  const queue = new Uint32Array(total);
  // Keep the real islands separate from the filled gutter: the final pass averages only real
  // paint, so a single noisy texel cannot set the colour of a whole gutter region.
  const surface = coverage.slice();
  // BFS depth in 4-neighbour steps. The smoothing pass below only needs texels close enough to
  // an island for its 9x9 window to contain real paint; farther gutter is already settled by
  // the BFS and does not need 81 taps. At 4K that is the difference between scanning the whole
  // atlas and scanning a band around the charts.
  const depth = new Uint8Array(total);
  let head = 0;
  let tail = 0;
  for (let index = 0; index < total; index += 1) if (coverage[index]) queue[tail++] = index;
  if (!tail) return;
  const fillNeighbour = (neighbour: number, parentDepth: number): void => {
    if (coverage[neighbour]) return;
    const nx = neighbour % width;
    const ny = (neighbour - nx) / width;
      // Average every already-covered neighbour instead of copying one. A single nearest
      // texel leaves a one-sided step in the gutter: with authored colours it barely showed,
      // but a surface whose unnamed parts come from the trained colour head has more local
      // variation, and bilinear sampling pulled that step back onto the island edge.
      let red = 0, green = 0, blue = 0, alpha = 0, count = 0;
      let nx3 = 0, ny3 = 0, nz3 = 0, na = 0;
      let or = 0, og = 0, ob = 0, oa = 0;
      let er = 0, eg = 0, eb = 0, ea = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const sx = nx + dx, sy = ny + dy;
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
          const source = sy * width + sx;
          if (!coverage[source] || source === neighbour) continue;
          const at = source * 4;
          red += base[at]; green += base[at + 1]; blue += base[at + 2]; alpha += base[at + 3];
          nx3 += normal[at]; ny3 += normal[at + 1]; nz3 += normal[at + 2]; na += normal[at + 3];
          or += orm[at]; og += orm[at + 1]; ob += orm[at + 2]; oa += orm[at + 3];
          er += emissive[at]; eg += emissive[at + 1]; eb += emissive[at + 2]; ea += emissive[at + 3];
          count += 1;
        }
      }
      if (!count) return;
      const to = neighbour * 4;
      base[to] = Math.round(red / count);
      base[to + 1] = Math.round(green / count);
      base[to + 2] = Math.round(blue / count);
      base[to + 3] = Math.round(alpha / count);
      normal[to] = Math.round(nx3 / count);
      normal[to + 1] = Math.round(ny3 / count);
      normal[to + 2] = Math.round(nz3 / count);
      normal[to + 3] = Math.round(na / count);
      orm[to] = Math.round(or / count);
      orm[to + 1] = Math.round(og / count);
      orm[to + 2] = Math.round(ob / count);
      orm[to + 3] = Math.round(oa / count);
      emissive[to] = Math.round(er / count);
      emissive[to + 1] = Math.round(eg / count);
      emissive[to + 2] = Math.round(eb / count);
      emissive[to + 3] = Math.round(ea / count);
      coverage[neighbour] = 1;
      depth[neighbour] = parentDepth + 1;
      queue[tail++] = neighbour;
  };
  while (head < tail) {
    const index = queue[head++];
    const x = index % width;
    const y = (index - x) / width;
    const nextDepth = depth[index];
    if (x > 0) fillNeighbour(index - 1, nextDepth);
    if (x + 1 < width) fillNeighbour(index + 1, nextDepth);
    if (y > 0) fillNeighbour(index - width, nextDepth);
    if (y + 1 < height) fillNeighbour(index + width, nextDepth);
  }
  // The BFS gives every gutter texel a nearby colour, but a one-texel copy still produces a
  // visible one-sided step when bilinear filtering reaches it. Average a small window of the
  // real islands instead; cells farther than that keep the propagated colour.
  const baseSource = Buffer.from(base);
  const normalSource = Buffer.from(normal);
  const ormSource = Buffer.from(orm);
  const emissiveSource = Buffer.from(emissive);
  for (let index = 0; index < total; index += 1) {
    if (surface[index]) continue;
    // A 9x9 window cannot reach a real island beyond four texels in Chebyshev distance, which
    // is at most eight 4-neighbour BFS steps. Skipping the rest leaves their BFS fill intact
    // and avoids billions of empty taps at 4K.
    if (depth[index] > 8) continue;
    const x = index % width;
    const y = (index - x) / width;
    let red = 0, green = 0, blue = 0, alpha = 0, count = 0;
    let nx3 = 0, ny3 = 0, nz3 = 0, na = 0;
    let or = 0, og = 0, ob = 0, oa = 0;
    let er = 0, eg = 0, eb = 0, ea = 0;
    // A local window follows the island's own paint more closely than a wide 9×9 average.
    // The wide average is smooth in the middle of a gutter but visibly shifted from a detailed
    // grain at the edge; the narrower window is what keeps bilinear filtering from lifting a
    // different tone onto the island.
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const sx = x + dx, sy = y + dy;
        if (sx < 0 || sy < 0 || sx >= width || sy >= height) continue;
        const source = sy * width + sx;
        if (!surface[source]) continue;
        const at = source * 4;
        red += baseSource[at]; green += baseSource[at + 1]; blue += baseSource[at + 2]; alpha += baseSource[at + 3];
        nx3 += normalSource[at]; ny3 += normalSource[at + 1]; nz3 += normalSource[at + 2]; na += normalSource[at + 3];
        or += ormSource[at]; og += ormSource[at + 1]; ob += ormSource[at + 2]; oa += ormSource[at + 3];
        er += emissiveSource[at]; eg += emissiveSource[at + 1]; eb += emissiveSource[at + 2]; ea += emissiveSource[at + 3];
        count += 1;
      }
    }
    if (!count) continue;
    const to = index * 4;
    base[to] = Math.round(red / count);
    base[to + 1] = Math.round(green / count);
    base[to + 2] = Math.round(blue / count);
    base[to + 3] = Math.round(alpha / count);
    normal[to] = Math.round(nx3 / count);
    normal[to + 1] = Math.round(ny3 / count);
    normal[to + 2] = Math.round(nz3 / count);
    normal[to + 3] = Math.round(na / count);
    orm[to] = Math.round(or / count);
    orm[to + 1] = Math.round(og / count);
    orm[to + 2] = Math.round(ob / count);
    orm[to + 3] = Math.round(oa / count);
    emissive[to] = Math.round(er / count);
    emissive[to + 1] = Math.round(eg / count);
    emissive[to + 2] = Math.round(eb / count);
    emissive[to + 3] = Math.round(ea / count);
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
      let red = 0, green = 0, blue = 0, alpha = 0;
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
            alpha += image[at + 3];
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
      // A supersampled base map carries the glass alpha mask. Hard-coding 255 here made a
      // material with alphaMode BLEND render fully opaque; average the coverage like the colour
      // channels so the mask survives the resolve.
      out[to + 3] = normalMap ? 255 : Math.round(alpha / samples);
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

/**
 * Box blur that never averages across a UV island boundary.
 *
 * The plain blur treats every texel as if it belonged to one surface, so a texel at the edge of
 * one chart averages the neutral gutter and the unrelated chart next to it. That step is what
 * baked a dark line around every chart and a plaid grid across a tabletop once the map was read
 * by the ORM occlusion channel. This normalised convolution divides by the covered weight, so a
 * border texel sees only its own island.
 */
function boxBlurCovered(
  source: Float32Array,
  coverage: Uint8Array | null,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  if (!coverage) return boxBlur(source, width, height, radius);
  const r = Math.max(1, Math.round(radius));
  const span = r * 2 + 1;
  const horizontal = new Float32Array(source.length);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    let count = 0;
    for (let dx = -r; dx <= r; dx += 1) {
      const at = row + ((dx % width) + width) % width;
      if (coverage[at]) { sum += source[at]; count += 1; }
    }
    for (let x = 0; x < width; x += 1) {
      horizontal[row + x] = count ? sum / count : source[row + x];
      const leave = row + ((x - r + width) % width);
      const enter = row + ((x + r + 1) % width);
      if (coverage[leave]) { sum -= source[leave]; count -= 1; }
      if (coverage[enter]) { sum += source[enter]; count += 1; }
    }
  }
  const output = new Float32Array(source.length);
  const rowAt = (y: number) => Math.min(height - 1, Math.max(0, y)) * width;
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    let count = 0;
    for (let dy = -r; dy <= r; dy += 1) {
      const at = rowAt(dy) + x;
      if (coverage[at]) { sum += horizontal[at]; count += 1; }
    }
    for (let y = 0; y < height; y += 1) {
      output[y * width + x] = count ? sum / count : horizontal[y * width + x];
      const leave = rowAt(y - r) + x;
      const enter = rowAt(y + r + 1) + x;
      if (coverage[leave]) { sum -= horizontal[leave]; count -= 1; }
      if (coverage[enter]) { sum += horizontal[enter]; count += 1; }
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
/**
 * The part of a multi-material prompt that belongs to one surface family.
 *
 * A single build can ask for wood on a door, brass on its hinges and glass in its window. Feeding
 * the whole sentence to every area's material network let the other areas' words tint the sample,
 * so a wooden area could come out warm-metallic. Clauses are attributed by the family they name;
 * generic clauses (no material noun) stay, because they describe the object's form.
 */
export function surfacePromptForFamily(prompt: string, family: SurfaceFamily): string {
  const clauses = prompt
    .split(/\s*(?:[,;.!?]|\band\b|\bwith\b|\bplus\b)\s*/i)
    .map((clause) => clause.trim())
    .filter(Boolean);
  if (clauses.length < 2) return prompt;
  const own = clauses.filter((clause) => {
    const clauseFamily = familyForPrompt(clause);
    return clauseFamily === family || clauseFamily === "plain";
  });
  return own.length ? own.join(" ") : prompt;
}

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
  /** Signed curvature: positive on convex edges, negative in concave creases. */
  curvature: Float32Array | null;
  /** Geometric ambient occlusion per texel, 0 dark to 1 open. */
  ao: Float32Array | null;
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
  const curvature = geometry.curvature ? new Float32Array(width * height) : null;
  const ao = geometry.ao ? new Float32Array(width * height) : null;
  const vertexColors = geometry.colors;
  const vertexCurvature = geometry.curvature;
  const vertexAo = geometry.ao;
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
    // glTF puts v=0 at the top of the image, and the viewport uploads the PNG without a Y
    // flip. Rasterising at v*height keeps every baked texel on the same row the shader
    // reads; the old (1-v) row mirrored the whole atlas against the model.
    const pxA = au * width, pyA = av * height;
    const pxB = bu * width, pyB = bv * height;
    const pxC = cu * width, pyC = cv * height;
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
        if (curvature && vertexCurvature) {
          curvature[index] = w0 * vertexCurvature[a] + w1 * vertexCurvature[b] + w2 * vertexCurvature[c];
        }
        if (ao && vertexAo) {
          ao[index] = w0 * vertexAo[a] + w1 * vertexAo[b] + w2 * vertexAo[c];
        }
      }
    }
  }
  return { positions, coverage, materials, normals, colors, curvature, ao };
}

/**
 * Finds the real surface point behind every texel of an authored (xatlas) unwrap.
 *
 * Unlike the box rasteriser this uses the mesh's own TEXCOORD_0 and interpolates the vertex
 * normal, colour and surface code. Every triangle the unwrap contains is therefore painted in
 * its actual island; there is no six-tile layout to fall back to and no notion of a camera face.
 * A texel may be touched by two triangles only at an island edge; the last write wins, which is
 * safe because xatlas packs charts without overlap.
 */
function rasteriseUv(geometry: MeshBakeGeometry, width: number, height: number): BoxSamples {
  const count = geometry.positions.length / 3;
  const positions = new Float32Array(width * height * 3);
  const coverage = new Uint8Array(width * height);
  const materials = new Uint8Array(width * height);
  const normals = new Float32Array(width * height * 3);
  const colors = geometry.colors ? new Float32Array(width * height * 3) : null;
  const curvature = geometry.curvature ? new Float32Array(width * height) : null;
  const ao = geometry.ao ? new Float32Array(width * height) : null;
  const uvs = geometry.uvs;
  if (!uvs) return { positions, coverage, materials, normals, colors, curvature, ao };
  const indices = geometry.indices;
  const vertexNormals = geometry.normals;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    if (a >= count || b >= count || c >= count) continue;
    const au = uvs[a * 2], av = uvs[a * 2 + 1];
    const bu = uvs[b * 2], bv = uvs[b * 2 + 1];
    const cu = uvs[c * 2], cv = uvs[c * 2 + 1];
    // The xatlas UVs are stored in the same space the viewer samples: glTF's v=0 at the top.
    // Painting at (1-v) mirrored the atlas and made every island read from the wrong rows.
    const pxA = au * width, pyA = av * height;
    const pxB = bu * width, pyB = bv * height;
    const pxC = cu * width, pyC = cv * height;
    const area = (pxB - pxA) * (pyC - pyA) - (pxC - pxA) * (pyB - pyA);
    if (Math.abs(area) < 1e-7) continue;
    const minX = Math.max(0, Math.floor(Math.min(pxA, pxB, pxC)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(pxA, pxB, pxC)));
    const minY = Math.max(0, Math.floor(Math.min(pyA, pyB, pyC)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(pyA, pyB, pyC)));
    const code = geometry.materials ? materialOfTriangle(geometry.materials, a, b, c) : 0;
    for (let y = minY; y <= maxY; y += 1) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x += 1) {
        const px = x + 0.5;
        const w0 = ((pxB - px) * (pyC - py) - (pxC - px) * (pyB - py)) / area;
        const w1 = ((pxC - px) * (pyA - py) - (pxA - px) * (pyC - py)) / area;
        const w2 = 1 - w0 - w1;
        // Half a texel of tolerance keeps the edge of a thin island covered after xatlas has
        // packed it with padding; without it the outermost row would leak to the filler colour.
        if (w0 < -2.5 / Math.max(1, Math.abs(area)) || w1 < -2.5 / Math.max(1, Math.abs(area)) || w2 < -2.5 / Math.max(1, Math.abs(area))) continue;
        const index = y * width + x;
        coverage[index] = 1;
        materials[index] = code;
        positions[index * 3] = w0 * geometry.positions[a * 3] + w1 * geometry.positions[b * 3] + w2 * geometry.positions[c * 3];
        positions[index * 3 + 1] = w0 * geometry.positions[a * 3 + 1] + w1 * geometry.positions[b * 3 + 1] + w2 * geometry.positions[c * 3 + 1];
        positions[index * 3 + 2] = w0 * geometry.positions[a * 3 + 2] + w1 * geometry.positions[b * 3 + 2] + w2 * geometry.positions[c * 3 + 2];
        if (vertexNormals) {
          normals[index * 3] = w0 * vertexNormals[a * 3] + w1 * vertexNormals[b * 3] + w2 * vertexNormals[c * 3];
          normals[index * 3 + 1] = w0 * vertexNormals[a * 3 + 1] + w1 * vertexNormals[b * 3 + 1] + w2 * vertexNormals[c * 3 + 1];
          normals[index * 3 + 2] = w0 * vertexNormals[a * 3 + 2] + w1 * vertexNormals[b * 3 + 2] + w2 * vertexNormals[c * 3 + 2];
        } else {
          normals[index * 3 + 1] = 1;
        }
        if (colors && geometry.colors) {
          for (let channel = 0; channel < 3; channel += 1) {
            colors[index * 3 + channel] = w0 * geometry.colors[a * 3 + channel]
              + w1 * geometry.colors[b * 3 + channel]
              + w2 * geometry.colors[c * 3 + channel];
          }
        }
        if (curvature && geometry.curvature) {
          curvature[index] = w0 * geometry.curvature[a] + w1 * geometry.curvature[b] + w2 * geometry.curvature[c];
        }
        if (ao && geometry.ao) {
          ao[index] = w0 * geometry.ao[a] + w1 * geometry.ao[b] + w2 * geometry.ao[c];
        }
      }
    }
  }
  return { positions, coverage, materials, normals, colors, curvature, ao };
}

/**
 * Bakes one set of maps for a generated mesh. Two paths share the same material finish:
 *
 * - With reference orbit views, the base colour is the full 360° atlas. It is mapped onto a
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
  const detailAmount = clamp01(options.materialDetail ?? 0.86);
  const roughnessTrim = Math.max(-0.45, Math.min(0.45, options.surfaceRoughness ?? 0));
  // A little less smoothing of the normal map, not a toy-plastic gloss: the generated materials
  // already carry real weave, grain and mortar, and the old defaults filtered most of it away.
  const realism = clamp01(options.realism ?? 0.58);
  const variation = clamp01(options.textureVariation ?? 0.46);
  const size = Math.max(128, Math.min(4096, Math.round(options.size ?? 512)));
  // A generated cylindrical unwrap spans the full 360° around the model in u and the full
  // height in v, so every texel is one point in space. Sampling the material there is what
  // removes the angular pinch that turned a chair's flat back into concentric swirls, and it
  // only works when the map is not tiled (repeat 1). Authoring UVs, which may have islands,
  // keep the tiled 2D pattern instead.
  const surface = meshSurfaceInfo(glb);
  const worldSpace = !surface?.hasAuthoredUvs;
  // An authored xatlas layout is the authority. Building a cylindrical or box atlas over it
  // would replace exactly the UVs the unwrap pass just created, and the exported mesh would no
  // longer match the baked islands. Views still reach the bake through the already-painted
  // vertex colours; the procedural material supplies the full-coverage finish around them.
  const repeat = Math.max(1, Math.min(16, Math.round(options.uvRepeat ?? (surface?.hasAuthoredUvs ? 1 : worldSpace ? 1 : baseMaterial.repeat))));
  const views = options.views360;
  const hasOrbit = Boolean(views && (views.back || views.left || views.right));
  // An AI atlas is already a photograph: two samples per texel is plenty, and a three-times
  // supersampled 360° atlas would be a 6k-wide buffer for no visible gain.
  const willAtlas = !surface?.hasAuthoredUvs && (hasOrbit || Boolean(options.reference));
  const supersample = Math.max(1, Math.min(4, Math.round(options.supersample ?? 1)));
  // Keep the intermediate bounded as the output grows. A 4K map at 2× would be an 8K
  // intermediate (67M pixels) before filtering; one sample is the useful, safe 4K bake.
  const factorCap = size >= 4096 ? 1 : size >= 2048 ? 2 : 4;
  const factor = willAtlas ? Math.min(2, supersample, factorCap) : Math.min(supersample, factorCap);
  const bake = size * factor;
  // A wrapped photo atlas is 2:1. At 4K keep it 4096×2048 instead of allocating an 8192×4096
  // intermediate; the generated material path (the one that needs the full square) is unaffected.
  const atlasRows = Math.min(bake, size >= 4096 ? 2048 : bake);
  // A full orbit is the richest source. Without one, an uploaded front reference still becomes
  // a real wrapped albedo instead of only vertex paint: the front keeps its detail and the
  // unseen side uses the subject's dominant body material.
  const atlas = willAtlas
    ? hasOrbit && views
      ? build360Atlas(views, { columns: atlasRows * 2, rows: atlasRows })
      : options.reference
        ? buildWrapAtlas(options.reference, { columns: atlasRows * 2, rows: atlasRows, backBody: true })
        : null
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
  // Blur radii must follow the actual map, not the normal-gain cap. At 4K a 3 px radius is
  // only 0.75 px at the 2K density, so the old bake turned every fine relief step into a
  // speckled normal. Scaling the filters with the real width keeps the surface calm at 4K.
  const filterScale = Math.max(0.5, width / 512);
  const field = new Float32Array(pixels);
  const relief = new Float32Array(pixels);
  // Wood's albedo is rebuilt from its structural latewood tone, which is calculated in the
  // field pass and no longer lives in scope by the time the colour map is written.
  const woodTone = new Float32Array(pixels).fill(0.86);
  // The stencil's own tonal value (one per plank, block, scale or weave cell) is the material's
  // large colour structure. It used to live only in the height field, so the albedo kept a
  // smooth wash while the normal map showed courses and boards.
  const stencilTone = new Float32Array(pixels).fill(0.5);
  // Painted into the albedo and roughness only: a fracture should read as a dark seam, not turn
  // the whole surface into a field of ridges the way a height term would.
  const crack = new Float32Array(pixels);
  const geometry = meshBakeGeometry(glb);
  const samples = !atlas && surface
    ? surface.hasAuthoredUvs && geometry
      ? rasteriseUv(geometry, width, height)
      : worldSpace
        ? rasteriseBox(geometry ?? { positions: new Float32Array(0), normals: null, indices: new Uint32Array(0), materials: null, colors: null, uvs: null, curvature: null, ao: null }, surface.min, surface.max, width, height)
        : null
    : null;
  // A xatlas unwrap is already the exported UV layout, so a separate 360° strip cannot be used
  // without changing the islands. Sample the same reference views at each island texel's object
  // position instead; this is the full-orbit wrap the exported map and the Roblox MeshPart read.
  const orbitSampler = !atlas && surface && options.views360
    ? createOrbitSampler(options.views360, surface.min, surface.max)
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
  const promptFamily = options.promptFamily ?? familyForPrompt(prompt);
  const bodyFamily = options.bodyFamily ?? bodyFamilyForPrompt(prompt);
  // One material per surface code, built once: the bake asks for this per texel.
  const materialsByCode = new Map<number, GeneratedMaterial>();
  const familiesByCode = new Map<number, SurfaceFamily>();
  const familyForCode = (code: number): SurfaceFamily => {
    let family = familiesByCode.get(code);
    if (!family) {
      family = code === 0 ? bodyFamily : familyForSurfaceCode(code, promptFamily);
      familiesByCode.set(code, family);
    }
    return family;
  };
  const materialForCode = (code: number): GeneratedMaterial => {
    // Cache by the full code: brushed metal (11) shares the metal family with code 3 but must
    // keep its own flatter finish and its own atlas slot.
    const key = code;
    let material = materialsByCode.get(key);
    if (!material) {
      // Each area is synthesized from the prompt words that belong to its own family, so the
      // brass in "wooden door with brass hinges" does not tint the door's wood material.
      const family = familyForCode(code);
      material = materialForSurface(baseMaterial, code, promptFamily, surfacePromptForFamily(prompt, family), bodyFamily);
      if (code === 0) {
        // Unclassified cells are skin, bare snow or a plain body, not stone. The trained
        // material's full rock-scale relief made those surfaces look dirty and pitted under the
        // normal map. Keep the palette and finish, but use skin/snow-sized tooth.
        material = {
          ...material,
          // Skin, snow and plain bodies should catch light as one soft surface. The old
          // limits still let the trained rock-scale tooth read as blotches across a face
          // once the map grew past 2K; these limits keep the palette but remove the pits.
          normalScale: Math.min(material.normalScale, 0.34),
          microNormal: Math.min(material.microNormal, 0.23),
          grain: Math.min(material.grain, 0.025),
          cavityDirt: Math.min(material.cavityDirt, 0.24),
          porosity: Math.min(material.porosity, 0.04),
        };
      }
      if (family === "cloth") {
        // The trained cloth weave is a coarse plaid at arm's length. Keep its colour and
        // roughness, but let the low-frequency fold field and the micro-normal carry the cloth
        // surface instead of a printed grid that aliases in every mip level.
        material = { ...material, weave: material.weave * 0.28, plate: material.plate * 0.6 };
      }
      materialsByCode.set(key, material);
    }
    return material;
  };
  const promptClass = options.promptSurfaceClass ?? promptSurfaceClass(prompt) ?? 0;
  const effectiveSurfaceCode = (code: number): number => {
    // The trained generator often leaves its body cells unclassified even when the prompt names
    // the material. Keep an authored metal/stone fitting, but let the prompt's explicit class own
    // the body and the generic wood cell that recipes fall back to.
    if (code === 0) return promptClass || 0;
    if (code === 1 && (promptClass === 21 || promptClass === 22)) return promptClass;
    return code;
  };
  const kindIndex = new Uint8Array(pixels);
  // Glass is the one class that changes the material's blend mode rather than only its PBR
  // response. The mask is carried in the base map's alpha channel, so non-glass parts of a
  // multi-material atlas stay fully opaque.
  let hasGlass = false;
  // Reused per texel: generatedField reads it immediately and keeps nothing.
  const texelNormal: [number, number, number] = [0, 1, 0];
  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x += 1) {
        const u = (x + 0.5) / width;
        const index = y * width + x;
        const code = samples ? effectiveSurfaceCode(samples.materials[index]) : 0;
        const family = familyForCode(code);
        kindIndex[index] = code;
        if (code === 12) hasGlass = true;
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
      } else       if (samples) {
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
        // Keep the trained material's palette and stochastic breakup, then add the structural
        // stencil the planner's material code asks for. The mix is deliberately below half so
        // the learned finish remains authoritative; it is the visible grain/course/brush layer
        // that a tiling noise field cannot provide.
        const structuralKind = family === "lava" || family === "marble" ? null : structuralStencil(code, family);
        // The roof family has no stencil of its own: it used to fall through to the generated
        // material, whose weave is a lattice. Give it real staggered courses instead.
        const roofCourse = !structuralKind && family === "roof"
          ? roofCourseField(px, py, pz, 0.5 + (surfaceField.tone - 0.5) * 0.7)
          : null;
        const structural = structuralKind
          ? structuredField(structuralKind, px, py, pz, 0.5 + (surfaceField.tone - 0.5) * 0.7, texelNormal)
          : roofCourse;
        const structuralMix = structural
          ? (roofCourse ? 0.8
            : structuralKind === "wood" ? 0.76
            : structuralKind === "rock" ? 0.34
              : structuralKind === "fabric" ? 0.2
                : structuralKind === "metal" ? 0.44
                  : structuralKind === "hide" ? 0.34
                    : structuralKind === "bark" ? 0.46
                      : structuralKind === "scale" ? 0.4
                        : structuralKind === "foliage" ? 0.42
                          : 0.32) * (0.62 + detailAmount * 0.55)
          : 0;
        field[index] = structural
          ? clamp01(surfaceField.tone * (1 - structuralMix) + structural.tone * structuralMix)
          : surfaceField.tone;
        if (structural) stencilTone[index] = structural.tone;
        if (structuralKind === "wood" && structural) woodTone[index] = structural.tone;
        // The detail control changes how much of the trained pattern survives, not which
        // material was chosen. It is applied after the field so every family stays distinct.
        // The generated field carries the broad character; the structural stencil carries the
        // material a player recognises. Letting the generated field run at full depth buried a
        // chair's grain under one large cloud, so its normal map read as a melted surface. The
        // generated share is now a bed for the stencil rather than the other way round.
        relief[index] = clamp01(0.5
          + (surfaceField.relief - 0.5) * (0.34 + detailAmount * 0.34)
          + (structural ? (structural.relief - 0.5) * structuralMix * 1.3 : 0));
        crack[index] = surfaceField.crack * texMaterial.porosity * (0.55 + detailAmount * 0.75);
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
    const broad = boxBlurCovered(field, samples?.coverage ?? null, width, height, Math.max(2, Math.round(Math.min(width, height) * 0.02)));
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
      // Pixel-space micro-noise is not attached to the model. On a UV chart it changes direction
      // at every island edge, and at 1024 px its one-texel grit aliases into bright specks in
      // the normal map. A planned wood/metal/rock surface already has a world-space structure
      // below; keep only a trace of the old fibre so the trained finish does not vanish.
      const family = familyForCode(kindIndex[index]);
      const structuralKind = family === "lava" || family === "marble" ? null : structuralStencil(kindIndex[index], family);
      // The structured field already carries the grain/seam/brush at the scale the normal map
      // should show. Per-pixel noise here only ever reads as chipped paint at 1024 px, so a
      // planned surface keeps none of it.
      // Every family keeps some surface tooth. The old bake disabled it for wood, metal and
      // stone because the square hash noise underneath aliased into fur and sand-cast pits; the
      // interpolated micro field above has a real gradient, so the same detail now reads as
      // pores, brush marks and pitting instead of chipped paint. Wood and metal still get less
      // than cloth, because their structural layer already carries the larger form.
      const microWeight = structuralKind === "wood" ? 0.55
        : structuralKind === "metal" ? 0.5
          : structuralKind === "rock" ? 0.5
            : structuralKind ? 0.85 : 1;
      const gritWeight = structuralKind ? 0.12 : 1;
      // Pixel-space micro noise is a UV-space lattice: on a flat chart it baked as a regular grid
      // of bumps that nobody saw until the renderer read the normal map (a tabletop came back
      // dimpled like a waffle). A surface with real geometry already gets world-space tooth from
      // `surfaceDetail`, so this layer is only for the rare UV-only bake.
      const micro = samples ? 0
        : (generatedMicro(texMaterial, x, y, scale) - 0.5) * grain * 1.3 * (0.45 + detailAmount * 0.9) * (0.7 + variation * 0.8) * microWeight;
      // Fine tooth used to be raw per-texel hash noise, which is the one signal guaranteed to
      // alias at every mip level. A smooth field at the same scale gives the highlight a grain
      // without the one-pixel sawtooth.
      const grit = samples ? 0
        : (noise3(x * 0.62 + 0.3, y * 0.62 + 0.7, 3.1) - 0.5) * grain * 0.55 * (0.5 + variation) * gritWeight;
      relief[index] = clamp01(relief[index] + micro + grit);
    }
  }
  // A second, much finer height field supplies modern micro-normal tooth. The macro relief above
  // carries the shape of grain, plates and weave; this layer is the surface's own tooth, kept out
  // of the albedo so it never reads as chipped paint. It is generated per material and per texel
  // from the build seed, then combined with the macro normal in the same pass.
  const microHeight = new Float32Array(pixels);
  const mesoHeight = new Float32Array(pixels);
  if (!atlas && samples) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        if (!samples.coverage[index]) continue;
        const texMaterial = materialForCode(kindIndex[index]);
        const family = familyForCode(kindIndex[index]);
        // The second height layer is the surface's own tooth. It is kept on every family now:
        // wood and metal were excluded because the old square noise looked like fur and casting
        // sand, but the coherent field makes their pores and brush strokes read as finish. The
        // gain is lower on those two so the structural grain stays in charge.
        const stencil = structuralStencil(kindIndex[index], family);
        const gain = stencil === "wood" ? 0.9
          : stencil === "metal" ? 0.7
            : stencil === "rock" ? 1
              : stencil === "scale" ? 0.85
                : stencil === "bark" ? 0.9
                  : stencil === "fabric" ? 0.9
                    : stencil === "hide" ? 0.85
                      : stencil === "foliage" ? 0.75
                        : stencil === "membrane" ? 0.6 : 0.8;
        // Object-space detail for meshes with a real surface point. It follows the grain across
        // chart seams and stays the same physical size on a leg and a door; the fallback below
        // covers the rare UV-only bake that has no geometry.
        const detail = surfaceDetail(
          stencil,
          samples.positions[index * 3], samples.positions[index * 3 + 1], samples.positions[index * 3 + 2],
          samples.normals[index * 3], samples.normals[index * 3 + 1], samples.normals[index * 3 + 2],
        );
        microHeight[index] = 0.5 + (detail - 0.5) * gain;
        mesoHeight[index] = surfaceMeso(
          stencil,
          samples.positions[index * 3], samples.positions[index * 3 + 1], samples.positions[index * 3 + 2],
          samples.normals[index * 3], samples.normals[index * 3 + 1], samples.normals[index * 3 + 2],
        );
      }
    }
  }
  // Center the fine field on the surface's own mean. The generated detail is not symmetric
  // around 0.5 on every build, and an off-centre field multiplies the whole albedo brighter or
  // darker instead of adding grain. Centering is what turns it into a texture rather than a tint.
  if (samples) {
    let fineSum = 0;
    let fineCount = 0;
    for (let index = 0; index < pixels; index += 1) {
      if (!samples.coverage[index]) continue;
      fineSum += microHeight[index];
      fineCount += 1;
    }
    const bias = fineCount ? fineSum / fineCount - 0.5 : 0;
    if (Math.abs(bias) > 0.001) {
      for (let index = 0; index < pixels; index += 1) microHeight[index] -= bias;
    }
    let mesoSum = 0;
    let mesoCount = 0;
    for (let index = 0; index < pixels; index += 1) {
      if (!samples.coverage[index]) continue;
      mesoSum += mesoHeight[index];
      mesoCount += 1;
    }
    const mesoBias = mesoCount ? mesoSum / mesoCount - 0.5 : 0;
    if (Math.abs(mesoBias) > 0.001) {
      for (let index = 0; index < pixels; index += 1) mesoHeight[index] -= mesoBias;
    }
  }
  // Both fine layers belong in the height field. The micro layer carries the tooth; the meso layer
  // carries checks, dents and scratches so a grazing highlight sees construction damage, not just
  // a repeated grain. Add them after centring so neither shifts the whole surface brighter.
  for (let index = 0; index < pixels; index += 1) {
    relief[index] = clamp01(relief[index]
      + (microHeight[index] - 0.5) * 0.14
      + (mesoHeight[index] - 0.5) * 0.18);
  }
  // A lightly blurred copy of the fine field feeds the albedo tooth, so the fibre scale and the
  // latewood scale agree instead of fighting each other.
  const softenedMicro = boxBlurCovered(microHeight, samples?.coverage ?? null, width, height, Math.max(1, Math.round(0.7 * filterScale)));
  // A normal map should describe local slope, not every texel of noise. A sub-texel blur keeps
  // the fine relief without the one-texel sawtooth a renderer reads as chipped paint.
  const softened = boxBlurCovered(relief, samples?.coverage ?? null, width, height, Math.max(2, Math.round(0.8 * filterScale)));
  // A normal map describes local slope, not the object's broad tonal drift. Baking the full
  // height field into the normal gave every plank and masonry course a large saturated gradient
  // that read as a melted smear under a highlight. High-passing at a few centimetres keeps the
  // joints, pores and grain edges (which is what a real surface normal encodes) while the broad
  // shape stays in the albedo and geometry. A small share of the low frequency is kept so the
  // surface does not look like a flat sticker.
  const broadRelief = boxBlurCovered(softened, samples?.coverage ?? null, width, height, Math.max(4, Math.round(12 * filterScale)));
  const midBlur = boxBlurCovered(relief, samples?.coverage ?? null, width, height, Math.max(2, Math.round(7 * filterScale)));
  const normalField = new Float32Array(pixels);
  for (let index = 0; index < pixels; index += 1) {
    normalField[index] = (softened[index] - 0.5) * 0.24 + (softened[index] - broadRelief[index]) * 0.76;
  }
  // Two radii of cavity: fine pits, plus the broad grooves a hand could actually feel.
  const fineBlur = boxBlurCovered(relief, samples?.coverage ?? null, width, height, Math.max(1, Math.round(1.6 * filterScale)));
  const cavity = new Float32Array(pixels);
  for (let index = 0; index < pixels; index += 1) {
    cavity[index] = clamp01(0.5 + (relief[index] - fineBlur[index]) * 2.4 + (relief[index] - midBlur[index]) * 1.8);
  }

  // COLOR_0 is predicted per cell, so one material can arrive with a dozen near shades that
  // bake into flat face-shaped blocks across the atlas. One median per surface code keeps each
  // part's colour without the per-face mosaic.
  const base = atlas && !detailAtlas ? Buffer.from(atlas.data) : Buffer.alloc(pixels * 4);
  const normal = Buffer.alloc(pixels * 4);
  const orm = Buffer.alloc(pixels * 4);
  const emissive = Buffer.alloc(pixels * 4);
  const glow = (wantsEmission(prompt) || promptFamily === "lava") ? glowColor(prompt) : null;
  let emissivePixels = 0;

  const at = (x: number, y: number): number =>
    ((y % height + height) % height) * width + ((x % width + width) % width);
  // The planner's COLOR_0 values are authored display colours (dark walnut, iron, painted
  // red), not linear light. Encoding them a second time as linear turned the door's [112,76,44]
  // walnut into a pale [176,148,115] cream and made small iron fittings read as blue-white
  // chips. The PNG is already an sRGB texture, so write the authored values directly.

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      const offset = pixel * 4;
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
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
      const family = familyForCode(kindIndex[pixel]);
      // 0 is a deep crevice, 1 an exposed edge. This is what gives the surface readable form
      // at miniature scale; an even coat of paint is what the old bake produced.
      const exposure = cavity[pixel];
      // Geometry-aware masks. The texture-space exposure sees grain, but only the mesh normals
      // know where a real corner or crease is. The trained material decides how much its finish
      // wears at those places; the geometry decides where they are.
      let edge = 0;
      let grime = 0;
      let geometryAo = 1;
      // How sharply the mesh bends at this texel. A quoin's corner is a few texels wide, so the
      // per-texel tooth aliases there into speckle; damping it by bend keeps the block faces
      // grainy and the corners clean.
      let geometryBend = 0;
      if (!atlas && samples) {
        geometryAo = samples.ao?.[pixel] ?? 1;
        const signed = samples.curvature?.[pixel] ?? 0;
        geometryBend = smoothstep(0.04, 0.4, Math.abs(signed));
        const shapeEdge = smoothstep(0.06, 0.5, Math.max(0, signed));
        const shapeCrevice = smoothstep(0.06, 0.5, Math.max(0, -signed));
        const upward = clamp01(samples.normals[pixel * 3 + 1]);
        const dust = upward * (family === "stone" || family === "roof" || family === "wood" ? 0.06 : 0.02);
        edge = clamp01(shapeEdge * texMaterial.edgeWear + Math.max(0, exposure - 0.5) * 0.18 * texMaterial.edgeWear);
        grime = clamp01(shapeCrevice * texMaterial.cavityDirt + Math.max(0, 0.5 - exposure) * 0.2 * texMaterial.cavityDirt + dust);
      }
      // Hue follows the surface detail, not only the occlusion, using the build's own shadow and
      // light colours rather than a stock material ramp.
      const tone = clamp01(0.5 + (relief[pixel] - 0.5) * 1.1 + (exposure - 0.5) * 0.5);
      // Albedo is a surface colour, not a lighting pass. The old shadow→light ramp baked the
      // material's preview lighting into the map, so every plank and panel carried a dark edge
      // that read as a smear on the model. Keep only a trace of the ramp here; the normal and
      // ORM maps carry the form.
      const tint = (channel: number): number => {
        const shadow = texMaterial.shadow[channel];
        const light = texMaterial.light[channel];
        return clamp01((shadow + light) * 0.5 + (light - shadow) * (tone - 0.5) * 0.24);
      };
      let hot = 0;
      if (glow) {
        // The AI's own highlights become the glow source on a painted atlas; the generated field
        // supplies the hot network on a procedural bake.
        // `crack` is deliberately attenuated by porosity for the roughness/occlusion masks;
        // divide that attenuation back out so the heat ramp reads the fracture itself instead
        // of a mostly dark, dust-covered copy of it.
        const rawCrack = crack[pixel] / Math.max(0.05, texMaterial.porosity);
        hot = atlas
          ? smoothstep(0.72, 0.98, value) * 0.82
          : family === "lava"
            ? clamp01(smoothstep(0.78, 0.98, value) * 0.45 + smoothstep(0.5, 0.82, rawCrack) * 0.9)
            : smoothstep(0.84, 0.99, value) * 0.9;
      }
      const orbitColour = orbitSampler && samples
        ? orbitSampler(
          [samples.positions[pixel * 3], samples.positions[pixel * 3 + 1], samples.positions[pixel * 3 + 2]],
          [samples.normals[pixel * 3], samples.normals[pixel * 3 + 1], samples.normals[pixel * 3 + 2]],
        )
        : null;
      if (orbitColour) {
        // The AI views are the albedo. The generated height field only adds a restrained
        // exposure lift, so it cannot turn a painted fabric weave into a second photograph.
        const paintDetail = clamp01(0.9 + (relief[pixel] - 0.5) * 0.18 + (exposure - 0.5) * 0.12);
        base[offset] = Math.round(clamp01(orbitColour[0] * paintDetail) * 255);
        base[offset + 1] = Math.round(clamp01(orbitColour[1] * paintDetail) * 255);
        base[offset + 2] = Math.round(clamp01(orbitColour[2] * paintDetail) * 255);
        base[offset + 3] = 255;
      } else if (samples?.colors && !atlas) {
        // Fallback when no reference views reach the bake: keep the planned colours and the
        // trained procedural finish, and report it as material albedo.
        const authored = samples.colors;
        const authoredColour: [number, number, number] = [
          authored[pixel * 3],
          authored[pixel * 3 + 1],
          authored[pixel * 3 + 2],
        ];
        // Carry the structural layer into the albedo as well as the normal map. Albedo-only
        // noise was what made a plank, a leather hide and a steel plate differ in colour but
        // not in surface character; this makes the material pattern visible under flat light.
        const patternTone = field[pixel];
        const mesoTone = mesoHeight[pixel] - 0.5;
        const structuralKind = family === "lava" || family === "marble" ? null : structuralStencil(kindIndex[pixel], family);
        // The normal and ORM maps carry the height field. Baking that same field into the
        // albedo at full strength made planks and brushed metal look like corrugated card and
        // smeared every chart boundary into the colour. Colour keeps only a subtle tone shift;
        // the surface form lives in the normal map, where the renderer expects it.
        // Wood is the one family whose albedo must be grain-led. The generic relief term above
        // carries the fine two-scale tooth, which on timber baked as brown fur; use the
        // structural latewood tone instead, with only a trace of the trained low-frequency
        // breakup. The normal/ORM maps carry the physical relief.
        // Surface tooth reaches the colour as well as the normal map. Without it the albedo was
        // a smooth wash between the plank seams: a real surface changes value at the pore and
        // fibre scale, and that is most of what a photo-textured asset shows under flat light.
        // Wood is grain-led: latewood and earlywood differ by a visible value step in a real
        // board. Other finishes keep a smaller swing so they do not read as camouflage.
        const toothScale = (structuralKind === "wood" ? 0.85 + texMaterial.grain * 4.4
          : 0.3 + texMaterial.grain * 2)
          * (0.55 + variation * 0.6);
        const cornerDamp = 1 - geometryBend * 0.62;
        const tooth = ((microHeight[pixel] - 0.5) * toothScale
          + (softenedMicro[pixel] - 0.5) * 0.14) * cornerDamp;
        // Long, soft vertical staining: damp runs on stone, oxidation on steel, water marks on
        // timber. One extra world-space sample is cheap next to the structural field and it is
        // the layer that makes a surface look used rather than newly manufactured.
        const streak = noise3(
          samples.positions[pixel * 3] * 2.7 + 5.3,
          samples.positions[pixel * 3 + 1] * 0.62 + 1.1,
          samples.positions[pixel * 3 + 2] * 2.7 + 3.7,
        );
        const stainFamily = family === "stone" || family === "metal" || family === "roof" || family === "wood";
        const stain = smoothstep(0.56, 0.76, streak)
          * (stainFamily ? 0.12 : 0.05)
          * (0.45 + texMaterial.porosity * 1.8);
        // No upper clamp here: a texture needs both brighter and darker grain. Clamping the
        // patina at 1 silently threw away every positive half of the detail field, which is why
        // the stronger tooth settings still baked a flat wash.
        // Timber value comes from the latewood tone above; the generic tooth, stain and meso
        // terms were stacking another +/-40% on top of it, which is what striped panels and
        // smudged legs looked like. Wood keeps a narrow, mostly-smooth patina.
        const patina = structuralKind === "wood"
          ? Math.max(0.72, Math.min(1.28, 1 + tooth * 1.05 + mesoTone * 0.12 - stain * 0.5))
          : Math.max(0.4, Math.min(1.4, 1 + tooth - stain + mesoTone * 0.24));
        // The stencil's block/plank/scale tone is the material's own large colour variation.
        // Without it every stencil lived only in the normal map, which is why a stone ring and
        // a steel plate could share one flat albedo wash.
        const materialTone = stencilTone[pixel] - 0.5;
        const toneWeight = structuralKind === "wood" ? 0
          : structuralKind === "rock" ? 0.5
            : structuralKind === "metal" ? 0.5
              : structuralKind === "fabric" ? 0.35
                : structuralKind ? 0.6
                  : 0.1;
        const detail = structuralKind === "wood"
          ? Math.max(0.62, Math.min(1.28, (0.98 + (woodTone[pixel] - 0.86) * 0.55 + (patternTone - 0.5) * 0.1) * patina))
          : Math.max(0.35, Math.min(1.4, (0.98
            + (relief[pixel] - 0.5) * (0.16 + texMaterial.albedoRange * 0.18) * (texMaterial.toneDepth ?? 1)
            + (patternTone - 0.5) * 0.08
            + materialTone * toneWeight * cornerDamp) * patina));
        const carve = 1 - crack[pixel] * 0.2;
        // Baked ambient occlusion belongs in the albedo, not only in the ORM map. A corner that
        // is geometrically occluded reads darker even in flat light; leaving the base colour
        // untouched made every joint look painted on. Keep most of the colour at full AO so the
        // texture does not turn into a dirty smear.
        const occlusionShade = (0.98 + exposure * 0.02) * (0.72 + geometryAo * 0.28);
        const tintMean = (tint(0) + tint(1) + tint(2)) / 3 || 1;
        const authoredChroma = Math.max(authoredColour[0], authoredColour[1], authoredColour[2])
          - Math.min(authoredColour[0], authoredColour[1], authoredColour[2]);
        // When the prompt names a material, neutral plan/neural colours are not evidence that
        // the material is grey. Wood, marble, steel and cloth must keep their own family palette;
        // a strongly chromatic authored colour (red paint, brass, blue cloth) is an explicit
        // user choice and wins instead. Lava always owns its palette because its emission ramp
        // cannot be layered over a grey rock body.
        // A roof palette is host-derived (see ROOF_HOST_PALETTES), so a merely warm authored
        // grey must not multiply slate back into plum. A strongly coloured recipe roof - a
        // terracotta well cap, a red tiled house - is still an explicit choice and wins.
        const familyPalette = family === "lava"
          || (family !== "plain" && (family === promptFamily || family === "roof") && authoredChroma < 0.16);
        for (let channel = 0; channel < 3; channel += 1) {
          // The hue term is a saturation boost, not a neutral hue rotation: at 0.85 it turned
          // the already-warm wood tint into orange plastic. Timber keeps its brown ratio, with
          // only a light cast from the generated palette.
          const hue = 1 + (tint(channel) / tintMean - 1) * (structuralKind === "wood" ? 0.12 : 0.85);
          // COLOR_0 is the plan's unlit authored colour. Dividing it by a made-up preview key
          // light baked that light into the texture and lifted dark wood, leather and red paint
          // toward cream; the viewport applies its own lighting, so the map must stay unlit.
          const unlit = clamp01(authoredColour[channel]);
          // A heat material owns its palette: the plan's grey rock colour must not turn molten
          // lava back into a quarry block. The trained lava descriptor supplies the dark basalt
          // and orange fracture ramp; the hot blend below adds the visible glow.
          // The trained wood palette is a golden honey-oak; under a game key light it read as
          // orange plastic. Grade it toward real timber, with the planner's dark/pale wood
          // classes keeping their own value range. Strongly chromatic authored paint (a red
          // wooden door) is a user choice and is not graded.
          // The final grain pass darkened the board enough that a chair read as near-black
          // walnut. Lift the timber value while keeping the warm ratio and the latewood step; the
          // test ceiling is still a mid-brown, not a key-lit honey oak.
          const woodGrade = family === "wood" && familyPalette
            ? (kindIndex[pixel] === 22 ? 0.9 : kindIndex[pixel] === 21 ? 0.6 : 0.72)
            : 1;
          const coloured = familyPalette ? clamp01(tint(channel)) * woodGrade : unlit;
          const heated = hot > 0.01 && glow
            ? clamp01(coloured * (1 - hot * 0.35) + (glow[channel] / 255) * hot * 0.65)
            : coloured;
          // Latewood is not just darker: it is a little redder and less blue than earlywood.
          // A scalar grain left timber monochrome, while a real board shifts hue across a ring.
          // Low microHeight is latewood. Real latewood is the darker, redder band; earlywood is
          // lighter and slightly cooler. The old sign warmed the earlywood instead, which made
          // the grain look like painted pinstripes rather than a ring structure.
          const grainHue = structuralKind === "wood" ? (0.5 - microHeight[pixel]) * 0.3 : 0;
          const grainTint = channel === 0 ? 1 + grainHue
            : channel === 1 ? 1 + grainHue * 0.4
              : 1 - grainHue * 0.8;
          base[offset + channel] = Math.round(clamp01(heated * detail * hue * grainTint * carve * occlusionShade) * 255);
        }
        base[offset + 3] = 255;
      } else if (!atlas || detailAtlas) {
        // No authored vertex colours were available: keep the trained procedural finish, but
        // still carry the object-space tooth. Otherwise an imported mesh without COLOR_0 baked
        // as a flat tint and lost every bit of surface detail the normal map was showing.
        const grainTooth = (microHeight[pixel] - 0.5) * (0.24 + texMaterial.grain * 2.2)
          + (softenedMicro[pixel] - 0.5) * 0.12
          + (mesoHeight[pixel] - 0.5) * 0.18;
        const detail = clamp01(0.82 - texMaterial.albedoRange * (1 - relief[pixel]) * 0.18)
          * clamp01(1 + grainTooth);
        const carve = 1 - crack[pixel] * 0.2;
        const grainHue = (microHeight[pixel] - 0.5) * 0.18;
        base[offset] = Math.round(clamp01(detail * tint(0) * (1 + grainHue) * carve) * 255);
        base[offset + 1] = Math.round(clamp01(detail * tint(1) * (1 + grainHue * 0.3) * carve) * 255);
        base[offset + 2] = Math.round(clamp01(detail * tint(2) * (1 - grainHue * 0.7) * carve) * 255);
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

      // Geometry-aware wear and grime are applied to the procedural albedo, not to a painted
      // 360° atlas: an AI view already contains its own lighting and surface story. Worn convex
      // edges catch the material's light tone; recessed creases and upward dust mix toward its
      // shadow. The masks are also reused by roughness and AO below, so all three PBR maps agree.
      if (!atlas && samples && !orbitColour) {
        if (edge > 0.002) {
          // Hard materials lose their finish at a corner before soft ones do. The wear colour is
          // the material's own light tone, so a worn steel edge polishes while a worn timber edge
          // exposes pale raw wood instead of a generic white rim.
          const wear = edge * (family === "metal" ? 0.5 : family === "wood" ? 0.44 : family === "stone" ? 0.4 : 0.34);
          for (let channel = 0; channel < 3; channel += 1) {
            const current = base[offset + channel] / 255;
            const worn = clamp01(texMaterial.light[channel]);
            base[offset + channel] = Math.round(clamp01(current * (1 - wear) + worn * wear) * 255);
          }
        }
        if (grime > 0.002) {
          const dirt = grime * 0.34;
          for (let channel = 0; channel < 3; channel += 1) {
            const current = base[offset + channel] / 255;
            const soil = clamp01(texMaterial.shadow[channel]);
            base[offset + channel] = Math.round(clamp01(current * (1 - dirt) + soil * dirt) * 255);
          }
        }
      }

      // A glass class keeps the atlas's surface information but is composited with a partial
      // alpha. This is deliberately a per-texel mask: a bottle's metal cap and a window frame
      // remain opaque in the same packed material.
      if (kindIndex[offset / 4] === 12) {
        base[offset + 3] = 170;
        hasGlass = true;
      }

      // Normals come from the height field, never from the atlas's own lighting: a lit
      // photograph used as height turns the studio key light into a fake ridge across the model.
        const structuralKind = family === "lava" || family === "marble" ? null : structuralStencil(kindIndex[pixel], family);
      // A chart can be packed at a different density from its neighbour. The same height
      // gradient then produced a stronger normal on one side of the seam. Toning down the
      // world-space grain keeps the board readable without turning each chart edge into a ridge.
      const normalGain = (0.96 - realism * 0.32) * (0.7 + detailAmount * 0.55) * texMaterial.normalScale
        * (structuralKind === "wood" ? 1.0 : structuralKind === "metal" ? 0.72 : 1)
        // Worn edges are smoother than the surrounding finish, so their normal loses a little
        // of its tooth instead of staying uniformly sharp.
        * (1 - edge * 0.3)
        // A quoin corner is a few texels wide, so the per-texel tooth aliased there as soon as
        // a renderer actually read the map. The same bend mask that calms the albedo calms the
        // slope; flats keep their full grain.
        * (1 - geometryBend * 0.55);
      // A normal map is read by the highlight, not by its own contrast. The old gain made every
      // board-scale blob a 40° slope, which is what looked like melted plastic; the macro layer
      // now supplies the readable joints and the fine layer below supplies the tooth.
      // The four neighbours are on the wrapped map. Computing the indices once removes eight
      // closure calls and modulo operations per texel from the hottest loop in the bake.
      const row = y * width;
      const left = row + (x > 0 ? x - 1 : width - 1);
      const right = row + (x + 1 < width ? x + 1 : 0);
      const up = (y > 0 ? y - 1 : height - 1) * width + x;
      const down = (y + 1 < height ? y + 1 : 0) * width + x;
      const macroDx = (normalField[left] - normalField[right]) * texMaterial.slope * scale * normalGain * 0.9;
      const macroDy = (normalField[up] - normalField[down]) * texMaterial.slope * scale * normalGain * 0.9;
      // Two-scale normal: the macro relief above plus a fine tooth layer. In modern PBR the
      // detail normal is what survives under a highlight when the large grain is only a few
      // millimetres deep; it is kept out of albedo to avoid a chipped-paint look.
      let detailDx = 0;
      let detailDy = 0;
      if (!atlas && samples) {
        const microStrength = texMaterial.microNormal
          * (0.35 + detailAmount * 0.55)
          * (0.75 + variation * 0.5);
        // The fine layer was present but only a degree or two deep, so it vanished under the
        // macro slope and the surface read as smooth at arm's length. This gain makes the grain,
        // pores and brush marks visible in the highlight while the cap below keeps it a surface.
        // Wood and stone read through their high-frequency relief under a grazing highlight. The
        // old multiplier kept the maps technically detailed but visually smooth at arm's length;
        // this lifts that tooth without turning the whole surface into a sawtooth (the tilt cap
        // below still applies).
        const microScale = structuralKind === "wood" ? 6.2 : 4.8;
        detailDx = (softenedMicro[left] - softenedMicro[right]) * microStrength * microScale;
        detailDy = (softenedMicro[up] - softenedMicro[down]) * microStrength * microScale;
      }
      const dx = macroDx + detailDx;
      const dy = macroDy + detailDy;
      // A material's slope can be arbitrarily high in the generated field. Without a cap that
      // bakes a 45°+ sawtooth normal and every flat box reads as corrugated card. Clamp the
      // tangent-space tilt so grain stays a surface, not a landform, at any bake resolution.
      // Math.hypot is robust but does range-reduction work that is pointless for three finite
      // values; the plain square root is materially faster in this per-texel path.
      const tilt = Math.sqrt(dx * dx + dy * dy);
      const cap = tilt > 0.84 ? 0.84 / tilt : 1;
      const cappedX = dx * cap;
      const cappedY = dy * cap;
      const length = Math.sqrt(cappedX * cappedX + cappedY * cappedY + 1);
      normal[offset] = Math.round((-cappedX / length) * 127.5 + 127.5);
      normal[offset + 1] = Math.round((-cappedY / length) * 127.5 + 127.5);
      normal[offset + 2] = Math.round((1 / length) * 127.5 + 127.5);
      normal[offset + 3] = 255;

      // glTF reads occlusion from red, roughness from green and metalness from blue. Occlusion is
      // multi-radius cavity occlusion, not a one-pixel difference: crevices hold shadow and
      // exposed edges stay clean, which is most of what makes a bake look expensive.
      // Wood is matte and its roughness follows the grain only weakly. Giving it the generic
      // relief-driven breakup produced large glossy/dull islands under a highlight, which is a
      // big part of why a chair read as polished caramel rather than timber.
      // Roughness follows the finish, but a height field that swings it by a third turned the
      // ORM map into green confetti. Real break-up is a few percent around the material's own
      // value, with the large pattern carried by the world-space field below.
      const reliefRoughness = structuralKind === "wood"
        ? (relief[pixel] - 0.5) * 0.05
        : (relief[pixel] - 0.5) * (0.07 + texMaterial.albedoRange * 0.18 + texMaterial.porosity * 0.2);
      const roughness = texMaterial.roughness + roughnessTrim
        + (0.5 - exposure) * (0.22 + texMaterial.porosity)
        + reliefRoughness
        // Grain changes the finish as well as the height: latewood takes a slightly different
        // polish from earlywood, which is what makes a flat timber value look like a material.
        + (microHeight[pixel] - 0.5) * (structuralKind === "wood" ? 0.09 : 0.05)
        + crack[pixel] * (0.14 + texMaterial.contrast * 0.06)
        // Polished wear on convex edges, rougher dirt in creases, plus independent breakup so
        // the roughness map is not a single scalar repeated across a whole material.
        - edge * (0.08 + texMaterial.edgeWear * 0.12)
        + grime * (0.08 + texMaterial.porosity * 0.45)
        + (atlas ? 0 : (field[pixel] - 0.5) * texMaterial.roughnessVariation * (structuralKind === "wood" ? 0.05 : 0.2));
      // Geometric AO is the broad shadow under an arm, inside a hem and between two legs;
      // texture-space cavity only sees the small relief pattern. Multiplying the two is what
      // makes the ORM map read as an actual object instead of a painted surface.
      const bakedOcclusion = texMaterial.occlusion + (1 - texMaterial.occlusion) * exposure
        - crack[pixel] * 0.3 - grime * 0.18 + edge * 0.04;
      orm[offset] = Math.round(clamp01(bakedOcclusion * (0.15 + geometryAo * 0.85)) * 255);
      orm[offset + 1] = Math.round(clamp01(roughness) * 255);
      orm[offset + 2] = Math.round(clamp01(texMaterial.metalness + (relief[pixel] - 0.5) * (0.12 + texMaterial.contrast * 0.08)) * 255);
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
    // Grow every island a few texels into the empty atlas space before the tile fill does the
    // rest. This is valid for both the box layout and an authored xatlas atlas; xatlas padding
    // only protects the island boundary, while mip filtering reaches further into empty space.
    // The box-specific tile fill below is skipped for an authored atlas. Bilinear filtering, anisotropic taps and every mip level below the first read beyond
    // an island's edge; filling that space with one average colour per tile pulled every edge
    // toward a flat tone (measured 8–28 levels away from the island's own colour on real builds).
    // Extending the island's own paint outward — the local mean of it, not one sharp texel — keeps
    // the edge continuous, which is what stops the pale rims and washed-out mip levels. Normal and
    // ORM maps are dilated with the same mask so an edge texel keeps a real surface direction
    // instead of the neutral filler.
    let filled = new Uint8Array(pixels);
    // Which material each texel's paint belongs to. A halo must only ever extend its own material:
    // averaging across a two-texel gap between a stone island and a wooden one would tint both edges
    // with the other's colour, exactly at the scale a bilinear tap reads.
    const painted = new Uint8Array(pixels);
    for (let index = 0; index < pixels; index += 1) {
      filled[index] = samples.coverage[index];
      if (filled[index]) painted[index] = samples.materials[index] + 1;
    }
    // Five texels covers bilinear taps and the first mip level at every bake size; more only costs
    // bake time.
    const halo = Math.max(3, Math.round(width / 260));
    // A filter resolves a wider mean than a 5×5 window at bake resolution, and the bilinear rings are
    // wider still. Matching that spread is what keeps the extension continuous across plate grooves
    // and brushed streaks, where a narrow window drifts from the mean a tap actually samples. Past
    // the bilinear rings the halo only has to stay smooth, so it widens by a cheap 3×3 instead.
    const windowRadius = (ring: number): number => (ring < 2 ? 4 : ring < 4 ? 3 : 2);
    const neighbours = [-1, 1, -width, width];
    // Only the frontier grows each pass: rescanning the whole atlas per ring cost more than every
    // other step of the bake together.
    let frontier: number[] = [];
    for (let pixel = 0; pixel < pixels; pixel += 1) if (filled[pixel]) frontier.push(pixel);
    // A texel filled this pass must not feed its own ring: every ring is the mean of the ring before
    // it, so the extension stays a widening average instead of smearing in scan order.
    const staged = new Uint8Array(pixels);
    for (let pass = 0; pass < halo && frontier.length; pass += 1) {
      const grown: number[] = [];
      for (const source of frontier) {
        const sourceX = source % width;
        for (const step of neighbours) {
          if (step === -1 && sourceX === 0) continue;
          if (step === 1 && sourceX === width - 1) continue;
          const pixel = source + step;
          if (pixel < 0 || pixel >= pixels || filled[pixel] || staged[pixel]) continue;
          staged[pixel] = 1;
          painted[pixel] = painted[source];
          grown.push(pixel);
          const x = pixel % width;
          const y = (pixel - x) / width;
          const to = pixel * 4;
          // Average the filled part of the window instead of copying one texel. A single copied
          // texel keeps the island's sharpest detail in the halo, which a bilinear or mip tap
          // then reads as a bright or dark rim; the local mean is what the filter was going to
          // produce anyway, and it is the better extension of a detailed albedo.
          let red = 0, green = 0, blue = 0, taps = 0;
          let nx = 0, ny = 0, nz = 0;
          let ox = 0, oy = 0, oz = 0;
          const radius = windowRadius(pass);
          for (let dy = -radius; dy <= radius; dy += 1) {
            const row = y + dy;
            if (row < 0 || row >= height) continue;
            for (let dx = -radius; dx <= radius; dx += 1) {
              if (dx === 0 && dy === 0) continue;
              const column = x + dx;
              if (column < 0 || column >= width) continue;
              const candidate = row * width + column;
              if (!filled[candidate] || painted[candidate] !== painted[pixel]) continue;
              const at = candidate * 4;
              red += base[at]; green += base[at + 1]; blue += base[at + 2];
              nx += normal[at]; ny += normal[at + 1]; nz += normal[at + 2];
              ox += orm[at]; oy += orm[at + 1]; oz += orm[at + 2];
              taps += 1;
            }
          }
          if (!taps) { staged[pixel] = 0; continue; }
          base[to] = Math.round(red / taps);
          base[to + 1] = Math.round(green / taps);
          base[to + 2] = Math.round(blue / taps);
          normal[to] = Math.round(nx / taps);
          normal[to + 1] = Math.round(ny / taps);
          normal[to + 2] = Math.round(nz / taps);
          orm[to] = Math.round(ox / taps);
          orm[to + 1] = Math.round(oy / taps);
          orm[to + 2] = Math.round(oz / taps);
        }
      }
      for (const pixel of grown) { filled[pixel] = 1; staged[pixel] = 0; }
      frontier = grown;
    }
    // Box atlas space has six tiles. Fill every texel no triangle owns with that tile's average
    // baked colour, not white. This removes the large blank regions that read as missing
    // texture, and gives bilinear/mip taps around an island a matching colour to fade into.
    if (!boxSpace) {
      // Authored xatlas atlases have no face tiles: the halo above already extends every island.
      // Any remaining space is genuinely unused. Leave it neutral so mip filtering cannot pull
      // an unrelated island's colour across the atlas.
      for (let index = 0; index < pixels; index += 1) {
        if (samples.coverage[index] || filled[index]) continue;
        const offset = index * 4;
        base[offset] = 255; base[offset + 1] = 255; base[offset + 2] = 255; base[offset + 3] = 255;
        normal[offset] = 128; normal[offset + 1] = 128; normal[offset + 2] = 255; normal[offset + 3] = 255;
        orm[offset] = 255; orm[offset + 1] = Math.round(clamp01(baseMaterial.roughness) * 255);
        orm[offset + 2] = Math.round(clamp01(baseMaterial.metalness) * 255); orm[offset + 3] = 255;
      }
    } else {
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
        // A dilated texel already carries the island's own colour; only the rest of the tile gets
        // the flat average.
        if (samples.coverage[pixel] || filled[pixel]) continue;
        const face = row * 3 + Math.min(2, Math.floor(((x + 0.5) / width) * 3));
        const offset = pixel * 4;
        base[offset] = filler[face * 3];
        base[offset + 1] = filler[face * 3 + 1];
        base[offset + 2] = filler[face * 3 + 2];
        base[offset + 3] = 255;
      }
    }
    }
  }

  // Flood-fill every gutter and chart hole before resolving the bake. This is what keeps
  // bilinear and mip filtering from pulling the white filler into a seam.
  if (samples && !atlas) {
    fillAtlasGutter(base, normal, orm, emissive, samples.coverage, width, height);
  }

  // Resolve the supersampled bake. Everything above ran at `bake` pixels per tile, so the
  // downsample is what turns those extra samples into clean edges instead of softer ones.
  const outWidth = Math.floor(width / factor);
  const outHeight = Math.floor(height / factor);
  const resample = (image: Buffer, normalMap = false): Buffer =>
    factor > 1 ? downsample(image, width, height, factor, normalMap) : image;
  // Level 4 is faster than 5 on these maps at about 3% larger output; the texture is embedded
  // in a GLB, not downloaded as a standalone PNG, so the trade favours bake time.
  const basePng = encodePng(outWidth, outHeight, resample(base), 4);
  // The normal and ORM maps are noise-dominated, so the slow deflate levels buy little on them and
  // the albedo keeps the effort instead; this is what holds the bake under its time budget.
  const normalPng = encodePng(outWidth, outHeight, resample(normal, true), 4);
  // Occlusion, roughness and metalness ship at the albedo's own resolved resolution. The old
  // half-size mask blurred millimetre-scale roughness breakup and edge wear into broad patches,
  // which was most visible on brushed metal, fabric and worn paint. A full-size mask keeps the
  // cavity, edge and material variation on the same texels as the colour and normal maps.
  const ormPng = encodePng(outWidth, outHeight, resample(orm), 4);
  const emissivePng = emissivePixels > 0 ? encodePng(outWidth, outHeight, resample(emissive), 6) : undefined;
  const textured = addTextureToGlb(glb, basePng, {
    normalPng,
    ormPng,
    emissivePng,
    // The bake's height field carries a lot of fine structure; at full strength the normal map
    // turned planks and panels into corrugated plastic under a highlight. Keep the form, calm it.
    normalScale: Math.min(1.05, baseMaterial.normalScale * 0.9 + 0.06) * 0.68,
    transparent: hasGlass,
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
  // The base material is only the seed carrier now. The first surface material is the
  // trained descriptor that painted the model, so the result and notes identify it instead
  // of reporting the unused stock base id.
  const leadMaterial = materialsByCode.get(0) ?? Array.from(materialsByCode.values())[0] ?? baseMaterial;
  return {
    glb: textured.glb,
    kind: leadMaterial.id,
    method: `${atlas ? `${hasOrbit ? "ai-360" : "ai-front"}${detailAtlas ? "-detail" : ""}` : orbitSampler ? "ai-views-360" : (options.aiViews || options.views360 || options.reference) ? "ai-views" : `generated ${leadMaterial.id}`}${emissivePng ? "+emission" : ""}`,
    emissive: Boolean(emissivePng),
    uv: textured.uvs,
    aiPainted: Boolean(atlas || options.aiViews || options.views360 || options.reference),
  };
}
