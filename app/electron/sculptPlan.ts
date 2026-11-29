/**
 * The shape plan for the Roblox sculptor: what the prompt asks for, expressed as parameters
 * a local generator can actually build.
 *
 * Leading text-to-3D services spend their first stage turning a sentence into a coarse shape
 * prior. This module is that stage offline. It resolves the subject, its Roblox class, palette,
 * materials, proportions and named features, then hands the geometry stage a list of implicit
 * primitives. It is deterministic, needs no key, and never sends the prompt anywhere.
 *
 * Builders work in their own convenient units with the ground at y = 0; `buildSculptPlan`
 * normalises every model to studs and centres it before the field is sampled.
 */
import type { FieldPart, SculptShape, Vec3 } from "./sculptField";

export type SculptDetail = "Game-ready" | "Balanced" | "Detailed";

export type SculptMaterial =
  | "plastic" | "metal" | "gold" | "wood" | "stone" | "glass" | "neon"
  | "fabric" | "skin" | "fur" | "leaf" | "gem" | "ice" | "water" | "food" | "bone";

export type PaintPattern = "mottle" | "stripes" | "spots" | "gradient" | "none";

export type PlanPart = {
  /** Stable section name; also shown in the result summary. */
  label: string;
  shape: SculptShape;
  material: SculptMaterial;
  /** sRGB in 0..1. */
  color: Vec3;
  /** Smooth-union radius with the accumulated shape, in the builder's units. */
  blend?: number;
  subtract?: boolean;
  noise?: number;
  noiseScale?: number;
  paint?: PaintPattern;
  paintStrength?: number;
  /** Extra detail is dropped for Game-ready, where silhouette matters more than trim. */
  extra?: boolean;
};

export type InsertAs = "tool" | "accessory" | "model";

export type PartSkin = {
  label: string;
  color: Vec3;
  material: SculptMaterial;
  paint: PaintPattern;
  paintStrength: number;
};

export type SculptPlan = {
  prompt: string;
  /** The object the prompt names, e.g. "longsword". */
  subject: string;
  /** A readable category for the UI, e.g. "Weapon" or "Creature". */
  category: string;
  insertAs: InsertAs;
  paletteName: string;
  targetHeight: number;
  size: { x: number; y: number; z: number };
  parts: FieldPart[];
  /** Human-readable section names, parallel to `parts`. */
  labels: string[];
  /** Colour and finish for each part, parallel to `parts`. */
  skins: PartSkin[];
  materials: Array<{ material: SculptMaterial; color: Vec3; parts: number }>;
  notes: string[];
};

