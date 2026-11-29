/**
 * Research-first shape planning.
 *
 * The reference lookup already fetches what a subject is and what it looks like. This module
 * reads that description for structure: which parts exist, how many there are, what they are
 * made of, and whether the thing is a person, a creature, a building, a vehicle, a vessel or a
 * made object. The geometry is then assembled from those facts. There is no per-subject table
 * here; a subject the app has never seen works as long as its description names parts.
 */
import type { Design, Shape } from "./meshMaker";
import type { StudyApplication } from "./subjectStudy";

type V3 = [number, number, number];
type Rgb = [number, number, number];
type Surface = Shape["surface"];
type Paint = Shape["paint"];

type ResearchLayout =
  | "panel"
  | "building"
  | "boat"
  | "aircraft"
  | "vehicle"
  | "fish"
  | "insect"
  | "bird"
  | "biped"
  | "quadruped"
  | "snake"
  | "plant"
  | "mushroom"
  | "food"
  | "vessel"
  | "tool"
  | "machine"
  | "umbrella"
  | "object";

type Read = {
  prompt: string;
  text: string;
  layout: ResearchLayout;
  has: (pattern: RegExp) => boolean;
  part: (name: string) => boolean;
  count: (name: string, fallback: number) => number;
};

const solid = (color: Rgb): Paint => () => color;
const shade = (color: Rgb, factor: number): Rgb => [
  Math.min(255, Math.max(0, color[0] * factor)),
  Math.min(255, Math.max(0, color[1] * factor)),
  Math.min(255, Math.max(0, color[2] * factor)),
];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const WHITE: Rgb = [236, 236, 230];
const METAL: Rgb = [158, 166, 176];
const WOOD: Rgb = [112, 76, 44];
const STONE: Rgb = [132, 134, 138];
const LEAF: Rgb = [66, 138, 70];
const DARK: Rgb = [32, 32, 36];

function unrotate(point: V3, rot: V3): V3 {
  let [x, y, z] = point;
  const cz = Math.cos(-rot[2]), sz = Math.sin(-rot[2]);
  [x, y] = [x * cz - y * sz, x * sz + y * cz];
  const cy = Math.cos(-rot[1]), sy = Math.sin(-rot[1]);
  [x, z] = [x * cy + z * sy, -x * sy + z * cy];
  const cx = Math.cos(-rot[0]), sx = Math.sin(-rot[0]);
  [y, z] = [y * cx - z * sx, y * sx + z * cx];
  return [x, y, z];
}

function rotatedBounds(at: V3, half: V3, rot: V3): { min: V3; max: V3 } {
  if (!rot[0] && !rot[1] && !rot[2]) {
    return { min: [at[0] - half[0], at[1] - half[1], at[2] - half[2]], max: [at[0] + half[0], at[1] + half[1], at[2] + half[2]] };
  }
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  const cx = Math.cos(rot[0]), sx = Math.sin(rot[0]);
  const cy = Math.cos(rot[1]), sy = Math.sin(rot[1]);
  const cz = Math.cos(rot[2]), sz = Math.sin(rot[2]);
  for (const ox of [-half[0], half[0]]) {
    for (const oy of [-half[1], half[1]]) {
      for (const oz of [-half[2], half[2]]) {
        let x = ox, y = oy, z = oz;
        [y, z] = [y * cx - z * sx, y * sx + z * cx];
        [x, z] = [x * cy + z * sy, -x * sy + z * cy];
        [x, y] = [x * cz - y * sz, x * sz + y * cz];
        const point = [at[0] + x, at[1] + y, at[2] + z];
        for (let axis = 0; axis < 3; axis += 1) {
          min[axis] = Math.min(min[axis], point[axis]);
          max[axis] = Math.max(max[axis], point[axis]);
        }
      }
    }
  }
  return { min, max };
}

function box(name: string, at: V3, size: V3, paint: Paint, options: { round?: number; rot?: V3 } = {}): Shape {
  const half: V3 = [size[0] / 2, size[1] / 2, size[2] / 2];
  const rot = options.rot ?? [0, 0, 0];
  const round = Math.max(0, Math.min(options.round ?? 0, Math.min(half[0], half[1], half[2]) * 0.9));
  const inner: V3 = [half[0] - round, half[1] - round, half[2] - round];
  const bounds = rotatedBounds(at, half, rot);
  return {
    name,
    paint,
    min: bounds.min,
    max: bounds.max,
    sdf: (point: V3) => {
      const local = unrotate([point[0] - at[0], point[1] - at[1], point[2] - at[2]], rot);
      const qx = Math.abs(local[0]) - inner[0];
      const qy = Math.abs(local[1]) - inner[1];
      const qz = Math.abs(local[2]) - inner[2];
      const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0));
      const inside = Math.min(Math.max(qx, Math.max(qy, qz)), 0);
      return outside + inside - round;
    },
    surface: "plain",
  };
}

function ball(name: string, at: V3, radii: V3, paint: Paint): Shape {
  const small = Math.min(radii[0], radii[1], radii[2]);
  return {
    name,
    paint,
    min: [at[0] - radii[0], at[1] - radii[1], at[2] - radii[2]],
    max: [at[0] + radii[0], at[1] + radii[1], at[2] + radii[2]],
    sdf: (point: V3) => {
      const x = (point[0] - at[0]) / radii[0];
      const y = (point[1] - at[1]) / radii[1];
      const z = (point[2] - at[2]) / radii[2];
      return (Math.hypot(x, y, z) - 1) * small;
    },
    surface: "plain",
  };
}

function limb(name: string, a: V3, b: V3, radius: number, paint: Paint): Shape {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const lengthSq = dx * dx + dy * dy + dz * dz || 1;
  return {
    name,
    paint,
    min: [Math.min(a[0], b[0]) - radius, Math.min(a[1], b[1]) - radius, Math.min(a[2], b[2]) - radius],
    max: [Math.max(a[0], b[0]) + radius, Math.max(a[1], b[1]) + radius, Math.max(a[2], b[2]) + radius],
    sdf: (point: V3) => {
      const px = point[0] - a[0], py = point[1] - a[1], pz = point[2] - a[2];
      const t = Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / lengthSq));
      return Math.hypot(px - dx * t, py - dy * t, pz - dz * t) - radius;
    },
    surface: "plain",
  };
}

function cone(name: string, at: V3, radius: number, height: number, paint: Paint, rot: V3 = [0, 0, 0]): Shape {
  const bounds = rotatedBounds(at, [radius, height / 2, radius], rot);
  return {
    name,
    paint,
    min: bounds.min,
    max: bounds.max,
    sdf: (point: V3) => {
      const local = unrotate([point[0] - at[0], point[1] - at[1], point[2] - at[2]], rot);
      const t = Math.max(0, Math.min(1, (local[1] + height / 2) / height));
      const ring = Math.hypot(local[0], local[2]) - radius * (1 - t);
      return Math.max(ring, Math.abs(local[1]) - height / 2);
    },
    surface: "plain",
  };
}

function roof(name: string, at: V3, width: number, height: number, depth: number, paint: Paint): Shape {
  const halfW = width / 2;
  return {
    name,
    paint,
    min: [at[0] - halfW, at[1], at[2] - depth / 2],
    max: [at[0] + halfW, at[1] + height, at[2] + depth / 2],
    sdf: (point: V3) => {
      const x = Math.abs(point[0] - at[0]);
      const y = point[1] - at[1];
      const z = Math.abs(point[2] - at[2]);
      // Same triangular-prism rule as the authored roof. The old sign made every interior
      // point positive, so researched buildings silently lost their pitched roofs too.
      const ridge = height * (1 - x / halfW);
      return Math.max(
        Math.max(x - halfW, z - depth / 2),
        Math.max(-y, y - ridge),
      );
    },
    surface: "plain",
  };
}

const surface = (shape: Shape, value: Surface): Shape => ({ ...shape, surface: value });

const COLOUR_WORDS: Array<[RegExp, Rgb]> = [
  [/\b(red|crimson|scarlet|ruby)\b/i, [188, 48, 42]],
  [/\b(orange|amber|tangerine)\b/i, [226, 124, 40]],
  [/\b(yellow|golden|mustard)\b/i, [232, 200, 62]],
  [/\b(gold)\b/i, [246, 190, 58]],
  [/\b(green|emerald|olive)\b/i, [64, 148, 74]],
  [/\b(blue|azure|navy|cyan|teal)\b/i, [52, 96, 190]],
  [/\b(purple|violet|magenta)\b/i, [128, 72, 178]],
  [/\b(pink|rose)\b/i, [226, 132, 158]],
  [/\b(white|ivory|cream|pale)\b/i, WHITE],
  [/\b(black|charcoal|dark)\b/i, DARK],
  [/\b(grey|gray|silver)\b/i, [178, 184, 192]],
  [/\b(brown|tan|fawn|chestnut)\b/i, [142, 98, 58]],
];

const STUDY_COLOURS: Record<string, Rgb> = {
  pink: [226, 132, 158],
  brown: [142, 98, 58],
  black: DARK,
  white: WHITE,
  yellow: [232, 200, 62],
  orange: [226, 124, 40],
  red: [188, 48, 42],
  green: [64, 148, 74],
  blue: [52, 96, 190],
  grey: [178, 184, 192],
  purple: [128, 72, 178],
};

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12,
};

