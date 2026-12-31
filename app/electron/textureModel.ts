/**
 * Local texture model.
 *
 * This is a prompt-driven procedural texture engine, not a downloaded neural network. It reads
 * a short material description ("molten lava", "galaxy nebula", "pink with gold speckles"),
 * selects a palette and pattern, and writes a tileable 360° atlas with:
 *
 * - base colour (sRGB),
 * - a tangent-space normal map derived from a height field,
 * - a packed metallic-roughness map (glTF: roughness in green, metallic in blue).
 *
 * The atlas is wrapped around the mesh with the existing cylindrical UV writer, so every side of
 * the model gets the texture and the horizontal seam is invisible. It runs on the CPU in about a
 * second, needs no download, no key and no GPU, and never changes the geometry.
 */
import { addTextureToGlb, encodePng } from "./meshTexture";

export type Rgb = [number, number, number];

export const TEXTURE_PATTERNS = [
  "cracks",
  "veins",
  "rust",
  "moss",
  "facets",
  "circuit",
  "stripes",
  "cells",
  "wood",
  "hologram",
  "brushed",
  "speckles",
  "checker",
  "swirl",
  "glitch",
  "camo",
  "nebula",
  "bricks",
  "planks",
  "blades",
  "dunes",
  "waves",
  "weave",
] as const;

export type TexturePattern = (typeof TEXTURE_PATTERNS)[number];

export type TextureStyle = {
  id: string;
  label: string;
  keywords: string[];
  pattern: TexturePattern;
  colors: Rgb[];
  roughness: number;
  metallic: number;
  relief: number;
  /** Emissive strength for materials with glowing cracks, lines or stars. */
  emissive?: number;
};

export type TextureStyleOverride = {
  pattern?: TexturePattern;
  colors?: Rgb[];
  roughness?: number;
  metallic?: number;
  relief?: number;
};

export type TextureModelOptions = {
  size?: number;
  style?: TextureStyleOverride;
};

export type TextureModelResult = {
  glb: Buffer;
  baseGlb: Buffer;
  method: string;
  message: string;
};

export type TextureImageResult = {
  width: number;
  height: number;
  data: Uint8Array;
  method: string;
  label: string;
};