export type Palette = {
  name: string;
  primary: Vec3;
  secondary: Vec3;
  accent: Vec3;
  dark: Vec3;
  light: Vec3;
  skin: Vec3;
  wood: Vec3;
  stone: Vec3;
  leaf: Vec3;
  metal: Vec3;
  glow: Vec3;
  bone: Vec3;
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function hsl(h: number, s: number, l: number): Vec3 {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (hue < 60) { r = c; g = x; }
  else if (hue < 120) { r = x; g = c; }
  else if (hue < 180) { g = c; b = x; }
  else if (hue < 240) { g = x; b = c; }
  else if (hue < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [clamp(r + m, 0, 1), clamp(g + m, 0, 1), clamp(b + m, 0, 1)];
}

function palette(name: string, hue: number, sat = 0.58, light = 0.52): Palette {
  return {
    name,
    primary: hsl(hue, sat, light),
    secondary: hsl(hue + 16, sat * 0.82, light + 0.14),
    accent: hsl(hue + 165, 0.62, 0.6),
    dark: hsl(hue, 0.28, 0.2),
    light: hsl(hue + 8, 0.32, 0.9),
    skin: hsl(27, 0.42, 0.69),
    wood: hsl(27, 0.36, 0.36),
    stone: hsl(220, 0.06, 0.5),
    leaf: hsl(112, 0.42, 0.4),
    metal: hsl(214, 0.07, 0.68),
    glow: hsl(hue + 12, 0.78, 0.64),
    bone: hsl(42, 0.2, 0.82),
  };
}

const PALETTES: Record<string, Palette> = {
  steel: palette("steel", 214, 0.34, 0.48),
  crimson: palette("crimson", 352, 0.62, 0.48),
  ember: palette("ember", 18, 0.66, 0.52),
  gold: palette("gold", 42, 0.68, 0.52),
  forest: palette("forest", 116, 0.42, 0.38),
  ocean: palette("ocean", 212, 0.56, 0.48),
  royal: palette("royal", 268, 0.5, 0.46),
  candy: palette("candy", 330, 0.58, 0.6),
  mint: palette("mint", 168, 0.44, 0.48),
  twilight: palette("twilight", 246, 0.34, 0.36),
  bone: palette("bone", 40, 0.14, 0.68),
  frost: palette("frost", 192, 0.42, 0.56),
  sand: palette("sand", 36, 0.38, 0.55),
  obsidian: palette("obsidian", 258, 0.18, 0.24),
};

const COLOR_WORDS: Record<string, string> = {
  red: "crimson", crimson: "crimson", scarlet: "crimson", ruby: "crimson", blood: "crimson", maroon: "crimson",
  orange: "ember", amber: "ember", ember: "ember", copper: "ember", rust: "ember", rusty: "ember",
  yellow: "gold", gold: "gold", golden: "gold", amber2: "gold", brass: "gold", honey: "gold",
  green: "forest", emerald: "forest", jade: "forest", lime: "forest", olive: "forest", moss: "forest", mossy: "forest",
  blue: "ocean", azure: "ocean", cyan: "mint", teal: "mint", turquoise: "mint", aqua: "mint", ice: "frost", icy: "frost", frost: "frost",
  purple: "royal", violet: "royal", indigo: "royal", lavender: "royal", magenta: "candy", pink: "candy", rose: "candy",
  black: "obsidian", charcoal: "obsidian", dark: "obsidian", shadow: "obsidian",
  white: "bone", snow: "bone", ivory: "bone", bone: "bone", silver: "steel", grey: "steel", gray: "steel", metal: "steel", steel: "steel",
  brown: "sand", tan: "sand", beige: "sand", wooden: "sand", wood: "sand",
};

/** Colour words that describe the paint, not the material, so they win over "wooden". */
const STRONG_COLORS = new Set([
  "red", "crimson", "scarlet", "ruby", "blood", "maroon", "orange", "amber", "ember", "rust",
  "yellow", "gold", "golden", "green", "emerald", "jade", "lime", "blue", "azure", "cyan",
  "teal", "turquoise", "aqua", "purple", "violet", "indigo", "lavender", "magenta", "pink",
  "rose", "black", "charcoal", "white", "snow", "ivory",
]);

const MATERIAL_WORDS: Array<[RegExp, SculptMaterial]> = [
  [/\b(gold(en)?|brass)\b/, "gold"],
  [/\b(steel|iron|chrome|silver|metal(lic)?|alloy|titanium)\b/, "metal"],
  [/\b(wood(en)?|oak|cedar|timber|plank|bamboo)\b/, "wood"],
  [/\b(stone|granite|marble|concrete|rocky|slate)\b/, "stone"],
  [/\b(glass|transparent|translucent)\b/, "glass"],
  [/\b(neon|glow(ing)?|emissive|luminous|radiant|magical|enchanted)\b/, "neon"],
  [/\b(fabric|cloth|wool|linen|silk|denim)\b/, "fabric"],
  [/\b(ice|icy|frost|frozen|glacial)\b/, "ice"],
  [/\b(crystal(line)?|gem|amethyst|quartz|diamond)\b/, "gem"],
  [/\b(bone|skeletal|skull)\b/, "bone"],
];

const STOP = new Set([
  "a", "an", "the", "of", "with", "and", "in", "on", "at", "for", "to", "from", "by", "that",
  "which", "who", "holding", "carrying", "wearing", "made", "built", "styled", "style", "is",
  "are", "it", "its", "his", "her", "their", "very", "really", "quite", "this", "these", "those",
  "some", "one", "two", "three", "full", "filled", "covered", "decorated", "featuring", "has",
  "have", "into", "out", "up", "down", "over", "under", "like", "as", "but", "or", "so", "then",
]);

const IRREGULAR: Record<string, string> = {
  cactus: "cactus", octopus: "octopus", bus: "bus", glass: "glass", grass: "grass",
  moss: "moss", dress: "dress", cross: "cross", class: "class", chess: "chess",
  news: "news", series: "series", species: "species", axes: "axe", dice: "die",
  mice: "mouse", geese: "goose", teeth: "tooth", feet: "foot", children: "child",
  men: "man", women: "woman", people: "person", wolves: "wolf", leaves: "leaf",
  knives: "knife", lives: "life", thieves: "thief", halves: "half", loaves: "loaf",
};

function singular(word: string): string {
  const known = IRREGULAR[word];
  if (known) return known;
  if (word.length < 4) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(ses|xes|zes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export function tokenize(text: string): string[] {
  return text.toLowerCase().replace(/[^a-z]+/g, " ").trim().split(/\s+/).filter(Boolean).map(singular);
}

/** The main noun phrase: features after "with", "holding" and friends are not the subject. */
function headClause(text: string): string {
  const cut = text.toLowerCase().split(/\b(?:with|holding|carrying|wearing|that|which|who|featuring|decorated|covered|filled|surrounded|standing|sitting|on\s+a|in\s+a|for\s+a|,)\b/)[0];
  return cut.trim() || text.toLowerCase();
}

function subjectPhrase(text: string): string {
  const words = tokenize(headClause(text)).filter((word) => !STOP.has(word));
  return words.slice(-2).join(" ") || "prop";
}

export function hasAny(words: Set<string>, values: string[]): boolean {
  return values.some((value) => words.has(value));
}

export function hasText(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

/* ------------------------------------------------------------------ */
/* Shape kit.                                                          */
/* ------------------------------------------------------------------ */

export type Kit = ReturnType<typeof makeKit>;

function mirrorShape(shape: SculptShape): SculptShape {
  const flip = (vector: Vec3): Vec3 => [-vector[0], vector[1], vector[2]];
  const flipRot = (rot: Vec3 | undefined): Vec3 | undefined => (rot ? [rot[0], -rot[1], -rot[2]] : undefined);
  switch (shape.kind) {
    case "sphere": return { ...shape, at: flip(shape.at) };
    case "ellipsoid": return { ...shape, at: flip(shape.at), rot: flipRot(shape.rot) };
    case "box": return { ...shape, at: flip(shape.at), rot: flipRot(shape.rot) };
    case "capsule": return { ...shape, a: flip(shape.a), b: flip(shape.b) };
    case "cone": return { ...shape, a: flip(shape.a), b: flip(shape.b) };
    case "torus": return { ...shape, at: flip(shape.at), rot: flipRot(shape.rot) };
    default: return shape;
  }
}

function makeKit(p: Palette) {
  const base = (
    label: string,
    shape: SculptShape,
    material: SculptMaterial,
    color: Vec3 | undefined,
    extra?: Partial<PlanPart>,
  ): PlanPart => ({
    label,
    shape,
    material,
    color: color ?? materialColor(p, material),
    ...extra,
  });

  return {
    add: base,
    ball: (label: string, at: Vec3, radius: number, material: SculptMaterial = "plastic", color?: Vec3, extra?: Partial<PlanPart>) =>
      base(label, { kind: "sphere", at, radius }, material, color, extra),
    ell: (label: string, at: Vec3, radii: Vec3, rot: Vec3 | undefined, material: SculptMaterial = "plastic", color?: Vec3, extra?: Partial<PlanPart>) =>
      base(label, { kind: "ellipsoid", at, radii, rot }, material, color, extra),
    /** `box` accepts an optional rotation before the material: box(label, at, half, round, rot, material, colour). */
    box: (
      label: string,
      at: Vec3,
      half: Vec3,
      round: number,
      rotOrMaterial: Vec3 | SculptMaterial = "plastic",
      materialOrColor?: SculptMaterial | Vec3,
      colorOrExtra?: Vec3 | Partial<PlanPart>,
      maybeExtra?: Partial<PlanPart>,
    ): PlanPart => {
      if (Array.isArray(rotOrMaterial)) {
        const material = (materialOrColor as SculptMaterial | undefined) ?? "plastic";
        return base(label, { kind: "box", at, half, round, rot: rotOrMaterial }, material, colorOrExtra as Vec3 | undefined, maybeExtra);
      }
      return base(label, { kind: "box", at, half, round }, rotOrMaterial, materialOrColor as Vec3 | undefined, colorOrExtra as Partial<PlanPart> | undefined);
    },
    caps: (label: string, a: Vec3, b: Vec3, radius: number, material: SculptMaterial = "plastic", color?: Vec3, extra?: Partial<PlanPart>) =>
      base(label, { kind: "capsule", a, b, radius }, material, color, extra),
    cone: (label: string, a: Vec3, b: Vec3, radius: number, top: number, material: SculptMaterial = "plastic", color?: Vec3, extra?: Partial<PlanPart>) =>
      base(label, { kind: "cone", a, b, radius, top }, material, color, extra),
    ring: (label: string, at: Vec3, radius: number, thickness: number, rot: Vec3 | undefined, material: SculptMaterial = "plastic", color?: Vec3, extra?: Partial<PlanPart>) =>
      base(label, { kind: "torus", at, radius, thickness, rot }, material, color, extra),
    /** Mirrors every part across X, doubling a symmetric assembly. */
    mirror: (parts: PlanPart[]): PlanPart[] => [
      ...parts,
      ...parts.map((part) => ({ ...part, label: `${part.label} R`, shape: mirrorShape(part.shape) })),
    ],
  };
}

export function materialColor(p: Palette, material: SculptMaterial): Vec3 {
  switch (material) {
    case "metal": return p.metal;
    case "gold": return hsl(45, 0.62, 0.52);
    case "wood": return p.wood;
    case "stone": return p.stone;
    case "glass": return [0.78, 0.9, 0.95];
    case "neon": return p.glow;
    case "fabric": return p.secondary;
    case "skin": return p.skin;
    case "fur": return p.primary;
    case "leaf": return p.leaf;
    case "gem": return hsl(315, 0.6, 0.55);
    case "ice": return hsl(194, 0.56, 0.78);
    case "water": return hsl(204, 0.62, 0.5);
    case "food": return hsl(30, 0.58, 0.55);
    case "bone": return hsl(42, 0.22, 0.82);
    default: return p.primary;
  }
}

const shade = (color: Vec3, factor: number): Vec3 => [
  clamp(color[0] * factor, 0, 1),
  clamp(color[1] * factor, 0, 1),
  clamp(color[2] * factor, 0, 1),
];

/** A named gemstone should be that stone's colour, not the palette's complementary accent. */
function gemColour(text: string, fallback: Vec3): Vec3 {
  if (/\b(ruby|red gem|red jewel)\b/.test(text)) return hsl(352, 0.68, 0.48);
  if (/\b(emerald|green gem|green jewel)\b/.test(text)) return hsl(145, 0.55, 0.44);
  if (/\b(sapphire|blue gem|blue jewel)\b/.test(text)) return hsl(216, 0.66, 0.5);
  if (/\b(amethyst|purple gem|purple jewel)\b/.test(text)) return hsl(276, 0.55, 0.55);
  if (/\b(diamond|white gem|clear gem)\b/.test(text)) return hsl(196, 0.32, 0.86);
  return fallback;
}

/* ------------------------------------------------------------------ */
/* Prompt reading.                                                     */
/* ------------------------------------------------------------------ */

type Design = {
  prompt: string;
  text: string;
  words: Set<string>;
  p: Palette;
  paletteName: string;
  /** Wide/narrow proportion: 1 is neutral. */
  wide: number;
  chunky: number;
  tall: number;
  scale: number;
  mechanical: boolean;
  glow: boolean;
  seed: number;
  features: Set<string>;
};

function hashPrompt(prompt: string): number {
  let h = 2166136261;
  for (let i = 0; i < prompt.length; i += 1) {
    h ^= prompt.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const FEATURE_WORDS: Array<[string, string[]]> = [
  ["wings", ["wing", "wings", "winged", "feathered"]],
  ["horns", ["horn", "horns", "horned", "antler", "antlers"]],
  ["tail", ["tail", "tailed"]],
  ["crown", ["crown", "crowned", "royal", "king", "queen", "princess", "prince"]],
  ["helmet", ["helmet", "helm", "armored", "armoured", "armor", "armour"]],
  ["hat", ["hat", "wizard", "witch", "cap", "sombrero", "tophat"]],
  ["cape", ["cape", "cloak", "mantle"]],
  ["sword", ["sword", "blade", "katana", "dagger"]],
  ["staff", ["staff", "stave", "wand", "scepter", "sceptre"]],
  ["shield", ["shield", "buckler"]],
  ["backpack", ["backpack", "rucksack", "pack", "satchel"]],
  ["mask", ["mask", "masked", "visor", "ninja"]],
  ["glasses", ["glasses", "spectacles", "goggles", "sunglasses"]],
  ["armor", ["armor", "armour", "plate", "plated", "platemail"]],
  ["mane", ["mane", "maned"]],
  ["shell", ["shell", "shelled", "turtle", "tortoise"]],
  ["spots", ["spot", "spots", "spotted", "speckled", "freckled", "dotted"]],
  ["stripes", ["stripe", "stripes", "striped", "tiger"]],
  ["bandana", ["bandana", "bandanna", "headband"]],
  ["eyepatch", ["eyepatch", "pirate"]],
  ["saddle", ["saddle", "saddled", "mount"]],
  ["smoke", ["smoke", "smoking", "steam"]],
  ["fire", ["fire", "flame", "flaming", "burning", "blazing", "torch", "campfire"]],
  ["water", ["water", "watery", "ocean", "sea", "river"]],
  ["snow", ["snow", "snowy", "snowcap", "frozen"]],
  ["gems", ["gem", "gems", "jewel", "jewels", "ruby", "emerald", "sapphire", "diamond", "crystal"]],
  ["mushroom", ["mushroom", "mushrooms", "toadstool", "fungus"]],
  ["flowers", ["flower", "flowers", "blossom", "blossoms", "blooming"]],
  ["moss", ["moss", "mossy", "overgrown", "lichen"]],
  ["lantern", ["lantern", "lanterns", "lamp", "lamps", "light", "lights"]],
  ["wheels", ["wheel", "wheels", "tire", "tires", "tyre", "tyres"]],
  ["sail", ["sail", "sails", "mast", "sailing"]],
  ["propeller", ["propeller", "propellers", "rotor", "rotors", "rotorblade"]],
  ["chimney", ["chimney", "chimneys", "smokestack"]],
  ["windows", ["window", "windows", "pane", "panes"]],
  ["door", ["door", "doors", "doorway"]],
  ["roof", ["roof", "roofs", "rooftop"]],
  ["spikes", ["spike", "spikes", "spiky", "spined", "thorn", "thorns"]],
  ["collar", ["collar", "collared", "necklace"]],
  ["bowtie", ["bowtie", "tie", "necktie"]],
  ["apron", ["apron"]],
  ["toolbelt", ["toolbelt", "tools", "tool"]],
  ["crystals", ["crystal", "crystals", "shard", "shards", "geode"]],
  ["vines", ["vine", "vines", "ivy"]],
  ["books", ["book", "books", "tome", "tomes"]],
  ["candles", ["candle", "candles"]],
];

/** Reads the design once so every builder sees the same decisions. */
export function readDesign(prompt: string): Design {
  const text = prompt.toLowerCase();
  const tokens = tokenize(prompt);
  const words = new Set(tokens);
  const features = new Set<string>();
  for (const [feature, values] of FEATURE_WORDS) {
    if (values.some((value) => words.has(value))) features.add(feature);
  }
  if (hasText(text, /\b(pirate|sea\s*dog|buccaneer)\b/)) features.add("eyepatch");
  if (hasText(text, /\b(knight|paladin|crusader|warrior|guard)\b/)) {
    features.add("helmet");
    features.add("armor");
  }

  let paletteName = "steel";
  const strongColour = tokens.find((token) => STRONG_COLORS.has(token) && COLOR_WORDS[token]);
  const anyColour = tokens.find((token) => COLOR_WORDS[token]);
  if (strongColour) paletteName = COLOR_WORDS[strongColour]!;
  else if (anyColour) paletteName = COLOR_WORDS[anyColour]!;
  // The subject supplies a better default than steel when the prompt names no colour.
  if (!tokens.some((token) => COLOR_WORDS[token])) {
    if (hasText(text, /\b(tree|leaf|leaves|forest|plant|flower|bush|cactus|moss|vine|nature|shrub|grass|coral)\b/)) paletteName = "forest";
    else if (hasText(text, /\b(dragon|ruby|fire|flame|lava|volcano|demon|devil|phoenix|ember)\b/)) paletteName = "crimson";
    else if (hasText(text, /\b(ocean|sea|water|aqua|frost|ice|winter|shark|fish|whale)\b/)) paletteName = "ocean";
    else if (hasText(text, /\b(royal|king|queen|wizard|magic|arcane|purple|mystic|sorcer)\b/)) paletteName = "royal";
    else if (hasText(text, /\b(candy|sweet|cake|donut|pink|cute|kawaii)\b/)) paletteName = "candy";
    else if (hasText(text, /\b(desert|sand|wood|wooden|rustic|village)\b/)) paletteName = "sand";
    else if (hasText(text, /\b(space|sci[- ]?fi|cyber|neon|future|hologram)\b/)) paletteName = "twilight";
    else if (hasText(text, /\b(snow|winter|frozen|iceberg|arctic)\b/)) paletteName = "frost";
  }
  const p = PALETTES[paletteName] ?? PALETTES.steel;

  const wide = hasText(text, /\b(fat|wide|chunky|bulky|round|squat|stocky|thick)\b/) ? 1.18
    : hasText(text, /\b(slim|thin|slender|skinny|narrow|sleek)\b/) ? 0.86 : 1;
  const chunky = hasText(text, /\b(chunky|blocky|cute|cartoon|chibi|toy|stylized|stylised)\b/) ? 1.16 : 1;
  const tall = hasText(text, /\b(tall|long|elegant|lofty|lanky)\b/) ? 1.12 : hasText(text, /\b(short|stubby|little)\b/) ? 0.92 : 1;
  const scale = hasText(text, /\b(giant|huge|colossal|massive|titan)\b/) ? 1.8
    : hasText(text, /\b(large|big|great)\b/) ? 1.3
      : hasText(text, /\b(tiny|mini|miniature|small|little|pocket)\b/) ? 0.62 : 1;
  const mechanical = hasText(text, /\b(robot|mech|droid|cyber|sci[- ]?fi|machine|automaton|android|metal|steel|chrome|futuristic)\b/);
  const glow = features.has("gems") || features.has("fire") || features.has("lantern") || hasText(text, /\b(glow|glowing|neon|magic|magical|enchanted|luminous)\b/);

  return { prompt, text, words, p, paletteName, wide, chunky, tall, scale, mechanical, glow, seed: hashPrompt(prompt), features };
}

export type DesignContext = Design & { k: Kit };

/** Builders receive one context; the palette and parsed features are already resolved. */
export type Builder = (d: DesignContext) => PlanPart[];

function ctxFor(design: Design): DesignContext {
  return { ...design, k: makeKit(design.p) };
}

/* ------------------------------------------------------------------ */
/* Character builders.                                                 */
/* ------------------------------------------------------------------ */

/** A humanoid with gear: knight, wizard, ninja, pirate, astronaut, skeleton, robot. */
function buildHumanoid(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const w = d.wide, c = d.chunky, tall = d.tall;
  const armor = features.has("armor") || d.mechanical;
  const wizard = hasAny(words, ["wizard", "witch", "mage", "sorcerer", "sorceress", "warlock", "druid"]);
  const pirate = hasAny(words, ["pirate", "buccaneer", "corsair"]);
  const astronaut = hasAny(words, ["astronaut", "spaceman", "cosmonaut", "space"]);
  const skeleton = hasAny(words, ["skeleton", "skeletal", "skull", "lich"]);
  const zombie = hasAny(words, ["zombie", "undead", "ghoul"]);
  const royal = hasAny(words, ["king", "queen", "prince", "princess", "royal"]);
  const skin = skeleton ? p.bone : zombie ? hsl(104, 0.26, 0.52) : p.skin;
  const cloth = wizard ? p.primary : pirate ? p.dark : d.mechanical ? p.metal : p.primary;
  const parts: PlanPart[] = [];
  const hip = 0.86 * tall;
  const headY = 1.8 * tall;
  const torsoY = 1.28 * tall;

  // Legs and boots.
  parts.push(...k.mirror([
    k.caps("Thigh", [0.15 * w, hip, 0], [0.18 * w, 0.42, 0.02], 0.105, armor ? "metal" : "fabric", armor ? p.metal : cloth, { blend: 0.05 }),
    k.caps("Shin", [0.18 * w, 0.44, 0.02], [0.19 * w, 0.1, 0.03], 0.085, skeleton ? "bone" : armor ? "metal" : "fabric", skeleton ? p.bone : armor ? shade(p.metal, 0.9) : cloth, { blend: 0.04 }),
    k.box("Boot", [0.19 * w, 0.065, 0.08], [0.125, 0.065, 0.17], 0.045, armor ? "metal" : "fabric", armor ? shade(p.metal, 0.72) : shade(cloth, 0.6), { blend: 0.03 }),
  ]));

  // Torso, belt and chest plate.
  parts.push(k.box("Torso", [0, torsoY, 0], [0.29 * w, 0.32 * c, 0.17], 0.11, armor ? "metal" : "fabric", armor ? p.metal : cloth, { blend: 0.08 }));
  parts.push(k.box("Belt", [0, 0.98 * tall, 0], [0.3 * w, 0.055, 0.18], 0.02, "fabric", p.dark, { blend: 0.02 }));
  if (armor) {
    parts.push(k.box("ChestPlate", [0, torsoY + 0.04, 0.055], [0.24 * w, 0.23, 0.14], 0.06, "metal", shade(p.metal, 1.08), { blend: 0.03 }));
    parts.push(...k.mirror([k.ell("ShoulderPlate", [0.33 * w, 1.47 * tall, 0], [0.145, 0.115, 0.145], undefined, "metal", p.metal, { blend: 0.05 })]));
  }
  if (wizard) {
    parts.push(k.cone("Robe", [0, 1.12 * tall, 0], [0, 0.14, 0], 0.36 * w, 2.4, "fabric", p.primary, { blend: 0.1 }));
  }

  // Arms and hands.
  parts.push(...k.mirror([
    k.caps("UpperArm", [0.33 * w, 1.46 * tall, 0], [0.38 * w, 1.15 * tall, 0.03], 0.085, armor ? "metal" : "fabric", armor ? shade(p.metal, 0.94) : cloth, { blend: 0.04 }),
    k.caps("Forearm", [0.38 * w, 1.16 * tall, 0.03], [0.38 * w, 0.92 * tall, 0.06], 0.075, skeleton ? "bone" : "skin", skeleton ? p.bone : skin, { blend: 0.03 }),
    k.ball("Hand", [0.38 * w, 0.9 * tall, 0.07], 0.085, skeleton ? "bone" : "skin", skeleton ? p.bone : skin, { blend: 0.02 }),
  ]));

  // Head, neck and face.
  parts.push(k.caps("Neck", [0, 1.55 * tall, 0], [0, 1.66 * tall, 0.01], 0.085, skin === p.bone ? "bone" : "skin", skin, { blend: 0.03 }));
  parts.push(k.ball("Head", [0, headY, 0.02], 0.205 * c, skeleton ? "bone" : "skin", skin, { blend: 0.04 }));
  parts.push(...k.mirror([
    k.ball("Eye", [0.075, headY + 0.035, 0.195 * c], 0.032, d.mechanical || features.has("gems") ? "neon" : "plastic", d.mechanical ? p.glow : p.dark),
  ]));
  parts.push(k.ball("Nose", [0, headY - 0.015, 0.225 * c], 0.028, "skin", shade(skin, 0.92)));
  parts.push(k.box("Mouth", [0, headY - 0.085, 0.205 * c], [0.05, 0.012, 0.012], 0.005, "plastic", shade(p.dark, 0.85)));

  if (!features.has("helmet") && !d.mechanical) {
    parts.push(k.ell("Hair", [0, headY + 0.06, -0.02], [0.215 * c, 0.17, 0.215 * c], undefined, "fur", hasAny(words, ["blonde", "golden"]) ? hsl(44, 0.55, 0.62) : hasAny(words, ["redhead", "ginger"]) ? hsl(22, 0.55, 0.42) : shade(p.wood, 1.05), { blend: 0.03, paint: "mottle", paintStrength: 0.06 }));
  }

  if (features.has("helmet") || d.mechanical) {
    parts.push(k.ball("Helmet", [0, headY + 0.03, 0], 0.235 * c, "metal", p.metal, { blend: 0.02, subtract: false }));
    parts.push(k.box("Visor", [0, headY + 0.035, 0.195 * c], [0.16, 0.045, 0.035], 0.012, "neon", d.mechanical ? p.glow : shade(p.dark, 0.8)));
    parts.push(k.box("HelmetCrest", [0, headY + 0.24, -0.01], [0.025, 0.09, 0.12], 0.01, "metal", p.accent, { extra: true }));
  }
  if (features.has("crown") || royal) {
    parts.push(k.ring("CrownBand", [0, headY + 0.19, 0], 0.15, 0.03, undefined, "gold", hsl(45, 0.65, 0.52), { blend: 0.01 }));
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2;
      parts.push(k.cone(`CrownSpike${i}`, [Math.cos(a) * 0.145, headY + 0.2, Math.sin(a) * 0.145], [Math.cos(a) * 0.16, headY + 0.32, Math.sin(a) * 0.16], 0.042, 0.2, "gold", hsl(45, 0.66, 0.55), { extra: true }));
    }
    parts.push(k.ball("CrownGem", [0, headY + 0.2, 0.155], 0.035, "neon", p.glow, { extra: true }));
  }
  if (features.has("hat") || wizard) {
    if (wizard) {
      parts.push(k.ring("HatBrim", [0, headY + 0.15, 0], 0.33, 0.035, undefined, "fabric", p.primary, { blend: 0.02 }));
      parts.push(k.cone("HatCone", [0, headY + 0.15, 0], [0, headY + 0.62, -0.03], 0.28, 0.06, "fabric", p.primary, { blend: 0.03 }));
      parts.push(k.ring("HatBand", [0, headY + 0.25, 0], 0.19, 0.035, undefined, "fabric", p.accent, { extra: true }));
    } else {
      parts.push(k.ring("HatBrim", [0, headY + 0.14, 0], 0.26, 0.03, undefined, "fabric", p.dark));
      parts.push(k.box("HatTop", [0, headY + 0.26, 0], [0.15, 0.13, 0.15], 0.06, "fabric", p.dark));
      parts.push(k.ring("HatBand", [0, headY + 0.18, 0], 0.16, 0.028, undefined, "fabric", p.accent, { extra: true }));
    }
  }
  if (pirate) {
    parts.push(k.box("Eyepatch", [0.075, headY + 0.04, 0.215], [0.055, 0.04, 0.02], 0.008, "fabric", p.dark, { extra: true }));
  }
  if (hasAny(words, ["ninja", "assassin", "shinobi"])) {
    parts.push(k.box("Mask", [0, headY - 0.03, 0.16], [0.17, 0.1, 0.075], 0.03, "fabric", p.dark, { blend: 0.02 }));
    parts.push(k.ring("Headband", [0, headY + 0.08, 0], 0.2, 0.032, [0.12, 0, 0], "fabric", p.accent, { extra: true }));
  }
  if (astronaut) {
    parts.push(k.ball("SpaceHelmet", [0, headY + 0.03, 0], 0.27 * c, "glass", [0.72, 0.86, 0.95], { blend: 0.02 }));
    parts.push(k.box("Backpack", [0, 1.28 * tall, -0.22], [0.24, 0.27, 0.12], 0.06, "metal", p.metal, { blend: 0.04 }));
    parts.push(k.box("ControlPanel", [0, 1.25 * tall, 0.19], [0.12, 0.08, 0.03], 0.015, "neon", p.glow, { extra: true }));
  }

  if (features.has("cape")) {
    parts.push(k.box("Cape", [0, 1.15 * tall, -0.2], [0.34 * w, 0.42, 0.018], 0.02, "fabric", p.accent, { blend: 0.02, noise: 0.004 }));
  }
  if (features.has("horns")) {
    parts.push(...k.mirror([k.cone("Horn", [0.1, headY + 0.12, 0], [0.16, headY + 0.36, -0.03], 0.05, 0.12, "bone", p.bone, { blend: 0.02 })]));
  }
  if (features.has("wings")) {
    parts.push(...k.mirror([
      k.ell("WingUpper", [0.36, 1.38 * tall, -0.22], [0.34, 0.16, 0.045], [0.25, -0.35, 0.35], "fabric", p.light, { blend: 0.03, noise: 0.008 }),
      k.ell("WingLower", [0.5, 1.16 * tall, -0.25], [0.26, 0.11, 0.035], [0.28, -0.42, 0.5], "fabric", shade(p.light, 0.92), { blend: 0.02, extra: true }),
    ]));
  }
  if (features.has("tail")) {
    parts.push(k.caps("Tail", [0, 0.95 * tall, -0.17], [0, 0.72 * tall, -0.48], 0.07, "fur", p.primary, { blend: 0.03 }));
  }

  // Held gear. It hangs from the hand so it moves with the silhouette rather than floating.
  if (features.has("sword")) {
    const hand: Vec3 = [0.4 * w, 0.92 * tall, 0.07];
    parts.push(k.caps("SwordGrip", [hand[0], hand[1] - 0.02, hand[2]], [hand[0], hand[1] + 0.09, hand[2]], 0.03, "wood", p.wood));
    parts.push(k.box("SwordGuard", [hand[0], hand[1] + 0.1, hand[2]], [0.12, 0.022, 0.035], 0.008, "metal", p.metal));
    parts.push(k.box("SwordBlade", [hand[0], hand[1] + 0.38, hand[2]], [0.042, 0.26, 0.012], 0.006, "metal", shade(p.metal, 1.1)));
    parts.push(k.cone("SwordTip", [hand[0], hand[1] + 0.64, hand[2]], [hand[0], hand[1] + 0.74, hand[2]], 0.042, 0.02, "metal", shade(p.metal, 1.12), { extra: true }));
  }
  if (features.has("staff")) {
    const hand: Vec3 = [0.42 * w, 0.92 * tall, 0.07];
    parts.push(k.caps("StaffShaft", [hand[0], 0.12, hand[2]], [hand[0], 1.9 * tall, hand[2]], 0.035, "wood", p.wood));
    parts.push(k.ball("StaffOrb", [hand[0], 1.95 * tall, hand[2]], 0.1, "neon", p.glow, { blend: 0.03 }));
    parts.push(...k.mirror([k.cone("StaffProng", [hand[0] + 0.06, 1.98 * tall, hand[2]], [hand[0] + 0.11, 2.06 * tall, hand[2]], 0.025, 0.15, "metal", p.metal, { extra: true })]));
  }
  if (features.has("shield")) {
    parts.push(k.ell("Shield", [-0.44 * w, 1.2 * tall, 0.08], [0.055, 0.28, 0.2], [0, 0.25, 0], "metal", p.secondary, { blend: 0.03 }));
    parts.push(k.ball("ShieldBoss", [-0.49 * w, 1.2 * tall, 0.08], 0.07, "metal", p.accent, { blend: 0.02 }));
  }
  if (features.has("backpack") && !astronaut) {
    parts.push(k.box("Backpack", [0, 1.25 * tall, -0.23], [0.2, 0.25, 0.1], 0.06, "fabric", p.accent, { blend: 0.03 }));
    parts.push(k.box("BackpackPocket", [0, 1.16 * tall, -0.32], [0.14, 0.12, 0.045], 0.03, "fabric", shade(p.accent, 0.85), { extra: true }));
  }
  return parts;
}

/** A four-legged animal, including dragons and other winged beasts. */
function buildQuadruped(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const w = d.wide, c = d.chunky;
  const cat = hasAny(words, ["cat", "kitten", "fox", "lynx", "feline", "panther", "tiger", "leopard"]);
  const dog = hasAny(words, ["dog", "puppy", "wolf", "husky", "corgi", "retriever"]);
  const horse = hasAny(words, ["horse", "pony", "unicorn", "stallion", "mare", "deer", "moose", "elk", "zebra"]);
  const bovine = hasAny(words, ["cow", "bull", "ox", "pig", "boar", "sheep", "goat", "lamb", "rhino", "hippo"]);
  const bunny = hasAny(words, ["rabbit", "bunny", "hare"]);
  const bear = hasAny(words, ["bear", "panda", "koala", "hedgehog", "badger"]);
  const lion = hasAny(words, ["lion", "lioness"]);
  const dragon = hasAny(words, ["dragon", "wyvern", "drake", "griffin", "gryphon"]);
  const fur = p.primary;
  const belly = shade(p.secondary, 1.06);
  const bodyY = (horse ? 0.95 : bovine || bear ? 0.72 : 0.78) * d.tall;
  const bodyR = (bovine || bear ? 0.36 : cat ? 0.27 : 0.31) * c;
  const length = horse ? 0.52 : dragon ? 0.6 : 0.46;
  const headR = (bear ? 0.21 : cat ? 0.19 : dragon ? 0.24 : 0.2) * c;
  const headY = bodyY + (horse ? 0.52 : dragon ? 0.5 : 0.36);
  const headZ = length + (horse ? 0.22 : dragon ? 0.38 : 0.18);
  const parts: PlanPart[] = [];

  parts.push(k.caps("Body", [0, bodyY, -length], [0, bodyY + 0.02, length], bodyR, "fur", fur, { blend: 0.14, paint: "mottle", paintStrength: 0.05 }));
  parts.push(k.ell("Chest", [0, bodyY + 0.02, length * 0.82], [bodyR * 1.02, bodyR * 0.96, bodyR * 0.9], undefined, "fur", fur, { blend: 0.1 }));
  parts.push(k.ell("Belly", [0, bodyY - bodyR * 0.55, 0], [bodyR * 0.72, bodyR * 0.42, length * 0.95], undefined, "fur", belly, { blend: 0.08, paint: "mottle", paintStrength: 0.03 }));
  parts.push(k.caps("Neck", [0, bodyY + 0.1, length * 0.75], [0, headY - 0.06, headZ - 0.14], (horse ? 0.15 : 0.17) * c, "fur", fur, { blend: 0.09 }));
  parts.push(k.ell("Head", [0, headY, headZ], [headR, headR * 0.92, headR * 1.12], undefined, "fur", fur, { blend: 0.07 }));
  parts.push(k.ell("Muzzle", [0, headY - 0.055, headZ + headR * (dragon ? 0.92 : 0.72)], [headR * (dragon ? 0.7 : 0.62), headR * 0.5, headR * (dragon ? 0.9 : 0.7)], undefined, "fur", belly, { blend: 0.05 }));
  parts.push(k.ball("Nose", [0, headY - 0.035, headZ + headR * (dragon ? 1.62 : 1.24)], headR * 0.18, "plastic", p.dark));
  const eyeX = headR * (dragon ? 0.8 : 0.55);
  const eyeY = headY + headR * (dragon ? 0.12 : 0.04);
  const eyeZ = headZ + headR * (dragon ? 0.5 : 0.66);
  parts.push(...k.mirror([k.ball("Eye", [eyeX, eyeY, eyeZ], headR * (dragon ? 0.24 : 0.17), dragon ? "neon" : "plastic", dragon ? hsl(2, 0.85, 0.52) : p.dark)]));
  if (dragon) {
    parts.push(...k.mirror([
      k.ball("Pupil", [eyeX, eyeY, eyeZ + headR * 0.2], headR * 0.1, "plastic", [0.04, 0.03, 0.02], { extra: true }),
      k.box("Brow", [headR * 0.58, headY + headR * 0.5, headZ + headR * 0.5], [headR * 0.4, headR * 0.09, headR * 0.28], 0.01, [0.22, 0, 0.15], "fur", shade(fur, 0.72), { blend: 0.01 }),
    ]));
    parts.push(k.box("Jaw", [0, headY - headR * 0.45, headZ + headR * 0.75], [headR * 0.68, headR * 0.17, headR * 0.75], 0.02, "fur", shade(belly, 0.9), { blend: 0.02 }));
  }
  if (dragon) {
    parts.push(...k.mirror([k.box("Brow", [headR * 0.54, headY + headR * 0.28, headZ + headR * 0.72], [headR * 0.24, headR * 0.07, headR * 0.16], 0.02, [0, 0, 0.2], "fur", shade(p.primary, 0.86), { blend: 0.02 })]));
    parts.push(...k.mirror([k.cone("Tooth", [headR * 0.34, headY - headR * 0.34, headZ + headR * 1.38], [headR * 0.34, headY - headR * 0.5, headZ + headR * 1.34], headR * 0.07, 0.12, "bone", p.bone, { extra: true })]));
  }

  const legTop = bodyY - bodyR * 0.5;
  const legZ = length * 0.62;
  const legR = (horse ? 0.075 : bovine ? 0.085 : 0.078) * c;
  parts.push(...k.mirror([
    k.caps("FrontLeg", [0.19 * w, legTop, legZ], [0.2 * w, 0.14, legZ + 0.02], legR, "fur", fur, { blend: 0.05 }),
    k.caps("BackLeg", [0.19 * w, legTop, -legZ], [0.2 * w, 0.14, -legZ + 0.03], legR * 1.04, "fur", shade(fur, 0.95), { blend: 0.05 }),
    k.box("Paw", [0.2 * w, 0.06, legZ + 0.04], [legR * 1.5, 0.06, legR * 1.8], 0.035, "fur", shade(belly, 0.9), { blend: 0.03 }),
    k.box("BackPaw", [0.2 * w, 0.06, -legZ + 0.05], [legR * 1.5, 0.06, legR * 1.8], 0.035, "fur", shade(belly, 0.9), { blend: 0.03 }),
  ]));
  if (dragon) {
    // Three claws per foot make the paws read as a reptile rather than a toy.
    for (const z of [legZ + 0.14, -legZ + 0.16]) {
      parts.push(...k.mirror([
        k.cone("ClawA", [0.16 * w, 0.05, z], [0.15 * w, 0.02, z + 0.1], 0.028, 0.1, "bone", p.bone, { extra: true }),
        k.cone("ClawB", [0.24 * w, 0.05, z], [0.25 * w, 0.02, z + 0.1], 0.028, 0.1, "bone", p.bone, { extra: true }),
      ]));
    }
    parts.push(...k.mirror([k.ball("Nostril", [headR * 0.22, headY - headR * 0.02, headZ + headR * 1.62], headR * 0.07, "plastic", shade(p.dark, 0.8), { extra: true })]));
  }

  // Ears: cats and foxes are pointed, dogs flop, bears are round.
  if (cat || bunny) {
    const earLen = bunny ? 0.32 : 0.2;
    parts.push(...k.mirror([k.cone("Ear", [headR * 0.5, headY + headR * 0.55, headZ - 0.02], [headR * 0.72, headY + headR * 0.55 + earLen, headZ - 0.06], headR * (bunny ? 0.28 : 0.36), bunny ? 0.6 : 0.08, "fur", fur, { blend: 0.03 })]));
    if (bunny) parts.push(...k.mirror([k.ell("EarInner", [headR * 0.5, headY + headR * 0.75, headZ + 0.02], [headR * 0.12, earLen * 0.42, headR * 0.06], undefined, "skin", shade(p.secondary, 1.12), { extra: true })]));
  } else if (dog) {
    parts.push(...k.mirror([k.ell("Ear", [headR * 0.82, headY + headR * 0.18, headZ - 0.05], [headR * 0.18, headR * 0.4, headR * 0.24], [0.1, 0, 0.4], "fur", shade(fur, 0.82), { blend: 0.03 })]));
  } else if (horse) {
    parts.push(...k.mirror([k.cone("Ear", [headR * 0.42, headY + headR * 0.6, headZ - 0.05], [headR * 0.55, headY + headR * 0.92, headZ - 0.1], headR * 0.22, 0.15, "fur", fur, { blend: 0.02 })]));
  } else if (bovine) {
    parts.push(...k.mirror([k.ell("Ear", [headR * 0.8, headY + 0.02, headZ - 0.03], [headR * 0.3, headR * 0.12, headR * 0.18], [0, 0, 0.35], "fur", shade(fur, 0.9), { blend: 0.03 })]));
    if (hasAny(words, ["cow", "bull", "ox", "goat"])) parts.push(...k.mirror([k.cone("Horn", [headR * 0.45, headY + headR * 0.62, headZ], [headR * 0.62, headY + headR * 1.02, headZ + 0.02], headR * 0.16, 0.12, "bone", p.bone, { blend: 0.02 })]));
  } else if (bear || lion) {
    parts.push(...k.mirror([k.ball("Ear", [headR * 0.7, headY + headR * 0.72, headZ - 0.03], headR * 0.2, "fur", fur, { blend: 0.03 })]));
  }
  if (lion) {
    for (let i = 0; i < 9; i += 1) {
      const a = (i / 9) * Math.PI * 2;
      parts.push(k.ell(`Mane${i}`, [Math.cos(a) * headR * 0.72, headY + Math.sin(a) * headR * 0.62, headZ - 0.08], [headR * 0.34, headR * 0.3, headR * 0.24], undefined, "fur", shade(p.secondary, 0.9), { blend: 0.04, extra: i > 5 }));
    }
  }
  if (horse) {
    for (let i = 0; i < 5; i += 1) {
      const t = i / 4;
      parts.push(k.ell(`Mane${i}`, [0, bodyY + 0.18 + t * (headY - bodyY - 0.1), length * 0.8 + t * (headZ - length * 0.8 - 0.2)], [0.045, 0.11, 0.05], [0.4, 0, 0], "fur", scaleColor(p.dark, 1.6), { blend: 0.02, extra: i > 2 }));
    }
  }
  if (features.has("horns") || dragon) {
    parts.push(...k.mirror([k.cone("Horn", [headR * 0.42, headY + headR * 0.55, headZ - 0.1], [headR * 0.78, headY + headR * 1.3, headZ - 0.42], headR * 0.19, 0.1, "bone", p.bone, { blend: 0.02 })]));
  }
  if (hasAny(words, ["deer", "moose", "elk", "antler"])) {
    parts.push(...k.mirror([
      k.cone("Antler", [headR * 0.4, headY + headR * 0.55, headZ - 0.05], [headR * 0.55, headY + headR * 1.2, headZ + 0.02], headR * 0.1, 0.1, "bone", p.bone, { blend: 0.02 }),
      k.cone("AntlerTine", [headR * 0.5, headY + headR * 0.9, headZ], [headR * 0.9, headY + headR * 1.24, headZ + 0.14], headR * 0.07, 0.1, "bone", p.bone, { extra: true }),
    ]));
  }

  // Tail variants: a fox brush, a horse plume, a dragon's spade.
  const tailR = cat || dog ? 0.09 : 0.07;
  parts.push(k.caps("TailRoot", [0, bodyY + bodyR * 0.25, -length - 0.02], [0, bodyY + bodyR * (dragon ? 0.62 : 0.35), -length - (dragon ? 0.5 : 0.34)], tailR, "fur", fur, { blend: 0.05 }));
  parts.push(k.caps("TailTip", [0, bodyY + bodyR * (dragon ? 0.62 : 0.35), -length - (dragon ? 0.5 : 0.34)], [0, dragon ? bodyY + bodyR * 1.02 : bodyY + 0.02, -length - (dragon ? 1.0 : 0.52)], tailR * (dragon ? 0.55 : 0.8), "fur", shade(fur, 0.94), { blend: 0.04 }));
  if (cat || dog) parts.push(k.ell("TailBrush", [0, bodyY + bodyR * 0.3, -length - 0.42], [0.11, 0.13, 0.2], [0.3, 0, 0], "fur", shade(fur, 1.05), { blend: 0.05, extra: true }));
  if (dragon) parts.push(k.cone("TailSpade", [0, bodyY + bodyR * 1.0, -length - 0.96], [0, bodyY + bodyR * 1.1, -length - 1.26], 0.12, 0.05, "fur", shade(p.primary, 0.86), { extra: true }));
  if (horse) parts.push(k.ell("TailPlume", [0, bodyY + 0.02, -length - 0.5], [0.1, 0.24, 0.1], [0.3, 0, 0], "fur", scaleColor(p.dark, 1.7), { blend: 0.04 }));

  if (features.has("wings") || dragon) {
    // Wings are made of the dragon's own hide, not the complementary accent colour: a red
    // dragon must not grow green leaves.
    const membrane = shade(p.primary, 0.7);
    const wingBone = shade(p.dark, 0.8);
    // Explicit left/right wings: mirrored Euler angles are not reliable, and a Y sweep
    // made one wing lie flat while the other stood up like a sail.
    for (const side of [-1, 1] as const) {
      parts.push(k.ell(`WingMembrane${side}`, [side * 0.48, bodyY + 0.6, -0.12], [0.4, 0.3, 0.05], [0.08, -side * 0.6, side * 0.3], "fabric", membrane, { blend: 0.03, noise: 0.004 }));
      parts.push(k.ell(`WingNotch${side}`, [side * 0.55, bodyY + 0.48, -0.42], [0.14, 0.09, 0.03], [0, -side * 0.5, side * 0.3], "fabric", shade(membrane, 0.8), { blend: 0.02, extra: true }));
      parts.push(k.cone(`WingBone${side}`, [side * 0.15, bodyY + 0.4, 0.02], [side * 0.82, bodyY + 0.8, -0.4], 0.03, 0.35, "fur", wingBone, { blend: 0.01 }));
      parts.push(k.cone(`WingFinger${side}`, [side * 0.2, bodyY + 0.42, 0.0], [side * 0.7, bodyY + 0.42, -0.5], 0.022, 0.3, "fur", wingBone, { blend: 0.01, extra: true }));
      parts.push(k.cone(`WingClaw${side}`, [side * 0.8, bodyY + 0.78, -0.38], [side * 0.9, bodyY + 0.9, -0.46], 0.026, 0.1, "bone", p.bone, { extra: true }));
    }
  }
  if (features.has("spikes") || dragon) {
    for (let i = 0; i < 4; i += 1) {
      const z = length * 0.55 - i * (length * 0.4);
      parts.push(k.cone(`Spine${i}`, [0, bodyY + bodyR * 0.85, z], [0, bodyY + bodyR * 1.3, z - 0.04], 0.055, 0.09, "bone", p.bone, { blend: 0.01, extra: i > 1 }));
    }
  }
  if (features.has("saddle")) {
    parts.push(k.box("Saddle", [0, bodyY + bodyR * 0.78, 0], [0.22, 0.06, 0.24], 0.04, "fabric", p.accent, { blend: 0.02 }));
  }
  if (features.has("spots")) {
    parts.push(...k.mirror([k.ell("Patch", [0.16, bodyY + 0.14, 0.05], [0.1, 0.08, 0.13], undefined, "fur", shade(fur, 1.12), { extra: true })]));
  }
  return parts;
}

const scaleColor = (color: Vec3, factor: number): Vec3 => shade(color, factor);

/** A bipedal dinosaur: heavy tail, big head, small arms. */
function buildDino(d: DesignContext): PlanPart[] {
  const { k, p, words } = d;
  const c = d.chunky;
  const rex = hasAny(words, ["trex", "t\-rex", "tyrannosaurus", "rex"]);
  const raptor = hasAny(words, ["raptor", "velociraptor", "dinosaur", "dino"]);
  const bodyY = 0.95 * d.tall;
  const parts: PlanPart[] = [];
  parts.push(k.caps("Body", [0, bodyY, -0.1], [0, bodyY + 0.12, 0.4], 0.3 * c, "fur", p.primary, { blend: 0.12, paint: "mottle", paintStrength: 0.06 }));
  parts.push(k.caps("Neck", [0, bodyY + 0.14, 0.35], [0, bodyY + 0.44, 0.58], 0.16 * c, "fur", p.primary, { blend: 0.08 }));
  parts.push(k.ell("Head", [0, bodyY + 0.52, 0.7], [0.2 * c, 0.19 * c, 0.27 * c], undefined, "fur", p.primary, { blend: 0.06 }));
  parts.push(k.box("Jaw", [0, bodyY + 0.4, 0.86], [0.15, 0.07, 0.16], 0.04, "fur", shade(p.secondary, 1.02), { blend: 0.03 }));
  parts.push(...k.mirror([k.ball("Eye", [0.11, bodyY + 0.58, 0.85], 0.035, "plastic", p.dark)]));
  parts.push(...k.mirror([k.box("Tooth", [0.07, bodyY + 0.4, 0.99], [0.014, 0.035, 0.012], 0.004, "bone", p.bone, { extra: true })]));
  parts.push(k.caps("Tail", [0, bodyY + 0.05, -0.32], [0, bodyY + 0.32, -0.9], 0.2 * c * 0.75, "fur", shade(p.primary, 0.96), { blend: 0.1 }));
  parts.push(k.cone("TailTip", [0, bodyY + 0.32, -0.88], [0, bodyY + 0.4, -1.2], 0.13, 0.25, "fur", p.primary, { blend: 0.04 }));
  const legR = 0.11 * c;
  parts.push(...k.mirror([
    k.caps("Thigh", [0.2, bodyY - 0.05, -0.02], [0.24, 0.4, 0.08], legR * 1.25, "fur", p.primary, { blend: 0.06 }),
    k.caps("Shin", [0.24, 0.42, 0.08], [0.22, 0.12, 0.0], legR, "fur", shade(p.primary, 0.94), { blend: 0.04 }),
    k.box("Foot", [0.22, 0.07, 0.16], [0.12, 0.07, 0.19], 0.04, "fur", shade(p.primary, 0.88), { blend: 0.03 }),
    k.caps("Arm", [0.26, bodyY + 0.18, 0.32], [0.3, bodyY + 0.02, 0.5], 0.05, "fur", p.primary, { blend: 0.03, extra: true }),
  ]));
  if (rex) {
    for (let i = 0; i < 4; i += 1) parts.push(k.cone(`BackSpike${i}`, [0, bodyY + 0.38 - i * 0.04, 0.25 - i * 0.16], [0, bodyY + 0.5 - i * 0.04, 0.24 - i * 0.16], 0.04, 0.1, "bone", p.bone, { extra: true }));
  }
  if (raptor && !rex) {
    parts.push(...k.mirror([k.ell("Feather", [0.28, bodyY + 0.16, 0.15], [0.06, 0.16, 0.22], [0.3, 0, 0.2], "fur", p.accent, { extra: true })]));
  }
  return parts;
}

/** Birds, from a hummingbird to a penguin. */
function buildBird(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const c = d.chunky;
  const owl = hasAny(words, ["owl"]);
  const penguin = hasAny(words, ["penguin"]);
  const parrot = hasAny(words, ["parrot", "macaw", "cockatoo"]);
  const eagle = hasAny(words, ["eagle", "hawk", "falcon", "phoenix", "raven", "crow", "vulture"]);
  const duck = hasAny(words, ["duck", "goose", "swan", "seagull"]);
  const chicken = hasAny(words, ["chicken", "rooster", "hen", "turkey"]);
  const flamingo = hasAny(words, ["flamingo", "ostrich", "crane", "stork"]);
  const bodyY = (penguin ? 0.72 : flamingo ? 1.05 : 0.72) * d.tall;
  const bodyR = (penguin ? 0.28 : owl ? 0.28 : 0.23) * c;
  const headR = (owl ? 0.21 : 0.16) * c;
  const headY = bodyY + bodyR * (penguin ? 0.95 : 0.85);
  const headZ = penguin ? 0.05 : 0.2;
  const parts: PlanPart[] = [];

  parts.push(k.ell("Body", [0, bodyY, 0], [bodyR, bodyR * (penguin ? 1.25 : 1.05), bodyR * 1.12], undefined, "fur", p.primary, { blend: 0.1, paint: "mottle", paintStrength: 0.04 }));
  parts.push(k.ell("Belly", [0, bodyY - bodyR * 0.12, bodyR * 0.3], [bodyR * 0.78, bodyR * 0.92, bodyR * 0.72], undefined, "fur", shade(p.light, 1.02), { blend: 0.08, extra: true }));
  parts.push(k.caps("Neck", [0, bodyY + bodyR * 0.55, 0.04], [0, headY - headR * 0.4, headZ - 0.03], (penguin ? 0.14 : 0.1) * c, "fur", p.primary, { blend: 0.06 }));
  parts.push(k.ball("Head", [0, headY, headZ], headR, "fur", p.primary, { blend: 0.05 }));
  parts.push(k.cone("Beak", [0, headY - 0.015, headZ + headR * 0.72], [0, headY - (duck ? 0.06 : 0.03), headZ + headR * (duck ? 1.75 : 1.55)], (duck ? 0.075 : 0.045) * c, duck ? 0.9 : 0.15, "plastic", hotsColor(duck ? 38 : 32), { blend: 0.02 }));
  parts.push(...k.mirror([k.ball("Eye", [headR * 0.52, headY + headR * 0.16, headZ + headR * 0.62], headR * (owl ? 0.28 : 0.15), "plastic", p.dark)]));
  if (owl) {
    parts.push(...k.mirror([k.ell("EyeDisc", [headR * 0.52, headY + headR * 0.08, headZ + headR * 0.55], [headR * 0.4, headR * 0.4, headR * 0.18], undefined, "fur", shade(p.light, 1.02), { blend: 0.02 })]));
    parts.push(...k.mirror([k.cone("EarTuft", [headR * 0.42, headY + headR * 0.75, headZ - 0.03], [headR * 0.62, headY + headR * 1.15, headZ - 0.08], headR * 0.18, 0.12, "fur", p.primary, { blend: 0.02, extra: true })]));
  }
  if (parrot || chicken) {
    for (let i = 0; i < 3; i += 1) {
      parts.push(k.cone(`Crest${i}`, [0, headY + headR * 0.7, headZ - 0.02], [0, headY + headR * (1.05 + i * 0.12), headZ - 0.06 - i * 0.03], 0.035, 0.1, "fur", i === 0 ? p.accent : p.secondary, { blend: 0.02, extra: i > 1 }));
    }
  }
  if (chicken) parts.push(k.ell("Wattle", [0, headY - 0.1, headZ + headR * 0.55], [0.03, 0.05, 0.02], undefined, "plastic", hsl(352, 0.6, 0.5), { extra: true }));

  if (penguin) {
    parts.push(...k.mirror([k.ell("Flipper", [bodyR * 0.92, bodyY + 0.04, 0], [0.05, 0.34, 0.14], [0, 0, 0.2], "fabric", shade(p.primary, 0.95), { blend: 0.03 })]));
    parts.push(...k.mirror([k.box("Foot", [bodyR * 0.36, 0.04, 0.1], [0.09, 0.04, 0.14], 0.02, "plastic", hotsColor(32), { blend: 0.02 })]));
  } else if (flamingo) {
    parts.push(...k.mirror([
      k.caps("Leg", [0.09, bodyY - bodyR * 0.5, 0], [0.11, 0.2, 0.02], 0.03, "plastic", hotsColor(28), { blend: 0.02 }),
      k.box("Foot", [0.11, 0.045, 0.06], [0.06, 0.03, 0.09], 0.015, "plastic", hotsColor(28), { extra: true }),
    ]));
  } else {
    parts.push(...k.mirror([
      k.caps("Leg", [0.08, bodyY - bodyR * 0.85, 0], [0.1, 0.12, 0.01], 0.028, "plastic", hotsColor(32), { blend: 0.02 }),
      k.box("Foot", [0.1, 0.035, 0.06], [0.055, 0.025, 0.085], 0.012, "plastic", hotsColor(32), { extra: true }),
    ]));
  }

  // Wings: tucked at rest, spread when the prompt says flying or the bird is an eagle.
  const spread = features.has("wings") || eagle || hasAny(words, ["flying", "soaring"]) || /\b(spread|open) wings\b/.test(d.text);
  if (spread) {
    parts.push(...k.mirror([
      k.ell("Wing", [bodyR * 1.05, bodyY + 0.1, -0.03], [0.46, 0.07, 0.2], [0, -0.25, 0.18], "fur", shade(p.secondary, 0.98), { blend: 0.04, noise: 0.006 }),
      k.ell("WingTip", [bodyR * 1.45, bodyY + 0.15, -0.1], [0.3, 0.04, 0.14], [0, -0.3, 0.25], "fur", p.primary, { blend: 0.02, extra: true }),
    ]));
  } else {
    parts.push(...k.mirror([k.ell("Wing", [bodyR * 0.92, bodyY + 0.02, -0.02], [0.06, 0.2, 0.25], [0, 0, 0.15], "fur", shade(p.secondary, 0.96), { blend: 0.03 })]));
  }
  const tailLen = parrot ? 0.55 : eagle ? 0.32 : 0.24;
  for (let i = 0; i < 3; i += 1) {
    const spreadAngle = (i - 1) * 0.25;
    parts.push(k.ell(`Tail${i}`, [Math.sin(spreadAngle) * 0.09, bodyY - 0.03, -bodyR * 1.05 - tailLen * 0.4], [0.05, 0.03, tailLen * 0.5], [0.1, spreadAngle * 0.5, 0], "fur", i === 1 ? p.primary : shade(p.secondary, 0.98), { blend: 0.02, extra: i > 1 }));
  }
  if (features.has("fire") || hasAny(words, ["phoenix", "firebird"])) {
    parts.push(...k.mirror([k.cone("Flame", [0.16, bodyY + 0.25, -0.2], [0.26, bodyY + 0.62, -0.32], 0.08, 0.05, "neon", p.glow, { blend: 0.02, extra: true })]));
  }
  return parts;
}

const hotsColor = (hue: number): Vec3 => hsl(hue, 0.62, 0.55);

/* ------------------------------------------------------------------ */
/* Weapons and tools.                                                  */
/* ------------------------------------------------------------------ */

function buildWeapon(d: DesignContext): PlanPart[] {
  const { k, p, words, features } = d;
  const text = d.text;
  const axe = hasAny(words, ["axe", "hatchet", "pickaxe", "pick", "cleaver", "halberd"]);
  const hammer = hasAny(words, ["hammer", "mallet", "mace", "club", "warhammer"]);
  const spear = hasAny(words, ["spear", "lance", "trident", "pitchfork", "pike", "javelin"]);
  const bow = hasAny(words, ["bow", "crossbow", "longbow", "shortbow"]);
  const gun = hasAny(words, ["gun", "pistol", "rifle", "blaster", "shotgun", "revolver", "cannon"]);
  const staff = hasAny(words, ["staff", "wand", "scepter", "sceptre", "rod", "stave", "crook"]);
  const shield = hasAny(words, ["shield", "buckler"]);
  const scythe = hasAny(words, ["scythe"]);
  const katana = hasAny(words, ["katana", "nodachi", "wakizashi"]);
  const dagger = hasAny(words, ["dagger", "knife", "shiv", "dirk"]);
  const parts: PlanPart[] = [];

  if (bow) {
    parts.push(k.caps("Grip", [0, 0.9, 0], [0, 1.05, 0], 0.055, "wood", p.wood, { blend: 0.03 }));
    for (const side of [-1, 1]) {
      const dir = side;
      parts.push(k.caps("LimbLower", [0, 0.92, 0], [dir * 0.18, 0.55, 0], 0.045, "wood", shade(p.wood, 1.03), { blend: 0.04 }));
      parts.push(k.caps("LimbUpper", [dir * 0.18, 0.55, 0], [dir * 0.2, 1.5, 0], 0.038, "wood", shade(p.wood, 0.97), { blend: 0.04 }));
      parts.push(k.caps("Tip", [dir * 0.2, 1.5, 0], [dir * 0.22, 1.78, 0], 0.028, "metal", p.metal, { blend: 0.02 }));
    }
    parts.push(k.caps("String", [0.22, 1.78, 0], [-0.22, 1.78, 0], 0.008, "fabric", shade(p.light, 0.95), { extra: true }));
    parts.push(k.caps("StringLower", [0.22, 1.78, 0], [0, 1.05, 0], 0.008, "fabric", shade(p.light, 0.95), { extra: true }));
    parts.push(k.caps("StringLowerR", [0, 1.05, 0], [-0.22, 1.78, 0], 0.008, "fabric", shade(p.light, 0.95), { extra: true }));
    parts.push(k.ball("GripWrap", [0, 0.98, 0], 0.075, "fabric", p.accent, { extra: true }));
    if (features.has("gems")) parts.push(k.ball("BowGem", [0, 1.02, 0.08], 0.05, "neon", p.glow, { extra: true }));
    return parts;
  }

  if (gun) {
    parts.push(k.box("Receiver", [0, 0.55, 0.1], [0.11, 0.12, 0.34], 0.035, "metal", p.metal, { blend: 0.04 }));
    parts.push(k.ell("Barrel", [0, 0.6, 0.62], [0.055, 0.055, 0.34], undefined, "metal", shade(p.metal, 0.9), { blend: 0.02 }));
    parts.push(k.ring("Muzzle", [0, 0.6, 0.94], 0.062, 0.018, [Math.PI / 2, 0, 0], "metal", shade(p.dark, 1.1), { extra: true }));
    parts.push(k.box("Grip", [0, 0.32, -0.08], [0.075, 0.15, 0.09], 0.03, "fabric", p.dark, { blend: 0.02, noise: 0 }));
    parts.push(k.box("Magazine", [0, 0.4, 0.12], [0.06, 0.14, 0.11], 0.02, "metal", shade(p.metal, 0.8), { blend: 0.02, extra: true }));
    parts.push(k.box("Stock", [0, 0.55, -0.36], [0.08, 0.1, 0.2], 0.03, "wood", p.wood, { blend: 0.02 }));
    parts.push(k.box("Sight", [0, 0.69, 0.34], [0.03, 0.035, 0.07], 0.01, "metal", p.dark, { extra: true }));
    parts.push(k.ball("SightGlow", [0, 0.71, 0.41], 0.018, "neon", p.glow, { extra: true }));
    parts.push(k.ball("TriggerGuard", [0, 0.44, 0.04], 0.055, "metal", p.dark, { extra: true }));
    return parts;
  }

  if (shield) {
    parts.push(k.ell("ShieldFace", [0, 1.0, 0], [0.32, 0.5, 0.09], undefined, "wood", p.primary, { blend: 0.03, paint: "mottle", paintStrength: 0.05 }));
    parts.push(k.ring("ShieldRim", [0, 1.0, 0], 0.36, 0.055, [Math.PI / 2, 0, 0], "metal", p.metal, { blend: 0.02 }));
    parts.push(k.ring("ShieldRim2", [0, 1.0, 0], 0.355, 0.04, [Math.PI / 2, 0, Math.PI / 2], "metal", p.metal, { extra: true }));
    parts.push(k.ball("ShieldBoss", [0, 1.02, 0.11], 0.11, "metal", p.accent, { blend: 0.02 }));
    parts.push(k.box("ShieldStrap", [0, 1.0, -0.1], [0.06, 0.42, 0.03], 0.02, "fabric", p.dark, { extra: true }));
    if (features.has("gems")) parts.push(k.ball("ShieldGem", [0, 1.2, 0.12], 0.05, "neon", p.glow, { extra: true }));
    return parts;
  }

  if (staff) {
    parts.push(k.caps("Shaft", [0, 0.04, 0], [0, 1.5, 0], 0.045, "wood", p.wood, { blend: 0.02, noise: 0.004 }));
    parts.push(k.ring("ShaftBand", [0, 0.55, 0], 0.06, 0.03, [Math.PI / 2, 0, 0], "metal", p.metal, { extra: true }));
    parts.push(k.ring("ShaftBand2", [0, 1.1, 0], 0.058, 0.028, [Math.PI / 2, 0, 0], "metal", p.metal, { extra: true }));
    if (staff && hasAny(words, ["staff", "stave", "scepter", "sceptre", "crook"])) {
      parts.push(k.ring("HeadRing", [0, 1.62, 0], 0.13, 0.028, undefined, "gold", hsl(45, 0.62, 0.52), { blend: 0.02 }));
      parts.push(k.ball("Orb", [0, 1.62, 0], 0.1, "neon", p.glow, { blend: 0.03 }));
      for (let i = 0; i < 4; i += 1) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        parts.push(k.cone(`Prong${i}`, [Math.cos(a) * 0.1, 1.68, Math.sin(a) * 0.1], [Math.cos(a) * 0.22, 1.86, Math.sin(a) * 0.22], 0.025, 0.1, "gold", hsl(45, 0.6, 0.55), { extra: true }));
      }
    } else {
      parts.push(k.ball("WandTip", [0, 1.62, 0], 0.09, "gem", p.accent, { blend: 0.03 }));
      parts.push(...k.mirror([k.cone("WandSpike", [0.07, 1.65, 0], [0.17, 1.82, 0], 0.02, 0.1, "gold", hsl(45, 0.6, 0.55), { extra: true })]));
    }
    return parts;
  }

  if (axe) {
    parts.push(k.caps("Handle", [0, 0.02, 0], [0, 1.62, 0], 0.05, "wood", p.wood, { blend: 0.02, noise: 0.004 }));
    parts.push(k.ring("HandleGrip", [0, 0.35, 0], 0.062, 0.04, [Math.PI / 2, 0, 0], "fabric", p.dark, { extra: true }));
    parts.push(k.box("AxeHead", [0.16, 1.4, 0], [0.2, 0.16, 0.045], 0.025, "metal", p.metal, { blend: 0.03 }));
    parts.push(k.ell("AxeBit", [0.36, 1.4, 0], [0.14, 0.2, 0.035], [0, 0, 0.2], "metal", shade(p.metal, 1.1), { blend: 0.03 }));
    parts.push(k.cone("AxeSpike", [-0.1, 1.43, 0], [-0.3, 1.43, 0], 0.055, 0.08, "metal", shade(p.metal, 0.92), { extra: true }));
    parts.push(k.ring("AxeCollar", [0.02, 1.4, 0], 0.075, 0.03, [0, Math.PI / 2, 0], "metal", shade(p.dark, 1.1), { extra: true }));
    if (features.has("gems")) parts.push(k.ball("AxeGem", [0.06, 1.4, 0.055], 0.04, "neon", p.glow, { extra: true }));
    return parts;
  }

  if (hammer) {
    parts.push(k.caps("Handle", [0, 0.02, 0], [0, 1.55, 0], 0.048, "wood", p.wood, { blend: 0.02 }));
    parts.push(k.box("HammerHead", [0, 1.46, 0], [0.22, 0.14, 0.14], 0.04, "metal", p.metal, { blend: 0.03 }));
    parts.push(...k.mirror([k.box("HammerFace", [0.24, 1.46, 0], [0.045, 0.15, 0.15], 0.02, "metal", shade(p.metal, 1.08), { blend: 0.01 })]));
    if (hasAny(words, ["mace", "club"])) {
      parts.push(k.ball("MaceHead", [0, 1.62, 0], 0.21, "metal", p.metal, { blend: 0.02 }));
      for (let i = 0; i < 8; i += 1) {
        const a = (i / 8) * Math.PI * 2;
        const b = i % 2 === 0 ? 0.06 : -0.06;
        parts.push(k.cone(`MaceSpike${i}`, [Math.cos(a) * 0.17, 1.62 + b, Math.sin(a) * 0.17], [Math.cos(a) * 0.3, 1.62 + b, Math.sin(a) * 0.3], 0.045, 0.08, "metal", shade(p.metal, 1.05), { extra: i > 4 }));
      }
    }
    if (features.has("gems")) parts.push(k.ball("HammerGem", [0, 1.46, 0.15], 0.045, "neon", p.glow, { extra: true }));
    return parts;
  }

  if (spear) {
    parts.push(k.caps("Shaft", [0, 0.02, 0], [0, 1.55, 0], 0.04, "wood", p.wood, { blend: 0.02 }));
    parts.push(k.ring("ShaftWrap", [0, 1.35, 0], 0.055, 0.035, [Math.PI / 2, 0, 0], "fabric", p.accent, { extra: true }));
    parts.push(k.cone("SpearTip", [0, 1.55, 0], [0, 1.95, 0], 0.1, 0.05, "metal", shade(p.metal, 1.1), { blend: 0.02 }));
    if (hasAny(words, ["trident"])) {
      parts.push(...k.mirror([k.cone("TridentProng", [0.08, 1.6, 0], [0.14, 1.95, 0], 0.035, 0.1, "metal", p.metal, { blend: 0.02 })]));
      parts.push(k.box("TridentBar", [0, 1.62, 0], [0.14, 0.025, 0.03], 0.01, "metal", p.metal, { extra: true }));
    }
    if (features.has("gems")) parts.push(k.ball("SpearGem", [0, 1.56, 0.06], 0.035, "neon", p.glow, { extra: true }));
    return parts;
  }

  if (scythe) {
    parts.push(k.caps("Shaft", [0, 0.02, 0], [0, 1.62, 0], 0.045, "wood", p.wood, { blend: 0.02 }));
    parts.push(k.box("BladeRoot", [0.02, 1.58, 0], [0.2, 0.05, 0.035], 0.02, "metal", p.metal, { blend: 0.02 }));
    parts.push(k.ell("Blade", [0.38, 1.44, 0], [0.3, 0.07, 0.02], [0, 0, -0.7], "metal", shade(p.metal, 1.12), { blend: 0.03 }));
    parts.push(k.cone("BladeTip", [0.55, 1.22, 0], [0.62, 1.1, 0], 0.045, 0.08, "metal", shade(p.metal, 1.15), { blend: 0.01 }));
    parts.push(k.ring("ScytheBand", [0, 0.45, 0], 0.055, 0.03, [Math.PI / 2, 0, 0], "fabric", p.dark, { extra: true }));
    return parts;
  }

  // Sword family is the default: straight, curved katana or short dagger.
  const bladeLen = dagger ? 0.72 : katana ? 1.28 : 1.25;
  const bladeHalf = dagger ? 0.05 : 0.065;
  parts.push(k.ball("Pommel", [0, 0.06, 0], 0.06, "gold", hsl(45, 0.62, 0.5), { blend: 0.01 }));
  parts.push(k.caps("Grip", [0, 0.09, 0], [0, 0.36, 0], 0.042, "fabric", p.dark, { blend: 0.02 }));
  if (katana) {
    parts.push(k.ring("Guard", [0, 0.4, 0], 0.1, 0.028, undefined, "metal", shade(p.dark, 1.2), { blend: 0.01 }));
    parts.push(k.ring("GripWrap1", [0, 0.18, 0], 0.047, 0.012, [Math.PI / 2, 0, 0], "fabric", p.accent, { extra: true }));
    parts.push(k.ring("GripWrap2", [0, 0.27, 0], 0.047, 0.012, [Math.PI / 2, 0, 0], "fabric", p.accent, { extra: true }));
    for (let i = 0; i < 4; i += 1) {
      const y = 0.44 + i * (bladeLen / 4);
      parts.push(k.box(`Blade${i}`, [i * 0.012, y + bladeLen / 8, 0], [bladeHalf, bladeLen / 8 + 0.01, 0.016], 0.008, "metal", shade(p.metal, 1.04), { blend: 0.02 }));
    }
    parts.push(k.cone("BladeTip", [0.05, 0.4 + bladeLen, 0], [0.09, 0.4 + bladeLen + 0.18, 0], bladeHalf, 0.08, "metal", shade(p.metal, 1.1), { blend: 0.01 }));
  } else {
    parts.push(k.box("Guard", [0, 0.4, 0], [0.22, 0.032, 0.055], 0.02, "gold", hsl(45, 0.6, 0.5), { blend: 0.01 }));
    parts.push(...k.mirror([k.cone("GuardTip", [0.2, 0.4, 0], [0.28, 0.4, 0], 0.032, 0.1, "gold", hsl(45, 0.6, 0.52), { extra: true })]));
    parts.push(k.box("Blade", [0, 0.42 + bladeLen / 2, 0], [bladeHalf, bladeLen / 2, 0.018], 0.012, "metal", shade(p.metal, 1.06), { blend: 0.02 }));
    parts.push(k.box("Fuller", [0, 0.42 + bladeLen / 2, 0], [bladeHalf * 0.28, bladeLen / 2 - 0.04, 0.024], 0.006, "metal", shade(p.metal, 0.86), { extra: true }));
    parts.push(k.cone("BladeTip", [0, 0.42 + bladeLen, 0], [0, 0.42 + bladeLen + (dagger ? 0.1 : 0.2), 0], bladeHalf, 0.06, "metal", shade(p.metal, 1.1), { blend: 0.01 }));
  }
  if (features.has("gems")) {
    parts.push(k.ball("GuardGem", [0, 0.4, dagger ? 0.05 : 0.06], dagger ? 0.035 : 0.05, "neon", gemColour(d.text, p.glow), { blend: 0.01 }));
  }
  if (features.has("fire") || text.includes("flaming")) {
    parts.push(k.ell("BladeGlow", [0, 0.42 + bladeLen / 2, 0], [bladeHalf * 1.4, bladeLen / 2, 0.03], undefined, "neon", p.glow, { blend: 0.03, extra: true }));
  }
  return parts;
}

/* ------------------------------------------------------------------ */
/* Vehicles.                                                           */
/* ------------------------------------------------------------------ */

function buildVehicle(d: DesignContext): PlanPart[] {
  const { k, p, words, features } = d;
  const boat = hasAny(words, ["boat", "ship", "sailboat", "canoe", "raft", "yacht", "galleon", "ferry", "submarine", "ark", "dinghy"]);
  const plane = hasAny(words, ["plane", "airplane", "aircraft", "jet", "glider", "helicopter", "blimp"]);
  const rocket = hasAny(words, ["rocket", "missile", "spaceship", "spacecraft", "ufo", "shuttle"]);
  const tank = hasAny(words, ["tank", "apc"]);
  const bike = hasAny(words, ["bike", "bicycle", "motorcycle", "scooter"]);
  const train = hasAny(words, ["train", "locomotive", "tram"]);
  const parts: PlanPart[] = [];

  if (boat) {
    parts.push(k.ell("Hull", [0, 0.3, 0], [0.55, 0.28, 1.05], undefined, "wood", p.primary, { blend: 0.08, noise: 0.005 }));
    parts.push(k.cone("Bow", [0, 0.3, 0.95], [0, 0.32, 1.45], 0.34, 0.08, "wood", shade(p.primary, 1.04), { blend: 0.05 }));
    parts.push(k.box("Deck", [0, 0.56, 0], [0.5, 0.05, 0.95], 0.02, "wood", shade(p.wood, 1.25), { blend: 0.03 }));
    parts.push(k.box("Stripe", [0, 0.35, 0], [0.56, 0.05, 0.98], 0.02, "fabric", p.accent, { extra: true }));
    if (hasAny(words, ["submarine"])) {
      parts.push(k.caps("Tower", [0, 0.62, 0.05], [0, 0.82, 0.05], 0.18, "metal", p.metal, { blend: 0.04 }));
      parts.push(k.ring("Porthole", [0, 0.78, 0.23], 0.08, 0.025, [Math.PI / 2, 0, 0], "neon", p.glow, { extra: true }));
      parts.push(k.cone("Periscope", [0, 0.9, 0.05], [0, 1.12, 0.05], 0.03, 0.8, "metal", p.metal, { extra: true }));
    } else {
      parts.push(k.box("Cabin", [0, 0.72, -0.22], [0.34, 0.18, 0.34], 0.05, "wood", shade(p.wood, 1.1), { blend: 0.03 }));
      parts.push(k.box("CabinRoof", [0, 0.92, -0.22], [0.4, 0.04, 0.4], 0.02, "fabric", p.accent, { blend: 0.02 }));
      parts.push(...k.mirror([k.box("Window", [0.34, 0.78, -0.22], [0.02, 0.07, 0.1], 0.01, "glass", [0.78, 0.9, 0.95], { extra: true })]));
    }
    if (features.has("sail") || hasAny(words, ["sailboat", "ship", "galleon"])) {
      parts.push(k.caps("Mast", [0, 0.58, 0.05], [0, 1.9, 0.05], 0.035, "wood", p.wood, { blend: 0.02 }));
      parts.push(k.box("Sail", [0, 1.3, 0.05], [0.02, 0.46, 0.42], 0.005, "fabric", p.light, { blend: 0.02, noise: 0.004 }));
      parts.push(k.box("Sail2", [0, 1.72, 0.05], [0.02, 0.16, 0.26], 0.005, "fabric", shade(p.light, 0.96), { extra: true }));
      parts.push(k.box("Flag", [0, 2.0, 0.2], [0.015, 0.07, 0.12], 0.004, "fabric", p.accent, { extra: true }));
    }
    return parts;
  }

  if (plane) {
    parts.push(k.caps("Fuselage", [0, 0.7, -0.75], [0, 0.7, 0.75], 0.2, "metal", p.primary, { blend: 0.06 }));
    parts.push(k.cone("Nose", [0, 0.7, 0.75], [0, 0.7, 1.15], 0.2, 0.15, "metal", shade(p.primary, 1.05), { blend: 0.04 }));
    parts.push(...k.mirror([k.box("Wing", [0.65, 0.72, 0.02], [0.62, 0.035, 0.22], 0.03, "metal", p.secondary, { blend: 0.02 })]));
    parts.push(...k.mirror([k.box("Tail", [0.32, 0.72, -0.78], [0.3, 0.025, 0.14], 0.02, "metal", p.secondary, { blend: 0.02, extra: true })]));
    parts.push(k.box("Fin", [0, 0.9, -0.82], [0.025, 0.18, 0.15], 0.02, "metal", p.primary, { blend: 0.02 }));
    parts.push(k.ell("Cockpit", [0, 0.84, 0.4], [0.16, 0.11, 0.26], undefined, "glass", [0.72, 0.86, 0.95], { blend: 0.03 }));
    if (hasAny(words, ["helicopter"])) {
      parts.push(k.caps("Rotor", [0, 1.18, 0.05], [0, 1.24, 0.05], 0.04, "metal", p.metal));
      parts.push(...k.mirror([k.box("RotorBlade", [0.65, 1.24, 0.05], [0.62, 0.015, 0.06], 0.01, "metal", p.dark, { extra: true })]));
    } else if (features.has("propeller")) {
      parts.push(k.ball("PropHub", [0, 0.7, 1.14], 0.08, "metal", p.metal));
      parts.push(k.box("Prop", [0, 0.7, 1.15], [0.42, 0.05, 0.02], 0.01, "metal", p.dark, { extra: true }));
      parts.push(k.box("Prop2", [0, 0.7, 1.15], [0.05, 0.42, 0.02], 0.01, "metal", p.dark, { extra: true }));
    }
    if (features.has("wheels")) {
      parts.push(...k.mirror([k.cone("Wheel", [0.1, 0.18, 0.3], [0.34, 0.18, 0.3], 0.15, 1, "plastic", p.dark, { blend: 0.02 })]));
    }
    return parts;
  }

  if (rocket) {
    parts.push(k.cone("Body", [0, 0.18, 0], [0, 1.5, 0], 0.3, 0.55, "metal", p.light, { blend: 0.04 }));
    parts.push(k.cone("Nose", [0, 1.5, 0], [0, 2.0, 0], 0.3 * 0.55, 0.06, "metal", p.primary, { blend: 0.03 }));
    parts.push(k.ring("Band", [0, 1.12, 0], 0.265, 0.03, undefined, "metal", p.accent, { extra: true }));
    parts.push(...k.mirror([k.box("Fin", [0.28, 0.34, -0.1], [0.22, 0.22, 0.04], 0.02, [0, 0, 0.3], "metal", p.primary, { blend: 0.02 })]));
    parts.push(k.box("FinBack", [0, 0.34, -0.3], [0.04, 0.22, 0.2], 0.02, "metal", p.primary, { blend: 0.02, extra: true }));
    parts.push(k.ball("Window", [0, 1.22, 0.21], 0.09, "glass", [0.7, 0.86, 0.96], { blend: 0.02 }));
    parts.push(k.cone("Nozzle", [0, 0.18, 0], [0, -0.04, 0], 0.2, 0.25, "metal", shade(p.dark, 1.2), { blend: 0.02 }));
    if (features.has("fire") || true) {
      parts.push(k.cone("Exhaust", [0, -0.02, 0], [0, -0.34, 0], 0.16, 0.05, "neon", p.glow, { blend: 0.02, extra: true }));
    }
    return parts;
  }

  if (tank) {
    parts.push(k.box("Hull", [0, 0.35, 0], [0.6, 0.22, 0.95], 0.06, "metal", p.primary, { blend: 0.03 }));
    parts.push(...k.mirror([k.box("Track", [0.58, 0.26, 0], [0.16, 0.2, 1.0], 0.06, "plastic", p.dark, { blend: 0.03 })]));
    for (let i = 0; i < 4; i += 1) {
      parts.push(...k.mirror([k.cone(`Wheel${i}`, [0.66, 0.2, -0.66 + i * 0.44], [0.78, 0.2, -0.66 + i * 0.44], 0.13, 1, "metal", p.metal, { extra: true })]));
    }
    parts.push(k.ell("Turret", [0, 0.72, -0.08], [0.32, 0.2, 0.36], undefined, "metal", shade(p.primary, 1.05), { blend: 0.04 }));
    parts.push(k.cone("Barrel", [0, 0.76, 0.2], [0, 0.76, 1.12], 0.07, 0.7, "metal", p.metal, { blend: 0.02 }));
    parts.push(k.ring("Hatch", [0, 0.92, -0.12], 0.12, 0.03, undefined, "metal", p.accent, { extra: true }));
    parts.push(k.box("Antenna", [0.2, 0.95, -0.2], [0.01, 0.2, 0.01], 0.004, "metal", p.dark, { extra: true }));
    return parts;
  }

  if (bike) {
    parts.push(k.ring("WheelFront", [0, 0.32, 0.62], 0.26, 0.055, [0, Math.PI / 2, 0], "plastic", p.dark, { blend: 0.02 }));
    parts.push(k.ring("WheelBack", [0, 0.32, -0.62], 0.26, 0.055, [0, Math.PI / 2, 0], "plastic", p.dark, { blend: 0.02 }));
    parts.push(k.cone("WheelHubF", [0, 0.32, 0.62], [0.07, 0.32, 0.62], 0.1, 0.9, "metal", p.metal, { blend: 0.02, extra: true }));
    parts.push(k.cone("WheelHubB", [0, 0.32, -0.62], [0.07, 0.32, -0.62], 0.1, 0.9, "metal", p.metal, { blend: 0.02, extra: true }));
    parts.push(k.caps("Frame", [0, 0.34, -0.55], [0, 0.62, 0.12], 0.04, "metal", p.primary, { blend: 0.02 }));
    parts.push(k.caps("FrameFront", [0, 0.62, 0.12], [0, 0.72, 0.5], 0.035, "metal", p.primary, { blend: 0.02 }));
    parts.push(k.box("Seat", [0, 0.7, -0.28], [0.11, 0.05, 0.22], 0.03, "fabric", p.dark, { blend: 0.02 }));
    parts.push(k.caps("Handlebar", [-0.22, 0.86, 0.5], [0.22, 0.86, 0.5], 0.025, "metal", p.metal, { blend: 0.01 }));
    parts.push(k.ell("Tank", [0, 0.62, 0.02], [0.09, 0.08, 0.16], undefined, "metal", p.accent, { blend: 0.02, extra: true }));
    return parts;
  }

  if (train) {
    parts.push(k.box("Boiler", [0, 0.52, 0.15], [0.3, 0.26, 0.7], 0.1, "metal", p.primary, { blend: 0.03 }));
    parts.push(k.cone("BoilerFront", [0, 0.52, 0.82], [0, 0.52, 1.02], 0.26, 0.9, "metal", shade(p.primary, 1.04), { blend: 0.03 }));
    parts.push(k.box("Cab", [0, 0.78, -0.56], [0.36, 0.34, 0.34], 0.05, "metal", p.secondary, { blend: 0.03 }));
    parts.push(k.box("CabRoof", [0, 1.12, -0.56], [0.42, 0.04, 0.4], 0.02, "metal", p.dark, { blend: 0.02 }));
    parts.push(k.cone("Chimney", [0, 0.78, 0.62], [0, 1.12, 0.62], 0.11, 0.6, "metal", p.dark, { blend: 0.02 }));
    parts.push(k.ring("ChimneyTop", [0, 1.12, 0.62], 0.13, 0.035, undefined, "metal", p.dark, { extra: true }));
    parts.push(k.cone("Headlight", [0, 0.7, 1.0], [0, 0.7, 1.08], 0.09, 0.6, "neon", p.glow, { blend: 0.02 }));
    parts.push(k.box("Cowcatcher", [0, 0.2, 1.02], [0.3, 0.14, 0.08], 0.02, "metal", p.metal, { blend: 0.02 }));
    for (let i = 0; i < 3; i += 1) {
      parts.push(...k.mirror([k.cone(`Wheel${i}`, [0.3, 0.2, 0.5 - i * 0.42], [0.4, 0.2, 0.5 - i * 0.42], 0.16, 1, "metal", p.dark, { extra: true })]));
    }
    return parts;
  }

  // Cars, karts, trucks and buses share one body plan.
  const bus = hasAny(words, ["bus", "van", "truck", "lorry"]);
  const kart = hasAny(words, ["kart", "go-kart", "gokart", "racer"]);
  const length = bus ? 1.35 : 1.02;
  const bodyH = bus ? 0.5 : kart ? 0.16 : 0.24;
  const bodyY = bus ? 0.58 : kart ? 0.34 : 0.42;
  parts.push(k.box("Chassis", [0, bodyY - 0.12, 0], [0.5, 0.1, length], 0.04, "metal", p.dark, { blend: 0.03 }));
  parts.push(k.box("Body", [0, bodyY, 0], [0.54, bodyH, length], 0.12, "metal", p.primary, { blend: 0.05 }));
  if (bus) {
    parts.push(k.box("Cabin", [0, bodyY + bodyH + 0.18, -0.1], [0.5, 0.34, length * 0.8], 0.1, "metal", shade(p.primary, 1.04), { blend: 0.04 }));
    parts.push(k.box("Roof", [0, bodyY + bodyH + 0.54, -0.1], [0.5, 0.04, length * 0.8], 0.02, "metal", p.light, { blend: 0.02 }));
    for (let i = 0; i < 4; i += 1) {
      parts.push(...k.mirror([k.box(`Window${i}`, [0.51, bodyY + bodyH + 0.24, -0.75 + i * 0.5], [0.015, 0.16, 0.18], 0.01, "glass", [0.72, 0.86, 0.95], { extra: true })]));
    }
    parts.push(k.box("Windshield", [0, bodyY + bodyH + 0.24, length * 0.86], [0.42, 0.18, 0.02], 0.01, "glass", [0.72, 0.86, 0.95], { blend: 0.02 }));
  } else if (kart) {
    parts.push(k.box("Seat", [0, bodyY + 0.16, -0.2], [0.2, 0.16, 0.2], 0.05, "fabric", p.dark, { blend: 0.02 }));
    parts.push(k.ring("SteeringWheel", [0, bodyY + 0.3, 0.32], 0.13, 0.028, [0.5, 0, 0], "plastic", p.dark, { blend: 0.01 }));
    parts.push(k.caps("Column", [0, bodyY + 0.28, 0.32], [0, bodyY + 0.1, 0.24], 0.025, "metal", p.metal, { extra: true }));
    parts.push(k.ring("RollBar", [0, bodyY + 0.34, -0.3], 0.28, 0.035, [0, 0, 0], "metal", p.accent, { blend: 0.02, extra: true }));
    parts.push(k.box("Spoiler", [0, bodyY + 0.18, -0.92], [0.34, 0.03, 0.1], 0.01, "metal", p.accent, { blend: 0.01, extra: true }));
  } else {
    parts.push(k.box("Cabin", [0, bodyY + bodyH * 0.62, -0.06], [0.4, 0.28, 0.48], 0.1, "metal", p.secondary, { blend: 0.06 }));
    parts.push(k.box("Roof", [0, bodyY + bodyH * 0.62 + 0.26, -0.06], [0.36, 0.04, 0.42], 0.02, "metal", shade(p.primary, 1.06), { blend: 0.02 }));
    parts.push(k.box("Windshield", [0, bodyY + bodyH * 0.64, 0.42], [0.32, 0.16, 0.02], 0.01, "glass", [0.7, 0.86, 0.95], { blend: 0.02 }));
    parts.push(...k.mirror([k.box("SideWindow", [0.39, bodyY + bodyH * 0.7, -0.06], [0.015, 0.12, 0.24], 0.01, "glass", [0.7, 0.86, 0.95], { extra: true })]));
    parts.push(k.box("Hood", [0, bodyY + bodyH * 0.4, 0.7], [0.48, 0.1, 0.28], 0.06, "metal", shade(p.primary, 1.04), { blend: 0.03 }));
    if (hasAny(words, ["spoiler"])) parts.push(k.box("Spoiler", [0, bodyY + 0.36, -0.92], [0.48, 0.03, 0.12], 0.01, "metal", p.accent, { blend: 0.01, extra: true }));
  }
  const wheelZ = bus ? [0.82, -0.82] : [0.62, -0.62];
  for (const z of wheelZ) {
    parts.push(...k.mirror([
      k.cone(`Wheel`, [0.42, 0.22, z], [0.58, 0.22, z], bus ? 0.24 : 0.21, 1, "plastic", p.dark, { blend: 0.02 }),
      k.cone(`Hub`, [0.56, 0.22, z], [0.6, 0.22, z], bus ? 0.12 : 0.1, 0.9, "metal", p.metal, { extra: true }),
    ]));
  }
  parts.push(...k.mirror([k.ball("Headlight", [0.34, bodyY + 0.04, length + 0.01], 0.07, "neon", p.glow, { extra: true })]));
  parts.push(...k.mirror([k.box("Taillight", [0.34, bodyY + 0.04, -length - 0.01], [0.055, 0.05, 0.01], 0.005, "neon", hsl(0, 0.7, 0.5), { extra: true })]));
  parts.push(k.box("Bumper", [0, bodyY - 0.1, length + 0.02], [0.5, 0.06, 0.06], 0.02, "metal", p.dark, { extra: true }));
  return parts;
}

/* ------------------------------------------------------------------ */
/* Buildings.                                                          */
/* ------------------------------------------------------------------ */

function buildBuilding(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const tower = hasAny(words, ["tower", "castle", "keep", "fortress", "palace", "lighthouse", "windmill", "clocktower"]);
  const shrine = hasAny(words, ["shrine", "temple", "church", "chapel", "altar", "pagoda"]);
  const shop = hasAny(words, ["shop", "store", "tavern", "inn", "bakery", "market", "stall", "cafe"]);
  const barn = hasAny(words, ["barn", "shed", "garage", "warehouse"]);
  const well = hasAny(words, ["well", "fountain", "pond"]);
  const bridge = hasAny(words, ["bridge"]);
  const lighthouse = hasAny(words, ["lighthouse"]);
  const windmill = hasAny(words, ["windmill"]);
  const mushroom = features.has("mushroom") || hasAny(words, ["mushroom"]);
  const parts: PlanPart[] = [];
  const stone = /\b(stone|granite|marble|brick|cobble|ruin|ruined|ancient)\b/.test(d.text);
  const wallMat: SculptMaterial = stone || shrine || tower ? "stone" : "wood";
  const wall = stone || shrine || tower ? p.stone : p.wood;
  const roofMat: SculptMaterial = /\b(thatch|straw|mossy|moss)\b/.test(d.text) ? "fur" : "wood";
  // "A wooden house with a red roof" is a wooden house with a red roof, not a red house.
  const roofWord = d.text.match(/\b(red|blue|green|gold|yellow|purple|pink|orange|black|white|teal|cyan)\s+(?:roof|rooftop|tiles?)\b/)?.[1];
  const roofTheme = roofWord ? PALETTES[COLOR_WORDS[roofWord] ?? ""] : undefined;
  const roofColor = mushroom ? p.primary : roofTheme ? roofTheme.primary : shade(p.dark, 1.5);

  if (well) {
    const fountain = hasAny(words, ["fountain"]);
    parts.push(k.ring("Basin", [0, 0.28, 0], 0.55, 0.14, undefined, "stone", p.stone, { blend: 0.03, noise: 0.004 }));
    parts.push(k.cone("BasinBase", [0, 0.02, 0], [0, 0.26, 0], 0.62, 0.92, "stone", shade(p.stone, 0.96), { blend: 0.03 }));
    parts.push(k.cone("Water", [0, 0.3, 0], [0, 0.34, 0], 0.46, 1, "water", hsl(202, 0.62, 0.55), { blend: 0.02, extra: true }));
    if (fountain) {
      parts.push(k.cone("Column", [0, 0.32, 0], [0, 0.86, 0], 0.13, 0.7, "stone", p.stone, { blend: 0.03 }));
      parts.push(k.ring("UpperBowl", [0, 0.88, 0], 0.3, 0.06, undefined, "stone", shade(p.stone, 1.04), { blend: 0.02 }));
      parts.push(k.cone("Spout", [0, 0.9, 0], [0, 1.06, 0], 0.08, 0.5, "stone", p.stone, { blend: 0.02 }));
      parts.push(k.ball("WaterGlow", [0, 1.1, 0], 0.05, "neon", p.glow, { extra: true }));
    } else {
      parts.push(...k.mirror([k.box("Post", [0.45, 0.72, 0], [0.06, 0.42, 0.06], 0.02, "wood", p.wood, { blend: 0.02 })]));
      parts.push(k.box("WellRoof", [0, 1.18, 0], [0.62, 0.05, 0.4], 0.02, "wood", roofColor, { blend: 0.02 }));
      parts.push(k.caps("Rope", [0, 1.05, 0], [0, 0.72, 0], 0.015, "fabric", p.light, { extra: true }));
      parts.push(k.ring("Bucket", [0, 0.64, 0], 0.08, 0.035, undefined, "wood", p.wood, { extra: true }));
    }
    return parts;
  }

  if (bridge) {
    parts.push(k.box("Deck", [0, 0.42, 0], [0.72, 0.06, 1.5], 0.02, "wood", p.wood, { blend: 0.02 }));
    for (let i = 0; i < 5; i += 1) {
      parts.push(k.box(`Plank${i}`, [-0.68 + i * 0.34, 0.49, 0], [0.15, 0.012, 1.48], 0.004, "wood", shade(p.wood, i % 2 ? 1.06 : 0.96), { extra: true }));
    }
    parts.push(...k.mirror([
      k.ring("Arch", [0.55, 0.1, 0], 0.62, 0.12, [0, 0, 0], "stone", p.stone, { blend: 0.03 }),
      k.box("RailTop", [0.68, 0.92, 0], [0.035, 0.035, 1.4], 0.01, "wood", p.wood, { blend: 0.01 }),
    ]));
    for (let i = 0; i < 5; i += 1) parts.push(...k.mirror([k.box(`RailPost${i}`, [0.68, 0.7, -1.2 + i * 0.6], [0.04, 0.24, 0.04], 0.01, "wood", p.wood, { extra: true })]));
    return parts;
  }

  if (tower) {
    const h = lighthouse ? 3.0 : 2.4;
    parts.push(k.cone("TowerBody", [0, 0.0, 0], [0, h, 0], 0.62 * (lighthouse ? 1 : d.wide), lighthouse ? 0.62 : 0.82, wallMat, wall, { blend: 0.06, noise: stone ? 0.006 : 0.003 }));
    if (lighthouse) {
      parts.push(k.cone("LanternRoom", [0, h, 0], [0, h + 0.34, 0], 0.34, 0.9, "glass", [0.82, 0.92, 0.96], { blend: 0.02 }));
      parts.push(k.ball("Lamp", [0, h + 0.18, 0], 0.16, "neon", p.glow, { blend: 0.02 }));
      parts.push(k.cone("Roof", [0, h + 0.34, 0], [0, h + 0.7, 0], 0.4, 0.05, "metal", p.dark, { blend: 0.02 }));
      parts.push(k.ring("Gallery", [0, h + 0.02, 0], 0.4, 0.04, undefined, "metal", p.dark, { extra: true }));
    } else {
      parts.push(k.cone("Roof", [0, h, 0], [0, h + 0.72, 0], 0.72, 0.03, roofMat, roofColor, { blend: 0.03, noise: roofMat === "fur" ? 0.01 : 0 }));
      parts.push(k.ring("RoofTrim", [0, h + 0.02, 0], 0.66, 0.04, undefined, "wood", shade(roofColor, 0.8), { extra: true }));
      for (let i = 0; i < 6; i += 1) {
        const a = (i / 6) * Math.PI * 2;
        if (i % 2 === 0) parts.push(k.box(`Battlement${i}`, [Math.cos(a) * 0.66, h + 0.06, Math.sin(a) * 0.66], [0.12, 0.1, 0.12], 0.02, wallMat, wall, { extra: true }));
      }
    }
    parts.push(...k.mirror([k.box("TowerWindow", [0.3, h * 0.58, 0.46], [0.1, 0.18, 0.03], 0.02, "glass", [0.72, 0.86, 0.95], { extra: true })]));
    parts.push(k.box("Door", [0, 0.28, 0.48], [0.2, 0.28, 0.05], 0.02, "wood", p.wood, { blend: 0.02 }));
    parts.push(k.ball("DoorHandle", [0.12, 0.28, 0.54], 0.03, "metal", p.metal, { extra: true }));
    if (windmill) {
      parts.push(k.ball("Hub", [0, h * 0.72, 0.6], 0.09, "metal", p.dark, { blend: 0.02 }));
      for (let i = 0; i < 4; i += 1) {
        parts.push(k.box(`Blade${i}`, [0, h * 0.72, 0.66], [0.06, 0.52, 0.02], 0.01, [0, 0, (i * Math.PI) / 4], "fabric", p.light, { extra: false, blend: 0.01 }));
      }
    }
    return parts;
  }

  // A gabled building with a door, windows and a roof.
  const wide = 0.86 * d.wide;
  const deep = 0.64;
  const wallH = barn ? 1.0 : 1.15;
  const wallY = wallH / 2 + 0.12;
  parts.push(k.box("Foundation", [0, 0.06, 0], [wide + 0.1, 0.08, deep + 0.1], 0.03, "stone", shade(p.stone, 0.86), { blend: 0.02 }));
  parts.push(k.box("BackWall", [0, wallY, -deep], [wide, wallH / 2, 0.07], 0.02, wallMat, wall, { blend: 0.03, noise: stone ? 0.004 : 0.002 }));
  parts.push(...k.mirror([k.box("SideWall", [wide, wallY, 0], [0.07, wallH / 2, deep], 0.02, wallMat, wall, { blend: 0.03, noise: stone ? 0.004 : 0.002 })]));
  if (mushroom) {
    parts.push(k.box("FrontLeft", [-wide / 2, wallY, deep], [wide / 2, wallH / 2, 0.07], 0.02, wallMat, shade(wall, 0.98), { blend: 0.02 }));
    parts.push(k.box("FrontRight", [wide / 2, wallY, deep], [wide / 2, wallH / 2, 0.07], 0.02, wallMat, shade(wall, 0.98), { blend: 0.02 }));
  } else {
    parts.push(k.box("FrontLeft", [-0.45, wallY, deep], [wide - 0.45, wallH / 2, 0.07], 0.02, wallMat, shade(wall, 0.98), { blend: 0.02 }));
    parts.push(k.box("FrontRight", [0.45, wallY, deep], [wide - 0.45, wallH / 2, 0.07], 0.02, wallMat, shade(wall, 0.98), { blend: 0.02 }));
  }
  parts.push(k.box("Lintel", [0, wallY + wallH / 2 - 0.09, deep], [0.44, 0.1, 0.075], 0.02, wallMat, shade(wall, 1.04), { blend: 0.02 }));
  if (!mushroom) {
    parts.push(k.box("Door", [0, wallH * 0.43, deep + 0.08], [0.2, wallH * 0.43, 0.04], 0.02, "wood", hsl(28, 0.45, 0.32), { blend: 0.02 }));
    parts.push(...k.mirror([k.box("DoorPlank", [0.065, wallH * 0.43, deep + 0.125], [0.012, wallH * 0.4, 0.012], 0.003, "wood", hsl(31, 0.45, 0.42), { extra: true })]));
    parts.push(...k.mirror([k.box("DoorTrim", [0.235, wallH * 0.43, deep + 0.085], [0.035, wallH * 0.45, 0.04], 0.01, "wood", hsl(38, 0.48, 0.72), { extra: true })]));
    parts.push(k.box("DoorTrimTop", [0, wallH * 0.88, deep + 0.085], [0.27, 0.045, 0.04], 0.01, "wood", hsl(38, 0.48, 0.72), { extra: true }));
    parts.push(k.ball("DoorKnob", [0.13, wallH * 0.43, deep + 0.13], 0.03, "metal", p.metal, { extra: true }));
  }
  parts.push(...k.mirror([k.box("Step", [0, 0.08, deep + 0.14], [0.28, 0.04, 0.1], 0.015, "stone", shade(p.stone, 0.94), { extra: true })]));
  if (!mushroom) {
    parts.push(...k.mirror([
      k.box("WindowFrame", [0.64, 0.78, deep + 0.07], [0.18, 0.19, 0.045], 0.02, "wood", hsl(38, 0.42, 0.8), { blend: 0.01 }),
      k.box("WindowGlass", [0.64, 0.78, deep + 0.115], [0.14, 0.14, 0.02], 0.01, "glass", hsl(200, 0.7, 0.6), { blend: 0.01 }),
      k.box("WindowBarV", [0.64, 0.78, deep + 0.135], [0.012, 0.14, 0.01], 0.002, "wood", shade(p.wood, 0.8), { extra: true }),
      k.box("WindowBarH", [0.64, 0.78, deep + 0.135], [0.14, 0.012, 0.01], 0.002, "wood", shade(p.wood, 0.8), { extra: true }),
      k.box("WindowSill", [0.64, 0.58, deep + 0.11], [0.2, 0.03, 0.055], 0.008, "wood", hsl(38, 0.42, 0.8), { extra: true }),
    ]));
  }
  if (shop) {
    for (let i = 0; i < 5; i += 1) {
      parts.push(k.box(`Awning${i}`, [(-0.72 + i * 0.36) * d.wide, 0.78, deep + 0.2], [0.18, 0.02, 0.22], 0.01, [0.22, 0, 0], "fabric", i % 2 ? p.light : p.accent, { extra: true }));
    }
    parts.push(k.box("SignBoard", [0, 1.0, deep + 0.1], [0.34, 0.12, 0.03], 0.01, "wood", p.wood, { blend: 0.01 }));
    parts.push(k.ring("SignGlow", [0, 1.0, deep + 0.14], 0.06, 0.018, undefined, "neon", p.glow, { extra: true }));
  }
  if (barn) {
    parts.push(k.box("BigDoor", [0, 0.42, deep + 0.03], [0.5, 0.36, 0.03], 0.02, "wood", shade(p.wood, 0.9), { blend: 0.02 }));
    parts.push(k.box("DoorBrace", [0, 0.42, deep + 0.065], [0.5, 0.03, 0.01], 0.004, [0, 0, 0.7], "wood", p.light, { extra: true }));
  }
  parts.push(...k.mirror([k.box("Corner", [wide, wallY, deep], [0.1, wallH / 2, 0.1], 0.02, "wood", shade(p.wood, 0.82), { extra: true })]));
  parts.push(k.box("CornerBack", [wide, wallY, -deep], [0.1, wallH / 2, 0.1], 0.02, "wood", shade(p.wood, 0.82), { extra: true }));
  parts.push(k.box("CornerBackL", [-wide, wallY, -deep], [0.1, wallH / 2, 0.1], 0.02, "wood", shade(p.wood, 0.82), { extra: true }));

  if (mushroom) {
    const top = wallY + wallH / 2;
    // A narrow gill-stem under a wider cap: a full-width gill disc would tint the whole underside cream.
    parts.push(k.cone("MushroomStem", [0, top - 0.04, 0], [0, top + 0.14, 0], wide * 0.55, 0.9, "fur", hsl(36, 0.3, 0.6), { blend: 0.03 }));
    parts.push(k.ring("MushroomGills", [0, top + 0.06, 0], wide * 0.82, 0.035, undefined, "fur", hsl(36, 0.28, 0.58), { blend: 0.01, extra: true }));
    parts.push(k.ell("MushroomRoof", [0, top + 0.5, 0], [wide + 0.12, 0.44, deep + 0.12], undefined, "fur", roofColor, { blend: 0.1, noise: 0.005 }));
    parts.push(...k.mirror([
      k.ball("RoofSpot", [0.3, top + 0.72, 0.2], 0.085, "plastic", p.light, { extra: true }),
      k.ball("RoofSpotSide", [0.55, top + 0.58, -0.12], 0.065, "plastic", p.light, { extra: true }),
      k.ball("RoofSpotBack", [0.1, top + 0.52, -0.45], 0.055, "plastic", p.light, { extra: true }),
      k.ring("RoundWindow", [0.46, wallH * 0.62, deep + 0.08], 0.14, 0.032, [Math.PI / 2, 0, 0], "wood", hsl(38, 0.42, 0.8), { blend: 0.01 }),
      k.cone("RoundGlass", [0.46, wallH * 0.62, deep + 0.09], [0.46, wallH * 0.62, deep + 0.13], 0.1, 1, "glass", hsl(200, 0.7, 0.6), { blend: 0.01 }),
    ]));
    parts.push(k.ball("RoofSpotTop", [0, top + 0.84, 0], 0.09, "plastic", p.light, { extra: true }));
    parts.push(k.box("MushroomDoor", [0, wallH * 0.4, deep + 0.1], [0.2, wallH * 0.4, 0.03], 0.02, "wood", hsl(28, 0.45, 0.32), { blend: 0.02 }));
    parts.push(...k.mirror([k.box("MushroomDoorTrim", [0.235, wallH * 0.4, deep + 0.115], [0.035, wallH * 0.42, 0.025], 0.01, "wood", hsl(38, 0.42, 0.8), { extra: true })]));
    parts.push(k.box("MushroomDoorTop", [0, wallH * 0.82, deep + 0.115], [0.27, 0.04, 0.025], 0.01, "wood", hsl(38, 0.42, 0.8), { extra: true }));
    parts.push(k.ball("MushroomKnob", [0.13, wallH * 0.4, deep + 0.14], 0.03, "metal", p.metal, { extra: true }));
  } else {
    const top = wallY + wallH / 2;
    const pitch = 0.32;
    const rise = Math.sin(pitch) * (wide / 2 + 0.06);
    parts.push(k.box("RoofCore", [0, top + 0.1, 0], [wide * 0.96, 0.11, deep * 0.96], 0.01, wallMat, shade(wall, 0.9), { blend: 0.01 }));
    parts.push(k.box("RoofLeft", [-wide / 2, top + 0.2, 0], [wide / 2 + 0.06, 0.095, deep + 0.06], 0.01, [0, 0, pitch], roofMat, roofColor, { blend: 0.02, noise: roofMat === "fur" ? 0.008 : 0 }));
    parts.push(k.box("RoofRight", [wide / 2, top + 0.2, 0], [wide / 2 + 0.06, 0.095, deep + 0.06], 0.01, [0, 0, -pitch], roofMat, roofColor, { blend: 0.02, noise: roofMat === "fur" ? 0.008 : 0 }));
    parts.push(k.box("Ridge", [0, top + 0.2 + rise - 0.02, 0], [0.07, 0.07, deep + 0.08], 0.015, "wood", shade(roofColor, 0.82), { extra: true }));
    // Bargeboards run down the roof's cut front edges and hide the ragged DC boundary.
    parts.push(...k.mirror([
      k.box("BargeFront", [wide / 2, top + 0.2, deep + 0.09], [wide / 2 + 0.04, 0.06, 0.035], 0.005, [0, 0, -pitch], "wood", shade(roofColor, 0.76), { extra: true }),
      k.box("BargeBack", [wide / 2, top + 0.2, -deep - 0.09], [wide / 2 + 0.04, 0.06, 0.035], 0.005, [0, 0, -pitch], "wood", shade(roofColor, 0.76), { extra: true }),
    ]));
    for (let i = 0; i < 6; i += 1) {
      const t = i / 5;
      const halfW = wide * (0.96 - t * 0.78);
      const y = top + 0.04 + t * (rise + 0.14);
      // The gable is a shallow relief on the facade, so no thin surface is exposed to the grid.
      // Extending it to the ridge also hides the roof's cut front edge.
      parts.push(k.box(`GableFront${i}`, [0, y, deep + 0.06], [halfW, 0.06, 0.03], 0.003, wallMat, shade(wall, 1.02), { extra: false }));
      parts.push(k.box(`GableBack${i}`, [0, y, -deep - 0.06], [halfW, 0.06, 0.03], 0.003, wallMat, shade(wall, 1.02), { extra: false }));
    }
  }
  if (features.has("chimney") || /\b(chimney|smokestack)\b/.test(d.text)) {
    parts.push(k.box("Chimney", [wide * 0.55, wallY + wallH / 2 + 0.62, -deep * 0.4], [0.15, 0.32, 0.15], 0.02, "stone", shade(p.stone, 0.92), { blend: 0.02 }));
    parts.push(k.box("ChimneyCap", [wide * 0.55, wallY + wallH / 2 + 0.95, -deep * 0.4], [0.18, 0.03, 0.18], 0.01, "stone", p.stone, { extra: true }));
  }
  if (features.has("porch")) {
    parts.push(k.box("Porch", [0, 0.14, deep + 0.32], [wide * 0.8, 0.04, 0.22], 0.01, "wood", p.wood, { extra: true }));
    parts.push(...k.mirror([k.box("PorchPost", [wide * 0.7, 0.3, deep + 0.42], [0.045, 0.18, 0.045], 0.01, "wood", p.wood, { extra: true })]));
  }
  if (features.has("lantern") || /\b(lantern|light)\b/.test(d.text)) {
    parts.push(...k.mirror([
      k.box("LanternBracket", [0.28, 1.02, deep + 0.12], [0.1, 0.025, 0.025], 0.005, "metal", p.dark, { extra: true }),
      k.box("LanternBox", [0.36, 0.92, deep + 0.2], [0.06, 0.08, 0.06], 0.02, "neon", hsl(40, 0.9, 0.62), { extra: true }),
      k.box("LanternCap", [0.36, 1.01, deep + 0.2], [0.07, 0.02, 0.07], 0.008, "metal", p.dark, { extra: true }),
    ]));
  }
  if (shrine) {
    parts.push(...k.mirror([k.cone("Column", [0.62, 0.12, 0.62], [0.62, 0.9, 0.62], 0.09, 0.9, "stone", p.stone, { blend: 0.02 })]));
    parts.push(k.box("Altar", [0, 0.2, 0.1], [0.4, 0.16, 0.28], 0.03, "stone", shade(p.stone, 1.02), { blend: 0.02 }));
    parts.push(k.ring("AltarRing", [0, 0.36, 0.1], 0.13, 0.02, undefined, "gold", hsl(45, 0.6, 0.52), { extra: true }));
    parts.push(k.ball("AltarGem", [0, 0.42, 0.1], 0.065, "neon", p.glow, { extra: true }));
  }
  if (mushroom && features.has("lantern")) {
    parts.push(...k.mirror([k.ball("GlowShroom", [wide * 0.8, 0.18, deep * 0.9], 0.07, "neon", p.glow, { extra: true })]));
  }
  return parts;
}

/* ------------------------------------------------------------------ */
/* Food.                                                              */
/* ------------------------------------------------------------------ */

function buildFood(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const pizza = hasAny(words, ["pizza", "pie"]) && !hasAny(words, ["pie"]);
  const pie = hasAny(words, ["pie"]);
  const cake = hasAny(words, ["cake", "cupcake", "muffin"]);
  const donut = hasAny(words, ["donut", "doughnut", "bagel"]);
  const burger = hasAny(words, ["burger", "hamburger", "cheeseburger", "sandwich"]);
  const apple = hasAny(words, ["apple", "pumpkin", "orange", "peach", "tomato"]);
  const watermelon = hasAny(words, ["watermelon", "melon"]);
  const icecream = hasAny(words, ["icecream", "ice", "sundae", "gelato"]);
  const lolli = hasAny(words, ["lollipop", "candy", "sucker"]);
  const bread = hasAny(words, ["bread", "loaf", "toast"]);
  const cookie = hasAny(words, ["cookie", "biscuit", "cracker"]);
  const parts: PlanPart[] = [];

  if (pizza) {
    parts.push(k.cone("Dough", [0, 0.08, 0], [0, 0.2, 0], 0.86, 0.98, "food", hsl(38, 0.58, 0.62), { blend: 0.04 }));
    parts.push(k.ring("Crust", [0, 0.22, 0], 0.79, 0.11, undefined, "food", hsl(34, 0.6, 0.5), { blend: 0.03, noise: 0.006 }));
    parts.push(k.cone("Cheese", [0, 0.22, 0], [0, 0.235, 0], 0.74, 1, "food", hsl(44, 0.72, 0.62), { blend: 0.02 }));
    for (let i = 0; i < 7; i += 1) {
      const a = (i / 7) * Math.PI * 2 + 0.4;
      const r = i % 2 === 0 ? 0.32 : 0.55;
      parts.push(k.cone(`Pepperoni${i}`, [Math.cos(a) * r, 0.24, Math.sin(a) * r], [Math.cos(a) * r, 0.27, Math.sin(a) * r], 0.105, 1, "food", hsl(6, 0.62, 0.42), { blend: 0.01, extra: i > 3 }));
    }
    parts.push(k.ell("Basil", [0.15, 0.26, -0.1], [0.1, 0.015, 0.06], [0, 0.6, 0], "leaf", hsl(112, 0.5, 0.34), { extra: true }));
    return parts;
  }
  if (pie) {
    parts.push(k.cone("Dish", [0, 0.02, 0], [0, 0.26, 0], 0.7, 1.04, "metal", p.metal, { blend: 0.05 }));
    parts.push(k.cone("Filling", [0, 0.24, 0], [0, 0.3, 0], 0.66, 1, "food", hsl(20, 0.62, 0.45), { blend: 0.02 }));
    parts.push(k.ring("CrustRim", [0, 0.28, 0], 0.68, 0.09, undefined, "food", hsl(36, 0.62, 0.58), { blend: 0.03 }));
    for (let i = 0; i < 4; i += 1) parts.push(k.box(`Lattice${i}`, [0, 0.31, 0], [0.52, 0.012, 0.045], 0.005, [0, (i * Math.PI) / 4, 0], "food", hsl(38, 0.58, 0.66), { extra: true }));
    return parts;
  }
  if (cake) {
    const cupcake = hasAny(words, ["cupcake", "muffin"]);
    if (cupcake) {
      parts.push(k.cone("Wrapper", [0, 0.04, 0], [0, 0.42, 0], 0.26, 1.35, "fabric", p.secondary, { blend: 0.03 }));
      parts.push(k.ell("Sponge", [0, 0.5, 0], [0.36, 0.16, 0.36], undefined, "food", hsl(34, 0.5, 0.6), { blend: 0.03 }));
      parts.push(k.ell("Frosting", [0, 0.64, 0], [0.36, 0.16, 0.36], undefined, "food", p.accent, { blend: 0.05, noise: 0.004 }));
      parts.push(k.cone("Swirl", [0, 0.76, 0], [0, 0.9, 0], 0.16, 0.3, "food", shade(p.accent, 1.06), { blend: 0.03 }));
      parts.push(k.ball("Cherry", [0, 0.95, 0], 0.075, "plastic", hsl(352, 0.66, 0.45), { extra: true }));
    } else {
      parts.push(k.cone("BottomTier", [0, 0.02, 0], [0, 0.4, 0], 0.72, 0.94, "food", hsl(34, 0.5, 0.58), { blend: 0.04 }));
      parts.push(k.cone("Frosting", [0, 0.38, 0], [0, 0.46, 0], 0.74, 1, "food", p.secondary, { blend: 0.03, noise: 0.006 }));
      parts.push(k.cone("TopTier", [0, 0.44, 0], [0, 0.76, 0], 0.5, 0.96, "food", hsl(34, 0.5, 0.62), { blend: 0.04 }));
      parts.push(k.cone("TopFrosting", [0, 0.74, 0], [0, 0.8, 0], 0.52, 1, "food", shade(p.secondary, 1.04), { blend: 0.03 }));
      parts.push(k.ring("DripRing", [0, 0.5, 0], 0.56, 0.035, undefined, "food", p.accent, { extra: true }));
      if (features.has("candles") || hasAny(words, ["birthday"])) {
        for (let i = 0; i < 5; i += 1) {
          const a = (i / 5) * Math.PI * 2;
          parts.push(k.caps(`Candle${i}`, [Math.cos(a) * 0.28, 0.8, Math.sin(a) * 0.28], [Math.cos(a) * 0.28, 0.98, Math.sin(a) * 0.28], 0.025, "fabric", i % 2 ? p.accent : p.light, { extra: i > 2 }));
          parts.push(k.cone(`Flame${i}`, [Math.cos(a) * 0.28, 0.99, Math.sin(a) * 0.28], [Math.cos(a) * 0.28, 1.06, Math.sin(a) * 0.28], 0.025, 0.05, "neon", p.glow, { extra: true }));
        }
      }
      for (let i = 0; i < 4; i += 1) {
        const a = (i / 4) * Math.PI * 2 + 0.3;
        parts.push(k.ball(`Cherry${i}`, [Math.cos(a) * 0.56, 0.47, Math.sin(a) * 0.56], 0.055, "plastic", hsl(352, 0.66, 0.45), { extra: true }));
      }
    }
    return parts;
  }
  if (donut) {
    parts.push(k.ring("Dough", [0, 0.24, 0], 0.46, 0.22, undefined, "food", hsl(34, 0.55, 0.56), { blend: 0.05, noise: 0.006 }));
    parts.push(k.ring("Icing", [0, 0.38, 0], 0.47, 0.14, undefined, "food", p.accent, { blend: 0.04, noise: 0.006 }));
    for (let i = 0; i < 9; i += 1) {
      const a = (i / 9) * Math.PI * 2;
      parts.push(k.box(`Sprinkle${i}`, [Math.cos(a) * 0.45, 0.5, Math.sin(a) * 0.45], [0.035, 0.008, 0.012], 0.004, [0, a, 0.3], "food", i % 3 === 0 ? p.light : i % 3 === 1 ? p.secondary : hsl(150, 0.5, 0.5), { extra: true }));
    }
    return parts;
  }
  if (burger) {
    const sandwich = hasAny(words, ["sandwich", "sub", "baguette"]);
    if (sandwich) {
      parts.push(k.box("BottomBread", [0, 0.16, 0], [0.5, 0.08, 0.3], 0.06, "food", hsl(38, 0.55, 0.62), { blend: 0.03 }));
      parts.push(k.box("Cheese", [0.04, 0.27, 0], [0.42, 0.02, 0.26], 0.01, [0, 0, 0.05], "food", hsl(44, 0.75, 0.6), { extra: true }));
      parts.push(k.box("Lettuce", [0, 0.31, 0], [0.46, 0.03, 0.28], 0.02, "leaf", hsl(108, 0.5, 0.4), { blend: 0.02 }));
      parts.push(k.box("Meat", [0, 0.36, 0], [0.4, 0.03, 0.24], 0.02, "food", hsl(16, 0.45, 0.4), { blend: 0.02 }));
      parts.push(k.box("TopBread", [0, 0.48, 0], [0.5, 0.1, 0.3], 0.08, "food", hsl(38, 0.58, 0.66), { blend: 0.04 }));
    } else {
      parts.push(k.ell("BottomBun", [0, 0.2, 0], [0.5, 0.16, 0.46], undefined, "food", hsl(34, 0.58, 0.58), { blend: 0.04 }));
      parts.push(k.cone("Patty", [0, 0.34, 0], [0, 0.44, 0], 0.47, 1, "food", hsl(18, 0.48, 0.35), { blend: 0.03, noise: 0.005 }));
      parts.push(k.box("Cheese", [0, 0.47, 0], [0.44, 0.018, 0.4], 0.01, [0, 0.3, 0], "food", hsl(44, 0.8, 0.58), { blend: 0.01 }));
      parts.push(k.ring("Lettuce", [0, 0.5, 0], 0.4, 0.05, undefined, "leaf", hsl(106, 0.5, 0.42), { blend: 0.02, noise: 0.01 }));
      parts.push(k.cone("Tomato", [0, 0.52, 0], [0, 0.56, 0], 0.38, 1, "food", hsl(354, 0.6, 0.46), { extra: true }));
      parts.push(k.ell("TopBun", [0, 0.68, 0], [0.5, 0.24, 0.46], undefined, "food", hsl(34, 0.6, 0.64), { blend: 0.05, noise: 0.004 }));
      for (let i = 0; i < 5; i += 1) parts.push(k.ell(`Sesame${i}`, [Math.cos(i * 2.3) * 0.24, 0.84 + (i % 2) * 0.02, Math.sin(i * 2.3) * 0.2], [0.03, 0.012, 0.02], [0, i, 0], "food", p.light, { extra: true }));
    }
    return parts;
  }
  if (watermelon) {
    parts.push(k.ell("Rind", [0, 0.36, 0], [0.46, 0.36, 0.46], undefined, "leaf", hsl(130, 0.45, 0.34), { blend: 0.05, paint: "stripes", paintStrength: 0.24 }));
    parts.push(k.cone("CutFace", [0, 0.36, 0.2], [0, 0.36, 0.44], 0.4, 1, "food", hsl(352, 0.62, 0.55), { blend: 0.03 }));
    for (let i = 0; i < 5; i += 1) parts.push(k.ball(`Seed${i}`, [Math.cos(i * 1.7) * 0.22, 0.36 + Math.sin(i * 2.1) * 0.16, 0.46], 0.022, "plastic", p.dark, { extra: true }));
    return parts;
  }
  if (apple) {
    const pumpkin = hasAny(words, ["pumpkin"]);
    parts.push(k.ell("Body", [0, 0.34, 0], pumpkin ? [0.44, 0.3, 0.44] : [0.34, 0.32, 0.34], undefined, "food", pumpkin ? hsl(24, 0.7, 0.5) : hsl(0, 0.6, 0.48), { blend: 0.05, noise: pumpkin ? 0.008 : 0.003 }));
    if (pumpkin) {
      for (let i = 0; i < 5; i += 1) {
        const a = (i / 5) * Math.PI * 2;
        parts.push(k.ell(`Ridge${i}`, [Math.cos(a) * 0.24, 0.34, Math.sin(a) * 0.24], [0.12, 0.28, 0.12], [0, a, 0], "food", hsl(24, 0.68, 0.46), { extra: true }));
      }
      parts.push(k.cone("Stem", [0, 0.62, 0], [0, 0.76, 0], 0.055, 0.8, "leaf", hsl(86, 0.35, 0.3), { blend: 0.02 }));
    } else {
      parts.push(k.caps("Stem", [0, 0.62, 0], [0, 0.76, 0.02], 0.02, "leaf", hsl(80, 0.35, 0.3), { extra: true }));
      parts.push(k.ell("Leaf", [0.1, 0.7, 0.02], [0.1, 0.012, 0.05], [0, 0, 0.4], "leaf", hsl(110, 0.45, 0.35), { extra: true }));
    }
    return parts;
  }
  if (icecream) {
    parts.push(k.cone("Cone", [0, 0.02, 0], [0, 0.56, 0], 0.22, 0.15, "food", hsl(32, 0.5, 0.58), { blend: 0.02 }));
    parts.push(k.ring("ConeRim", [0, 0.54, 0], 0.2, 0.025, undefined, "food", hsl(32, 0.5, 0.48), { extra: true }));
    parts.push(k.ball("Scoop1", [0, 0.64, 0], 0.24, "food", p.secondary, { blend: 0.05 }));
    parts.push(k.ball("Scoop2", [0.04, 0.82, 0.02], 0.19, "food", p.accent, { blend: 0.05 }));
    parts.push(k.ball("Cherry", [0.04, 0.97, 0.02], 0.06, "plastic", hsl(352, 0.66, 0.46), { extra: true }));
    return parts;
  }
  if (lolli) {
    parts.push(k.caps("Stick", [0, 0.02, 0], [0, 0.56, 0], 0.025, "plastic", p.light, { blend: 0.01 }));
    parts.push(k.cone("Candy", [0, 0.58, 0], [0, 0.78, 0], 0.34, 1, "food", p.accent, { blend: 0.06 }));
    parts.push(k.ring("Swirl", [0, 0.78, 0], 0.2, 0.025, undefined, "food", p.light, { extra: true }));
    parts.push(k.ring("Swirl2", [0, 0.79, 0], 0.1, 0.02, undefined, "food", p.secondary, { extra: true }));
    return parts;
  }
  if (cookie) {
    parts.push(k.cone("Cookie", [0, 0.04, 0], [0, 0.16, 0], 0.4, 1, "food", hsl(32, 0.56, 0.54), { blend: 0.05, noise: 0.006 }));
    for (let i = 0; i < 7; i += 1) parts.push(k.ball(`Chip${i}`, [Math.cos(i * 2.1) * 0.24, 0.15 + (i % 2) * 0.015, Math.sin(i * 2.1) * 0.24], 0.035, "food", hsl(24, 0.45, 0.28), { extra: true }));
    return parts;
  }
  if (bread) {
    parts.push(k.ell("Loaf", [0, 0.3, 0], [0.56, 0.26, 0.28], undefined, "food", hsl(36, 0.56, 0.6), { blend: 0.06, noise: 0.004 }));
    for (let i = 0; i < 3; i += 1) parts.push(k.box(`Slash${i}`, [-0.24 + i * 0.24, 0.53, 0], [0.02, 0.02, 0.16], 0.005, [0, 0, 0.5], "food", shade(hsl(36, 0.56, 0.6), 0.86), { extra: true }));
    return parts;
  }
  // Candy and everything else: a wrapped sweet.
  parts.push(k.ell("Wrapper", [0, 0.34, 0], [0.3, 0.24, 0.3], undefined, "fabric", p.secondary, { blend: 0.05, noise: 0.006 }));
  parts.push(...k.mirror([k.cone("WrapperEnd", [0.28, 0.34, 0], [0.46, 0.34, 0], 0.16, 0.2, "fabric", p.accent, { blend: 0.02 })]));
  return parts;
}

/* ------------------------------------------------------------------ */
/* Nature, crystal and fire props.                                     */
/* ------------------------------------------------------------------ */

function buildTree(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const pine = hasAny(words, ["pine", "spruce", "fir", "cedar", "christmas"]);
  const palm = hasAny(words, ["palm", "coconut"]);
  const willow = hasAny(words, ["willow", "weeping"]);
  const cactus = hasAny(words, ["cactus", "succulent"]);
  const flower = hasAny(words, ["flower", "rose", "tulip", "daisy", "sunflower", "blossom"]);
  const bush = hasAny(words, ["bush", "shrub", "hedge"]);
  const coral = hasAny(words, ["coral", "seaweed", "kelp"]);
  const parts: PlanPart[] = [];

  if (flower) {
    parts.push(k.caps("Stem", [0, 0, 0], [0, 0.9, 0.02], 0.035, "leaf", p.leaf, { blend: 0.02 }));
    parts.push(...k.mirror([
      k.ell("Leaf", [0.16, 0.42, 0.02], [0.18, 0.015, 0.08], [0, 0, 0.4], "leaf", p.leaf, { blend: 0.02 }),
      k.ell("Leaf2", [-0.14, 0.6, 0.02], [0.14, 0.012, 0.06], [0, 0, -0.5], "leaf", shade(p.leaf, 1.1), { extra: true }),
    ]));
    const petals = 7;
    for (let i = 0; i < petals; i += 1) {
      const a = (i / petals) * Math.PI * 2;
      parts.push(k.ell(`Petal${i}`, [Math.cos(a) * 0.2, 1.0, Math.sin(a) * 0.2], [0.16, 0.07, 0.1], [0, -a, 0.15], "fabric", i % 2 ? p.primary : p.secondary, { blend: 0.04, extra: i > 4 }));
    }
    parts.push(k.ball("Center", [0, 1.02, 0], 0.12, "food", hsl(44, 0.78, 0.58), { blend: 0.03 }));
    return parts;
  }
  if (cactus) {
    parts.push(k.caps("Trunk", [0, 0.02, 0], [0, 1.35, 0], 0.16, "leaf", hsl(128, 0.42, 0.42), { blend: 0.08, noise: 0.006 }));
    parts.push(k.caps("ArmLeft", [0, 0.72, 0], [-0.28, 0.82, 0], 0.09, "leaf", hsl(128, 0.42, 0.4), { blend: 0.05 }));
    parts.push(k.caps("ArmLeftUp", [-0.28, 0.82, 0], [-0.28, 1.1, 0], 0.085, "leaf", hsl(128, 0.42, 0.42), { blend: 0.04 }));
    parts.push(k.caps("ArmRight", [0, 0.5, 0], [0.26, 0.6, 0], 0.08, "leaf", hsl(128, 0.42, 0.4), { blend: 0.05 }));
    for (let i = 0; i < 5; i += 1) parts.push(k.cone(`Spine${i}`, [0.14, 0.4 + i * 0.2, 0], [0.2, 0.42 + i * 0.2, 0], 0.012, 0.1, "bone", p.bone, { extra: true }));
    if (features.has("flowers")) parts.push(k.ball("Bloom", [0, 1.4, 0], 0.09, "fabric", p.accent, { extra: true }));
    return parts;
  }
  if (palm) {
    parts.push(k.caps("TrunkLow", [0, 0.02, 0], [0.1, 0.7, 0], 0.12, "wood", p.wood, { blend: 0.03, noise: 0.005 }));
    parts.push(k.caps("TrunkHigh", [0.1, 0.7, 0], [0.02, 1.4, 0], 0.1, "wood", shade(p.wood, 1.04), { blend: 0.03 }));
    for (let i = 0; i < 7; i += 1) {
      const a = (i / 7) * Math.PI * 2;
      parts.push(k.ell(`Frond${i}`, [Math.cos(a) * 0.34, 1.48 - (i % 2) * 0.06, Math.sin(a) * 0.34], [0.4, 0.03, 0.15], [0, -a, 0.2], "leaf", i % 2 ? p.leaf : shade(p.leaf, 1.12), { blend: 0.03, noise: 0.012 }));
    }
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2;
      parts.push(k.ball(`Coconut${i}`, [Math.cos(a) * 0.16, 1.34, Math.sin(a) * 0.16], 0.1, "wood", shade(p.wood, 0.9), { extra: true }));
    }
    return parts;
  }
  if (bush || coral) {
    const baseY = coral ? 0.1 : 0.24;
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2;
      parts.push(k.ell(`Bush${i}`, [Math.cos(a) * 0.2, baseY + (i % 2) * 0.12, Math.sin(a) * 0.2], [0.28, 0.22, 0.26], undefined, coral ? "fur" : "leaf", i % 2 ? p.leaf : shade(p.leaf, 1.12), { blend: 0.08, noise: 0.02 }));
    }
    if (coral) {
      for (let i = 0; i < 3; i += 1) parts.push(k.caps(`Branch${i}`, [0, 0.24, 0], [Math.cos(i * 2) * 0.32, 0.6 + i * 0.1, Math.sin(i * 2) * 0.32], 0.06, "fur", p.accent, { blend: 0.04, extra: true }));
    } else if (features.has("flowers")) {
      for (let i = 0; i < 4; i += 1) parts.push(k.ball(`Berry${i}`, [Math.cos(i * 1.7) * 0.2, baseY + 0.24, Math.sin(i * 1.7) * 0.2], 0.05, "fabric", p.accent, { extra: true }));
    }
    return parts;
  }

  // Trunk, roots and branches are shared; the canopy decides the silhouette.
  const trunkTop = pine ? 1.2 : willow ? 1.05 : 1.1;
  parts.push(k.cone("Trunk", [0, 0.02, 0], [0, trunkTop, 0], 0.19, pine ? 0.5 : 0.62, "wood", p.wood, { blend: 0.04, noise: 0.006, noiseScale: 3 }));
  if (!pine) {
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2;
      parts.push(k.caps(`Root${i}`, [0, 0.1, 0], [Math.cos(a) * 0.26, 0.03, Math.sin(a) * 0.26], 0.055, "wood", shade(p.wood, 0.9), { blend: 0.03, extra: true }));
    }
  }
  if (pine) {
    // Four crisp tiers, each with a visible lip, read as a pine at Roblox scale. A smooth
    // union would melt them into one green cone.
    for (let tier = 0; tier < 4; tier += 1) {
      const y = 0.84 + tier * 0.28;
      const r = 0.58 - tier * 0.1;
      parts.push(k.cone(`Needles${tier}`, [0, y, 0], [0, y + 0.52, 0], r, 0.05, "leaf", tier % 2 ? p.leaf : shade(p.leaf, 0.9), { blend: 0.006, noise: 0.03, noiseScale: 1.8, extra: tier > 2 }));
    }
  } else if (willow) {
    parts.push(k.ell("Canopy", [0, 1.34, 0], [0.5, 0.3, 0.5], undefined, "leaf", p.leaf, { blend: 0.1, noise: 0.02 }));
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(k.caps(`Frond${i}`, [Math.cos(a) * 0.34, 1.28, Math.sin(a) * 0.34], [Math.cos(a) * 0.44, 0.72, Math.sin(a) * 0.44], 0.045, "leaf", shade(p.leaf, 1.08), { blend: 0.03, extra: i > 5 }));
    }
  } else {
    const blobs = 5;
    for (let i = 0; i < blobs; i += 1) {
      const a = (i / blobs) * Math.PI * 2;
      const r = i === 0 ? 0 : 0.24;
      const y = 1.34 + (i % 2) * 0.16;
      parts.push(k.ell(`Canopy${i}`, [Math.cos(a) * r, y, Math.sin(a) * r], [0.34, 0.27, 0.34], undefined, "leaf", i % 2 ? p.leaf : shade(p.leaf, 1.1), { blend: 0.1, noise: 0.016, noiseScale: 2.2 }));
    }
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2 + 0.5;
      parts.push(k.caps(`Branch${i}`, [0, 0.8, 0], [Math.cos(a) * 0.32, 1.24, Math.sin(a) * 0.32], 0.05, "wood", shade(p.wood, 1.04), { blend: 0.03, extra: true }));
    }
    if (features.has("flowers")) {
      for (let i = 0; i < 4; i += 1) parts.push(k.ball(`Blossom${i}`, [Math.cos(i * 1.6) * 0.26, 1.4 + (i % 2) * 0.1, Math.sin(i * 1.6) * 0.26], 0.055, "fabric", p.accent, { extra: true }));
    }
    if (hasAny(words, ["apple", "fruit", "cherry"])) {
      for (let i = 0; i < 4; i += 1) parts.push(k.ball(`Fruit${i}`, [Math.cos(i * 1.5) * 0.3, 1.3 + (i % 2) * 0.1, Math.sin(i * 1.5) * 0.3], 0.055, "food", hsl(0, 0.6, 0.48), { extra: true }));
    }
  }
  if (features.has("lantern")) {
    parts.push(k.box("Lantern", [0.3, 0.86, 0.14], [0.045, 0.06, 0.045], 0.012, "neon", p.glow, { extra: true }));
  }
  return parts;
}