function layoutOf(text: string, prompt: string): ResearchLayout {
  if (/\b(?:humanoid|anthropomorphic|personified|as\s+a\s+(?:human|person))\b/i.test(prompt)) return "biped";
  const head = prompt.toLowerCase().split(/\b(?:with|wearing|holding|carrying|featuring|that|which|who|in|on|for|as)\b/)[0] ?? prompt;
  // An umbrella is a canopy on a pole, not a generic body with a handle. The layout is read from
  // the prompt itself so it works offline, and from the description when a synonym names it.
  if (/\b(?:umbrella|parasol|brolly)\b/i.test(head) && !/\b(?:tree|plant|stand)\b/i.test(head)) return "umbrella";
  if (/\b(?:umbrella|parasol)\b/i.test(text)
    && /\b(?:canopy|ribs?|pole|shaft|ferrule)\b/i.test(text)
    && !/\b(?:tree|plant)\b/i.test(head)) return "umbrella";
  // Only a door-like subject becomes the panel layout. "A house with a red door" has a door in
  // the prompt, but the head noun is the house; reading the accessory built a door instead.
  if (/\b(?:door|gate|hatch|shutter|shield|barrier)\b/i.test(head)) return "panel";
  if (/\b(?:mushroom|toadstool|fungus|fungi)\b/i.test(text) && /\b(?:cap|stem|gills?|spore)\b/i.test(text)) return "mushroom";
  // A turbine is described as a tall tower, but its rotor and nacelle are the parts that make it
  // a machine. Reading the tower first built a building with windows for a wind turbine.
  if (/\b(?:turbine|rotor|nacelle|propeller|windmill)\b/i.test(text)) return "machine";
  if (/\b(?:building|house|tower|castle|church|temple|cathedral|mosque|palace|skyscraper|hut|cabin|barn|silo|windmill|lighthouse|architecture|roof|walls?|storey|stories)\b/i.test(text)) return "building";
  if (/\b(?:boat|ship|yacht|canoe|kayak|hull|deck|mast|sail|galleon|dinghy|ferry)\b/i.test(text)) return "boat";
  if (/\b(?:aircraft|airplane|aeroplane|jet|helicopter|fuselage|cockpit|wingtips?)\b/i.test(text)) return "aircraft";
  if (/\b(?:vehicle|car|truck|bus|train|locomotive|bicycle|motorcycle|chassis|wheels?|tank|tractor)\b/i.test(text)) return "vehicle";
  if (/\b(?:insect|arachnid|beetle|bee|wasp|ant|butterfly|moth|spider|scorpion|dragonfly|thorax|abdomen|antennae|six legs|eight legs)\b/i.test(text)) return "insect";
  // A penguin is an aquatic bird whose article mentions fish; the bird cues are the subject's own
  // anatomy, so they come before the fish a bird eats.
  if (/\b(?:bird|avian|feathers?|beak|owl|eagle|penguin|duck|chicken|parrot|flamingo)\b/i.test(text)) return "bird";
  if (/\b(?:snake|serpent|cobra|python|viper)\b/i.test(text)) return "snake";
  if (/\b(?:fish|shark|whale|dolphin|ray|eel|salmon|fin|fins|gills?|aquatic)\b/i.test(text)) return "fish";
  // An anthropomorphic character has an animal head on a human body. Reading "human" late made
  // John Pork a quadruped because his pig head was mentioned before his human body.
  if (/\b(?:anthropomorphic|humanoid|human[- ]?(?:body|male|female|form))\b/i.test(text)
    || /\b(?:is|are|was|were)\s+(?:a|an)\s+(?:person|human|character)\b/i.test(text)) return "biped";
  if (/\b(?:mammal|marsupial|rodent|primate|carnivore|herbivore|quadruped|four-legged|dog|cat|bear|horse|cow|sheep|deer|kangaroo|macropod|fox|wolf|lion|tiger|elephant|paws?|hooves|fur|snout|tail)\b/i.test(text)) return "quadruped";
  if (/\b(?:person|human|man|woman|boy|girl|character|occupation|profession|who (?:prepares|serves|works|makes)|bipedal|arms? and legs?)\b/i.test(text)) return "biped";
  if (/\b(?:plant|tree|flower|shrub|herb|fern|moss|cactus|vine|leaves|leaf|branch|trunk|blossom)\b/i.test(text)) return "plant";
  if (/\b(?:food|dish|pastry|cake|bread|meal|dessert|cuisine|baked|fried|edible|cheese|meat)\b/i.test(text)) return "food";
  if (/\b(?:container|vessel|cup|mug|bowl|pot|jar|bottle|vase|kettle|teapot|pitcher|carafe|receptacle)\b/i.test(text)) return "vessel";
  if (/\b(?:machine|device|appliance|engine|motor|generator|turbine|rotor|gears?|electronics|computer|screen|mechanism)\b/i.test(text)) return "machine";
  if (/\b(?:tool|weapon|implement|utensil|handle|blade|hilt|shaft|hammer|axe|spear|sword)\b/i.test(text)) return "tool";
  return "object";
}

function readSubject(prompt: string, application: StudyApplication, knownText: string): Read {
  const text = `${prompt}. ${knownText} ${application.study.title}. ${application.study.extract}`.replace(/\s+/g, " ").trim();
  const has = (pattern: RegExp): boolean => pattern.test(text);
  const part = (name: string): boolean => new RegExp(`\\b${name}s?\\b`, "i").test(text);
  const countPattern = (name: string): RegExp =>
    // Keep the alternation inside the name group. Without it, a caller such as
    // count("floor|storey|story") turned the whole pattern into alternatives; the first one
    // matched without the number group and the building planner crashed on match[1].
    new RegExp(`\\b(one|two|three|four|five|six|seven|eight|nine|ten|twelve|\\d+)\\s+(?:[a-z-]+\\s+){0,2}(?:${name})(?:s|es)?\\b`, "i");
  const count = (name: string, fallback: number): number => {
    const match = countPattern(name).exec(text);
    if (!match) return fallback;
    const raw = match[1].toLowerCase();
    const value = NUMBER_WORDS[raw] ?? Number(raw);
    return Number.isFinite(value) ? Math.max(1, Math.min(16, Math.round(value))) : fallback;
  };
  return { prompt, text, layout: layoutOf(text, prompt), has, part, count };
}

const WOOD_TONES: Rgb[] = [
  [112, 76, 44], [128, 84, 52], [126, 66, 48], [152, 104, 58], [196, 164, 120], [104, 72, 46],
];
const METAL_TONES: Rgb[] = [[158, 166, 176], [104, 110, 120], [78, 80, 86], [188, 150, 76], [150, 118, 72]];
const STONE_TONES: Rgb[] = [[132, 134, 138], [176, 168, 150], [96, 102, 110], [176, 146, 110], [148, 148, 144]];
const BRICK_TONES: Rgb[] = [[148, 74, 58], [176, 96, 72], [128, 66, 54], [164, 86, 62]];
const ROOF_TONES: Rgb[] = [[150, 66, 54], [104, 84, 70], [72, 86, 88], [88, 104, 74], [128, 72, 58], [96, 96, 102]];
const LAYOUT_TONES: Record<ResearchLayout, Rgb[]> = {
  panel: WOOD_TONES,
  building: STONE_TONES,
  boat: WOOD_TONES,
  aircraft: METAL_TONES,
  vehicle: [[176, 58, 52], [52, 96, 158], [64, 124, 86], [42, 44, 50], [210, 210, 206], [178, 184, 192], [196, 148, 54], [86, 72, 110]],
  fish: [[82, 128, 164], [164, 120, 84], [96, 148, 120], [196, 150, 72], [120, 96, 140]],
  insect: [[92, 76, 52], [54, 54, 58], [136, 102, 48], [72, 88, 56]],
  bird: [[164, 142, 112], [210, 210, 204], [60, 68, 84], [188, 120, 72], [92, 120, 148]],
  biped: [[194, 154, 120], [142, 96, 68], [230, 188, 158], [106, 74, 52], [198, 166, 138]],
  quadruped: [[142, 110, 82], [176, 150, 120], [96, 78, 64], [200, 196, 184], [122, 96, 72]],
  snake: [[92, 126, 70], [136, 116, 72], [72, 92, 58]],
  plant: [[66, 138, 70], [54, 120, 62], [84, 148, 76], [96, 132, 58]],
  mushroom: [[178, 132, 94], [196, 164, 128], [150, 110, 86]],
  food: [[206, 154, 82], [186, 120, 64], [210, 178, 120], [160, 96, 64]],
  vessel: [[170, 126, 92], [120, 130, 140], [196, 150, 110], [90, 110, 130]],
  tool: METAL_TONES,
  machine: METAL_TONES,
  umbrella: [[160, 78, 58], [52, 96, 150], [64, 124, 86], [92, 80, 120]],
  object: [[150, 150, 154], [176, 168, 150], [110, 116, 124], [188, 170, 140]],
};

function palette(read: Read, application: StudyApplication, design: Design): { base: Rgb; secondary: Rgb; accent: Rgb; skin: Rgb } {
  const promptColour = COLOUR_WORDS.find(([pattern]) => pattern.test(read.prompt))?.[1];
  const studyColour = application.study.colours.map((name) => STUDY_COLOURS[name]).find(Boolean);
  const fallback: Record<ResearchLayout, Rgb> = {
    panel: WOOD,
    building: STONE,
    boat: WOOD,
    aircraft: METAL,
    vehicle: [176, 58, 52],
    fish: [82, 128, 164],
    insect: [92, 76, 52],
    bird: [164, 142, 112],
    biped: [194, 154, 120],
    quadruped: [142, 110, 82],
    snake: [92, 126, 70],
    plant: LEAF,
    mushroom: [178, 132, 94],
    food: [206, 154, 82],
    vessel: [170, 126, 92],
    tool: METAL,
    machine: METAL,
    umbrella: [160, 78, 58],
    object: [150, 150, 154],
  };
  // A brick house should vary within brick, not become granite. Material words narrow the
  // palette; a named colour always wins over both.
  const tones = read.layout === "building" && read.has(/\b(?:brick|bricks)\b/i)
    ? BRICK_TONES
    : LAYOUT_TONES[read.layout];
  const named = promptColour ?? studyColour;
  const base = named ?? design.pick(tones, fallback[read.layout]);
  const secondary = shade(base, 0.78);
  const accent = named
    ? mix(base, WHITE, 0.28)
    : read.layout === "building"
      ? design.pick(ROOF_TONES, shade(base, 1.2))
      : shade(base, 1.2);
  const skin = mix(base, [214, 176, 142], read.layout === "biped" ? 0.4 : 0.15);
  return { base, secondary, accent, skin };
}

export type ResearchPlan = {
  family: string;
  subject: string;
  bust: boolean;
  shapes: Shape[];
};

/**
 * Builds the parts a researched description names. The caller applies the study's material and
 * proportion facts afterwards, so this stays a pure reading of the subject's structure.
 */
export function planResearchShapes(
  prompt: string,
  application: StudyApplication,
  knownText: string,
  design: Design,
): ResearchPlan | null {
  const read = readSubject(prompt, application, knownText);
  if (!read.text) return null;
  const colours = palette(read, application, design);
  const bust = read.layout === "biped" && /\b(?:bust|headshot|portrait|head\s*(?:and|&)\s*shoulders)\b/i.test(prompt)
    && !/\b(?:full[- ]?body|full[- ]?figure|whole[- ]?body|statue)\b/i.test(prompt);
  const shapes = builders[read.layout](read, colours, bust);
  if (!shapes.length) return null;
  const title = application.study.title.trim();
  const subject = title ? title.charAt(0).toUpperCase() + title.slice(1) : prompt;
  return { family: read.layout, subject, bust, shapes };
}

type Colours = ReturnType<typeof palette>;
type Builder = (read: Read, colours: Colours, bust: boolean) => Shape[];