const STYLES: TextureStyle[] = [
  {
    id: "lava",
    label: "Molten lava",
    keywords: ["lava", "magma", "volcano", "volcanic", "ember", "inferno", "molten", "eruption"],
    pattern: "cracks",
    colors: [[18, 8, 6], [116, 22, 8], [255, 72, 10], [255, 214, 92]],
    roughness: 0.74,
    metallic: 0.04,
    relief: 1.6,
    emissive: 1.7,
  },
  {
    id: "galaxy",
    label: "Galaxy nebula",
    keywords: ["galaxy", "galactic", "space", "cosmic", "cosmos", "nebula", "star", "starry", "astral"],
    pattern: "nebula",
    colors: [[5, 3, 20], [55, 20, 170], [220, 45, 205], [130, 240, 255]],
    roughness: 0.34,
    metallic: 0.35,
    relief: 0.9,
    emissive: 0.85,
  },
  {
    id: "rust",
    label: "Corroded metal",
    keywords: ["rust", "rusted", "rusty", "corroded", "corrosion", "iron", "steel", "scrap", "weathered"],
    pattern: "rust",
    colors: [[32, 18, 11], [112, 55, 28], [196, 104, 44], [230, 161, 90]],
    roughness: 0.86,
    metallic: 0.58,
    relief: 1.3,
  },
  {
    id: "marble",
    label: "Veined marble",
    keywords: ["marble", "stone", "vein", "veined", "granite", "rock", "alabaster"],
    pattern: "veins",
    colors: [[44, 42, 40], [168, 164, 154], [242, 240, 232], [224, 188, 92]],
    roughness: 0.3,
    metallic: 0.04,
    relief: 0.55,
  },
  {
    id: "moss",
    label: "Overgrown moss",
    keywords: ["moss", "mossy", "forest", "overgrown", "jungle", "leaf", "leafy", "wild"],
    pattern: "moss",
    colors: [[10, 24, 12], [35, 92, 34], [92, 166, 58], [180, 222, 96]],
    roughness: 0.94,
    metallic: 0.0,
    relief: 1.5,
  },
  {
    id: "crystal",
    label: "Crystal facets",
    keywords: ["crystal", "crystalline", "gem", "jewel", "prism", "diamond", "quartz", "amethyst"],
    pattern: "facets",
    colors: [[8, 19, 31], [30, 127, 168], [124, 231, 255], [245, 255, 255]],
    roughness: 0.12,
    metallic: 0.22,
    relief: 1.0,
    emissive: 0.7,
  },
  {
    id: "circuit",
    label: "Neon circuitry",
    keywords: ["circuit", "circuitry", "cyber", "cyberpunk", "tech", "techno", "neon", "robot", "digital"],
    pattern: "circuit",
    colors: [[5, 7, 12], [11, 43, 58], [0, 229, 255], [255, 43, 214]],
    roughness: 0.26,
    metallic: 0.82,
    relief: 1.4,
    emissive: 1.5,
  },
  {
    id: "tiger",
    label: "Tiger stripes",
    keywords: ["tiger", "striped", "stripe", "zebra", "tribal"],
    pattern: "stripes",
    colors: [[26, 13, 5], [128, 58, 12], [217, 107, 18], [255, 179, 71]],
    roughness: 0.56,
    metallic: 0.04,
    relief: 0.7,
  },
  {
    id: "snow",
    label: "Fresh snow",
    keywords: ["snow", "snowy", "snowfall", "blizzard", "tundra", "sleet", "hail"],
    pattern: "dunes",
    colors: [[88, 112, 148], [170, 196, 226], [228, 240, 252], [255, 255, 255]],
    roughness: 0.62,
    metallic: 0.0,
    relief: 0.75,
  },
  {
    id: "ice",
    label: "Frozen ice",
    keywords: ["ice", "icy", "frost", "frosted", "glacier", "frozen", "winter"],
    pattern: "cracks",
    colors: [[28, 66, 92], [84, 160, 192], [168, 226, 246], [248, 255, 255]],
    roughness: 0.14,
    metallic: 0.1,
    relief: 0.9,
  },
  {
    id: "toxic",
    label: "Toxic slime",
    keywords: ["toxic", "acid", "poison", "poisonous", "slime", "radioactive", "venom", "ooze"],
    pattern: "cells",
    colors: [[6, 22, 5], [46, 128, 28], [126, 235, 45], [214, 255, 120]],
    roughness: 0.4,
    metallic: 0.12,
    relief: 1.2,
  },
  {
    id: "wood",
    label: "Polished wood",
    keywords: ["wood", "wooden", "oak", "timber", "plank", "bark", "mahogany"],
    pattern: "wood",
    colors: [[34, 18, 8], [104, 62, 30], [178, 120, 64], [224, 178, 112]],
    roughness: 0.78,
    metallic: 0.0,
    relief: 0.65,
  },
  {
    id: "holographic",
    label: "Holographic foil",
    keywords: ["holographic", "hologram", "iridescent", "rainbow", "prismatic", "opal", "chrome"],
    pattern: "hologram",
    colors: [[36, 8, 58], [255, 59, 141], [255, 210, 59], [59, 255, 210]],
    roughness: 0.16,
    metallic: 0.94,
    relief: 0.35,
    emissive: 0.75,
  },
  {
    id: "gold",
    label: "Gilded metal",
    keywords: ["gold", "golden", "gilded", "brass", "bronze", "treasure"],
    pattern: "brushed",
    colors: [[48, 28, 4], [152, 96, 14], [232, 178, 52], [255, 242, 168]],
    roughness: 0.28,
    metallic: 0.96,
    relief: 0.5,
  },
  {
    id: "chrome",
    label: "Brushed chrome",
    keywords: ["metal", "metallic", "silver", "steel", "aluminum", "aluminium", "brushed", "polished"],
    pattern: "brushed",
    colors: [[24, 27, 32], [112, 120, 132], [196, 204, 216], [250, 253, 255]],
    roughness: 0.2,
    metallic: 1.0,
    relief: 0.4,
  },
  {
    id: "grass",
    label: "Grass turf",
    keywords: ["grass", "grassy", "turf", "lawn", "meadow", "pasture", "grassland"],
    pattern: "blades",
    colors: [[8, 26, 10], [30, 86, 30], [74, 150, 48], [158, 214, 86]],
    roughness: 0.92,
    metallic: 0.0,
    relief: 1.5,
  },
  {
    id: "sand",
    label: "Desert sand",
    keywords: ["sand", "sandy", "desert", "dune", "dunes", "beach", "shore"],
    pattern: "dunes",
    colors: [[92, 68, 34], [168, 132, 76], [218, 184, 120], [248, 226, 170]],
    roughness: 0.88,
    metallic: 0.0,
    relief: 1.0,
  },
  {
    id: "water",
    label: "Ocean water",
    keywords: ["water", "ocean", "sea", "wave", "waves", "river", "lake", "aquatic", "underwater"],
    pattern: "waves",
    colors: [[6, 28, 58], [14, 74, 128], [36, 138, 190], [150, 226, 246]],
    roughness: 0.08,
    metallic: 0.05,
    relief: 0.85,
  },
  {
    id: "brick",
    label: "Red brick",
    keywords: ["brick", "bricks", "brickwork", "masonry", "redbrick"],
    pattern: "bricks",
    colors: [[40, 22, 18], [122, 54, 38], [178, 84, 58], [224, 160, 126]],
    roughness: 0.86,
    metallic: 0.0,
    relief: 1.3,
  },
  {
    id: "fabric",
    label: "Woven fabric",
    keywords: ["fabric", "cloth", "cotton", "wool", "linen", "canvas", "denim", "textile", "woven"],
    pattern: "weave",
    colors: [[28, 26, 40], [66, 74, 112], [112, 130, 168], [198, 212, 232]],
    roughness: 0.92,
    metallic: 0.0,
    relief: 0.9,
  },
  {
    id: "concrete",
    label: "Weathered concrete",
    keywords: ["concrete", "cement", "asphalt", "pavement", "plaster"],
    pattern: "speckles",
    colors: [[52, 52, 56], [118, 118, 122], [168, 168, 172], [214, 214, 218]],
    roughness: 0.9,
    metallic: 0.0,
    relief: 0.8,
  },
];