function buildMushroom(d: DesignContext): PlanPart[] {
  const { k, p, features } = d;
  const parts: PlanPart[] = [];
  parts.push(k.cone("Stem", [0, 0.02, 0], [0, 0.78, 0], 0.28, 0.72, "fur", p.light, { blend: 0.05, noise: 0.004 }));
  parts.push(k.ell("Cap", [0, 0.86, 0], [0.72, 0.44, 0.72], undefined, "fur", p.primary, { blend: 0.06, noise: 0.006 }));
  parts.push(k.ring("Gills", [0, 0.8, 0], 0.56, 0.05, undefined, "fur", shade(p.light, 0.86), { blend: 0.02 }));
  parts.push(k.ell("CapSkirt", [0, 0.78, 0], [0.68, 0.05, 0.68], undefined, "fur", shade(p.primary, 0.94), { extra: true }));
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    const r = i % 2 === 0 ? 0.4 : 0.24;
    parts.push(k.ell(`Spot${i}`, [Math.cos(a) * r, 1.06 + (i % 3) * 0.04, Math.sin(a) * r], [0.11, 0.03, 0.11], undefined, "plastic", p.light, { extra: i > 3 }));
  }
  if (features.has("moss") || features.has("flowers")) {
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2;
      parts.push(k.ell(`Moss${i}`, [Math.cos(a) * 0.42, 0.06, Math.sin(a) * 0.42], [0.16, 0.06, 0.16], undefined, "leaf", p.leaf, { blend: 0.03, extra: true }));
    }
  }
  if (features.has("lantern")) parts.push(k.ball("Glow", [0.42, 0.2, 0.28], 0.05, "neon", p.glow, { extra: true }));
  return parts;
}