const builders: Record<ResearchLayout, Builder> = {
  panel: buildPanel,
  building: buildBuilding,
  boat: buildBoat,
  aircraft: buildAircraft,
  vehicle: buildVehicle,
  fish: buildFish,
  insect: buildInsect,
  bird: buildBird,
  biped: buildBiped,
  quadruped: buildQuadruped,
  snake: buildSnake,
  plant: buildPlant,
  mushroom: buildMushroom,
  food: buildFood,
  vessel: buildVessel,
  tool: buildTool,
  machine: buildMachine,
  umbrella: buildUmbrella,
  object: buildObject,
};

/* Structure layouts. ------------------------------------------------- */

function buildPanel(read: Read, c: Colours): Shape[] {
  const shield = read.has(/\b(?:shield|crest|emblem)\b/i) && !read.has(/\b(?:door|gate|hatch)\b/i);
  const width = shield ? 1.15 : 1.25;
  const height = shield ? 1.55 : 1.95;
  const panel = box(shield ? "Shield" : "DoorPanel", [0, height / 2, 0], [width, height, 0.12], solid(c.base), { round: 0.025 });
  const parts: Shape[] = [surface(panel, shield ? "metal" : "wood")];
  const frame = read.has(/\b(?:frame|jamb|doorframe|gatepost|post)\b/i) || !shield;
  if (frame) {
    const post = 0.11;
    parts.push(surface(box("PostL", [-(width / 2 + post / 2), height / 2, 0], [post, height + 0.18, 0.18], solid(c.secondary), { round: 0.02 }), "wood"));
    parts.push(surface(box("PostR", [width / 2 + post / 2, height / 2, 0], [post, height + 0.18, 0.18], solid(c.secondary), { round: 0.02 }), "wood"));
    parts.push(surface(box("Lintel", [0, height + 0.09, 0], [width + post * 2, 0.14, 0.18], solid(c.secondary), { round: 0.02 }), "wood"));
  }
  if (read.has(/\b(?:planks?|boards?|panels?)\b/i)) {
    const rows = Math.max(2, Math.min(6, read.count("plank", 4)));
    for (let i = 1; i < rows; i += 1) {
      const y = (height / rows) * i;
      parts.push(surface(box(`Seam${i}`, [0, y, -0.065], [width * 0.92, 0.018, 0.02], solid(c.secondary)), "wood"));
    }
  }
  if (read.has(/\b(?:handle|knob|doorknob|ring)\b/i)) {
    const side = read.has(/\b(?:left|left-hand)\b/i) ? -1 : 1;
    parts.push(surface(ball("Handle", [side * (width * 0.32), height * 0.52, 0.1], [0.07, 0.07, 0.07], solid(METAL)), "metal"));
    parts.push(surface(limb("HandleStem", [side * (width * 0.32), height * 0.52, 0.06], [side * (width * 0.32), height * 0.52, 0.13], 0.025, solid(METAL)), "metal"));
  }
  if (read.has(/\b(?:hinge|hinged)\b/i)) {
    for (const y of [height * 0.24, height * 0.76]) {
      parts.push(surface(box("Hinge", [-width / 2 - 0.01, y, 0.075], [0.12, 0.05, 0.04], solid(METAL)), "metal"));
    }
  }
  if (read.has(/\b(?:lock|keyhole|latch)\b/i)) {
    parts.push(surface(box("Lock", [width * 0.38, height * 0.4, 0.08], [0.1, 0.12, 0.04], solid(METAL)), "metal"));
  }
  parts.push(surface(box("Sill", [0, 0.035, 0.02], [width + 0.3, 0.07, 0.24], solid(c.secondary), { round: 0.01 }), "stone"));
  return parts;
}

function buildBuilding(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const tall = read.has(/\b(?:tower|lighthouse|skyscraper|high-rise|steeple|minaret)\b/i);
  const roundTower = read.has(/\b(?:round tower|cylindrical|silo|lighthouse)\b/i);
  const floors = tall ? Math.max(2, Math.min(8, read.count("floor|storey|story", 4))) : 1;
  const height = tall ? 1.8 + floors * 0.18 : 1.35;
  const width = tall ? 1.0 : 1.9;
  const depth = tall ? 1.0 : 1.45;
  parts.push(surface(box("Base", [0, 0.08, 0], [width + 0.2, 0.16, depth + 0.2], solid(shade(c.base, 0.82)), { round: 0.02 }), "stone"));
  if (roundTower) {
    parts.push(surface(ball("Tower", [0, height / 2 + 0.1, 0], [width / 2, height / 2, depth / 2], solid(c.base)), read.has(/\bstone|brick|concrete\b/i) ? "stone" : "wood"));
  } else {
    parts.push(surface(box("Walls", [0, height / 2 + 0.1, 0], [width, height, depth], solid(c.base), { round: 0.035 }), read.has(/\bstone|brick|concrete|masonry\b/i) ? "stone" : "wood"));
  }
  if (read.has(/\b(?:flat roof|roof terrace|skyscraper|office block|apartment)\b/i)) {
    parts.push(surface(box("RoofSlab", [0, height + 0.15, 0], [width + 0.16, 0.12, depth + 0.16], solid(c.secondary), { round: 0.02 }), "stone"));
  } else if (read.has(/\b(?:dome|domed|onion dome)\b/i)) {
    parts.push(surface(ball("Dome", [0, height + 0.2, 0], [width * 0.48, width * 0.3, depth * 0.48], solid(c.accent)), "roof"));
    parts.push(surface(box("Finial", [0, height + 0.46, 0], [0.05, 0.2, 0.05], solid(METAL)), "metal"));
  } else if (read.has(/\b(?:spire|steeple|pointed roof)\b/i) || tall) {
    parts.push(surface(cone("Spire", [0, height + 0.3, 0], Math.max(width * 0.36, 0.28), tall ? 0.8 : 0.55, solid(c.accent)), "roof"));
  } else {
    parts.push(surface(roof("Roof", [0, height + 0.12, 0], width + 0.35, 0.6, depth + 0.35, solid(c.accent)), "roof"));
  }
  if (read.has(/\b(?:door|entrance|doorway)\b/i) || !tall) {
    const doorZ = depth / 2 + 0.04;
    parts.push(surface(box("Door", [0, 0.55, doorZ], [Math.min(0.42, width * 0.3), 0.85, 0.08], solid(WOOD), { round: 0.02 }), "wood"));
    parts.push(surface(ball("DoorHandle", [0.11, 0.55, doorZ + 0.06], [0.035, 0.035, 0.035], solid(METAL)), "metal"));
  }
  const windows = Math.max(2, Math.min(12, read.count("window", tall ? floors * 2 : 3)));
  for (let i = 0; i < windows; i += 1) {
    const row = Math.floor(i / 2);
    const x = windows === 1 ? 0 : (i % 2 === 0 ? -1 : 1) * Math.min(width * 0.3, 0.52);
    const y = tall ? 0.55 + row * 0.38 : 0.85;
    if (y > height + 0.05) break;
    parts.push(surface(box(`Window${i}`, [x, y, depth / 2 + 0.035], [0.25, 0.3, 0.05], solid(read.has(/\bglow|lit|light\b/i) ? c.accent : shade(c.accent, 0.55))), "membrane"));
  }
  if (read.has(/\b(?:chimney|stack|smokestack|funnel)\b/i)) {
    parts.push(surface(box("Chimney", [width * 0.28, height + 0.42, -depth * 0.2], [0.22, 0.6, 0.22], solid(shade(c.base, 0.7)), { round: 0.015 }), "stone"));
  }
  if (read.has(/\b(?:steps?|stairs?|staircase)\b/i) || !tall) {
    for (let i = 0; i < 3; i += 1) {
      parts.push(surface(box(`Step${i}`, [0, 0.06 + i * 0.06, depth / 2 + 0.2 + i * 0.12], [0.8 - i * 0.12, 0.06, 0.22], solid(shade(c.base, 0.9))), "stone"));
    }
  }
  return parts;
}

function buildBoat(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const hull = ball("Hull", [0, 0.38, 0], [0.55, 0.3, 1.15], solid(c.base));
  parts.push(surface(hull, "wood"));
  parts.push(surface(box("Deck", [0, 0.56, 0], [0.78, 0.08, 1.9], solid(shade(c.base, 1.1)), { round: 0.02 }), "wood"));
  if (read.has(/\b(?:cabin|wheelhouse|bridge|superstructure)\b/i)) {
    parts.push(surface(box("Cabin", [0, 0.8, -0.1], [0.62, 0.4, 0.7], solid(c.secondary), { round: 0.03 }), "wood"));
    parts.push(surface(box("CabinRoof", [0, 1.02, -0.1], [0.7, 0.08, 0.78], solid(c.accent), { round: 0.02 }), "wood"));
  }
  if (read.has(/\b(?:mast|sail|rigging|square sail)\b/i)) {
    parts.push(surface(limb("Mast", [0, 0.55, 0], [0, 1.9, 0], 0.045, solid(WOOD)), "wood"));
    parts.push(surface(box("Sail", [0, 1.25, 0.02], [0.06, 0.85, 1.0], solid(c.accent), { round: 0.01 }), "cloth"));
    parts.push(surface(box("SailStripe", [0, 1.25, 0.03], [0.07, 0.18, 1.0], solid(c.secondary)), "cloth"));
  }
  const portholes = Math.max(2, Math.min(10, read.count("porthole|window", 4)));
  for (let i = 0; i < portholes; i += 1) {
    const z = -0.75 + (1.5 * i) / Math.max(1, portholes - 1);
    parts.push(surface(ball(`Porthole${i}`, [-0.56, 0.4, z], [0.025, 0.055, 0.055], solid(METAL)), "metal"));
    parts.push(surface(ball(`PortholeR${i}`, [0.56, 0.4, z], [0.025, 0.055, 0.055], solid(METAL)), "metal"));
  }
  if (read.has(/\b(?:bow|prow)\b/i)) {
    parts.push(surface(cone("Bow", [0, 0.38, 1.2], 0.3, 0.45, solid(c.base), [Math.PI / 2, 0, 0]), "wood"));
  }
  return parts;
}