const PATTERN_WORDS: Array<{ pattern: TexturePattern; words: string[] }> = [
  { pattern: "cracks", words: ["crack", "cracked", "cracking", "fissure", "lava", "magma", "frost"] },
  { pattern: "veins", words: ["vein", "veined", "marble", "marbled"] },
  { pattern: "rust", words: ["rust", "rusted", "rusty", "corroded", "corrosion"] },
  { pattern: "moss", words: ["moss", "mossy", "overgrown", "moss-covered"] },
  { pattern: "facets", words: ["facet", "faceted", "crystal", "gem", "prism", "shattered"] },
  { pattern: "circuit", words: ["circuit", "circuitry", "cyber", "cyberpunk", "neon", "digital"] },
  { pattern: "stripes", words: ["stripe", "striped", "stripes", "tiger", "zebra"] },
  { pattern: "cells", words: ["scale", "scaled", "scaly", "cell", "cellular", "honeycomb", "snake", "dragon"] },
  { pattern: "bricks", words: ["brick", "bricks", "brickwork", "masonry", "cobble", "cobblestone"] },
  { pattern: "planks", words: ["plank", "planks", "floorboard", "floorboards", "boards", "decking"] },
  { pattern: "blades", words: ["grass", "grassy", "turf", "lawn", "meadow"] },
  { pattern: "dunes", words: ["sand", "sandy", "dune", "dunes", "desert", "beach"] },
  { pattern: "waves", words: ["water", "ocean", "wave", "waves", "river", "lake", "sea"] },
  { pattern: "weave", words: ["fabric", "cloth", "woven", "weave", "knit", "denim", "wool"] },
  { pattern: "wood", words: ["wood", "wooden", "timber", "grain"] },
  { pattern: "hologram", words: ["holographic", "hologram", "iridescent", "rainbow", "opal"] },
  { pattern: "brushed", words: ["brushed", "polished", "metal", "metallic", "chrome"] },
  { pattern: "speckles", words: ["speckle", "speckled", "speckles", "spotted", "dot", "dotted", "freckle"] },
  { pattern: "checker", words: ["checker", "checkered", "checkerboard", "plaid"] },
  { pattern: "swirl", words: ["swirl", "swirled", "psychedelic", "trippy", "spiral"] },
  { pattern: "glitch", words: ["glitch", "glitched", "broken", "static", "corrupted"] },
  { pattern: "camo", words: ["camo", "camouflage", "military"] },
  { pattern: "nebula", words: ["galaxy", "nebula", "cosmic", "space", "starry", "star"] },
];

const COLOR_WORDS: Record<string, Rgb> = {
  red: [220, 40, 40],
  crimson: [185, 22, 52],
  ruby: [200, 30, 60],
  pink: [255, 105, 180],
  rose: [240, 120, 150],
  magenta: [255, 0, 200],
  purple: [130, 50, 200],
  violet: [150, 80, 255],
  lavender: [190, 160, 240],
  blue: [40, 90, 220],
  navy: [20, 40, 100],
  cyan: [0, 220, 230],
  teal: [0, 160, 150],
  turquoise: [40, 200, 190],
  mint: [150, 240, 200],
  green: [40, 180, 80],
  emerald: [30, 200, 120],
  lime: [150, 255, 40],
  yellow: [245, 220, 40],
  gold: [255, 190, 40],
  orange: [255, 120, 20],
  bronze: [190, 120, 40],
  copper: [210, 100, 50],
  brown: [120, 75, 40],
  maroon: [120, 20, 40],
  black: [20, 20, 24],
  white: [245, 245, 250],
  silver: [190, 200, 210],
  gray: [130, 135, 145],
  grey: [130, 135, 145],
  sapphire: [30, 70, 200],
  peach: [255, 180, 140],
  tan: [210, 180, 140],
  beige: [225, 205, 170],
  ivory: [255, 250, 230],
  cream: [250, 240, 215],
  olive: [128, 128, 60],
  sky: [120, 180, 240],
  coral: [255, 127, 110],
  indigo: [75, 0, 130],
  amber: [255, 191, 0],
  charcoal: [54, 54, 58],
  slate: [90, 100, 120],
  chocolate: [110, 70, 45],
  plum: [142, 69, 133],
};

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/** Keeps editor values bounded before they reach the pixel loop. */
function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Validates an editor payload from IPC; invalid fields are ignored instead of breaking the bake. */
export function normalizeTextureStyleOverride(raw: unknown): TextureStyleOverride | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const style: TextureStyleOverride = {};
  if (typeof value.pattern === "string" && (TEXTURE_PATTERNS as readonly string[]).includes(value.pattern)) {
    style.pattern = value.pattern as TexturePattern;
  }
  if (Array.isArray(value.colors)) {
    const colors = value.colors
      .filter((color): color is Rgb => Array.isArray(color)
        && color.length >= 3
        && color.slice(0, 3).every((channel) => typeof channel === "number" && Number.isFinite(channel)))
      .map((color): Rgb => [clampByte(color[0]), clampByte(color[1]), clampByte(color[2])])
      .slice(0, 6);
    if (colors.length >= 2) style.colors = colors;
  }
  if (typeof value.roughness === "number" && Number.isFinite(value.roughness)) style.roughness = clamp01(value.roughness);
  if (typeof value.metallic === "number" && Number.isFinite(value.metallic)) style.metallic = clamp01(value.metallic);
  if (typeof value.relief === "number" && Number.isFinite(value.relief)) style.relief = Math.max(0, Math.min(3, value.relief));
  return Object.keys(style).length ? style : undefined;
}