function buildTerrain(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const mountain = hasAny(words, ["mountain", "volcano", "hill", "cliff", "peak"]);
  const island = hasAny(words, ["island", "iceberg", "asteroid", "meteor", "planet", "moon"]);
  const parts: PlanPart[] = [];
  if (mountain) {
    const volcano = hasAny(words, ["volcano"]);
    parts.push(k.cone("Slope", [0, 0.02, 0], [0, 1.7, 0], 1.0, 0.12, "stone", p.stone, { blend: 0.06, noise: 0.06, noiseScale: 1.8 }));
    if (volcano) {
      parts.push(k.cone("Crater", [0, 1.42, 0], [0, 1.78, 0], 0.28, 0.8, "stone", shade(p.stone, 0.7), { subtract: true, blend: 0.02 }));
      parts.push(k.cone("Lava", [0, 1.42, 0], [0, 1.48, 0], 0.24, 1, "neon", p.glow, { blend: 0.02 }));
      parts.push(k.caps("LavaFlow", [0.1, 1.42, 0.1], [0.3, 0.7, 0.3], 0.06, "neon", p.glow, { blend: 0.02, extra: true }));
    } else {
      parts.push(k.cone("Snow", [0, 1.2, 0], [0, 1.76, 0], 0.42, 0.06, "fur", [0.92, 0.95, 1], { blend: 0.03, noise: 0.03 }));
    }
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2;
      parts.push(k.ell(`Rock${i}`, [Math.cos(a) * 0.72, 0.12, Math.sin(a) * 0.72], [0.16, 0.12, 0.15], undefined, "stone", shade(p.stone, 0.9), { blend: 0.03, noise: 0.02, extra: true }));
    }
    return parts;
  }
  if (island) {
    parts.push(k.ell("Land", [0, 0.28, 0], [0.82, 0.3, 0.72], undefined, "stone", p.stone, { blend: 0.08, noise: 0.03 }));
    parts.push(k.ell("Grass", [0, 0.5, 0], [0.72, 0.12, 0.62], undefined, "leaf", p.leaf, { blend: 0.04, noise: 0.015 }));
    parts.push(k.cone("PalmTrunk", [0.1, 0.52, 0], [0.16, 1.2, 0], 0.06, 0.6, "wood", p.wood, { blend: 0.02 }));
    for (let i = 0; i < 5; i += 1) {
      const a = (i / 5) * Math.PI * 2;
      parts.push(k.ell(`Frond${i}`, [0.16 + Math.cos(a) * 0.22, 1.26, Math.sin(a) * 0.22], [0.3, 0.025, 0.1], [0, -a, 0.2], "leaf", p.leaf, { blend: 0.02, extra: i > 2 }));
    }
    if (features.has("snow")) parts.push(k.cone("SnowCap", [0, 0.4, 0], [0, 0.56, 0], 0.8, 0.8, "fur", [0.94, 0.97, 1], { blend: 0.03, extra: true }));
    return parts;
  }
  // Boulders and rocks: overlapping noisy ellipsoids with a flat base.
  parts.push(k.ell("Rock", [0, 0.42, 0], [0.62, 0.48, 0.54], [0.1, 0.3, 0.05], "stone", p.stone, { blend: 0.1, noise: 0.055, noiseScale: 2.2 }));
  parts.push(k.ell("Rock2", [0.34, 0.3, -0.18], [0.36, 0.3, 0.32], [0.2, -0.4, 0.1], "stone", shade(p.stone, 1.04), { blend: 0.08, noise: 0.04 }));
  parts.push(k.ell("Rock3", [-0.28, 0.24, 0.22], [0.28, 0.22, 0.26], undefined, "stone", shade(p.stone, 0.94), { blend: 0.07, noise: 0.035, extra: true }));
  parts.push(k.box("FlatBase", [0, -0.02, 0], [0.8, 0.06, 0.7], 0.02, "stone", shade(p.stone, 0.8), { subtract: true, blend: 0.02 }));
  if (features.has("moss") || features.has("flowers")) {
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2;
      parts.push(k.ell(`Moss${i}`, [Math.cos(a) * 0.3, 0.6 + (i % 2) * 0.1, Math.sin(a) * 0.24], [0.16, 0.05, 0.14], undefined, "leaf", p.leaf, { blend: 0.03, extra: true }));
    }
  }
  return parts;
}