function buildAircraft(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  parts.push(surface(limb("Fuselage", [0, 0.82, -1.05], [0, 0.88, 0.95], 0.28, solid(c.base)), "metal"));
  parts.push(surface(cone("Nose", [0, 0.86, 1.16], 0.3, 0.45, solid(c.accent), [Math.PI / 2, 0, 0]), "metal"));
  parts.push(surface(box("Wing", [0, 0.82, 0], [2.4, 0.08, 0.55], solid(c.base), { round: 0.03 }), "metal"));
  if (read.has(/\b(?:propeller|prop|rotor|helicopter)\b/i)) {
    parts.push(surface(box("Rotor", [0, 1.58, 0], [2.7, 0.04, 0.14], solid(DARK), { round: 0.01 }), "metal"));
    parts.push(surface(limb("RotorMast", [0, 1.0, 0], [0, 1.58, 0], 0.04, solid(METAL)), "metal"));
  }
  parts.push(surface(box("TailPlane", [0, 0.94, -1.02], [1.1, 0.06, 0.32], solid(c.base), { round: 0.02 }), "metal"));
  parts.push(surface(box("TailFin", [0, 1.22, -1.0], [0.07, 0.52, 0.32], solid(c.accent), { round: 0.02 }), "metal"));
  if (read.has(/\b(?:cockpit|canopy|window|windscreen|windshield)\b/i)) {
    parts.push(surface(ball("Cockpit", [0, 1.03, 0.55], [0.2, 0.16, 0.32], solid([96, 156, 190])), "membrane"));
  }
  if (read.has(/\b(?:engine|jet|turbine)\b/i)) {
    for (const x of [-0.62, 0.62]) {
      parts.push(surface(limb(`Engine${x < 0 ? "L" : "R"}`, [x, 0.66, 0.1], [x, 0.66, 0.48], 0.16, solid(METAL)), "metal"));
    }
  }
  const wheels = read.has(/\b(?:landing gear|wheels?)\b/i) ? 3 : 0;
  for (let i = 0; i < wheels; i += 1) {
    const x = i === 2 ? 0 : i === 0 ? -0.55 : 0.55;
    const z = i === 2 ? 0.8 : 0.05;
    parts.push(surface(ball(`Wheel${i}`, [x, 0.2, z], [0.13, 0.13, 0.08], solid(DARK)), "metal"));
    parts.push(surface(limb(`Gear${i}`, [x, 0.3, z], [x, 0.7, z], 0.035, solid(METAL)), "metal"));
  }
  return parts;
}

function buildVehicle(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const bike = read.has(/\b(?:bicycle|bike|motorcycle|scooter)\b/i);
  const truck = read.has(/\b(?:truck|lorry|bus|van|tractor|tank)\b/i);
  const length = truck ? 1.8 : 1.35;
  parts.push(surface(box("Chassis", [0, 0.5, 0], [1.05, 0.3, length], solid(c.base), { round: 0.06 }), "metal"));
  if (bike) {
    const wheels = 2;
    for (let i = 0; i < wheels; i += 1) {
      const z = i === 0 ? -0.55 : 0.55;
      parts.push(surface(ball(`Wheel${i}`, [0, 0.28, z], [0.28, 0.28, 0.08], solid(DARK)), "metal"));
    }
    parts.push(surface(limb("Frame", [0, 0.5, -0.35], [0, 0.68, 0.45], 0.055, solid(c.accent)), "metal"));
    parts.push(surface(limb("Handlebar", [0, 0.78, 0.45], [0, 0.78, 0.62], 0.04, solid(METAL)), "metal"));
    parts.push(surface(box("Seat", [0, 0.72, -0.12], [0.3, 0.09, 0.38], solid(DARK), { round: 0.02 }), "cloth"));
    return parts;
  }
  parts.push(surface(box("Cabin", [0, 0.9, truck ? -0.35 : -0.12], [0.9, 0.55, truck ? 0.7 : 0.75], solid(c.accent), { round: 0.09 }), "metal"));
  if (truck) {
    parts.push(surface(box("Cargo", [0, 0.84, 0.55], [0.95, 0.58, 0.9], solid(shade(c.base, 0.9)), { round: 0.03 }), "metal"));
  }
  parts.push(surface(box("Hood", [0, 0.55, truck ? 0.55 : 0.62], [0.92, 0.22, 0.5], solid(c.base), { round: 0.04 }), "metal"));
  if (read.has(/\b(?:window|windscreen|windshield|cabin)\b/i)) {
    parts.push(surface(box("Window", [0, 0.98, truck ? -0.35 : -0.12], [0.78, 0.3, truck ? 0.62 : 0.68], solid([84, 132, 164]), { round: 0.03 }), "membrane"));
  }
  const wheels = Math.max(2, Math.min(8, read.count("wheel", truck ? 4 : 4)));
  for (let i = 0; i < wheels; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    const row = Math.floor(i / 2);
    const z = wheels <= 2 ? 0 : -length * 0.32 + (length * 0.64 * row) / Math.max(1, Math.ceil(wheels / 2) - 1);
    parts.push(surface(ball(`Wheel${i}`, [side * 0.56, 0.24, z], [0.12, 0.24, 0.24], solid(DARK)), "metal"));
  }
  for (const x of [-0.32, 0.32]) {
    parts.push(surface(ball("Headlight", [x, 0.58, length / 2 + 0.03], [0.09, 0.07, 0.03], solid([246, 226, 156])), "metal"));
  }
  return parts;
}

/* Creature and character layouts. ----------------------------------- */

function buildBiped(read: Read, c: Colours, bust: boolean): Shape[] {
  const parts: Shape[] = [];
  const tall = read.has(/\b(?:tall|giant|long-limbed|lanky)\b/i) ? 1.12 : 1;
  const hip = 0.82 * tall;
  const shoulder = 1.42 * tall;
  const headY = 1.76 * tall;
  const clothed = read.has(/\b(?:shirt|coat|jacket|uniform|robe|dress|apron|armou?r|armored|armoured|suit|clothing|clothes)\b/i);
  const skin = solid(c.skin);
  const cloth = solid(clothed ? c.accent : c.base);
  if (!bust) {
    for (const side of [-1, 1]) {
      const x = side * 0.18;
      parts.push(limb(`Leg${side < 0 ? "L" : "R"}`, [x, hip, 0], [x, 0.13, 0.02], 0.105, solid(c.secondary)));
      parts.push(limb(`Calf${side < 0 ? "L" : "R"}`, [x, 0.48, 0], [x, 0.13, 0.02], 0.085, skin));
      parts.push(surface(box(`Foot${side < 0 ? "L" : "R"}`, [x, 0.06, 0.08], [0.19, 0.12, 0.32], solid(DARK), { round: 0.04 }), "plain"));
    }
  }
  parts.push(box("Torso", [0, 1.14 * tall, 0], [0.62, 0.66, 0.37], cloth, { round: 0.09 }));
  if (clothed) {
    parts.push(surface(box("Coat", [0, 1.12 * tall, 0.01], [0.67, 0.7, 0.4], solid(c.accent), { round: 0.08 }), "cloth"));
  }
  if (read.has(/\b(?:dress|skirt|robe|gown)\b/i)) {
    parts.push(surface(cone("Skirt", [0, 1.0 * tall, 0], 0.36, 0.62, solid(c.accent)), "cloth"));
  }
  if (read.has(/\b(?:apron)\b/i)) {
    parts.push(surface(box("Apron", [0, 1.0 * tall, 0.22], [0.4, 0.72, 0.04], solid(shade(c.accent, 0.9)), { round: 0.02 }), "cloth"));
  }
  parts.push(limb("Neck", [0, 1.4 * tall, 0], [0, 1.58 * tall, 0], 0.075, skin));
  parts.push(ball("Head", [0, headY, 0], [0.19, 0.22, 0.19], skin));
  if (read.has(/\b(?:hair|mane|beard)\b/i)) {
    parts.push(ball("Hair", [0, headY + 0.1, -0.03], [0.2, 0.14, 0.19], solid(c.secondary)));
  }
  if (read.has(/\b(?:snout|muzzle|nose)\b/i)) {
    parts.push(ball("Snout", [0, headY - 0.04, 0.17], [0.1, 0.08, 0.1], solid(c.skin)));
  }
  if (read.has(/\b(?:beard)\b/i)) {
    parts.push(ball("Beard", [0, headY - 0.16, 0.1], [0.11, 0.12, 0.1], solid(c.secondary)));
  }
  for (const side of [-1, 1]) {
    parts.push(ball(`Eye${side < 0 ? "L" : "R"}`, [side * 0.07, headY + 0.025, 0.17], [0.025, 0.03, 0.02], solid(DARK)));
  }
  const arms = Math.max(2, Math.min(6, read.count("arm", 2)));
  for (let i = 0; i < arms; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    const row = Math.floor(i / 2);
    const y = shoulder - row * 0.18;
    parts.push(limb(`Arm${i}`, [side * 0.29, y, 0], [side * 0.38, y - 0.42, 0.02], 0.075, cloth));
    parts.push(ball(`Hand${i}`, [side * 0.38, y - 0.46, 0.02], [0.07, 0.07, 0.07], skin));
  }
  if (read.has(/\b(?:hat|cap|beanie)\b/i)) {
    parts.push(surface(ball("Hat", [0, headY + 0.16, 0], [0.21, 0.12, 0.21], solid(c.secondary)), "cloth"));
    parts.push(surface(box("HatBrim", [0, headY + 0.1, 0.04], [0.42, 0.04, 0.3], solid(c.secondary), { round: 0.02 }), "cloth"));
  }
  if (read.has(/\b(?:helmet|helm|visor)\b/i)) {
    parts.push(surface(ball("Helmet", [0, headY + 0.04, 0], [0.22, 0.24, 0.22], solid(METAL)), "metal"));
    parts.push(surface(box("Visor", [0, headY + 0.02, 0.2], [0.3, 0.08, 0.04], solid(DARK)), "metal"));
  }
  if (read.has(/\b(?:crown|tiara)\b/i)) {
    parts.push(surface(box("Crown", [0, headY + 0.24, 0], [0.28, 0.1, 0.24], solid([246, 190, 58]), { round: 0.02 }), "metal"));
  }
  if (read.has(/\b(?:wings?|winged)\b/i)) {
    for (const side of [-1, 1]) {
      parts.push(surface(box(`Wing${side < 0 ? "L" : "R"}`, [side * 0.58, 1.28 * tall, -0.05], [0.62, 0.06, 0.44], solid(shade(c.accent, 0.95)), { rot: [0, 0, side * -0.25], round: 0.02 }), "membrane"));
    }
  }
  if (read.has(/\b(?:tail|tailed)\b/i)) {
    parts.push(limb("Tail", [0, 0.95 * tall, -0.16], [0, 0.55 * tall, -0.72], 0.065, solid(c.base)));
  }
  if (bust) {
    return parts.filter((shape) => shape.max[1] > 1.0 * tall && !/^(?:Leg|Calf|Foot|Skirt)/.test(shape.name));
  }
  return parts;
}