/** Applies a validated editor override to a prompt-derived style. */
function styleWithOverrides(style: TextureStyle, override?: TextureStyleOverride): { style: TextureStyle; custom: boolean } {
  if (!override) return { style, custom: false };
  const changesLook = override.pattern !== undefined || override.colors !== undefined;
  return {
    style: {
      ...style,
      ...(override.pattern !== undefined ? { pattern: override.pattern } : {}),
      ...(override.colors !== undefined ? { colors: override.colors } : {}),
      ...(override.roughness !== undefined ? { roughness: override.roughness } : {}),
      ...(override.metallic !== undefined ? { metallic: override.metallic } : {}),
      ...(override.relief !== undefined ? { relief: override.relief } : {}),
      // An edited palette or pattern is a deliberate new material; do not keep the source
      // style's emission and turn a checker into a neon sign by accident.
      ...(changesLook ? { emissive: 0 } : {}),
    },
    custom: true,
  };
}

const smoothstep = (edge0: number, edge1: number, value: number): number => {
  const t = clamp01((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return t * t * (3 - 2 * t);
};

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

function lighten(color: Rgb, amount: number): Rgb {
  return mixRgb(color, [255, 255, 255], clamp01(amount));
}

function darken(color: Rgb, amount: number): Rgb {
  return mixRgb(color, [0, 0, 0], clamp01(amount));
}

function hashString(value: string): number {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function hash2(x: number, y: number, seed: number): number {
  let hash = Math.imul(x, 374_761_393) + Math.imul(y, 668_265_263) + Math.imul(seed, 1_442_695_041);
  hash = Math.imul(hash ^ (hash >>> 13), 1_274_126_177);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4_294_967_296;
}

/** A lattice noise that repeats every `frequency` cells, so the atlas tiles around the model. */
function tileNoise(u: number, v: number, frequency: number, seed: number): number {
  const x = u * frequency;
  const y = v * frequency;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = x - x0;
  const ty = y - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const wrap = (value: number) => ((value % frequency) + frequency) % frequency;
  const a = hash2(wrap(x0), wrap(y0), seed);
  const b = hash2(wrap(x0 + 1), wrap(y0), seed);
  const c = hash2(wrap(x0), wrap(y0 + 1), seed);
  const d = hash2(wrap(x0 + 1), wrap(y0 + 1), seed);
  return mix(mix(a, b, sx), mix(c, d, sx), sy);
}

function fbm(u: number, v: number, seed: number, octaves = 5, baseFrequency = 4): number {
  let total = 0;
  let amplitude = 0.55;
  let normalizer = 0;
  let frequency = baseFrequency;
  for (let octave = 0; octave < octaves; octave += 1) {
    total += tileNoise(u, v, frequency, seed + octave * 37) * amplitude;
    normalizer += amplitude;
    amplitude *= 0.5;
    frequency *= 2;
  }
  return total / Math.max(1e-9, normalizer);
}

type Cell = { f1: number; f2: number; id: number };

/** Wrapped Worley cells: f1/f2 are the nearest and second-nearest feature distances. */
function worley(u: number, v: number, grid: number, seed: number): Cell {
  const x = u * grid;
  const y = v * grid;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  let f1 = Infinity;
  let f2 = Infinity;
  let id = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const cellX = x0 + dx;
      const cellY = y0 + dy;
      const wrappedX = ((cellX % grid) + grid) % grid;
      const wrappedY = ((cellY % grid) + grid) % grid;
      const pointX = cellX + hash2(wrappedX, wrappedY, seed);
      const pointY = cellY + hash2(wrappedX, wrappedY, seed + 11);
      const distance = Math.hypot(x - pointX, y - pointY);
      if (distance < f1) {
        f2 = f1;
        f1 = distance;
        id = hash2(wrappedX, wrappedY, seed + 23);
      } else if (distance < f2) {
        f2 = distance;
      }
    }
  }
  return { f1, f2, id };
}

function singular(word: string): string {
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ss")) return word;
  if (word.endsWith("s") && word.length > 3) return word.slice(0, -1);
  return word;
}

function paletteFromColors(found: Rgb[]): Rgb[] {
  const primary = found[0];
  const secondary = found[1] ?? lighten(primary, 0.3);
  const accent = found[2] ?? lighten(secondary, 0.25);
  return [darken(primary, 0.62), primary, secondary, accent];
}

function defaultStyle(prompt: string): TextureStyle {
  const seed = hashString(prompt || "studioforge");
  const hue = seed % 360;
  const toRgb = (h: number, s: number, l: number): Rgb => {
    const a = s * Math.min(l, 1 - l);
    const channel = (n: number) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [channel(0), channel(8), channel(4)];
  };
  return {
    id: "psychedelic",
    label: "Psychedelic",
    keywords: [],
    pattern: seed % 2 === 0 ? "swirl" : "nebula",
    colors: [
      toRgb(hue, 0.72, 0.1),
      toRgb(hue, 0.92, 0.44),
      toRgb((hue + 105) % 360, 0.92, 0.55),
      toRgb((hue + 195) % 360, 0.95, 0.78),
    ],
    roughness: 0.42,
    metallic: 0.24,
    relief: 1.0,
  };
}

/** Reads a prompt into a palette and pattern; exported so the choice is testable. */
export function resolveTextureStyle(prompt: string): TextureStyle {
  const tokens = new Set((prompt.toLowerCase().match(/[a-z]+/g) ?? []).map(singular));
  let chosen: TextureStyle | null = null;
  let best = 0;
  for (const style of STYLES) {
    const score = style.keywords.reduce((total, keyword) => total + (tokens.has(singular(keyword)) ? 1 : 0), 0);
    if (score > best) {
      chosen = style;
      best = score;
    }
  }
  const base = chosen ?? defaultStyle(prompt);
  const pattern = PATTERN_WORDS.find((entry) => entry.words.some((word) => tokens.has(singular(word))))?.pattern
    ?? base.pattern;
  const found = [...tokens]
    .map((token) => COLOR_WORDS[token])
    .filter((color): color is Rgb => Array.isArray(color));
  return {
    ...base,
    pattern,
    colors: found.length ? paletteFromColors(found) : base.colors,
  };
}

function paletteColor(colors: Rgb[], t: number): Rgb {
  const x = clamp01(t) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(x));
  return mixRgb(colors[index], colors[index + 1], x - index);
}