function buildCrystal(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const coin = hasAny(words, ["coin", "medallion"]);
  const key = hasAny(words, ["key"]);
  const ring = hasAny(words, ["ring", "necklace", "amulet"]);
  const single = hasAny(words, ["gem", "diamond", "jewel", "pearl"]);
  const parts: PlanPart[] = [];
  if (coin) {
    parts.push(k.cone("Coin", [0, 0.02, 0], [0, 0.14, 0], 0.46, 1, "gold", hsl(45, 0.65, 0.52), { blend: 0.02 }));
    parts.push(k.ring("CoinRim", [0, 0.14, 0], 0.4, 0.035, undefined, "gold", hsl(45, 0.6, 0.44), { blend: 0.01 }));
    parts.push(k.box("CoinFace", [0, 0.15, 0], [0.2, 0.012, 0.2], 0.006, [0, 0.78, 0], "gold", hsl(45, 0.66, 0.58), { extra: true }));
    parts.push(k.ball("CoinGem", [0, 0.17, 0], 0.08, "neon", p.glow, { extra: true }));
    return parts;
  }
  if (key) {
    parts.push(k.caps("Shaft", [0, 0.06, 0], [0, 0.9, 0], 0.045, "gold", hsl(45, 0.62, 0.5), { blend: 0.02 }));
    parts.push(k.ring("Bow", [0, 1.02, 0], 0.16, 0.045, [Math.PI / 2, 0, 0], "gold", hsl(45, 0.6, 0.52), { blend: 0.02 }));
    parts.push(k.box("Tooth", [0.13, 0.2, 0], [0.12, 0.04, 0.04], 0.01, "gold", hsl(45, 0.6, 0.5), { blend: 0.01 }));
    parts.push(k.box("Tooth2", [0.1, 0.34, 0], [0.09, 0.035, 0.035], 0.01, "gold", hsl(45, 0.6, 0.5), { extra: true }));
    parts.push(k.ball("KeyGem", [0, 1.02, 0], 0.055, "neon", p.glow, { extra: true }));
    return parts;
  }
  if (ring) {
    parts.push(k.ring("Band", [0, 0.24, 0], 0.34, 0.06, [Math.PI / 2, 0, 0], "gold", hsl(45, 0.6, 0.52), { blend: 0.02 }));
    parts.push(k.ball("Stone", [0, 0.58, 0], 0.14, "gem", p.accent, { blend: 0.03 }));
    parts.push(...k.mirror([k.ball("Prong", [0.07, 0.52, 0], 0.045, "gold", hsl(45, 0.62, 0.54), { extra: true })]));
    return parts;
  }
  if (single) {
    parts.push(k.cone("GemTop", [0, 0.3, 0], [0, 0.78, 0], 0.4, 0.15, "gem", p.accent, { blend: 0.01 }));
    parts.push(k.cone("GemBottom", [0, 0.3, 0], [0, 0.04, 0], 0.4, 0.25, "gem", shade(p.accent, 0.9), { blend: 0.01 }));
    parts.push(k.ring("GemGlow", [0, 0.4, 0], 0.3, 0.02, undefined, "neon", p.glow, { extra: true }));
    return parts;
  }
  const shards = hasAny(words, ["crystal", "geode", "quartz", "amethyst", "shard"]) ? 6 : 5;
  parts.push(k.ell("Base", [0, 0.14, 0], [0.52, 0.2, 0.48], undefined, "stone", p.stone, { blend: 0.05, noise: 0.02 }));
  for (let i = 0; i < shards; i += 1) {
    const a = (i / shards) * Math.PI * 2;
    const r = i === 0 ? 0 : 0.22;
    const height = i === 0 ? 1.0 : 0.5 + (i % 3) * 0.14;
    const lean = i === 0 ? 0 : 0.28;
    parts.push(k.cone(`Shard${i}`, [Math.cos(a) * r, 0.16, Math.sin(a) * r], [Math.cos(a) * (r + lean), height, Math.sin(a) * (r + lean)], 0.15 - i * 0.012, 0.12, "gem", i % 2 ? p.accent : shade(p.accent, 1.12), { blend: 0.02, noise: 0.006 }));
  }
  for (let i = 0; i < 3; i += 1) parts.push(k.ball(`Glow${i}`, [Math.cos(i * 2) * 0.3, 0.2, Math.sin(i * 2) * 0.3], 0.05, "neon", p.glow, { extra: true }));
  return parts;
}