function buildQuadruped(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const long = read.has(/\b(?:long body|long-bodied|dachshund|weasel|ferret)\b/i) ? 1.2 : 1;
  const bodyY = 0.8;
  const bodyR = 0.29;
  const length = 0.65 * long;
  parts.push(limb("Body", [0, bodyY, -length], [0, bodyY + 0.02, length], bodyR, solid(c.base)));
  parts.push(ball("Chest", [0, bodyY + 0.02, length * 0.78], [bodyR * 1.02, bodyR * 0.96, bodyR * 0.9], solid(c.base)));
  const canid = read.has(/\b(?:fox|wolf|dog|coyote|jackal|husky|shiba|dhole|dingo)\b/i);
  const longNeck = read.has(/\b(?:long neck|giraffe|llama|alpaca|camel|deer|horse)\b/i);
  const neckTop = longNeck ? 1.45 : 1.08;
  const headZ = length + (longNeck ? 0.22 : 0.18);
  parts.push(limb("Neck", [0, bodyY + 0.16, length * 0.72], [0, neckTop, headZ], longNeck ? 0.12 : 0.16, solid(c.base)));
  parts.push(ball("Head", [0, neckTop + 0.08, headZ + 0.08], canid ? [0.195, 0.185, 0.20] : [0.22, 0.2, 0.22], solid(c.base)));
  if (canid) {
    // A fox's read is its wedge muzzle, pointed ears and brush tail. Without them the shared
    // mammal body left a red sausage with a round head.
    parts.push(cone("Muzzle", [0, neckTop + 0.025, headZ + 0.33], 0.088, 0.30, solid(c.skin), [Math.PI / 2, 0, 0]));
    parts.push(ball("MuzzleTip", [0, neckTop + 0.022, headZ + 0.455], [0.046, 0.038, 0.055], solid(c.skin)));
    parts.push(ball("Nose", [0, neckTop + 0.018, headZ + 0.495], [0.03, 0.026, 0.024], solid(DARK)));
    parts.push(ball("CheekL", [-0.095, neckTop + 0.005, headZ + 0.15], [0.058, 0.075, 0.095], solid(mix(c.secondary, WHITE, 0.25))));
    parts.push(ball("CheekR", [0.095, neckTop + 0.005, headZ + 0.15], [0.058, 0.075, 0.095], solid(mix(c.secondary, WHITE, 0.25))));
    parts.push(ball("ChestRuff", [0, bodyY + 0.04, length * 0.86], [0.14, 0.15, 0.12], solid(mix(c.secondary, WHITE, 0.3))));
  } else if (read.has(/\b(?:snout|muzzle|nose|trunk|proboscis)\b/i)) {
    parts.push(ball("Snout", [0, neckTop + 0.02, headZ + 0.26], [0.12, 0.1, 0.16], solid(c.skin)));
  }
  if (read.has(/\b(?:trunk|proboscis)\b/i)) {
    parts.push(limb("Trunk", [0, neckTop - 0.02, headZ + 0.28], [0, 0.62, headZ + 0.42], 0.065, solid(c.skin)));
  }
  if (read.has(/\b(?:ears?)\b/i) || read.has(/\b(?:mammal|dog|cat|fox|wolf|bear|rabbit|deer|horse)\b/i)) {
    for (const side of [-1, 1]) {
      const tallEar = read.has(/\b(?:rabbit|hare|donkey|horse)\b/i) ? 0.22 : canid ? 0.19 : 0.13;
      parts.push(cone(`Ear${side < 0 ? "L" : "R"}`, [side * (canid ? 0.11 : 0.12), neckTop + (canid ? 0.29 : 0.22), headZ + 0.02], canid ? 0.095 : 0.07, tallEar, solid(c.base)));
      if (canid) parts.push(cone(`EarInner${side < 0 ? "L" : "R"}`, [side * 0.11, neckTop + 0.265, headZ + 0.065], 0.05, 0.16, solid(mix(c.secondary, WHITE, 0.4))));
    }
  }
  if (read.has(/\b(?:horns?|antlers?|horned)\b/i)) {
    for (const side of [-1, 1]) {
      parts.push(cone(`Horn${side < 0 ? "L" : "R"}`, [side * 0.09, neckTop + 0.23, headZ + 0.02], 0.035, 0.28, solid(c.secondary)));
    }
  }
  const legs = Math.max(4, Math.min(8, read.count("leg", 4)));
  for (let i = 0; i < legs; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    const row = Math.floor(i / 2);
    const z = legs === 4 ? (row === 0 ? -length * 0.7 : length * 0.7) : -length + (2 * length * row) / Math.max(1, Math.ceil(legs / 2) - 1);
    const hind = z < 0 && read.has(/\b(?:kangaroo|wallaby|macropod|hare|rabbit|frog)\b/i);
    // A canid stands on slim legs; the shared mammal posts made a fox look like a pony.
    const legRadius = hind ? 0.13 : canid ? 0.048 : 0.085;
    parts.push(limb(`Leg${i}`, [side * 0.22, bodyY - 0.08, z], [side * 0.22, 0.1, z + (hind ? 0.12 : 0)], legRadius, solid(c.base)));
    parts.push(surface(box(`Paw${i}`, [side * 0.22, 0.055, z + (hind ? 0.16 : 0)], canid ? [0.13, 0.085, 0.19] : [0.18, 0.1, 0.25], solid(c.secondary), { round: 0.03 }), "plain"));
  }
  if (read.has(/\b(?:tail|tailed)\b/i) || !read.has(/\b(?:tailless|manx)\b/i)) {
    const longTail = read.has(/\b(?:long tail|kangaroo|wallaby|macropod|monkey|lemur)\b/i);
    // A fox carries its brush behind and above the hips. The old brush sat on the back and
    // merged into the rump, so the tail read as a nub; sweep the limb up and put the mass at its end.
    parts.push(limb("Tail", [0, bodyY, -length], [0, canid ? bodyY + 0.30 : longTail ? 0.25 : 0.52, -length - (longTail ? 0.95 : 0.55)], longTail ? 0.09 : canid ? 0.04 : 0.07, solid(c.base)));
    if (canid) {
      parts.push(ball("TailBrush", [0, bodyY + 0.34, -length - 0.60], [0.10, 0.12, 0.24], solid(c.base)));
      parts.push(ball("TailTip", [0, bodyY + 0.40, -length - 0.82], [0.06, 0.055, 0.10], solid(mix(c.secondary, WHITE, 0.5))));
    }
  }
  if (read.has(/\b(?:wings?|winged)\b/i)) {
    for (const side of [-1, 1]) {
      parts.push(surface(box(`Wing${side < 0 ? "L" : "R"}`, [side * 0.72, bodyY + 0.18, -0.05], [0.95, 0.06, 0.5], solid(c.accent), { rot: [0, 0, side * -0.12], round: 0.02 }), "membrane"));
    }
  }
  if (read.has(/\b(?:shell|carapace|turtle|tortoise)\b/i)) {
    parts.push(surface(ball("Shell", [0, bodyY + 0.14, 0], [bodyR * 1.3, bodyR * 0.9, length * 1.05], solid(c.secondary)), "stone"));
  }
  if (read.has(/\b(?:mane)\b/i)) {
    for (let i = 0; i < 5; i += 1) {
      parts.push(ball(`Mane${i}`, [0, bodyY + 0.28, length * 0.4 - i * 0.12], [0.13, 0.09, 0.09], solid(c.secondary)));
    }
  }
  for (const side of [-1, 1]) {
    parts.push(ball(`Eye${side < 0 ? "L" : "R"}`, [side * 0.08, neckTop + 0.1, headZ + 0.25], [0.028, 0.032, 0.022], solid(DARK)));
  }
  return parts;
}

function buildBird(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const penguin = read.has(/\b(?:penguin)\b/i);
  const bodyY = penguin ? 0.72 : 0.8;
  parts.push(ball("Body", [0, bodyY, 0], [0.3, penguin ? 0.43 : 0.3, 0.38], solid(c.base)));
  parts.push(ball("Belly", [0, bodyY - 0.03, 0.12], [0.22, 0.28, 0.2], solid(shade(c.accent, 1.08))));
  parts.push(ball("Head", [0, bodyY + (penguin ? 0.5 : 0.34), 0.14], [0.18, 0.18, 0.18], solid(c.base)));
  parts.push(surface(cone("Beak", [0, bodyY + (penguin ? 0.5 : 0.34), 0.38], 0.075, 0.22, solid([226, 166, 58]), [Math.PI / 2, 0, 0]), "plain"));
  for (const side of [-1, 1]) {
    parts.push(ball(`Eye${side < 0 ? "L" : "R"}`, [side * 0.075, bodyY + (penguin ? 0.54 : 0.38), 0.28], [0.028, 0.03, 0.02], solid(DARK)));
    parts.push(surface(box(`Wing${side < 0 ? "L" : "R"}`, [side * 0.34, bodyY + 0.08, -0.01], [0.42, 0.07, 0.3], solid(c.secondary), { rot: [0, 0, side * -0.18], round: 0.02 }), "membrane"));
    parts.push(limb(`Leg${side < 0 ? "L" : "R"}`, [side * 0.11, 0.36, 0], [side * 0.11, 0.08, 0.04], 0.035, solid([188, 146, 62])));
  }
  parts.push(surface(box("Tail", [0, bodyY - 0.05, -0.32], [0.28, 0.06, 0.4], solid(c.secondary), { rot: [0.35, 0, 0], round: 0.02 }), "membrane"));
  if (read.has(/\b(?:crest|plume|comb)\b/i)) {
    parts.push(surface(box("Crest", [0, bodyY + (penguin ? 0.68 : 0.52), 0.12], [0.08, 0.22, 0.16], solid(c.accent), { rot: [0.3, 0, 0], round: 0.02 }), "membrane"));
  }
  return parts;
}