function patternAt(
  pattern: TexturePattern,
  u: number,
  v: number,
  noise: number,
  detail: number,
  cell: Cell,
): { t: number; relief: number; accent: number } {
  switch (pattern) {
    case "cracks": {
      const crack = 1 - smoothstep(0.015, 0.09, cell.f2 - cell.f1);
      return { t: clamp01(0.12 + noise * 0.38 + crack * 0.72), relief: crack * 1.8 + noise * 0.25, accent: crack };
    }
    case "veins": {
      const vein = Math.pow(1 - Math.abs(Math.sin((u * 3 + v * 2 + noise * 2.4) * Math.PI)), 10);
      return { t: clamp01(0.12 + noise * 0.3 + vein * 0.78), relief: vein * 0.8 + noise * 0.2, accent: vein };
    }
    case "rust": {
      const speck = cell.id > 0.82 ? 1 : 0;
      return { t: clamp01(0.18 + noise * 0.55 + speck * 0.22), relief: noise * 1.25 + speck * 0.35, accent: speck };
    }
    case "moss": {
      const blotch = Math.pow(noise, 1.4);
      return { t: clamp01(0.1 + blotch * 0.9), relief: blotch * 1.5, accent: smoothstep(0.55, 0.8, detail) };
    }
    case "facets": {
      const facet = 1 - smoothstep(0.01, 0.13, cell.f2 - cell.f1);
      return { t: clamp01(0.16 + (1 - facet) * 0.56 + noise * 0.2), relief: (1 - facet) * 1.2 + noise * 0.2, accent: facet };
    }
    case "circuit": {
      const lineU = 1 - smoothstep(0.012, 0.048, Math.abs(((u * 18) % 1) - 0.5));
      const lineV = 1 - smoothstep(0.012, 0.048, Math.abs(((v * 18 + Math.floor(u * 9) * 0.5) % 1) - 0.5));
      const line = Math.max(lineU, lineV) * (noise > 0.34 ? 1 : 0.45);
      return { t: clamp01(0.1 + noise * 0.2 + line * 0.82), relief: line * 1.5 + noise * 0.15, accent: line };
    }
    case "stripes": {
      const stripe = 0.5 + 0.5 * Math.sin((u * 18 + noise * 1.6) * Math.PI * 2);
      return { t: clamp01(0.12 + stripe * 0.68), relief: stripe * 0.8 + noise * 0.25, accent: smoothstep(0.7, 0.95, stripe) };
    }
    case "cells": {
      const edge = 1 - smoothstep(0.015, 0.14, cell.f2 - cell.f1);
      return { t: clamp01(0.14 + (1 - edge) * 0.6 + noise * 0.2), relief: (1 - edge) * 1.4 + noise * 0.2, accent: edge };
    }
    case "wood": {
      const ring = 0.5 + 0.5 * Math.sin((u * 7 + v * 0.8 + noise * 3.4) * Math.PI * 2);
      return { t: clamp01(0.18 + ring * 0.56 + noise * 0.2), relief: ring * 0.55 + noise * 0.45, accent: 0 };
    }
    case "hologram": {
      const sheet = 0.5 + 0.5 * Math.sin((u * 3 + v * 2 + noise * 1.8) * Math.PI * 2);
      return { t: clamp01(0.2 + sheet * 0.62 + detail * 0.15), relief: sheet * 0.35 + noise * 0.25, accent: smoothstep(0.55, 0.95, sheet) * 0.7 };
    }
    case "brushed": {
      const brush = 0.5 + 0.5 * Math.sin((v * 420 + noise * 5) * Math.PI);
      return { t: clamp01(0.22 + noise * 0.48 + brush * 0.15), relief: brush * 0.18 + noise * 0.4, accent: 0 };
    }
    case "speckles": {
      const speck = cell.id > 0.86 ? 1 : 0;
      return { t: clamp01(0.2 + noise * 0.48 + speck * 0.3), relief: speck * 0.8 + noise * 0.45, accent: speck };
    }
    case "checker": {
      const cellValue = (Math.floor(u * 12) + Math.floor(v * 12)) % 2;
      return { t: clamp01(0.15 + cellValue * 0.55 + noise * 0.15), relief: cellValue * 0.5 + noise * 0.2, accent: cellValue * 0.6 };
    }
    case "swirl": {
      const swirl = 0.5 + 0.5 * Math.sin((v * 5 + Math.sin(u * 5 + noise * 4) * 1.6) * Math.PI * 2);
      return { t: clamp01(0.12 + noise * 0.4 + swirl * 0.46), relief: swirl * 0.8 + noise * 0.35, accent: smoothstep(0.6, 0.95, swirl) };
    }
    case "glitch": {
      const band = Math.floor(v * 42);
      const shift = hash2(3, band, 771) > 0.82 ? hash2(7, band, 991) * 0.25 : 0;
      const glitch = 0.5 + 0.5 * Math.sin((u * 9 + shift + noise) * Math.PI * 2);
      return { t: clamp01(0.12 + glitch * 0.62 + noise * 0.18), relief: glitch * 0.65 + noise * 0.25, accent: shift > 0 ? 0.8 : 0.15 };
    }
    case "camo": {
      const patch = smoothstep(0.42, 0.62, noise);
      const blob = cell.id > 0.55 ? 1 : 0;
      return { t: clamp01(0.15 + patch * 0.4 + blob * 0.28), relief: patch * 0.8 + noise * 0.2, accent: blob * 0.7 };
    }
    case "bricks": {
      // Running bond: 6 courses with alternating half-brick offsets; all frequencies are integers
      // so the bond repeats across both wrap edges.
      const rows = 6;
      const columns = 3;
      const row = Math.floor(v * rows);
      const offset = row % 2 === 0 ? 0 : 0.5;
      const uu = (u * columns + offset) % 1;
      const vv = (v * rows) % 1;
      const mortarU = 1 - smoothstep(0.025, 0.085, Math.min(uu, 1 - uu));
      const mortarV = 1 - smoothstep(0.05, 0.16, Math.min(vv, 1 - vv));
      const mortar = Math.max(mortarU, mortarV);
      const column = ((Math.floor(u * columns + offset) % columns) + columns) % columns;
      const brickTone = hash2(column, row % rows, 77);
      return {
        t: clamp01(0.12 + (1 - mortar) * (0.34 + brickTone * 0.32) + noise * 0.16),
        relief: (1 - mortar) * 1.15 + noise * 0.3 - mortar * 0.2,
        accent: mortar * 0.55,
      };
    }
    case "planks": {
      // Four boards across, grain running along v, dark seams where the boards meet.
      const boards = 4;
      const bu = (u * boards) % 1;
      const boardId = Math.floor(u * boards) % boards;
      const seam = 1 - smoothstep(0.02, 0.07, Math.min(bu, 1 - bu));
      const grain = 0.5 + 0.5 * Math.sin((v * 6 + u * 2 + noise * 5 + boardId * 1.7) * Math.PI * 2);
      const tone = hash2(boardId, 3, 41);
      return {
        t: clamp01(0.16 + tone * 0.16 + grain * 0.42 * (1 - seam) + noise * 0.16),
        relief: (1 - seam) * (0.45 + grain * 0.45) + noise * 0.32,
        accent: seam * 0.7,
      };
    }
    case "blades": {
      // Clumped grass: two layers of short vertical blades on top of soft clumps.
      const clump = smoothstep(0.32, 0.7, noise);
      // Every term is an integer number of cycles across the tile (including the v-bend), so both wrap edges match.
      const bladeA = Math.pow(0.5 + 0.5 * Math.sin((u * 46 + Math.sin((v * 2 + noise * 0.5) * Math.PI * 2) * 1.8) * Math.PI), 3);
      const bladeB = Math.pow(0.5 + 0.5 * Math.sin((u * 31 + v * 3 + detail * 4) * Math.PI * 2), 4);
      const blade = Math.max(bladeA, bladeB) * (0.45 + clump * 0.55);
      return { t: clamp01(0.14 + blade * 0.4 + noise * 0.3), relief: blade * 1.3 + noise * 0.4, accent: smoothstep(0.55, 0.9, blade) * 0.7 };
    }
    case "dunes": {
      const ripple = 0.5 + 0.5 * Math.sin((v * 7 + u * 2 + noise * 3.5 + detail * 1.2) * Math.PI * 2);
      const fine = 0.5 + 0.5 * Math.sin((v * 23 + noise * 5) * Math.PI * 2);
      return { t: clamp01(0.24 + ripple * 0.34 + fine * 0.12 + noise * 0.2), relief: ripple * 0.7 + fine * 0.3 + noise * 0.25, accent: smoothstep(0.7, 0.95, ripple) * 0.4 };
    }
    case "waves": {
      const swell = 0.5 + 0.5 * Math.sin((u * 4 + v * 3 + noise * 2.2) * Math.PI * 2);
      const ripple = 0.5 + 0.5 * Math.sin((u * 9 - v * 7 + detail * 4) * Math.PI * 2);
      const glint = smoothstep(0.72, 0.95, swell * 0.6 + ripple * 0.5);
      return { t: clamp01(0.2 + swell * 0.3 + ripple * 0.22 + noise * 0.16), relief: swell * 0.7 + ripple * 0.35 + noise * 0.2, accent: glint * 0.8 };
    }
    case "weave": {
      // Warp and weft threads with a smooth over/under basket mask: every term repeats across both
      // wrap edges, so the cloth tiles and has no hard thread flips at the edge.
      const warp = 0.5 + 0.5 * Math.sin((u * 24 + noise * 1.2) * Math.PI * 2);
      const weft = 0.5 + 0.5 * Math.sin((v * 24 + noise * 1.2) * Math.PI * 2);
      const over = 0.5 + 0.5 * Math.sin(u * 24 * Math.PI * 2) * Math.sin(v * 24 * Math.PI * 2);
      const thread = warp * (0.5 + 0.5 * over) + weft * (0.5 - 0.5 * over);
      return { t: clamp01(0.2 + thread * 0.46 + noise * 0.2), relief: thread * 1.0 + noise * 0.2, accent: smoothstep(0.75, 0.95, thread) * 0.35 };
    }
    case "nebula":
    default: {
      const cloud = Math.pow(noise, 1.2);
      const star = hash2(Math.floor(u * 700), Math.floor(v * 700), 17) > 0.995 ? 1 : 0;
      return { t: clamp01(0.08 + cloud * 0.82 + star * 0.1), relief: cloud * 1.1 + star * 0.4, accent: star };
    }
  }
}

