/**
 * Procedural detail textures for the offline mesh generator.
 *
 * The builder writes flat-coloured geometry, which reads as plastic. These are small,
 * tileable grayscale textures (RGB so every glTF importer accepts them) that are multiplied
 * by each part's own colour, so a crate keeps its paint while gaining wood grain and a boulder
 * gains pitted rock instead of a uniform grey surface. Nothing is downloaded and nothing is
 * random at runtime: the same prompt always produces the same pixels.
 */
import zlib from "node:zlib";

export const SURFACES = ["smooth", "wood", "rock", "metal", "fabric", "foliage", "bark"] as const;
export type MeshSurface = (typeof SURFACES)[number];

export const TEXTURE_KINDS = ["wood", "rock", "metal", "fabric", "foliage", "bark", "hide", "scale", "membrane", "lava"] as const;
export type MeshTextureKind = (typeof TEXTURE_KINDS)[number];

/** Detail textures are deliberately small: they multiply a colour, they are not hero art. */
const SIZE = 128;
const TAU = Math.PI * 2;

const hash2 = (x: number, y: number, seed: number): number => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/**
 * Value noise on a lattice that wraps at `cells`, so the finished tile repeats without a seam.
 * `x` and `y` are tile coordinates in the range 0..1.
 */
function tileNoise(x: number, y: number, cells: number, seed: number): number {
  const px = x * cells;
  const py = y * cells;
  const xi = Math.floor(px);
  const yi = Math.floor(py);
  const fx = px - xi;
  const fy = py - yi;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (dx: number, dy: number) => hash2(((xi + dx) % cells + cells) % cells, ((yi + dy) % cells + cells) % cells, seed);
  const top = at(0, 0) + (at(1, 0) - at(0, 0)) * sx;
  const bottom = at(0, 1) + (at(1, 1) - at(0, 1)) * sx;
  return top + (bottom - top) * sy;
}