function buildInsect(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const spider = read.has(/\b(?:spider|scorpion|tarantula|arachnid)\b/i);
  parts.push(ball("Abdomen", [0, 0.62, -0.3], [0.27, 0.24, 0.35], solid(c.base)));
  parts.push(ball("Thorax", [0, 0.66, 0.08], [0.2, 0.18, 0.24], solid(c.secondary)));
  parts.push(ball("Head", [0, 0.7, 0.34], [0.15, 0.14, 0.16], solid(c.base)));
  const legs = Math.max(6, Math.min(8, read.count("leg", spider ? 8 : 6)));
  for (let i = 0; i < legs; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    const row = Math.floor(i / 2);
    const z = -0.2 + row * 0.18;
    parts.push(limb(`Leg${i}`, [side * 0.12, 0.66, z], [side * 0.52, 0.08, z + (row - 1) * 0.1], 0.032, solid(c.secondary)));
  }
  for (const side of [-1, 1]) {
    parts.push(limb(`Antenna${side < 0 ? "L" : "R"}`, [side * 0.05, 0.79, 0.4], [side * 0.16, 1.02, 0.55], 0.018, solid(DARK)));
    parts.push(ball(`Eye${side < 0 ? "L" : "R"}`, [side * 0.08, 0.74, 0.45], [0.025, 0.028, 0.018], solid(DARK)));
  }
  if (read.has(/\b(?:wings?|winged|flying)\b/i) && !spider) {
    for (const side of [-1, 1]) {
      parts.push(surface(box(`Wing${side < 0 ? "L" : "R"}`, [side * 0.35, 0.84, -0.16], [0.5, 0.04, 0.38], solid([214, 226, 232]), { rot: [0, 0, side * -0.2], round: 0.01 }), "membrane"));
      parts.push(surface(box(`WingBack${side < 0 ? "L" : "R"}`, [side * 0.3, 0.82, -0.34], [0.38, 0.035, 0.3], solid([200, 214, 224]), { rot: [0, 0, side * -0.3], round: 0.01 }), "membrane"));
    }
  }
  if (read.has(/\b(?:stinger|sting)\b/i)) {
    parts.push(surface(cone("Stinger", [0, 0.62, -0.63], 0.055, 0.2, solid(DARK), [Math.PI / 2, 0, 0]), "plain"));
  }
  return parts;
}

function buildFish(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  parts.push(ball("Body", [0, 0.72, 0], [0.32, 0.32, 0.72], solid(c.base)));
  parts.push(ball("Head", [0, 0.74, 0.62], [0.27, 0.28, 0.3], solid(c.base)));
  parts.push(surface(cone("Tail", [0, 0.7, -0.78], 0.34, 0.35, solid(c.secondary), [-Math.PI / 2, 0, 0]), "membrane"));
  parts.push(surface(box("TailFin", [0, 0.7, -0.98], [0.06, 0.48, 0.34], solid(c.secondary), { round: 0.02 }), "membrane"));
  parts.push(surface(box("DorsalFin", [0, 1.06, -0.02], [0.06, 0.34, 0.45], solid(c.secondary), { rot: [0.2, 0, 0], round: 0.02 }), "membrane"));
  for (const side of [-1, 1]) {
    parts.push(surface(box(`PectoralFin${side < 0 ? "L" : "R"}`, [side * 0.32, 0.58, 0.1], [0.3, 0.05, 0.28], solid(c.secondary), { rot: [0, 0, side * -0.3], round: 0.01 }), "membrane"));
    parts.push(ball(`Eye${side < 0 ? "L" : "R"}`, [side * 0.13, 0.82, 0.86], [0.03, 0.035, 0.022], solid(DARK)));
  }
  if (read.has(/\b(?:gills?)\b/i)) {
    for (const side of [-1, 1]) {
      parts.push(surface(box(`Gill${side < 0 ? "L" : "R"}`, [side * 0.2, 0.72, 0.55], [0.03, 0.16, 0.18], solid(shade(c.accent, 0.9))), "membrane"));
    }
  }
  if (read.has(/\b(?:whale|dolphin)\b/i)) {
    parts.push(surface(ball("Blowhole", [0, 0.94, 0.32], [0.04, 0.03, 0.06], solid(DARK)), "plain"));
  }
  return parts;
}

function buildSnake(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const length = read.has(/\b(?:long|python|anaconda)\b/i) ? 1.0 : 0.72;
  for (let i = 0; i < 7; i += 1) {
    const t = i / 6;
    parts.push(ball(`Body${i}`, [Math.sin(t * 5.2) * 0.22, 0.2 + t * 0.08, -length + t * length * 1.8], [0.17 - t * 0.04, 0.16 - t * 0.04, 0.2], solid(i % 2 ? c.secondary : c.base)));
  }
  parts.push(ball("Head", [Math.sin(5.2) * 0.22, 0.3, length * 0.88], [0.16, 0.13, 0.2], solid(c.base)));
  for (const side of [-1, 1]) {
    parts.push(ball(`Eye${side < 0 ? "L" : "R"}`, [Math.sin(5.2) * 0.22 + side * 0.08, 0.36, length * 0.88 + 0.12], [0.025, 0.028, 0.018], solid(DARK)));
  }
  return parts;
}

function buildPlant(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const mushroom = read.has(/\b(?:mushroom|toadstool|fungus)\b/i);
  if (mushroom) return buildMushroom(read, c);
  const tree = read.has(/\b(?:tree|oak|pine|palm|redwood|trunk|canopy)\b/i);
  const flower = read.has(/\b(?:flower|rose|tulip|daisy|sunflower|blossom|petal)\b/i);
  if (tree) {
    // Conifers are tiers of cones on a straight trunk. The shared broadleaf crown (four balls at
    // different heights) turned a pine into a lollipop with a single hidden cone inside it.
    if (read.has(/\b(?:pine|fir|spruce|conifer|cypress|redwood)\b/i)) {
      parts.push(surface(limb("Trunk", [0, 0, 0], [0, 0.46, 0], 0.10, solid(WOOD)), "wood"));
      for (let i = 0; i < 4; i += 1) {
        parts.push(surface(cone(`Tier${i}`, [0, 0.58 + i * 0.20, 0], 0.42 - i * 0.078, 0.40, solid(i % 2 ? shade(c.base, 0.92) : c.base)), "leaf"));
      }
      return parts;
    }
    parts.push(surface(limb("Trunk", [0, 0, 0], [0, 1.25, 0], 0.13, solid(WOOD)), "wood"));
    const branches = Math.max(2, Math.min(6, read.count("branch", 3)));
    for (let i = 0; i < branches; i += 1) {
      const angle = (i / branches) * Math.PI * 2;
      const y = 0.75 + (i % 3) * 0.15;
      parts.push(surface(limb(`Branch${i}`, [0, y, 0], [Math.cos(angle) * 0.5, y + 0.3, Math.sin(angle) * 0.5], 0.055, solid(WOOD)), "wood"));
    }
    const canopy = read.has(/\b(?:pine|fir|spruce|conifer|cypress)\b/i) ? 3 : 4;
    for (let i = 0; i < canopy; i += 1) {
      const angle = (i / canopy) * Math.PI * 2;
      parts.push(surface(ball(`Canopy${i}`, [Math.cos(angle) * 0.3, 1.45 + (i % 2) * 0.18, Math.sin(angle) * 0.3], [0.45, 0.38, 0.45], solid(i % 2 ? c.base : c.accent)), "leaf"));
    }
    if (read.has(/\b(?:pine|fir|spruce|conifer)\b/i)) {
      parts.push(surface(cone("Crown", [0, 1.35, 0], 0.62, 1.0, solid(c.base)), "leaf"));
    }
    return parts;
  }
  if (flower) {
    parts.push(limb("Stem", [0, 0, 0], [0, 0.92, 0.02], 0.035, solid(LEAF)));
    for (let i = 0; i < 5; i += 1) {
      const angle = (i / 5) * Math.PI * 2;
      parts.push(surface(ball(`Petal${i}`, [Math.cos(angle) * 0.18, 1.0, Math.sin(angle) * 0.18], [0.16, 0.07, 0.16], solid(c.accent)), "leaf"));
    }
    parts.push(ball("FlowerCentre", [0, 1.02, 0], [0.1, 0.06, 0.1], solid([226, 190, 62])));
    for (const side of [-1, 1]) {
      parts.push(surface(ball(`Leaf${side < 0 ? "L" : "R"}`, [side * 0.2, 0.5, 0], [0.24, 0.04, 0.12], solid(LEAF)), "leaf"));
    }
    return parts;
  }
  parts.push(limb("Stem", [0, 0, 0], [0, 0.8, 0], 0.055, solid(LEAF)));
  for (let i = 0; i < 5; i += 1) {
    const angle = (i / 5) * Math.PI * 2;
    parts.push(surface(ball(`Leaf${i}`, [Math.cos(angle) * 0.24, 0.35 + i * 0.09, Math.sin(angle) * 0.24], [0.22, 0.04, 0.11], solid(c.base)), "leaf"));
  }
  return parts;
}

function buildMushroom(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  parts.push(surface(limb("Stem", [0, 0.02, 0], [0, 0.76, 0], 0.12, solid(shade(c.base, 1.18))), "plain"));
  parts.push(surface(ball("Cap", [0, 0.9, 0], [0.58, 0.3, 0.58], solid(c.accent)), "plain"));
  parts.push(surface(ball("Gills", [0, 0.78, 0], [0.46, 0.07, 0.46], solid(shade(c.base, 0.82))), "plain"));
  if (read.has(/\b(?:spots?|spotted|speckled)\b/i)) {
    for (let i = 0; i < 6; i += 1) {
      const angle = (i / 6) * Math.PI * 2;
      parts.push(ball(`Spot${i}`, [Math.cos(angle) * 0.32, 1.04, Math.sin(angle) * 0.32], [0.055, 0.025, 0.055], solid(WHITE)));
    }
  }
  return parts;
}

/* Food, vessels, tools, machines and deliberate objects. ------------- */