function buildFire(d: DesignContext): PlanPart[] {
  const { k, p, words } = d;
  const lantern = hasAny(words, ["lantern", "lamp", "streetlamp", "chandelier"]);
  const campfire = hasAny(words, ["campfire", "bonfire", "firepit"]);
  const candle = hasAny(words, ["candle"]);
  const parts: PlanPart[] = [];
  if (lantern) {
    parts.push(k.cone("Base", [0, 0.02, 0], [0, 0.14, 0], 0.34, 0.9, "metal", p.dark, { blend: 0.03 }));
    parts.push(k.cone("Cage", [0, 0.14, 0], [0, 0.62, 0], 0.28, 0.82, "glass", [0.8, 0.88, 0.94], { blend: 0.03 }));
    parts.push(k.ball("Flame", [0, 0.38, 0], 0.15, "neon", p.glow, { blend: 0.03 }));
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2;
      parts.push(k.caps(`Bar${i}`, [Math.cos(a) * 0.24, 0.14, Math.sin(a) * 0.24], [Math.cos(a) * 0.2, 0.64, Math.sin(a) * 0.2], 0.018, "metal", p.metal, { extra: true }));
    }
    parts.push(k.cone("Roof", [0, 0.64, 0], [0, 0.82, 0], 0.32, 0.2, "metal", p.dark, { blend: 0.02 }));
    parts.push(k.ring("Handle", [0, 0.86, 0], 0.12, 0.02, [Math.PI / 2, 0, 0], "metal", p.metal, { blend: 0.01, extra: true }));
    return parts;
  }
  if (campfire) {
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI;
      parts.push(k.caps(`Log${i}`, [Math.cos(a) * 0.42, 0.1, Math.sin(a) * 0.42], [-Math.cos(a) * 0.42, 0.16, -Math.sin(a) * 0.42], 0.11, "wood", shade(p.wood, 0.86), { blend: 0.03, noise: 0.008 }));
    }
    parts.push(k.cone("Flame", [0, 0.14, 0], [0, 0.72, 0], 0.22, 0.06, "neon", p.glow, { blend: 0.04, noise: 0.01 }));
    parts.push(k.cone("Flame2", [0.1, 0.14, 0.05], [0.12, 0.5, 0.06], 0.12, 0.04, "neon", shade(p.glow, 1.12), { extra: true }));
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2;
      parts.push(k.ell(`Stone${i}`, [Math.cos(a) * 0.5, 0.07, Math.sin(a) * 0.5], [0.12, 0.09, 0.11], undefined, "stone", p.stone, { blend: 0.03, extra: i > 3 }));
    }
    return parts;
  }
  // Torches and candles.
  parts.push(k.caps("Handle", [0, 0.02, 0], candle ? [0, 0.24, 0] : [0, 1.0, 0], candle ? 0.16 : 0.055, "wood", p.wood, { blend: candle ? 0.03 : 0.02 }));
  if (candle) {
    parts.push(k.cone("Holder", [0, 0.02, 0], [0, 0.09, 0], 0.26, 0.9, "metal", p.metal, { blend: 0.02 }));
    parts.push(k.cone("Wax", [0, 0.2, 0], [0, 0.34, 0], 0.14, 1, "fabric", p.light, { blend: 0.02 }));
    parts.push(k.cone("Flame", [0, 0.42, 0], [0, 0.54, 0], 0.045, 0.1, "neon", p.glow, { blend: 0.01 }));
  } else {
    parts.push(k.caps("Wrap", [0, 0.72, 0], [0, 0.86, 0], 0.08, "fabric", p.dark, { extra: true }));
    parts.push(k.cone("TorchFlame", [0, 1.0, 0], [0, 1.4, 0], 0.16, 0.04, "neon", p.glow, { blend: 0.03, noise: 0.012 }));
    parts.push(k.cone("FlameCore", [0, 1.05, 0], [0, 1.28, 0], 0.09, 0.05, "neon", shade(p.glow, 1.15), { extra: true }));
  }
  return parts;
}

/* ------------------------------------------------------------------ */
/* Furniture and fittings.                                             */
/* ------------------------------------------------------------------ */

function buildFurniture(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const chair = hasAny(words, ["chair", "stool", "throne", "seat"]);
  const table = hasAny(words, ["table", "desk", "counter", "workbench"]);
  const bench = hasAny(words, ["bench"]);
  const bed = hasAny(words, ["bed", "cot", "hammock"]);
  const shelf = hasAny(words, ["shelf", "bookshelf", "bookcase", "cabinet", "wardrobe", "dresser"]);
  const door = hasAny(words, ["door", "gateway", "gate"]);
  const fence = hasAny(words, ["fence", "railing", "railing", "picket"]);
  const sign = hasAny(words, ["sign", "signpost", "board", "billboard"]);
  const parts: PlanPart[] = [];
  if (chair) {
    const throne = hasAny(words, ["throne"]);
    parts.push(k.box("Seat", [0, 0.46, 0], [0.42, 0.06, 0.4], 0.03, "wood", p.wood, { blend: 0.02 }));
    parts.push(k.box("Cushion", [0, 0.54, 0], [0.38, 0.05, 0.36], 0.04, "fabric", throne ? p.accent : p.secondary, { blend: 0.03 }));
    parts.push(k.box("Back", [0, 0.86, -0.34], [0.42, 0.38, 0.06], 0.04, "wood", shade(p.wood, 1.04), { blend: 0.03 }));
    parts.push(k.box("BackPanel", [0, 0.9, -0.27], [0.34, 0.3, 0.03], 0.03, "fabric", throne ? p.primary : p.secondary, { blend: 0.02, extra: true }));
    parts.push(...k.mirror([
      k.caps("FrontLeg", [0.3, 0.42, 0.28], [0.32, 0.02, 0.3], 0.045, "wood", shade(p.wood, 0.9), { blend: 0.02 }),
      k.caps("BackLeg", [0.3, 0.42, -0.28], [0.32, 0.02, -0.3], 0.045, "wood", shade(p.wood, 0.9), { blend: 0.02 }),
    ]));
    if (throne) {
      parts.push(...k.mirror([k.cone("Spire", [0.32, 1.16, -0.34], [0.4, 1.44, -0.34], 0.06, 0.1, "gold", hsl(45, 0.62, 0.52), { blend: 0.01, extra: true })]));
      parts.push(k.cone("SpireTop", [0, 1.2, -0.34], [0, 1.52, -0.34], 0.07, 0.1, "gold", hsl(45, 0.62, 0.52), { blend: 0.01, extra: true }));
      parts.push(k.ball("ThroneGem", [0, 1.02, -0.24], 0.06, "neon", p.glow, { extra: true }));
    }
    return parts;
  }
  if (table) {
    parts.push(k.box("Top", [0, 0.72, 0], [0.72, 0.055, 0.5], 0.02, "wood", shade(p.wood, 1.1), { blend: 0.02 }));
    parts.push(...k.mirror([
      k.caps("LegFront", [0.6, 0.68, 0.38], [0.62, 0.02, 0.4], 0.045, "wood", p.wood, { blend: 0.02 }),
      k.caps("LegBack", [0.6, 0.68, -0.38], [0.62, 0.02, -0.4], 0.045, "wood", p.wood, { blend: 0.02 }),
    ]));
    parts.push(k.box("Stretcher", [0, 0.32, 0], [0.58, 0.035, 0.035], 0.01, "wood", p.wood, { extra: true }));
    parts.push(k.box("Drawer", [0, 0.6, 0.44], [0.3, 0.07, 0.04], 0.015, "wood", shade(p.wood, 0.94), { blend: 0.01 }));
    parts.push(k.ball("Knob", [0, 0.6, 0.49], 0.03, "metal", p.metal, { extra: true }));
    if (features.has("books")) {
      for (let i = 0; i < 3; i += 1) parts.push(k.box(`Book${i}`, [-0.2 + i * 0.16, 0.81, 0], [0.07, 0.02, 0.12], 0.005, [0, i * 0.2, 0], "fabric", i % 2 ? p.accent : p.primary, { extra: true }));
    }
    return parts;
  }
  if (bench) {
    parts.push(k.box("Seat", [0, 0.44, 0], [0.8, 0.05, 0.24], 0.02, "wood", p.wood, { blend: 0.02 }));
    parts.push(k.box("Back", [0, 0.72, -0.2], [0.8, 0.18, 0.04], 0.02, "wood", shade(p.wood, 1.04), { blend: 0.02 }));
    parts.push(...k.mirror([k.box("Frame", [0.7, 0.24, 0], [0.04, 0.22, 0.22], 0.01, "metal", p.dark, { blend: 0.02 })]));
    parts.push(...k.mirror([k.box("Arm", [0.76, 0.56, 0], [0.04, 0.04, 0.24], 0.01, "metal", p.dark, { extra: true })]));
    return parts;
  }
  if (bed) {
    parts.push(k.box("Frame", [0, 0.26, 0], [0.62, 0.16, 1.0], 0.03, "wood", p.wood, { blend: 0.03 }));
    parts.push(k.box("Mattress", [0, 0.44, 0], [0.58, 0.14, 0.96], 0.06, "fabric", p.light, { blend: 0.04 }));
    parts.push(k.box("Blanket", [0, 0.5, -0.18], [0.6, 0.1, 0.7], 0.04, "fabric", p.primary, { blend: 0.03 }));
    parts.push(k.box("Pillow", [0, 0.56, 0.7], [0.36, 0.1, 0.2], 0.06, "fabric", shade(p.light, 1.02), { blend: 0.03 }));
    parts.push(k.box("Headboard", [0, 0.64, 0.98], [0.64, 0.42, 0.05], 0.03, "wood", shade(p.wood, 1.05), { blend: 0.02 }));
    parts.push(...k.mirror([k.box("Foot", [0.52, 0.06, 0.82], [0.06, 0.06, 0.06], 0.01, "wood", p.wood, { extra: true })]));
    return parts;
  }
  if (shelf) {
    parts.push(k.box("Back", [0, 0.72, -0.24], [0.5, 0.7, 0.03], 0.02, "wood", shade(p.wood, 0.92), { blend: 0.02 }));
    parts.push(...k.mirror([k.box("Side", [0.5, 0.72, 0], [0.04, 0.7, 0.26], 0.01, "wood", p.wood, { blend: 0.02 })]));
    for (let i = 0; i < 4; i += 1) {
      parts.push(k.box(`Shelf${i}`, [0, 0.1 + i * 0.42, 0], [0.48, 0.03, 0.24], 0.01, "wood", shade(p.wood, 1.04), { blend: 0.01 }));
    }
    for (let i = 0; i < 8; i += 1) {
      const shelfIndex = i % 3;
      const x = -0.34 + (i % 4) * 0.2;
      parts.push(k.box(`Book${i}`, [x, 0.24 + shelfIndex * 0.42, 0.02], [0.06, 0.12, 0.16], 0.006, [0, 0, 0], "fabric", i % 3 === 0 ? p.accent : i % 3 === 1 ? p.primary : p.secondary, { extra: true }));
    }
    return parts;
  }
  if (door) {
    // A material named after the door belongs to an accessory, not the door body. Keep the
    // subject clause authoritative so "a wooden door with metal hinges" stays wooden.
    const headWords = new Set(tokenize(headClause(d.text)));
    const metalDoor = hasAny(headWords, ["metal", "metallic", "steel", "iron", "brass", "bronze", "copper", "chrome", "silver", "gold", "golden", "titanium"]);
    const shell: SculptMaterial = metalDoor ? "metal" : "wood";
    const shellColour = metalDoor ? p.metal : p.wood;
    parts.push(...k.mirror([k.box("FrameSide", [0.46, 0.8, 0], [0.06, 0.82, 0.08], 0.02, shell, shade(shellColour, 0.9), { blend: 0.02 })]));
    parts.push(k.box("FrameTop", [0, 1.6, 0], [0.52, 0.07, 0.08], 0.02, shell, shade(shellColour, 0.9), { blend: 0.02 }));
    parts.push(k.box("Door", [0, 0.78, 0], [0.4, 0.76, 0.045], 0.02, shell, shellColour, { blend: 0.02 }));
    parts.push(k.box("PanelTop", [0, 1.1, 0.05], [0.28, 0.22, 0.015], 0.02, shell, shade(shellColour, 1.06), { extra: true }));
    parts.push(k.box("PanelBottom", [0, 0.5, 0.05], [0.28, 0.28, 0.015], 0.02, shell, shade(shellColour, 1.06), { extra: true }));
    if (metalDoor) {
      for (const y of [0.28, 1.28]) {
        parts.push(k.box(`MetalBand${y < 0.7 ? "Low" : "High"}`, [0, y, 0.052], [0.37, 0.022, 0.012], 0.005, "metal", shade(p.metal, 0.86), { extra: true }));
      }
      for (const x of [-0.34, 0.34]) {
        for (const y of [0.28, 1.28]) {
          parts.push(k.ball(`Rivet${x < 0 ? "L" : "R"}${y < 0.7 ? "Low" : "High"}`, [x, y, 0.062], 0.018, "metal", p.metal, { extra: true }));
        }
      }
    }
    parts.push(k.ball("Handle", [0.3, 0.78, 0.09], 0.04, "metal", p.metal, { blend: 0.01 }));
    parts.push(k.ring("HandleRing", [0.3, 0.7, 0.09], 0.055, 0.012, [Math.PI / 2, 0, 0], "metal", p.metal, { extra: true }));
    return parts;
  }
  if (fence) {
    for (let i = 0; i < 5; i += 1) {
      parts.push(k.cone(`Picket${i}`, [-0.8 + i * 0.4, 0.02, 0], [-0.8 + i * 0.4, 0.84, 0], 0.07, 0.55, "wood", i % 2 ? p.wood : shade(p.wood, 1.05), { blend: 0.01 }));
    }
    parts.push(k.box("RailLow", [0, 0.3, 0], [0.88, 0.045, 0.03], 0.01, "wood", shade(p.wood, 0.92), { blend: 0.02 }));
    parts.push(k.box("RailHigh", [0, 0.62, 0], [0.88, 0.045, 0.03], 0.01, "wood", shade(p.wood, 1.04), { blend: 0.02 }));
    return parts;
  }
  // A signpost with a hanging board, which also reads well at Roblox scale.
  parts.push(k.caps("Post", [0, 0.02, 0], [0, 1.0, 0], 0.06, "wood", p.wood, { blend: 0.02 }));
  parts.push(k.box("Board", [0, 0.95, 0.03], [0.44, 0.24, 0.05], 0.02, "wood", shade(p.wood, 1.1), { blend: 0.02 }));
  parts.push(k.box("BoardFrame", [0, 0.95, 0.08], [0.46, 0.26, 0.02], 0.01, "wood", shade(p.wood, 0.86), { blend: 0.01 }));
  if (features.has("lantern")) {
    parts.push(k.box("Lantern", [0.34, 1.16, 0.05], [0.06, 0.08, 0.06], 0.015, "neon", p.glow, { extra: true }));
    parts.push(k.box("LanternCap", [0.34, 1.26, 0.05], [0.08, 0.02, 0.08], 0.01, "metal", p.dark, { extra: true }));
  }
  parts.push(k.ball("BoardGem", [0, 0.95, 0.1], 0.06, "neon", p.glow, { extra: true }));
  return parts;
}

/* ------------------------------------------------------------------ */
/* Standalone accessories.                                             */
/* ------------------------------------------------------------------ */

function buildAccessory(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const helmet = hasAny(words, ["helmet", "helm", "armor", "armour"]);
  const crown = hasAny(words, ["crown", "tiara", "circlet"]);
  const wings = hasAny(words, ["wing", "wings", "winged"]);
  const backpack = hasAny(words, ["backpack", "rucksack", "satchel"]);
  const glasses = hasAny(words, ["glasses", "spectacles", "goggles", "sunglasses"]);
  const mask = hasAny(words, ["mask", "visor"]);
  const halo = hasAny(words, ["halo", "aureole"]);
  const ears = hasAny(words, ["ear", "ears", "nekomimi"]);
  const tail = hasAny(words, ["tail"]);
  const scarf = hasAny(words, ["scarf", "burqa"]);
  const parts: PlanPart[] = [];

  if (wings) {
    parts.push(...k.mirror([
      k.ell("WingMain", [0.42, 0.72, 0], [0.5, 0.34, 0.05], [0.15, -0.5, 0.25], "fabric", p.light, { blend: 0.03, noise: 0.006 }),
      k.ell("WingMid", [0.66, 0.48, -0.04], [0.34, 0.22, 0.04], [0.2, -0.55, 0.35], "fabric", shade(p.secondary, 1.04), { blend: 0.02 }),
      k.ell("WingTip", [0.84, 0.28, -0.08], [0.24, 0.14, 0.03], [0.2, -0.6, 0.4], "fabric", shade(p.primary, 1.08), { blend: 0.02, extra: true }),
      k.caps("WingBone", [0.16, 0.6, 0], [0.86, 0.36, -0.06], 0.035, "bone", p.bone, { blend: 0.01 }),
    ]));
    parts.push(k.ball("WingMount", [0, 0.58, -0.04], 0.1, "metal", p.metal, { blend: 0.02 }));
    return parts;
  }
  if (backpack) {
    parts.push(k.box("Bag", [0, 0.62, 0], [0.36, 0.4, 0.22], 0.08, "fabric", p.primary, { blend: 0.04 }));
    parts.push(k.box("Flap", [0, 0.94, 0.02], [0.34, 0.14, 0.23], 0.06, "fabric", shade(p.primary, 0.92), { blend: 0.03 }));
    parts.push(k.box("Pocket", [0, 0.46, 0.2], [0.24, 0.16, 0.07], 0.04, "fabric", shade(p.primary, 1.06), { blend: 0.02 }));
    parts.push(...k.mirror([k.caps("Strap", [0.2, 0.98, -0.18], [0.26, 0.24, -0.2], 0.035, "fabric", p.dark, { blend: 0.01 })]));
    parts.push(...k.mirror([k.box("Buckle", [0.19, 0.6, 0.22], [0.035, 0.05, 0.02], 0.008, "metal", p.metal, { extra: true })]));
    if (features.has("lantern")) parts.push(k.box("Lantern", [0.3, 0.5, 0.1], [0.05, 0.07, 0.05], 0.012, "neon", p.glow, { extra: true }));
    return parts;
  }
  if (glasses) {
    parts.push(...k.mirror([
      k.ring("Lens", [0.19, 0.3, 0], 0.13, 0.03, [0, 0, 0], "metal", p.dark, { blend: 0.01 }),
      k.cone("Glass", [0.19, 0.3, 0], [0.19, 0.3, 0.035], 0.12, 1, "glass", [0.72, 0.86, 0.95], { blend: 0.01 }),
    ]));
    parts.push(k.caps("Bridge", [-0.07, 0.32, 0], [0.07, 0.32, 0], 0.022, "metal", p.dark, { blend: 0.01 }));
    parts.push(...k.mirror([k.caps("Temple", [0.31, 0.31, 0], [0.44, 0.3, -0.24], 0.018, "metal", p.dark, { extra: true })]));
    return parts;
  }
  if (mask) {
    parts.push(k.ell("Mask", [0, 0.34, 0], [0.34, 0.32, 0.18], undefined, "metal", p.primary, { blend: 0.04 }));
    parts.push(...k.mirror([k.box("EyeHole", [0.12, 0.4, 0.15], [0.08, 0.05, 0.06], 0.02, "plastic", p.dark, { subtract: true, blend: 0.01 })]));
    parts.push(k.box("MouthGrill", [0, 0.24, 0.16], [0.14, 0.06, 0.04], 0.02, "metal", p.dark, { blend: 0.01, extra: true }));
    parts.push(...k.mirror([k.caps("Strap", [0.3, 0.34, -0.02], [0.4, 0.34, -0.3], 0.02, "fabric", p.dark, { extra: true })]));
    if (features.has("horns")) parts.push(...k.mirror([k.cone("Horn", [0.16, 0.58, 0], [0.24, 0.84, -0.04], 0.055, 0.12, "bone", p.bone, { blend: 0.01, extra: true })]));
    return parts;
  }
  if (halo) {
    parts.push(k.ring("Halo", [0, 0.4, 0], 0.34, 0.055, [0.25, 0, 0], "neon", p.glow, { blend: 0.01 }));
    parts.push(k.ring("HaloInner", [0, 0.4, 0], 0.3, 0.02, [0.25, 0, 0], "neon", shade(p.glow, 1.2), { extra: true }));
    return parts;
  }
  if (ears) {
    parts.push(...k.mirror([
      k.cone("Ear", [0.24, 0.06, 0], [0.34, 0.62, -0.02], 0.14, 0.08, "fur", p.primary, { blend: 0.03 }),
      k.ell("EarInner", [0.25, 0.32, 0.04], [0.06, 0.18, 0.025], undefined, "skin", shade(p.secondary, 1.1), { extra: true }),
    ]));
    parts.push(k.ring("Band", [0, 0.08, 0], 0.26, 0.035, [Math.PI / 2, 0, 0], "metal", p.metal, { blend: 0.01 }));
    return parts;
  }
  if (tail) {
    parts.push(k.caps("TailRoot", [0, 0.5, 0], [0, 0.3, -0.3], 0.085, "fur", p.primary, { blend: 0.03 }));
    parts.push(k.caps("TailMid", [0, 0.3, -0.3], [0, 0.42, -0.62], 0.07, "fur", shade(p.primary, 1.04), { blend: 0.03 }));
    parts.push(k.ell("TailTip", [0, 0.5, -0.68], [0.12, 0.13, 0.16], [0.3, 0, 0], "fur", p.secondary, { blend: 0.03 }));
    parts.push(k.ball("TailMount", [0, 0.52, 0.02], 0.07, "metal", p.metal, { blend: 0.01 }));
    return parts;
  }
  if (scarf) {
    parts.push(k.ring("Scarf", [0, 0.36, 0], 0.3, 0.09, [Math.PI / 2, 0, 0], "fabric", p.accent, { blend: 0.02 }));
    parts.push(k.box("ScarfTail", [0.16, 0.22, 0.18], [0.08, 0.22, 0.02], 0.01, [0.2, 0.2, 0.1], "fabric", shade(p.accent, 0.94), { blend: 0.01 }));
    return parts;
  }
  if (helmet) {
    parts.push(k.ell("Dome", [0, 0.44, 0], [0.36, 0.36, 0.36], undefined, "metal", p.metal, { blend: 0.03 }));
    parts.push(k.box("Cut", [0, 0.18, 0], [0.4, 0.2, 0.4], 0.02, "metal", p.metal, { subtract: true, blend: 0.02 }));
    parts.push(k.box("Visor", [0, 0.4, 0.29], [0.26, 0.06, 0.06], 0.02, "neon", p.dark, { blend: 0.01 }));
    parts.push(k.box("Crest", [0, 0.7, 0], [0.03, 0.16, 0.14], 0.01, "metal", p.accent, { blend: 0.01 }));
    parts.push(...k.mirror([k.cone("Cheek", [0.3, 0.36, 0.1], [0.38, 0.2, 0.14], 0.08, 0.4, "metal", shade(p.metal, 0.94), { blend: 0.02, extra: true })]));
    if (features.has("horns")) parts.push(...k.mirror([k.cone("Horn", [0.2, 0.62, 0], [0.32, 0.92, -0.04], 0.06, 0.12, "bone", p.bone, { blend: 0.01 })]));
    return parts;
  }
  if (crown) {
    parts.push(k.ring("Band", [0, 0.16, 0], 0.3, 0.045, undefined, "gold", hsl(45, 0.64, 0.52), { blend: 0.01 }));
    for (let i = 0; i < 6; i += 1) {
      const a = (i / 6) * Math.PI * 2;
      parts.push(k.cone(`Point${i}`, [Math.cos(a) * 0.28, 0.19, Math.sin(a) * 0.28], [Math.cos(a) * 0.3, 0.4 + (i % 2) * 0.08, Math.sin(a) * 0.3], 0.06, 0.1, "gold", shade(hsl(45, 0.64, 0.54), i % 2 ? 0.96 : 1.04), { blend: 0.01, extra: i > 3 }));
      if (i % 2 === 0) parts.push(k.ball(`Jewel${i}`, [Math.cos(a) * 0.3, 0.16, Math.sin(a) * 0.3], 0.035, "neon", p.glow, { extra: true }));
    }
    return parts;
  }
  // Hat family, including the wizard cone and the flat cap.
  const wizard = features.has("hat") && hasAny(words, ["wizard", "witch", "mage"]);
  if (wizard) {
    parts.push(k.ring("Brim", [0, 0.1, 0], 0.44, 0.04, undefined, "fabric", p.primary, { blend: 0.02 }));
    parts.push(k.cone("Cone", [0, 0.1, 0], [0, 0.9, -0.04], 0.34, 0.05, "fabric", p.primary, { blend: 0.03 }));
    parts.push(k.ring("Band", [0, 0.2, 0], 0.26, 0.04, undefined, "fabric", p.accent, { extra: true }));
    return parts;
  }
  parts.push(k.ring("Brim", [0, 0.08, 0], 0.38, 0.035, undefined, "fabric", p.dark, { blend: 0.02 }));
  parts.push(k.cone("Crown", [0, 0.08, 0], [0, 0.46, 0], 0.27, 0.9, "fabric", p.primary, { blend: 0.04 }));
  parts.push(k.ring("HatBand", [0, 0.18, 0], 0.26, 0.035, undefined, "fabric", p.accent, { blend: 0.01 }));
  if (hasAny(words, ["tophat", "top", "cylinder"])) {
    parts.push(k.cone("TopHatCrown", [0, 0.08, 0], [0, 0.64, 0], 0.24, 1, "fabric", p.dark, { blend: 0.03 }));
    parts.push(k.cone("TopHatTop", [0, 0.63, 0], [0, 0.68, 0], 0.24, 1, "fabric", shade(p.dark, 0.9), { blend: 0.01 }));
  }
  if (features.has("flowers")) parts.push(k.ball("Flower", [0.22, 0.2, 0.18], 0.06, "fabric", p.accent, { extra: true }));
  return parts;
}

/* ------------------------------------------------------------------ */
/* Robots, drones and mechs.                                           */
/* ------------------------------------------------------------------ */