/** Several octaves of tileable noise, normalised to 0..1. */
function fractal(x: number, y: number, cells: number, seed: number, octaves = 4): number {
  let total = 0;
  let weight = 1;
  let sum = 0;
  for (let i = 0; i < octaves; i += 1) {
    total += tileNoise(x, y, cells * 2 ** i, seed + i * 31) * weight;
    sum += weight;
    weight *= 0.55;
  }
  return total / sum;
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/**
 * One pattern per surface. Every value stays below 1 so the part's own colour still decides
 * the hue; the pattern only supplies the depth a flat colour is missing.
 */
const PATTERNS: Record<MeshTextureKind, (u: number, v: number) => number> = {
  wood: (u, v) => {
    // Grain runs along V with integer cycles across U, so it tiles and never washes out.
    const wobble = (fractal(u, v, 6, 11, 3) - 0.5) * 0.6;
    const grain = 0.5 + 0.5 * Math.sin((u * 5 + wobble) * TAU);
    const pores = fractal(u, v, 32, 23, 3);
    return clamp01(0.70 + 0.20 * Math.pow(grain, 2.2) + 0.09 * (pores - 0.5));
  },
  rock: (u, v) => {
    const broad = fractal(u, v, 3, 41, 4);
    const grit = fractal(u, v, 24, 57, 3);
    const cracks = Math.abs(fractal(u, v, 5, 71, 3) - 0.5);
    return clamp01(0.52 + 0.42 * broad + 0.12 * (grit - 0.5) + 0.30 * Math.min(0.12, cracks));
  },
  metal: (u, v) => {
    // Brushed steel: long horizontal streaks plus the faintest vertical break-up.
    const brushed = fractal(u, v, 3, 83, 3);
    const streak = tileNoise(u * 0.24, v, 2, 97);
    return clamp01(0.80 + 0.16 * (brushed - 0.5) + 0.10 * (streak - 0.5));
  },
  fabric: (u, v) => {
    const weave = (Math.sin(u * 24 * TAU) * Math.sin(v * 24 * TAU) + 1) / 2;
    const slub = fractal(u, v, 16, 101, 3);
    return clamp01(0.74 + 0.13 * weave + 0.12 * (slub - 0.5));
  },
  foliage: (u, v) => {
    const clumps = fractal(u, v, 5, 113, 4);
    const leaves = fractal(u, v, 20, 127, 3);
    return clamp01(0.46 + 0.46 * clumps + 0.22 * (leaves - 0.5));
  },
  bark: (u, v) => {
    const ridges = 0.5 + 0.5 * Math.sin((u * 7 + (fractal(u, v, 4, 131, 3) - 0.5) * 1.4) * TAU);
    const fibre = fractal(u, v, 28, 149, 3);
    return clamp01(0.48 + 0.34 * ridges + 0.16 * (fibre - 0.5));
  },
  hide: (u, v) => {
    // Short strands running down the body, broken up by clumps so fur does not look like cloth.
    // Keep the map near white: it multiplies the animal's own colour, so a dark base would
    // turn every fox and horse muddy instead of adding fur detail.
    const strands = 0.5 + 0.5 * Math.sin((v * 46 + (fractal(u, v, 9, 167, 3) - 0.5) * 3.2) * TAU);
    const clumps = fractal(u, v, 13, 173, 4);
    const mottling = fractal(u, v, 4, 179, 3);
    return clamp01(0.84 + 0.10 * strands + 0.07 * (clumps - 0.5) + 0.05 * (mottling - 0.5));
  },
  membrane: (u, v) => {
    // A pale sheet crossed by thin veins: the walls of a jittered cell lattice, with light
    // passing through the middle of each cell. This is what a wing, a fin or a veil is, and it
    // must not read as fur or as cloth.
    const cells = 7;
    const jitter = (fractal(u, v, 3, 191, 2) - 0.5) * 0.9;
    const px = u * cells + jitter;
    const py = v * cells + jitter * 0.7;
    const fx = px - Math.floor(px);
    const fy = py - Math.floor(py);
    const edge = Math.min(fx, 1 - fx, fy, 1 - fy);
    const wall = smoothstep(0.02, 0.1, edge);
    const sheen = fractal(u, v, 5, 197, 3);
    return clamp01(0.72 + 0.26 * wall + 0.06 * (sheen - 0.5));
  },
  scale: (u, v) => {
    // Overlapping rounded plates. Rows are staggered so the detail reads as reptile skin
    // rather than a regular tiled floor, and the intersection rings become the scale edges.
    const rows = 24;
    const columns = 18;
    const row = Math.floor(v * rows);
    const stagger = row % 2 === 0 ? 0.5 : 0;
    const sx = ((u * columns + stagger) % 1 + 1) % 1;
    const sy = ((v * rows) % 1 + 1) % 1;
    const plate = 1 - smoothstep(0.03, 0.16, Math.hypot((sx - 0.5) * 1.12, sy - 0.5));
    const fine = fractal(u, v, 32, 191, 3);
    return clamp01(0.74 + 0.18 * plate + 0.08 * (fine - 0.5));
  },
  lava: (u, v) => {
    // Dark cooled crust with a network of hot fissures. The base colour stays subdued; the
    // emissive map uses the same field to light only the cracks.
    const crust = fractal(u, v, 4, 211, 4);
    const fissure = 1 - smoothstep(0.018, 0.085, Math.abs(fractal(u, v, 6, 223, 3) - 0.5));
    const fine = fractal(u, v, 28, 229, 3);
    return clamp01(0.30 + 0.42 * crust + 0.22 * fissure + 0.06 * fine);
  },
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** Encodes 8-bit RGB pixels as a PNG. Small and dependency-free, which is all this needs. */
function encodePng(width: number, height: number, rgb: Buffer): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const cache = new Map<MeshTextureKind, Buffer>();

/** The PNG bytes for a surface's detail map. Cached: generation is deterministic. */
export function meshTexturePng(kind: MeshTextureKind): Buffer {
  const held = cache.get(kind);
  if (held) return held;
  const pattern = PATTERNS[kind];
  const pixels = Buffer.alloc(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const value = Math.round(clamp01(pattern((x + 0.5) / SIZE, (y + 0.5) / SIZE)) * 255);
      const at = (y * SIZE + x) * 3;
      pixels[at] = value;
      pixels[at + 1] = value;
      pixels[at + 2] = value;
    }
  }
  const png = encodePng(SIZE, SIZE, pixels);
  cache.set(kind, png);
  return png;
}

/**
 * Samples the grayscale detail map at a surface UV. The local mesh builder uses this to bake
 * the same grain, rock and hide detail into per-vertex colours for the Studio MeshPart, which
 * cannot carry the preview's texture file without uploading it.
 */
export function meshTextureValue(kind: MeshTextureKind, u: number, v: number): number {
  const wrap = (value: number) => ((value % 1) + 1) % 1;
  return clamp01(PATTERNS[kind](wrap(u), wrap(v)));
}

/** How many texture repeats a stud gets, per surface, so detail density stays believable. */
export const TEXTURE_REPEAT: Record<MeshTextureKind, number> = {
  wood: 0.55,
  rock: 0.75,
  metal: 1.4,
  fabric: 2,
  foliage: 1,
  bark: 1.1,
  hide: 2.2,
  scale: 2.6,
  membrane: 1.6,
  lava: 1.3,
};

/** The surface an AI scene should use when it did not say, inferred from the part's name. */
export function surfaceFromText(text: string): MeshSurface {
  const value = text.toLowerCase();
  if (/\b(bark|log|trunk|branch|stump)\b/.test(value)) return "bark";
  if (/\b(leaf|leaves|foliage|bush|shrub|hedge|vine|moss|grass|pine|tree)\b/.test(value)) return "foliage";
  if (/\b(rock|stone|boulder|cliff|cobble|granite|slate|rubble)\b/.test(value)) return "rock";
  if (/\b(metal|steel|iron|gold|silver|brass|copper|chrome|gear|blade|sword|pipe|frame)\b/.test(value)) return "metal";
  if (/\b(cloth|fabric|canvas|sail|banner|flag|cushion|rope|sack|bag)\b/.test(value)) return "fabric";
  if (/\b(wood|plank|timber|crate|barrel|beam|board|handle|door|deck|stave|chest)\b/.test(value)) return "wood";
  return "smooth";
}