function buildFood(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const burger = read.has(/\b(?:burger|hamburger|cheeseburger|sandwich)\b/i);
  const pizza = read.has(/\b(?:pizza|pie|tart|flatbread)\b/i) && !read.has(/\b(?:cake|burger)\b/i);
  const cake = read.has(/\b(?:cake|cupcake|muffin|pastry|dessert)\b/i) && !burger;
  if (burger) {
    parts.push(surface(ball("BunBottom", [0, 0.28, 0], [0.42, 0.16, 0.42], solid([214, 164, 84])), "plain"));
    parts.push(surface(ball("Patty", [0, 0.42, 0], [0.4, 0.12, 0.4], solid([104, 62, 38])), "plain"));
    parts.push(surface(box("Cheese", [0, 0.52, 0], [0.72, 0.035, 0.72], solid([238, 190, 62]), { round: 0.02 }), "plain"));
    parts.push(surface(ball("Lettuce", [0, 0.57, 0], [0.44, 0.06, 0.44], solid([92, 158, 70])), "leaf"));
    parts.push(surface(ball("BunTop", [0, 0.72, 0], [0.43, 0.22, 0.43], solid([222, 172, 92])), "plain"));
    for (let i = 0; i < 5; i += 1) {
      const angle = (i / 5) * Math.PI * 2;
      parts.push(ball(`Sesame${i}`, [Math.cos(angle) * 0.2, 0.9, Math.sin(angle) * 0.2], [0.025, 0.012, 0.018], solid([246, 228, 186])));
    }
    return parts;
  }
  if (pizza) {
    parts.push(surface(cone("Dough", [0, 0.04, 0], 0.82, 0.12, solid([218, 172, 102])), "plain"));
    parts.push(surface(cone("Sauce", [0, 0.12, 0], 0.7, 0.06, solid([172, 58, 42])), "plain"));
    parts.push(surface(cone("Cheese", [0, 0.16, 0], 0.62, 0.04, solid([242, 206, 108])), "plain"));
    for (let i = 0; i < 7; i += 1) {
      const angle = (i / 7) * Math.PI * 2;
      parts.push(ball(`Topping${i}`, [Math.cos(angle) * 0.32, 0.18, Math.sin(angle) * 0.32], [0.075, 0.03, 0.075], solid([148, 44, 38])));
    }
    return parts;
  }
  if (cake) {
    parts.push(surface(ball("Plate", [0, 0.04, 0], [0.55, 0.04, 0.55], solid([226, 226, 220])), "plain"));
    parts.push(surface(box("Cake", [0, 0.36, 0], [0.7, 0.58, 0.7], solid(c.base), { round: 0.1 }), "plain"));
    parts.push(surface(box("Frosting", [0, 0.68, 0], [0.74, 0.1, 0.74], solid(c.accent), { round: 0.04 }), "plain"));
    if (read.has(/\b(?:candle|candles)\b/i)) {
      parts.push(surface(box("Candle", [0, 0.86, 0], [0.06, 0.26, 0.06], solid([226, 190, 72])), "plain"));
      parts.push(surface(ball("Flame", [0, 1.03, 0], [0.035, 0.07, 0.035], solid([246, 158, 42])), "plain"));
    }
    return parts;
  }
  parts.push(surface(ball("Plate", [0, 0.04, 0], [0.58, 0.04, 0.58], solid([226, 226, 220])), "plain"));
  parts.push(surface(ball("Dish", [0, 0.28, 0], [0.46, 0.24, 0.46], solid(c.base)), "plain"));
  parts.push(surface(ball("Garnish", [0, 0.48, 0], [0.2, 0.08, 0.2], solid(c.accent)), "leaf"));
  return parts;
}

function buildVessel(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const bottle = read.has(/\b(?:bottle|flask|vial|thermos)\b/i);
  const mug = read.has(/\b(?:mug|cup|teacup|tankard|goblet|chalice)\b/i);
  const bowl = read.has(/\b(?:bowl|dish|plate)\b/i);
  const kettle = read.has(/\b(?:kettle|teapot|cauldron|pot)\b/i);
  if (bottle) {
    parts.push(surface(ball("Body", [0, 0.48, 0], [0.32, 0.46, 0.32], solid(c.base)), "plain"));
    parts.push(surface(limb("Neck", [0, 0.82, 0], [0, 1.18, 0], 0.1, solid(c.base)), "plain"));
    parts.push(surface(ball("Lip", [0, 1.22, 0], [0.13, 0.04, 0.13], solid(c.accent)), "plain"));
    if (read.has(/\b(?:cork|cap|stopper|lid)\b/i)) parts.push(surface(box("Stopper", [0, 1.3, 0], [0.12, 0.1, 0.12], solid(WOOD), { round: 0.02 }), "wood"));
    return parts;
  }
  if (bowl) {
    parts.push(surface(ball("Bowl", [0, 0.3, 0], [0.58, 0.28, 0.58], solid(c.base)), "plain"));
    parts.push(surface(ball("Rim", [0, 0.48, 0], [0.56, 0.055, 0.56], solid(c.accent)), "plain"));
    return parts;
  }
  if (mug) {
    // A mug has straight walls. The old vessel branch used a sphere for both mugs and kettles, so
    // a ceramic mug rendered as a mushroom with a lid. The squared, rounded body gives it a rim,
    // a visible well and a handle, which is the silhouette a cup is read by.
    const body = 0.34;
    parts.push(surface(box("Body", [0, 0.42, 0], [body * 2, 0.80, body * 2], solid(c.base), { round: 0.10 }), "plain"));
    parts.push(surface(ball("Rim", [0, 0.81, 0], [body, 0.035, body], solid(c.accent)), "plain"));
    parts.push(surface(ball("Well", [0, 0.825, 0], [body * 0.78, 0.012, body * 0.78], solid(shade(c.base, 0.72))), "plain"));
    parts.push(surface(limb("Handle", [body * 0.96, 0.58, 0], [body * 1.42, 0.52, 0], 0.05, solid(c.accent)), "plain"));
    parts.push(surface(limb("HandleGrip", [body * 1.42, 0.52, 0], [body * 0.96, 0.28, 0], 0.05, solid(c.accent)), "plain"));
    return parts;
  }
  if (kettle) {
    const body = 0.34;
    parts.push(surface(ball("Body", [0, 0.42, 0], [body, 0.42, body], solid(c.base)), "plain"));
    parts.push(surface(ball("Rim", [0, 0.82, 0], [body * 0.92, 0.05, body * 0.92], solid(c.accent)), "plain"));
    parts.push(surface(limb("Handle", [body * 0.9, 0.58, 0], [body * 1.32, 0.52, 0], 0.045, solid(c.accent)), "plain"));
    parts.push(surface(limb("HandleGrip", [body * 1.32, 0.52, 0], [body * 0.9, 0.3, 0], 0.045, solid(c.accent)), "plain"));
    parts.push(surface(limb("Spout", [body * 0.7, 0.55, 0.1], [body * 1.2, 0.78, 0.35], 0.06, solid(c.accent)), "plain"));
    parts.push(surface(ball("Lid", [0, 0.88, 0], [0.22, 0.08, 0.22], solid(c.secondary)), "plain"));
    parts.push(surface(ball("Knob", [0, 0.97, 0], [0.05, 0.05, 0.05], solid(WOOD)), "wood"));
    return parts;
  }
  parts.push(surface(ball("Body", [0, 0.45, 0], [0.38, 0.44, 0.38], solid(c.base)), "plain"));
  parts.push(surface(ball("Rim", [0, 0.88, 0], [0.34, 0.05, 0.34], solid(c.accent)), "plain"));
  parts.push(surface(ball("Base", [0, 0.04, 0], [0.28, 0.04, 0.28], solid(c.secondary)), "plain"));
  return parts;
}

function buildTool(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  if (read.has(/\b(?:sword|katana|blade|knife|dagger|cleaver|rapier|saber|sabre)\b/i)) {
    parts.push(surface(box("Blade", [0, 0.95, 0], [0.1, 1.15, 0.035], solid(c.base), { round: 0.01 }), "metal"));
    parts.push(surface(cone("BladeTip", [0, 1.58, 0], 0.07, 0.2, solid(c.base)), "metal"));
    parts.push(surface(box("Guard", [0, 0.34, 0], [0.42, 0.06, 0.08], solid(c.accent), { round: 0.02 }), "metal"));
    parts.push(surface(limb("Grip", [0, 0.1, 0], [0, 0.32, 0], 0.055, solid(WOOD)), "wood"));
    parts.push(surface(ball("Pommel", [0, 0.06, 0], [0.07, 0.06, 0.07], solid(c.accent)), "metal"));
    return parts;
  }
  if (read.has(/\b(?:axe|hatchet|pickaxe|hammer|mace|club)\b/i)) {
    parts.push(surface(limb("Handle", [0, 0.05, 0], [0, 1.05, 0], 0.055, solid(WOOD)), "wood"));
    parts.push(surface(box("Head", [0, 1.02, 0.08], [0.3, 0.28, 0.5], solid(c.base), { round: 0.03 }), "metal"));
    parts.push(surface(box("Blade", [0, 1.02, 0.38], [0.34, 0.32, 0.08], solid(shade(c.base, 1.1)), { round: 0.02 }), "metal"));
    return parts;
  }
  if (read.has(/\b(?:spear|lance|staff|wand|trident|scythe)\b/i)) {
    parts.push(surface(limb("Shaft", [0, 0.02, 0], [0, 1.82, 0], 0.045, solid(WOOD)), "wood"));
    parts.push(surface(cone("Tip", [0, 1.98, 0], 0.1, 0.3, solid(c.base)), "metal"));
    return parts;
  }
  parts.push(surface(limb("Handle", [0, 0.04, 0], [0, 0.9, 0], 0.07, solid(WOOD)), "wood"));
  parts.push(surface(box("Head", [0, 1.0, 0], [0.34, 0.28, 0.18], solid(c.base), { round: 0.04 }), "metal"));
  return parts;
}