function buildRobot(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const drone = hasAny(words, ["drone", "quadcopter", "ufo", "orb", "sentinel"]);
  const mech = hasAny(words, ["mech", "golem", "titan", "walker", "exosuit"]);
  const golem = hasAny(words, ["golem", "stone", "rock", "earth", "moss", "mossy"]);
  const parts: PlanPart[] = [];
  const metal = p.metal;
  if (drone) {
    parts.push(k.ell("Body", [0, 0.86, 0], [0.34, 0.2, 0.34], undefined, "metal", p.primary, { blend: 0.05 }));
    parts.push(k.ell("Canopy", [0, 1.0, 0.02], [0.24, 0.1, 0.24], undefined, "glass", [0.7, 0.86, 0.95], { blend: 0.03 }));
    parts.push(k.ball("Camera", [0, 0.76, 0.3], 0.09, "neon", p.glow, { blend: 0.02 }));
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const x = Math.cos(a) * 0.52;
      const z = Math.sin(a) * 0.52;
      parts.push(k.caps(`Arm${i}`, [Math.cos(a) * 0.24, 0.86, Math.sin(a) * 0.24], [x, 0.9, z], 0.045, "metal", metal, { blend: 0.02 }));
      parts.push(k.ring(`Rotor${i}`, [x, 0.98, z], 0.24, 0.035, undefined, "metal", p.dark, { blend: 0.01 }));
      parts.push(k.ring(`RotorBlade${i}`, [x, 0.98, z], 0.2, 0.015, undefined, "glass", [0.78, 0.86, 0.92], { extra: true }));
    }
    parts.push(...k.mirror([k.caps("Leg", [0.16, 0.7, 0], [0.22, 0.06, 0.06], 0.03, "metal", p.dark, { extra: true })]));
    parts.push(k.ball("Antenna", [0, 1.06, -0.16], 0.035, "neon", p.accent, { extra: true }));
    return parts;
  }
  const scale = mech ? 1.25 : 1;
  const hip = 0.82 * scale;
  parts.push(k.box("Torso", [0, 1.26 * scale, 0], [0.36 * scale, 0.34 * scale, 0.24], 0.08, "metal", p.primary, { blend: 0.06 }));
  parts.push(k.box("ChestCore", [0, 1.28 * scale, 0.23], [0.13, 0.1, 0.04], 0.03, "neon", p.glow, { blend: 0.02 }));
  parts.push(k.box("ChestPlate", [0, 1.4 * scale, 0.2], [0.25, 0.12, 0.06], 0.03, "metal", shade(metal, 1.08), { extra: true }));
  parts.push(k.caps("Neck", [0, 1.56 * scale, 0], [0, 1.65 * scale, 0], 0.09, "metal", p.dark, { blend: 0.02 }));
  parts.push(k.box("Head", [0, 1.8 * scale, 0.01], [0.22 * scale, 0.19 * scale, 0.19], 0.06, "metal", shade(metal, 1.04), { blend: 0.04 }));
  parts.push(...k.mirror([k.box("Eye", [0.08, 1.83 * scale, 0.2], [0.055, 0.03, 0.02], 0.01, "neon", p.glow)]));
  parts.push(k.box("Mouth", [0, 1.73 * scale, 0.2], [0.09, 0.018, 0.015], 0.004, "metal", p.dark, { extra: true }));
  parts.push(...k.mirror([k.caps("Antenna", [0.14, 1.98 * scale, 0], [0.18, 2.12 * scale, -0.03], 0.018, "metal", p.dark, { extra: true })]));
  parts.push(...k.mirror([k.box("Shoulder", [0.4 * scale, 1.44 * scale, 0], [0.16, 0.15, 0.17], 0.05, "metal", shade(metal, 0.92), { blend: 0.03 })]));
  parts.push(...k.mirror([
    k.caps("UpperArm", [0.44 * scale, 1.36 * scale, 0], [0.48 * scale, 1.06 * scale, 0.01], 0.075, "metal", shade(metal, 0.98), { blend: 0.02 }),
    k.caps("Forearm", [0.48 * scale, 1.06 * scale, 0.01], [0.5 * scale, 0.82 * scale, 0.03], 0.07, "metal", shade(metal, 0.9), { blend: 0.02 }),
    k.box("Claw", [0.5 * scale, 0.74 * scale, 0.05], [0.085, 0.075, 0.09], 0.03, "metal", p.dark, { blend: 0.02 }),
    k.cone("ClawTip", [0.52 * scale, 0.7 * scale, 0.1], [0.52 * scale, 0.6 * scale, 0.16], 0.03, 0.2, "metal", p.metal, { extra: true }),
  ]));
  parts.push(...k.mirror([
    k.caps("Thigh", [0.18 * scale, hip, 0], [0.21 * scale, 0.46 * scale, 0.02], 0.1, "metal", shade(metal, 0.94), { blend: 0.02 }),
    k.caps("Shin", [0.21 * scale, 0.46 * scale, 0.02], [0.22 * scale, 0.12 * scale, 0.02], 0.085, "metal", shade(metal, 0.88), { blend: 0.02 }),
    k.box("Foot", [0.22 * scale, 0.07 * scale, 0.09], [0.14 * scale, 0.07 * scale, 0.2 * scale], 0.03, "metal", p.dark, { blend: 0.02 }),
  ]));
  if (mech) {
    parts.push(...k.mirror([k.cone("Cannon", [0.5, 1.56, -0.12], [0.5, 1.56, 0.3], 0.08, 0.7, "metal", p.dark, { blend: 0.02 })]));
    parts.push(k.ell("Cockpit", [0, 1.44, 0.26], [0.18, 0.12, 0.06], undefined, "glass", [0.7, 0.86, 0.95], { blend: 0.02 }));
  }
  if (features.has("wings") || features.has("spikes")) {
    parts.push(...k.mirror([k.box("Vent", [0.3, 1.2, -0.2], [0.06, 0.16, 0.03], 0.015, "neon", p.glow, { extra: true })]));
  }
  if (golem) {
    // A golem is a stone body with moss growing over it, not a painted robot.
    const robotTells = new Set(["Antenna", "ChestCore", "ChestPlate", "Mouth"]);
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      if (robotTells.has(parts[i].label)) parts.splice(i, 1);
    }
    for (const part of parts) {
      if (part.material !== "metal" && part.material !== "gold") continue;
      part.material = "stone";
      const luminance = (part.color[0] + part.color[1] + part.color[2]) / 3;
      part.color = shade(p.stone, luminance > 0.38 ? 1 : 0.82);
      part.noise = 0.014;
      part.blend = Math.max(part.blend ?? 0.02, 0.045);
    }
    parts.push(k.ell("RockHead", [0, 1.82 * scale, -0.06], [0.27, 0.22, 0.22], undefined, "stone", shade(p.stone, 1.04), { blend: 0.05, noise: 0.01 }));
    parts.push(k.box("RockBrow", [0, 1.9 * scale, 0.18], [0.2, 0.05, 0.07], 0.02, "stone", shade(p.stone, 0.92), { blend: 0.02 }));
    parts.push(...k.mirror([
      k.ell("BoulderShoulder", [0.45 * scale, 1.5 * scale, 0], [0.23, 0.2, 0.21], undefined, "stone", shade(p.stone, 0.96), { blend: 0.05, noise: 0.012 }),
      k.ell("MossShoulder", [0.4 * scale, 1.64 * scale, 0], [0.19, 0.07, 0.17], undefined, "leaf", p.leaf, { blend: 0.04, extra: true }),
      k.ell("MossShoulderBack", [0.46 * scale, 1.55 * scale, -0.14], [0.12, 0.05, 0.1], undefined, "leaf", shade(p.leaf, 0.9), { blend: 0.03, extra: true }),
    ]));
    parts.push(k.ell("MossHead", [0, 2.0 * scale, -0.06], [0.18, 0.055, 0.16], undefined, "leaf", p.leaf, { blend: 0.04, extra: true }));
    for (let i = 0; i < 3; i += 1) {
      parts.push(k.ball(`Rubble${i}`, [0.32 + i * 0.12, 0.05, 0.2 - i * 0.1], 0.06 + i * 0.015, "stone", shade(p.stone, 0.9), { extra: true }));
    }
  }
  return parts;
}

/* ------------------------------------------------------------------ */
/* Fallback: a designed artefact for nouns outside the library.        */
/* ------------------------------------------------------------------ */

function buildArtefact(d: DesignContext): PlanPart[] {
  const { k, p, features } = d;
  const parts: PlanPart[] = [];
  parts.push(k.cone("Base", [0, 0.02, 0], [0, 0.14, 0], 0.42, 0.96, "stone", shade(p.stone, 0.9), { blend: 0.03 }));
  parts.push(k.ring("BaseRing", [0, 0.16, 0], 0.44, 0.035, undefined, "metal", p.metal, { blend: 0.01 }));
  parts.push(k.ell("Core", [0, 0.7, 0], [0.3, 0.42, 0.3], undefined, "gem", p.primary, { blend: 0.08, noise: 0.008 }));
  parts.push(k.ring("OrbitA", [0, 0.72, 0], 0.48, 0.03, [0.4, 0, 0.2], "metal", p.accent, { blend: 0.01 }));
  parts.push(k.ring("OrbitB", [0, 0.7, 0], 0.52, 0.025, [-0.5, 0.4, 0], "gold", hsl(45, 0.6, 0.52), { blend: 0.01, extra: true }));
  parts.push(...k.mirror([k.ell("Fin", [0.34, 0.86, -0.04], [0.2, 0.06, 0.12], [0, -0.4, 0.3], "metal", p.metal, { blend: 0.01 })]));
  parts.push(k.ball("Heart", [0, 0.7, 0], 0.1, "neon", p.glow, { blend: 0.02 }));
  if (features.has("gems") || features.has("glow")) {
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2;
      parts.push(k.ball(`Shard${i}`, [Math.cos(a) * 0.36, 0.5 + i * 0.16, Math.sin(a) * 0.36], 0.045, "neon", p.glow, { extra: true }));
    }
  }
  return parts;
}

/* ------------------------------------------------------------------ */
/* Subject library.                                                    */
/* ------------------------------------------------------------------ */

type SubjectGroup = {
  id: string;
  category: string;
  insertAs: InsertAs;
  palette?: string;
  build: Builder;
  words: string[];
};

const SUBJECTS: SubjectGroup[] = [
  {
    id: "weapon", category: "Weapon", insertAs: "tool", palette: "steel", build: buildWeapon,
    words: ["sword", "longsword", "shortsword", "greatsword", "broadsword", "claymore", "katana", "nodachi", "wakizashi", "dagger", "knife", "shiv", "dirk", "rapier", "sabre", "saber", "cutlass", "scimitar", "machete", "blade", "axe", "hatchet", "pickaxe", "pick", "cleaver", "halberd", "battleaxe", "hammer", "mallet", "mace", "club", "warhammer", "spear", "lance", "trident", "pitchfork", "pike", "javelin", "bow", "crossbow", "longbow", "shortbow", "gun", "pistol", "rifle", "blaster", "shotgun", "revolver", "cannon", "staff", "wand", "scepter", "sceptre", "rod", "stave", "crook", "shield", "buckler", "scythe"],
  },
  {
    id: "humanoid", category: "Character", insertAs: "model", build: buildHumanoid,
    words: ["knight", "paladin", "crusader", "warrior", "soldier", "guard", "wizard", "witch", "mage", "sorcerer", "sorceress", "warlock", "druid", "ninja", "shinobi", "assassin", "pirate", "buccaneer", "corsair", "astronaut", "spaceman", "cosmonaut", "skeleton", "zombie", "ghoul", "lich", "vampire", "king", "queen", "prince", "princess", "royal", "farmer", "builder", "chef", "cook", "doctor", "explorer", "adventurer", "ranger", "samurai", "viking", "gladiator", "monk", "elf", "dwarf", "orc", "goblin", "alien", "character", "humanoid", "person", "man", "woman", "child", "statue", "dummy", "mannequin", "puppet", "effigy", "corpse", "cadaver", "hero", "villain", "miner", "blacksmith", "fisher", "diver", "pilot", "captain"],
  },
  {
    id: "robot", category: "Robot", insertAs: "model", palette: "steel", build: buildRobot,
    words: ["robot", "mech", "droid", "android", "cyborg", "drone", "golem", "sentinel", "automaton", "quadcopter", "exosuit", "walker", "titan"],
  },
  {
    id: "dragon", category: "Creature", insertAs: "model", build: buildQuadruped,
    words: ["dragon", "wyvern", "drake", "griffin", "gryphon", "pegasus", "basilisk"],
  },
  {
    id: "dino", category: "Creature", insertAs: "model", build: buildDino,
    words: ["dinosaur", "dino", "trex", "tyrannosaurus", "raptor", "velociraptor", "triceratops", "stegosaurus", "brontosaurus"],
  },
  {
    id: "quadruped", category: "Creature", insertAs: "model", build: buildQuadruped,
    words: ["dog", "puppy", "cat", "kitten", "fox", "wolf", "husky", "corgi", "retriever", "bear", "panda", "koala", "horse", "pony", "unicorn", "stallion", "mare", "cow", "bull", "ox", "pig", "boar", "sheep", "goat", "lamb", "deer", "moose", "elk", "zebra", "lion", "lioness", "tiger", "leopard", "panther", "lynx", "rabbit", "bunny", "hare", "mouse", "rat", "hamster", "squirrel", "raccoon", "monkey", "elephant", "rhino", "hippo", "giraffe", "llama", "alpaca", "badger", "hedgehog", "otter", "beaver", "seal", "walrus", "mammoth"],
  },
  {
    id: "bird", category: "Creature", insertAs: "model", build: buildBird,
    words: ["bird", "owl", "eagle", "hawk", "falcon", "parrot", "macaw", "cockatoo", "penguin", "chicken", "rooster", "hen", "duck", "goose", "swan", "phoenix", "hummingbird", "crow", "raven", "dove", "pigeon", "seagull", "turkey", "peacock", "flamingo", "ostrich", "crane", "stork", "vulture"],
  },
  {
    id: "fish", category: "Creature", insertAs: "model", palette: "ocean", build: buildFish,
    words: ["fish", "shark", "whale", "orca", "dolphin", "porpoise", "koi", "goldfish", "carp", "tuna", "salmon", "swordfish", "stingray", "piranha", "clownfish", "anglerfish", "bass", "trout"],
  },
  {
    id: "serpent", category: "Creature", insertAs: "model", build: buildSerpent,
    words: ["snake", "serpent", "cobra", "python", "viper", "boa", "asp", "eel", "worm", "leech"],
  },
  {
    id: "insect", category: "Creature", insertAs: "model", build: buildInsect,
    words: ["spider", "tarantula", "scorpion", "crab", "lobster", "shrimp", "beetle", "ant", "bee", "wasp", "hornet", "butterfly", "moth", "dragonfly", "ladybug", "ladybird", "centipede", "millipede"],
  },
  {
    id: "blob", category: "Creature", insertAs: "model", build: buildBlob,
    words: ["slime", "blob", "ghost", "spirit", "phantom", "wraith", "jelly", "jellyfish", "squid", "octopus", "kraken", "axolotl", "frog", "toad", "turtle", "tortoise", "snail"],
  },
  {
    id: "tree", category: "Nature", insertAs: "model", palette: "forest", build: buildTree,
    words: ["tree", "oak", "pine", "palm", "birch", "willow", "maple", "spruce", "fir", "cedar", "redwood", "bush", "shrub", "hedge", "plant", "flower", "rose", "tulip", "daisy", "sunflower", "cactus", "succulent", "bamboo", "vine", "grass", "seaweed", "coral", "kelp", "sapling", "blossom"],
  },
  {
    id: "mushroom", category: "Nature", insertAs: "model", build: buildMushroom,
    words: ["mushroom", "toadstool", "fungus", "shroom"],
  },
  {
    id: "terrain", category: "Nature", insertAs: "model", palette: "sand", build: buildTerrain,
    words: ["rock", "boulder", "stone", "mountain", "volcano", "island", "iceberg", "hill", "cliff", "crater", "cave", "peak", "plateau", "asteroid", "meteor", "planet", "moon", "reef", "atoll"],
  },
  {
    id: "crystal", category: "Prop", insertAs: "model", palette: "royal", build: buildCrystal,
    words: ["crystal", "gem", "diamond", "shard", "geode", "quartz", "amethyst", "ruby", "emerald", "sapphire", "opal", "jewel", "pearl", "coin", "medallion", "key", "ring", "necklace", "amulet"],
  },
  {
    id: "fire", category: "Prop", insertAs: "model", build: buildFire,
    words: ["lantern", "lamp", "torch", "campfire", "bonfire", "candle", "firepit", "streetlamp", "chandelier", "fire"],
  },
  {
    id: "container", category: "Prop", insertAs: "model", build: buildContainer,
    words: ["crate", "box", "chest", "coffer", "barrel", "keg", "safe", "vault", "locker", "toolbox", "basket", "hamper", "trunk"],
  },
  {
    id: "vessel", category: "Prop", insertAs: "model", palette: "royal", build: buildVessel,
    words: ["pot", "jar", "bottle", "flask", "vase", "cauldron", "kettle", "teapot", "pitcher", "bowl", "bucket", "potion", "urn", "amphora", "goblet", "cup", "mug", "can", "tin", "trophy", "chalice", "jug", "pan"],
  },
  {
    id: "food", category: "Food", insertAs: "model", build: buildFood,
    words: ["pizza", "cake", "cupcake", "muffin", "donut", "doughnut", "pie", "cookie", "biscuit", "bread", "loaf", "toast", "apple", "pumpkin", "banana", "carrot", "sandwich", "burger", "hamburger", "cheeseburger", "taco", "sushi", "icecream", "popsicle", "lollipop", "candy", "egg", "cheese", "watermelon", "melon", "orange", "lemon", "strawberry", "cherry", "grape", "hotdog", "pretzel", "waffle", "pancake", "popcorn", "bagel", "peach", "tomato", "cookie"],
  },
  {
    id: "building", category: "Building", insertAs: "model", build: buildBuilding,
    words: ["house", "home", "cottage", "cabin", "hut", "shack", "shop", "store", "tavern", "inn", "bakery", "market", "stall", "cafe", "barn", "shed", "garage", "warehouse", "temple", "church", "chapel", "shrine", "altar", "pagoda", "building", "mansion", "villa", "lodge", "tower", "castle", "keep", "fortress", "palace", "lighthouse", "windmill", "clocktower", "bridge", "well", "fountain", "pond", "gate", "gateway", "fort"],
  },
  {
    id: "vehicle", category: "Vehicle", insertAs: "model", build: buildVehicle,
    words: ["car", "kart", "gokart", "truck", "lorry", "van", "bus", "jeep", "racecar", "racer", "boat", "ship", "sailboat", "canoe", "raft", "yacht", "galleon", "ferry", "submarine", "ark", "dinghy", "plane", "airplane", "aircraft", "jet", "glider", "helicopter", "blimp", "rocket", "missile", "spaceship", "spacecraft", "shuttle", "ufo", "tank", "apc", "bike", "bicycle", "motorcycle", "scooter", "train", "locomotive", "tram", "hoverboard", "sled", "wagon", "cart"],
  },
  {
    id: "furniture", category: "Prop", insertAs: "model", build: buildFurniture,
    words: ["chair", "stool", "throne", "seat", "table", "desk", "counter", "workbench", "bench", "bed", "cot", "hammock", "shelf", "bookshelf", "bookcase", "cabinet", "wardrobe", "dresser", "door", "fence", "railing", "picket", "sign", "signpost", "billboard"],
  },
  {
    id: "accessory", category: "Accessory", insertAs: "accessory", build: buildAccessory,
    words: ["hat", "cap", "tophat", "crown", "tiara", "circlet", "helmet", "helm", "wings", "wing", "backpack", "rucksack", "satchel", "glasses", "spectacles", "goggles", "sunglasses", "mask", "visor", "halo", "aureole", "ears", "tail", "scarf"],
  },
];

function detectSubject(prompt: string): { group: SubjectGroup; word: string } | null {
  const tokens = tokenize(headClause(prompt));
  let best: { group: SubjectGroup; word: string; index: number } | null = null;
  for (const group of SUBJECTS) {
    for (const word of group.words) {
      const index = tokens.lastIndexOf(word);
      if (index < 0) continue;
      if (!best || index > best.index || (index === best.index && word.length > best.word.length)) {
        best = { group, word, index };
      }
    }
  }
  return best ? { group: best.group, word: best.word } : null;
}

/* ------------------------------------------------------------------ */
/* Plan assembly.                                                      */
/* ------------------------------------------------------------------ */

const CATEGORY_HEIGHT: Record<string, number> = {
  Weapon: 4.4, Character: 5.2, Robot: 5.4, Creature: 3.6, Vehicle: 6.5,
  Building: 14, Prop: 4, Food: 2.2, Nature: 6, Accessory: 2.4,
};

function scaledShape(shape: SculptShape, factor: number, offset: Vec3): SculptShape {
  const point = (p: Vec3): Vec3 => [p[0] * factor + offset[0], p[1] * factor + offset[1], p[2] * factor + offset[2]];
  switch (shape.kind) {
    case "sphere": return { kind: "sphere", at: point(shape.at), radius: shape.radius * factor };
    case "ellipsoid": return { kind: "ellipsoid", at: point(shape.at), radii: [shape.radii[0] * factor, shape.radii[1] * factor, shape.radii[2] * factor], rot: shape.rot };
    case "box": return { kind: "box", at: point(shape.at), half: [shape.half[0] * factor, shape.half[1] * factor, shape.half[2] * factor], round: (shape.round ?? 0) * factor, rot: shape.rot };
    case "capsule": return { kind: "capsule", a: point(shape.a), b: point(shape.b), radius: shape.radius * factor };
    case "cone": return { kind: "cone", a: point(shape.a), b: point(shape.b), radius: shape.radius * factor, top: shape.top };
    case "torus": return { kind: "torus", at: point(shape.at), radius: shape.radius * factor, thickness: shape.thickness * factor, rot: shape.rot };
    default: return shape;
  }
}

function titleCase(value: string): string {
  return value.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/**
 * Turns a prompt into a plan in studs, ready for the field sampler. The same prompt and
 * detail always produce exactly the same plan and therefore the same mesh.
 */
export function buildSculptPlan(prompt: string, detail: SculptDetail): SculptPlan {
  const text = prompt.trim();
  if (!text) throw new Error("Describe the 3D model you want to create.");
  if (text.length > 800) throw new Error("Model descriptions must be 800 characters or shorter.");
  if (detail !== "Game-ready" && detail !== "Balanced" && detail !== "Detailed") {
    throw new Error("Choose a supported mesh detail level.");
  }

  const base = readDesign(text);
  const found = detectSubject(text);
  const explicitColor = tokenize(text).some((token) => COLOR_WORDS[token]);
  let design = base;
  if (found?.group.palette && !explicitColor) {
    const chosen = PALETTES[found.group.palette];
    if (chosen) design = { ...base, p: chosen, paletteName: chosen.name };
  }
  const context = ctxFor(design);
  const builder = found?.group.build ?? buildArtefact;
  let planned = builder(context);
  if (planned.length === 0) planned = buildArtefact(context);

  const droppedForDetail = detail === "Game-ready" ? planned.filter((part) => part.extra).length : 0;
  if (detail === "Game-ready") planned = planned.filter((part) => !part.extra);
  if (planned.length === 0) planned = buildArtefact(context);

  // A field with hundreds of parts is slower than it is prettier. Trim dressing first.
  let trimmed = 0;
  while (planned.length > 110) {
    let index = -1;
    for (let i = planned.length - 1; i >= 0; i -= 1) {
      if (planned[i].extra) { index = i; break; }
    }
    if (index < 0) break;
    planned.splice(index, 1);
    trimmed += 1;
  }
  while (planned.length > 110) {
    planned.pop();
    trimmed += 1;
  }

  // Normalise to studs: the model's own units become a real Roblox height.
  let low: Vec3 = [Infinity, Infinity, Infinity];
  let high: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const part of planned) {
    const box = shapeBoundsRaw(part.shape);
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis], box.min[axis]);
      high[axis] = Math.max(high[axis], box.max[axis]);
    }
  }
  if (!low.every(Number.isFinite)) throw new Error("The sculpt plan produced no usable geometry.");
  const sourceHeight = Math.max(0.001, high[1] - low[1]);
  const category = found?.group.category ?? "Prop";
  const insertAs: InsertAs = found?.group.insertAs ?? "model";
  const height = (insertAs === "tool" ? 4.4 : insertAs === "accessory" ? 2.4 : CATEGORY_HEIGHT[category] ?? 4) * design.scale * design.tall;
  const factor = height / sourceHeight;
  const offset: Vec3 = [-(low[0] + high[0]) * 0.5 * factor, -low[1] * factor, -(low[2] + high[2]) * 0.5 * factor];

  const parts: FieldPart[] = [];
  const labels: string[] = [];
  const materialColours = new Map<SculptMaterial, { total: Vec3; count: number }>();
  let finalLow: Vec3 = [Infinity, Infinity, Infinity];
  let finalHigh: Vec3 = [-Infinity, -Infinity, -Infinity];

  planned.forEach((part, index) => {
    const shape = scaledShape(part.shape, factor, offset);
    const box = shapeBoundsRaw(shape);
    for (let axis = 0; axis < 3; axis += 1) {
      finalLow[axis] = Math.min(finalLow[axis], box.min[axis]);
      finalHigh[axis] = Math.max(finalHigh[axis], box.max[axis]);
    }
    parts.push({
      shape,
      blend: Math.max(0, (part.blend ?? 0) * factor),
      subtract: part.subtract,
      // Noise is a real displacement, so it scales with the model, while its frequency is
      // measured in studs and therefore stays constant in world space.
      noise: Math.max(0, (part.noise ?? 0) * factor),
      noiseScale: (part.noiseScale ?? 1) / Math.max(0.0001, factor),
      seed: (design.seed + index * 7919) >>> 0,
    });
    labels.push(part.label);
    const held = materialColours.get(part.material) ?? { total: [0, 0, 0] as Vec3, count: 0 };
    held.total = [held.total[0] + part.color[0], held.total[1] + part.color[1], held.total[2] + part.color[2]];
    held.count += 1;
    materialColours.set(part.material, held);
  });

  const materials = [...materialColours.entries()]
    .map(([material, entry]) => ({
      material,
      color: [entry.total[0] / entry.count, entry.total[1] / entry.count, entry.total[2] / entry.count] as Vec3,
      parts: entry.count,
    }))
    .sort((a, b) => b.parts - a.parts);

  const notes: string[] = [];
  if (droppedForDetail > 0) notes.push(`Game-ready left out ${droppedForDetail} small trim pieces.`);
  if (trimmed > 0) notes.push(`Simplified ${trimmed} parts to keep the field fast to sample.`);
  if (found) notes.push(`Recognised as a ${category.toLowerCase()}: ${titleCase(found.word)}.`);
  else notes.push("No exact subject matched, so the prompt shaped a designed artefact.");

  const size = {
    x: Math.max(0.01, finalHigh[0] - finalLow[0]),
    y: Math.max(0.01, finalHigh[1] - finalLow[1]),
    z: Math.max(0.01, finalHigh[2] - finalLow[2]),
  };

  return {
    prompt: text,
    subject: found ? titleCase(subjectPhrase(text) || found.word) : titleCase(subjectPhrase(text) || "Artefact"),
    category,
    insertAs,
    paletteName: design.paletteName,
    targetHeight: height,
    size,
    parts,
    labels,
    skins: planned.map((part) => ({
      label: part.label,
      color: part.color,
      material: part.material,
      paint: part.paint ?? "mottle",
      paintStrength: part.paintStrength ?? 0.05,
    })),
    materials,
    notes,
  };
}

/** Local copy of the shape bounds, so the plan does not depend on the field module's layout. */
function shapeBoundsRaw(shape: SculptShape): { min: Vec3; max: Vec3 } {
  const radiusOf = (shape: SculptShape): { center: Vec3; radius: number } => {
    switch (shape.kind) {
      case "sphere": return { center: shape.at, radius: shape.radius };
      case "ellipsoid": return { center: shape.at, radius: Math.max(...shape.radii) };
      case "box": return { center: shape.at, radius: Math.hypot(shape.half[0], shape.half[1], shape.half[2]) };
      case "capsule": return { center: [(shape.a[0] + shape.b[0]) / 2, (shape.a[1] + shape.b[1]) / 2, (shape.a[2] + shape.b[2]) / 2], radius: Math.hypot(shape.b[0] - shape.a[0], shape.b[1] - shape.a[1], shape.b[2] - shape.a[2]) / 2 + shape.radius };
      case "cone": return { center: [(shape.a[0] + shape.b[0]) / 2, (shape.a[1] + shape.b[1]) / 2, (shape.a[2] + shape.b[2]) / 2], radius: Math.hypot(shape.b[0] - shape.a[0], shape.b[1] - shape.a[1], shape.b[2] - shape.a[2]) / 2 + Math.max(shape.radius, shape.radius * Math.max(shape.top, 0.01)) };
      case "torus": return { center: shape.at, radius: shape.radius + shape.thickness };
      default: return { center: [0, 0, 0], radius: 1 };
    }
  };
  const { center, radius } = radiusOf(shape);
  return { min: [center[0] - radius, center[1] - radius, center[2] - radius], max: [center[0] + radius, center[1] + radius, center[2] + radius] };
}