/**
 * Paints the prompt onto the mesh. The input GLB is left untouched (returned as `baseGlb`) so
 * repeated applications always start from the same geometry instead of stacking materials.
 */
export function generateTextureModel(
  glb: Buffer,
  prompt: string,
  options: TextureModelOptions = {},
): TextureModelResult {
  const description = prompt.trim();
  if (!description) throw new Error("Describe the texture you want.");
  if (description.length > 300) throw new Error("Texture descriptions must be 300 characters or shorter.");

  const baseStyle = resolveTextureStyle(description);
  const override = normalizeTextureStyleOverride(options.style);
  const { style, custom } = styleWithOverrides(baseStyle, override);
  const size = Math.max(64, Math.min(2048, Math.round(options.size ?? 1024)));
  const seed = hashString(`${description}|${style.id}|${style.pattern}`);
  const pixels = size * size;
  const base = Buffer.alloc(pixels * 4);
  const orm = Buffer.alloc(pixels * 4);
  const normal = Buffer.alloc(pixels * 4);
  const heights = new Float32Array(pixels);
  const glow = Math.max(0, style.emissive ?? 0);
  const emissive = glow > 0 ? Buffer.alloc(pixels * 4) : null;

  for (let y = 0; y < size; y += 1) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x += 1) {
      const u = (x + 0.5) / size;
      const noise = fbm(u, v, seed, 5, 4);
      const detail = fbm(u, v, seed + 503, 4, 12);
      const cell = worley(u, v, 7, seed + 29);
      const pattern = patternAt(style.pattern, u, v, noise, detail, cell);
      const colour = paletteColor(style.colors, pattern.t);
      const accent = paletteColor(style.colors, 1);
      const mixed = mixRgb(colour, accent, clamp01(pattern.accent * 0.8));
      // The rear half is the part the camera never verified. Give it a second, finer layer of
      // surface detail so it reads as a worked material instead of a flat repeat of the front.
      // Both weights are periodic in u, so the detail survives the seam at the back.
      const rear = smoothstep(0.55, 0.92, Math.abs(u - 0.5) * 2);
      const rearDetail = fbm(u, v, seed + 811, 4, 18);
      const rearVein = Math.pow(1 - Math.abs(Math.sin((u * 15 + v * 3 + rearDetail * 3) * Math.PI)), 12);
      const rearAmount = rear * (0.7 + rearDetail * 0.8 + rearVein * 0.5);
      const shade = (0.8 + noise * 0.38) * (1 + rearAmount * (rearDetail - 0.5) * 0.34);
      const grain = (hash2(x, y, seed + 4_001) - 0.5) * 16 + rearAmount * (rearDetail - 0.5) * 24;
      const at = (y * size + x) * 4;
      base[at] = Math.max(0, Math.min(255, Math.round(mixed[0] * shade + grain)));
      base[at + 1] = Math.max(0, Math.min(255, Math.round(mixed[1] * shade + grain)));
      base[at + 2] = Math.max(0, Math.min(255, Math.round(mixed[2] * shade + grain)));
      base[at + 3] = 255;

      const rough = clamp01(style.roughness + (detail - 0.5) * 0.28 + (pattern.accent - 0.5) * 0.08 + rearAmount * (rearDetail - 0.5) * 0.16);
      const metal = clamp01(style.metallic + (noise - 0.5) * 0.16);
      orm[at + 1] = Math.round(rough * 255);
      orm[at + 2] = Math.round(metal * 255);
      orm[at + 3] = 255;

      heights[y * size + x] = noise * 0.7 + pattern.relief * 0.55 + rearAmount * (rearDetail * 0.8 + rearVein * 0.45);
      if (emissive) {
        // Only the hot cracks, circuit traces, facet edges and stars emit. Painting the whole
        // material would turn a lava rock into a glowing brick.
        const hot = clamp01((pattern.accent * 0.82 + (style.pattern === "nebula" ? pattern.t * 0.08 : 0)) * Math.min(1, glow));
        const glowColour = mixRgb(paletteColor(style.colors, 0.82), paletteColor(style.colors, 1), 0.55);
        emissive[at] = Math.round(glowColour[0] * hot);
        emissive[at + 1] = Math.round(glowColour[1] * hot);
        emissive[at + 2] = Math.round(glowColour[2] * hot);
        emissive[at + 3] = 255;
      }
    }
  }

  // Blur the height before differentiating. A raw pixel-to-pixel gradient at 1024² is mostly
  // noise; the blurred field preserves the pattern's real relief and gives a usable normal map.
  const atHeight = (x: number, y: number): number => heights[Math.max(0, Math.min(size - 1, y)) * size + ((x + size) % size)];
  const softened = new Float32Array(pixels);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) sum += atHeight(x + dx, y + dy);
      }
      softened[y * size + x] = sum / 9;
    }
  }
  const softHeight = (x: number, y: number): number => softened[Math.max(0, Math.min(size - 1, y)) * size + ((x + size) % size)];
  // A one-pixel gradient gets smaller as the atlas grows. Scale the slope with the resolution
  // so a 1024px bake has the same visible relief as the 256px reference rather than a flat map.
  const normalStrength = 3.1 * Math.max(1, size / 256);
  const at = (x: number, y: number): number => y * size + x;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (softHeight(x - 1, y) - softHeight(x + 1, y)) * normalStrength;
      const dy = (softHeight(x, y - 1) - softHeight(x, y + 1)) * normalStrength;
      const length = Math.hypot(-dx, -dy, 1);
      const pixel = at(x, y) * 4;
      normal[pixel] = Math.round((-dx / length) * 127.5 + 127.5);
      normal[pixel + 1] = Math.round((-dy / length) * 127.5 + 127.5);
      normal[pixel + 2] = Math.round((1 / length) * 127.5 + 127.5);
      normal[pixel + 3] = 255;
      // ORM red is ambient occlusion. Compare each point with its neighbourhood so creases and
      // deep cracks darken while raised scales and plates stay open.
      const local = heights[at(x, y)];
      const surround = softened[at(x, y)];
      orm[at(x, y) * 4] = Math.round(clamp01(0.8 + (local - surround) * 1.2) * 255);
    }
  }

  const basePng = encodePng(size, size, base, 6);
  const normalPng = encodePng(size, size, normal, 6);
  const ormPng = encodePng(size, size, orm, 6);
  const emissivePng = emissive ? encodePng(size, size, emissive, 6) : undefined;
  const textured = addTextureToGlb(glb, basePng, {
    normalPng,
    ormPng,
    emissivePng,
    normalScale: 1.05,
    projection: "cylindrical",
  });
  if (!textured.changed) {
    throw new Error("The texture model could not unwrap that mesh.");
  }
  return {
    glb: textured.glb,
    baseGlb: glb,
    method: `${style.id}:${style.pattern}${custom ? ":custom" : ""}`,
    message: `${style.label}${custom ? " (edited)" : ""} · ${size}px base colour + normal + metallic-roughness${emissive ? " + emission" : ""}`,
  };
}