function buildMachine(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const turbine = read.has(/\b(?:turbine|wind turbine|rotor|blades|propeller)\b/i);
  const robot = read.has(/\b(?:robot|android|cyborg|mech|exosuit|automaton)\b/i);
  const lamp = read.has(/\b(?:lamp|lantern|light bulb|bulb|lampshade|streetlight)\b/i);
  if (lamp) {
    parts.push(surface(box("Base", [0, 0.05, 0], [0.5, 0.1, 0.5], solid(c.secondary), { round: 0.04 }), "metal"));
    parts.push(surface(limb("Stem", [0, 0.08, 0], [0, 1.05, 0], 0.045, solid(c.base)), "metal"));
    parts.push(surface(cone("Shade", [0, 1.22, 0], 0.42, 0.42, solid(c.accent)), "cloth"));
    parts.push(surface(ball("Bulb", [0, 1.08, 0], [0.12, 0.14, 0.12], solid([246, 232, 160])), "membrane"));
    return parts;
  }
  if (robot) {
    parts.push(box("Torso", [0, 1.05, 0], [0.58, 0.62, 0.36], solid(c.base), { round: 0.08 }));
    parts.push(ball("Head", [0, 1.55, 0], [0.18, 0.18, 0.18], solid(c.base)));
    parts.push(surface(box("Visor", [0, 1.57, 0.16], [0.28, 0.07, 0.05], solid([84, 196, 226])), "membrane"));
    for (const side of [-1, 1]) {
      parts.push(limb(`Arm${side < 0 ? "L" : "R"}`, [side * 0.3, 1.3, 0], [side * 0.4, 0.85, 0], 0.07, solid(c.secondary)));
      parts.push(limb(`Leg${side < 0 ? "L" : "R"}`, [side * 0.17, 0.72, 0], [side * 0.17, 0.08, 0], 0.08, solid(c.base)));
      parts.push(surface(box(`Foot${side < 0 ? "L" : "R"}`, [side * 0.17, 0.05, 0.07], [0.18, 0.1, 0.3], solid(DARK), { round: 0.02 }), "metal"));
    }
    return parts;
  }
  if (turbine) {
    parts.push(surface(cone("TowerBase", [0, 0.02, 0], 0.4, 0.16, solid(shade(c.base, 0.85))), "metal"));
    parts.push(surface(limb("Tower", [0, 0.08, 0], [0, 1.78, 0], 0.1, solid(c.base)), "metal"));
    parts.push(surface(box("Nacelle", [0, 1.86, 0.06], [0.28, 0.22, 0.55], solid(c.accent), { round: 0.08 }), "metal"));
    parts.push(surface(ball("Hub", [0, 1.86, 0.35], [0.1, 0.1, 0.08], solid(c.secondary)), "metal"));
    const blades = Math.max(3, Math.min(5, read.count("blade", 3)));
    for (let i = 0; i < blades; i += 1) {
      const angle = (i / blades) * Math.PI * 2;
      const x = Math.cos(angle) * 0.52;
      const y = 1.86 + Math.sin(angle) * 0.52;
      parts.push(surface(box(`Blade${i}`, [x, y, 0.35], [0.09, 0.92, 0.035], solid(c.base), { rot: [0, 0, angle + Math.PI / 2], round: 0.01 }), "metal"));
    }
    return parts;
  }
  parts.push(surface(box("Base", [0, 0.06, 0], [0.95, 0.12, 0.75], solid(shade(c.base, 0.75)), { round: 0.03 }), "metal"));
  parts.push(surface(box("Body", [0, 0.55, 0], [0.85, 0.9, 0.65], solid(c.base), { round: 0.06 }), "metal"));
  if (read.has(/\b(?:screen|monitor|display|panel)\b/i)) {
    parts.push(surface(box("Screen", [0, 0.62, 0.34], [0.55, 0.4, 0.03], solid([82, 164, 186])), "membrane"));
  }
  if (read.has(/\b(?:button|buttons|controls?|keyboard|dial)\b/i)) {
    for (let i = 0; i < 4; i += 1) {
      parts.push(surface(ball(`Button${i}`, [-0.24 + i * 0.16, 0.3, 0.34], [0.045, 0.045, 0.03], solid(i % 2 ? c.accent : [208, 76, 60])), "plain"));
    }
  }
  if (read.has(/\b(?:chimney|stack|smokestack|funnel|exhaust)\b/i)) {
    parts.push(surface(limb("Chimney", [0.25, 1.0, -0.1], [0.25, 1.65, -0.1], 0.1, solid(shade(c.base, 0.7))), "metal"));
  }
  if (read.has(/\b(?:wheel|wheels)\b/i)) {
    for (const side of [-1, 1]) {
      parts.push(surface(ball(`Wheel${side < 0 ? "L" : "R"}`, [side * 0.48, 0.22, 0], [0.1, 0.22, 0.22], solid(DARK)), "metal"));
    }
  }
  return parts;
}

/**
 * An open umbrella: a shallow canopy, its ribs, the pole through it and the curved handle.
 *
 * The old object recipe answered this prompt with a pedestal and a body, because "umbrella"
 * reached the generic object branch. The researched description names every part here, so the
 * silhouette is the object rather than a lump wearing its accessories.
 */
function buildUmbrella(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const radius = 0.72;
  const base = 1.12;
  const height = 0.34;
  const apex = base + height;
  parts.push(surface(cone("Canopy", [0, base + height / 2, 0], radius, height, solid(c.accent)), "cloth"));
  parts.push(surface(ball("CanopyRim", [0, base, 0], [radius, 0.035, radius], solid(c.secondary)), "cloth"));
  const ribs = Math.max(6, Math.min(12, read.count("rib", 8)));
  for (let i = 0; i < ribs; i += 1) {
    const angle = (i / ribs) * Math.PI * 2;
    const x = Math.cos(angle) * radius * 0.96;
    const z = Math.sin(angle) * radius * 0.96;
    parts.push(surface(limb(`Rib${i}`, [0, apex - 0.01, 0], [x, base + 0.01, z], 0.014, solid(c.base)), "metal"));
    parts.push(surface(ball(`RibTip${i}`, [x, base, z], [0.03, 0.025, 0.03], solid(c.base)), "metal"));
  }
  parts.push(surface(limb("Pole", [0, 0.22, 0], [0, apex + 0.13, 0], 0.032, solid(METAL)), "metal"));
  parts.push(surface(cone("Ferrule", [0, apex + 0.15, 0], 0.045, 0.14, solid(METAL)), "metal"));
  parts.push(surface(limb("HandleStem", [0, 0.30, 0], [0, 0.14, 0], 0.042, solid(WOOD)), "wood"));
  parts.push(surface(limb("HandleBend", [0, 0.14, 0], [0.10, 0.06, 0], 0.042, solid(WOOD)), "wood"));
  parts.push(surface(limb("HandleGrip", [0.10, 0.06, 0], [0.28, 0.075, 0], 0.042, solid(WOOD)), "wood"));
  parts.push(surface(limb("HandleEnd", [0.28, 0.075, 0], [0.34, 0.16, 0], 0.042, solid(WOOD)), "wood"));
  return parts;
}

/**
 * A researched object built only from the parts its description names.
 *
 * There is deliberately no default base or body. The previous version always added both, which
 * made every unrecognised noun the same pedestal-and-lump model; a description that names no
 * structure now produces no plan, so the caller cannot mistake a guess for knowledge.
 */
function buildObject(read: Read, c: Colours): Shape[] {
  const parts: Shape[] = [];
  const tube = read.has(/\b(?:tube|cylinder|cylindrical|pipe|barrel|drum)\b/i);
  const boxy = read.has(/\b(?:box|case|housing|chassis|shell|cabinet)\b/i);
  const body = read.has(/\b(?:body|hull)\b/i);
  const tripod = read.has(/\b(?:tripod|three[- ]legged|three legs)\b/i);
  const stand = read.has(/\b(?:stand|pedestal|plinth|base)\b/i);
  const handle = read.has(/\b(?:handle|grip|strap)\b/i);
  const lens = read.has(/\b(?:lens|lenses|mirror|mirrors|bulb)\b/i);
  const head = read.has(/\b(?:head|knob|dial)\b/i);
  const screen = read.has(/\b(?:screen|display|monitor)\b/i);
  const wheel = read.has(/\b(?:wheels?|casters?)\b/i);
  const wing = read.has(/\b(?:wings?|winged)\b/i);
  const legs = read.has(/\b(?:legs?|feet|paws?)\b/i);
  const spout = read.has(/\b(?:spout|nozzle|faucet|tap)\b/i);
  const lid = read.has(/\b(?:lid|cap|cover|top|dome)\b/i);
  let top = 0;
  if (tube) {
    const length = 1.15;
    parts.push(surface(limb("Tube", [0, 0.66, -length / 2], [0, 0.66, length / 2], 0.17, solid(c.base)), "metal"));
    top = 0.83;
    if (lens) {
      parts.push(surface(ball("Lens", [0, 0.66, length / 2 + 0.02], [0.15, 0.15, 0.035], solid(c.accent)), "membrane"));
    }
  } else if (boxy || body) {
    const height = 0.9;
    parts.push(surface(box("Body", [0, 0.18 + height / 2, 0], [0.62, height, 0.52], solid(c.base), { round: 0.05 }), "plain"));
    top = 0.18 + height;
  }
  if (screen) {
    parts.push(surface(box("Screen", [0, (top || 0.7) - 0.15, 0.28], [0.36, 0.26, 0.03], solid([82, 164, 186])), "membrane"));
  }
  if (tripod) {
    for (let i = 0; i < 3; i += 1) {
      const angle = (i / 3) * Math.PI * 2;
      parts.push(surface(limb(`TripodLeg${i}`, [0, tube ? 0.52 : 0.28, 0], [Math.cos(angle) * 0.38, 0.03, Math.sin(angle) * 0.38], 0.022, solid(c.secondary)), "metal"));
    }
  } else if (stand) {
    parts.push(surface(box("Base", [0, 0.04, 0], [0.6, 0.08, 0.5], solid(c.secondary), { round: 0.02 }), "stone"));
    parts.push(surface(limb("Stem", [0, 0.06, 0], [0, tube ? 0.52 : 0.3, 0], 0.035, solid(c.secondary)), "metal"));
  }
  if (legs && !tripod) {
    const count = Math.max(2, Math.min(6, read.count("leg", 4)));
    for (let i = 0; i < count; i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const row = Math.floor(i / 2);
      const z = count <= 2 ? 0 : -0.18 + row * 0.36;
      parts.push(surface(limb(`Leg${i}`, [side * 0.2, top || 0.45, z], [side * 0.2, 0.03, z], 0.04, solid(c.secondary)), "metal"));
    }
  }
  if (handle) {
    const y = tube ? 0.55 : Math.max(0.35, (top || 0.75) * 0.62);
    parts.push(surface(limb("Handle", [0.28, y, 0], [0.48, y, 0], 0.04, solid(WOOD)), "wood"));
  }
  if (lens && !tube) {
    parts.push(surface(ball("Lens", [0, (top || 0.7) - 0.05, 0.27], [0.14, 0.14, 0.035], solid(c.accent)), "membrane"));
  }
  if (head) {
    parts.push(surface(ball("Head", [0, (top || 0.8) + 0.04, 0], [0.16, 0.13, 0.16], solid(c.secondary)), "metal"));
  }
  if (spout) {
    parts.push(surface(limb("Spout", [0.16, (top || 0.8) * 0.6, 0.08], [0.44, (top || 0.8) * 0.82, 0.28], 0.04, solid(c.accent)), "metal"));
  }
  if (wheel) {
    for (const side of [-1, 1]) {
      parts.push(surface(ball(`Wheel${side < 0 ? "L" : "R"}`, [side * 0.3, 0.16, 0], [0.08, 0.18, 0.18], solid(DARK)), "metal"));
    }
  }
  if (wing) {
    for (const side of [-1, 1]) {
      parts.push(surface(box(`Wing${side < 0 ? "L" : "R"}`, [side * 0.42, (top || 0.8) * 0.65, -0.02], [0.4, 0.05, 0.28], solid(c.accent), { rot: [0, 0, side * -0.2], round: 0.01 }), "membrane"));
    }
  }
  if (lid) {
    parts.push(surface(ball("Cap", [0, (top || 0.8) + 0.03, 0], [0.22, 0.06, 0.2], solid(c.accent)), "plain"));
  }
  return parts;
}