function buildContainer(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const chest = hasAny(words, ["chest", "treasure", "trunk", "coffer"]);
  const barrel = hasAny(words, ["barrel", "keg"]);
  const safe = hasAny(words, ["safe", "vault"]);
  const basket = hasAny(words, ["basket", "hamper"]);
  const locker = hasAny(words, ["locker", "cabinet", "toolbox", "toolchest"]);
  const parts: PlanPart[] = [];
  if (barrel) {
    parts.push(k.cone("Body", [0, 0.05, 0], [0, 1.05, 0], 0.42, 1.06, "wood", p.wood, { blend: 0.08, noise: 0.004 }));
    parts.push(k.cone("Belly", [0, 0.52, 0], [0, 0.62, 0], 0.46, 1, "wood", shade(p.wood, 1.02), { blend: 0.05 }));
    parts.push(k.ring("HoopLow", [0, 0.18, 0], 0.44, 0.035, undefined, "metal", p.metal, { blend: 0.01 }));
    parts.push(k.ring("HoopHigh", [0, 0.9, 0], 0.42, 0.035, undefined, "metal", p.metal, { blend: 0.01 }));
    parts.push(k.ring("HoopMid", [0, 0.55, 0], 0.47, 0.03, undefined, "metal", shade(p.metal, 0.86), { extra: true }));
    parts.push(k.cone("Lid", [0, 1.06, 0], [0, 1.14, 0], 0.39, 0.92, "wood", shade(p.wood, 0.9), { blend: 0.02 }));
    parts.push(k.ball("Tap", [0.44, 0.3, 0], 0.045, "metal", p.metal, { extra: true }));
    return parts;
  }
  if (safe) {
    parts.push(k.box("Body", [0, 0.62, 0], [0.46, 0.56, 0.4], 0.05, "metal", p.metal, { blend: 0.03 }));
    parts.push(k.box("Door", [0, 0.62, 0.42], [0.38, 0.46, 0.035], 0.02, "metal", shade(p.metal, 0.9), { blend: 0.02 }));
    parts.push(k.ring("Dial", [0, 0.7, 0.47], 0.11, 0.025, [Math.PI / 2, 0, 0], "metal", p.dark, { blend: 0.01 }));
    parts.push(k.caps("Handle", [-0.2, 0.6, 0.48], [0.0, 0.6, 0.48], 0.025, "metal", p.dark, { extra: true }));
    parts.push(...k.mirror([k.box("Leg", [0.34, 0.06, 0.3], [0.06, 0.06, 0.06], 0.015, "metal", p.dark, { extra: true })]));
    return parts;
  }
  if (basket) {
    parts.push(k.box("Body", [0, 0.34, 0], [0.42, 0.3, 0.3], 0.12, "wood", p.wood, { blend: 0.05, noise: 0.004 }));
    parts.push(k.ring("Rim", [0, 0.64, 0], 0.33, 0.035, undefined, "wood", shade(p.wood, 1.1), { blend: 0.01 }));
    for (let i = 0; i < 3; i += 1) parts.push(k.ring(`Weave${i}`, [0, 0.22 + i * 0.16, 0], 0.36 - i * 0.02, 0.018, undefined, "wood", shade(p.wood, 0.86), { extra: true }));
    parts.push(k.caps("Handle", [-0.36, 0.64, 0], [0.36, 0.64, 0], 0.035, "wood", p.wood, { blend: 0.01, extra: true }));
    if (features.has("flowers")) parts.push(...k.mirror([k.ball("Flower", [0.12, 0.7, 0.06], 0.07, "fabric", p.accent, { extra: true })]));
    return parts;
  }
  if (locker) {
    parts.push(k.box("Body", [0, 0.72, 0], [0.36, 0.66, 0.3], 0.04, "metal", p.primary, { blend: 0.03 }));
    parts.push(k.box("Door", [0, 0.72, 0.31], [0.3, 0.56, 0.02], 0.01, "metal", shade(p.primary, 1.04), { blend: 0.01 }));
    for (let i = 0; i < 3; i += 1) parts.push(k.box(`Vent${i}`, [0, 0.98 - i * 0.07, 0.335], [0.14, 0.012, 0.012], 0.004, "metal", p.dark, { extra: true }));
    parts.push(k.caps("Handle", [0.24, 0.72, 0.36], [0.24, 0.6, 0.36], 0.02, "metal", p.metal, { extra: true }));
    parts.push(...k.mirror([k.box("Feet", [0.28, 0.05, 0.22], [0.045, 0.05, 0.045], 0.01, "metal", p.dark, { extra: true })]));
    return parts;
  }
  if (chest) {
    parts.push(k.box("Base", [0, 0.34, 0], [0.5, 0.3, 0.34], 0.04, "wood", p.wood, { blend: 0.03, noise: 0.003 }));
    parts.push(k.ell("Lid", [0, 0.62, 0], [0.5, 0.24, 0.34], undefined, "wood", shade(p.wood, 1.04), { blend: 0.03 }));
    parts.push(k.box("LidCut", [0, 0.72, 0], [0.52, 0.12, 0.36], 0.02, "wood", shade(p.wood, 1.04), { subtract: true, blend: 0.01 }));
    parts.push(...k.mirror([k.box("Band", [0.28, 0.48, 0], [0.045, 0.4, 0.36], 0.01, "metal", p.metal, { blend: 0.01 })]));
    parts.push(k.ring("Lock", [0, 0.56, 0.36], 0.075, 0.025, [Math.PI / 2, 0, 0], "gold", hsl(45, 0.6, 0.5), { blend: 0.01 }));
    parts.push(k.box("LockPlate", [0, 0.5, 0.37], [0.09, 0.1, 0.03], 0.01, "gold", hsl(45, 0.58, 0.48), { extra: true }));
    parts.push(...k.mirror([k.box("Foot", [0.38, 0.05, 0.24], [0.07, 0.05, 0.07], 0.015, "metal", p.dark, { extra: true })]));
    if (features.has("gems")) parts.push(k.ball("ChestGem", [0, 0.64, 0.37], 0.05, "neon", p.glow, { extra: true }));
    return parts;
  }
  // Crate family.
  parts.push(k.box("Core", [0, 0.52, 0], [0.46, 0.46, 0.46], 0.035, "wood", p.wood, { blend: 0.03, noise: 0.002 }));
  for (let i = 0; i < 4; i += 1) {
    parts.push(k.box(`Slat${i}`, [0, 0.24 + i * 0.19, 0.47], [0.45, 0.075, 0.018], 0.008, "wood", shade(p.wood, i % 2 ? 1.08 : 0.94), { extra: true }));
  }
  parts.push(...k.mirror([k.box("EdgeBand", [0.47, 0.52, 0], [0.02, 0.4, 0.4], 0.006, "metal", p.metal, { extra: true })]));
  parts.push(k.box("TopBand", [0, 0.98, 0], [0.47, 0.02, 0.47], 0.006, "metal", p.metal, { extra: true }));
  parts.push(k.box("BottomBand", [0, 0.05, 0], [0.47, 0.02, 0.47], 0.006, "metal", p.metal, { extra: true }));
  parts.push(k.box("LockPlate", [0, 0.55, 0.48], [0.09, 0.11, 0.02], 0.01, "metal", p.accent, { blend: 0.01 }));
  if (features.has("gems") || /\b(sci[- ]?fi|supply|hazard|glowing)\b/.test(d.text)) {
    parts.push(k.box("HazardStripe", [0, 0.8, 0.49], [0.34, 0.025, 0.012], 0.004, "neon", p.glow, { extra: true }));
    parts.push(k.ball("CrateLight", [0.3, 0.72, 0.49], 0.03, "neon", p.glow, { extra: true }));
  }
  return parts;
}

function buildVessel(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const mug = hasAny(words, ["mug", "cup", "goblet", "chalice", "trophy", "glass"]);
  const vase = hasAny(words, ["vase", "urn", "amphora", "pitcher", "jug", "teapot", "kettle"]);
  const cauldron = hasAny(words, ["cauldron", "pot", "bowl", "bucket", "pan"]);
  const jar = hasAny(words, ["jar", "can", "tin", "bottle", "flask", "potion", "vial"]);
  const parts: PlanPart[] = [];
  if (mug) {
    const goblet = hasAny(words, ["goblet", "chalice", "trophy"]);
    parts.push(k.cone("Cup", [0, 0.48, 0], [0, 0.98, 0], 0.34, 0.9, "plastic", p.primary, { blend: 0.05 }));
    parts.push(k.ring("Rim", [0, 0.96, 0], 0.3, 0.035, undefined, "plastic", shade(p.primary, 1.08), { blend: 0.01 }));
    parts.push(k.cone("Drink", [0, 0.9, 0], [0, 0.98, 0], 0.28, 1, "water", hsl(28, 0.5, 0.34), { blend: 0.02 }));
    if (goblet) {
      parts.push(k.caps("Stem", [0, 0.24, 0], [0, 0.56, 0], 0.055, "gold", hsl(45, 0.62, 0.52), { blend: 0.02 }));
      parts.push(k.cone("Base", [0, 0.04, 0], [0, 0.14, 0], 0.24, 0.85, "gold", hsl(45, 0.58, 0.5), { blend: 0.03 }));
    } else {
      parts.push(k.cone("Bottom", [0, 0.16, 0], [0, 0.42, 0], 0.3, 0.92, "plastic", shade(p.primary, 0.92), { blend: 0.04 }));
      parts.push(k.ring("Handle", [0.34, 0.7, 0], 0.14, 0.045, [Math.PI / 2, 0, 0], "plastic", shade(p.primary, 1.02), { blend: 0.02 }));
    }
    if (hasAny(words, ["tea", "coffee"])) parts.push(k.ring("Steam", [0, 1.18, 0], 0.06, 0.015, undefined, "fabric", p.light, { extra: true }));
    return parts;
  }
  if (cauldron) {
    parts.push(k.ell("Pot", [0, 0.46, 0], [0.5, 0.42, 0.5], undefined, "metal", p.dark, { blend: 0.08 }));
    parts.push(k.ring("Rim", [0, 0.76, 0], 0.4, 0.05, undefined, "metal", p.metal, { blend: 0.02 }));
    parts.push(k.cone("Brew", [0, 0.72, 0], [0, 0.79, 0], 0.35, 1, "neon", p.glow, { blend: 0.02 }));
    parts.push(...k.mirror([k.caps("Leg", [0.3, 0.2, 0.2], [0.38, 0.02, 0.26], 0.055, "metal", p.dark, { blend: 0.02 })]));
    parts.push(...k.mirror([k.ring("Handle", [0.5, 0.62, 0], 0.11, 0.03, [Math.PI / 2, 0, 0], "metal", p.metal, { extra: true })]));
    if (features.has("fire") || /\b(fire|flame|burning)\b/.test(d.text)) parts.push(...k.mirror([k.cone("Flame", [0.1, 0.1, 0.1], [0.16, 0.34, 0.14], 0.08, 0.05, "neon", p.glow, { extra: true })]));
    return parts;
  }
  if (jar) {
    const potion = hasAny(words, ["potion", "vial", "flask"]);
    // A Roblox MeshPart has one opaque surface, so a transparent bottle would hide its own
    // potion. The body carries the brew's colour instead, with a glass highlight on top.
    parts.push(k.ell("Belly", [0, 0.42, 0], [0.35, 0.44, 0.35], undefined, "gem", p.primary, { blend: 0.08 }));
    parts.push(k.cone("Neck", [0, 0.8, 0], [0, 0.98, 0], 0.115, 0.95, "glass", [0.76, 0.88, 0.94], { blend: 0.02 }));
    parts.push(k.cone("Cork", [0, 0.96, 0], [0, 1.06, 0], 0.09, 0.9, "wood", p.wood, { blend: 0.01 }));
    parts.push(k.ring("Collar", [0, 0.84, 0], 0.12, 0.018, undefined, "gold", hsl(45, 0.6, 0.55), { extra: true }));

    return parts;
  }
  // Vase / pitcher family.
  const teapot = hasAny(words, ["teapot", "kettle"]);
  parts.push(k.ell("Base", [0, 0.24, 0], [0.34, 0.22, 0.34], undefined, /\b(stone|clay|earthen)\b/.test(d.text) ? "stone" : "plastic", shade(p.primary, 0.92), { blend: 0.05 }));
  parts.push(k.ell("Belly", [0, 0.56, 0], [0.42, 0.36, 0.42], undefined, "plastic", p.primary, { blend: 0.08, paint: "mottle", paintStrength: 0.04 }));
  parts.push(k.cone("Neck", [0, 0.84, 0], [0, 1.08, 0], 0.22, 0.8, "plastic", shade(p.primary, 1.02), { blend: 0.04 }));
  parts.push(k.ring("Lip", [0, 1.08, 0], 0.19, 0.035, undefined, "plastic", shade(p.primary, 1.1), { blend: 0.01 }));
  if (teapot) {
    parts.push(k.cone("Spout", [0.3, 0.6, 0.1], [0.62, 0.82, 0.16], 0.08, 0.5, "plastic", shade(p.primary, 1.03), { blend: 0.03 }));
    parts.push(k.ring("Handle", [-0.38, 0.66, 0], 0.16, 0.045, [Math.PI / 2, 0, 0], "plastic", p.primary, { blend: 0.02 }));
    parts.push(k.ball("LidKnob", [0, 1.16, 0], 0.06, "plastic", p.accent, { extra: true }));
  } else if (hasAny(words, ["pitcher", "jug"])) {
    parts.push(k.ring("Handle", [-0.4, 0.62, 0], 0.16, 0.045, [Math.PI / 2, 0, 0], "plastic", p.primary, { blend: 0.02 }));
    parts.push(k.cone("Lip", [0.16, 1.04, 0.1], [0.26, 1.14, 0.14], 0.06, 0.4, "plastic", shade(p.primary, 1.06), { extra: true }));
  }
  if (features.has("flowers") || hasAny(words, ["flower", "rose", "tulip"])) {
    for (let i = 0; i < 3; i += 1) {
      const a = (i / 3) * Math.PI * 2;
      parts.push(k.caps(`Stem${i}`, [0, 1.02, 0], [Math.cos(a) * 0.16, 1.4 + i * 0.06, Math.sin(a) * 0.16], 0.018, "leaf", p.leaf, { extra: true }));
      parts.push(k.ball(`Bloom${i}`, [Math.cos(a) * 0.16, 1.44 + i * 0.06, Math.sin(a) * 0.16], 0.08, "fabric", i === 1 ? p.accent : p.secondary, { extra: true }));
    }
  }
  return parts;
}

/** Fish and other swimmers. */
function buildFish(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const c = d.chunky;
  const shark = hasAny(words, ["shark"]);
  const whale = hasAny(words, ["whale", "orca"]);
  const dolphin = hasAny(words, ["dolphin", "porpoise"]);
  const koi = hasAny(words, ["koi", "goldfish", "carp"]);
  const bodyY = whale ? 0.7 : 0.66;
  const bodyR = (whale ? 0.36 : shark ? 0.22 : 0.24) * c;
  const bodyLen = whale ? 0.62 : shark ? 0.5 : 0.42;
  const parts: PlanPart[] = [];
  parts.push(k.ell("Body", [0, bodyY, 0], [bodyR, bodyR * 0.95, bodyLen], undefined, "fur", p.primary, { blend: 0.1, paint: koi ? "spots" : "gradient", paintStrength: 0.14 }));
  parts.push(k.ell("Belly", [0, bodyY - bodyR * 0.42, 0.02], [bodyR * 0.8, bodyR * 0.5, bodyLen * 0.85], undefined, "fur", shade(p.light, 1.02), { blend: 0.06, extra: true }));
  parts.push(k.ball("Head", [0, bodyY, bodyLen * 0.78], bodyR * 0.82, "fur", p.primary, { blend: 0.06 }));
  if (shark || dolphin) {
    parts.push(k.cone("Snout", [0, bodyY - 0.01, bodyLen * 1.02], [0, bodyY - 0.03, bodyLen * (shark ? 1.48 : 1.35)], bodyR * (shark ? 0.55 : 0.38), 0.15, "fur", shade(p.primary, 1.02), { blend: 0.04 }));
  } else if (!whale) {
    parts.push(k.ball("Mouth", [0, bodyY - bodyR * 0.28, bodyLen * 1.16], bodyR * 0.2, "plastic", shade(p.dark, 0.8), { blend: 0.02 }));
  }
  parts.push(...k.mirror([k.ball("Eye", [bodyR * 0.62, bodyY + bodyR * 0.22, bodyLen * 0.86], bodyR * 0.16, "plastic", p.dark)]));
  if (whale) parts.push(k.ring("Blowhole", [0, bodyY + bodyR * 0.92, bodyLen * 0.35], bodyR * 0.16, bodyR * 0.05, [Math.PI / 2, 0, 0], "plastic", shade(p.primary, 0.7), { extra: true }));

  const tailLen = bodyLen * (whale ? 0.7 : 0.55);
  if (whale) {
    parts.push(k.ell("Fluke", [0, bodyY, -bodyLen * 1.12], [bodyR * 1.5, bodyR * 0.12, tailLen * 0.42], [0.15, 0, 0], "fur", shade(p.primary, 0.98), { blend: 0.05 }));
  } else {
    parts.push(k.cone("TailRoot", [0, bodyY, -bodyLen * 0.94], [0, bodyY, -bodyLen * 1.18], bodyR * 0.4, 0.38, "fur", shade(p.primary, 0.96), { blend: 0.04 }));
    parts.push(...k.mirror([k.ell("TailFin", [0.12, bodyY + 0.02, -bodyLen * 1.3], [0.16, 0.02, tailLen * 0.55], [0, -0.45, 0.55], "fur", shade(p.secondary, 0.95), { blend: 0.02 })]));
  }
  const dorsal = shark ? 0.42 : 0.22;
  parts.push(k.ell("DorsalFin", [0, bodyY + bodyR * 0.92, -bodyLen * 0.1], [0.04, dorsal * 0.5, bodyLen * 0.35], [0.1, 0, -0.15], "fur", shade(p.primary, 1.04), { blend: 0.03 }));
  parts.push(...k.mirror([k.ell("SideFin", [bodyR * 0.85, bodyY - bodyR * 0.15, bodyLen * 0.3], [0.22, 0.03, 0.12], [0, -0.4, 0.2], "fur", shade(p.secondary, 0.96), { blend: 0.03 })]));
  if (shark) {
    parts.push(...k.mirror([k.box("Gill", [bodyR * 0.72, bodyY + 0.02, bodyLen * 0.5], [0.012, 0.08, 0.012], 0.004, "plastic", shade(p.dark, 0.8), { extra: true })]));
    parts.push(...k.mirror([k.cone("Tooth", [0.05, bodyY - 0.05, bodyLen * 1.28], [0.06, bodyY - 0.1, bodyLen * 1.26], 0.014, 0.1, "bone", p.bone, { extra: true })]));
  }
  if (features.has("crown")) {
    parts.push(k.ring("Crown", [0, bodyY + bodyR * 0.8, bodyLen * 0.6], bodyR * 0.4, 0.03, [Math.PI / 2, 0, 0], "gold", hsl(45, 0.65, 0.52), { extra: true }));
  }
  return parts;
}

/** Snakes, eels and worms: a tapering chain of spheres along a curve. */
function buildSerpent(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const cobra = hasAny(words, ["cobra", "viper", "asp"]);
  const seg = 15;
  const parts: PlanPart[] = [];
  const bodyR = 0.13 * d.chunky;
  for (let i = 0; i < seg; i += 1) {
    const t = i / (seg - 1);
    const angle = t * Math.PI * 2.4;
    const x = Math.sin(angle) * 0.24 * (1 - t * 0.2);
    const z = 0.55 - t * 1.25;
    const lift = cobra ? Math.max(0, t - 0.62) * 1.4 : 0;
    const y = 0.13 + lift + Math.sin(angle * 2) * 0.015;
    const radius = bodyR * (1 - t * 0.55);
    parts.push(k.ball(`Body${i}`, [x, y, z], radius, "fur", p.primary, { blend: i === 0 ? 0.02 : radius * 1.1, paint: "mottle", paintStrength: 0.07 }));
  }
  const headT = 1;
  const headX = Math.sin(headT * Math.PI * 2.4) * 0.19;
  const headY = 0.13 + (cobra ? 1.4 : 0) + 0.03;
  const headZ = 0.55 - 1.25;
  parts.push(k.ell("Head", [headX, headY + 0.03, headZ - 0.08], [bodyR * 1.5, bodyR * 1.05, bodyR * 1.9], undefined, "fur", shade(p.primary, 1.03), { blend: 0.05 }));
  parts.push(...k.mirror([k.ball("Eye", [headX + bodyR * 0.65, headY + 0.07, headZ - 0.12], bodyR * 0.25, "neon", p.glow)]));
  parts.push(k.cone("Snout", [headX, headY, headZ - 0.28], [headX, headY - 0.01, headZ - 0.42], bodyR * 0.55, 0.3, "fur", shade(p.primary, 1.04), { blend: 0.03 }));
  parts.push(k.caps("Tongue", [headX, headY - 0.02, headZ - 0.38], [headX, headY - 0.04, headZ - 0.56], 0.012, "plastic", hsl(350, 0.7, 0.55), { extra: true }));
  if (cobra) {
    parts.push(k.ell("Hood", [headX, headY - 0.16, headZ + 0.02], [0.24, 0.2, 0.1], [0.2, 0, 0], "fur", shade(p.primary, 0.95), { blend: 0.05, paint: "spots", paintStrength: 0.1 }));
  }
  if (features.has("wings")) {
    parts.push(...k.mirror([k.ell("Wing", [0.2, 0.45, -0.3], [0.3, 0.18, 0.05], [0, -0.4, 0.3], "fabric", p.accent, { blend: 0.02 })]));
  }
  if (features.has("horns")) {
    parts.push(...k.mirror([k.cone("Horn", [headX + 0.04, headY + 0.12, headZ - 0.06], [headX + 0.09, headY + 0.3, headZ - 0.1], 0.03, 0.12, "bone", p.bone, { extra: true })]));
  }
  return parts;
}

/** Spiders, crabs, bees and beetles. */
function buildInsect(d: DesignContext): PlanPart[] {
  const { k, p, words } = d;
  const spider = hasAny(words, ["spider", "tarantula"]);
  const crab = hasAny(words, ["crab", "lobster", "shrimp"]);
  const scorpion = hasAny(words, ["scorpion"]);
  const bee = hasAny(words, ["bee", "wasp", "hornet"]);
  const ladybug = hasAny(words, ["ladybug", "ladybird"]);
  const bodyY = bee ? 0.5 : 0.4;
  const parts: PlanPart[] = [];
  const shell = crab ? shade(p.primary, 0.9) : p.primary;
  parts.push(k.ell("Abdomen", [0, bodyY, -0.18], [0.2, 0.15, 0.26], undefined, "fur", shell, { blend: 0.08, paint: bee || ladybug ? "stripes" : "mottle", paintStrength: 0.16 }));
  parts.push(k.ell("Thorax", [0, bodyY + 0.01, 0.12], [0.16, 0.13, 0.18], undefined, "fur", shade(p.primary, 1.05), { blend: 0.06 }));
  parts.push(k.ball("Head", [0, bodyY + 0.04, 0.3], 0.12, "fur", shade(p.primary, 1.02), { blend: 0.05 }));
  parts.push(...k.mirror([
    k.ball("Eye", [0.055, bodyY + 0.08, 0.39], 0.035, "plastic", p.dark),
    k.ball("SmallEye", [0.1, bodyY + 0.12, 0.34], 0.02, "plastic", shade(p.dark, 1.1), { extra: true }),
  ]));
  if (bee) {
    parts.push(...k.mirror([k.ell("Wing", [0.14, bodyY + 0.16, 0], [0.16, 0.02, 0.22], [0, -0.3, 0.3], "glass", [0.82, 0.9, 0.95], { blend: 0.01 })]));
    parts.push(...k.mirror([k.cone("Antenna", [0.05, bodyY + 0.14, 0.36], [0.1, bodyY + 0.3, 0.44], 0.012, 0.2, "plastic", p.dark, { extra: true })]));
    parts.push(k.cone("Stinger", [0, bodyY, -0.42], [0, bodyY - 0.02, -0.55], 0.05, 0.05, "plastic", p.dark, { extra: true }));
  }
  const pairs = spider ? 4 : 4;
  for (let pair = 0; pair < pairs; pair += 1) {
    const z = 0.18 - pair * 0.12;
    parts.push(...k.mirror([
      k.caps(`LegA${pair}`, [0.13, bodyY, z], [spider ? 0.38 : 0.28, bodyY + (spider ? 0.18 : 0.05), z + 0.1], 0.035, "fur", shade(p.primary, 0.92), { blend: 0.02 }),
      k.caps(`LegB${pair}`, [spider ? 0.38 : 0.28, bodyY + (spider ? 0.18 : 0.05), z + 0.1], [spider ? 0.5 : 0.4, 0.03, z + 0.16], 0.022, "fur", shade(p.primary, 0.88), { blend: 0.02 }),
    ]));
  }
  if (crab) {
    parts.push(...k.mirror([
      k.caps("Arm", [0.16, bodyY, 0.3], [0.36, bodyY + 0.12, 0.46], 0.05, "fur", shell, { blend: 0.02 }),
      k.ell("Claw", [0.4, bodyY + 0.15, 0.52], [0.1, 0.06, 0.16], [0, -0.3, 0], "fur", shade(p.primary, 1.02), { blend: 0.02 }),
      k.cone("ClawJaw", [0.44, bodyY + 0.2, 0.62], [0.5, bodyY + 0.22, 0.7], 0.045, 0.2, "fur", shade(p.dark, 1.2), { extra: true }),
    ]));
  }
  if (scorpion) {
    let from: Vec3 = [0, bodyY + 0.12, -0.4];
    for (let i = 0; i < 4; i += 1) {
      const to: Vec3 = [0, from[1] + 0.18, from[2] + 0.16];
      parts.push(k.caps(`Tail${i}`, from, to, 0.075 - i * 0.012, "fur", shade(p.primary, 0.94), { blend: 0.02 }));
      from = to;
    }
    parts.push(k.cone("Stinger", [0, from[1] + 0.02, from[2] + 0.06], [0, from[1] + 0.12, from[2] + 0.16], 0.05, 0.1, "neon", p.glow, { blend: 0.01 }));
    parts.push(...k.mirror([k.ell("Pincer", [0.24, bodyY, 0.36], [0.09, 0.05, 0.13], [0, -0.3, 0], "fur", shell, { blend: 0.02 })]));
  }
  return parts;
}

/** Slimes, ghosts, octopuses and other soft bodies. */
function buildBlob(d: DesignContext): PlanPart[] {
  const { k, p, features, words } = d;
  const ghost = hasAny(words, ["ghost", "spirit", "phantom", "wraith"]);
  const octopus = hasAny(words, ["octopus", "squid", "kraken"]);
  const jelly = hasAny(words, ["jellyfish", "jelly"]);
  const frog = hasAny(words, ["frog", "toad"]);
  const turtle = hasAny(words, ["turtle", "tortoise"]);
  const axolotl = hasAny(words, ["axolotl"]);
  const parts: PlanPart[] = [];
  const bodyY = ghost || octopus || jelly ? 0.62 : frog ? 0.3 : turtle ? 0.32 : 0.34;
  const bodyR = (frog ? 0.3 : turtle ? 0.31 : 0.3) * d.chunky;
  parts.push(k.ell("Body", [0, bodyY, 0], [bodyR, bodyY * 1.05, bodyR * 0.95], undefined, "fur", p.primary, { blend: 0.2, noise: 0.012, paint: "mottle", paintStrength: 0.05 }));
  if (jelly) {
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(k.caps(`Tentacle${i}`, [Math.cos(a) * bodyR * 0.6, bodyY - 0.1, Math.sin(a) * bodyR * 0.6], [Math.cos(a) * bodyR * 0.75, 0.02, Math.sin(a) * bodyR * 0.75], 0.035, "fabric", p.secondary, { blend: 0.03, extra: i > 4 }));
    }
    parts.push(k.ell("Bell", [0, bodyY + 0.14, 0], [bodyR, bodyY * 0.5, bodyR], undefined, "glass", [0.82, 0.9, 0.96], { blend: 0.04 }));
  } else if (octopus) {
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      const root: Vec3 = [Math.cos(a) * bodyR * 0.55, bodyY - bodyR * 0.55, Math.sin(a) * bodyR * 0.55];
      const mid: Vec3 = [Math.cos(a) * bodyR * 1.05, root[1] - 0.08, Math.sin(a) * bodyR * 1.05];
      const tip: Vec3 = [Math.cos(a) * bodyR * 1.2, 0.02, Math.sin(a) * bodyR * 1.2];
      parts.push(k.caps(`TentacleA${i}`, root, mid, 0.055, "fur", p.primary, { blend: 0.03, extra: i > 4 }));
      parts.push(k.caps(`TentacleB${i}`, mid, tip, 0.03, "fur", shade(p.primary, 0.94), { blend: 0.02, extra: i > 4 }));
    }
  } else if (frog) {
    parts.push(...k.mirror([
      k.ball("Eye", [0.11, bodyY + bodyR * 0.85, bodyR * 0.5], 0.075, "plastic", p.light),
      k.ball("Pupil", [0.11, bodyY + bodyR * 0.85, bodyR * 0.58], 0.032, "plastic", p.dark, { extra: true }),
      k.ell("Foot", [bodyR * 0.85, 0.05, bodyR * 0.4], [0.14, 0.04, 0.16], undefined, "fur", shade(p.primary, 0.96), { blend: 0.02 }),
    ]));
    parts.push(k.box("Mouth", [0, bodyY - 0.02, bodyR * 0.82], [0.12, 0.012, 0.014], 0.005, "plastic", p.dark));
  } else if (turtle) {
    parts.push(k.ell("Shell", [0, bodyY + 0.06, -0.02], [bodyR * 1.08, bodyY * 0.72, bodyR * 1.02], undefined, "stone", p.stone, { blend: 0.04, paint: "spots", paintStrength: 0.13 }));
    parts.push(k.ball("Head", [0, bodyY - 0.02, bodyR * 0.92], bodyR * 0.34, "skin", shade(p.leaf, 1.1), { blend: 0.04 }));
    parts.push(...k.mirror([
      k.ball("Eye", [0.07, bodyY + 0.02, bodyR * 1.04], 0.025, "plastic", p.dark),
      k.caps("Leg", [bodyR * 0.72, bodyY - 0.1, 0], [bodyR * 0.9, 0.03, 0.02], 0.055, "skin", shade(p.leaf, 1.05), { blend: 0.02 }),
    ]));
  } else if (axolotl) {
    parts.push(k.ell("Head", [0, bodyY + 0.1, 0.2], [bodyR * 0.55, bodyR * 0.45, bodyR * 0.5], undefined, "skin", p.primary, { blend: 0.06 }));
    parts.push(...k.mirror([
      k.ball("Eye", [0.11, bodyY + 0.16, 0.32], 0.025, "plastic", p.dark),
      k.cone("Gill", [0.16, bodyY + 0.14, 0.16], [0.32, bodyY + 0.24, 0.1], 0.03, 0.1, "fabric", p.accent, { blend: 0.02 }),
      k.cone("Gill2", [0.16, bodyY + 0.1, 0.12], [0.3, bodyY + 0.02, 0.06], 0.025, 0.1, "fabric", p.accent, { blend: 0.02, extra: true }),
    ]));
    parts.push(k.ell("Tail", [0, bodyY, -0.3], [bodyR * 0.4, bodyR * 0.2, bodyR * 0.55], undefined, "skin", shade(p.primary, 1.04), { blend: 0.04 }));
  } else {
    parts.push(...k.mirror([k.ball("Eye", [bodyR * 0.34, bodyY + bodyR * 0.42, bodyR * 0.8], bodyR * 0.11, "plastic", p.dark)]));
    parts.push(k.box("Mouth", [0, bodyY, bodyR * 0.94], [bodyR * 0.24, bodyR * 0.035, 0.012], 0.006, "plastic", p.dark));
  }
  if (ghost) {
    parts.push(k.cone("Tail", [0, bodyY - bodyR * 0.7, 0], [0, 0.02, 0], bodyR * 0.85, 0.05, "fabric", shade(p.light, 1.03), { blend: 0.08, noise: 0.01 }));
  }
  if (features.has("crown")) parts.push(k.ring("Crown", [0, bodyY + bodyR * 0.9, 0], bodyR * 0.5, 0.03, undefined, "gold", hsl(45, 0.65, 0.52), { extra: true }));
  return parts;
}