/**
 * Standalone 2D texture image for the image-asset tool and its offline fallback. It shares the
 * same palette/pattern engine as the mesh texture pipeline, but writes no normal or ORM maps.
 */
export function generateTextureImage(
  prompt: string,
  options: TextureModelOptions = {},
): TextureImageResult {
  const description = prompt.trim();
  if (!description) throw new Error("Describe the texture you want.");
  if (description.length > 300) throw new Error("Texture descriptions must be 300 characters or shorter.");

  const baseStyle = resolveTextureStyle(description);
  const override = normalizeTextureStyleOverride(options.style);
  const { style, custom } = styleWithOverrides(baseStyle, override);
  const size = Math.max(64, Math.min(2048, Math.round(options.size ?? 1024)));
  const seed = hashString(`${description}|${style.id}|${style.pattern}`);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x += 1) {
      const u = (x + 0.5) / size;
      const noise = fbm(u, v, seed, 5, 4);
      const detail = fbm(u, v, seed + 503, 4, 12);
      const cell = worley(u, v, 7, seed + 29);
      const pattern = patternAt(style.pattern, u, v, noise, detail, cell);
      const colour = paletteColor(style.colors, pattern.t);
      const accent = paletteColor(style.colors, 1);
      const mixed = mixRgb(colour, accent, clamp01(pattern.accent * 0.8));
      const shade = 0.8 + noise * 0.38;
      const grain = (hash2(x, y, seed + 4_001) - 0.5) * 16;
      const at = (y * size + x) * 4;
      data[at] = Math.max(0, Math.min(255, Math.round(mixed[0] * shade + grain)));
      data[at + 1] = Math.max(0, Math.min(255, Math.round(mixed[1] * shade + grain)));
      data[at + 2] = Math.max(0, Math.min(255, Math.round(mixed[2] * shade + grain)));
      data[at + 3] = 255;
    }
  }
  return {
    width: size,
    height: size,
    data,
    method: `${style.id}:${style.pattern}${custom ? ":custom" : ""}`,
    label: style.label,
  };
}
