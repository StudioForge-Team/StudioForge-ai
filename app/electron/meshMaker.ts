/**
 * StudioForge Brick Maker: the local, subject-aware 3D engine for Roblox-style models.
 *
 * It builds the object the way a Roblox modeller would: readable parts (head, torso, limbs,
 * wheels, blade, roof) placed in 3D, then fused into one solid and rebuilt as clean block faces.
 * That gives three things the blobby text-to-mesh models cannot:
 *
 *   - a Roblox silhouette: chunky, deliberate proportions and hard edges;
 *   - paint on every side: each face takes its colour from the part that owns it, so the back,
 *     top, underside and insides are coloured instead of only a front projection;
 *   - real knowledge of the subject: a sword gets a grip, guard and blade, a house gets walls,
 *     a door gap and a roof, a quadruped gets four legs and a snout.
 *
 * Everything runs on the CPU in milliseconds, needs no download and no key, and always lands
 * inside Roblox's 20,000 triangle budget.
 */

import { classifyDescription, dictionaryCategory, resolveWorldKnowledge, type KnowledgeCategory } from "./worldKnowledge";
import { readAnatomy } from "./anatomyKnowledge";
import { planResearchShapes } from "./researchPlan";
import { normalizePart, STARTING_STRENGTH, type StudyApplication, type StudySurface } from "./subjectStudy";

type V3 = [number, number, number];
/** 0..255. */
type Rgb = [number, number, number];
type Paint = (point: V3, normal: V3) => Rgb;

export type MakerDetail = "Game-ready" | "Balanced" | "Detailed";

export type MakerResult = {
  glb: Buffer;
  triangles: number;
  quads: number;
  vertices: number;
  size: { x: number; y: number; z: number };
  subject: string;
  family: string;
  palette: string[];
  resolution: number;
  parts: number;
  /** The recognised plan supplied the occupancy; the trained model supplied the finish. */
  planGuided?: boolean;
  /** Why the plan took over: the painted reference or the produced field failed plan agreement. */
  planReason?: "reference" | "field" | "planner";
  /** Rendered self-review: the visible defects it saw and the repairs it applied before meshing. */
  visualQa?: {
    score: number;
    rounds: number;
    issues: Array<{ kind: string; view: string; severity: string; detail: string }>;
    fixed: string[];
  };
  notes: string[];
};

/* ------------------------------------------------------------------ */
/* Small maths helpers.                                                */
/* ------------------------------------------------------------------ */

const TAU = Math.PI * 2;
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const scaleRgb = (color: Rgb, factor: number): Rgb => [color[0] * factor, color[1] * factor, color[2] * factor];

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise3(x: number, y: number, z: number, seed = 1): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf), sz = zf * zf * (3 - 2 * zf);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  const x00 = lerp(c(0, 0, 0), c(1, 0, 0), sx);
  const x10 = lerp(c(0, 1, 0), c(1, 1, 0), sx);
  const x01 = lerp(c(0, 0, 1), c(1, 0, 1), sx);
  const x11 = lerp(c(0, 1, 1), c(1, 1, 1), sx);
  return lerp(lerp(x00, x10, sy), lerp(x01, x11, sy), sz);
}

/* ------------------------------------------------------------------ */
/* Shapes: a distance test plus the paint that owns it.                */
/* ------------------------------------------------------------------ */

/** What a part's surface looks like up close, painted on every face. */
type Surface =
  | "plain" | "wood" | "stone" | "metal" | "cloth" | "leaf" | "roof" | "membrane" | "brushedMetal"
  // Material classes the planner can tag explicitly. They map onto the trained model's nearest
  // family and then receive a class-specific PBR correction in generatedMaterial, so glass is
  // not just shiny stone and leather is not just brown cloth.
  | "glass" | "leather" | "ceramic" | "rubber" | "plastic" | "painted" | "weathered"
  | "concrete" | "brick" | "darkWood" | "paleWood" | "goldMetal" | "rustMetal";

export type Shape = {
  name: string;
  sdf: (point: V3) => number;
  paint: Paint;
  /** Conservative bounds in recipe space, used to size the voxel grid. */
  min: V3;
  max: V3;
  surface: Surface;
  /** The prompt explicitly named this part's colour or material, so its palette is authored. */
  explicitSurface?: boolean;
};

const withSurface = (shape: Shape, surface: Surface): Shape => ({ ...shape, surface });

/** Study facts name the same surfaces the recipes do; this is the bridge between the two. */
const STUDY_SURFACES: Record<StudySurface, Surface> = {
  plain: "plain",
  wood: "wood",
  stone: "stone",
  metal: "metal",
  cloth: "cloth",
  leaf: "leaf",
  roof: "roof",
  membrane: "membrane",
};

/** True when a shape is the part a description named: “WingL” is the wing, “PostCap” a post. */
export function studyPartMatches(shapeName: string, part: string): boolean {
  const wanted = normalizePart(part);
  const name = normalizePart(shapeName);
  if (!name || wanted.length < 3) return false;
  return name === wanted || name.startsWith(wanted) || name.endsWith(wanted) || name.includes(wanted);
}

/** The span of a group of parts along one axis, the way a wingspan is measured. */
function unionExtent(shapes: Shape[], index: number): number {
  const low = Math.min(...shapes.map((shape) => shape.min[index]));
  const high = Math.max(...shapes.map((shape) => shape.max[index]));
  return high - low;
}

/**
 * Scales a part along one axis about a pivot, keeping its paint.
 *
 * The pivot matters for pairs: two wings grown about their own centres widen, but the span between
 * them does not grow, so “wingspan twice the body” never arrives. Growing each one away from the
 * body (pivot at its inner edge) widens the span and keeps the wings attached.
 */
function scaleShape(shape: Shape, factor: number, axis: "x" | "y" | "z", pivot?: number): Shape {
  const index = axis === "x" ? 0 : axis === "y" ? 1 : 2;
  const centre = pivot ?? (shape.min[index] + shape.max[index]) / 2;
  const min = [...shape.min] as V3;
  const max = [...shape.max] as V3;
  min[index] = centre + (shape.min[index] - centre) * factor;
  max[index] = centre + (shape.max[index] - centre) * factor;
  // Distance is measured in the unscaled frame and scaled back, so the surface nets contour
  // lands where the wider/narrower part actually is.
  return {
    ...shape,
    min,
    max,
    sdf: (point: V3): number => {
      const local = [...point] as V3;
      local[index] = centre + (point[index] - centre) / factor;
      return shape.sdf(local) * factor;
    },
  };
}

/**
 * Applies what the app studied about the subject to the authored parts.
 *
 * Only the parts the description names are touched: a page saying the roof is thatched must not
 * repaint the posts. Sizes are blended toward the studied ratio by the lesson's strength, so a
 * first lookup nudges a recipe instead of overruling it, and a subject whose studied facts keep
 * producing better builds gets them applied harder.
 */
export function applyStudyToShapes(
  shapes: Shape[],
  application: StudyApplication,
): { shapes: Shape[]; applied: string[] } {
  const strength = Math.min(1, Math.max(0.2, application.lesson.strength || STARTING_STRENGTH));
  const applied: string[] = [];
  let next = shapes;

  const claimed = new Set<string>();
  for (const fact of application.study.materials) {
    const part = fact.part;
    if (!part) continue;
    // Two statements can land on one part (“a stone well … thatched roof”); the first one read is
    // the one the sentence was about, so a later fact does not repaint a part already settled.
    if (next.filter((shape) => studyPartMatches(shape.name, part)).every((shape) => claimed.has(shape.name))) continue;
    const surface = STUDY_SURFACES[fact.surface];
    if (!surface) continue;
    let changed = 0;
    next = next.map((shape) => {
      // A surface the user named is an instruction, not a research placeholder. Even when a
      // caller applies a study after prompt intent, the description must not overrule it.
      if (shape.explicitSurface || shape.surface === surface || !studyPartMatches(shape.name, part)) return shape;
      claimed.add(shape.name);
      changed += 1;
      return withSurface(shape, surface);
    });
    if (changed) applied.push(`${fact.surface} on the ${part}`);
  }

  for (const scale of application.study.scales) {
    const onShapes = next.filter((shape) => studyPartMatches(shape.name, scale.part));
    if (!onShapes.length) continue;
    // A “long” tail runs along whichever axis the part is longest on, not always X.
    const index = scale.axis === "y"
      ? 1
      : scale.axis === "x"
        ? 0
        : scale.axis === "z"
          ? 2
          : [0, 1, 2].reduce((best, axis) => (unionExtent(onShapes, axis) > unionExtent(onShapes, best) ? axis : best), 0);
    const partExtent = unionExtent(onShapes, index);
    const relativeTo = scale.relativeTo;
    const against = relativeTo ? next.filter((shape) => studyPartMatches(shape.name, relativeTo)) : [];
    const target = against.length ? unionExtent(against, index) * scale.factor : 0;
    let stated = scale.factor;
    if (target > 0 && partExtent > 0) {
      // “twice as wide as the stem” is already true of a mushroom whose cap is four stems wide.
      // Applying the number anyway inflated the cap and cost the mesh real structure, so a fact
      // the recipe already satisfies is declined rather than applied.
      if (partExtent >= target * 0.98) continue;
      // The statement is about the whole span (“wingspan twice the body”), so the lift each part
      // receives is whatever makes the span reach the target — not the factor applied per part.
      stated = Math.min(6, target / partExtent);
    }
    const factor = 1 + (stated - 1) * strength;
    if (Math.abs(factor - 1) < 0.02) continue;
    const axis = index === 0 ? "x" : index === 1 ? "y" : "z";
    const low = Math.min(...onShapes.map((shape) => shape.min[index]));
    const high = Math.max(...onShapes.map((shape) => shape.max[index]));
    const groupCentre = (low + high) / 2;
    let changed = 0;
    next = next.map((shape) => {
      if (!studyPartMatches(shape.name, scale.part)) return shape;
      changed += 1;
      const centre = (shape.min[index] + shape.max[index]) / 2;
      // Parts off to one side grow away from the group's middle; a part that spans it grows
      // about its own centre.
      const pivot = Math.abs(centre - groupCentre) < 1e-9 ? centre : centre > groupCentre ? shape.min[index] : shape.max[index];
      return scaleShape(shape, factor, axis, pivot);
    });
    if (changed) applied.push(`${scale.part} ×${factor.toFixed(2)}`);
  }

  return { shapes: next, applied };
}

/**
 * A surface named by a recipe, as a number the mesh can carry.
 *
 * The bake used to apply one material family to a whole model, so a stone well with a wooden roof
 * was stone everywhere (or planks everywhere). The plan already knows which part owns each cell;
 * this code travels with the geometry as a vertex attribute so the baker can pick the material
 * per texel instead of guessing from the prompt.
 */
export type SurfaceCode = number;
const SURFACE_CODES: Record<Surface, SurfaceCode> = {
  plain: 0, wood: 1, stone: 2, metal: 3, cloth: 4, leaf: 5, roof: 6, membrane: 7,
  // Same metal family as code 3, but its own atlas slot and a flat, directional finish. Large
  // hull plates and chest hardware read as brushed sheet; the blade and bucket keep code 3.
  brushedMetal: 11,
  // Distinct compact material classes. Codes are vertex attributes and atlas chart separators;
  // they stay under 256 so the existing 8-bit _MATERIAL path carries them unchanged.
  glass: 12, leather: 13, ceramic: 14, rubber: 15, plastic: 16, painted: 17,
  weathered: 18, concrete: 19, brick: 20, darkWood: 21, paleWood: 22, goldMetal: 23, rustMetal: 24,
};
export const surfaceCodeOf = (surface: Surface): SurfaceCode => SURFACE_CODES[surface] ?? 0;

/**
 * Thin appendages are their own material in every body plan: an insect's wing, a fish's fin, a
 * bird's wing, a banner-like veil. Recipes may still override any of these by naming the part in
 * their own rules, which run afterwards.
 */
const MEMBRANE_PART = /^(?:Wing\w*|Fin(?:L|R|Tail|Dorsal|Caudal|Pectoral|Upper|Lower|Front|Rear)?|Dorsal\w*|Caudal\w*|Membrane\w*|Vane\w*|Feather\w*|Veil\w*|Web\w*|Frill\w*)$/;

/**
 * Applies the generic membrane surface to thin appendages a recipe left as plain. Recipes that
 * name a wing or fin in their own rules keep that choice, because their rules already ran.
 */
const membraneParts = (parts: Shape[]): Shape[] =>
  parts.map((shape) => (shape.surface === "plain" && MEMBRANE_PART.test(shape.name)
    ? withSurface(shape, "membrane")
    : shape));

/** Applies surface detail to a finished part list by name, so recipes stay readable. */
const surfacesFor = (parts: Shape[], rules: Array<[RegExp, Surface]>): Shape[] =>
  parts.map((shape) => {
    const base = MEMBRANE_PART.test(shape.name) ? withSurface(shape, "membrane") : shape;
    for (const [pattern, surface] of rules) if (pattern.test(shape.name)) return withSurface(base, surface);
    return base;
  });

/**
 * Applies material words the recipe would otherwise miss. The recipe already knows a chair is
 * joinery, but it cannot know that this particular chair is walnut, leather or painted. Only
 * surfaces that are compatible with the prompt are remapped, so a steel hinge stays steel in a
 * wooden door and a stone wall stays stone in a brick prompt only if the user asked for brick.
 */
function refinePromptSurfaces(parts: Shape[], prompt: string, subject?: string): Shape[] {
  const text = prompt.toLowerCase();
  const species: Surface | null = /\b(?:oak|walnut|mahogany|ebony|teak|dark\s+wood|rosewood)\b/.test(text)
    ? "darkWood"
    : /\b(?:pine|birch|maple|ash|bamboo|pale\s+wood|light\s+wood)\b/.test(text) ? "paleWood" : null;
  const hardware: Surface | null = /\b(?:gold|golden|brass|bronze)\b/.test(text)
    ? "goldMetal"
    : /\b(?:rust|rusted|rusty|corroded|oxidized)\b/.test(text) ? "rustMetal" : null;
  const explicitFinish: Surface | null = /\b(?:brushed|satin)\b/.test(text)
    ? "brushedMetal"
    : /\b(?:polished|mirror\s+finish)\b/.test(text) ? "metal" : null;
  const refined = parts.map((shape) => {
    const name = shape.name.toLowerCase();
    let surface = shape.surface;
    if (/\b(?:glass|window|windowpane|pane|lens|mirror)\b/.test(text) && (surface === "plain" || surface === "membrane" || /pane|glass|window|lens|mirror/.test(name))) surface = "glass";
    if (/\b(?:leather|suede|hide|upholstery)\b/.test(text) && (surface === "cloth" || surface === "plain" || /seat|cushion|back|arm|pad|upholst/.test(name))) surface = "leather";
    if (/\b(?:ceramic|porcelain|pottery|clay|terracotta)\b/.test(text) && (surface === "plain" || surface === "stone" || surface === "wood")) surface = "ceramic";
    if (/\b(?:rubber|tyre|tire)\b/.test(text) && (surface === "plain" || surface === "cloth" || /wheel|tyre|tire/.test(name))) surface = "rubber";
    // A plastic object is plastic all through its shell. Metal fittings and glass panes keep
    // their own finishes, which is why those surfaces are excluded rather than repainted.
    if (/\b(?:plastic|acrylic|resin)\b/.test(text) && (surface === "plain" || surface === "cloth" || surface === "wood" || surface === "stone")) surface = "plastic";
    if (/\b(?:painted|enamel|lacquer|glossy)\b/.test(text) && (surface === "plain" || surface === "wood" || surface === "metal")) surface = "painted";
    if (/\b(?:weathered|aged|distressed|worn|barn\s+wood)\b/.test(text) && (surface === "wood" || surface === "plain" || surface === "metal")) surface = "weathered";
    if (/\b(?:concrete|cement)\b/.test(text) && (surface === "stone" || surface === "plain" || surface === "wood")) surface = "concrete";
    if (/\b(?:brick|masonry|brickwork)\b/.test(text) && (surface === "stone" || surface === "plain" || surface === "wood")) surface = "brick";
    if (species && (surface === "wood" || surface === "roof" || surface === "plain")) surface = species;
    if (hardware && surface === "metal") surface = hardware;
    // A finish word plus a metal noun names the whole object (a brushed-metal chair), not only
    // hardware that the recipe happened to tag as metal. Keep the override narrow so "brushed
    // wool" does not turn a textile into sheet metal.
    const metalObject = /\b(?:metal|steel|iron|chrome|silver|aluminium|aluminum)\b/.test(text);
    if (explicitFinish && (surface === "metal" || (metalObject && (surface === "plain" || surface === "wood" || surface === "stone")))) {
      surface = explicitFinish;
    }
    return surface === shape.surface ? shape : withSurface(shape, surface);
  });
  return applyPromptRegions(refined, prompt, subject);
}

/* ------------------------------------------------------------------ */
/* Smart regions: different colours and finishes on different parts.   */
/* ------------------------------------------------------------------ */

/**
 * Part nouns a prompt can aim a colour or material at. The left pattern is the noun as a user
 * writes it; the right one selects the planner's part names for that area. A door's slab is
 * `DoorPanel` and its joinery is `PostL`/`Stile`/`Rail`, so "a red door with a black frame"
 * paints the two areas separately instead of flooding the whole model with the first colour.
 */
const REGION_TARGETS: Array<{ noun: RegExp; parts: RegExp }> = [
  { noun: /\bhinges?\b/, parts: /hinge/i },
  { noun: /\bknobs?\b/, parts: /knob/i },
  { noun: /\bhandles?\b/, parts: /handle|grip/i },
  { noun: /\b(?:locks?|keyholes?|latches?|bolts?|hasps?)\b/, parts: /lock|keyhole|latch|bolt|hasp/i },
  { noun: /\b(?:screws?|rivets?|nails?|fasteners?)\b/, parts: /screw|rivet|nail|fastener/i },
  { noun: /\b(?:frames?|trim|edging|borders?)\b/, parts: /frame|post|stile|rail|lintel|sill|trim|border|edging/i },
  { noun: /\bpanels?\b/, parts: /panel/i },
  { noun: /\b(?:planks?|boards?|slabs?)\b/, parts: /plank|board|panel|slab/i },
  { noun: /\bdoors?\b/, parts: /door/i },
  // Generic anatomy used by research-built objects. A research plan names parts such as Tube,
  // Body, Base and Handle, so a prompt can finish one of them even when the subject is unknown.
  { noun: /\b(?:shells?|bodies|body|hulls?|torsos?|trunks?)\b/, parts: /shell|body|hull|torso|trunk|carapace|case/i },
  { noun: /\b(?:tubes?|pipes?|barrels?|drums?|shafts?|poles?|stems?|masts?)\b/, parts: /tube|pipe|barrel|drum|shaft|pole|stem|mast/i },
  { noun: /\b(?:covers?|domes?|hoods?)\b/, parts: /cover|dome|hood|top/i },
  { noun: /\b(?:screens?|displays?|monitors?|lenses?|lens)\b/, parts: /screen|display|monitor|lens|glass/i },
  { noun: /\b(?:guards?|hilts?|pommels?)\b/, parts: /guard|hilt|pommel/i },
  { noun: /\b(?:roofs?|shingles?)\b/, parts: /roof|shingle/i },
  { noun: /\bwalls?\b/, parts: /wall/i },
  { noun: /\b(?:floors?|floorboards?)\b/, parts: /floor/i },
  { noun: /\bseats?\b/, parts: /seat/i },
  { noun: /\b(?:legs?|feet)\b/, parts: /leg|foot|feet/i },
  { noun: /\b(?:backrests?|backs?)\b/, parts: /back|backrest/i },
  { noun: /\b(?:cushions?|pads?|upholstery)\b/, parts: /cushion|pad|upholster/i },
  { noun: /\b(?:wheels?|tyres?|tires?)\b/, parts: /wheel|tyre|tire/i },
  { noun: /\b(?:blades?|edges?)\b/, parts: /blade|edge/i },
  { noun: /\b(?:lids?|crowns?|tops?)\b/, parts: /lid|crown|top/i },
  { noun: /\b(?:bases?|plinths?)\b/, parts: /base|plinth|foot/i },
  { noun: /\b(?:straps?|bands?)\b/, parts: /strap|band|trim/i },
  { noun: /\bwindows?\b/, parts: /window|pane|glass/i },
  // Clothing nouns must scope a colour to the garment. "Grey coat" used to paint the head and
  // hands grey because no region owned the coat word.
  { noun: /\b(?:coats?|jackets?|robes?|cloaks?|gowns?|dress(?:es)?)\b/, parts: /robe|coat|jacket|cloak|gown|dress/i },
  { noun: /\b(?:shirts?|sweaters?|jumpers?|uniforms?|skirts?|trousers?|pants?|shorts?)\b/, parts: /shirt|sweater|jumper|uniform|skirt|trouser|pant|short/i },
  { noun: /\b(?:hats?|caps?|helmets?|hoods?)\b/, parts: /hat|cap|helmet|hood|brim|cone/i },
];

/** Material words a prompt can aim at one area, with the finish each one asks for. */
const REGION_MATERIALS: Array<{ word: RegExp; surface: Surface; colour?: Rgb }> = [
  { word: /\b(?:brass|gold|golden|gilded)\b/, surface: "goldMetal", colour: [246, 190, 58] },
  { word: /\b(?:brushed|satin)\b/, surface: "brushedMetal" },
  { word: /\b(?:rust|rusted|rusty|corroded|oxidized|oxidised)\b/, surface: "rustMetal", colour: [150, 82, 48] },
  { word: /\b(?:iron|steel|gunmetal|forged)\b/, surface: "metal", colour: [96, 102, 112] },
  { word: /\b(?:metal|metallic|chrome|silver)\b/, surface: "metal" },
  { word: /\b(?:walnut|mahogany|ebony|teak|rosewood|dark\s+wood)\b/, surface: "darkWood" },
  { word: /\b(?:oak|cedar|warm\s+wood)\b/, surface: "darkWood", colour: [152, 104, 58] },
  { word: /\b(?:pine|birch|maple|ash|bamboo|pale\s+wood|light\s+wood)\b/, surface: "paleWood" },
  { word: /\b(?:wood|wooden|timber|plank)\b/, surface: "wood" },
  { word: /\b(?:stone|rock|granite|marble|slate)\b/, surface: "stone" },
  { word: /\b(?:brick|masonry)\b/, surface: "brick", colour: [160, 78, 58] },
  { word: /\b(?:concrete|cement)\b/, surface: "concrete" },
  { word: /\b(?:glass|clear|transparent)\b/, surface: "glass" },
  { word: /\b(?:leather|suede)\b/, surface: "leather", colour: [116, 78, 52] },
  { word: /\b(?:cloth|fabric|linen|canvas|velvet|wool)\b/, surface: "cloth" },
  { word: /\b(?:ceramic|porcelain|pottery|clay|terracotta)\b/, surface: "ceramic" },
  { word: /\b(?:plastic|acrylic|resin)\b/, surface: "plastic" },
  { word: /\b(?:rubber)\b/, surface: "rubber" },
  { word: /\b(?:painted|enamel|lacquer|glossy)\b/, surface: "painted" },
  { word: /\b(?:weathered|aged|distressed|barn\s+wood)\b/, surface: "weathered" },
];

/**
 * Parts that keep their own finish when a colour names the whole subject. A red car has a red
 * body, not red tyres and windows; a red door keeps its iron fittings. An explicit target
 * ("red wheels") still overrides this.
 */
const REGION_DETAIL = /hinge|lock|keyhole|knob|latch|bolt|screw|nail|rivet|bracket|chain|wheel|tyre|tire|window|pane|glass|lens|mirror|light|lamp|bulb|blade|edge|handle|grip|eye|nose/i;

/** A structural door or cabinet panel contains "pane", but is not a window detail. */
const regionDetailPart = (name: string): boolean => REGION_DETAIL.test(name) && !/panel/i.test(name);

/**
 * Words that describe the request rather than a part. The target fallback is intentionally
 * conservative: a clause only owns a part by name when the part name contains the noun, so an
 * unknown noun cannot repaint a whole model.
 */
const REGION_TARGET_STOP = new Set([
  "with", "and", "the", "a", "an", "of", "made", "from", "in", "on", "for", "to", "its",
  "their", "this", "that", "which", "who", "is", "are", "was", "were", "has", "have",
  "like", "all", "whole", "very", "more", "trimmed", "covered", "filled", "surrounded",
  "standing", "sitting", "featuring", "holding", "carrying", "wearing", "plus",
]);

function singularRegionWord(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.endsWith("ves")) return `${word.slice(0, -3)}f`;
  if (word.endsWith("ss") || word.endsWith("us")) return word;
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/** Nouns a part clause can aim at, for parts RESEARCH names in its own vocabulary. */
function regionTargetWords(clause: string): string[] {
  const words: string[] = [];
  for (const raw of clause.toLowerCase().split(/[^a-z]+/)) {
    if (raw.length < 3 || REGION_TARGET_STOP.has(raw)) continue;
    if (REGION_MATERIALS.some((rule) => rule.word.test(raw))) continue;
    if (COLOR_WORDS.some(([pattern]) => pattern.test(raw))) continue;
    const word = singularRegionWord(raw);
    if (word.length >= 3 && !words.includes(word)) words.push(word);
  }
  return words;
}

const luminanceOf = (colour: Rgb): number => colour[0] * 0.2126 + colour[1] * 0.7152 + colour[2] * 0.0722;

/**
 * Paints a colour over a part while keeping that part's own light and shade. A flat `mixRgb`
 * toward the named colour would flatten the metal gradient and the speckle a recipe painted;
 * scaling the colour to the part's current luminance keeps the relief and only changes its hue.
 */
function tintPaint(paint: Paint, colour: Rgb, amount: number): Paint {
  return (point, normal) => {
    const base = paint(point, normal);
    const scale = (luminanceOf(base) + 6) / Math.max(1, luminanceOf(colour));
    return mixRgb(base, [colour[0] * scale, colour[1] * scale, colour[2] * scale], amount);
  };
}

/** Families that are close enough for a material word to colour them. */
function surfaceFamilyOf(surface: Surface): string {
  switch (surface) {
    case "wood": case "darkWood": case "paleWood": return "wood";
    case "metal": case "brushedMetal": case "goldMetal": case "rustMetal": return "metal";
    case "stone": case "brick": case "concrete": case "weathered": return "stone";
    case "cloth": case "leather": return "cloth";
    case "painted": case "plastic": return "painted";
    default: return surface;
  }
}

/** Splits a prompt where one area description ends and the next begins. */
function regionClauses(prompt: string): string[] {
  return prompt
    .toLowerCase()
    .split(/\s*(?:[,;.!?]|\band\b|\bwith\b|\bplus\b|\btrimmed\s+with\b|\bcovered\s+in\b)\s*/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

/**
 * Whether the prompt itself names a colour or a material. Recipe palettes are category defaults
 * (a door is brown wood, a sword is grey steel) and must only be used when the user asked for a
 * surface, not when the prompt merely names the object.
 */
export function hasPromptSurfaceHints(prompt: string): boolean {
  const text = prompt.toLowerCase();
  return COLOR_WORDS.some(([pattern]) => pattern.test(text))
    || REGION_MATERIALS.some((rule) => rule.word.test(text));
}

/**
 * Applies prompt colours and material words per area.
 *
 * The old reading took only the first colour for the entire build, so "a red wooden door with
 * brass hinges and a black frame" could only produce one of those three finishes. Each clause is
 * now read for a colour, a material and the part noun it names, and only matching parts change:
 * a colour with a named part paints that part, a material word switches that part's finish, and
 * a colour with no part paints the body while leaving fittings and glass alone.
 */
export function applyPromptRegions(parts: Shape[], prompt: string, subject?: string): Shape[] {
  const clauses = regionClauses(prompt);
  const subjectText = (subject ?? headClause(prompt)).toLowerCase();
  const subjectIsDetail = REGION_DETAIL.test(subjectText);
  const hints: Array<{
    colour: Rgb | null;
    material: (typeof REGION_MATERIALS)[number] | null;
    target: RegExp | null;
    targetWords: string[];
    subjectWide: boolean;
  }> = [];
  for (const [index, clause] of clauses.entries()) {
    const colour = COLOR_WORDS.find(([pattern]) => pattern.test(clause))?.[1] ?? null;
    const material = REGION_MATERIALS.find((rule) => rule.word.test(clause)) ?? null;
    const targetRule = REGION_TARGETS.find((rule) => rule.noun.test(clause)) ?? null;
    // A material or colour in the head clause describes the whole subject unless the same clause
    // names a particular part. "A metal door" is a door made of metal, not only the slab called
    // DoorPanel; "a metal door with a wooden frame" still lets the trailing frame clause override
    // the finish. This is kept per clause so an accessory clause ("with brass hinges") stays local.
    const subjectWide = index === 0 && (!targetRule || targetRule.noun.test(subjectText));
    const target = subjectWide ? null : targetRule?.parts ?? null;
    const targetWords = subjectWide ? [] : regionTargetWords(clause);
    if (!colour && !material) continue;
    hints.push({ colour, material, target, targetWords, subjectWide });
  }
  if (!hints.length) return parts;
  return parts.map((shape) => {
    let next = shape;
    for (const [hintIndex, hint] of hints.entries()) {
      // A later explicit part clause owns that part. Do not tint its base first, or a black
      // frame would inherit the body's red hue and read as dark red instead of black.
      if (hint.subjectWide && hints.slice(hintIndex + 1).some((later) => later.target?.test(next.name))) continue;
      const nameKey = next.name.toLowerCase().replace(/[^a-z]/g, "");
      const named = hint.target
        ? hint.target.test(next.name)
        : hint.targetWords.some((word) => nameKey.includes(word));
      if (hint.target && !named) continue;
      // No named area: a material word colours its own family, and a bare colour paints the body.
      if (!hint.target && !named && hint.material && !hint.subjectWide
        && surfaceFamilyOf(next.surface) !== surfaceFamilyOf(hint.material.surface)) continue;
      // A species/finish is more specific than the generic word that names its family. Do not let
      // the broad "wood" rule in REGION_MATERIALS repaint dark walnut (or generic "metal" repaint
      // brushed steel) just because both sit in the same family.
      if (!hint.target && !named && hint.material && !hint.colour && !hint.subjectWide
        && next.surface !== hint.material.surface
        && surfaceFamilyOf(next.surface) === surfaceFamilyOf(hint.material.surface)) continue;
      if (!hint.target && !hint.material && regionDetailPart(next.name)) continue;
      // A named subject material covers its shell, but fittings and glass keep their own finish.
      // This is what keeps a metal door from painting over its iron handle with the door metal.
      // A roof is construction, not a finish: "a stone tower" is masonry with a shingled cap, and
      // repainting the cap as stone baked the masonry courses across a cone as a woven lattice.
      if (hint.subjectWide && !subjectIsDetail
        && (regionDetailPart(next.name) || next.surface === "roof")) continue;
      let paint = next.paint;
      let surface = next.surface;
      if (hint.material) {
        surface = hint.material.surface;
        if (!hint.colour && hint.material.colour) paint = tintPaint(paint, hint.material.colour, 0.5);
      }
      if (hint.colour) paint = tintPaint(paint, hint.colour, named || hint.material ? 0.82 : 0.72);
      next = { ...next, paint, surface, explicitSurface: true };
    }
    return next;
  });
}

const frac = (value: number): number => value - Math.floor(value);

/**
 * Procedural surface detail, sampled in 3D so it wraps every face of a part instead of being
 * projected from one side. This is what stops a flat colour reading as plastic.
 */
const boundaryDistance = (value: number, period: number): number => {
  const local = frac(value / period) * period;
  return Math.min(local, period - local);
};

function surfaceGrain(_surface: Surface, _point: V3, _normal: V3, _cell: number): number {
  // Surface detail now comes from the build's generated texture maps, not from a stock per-part
  // grain. Returning a constant also keeps coplanar block faces mergeable: a per-voxel colour
  // wobble split every face into thousands of one-block quads.
  return 1;
}

/** A part's colour after its surface detail is applied. */
function faceColour(shape: Shape, point: V3, normal: V3, shade: number, cell: number): Rgb {
  const base = shape.paint(point, normal);
  const factor = surfaceGrain(shape.surface, point, normal, cell) * shade;
  return [
    Math.min(255, Math.max(0, base[0] * factor)),
    Math.min(255, Math.max(0, base[1] * factor)),
    Math.min(255, Math.max(0, base[2] * factor)),
  ];
}

/** Undoes an XYZ Euler rotation, so rotated shapes can be sampled in their own space. */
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

/** Rotates the eight corners of a box and returns their axis-aligned bounds. */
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
        for (let axis = 0; axis < 3; axis += 1) {
          const value = at[axis] + [x, y, z][axis];
          min[axis] = Math.min(min[axis], value);
          max[axis] = Math.max(max[axis], value);
        }
      }
    }
  }
  return { min, max };
}

type BoxOptions = { round?: number; rot?: V3 };

/** A box. Rounded corners stay hard in a voxel build, but they cut clean steps in the silhouette. */
function box(name: string, at: V3, size: V3, paint: Paint, options: BoxOptions = {}): Shape {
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
    sdf: (point) => {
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

/** An ellipsoid; one radius keeps it a sphere. */
function ball(name: string, at: V3, radii: V3, paint: Paint): Shape {
  const small = Math.min(radii[0], radii[1], radii[2]);
  return {
    name,
    paint,
    min: [at[0] - radii[0], at[1] - radii[1], at[2] - radii[2]],
    max: [at[0] + radii[0], at[1] + radii[1], at[2] + radii[2]],
    sdf: (point) => {
      const x = (point[0] - at[0]) / radii[0];
      const y = (point[1] - at[1]) / radii[1];
      const z = (point[2] - at[2]) / radii[2];
      return (Math.hypot(x, y, z) - 1) * small;
    },
    surface: "plain",
  };
}

/** A capsule between two points: limbs, handles, tails and fingers. */
function limb(name: string, a: V3, b: V3, radius: number, paint: Paint): Shape {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const lengthSq = dx * dx + dy * dy + dz * dz || 1;
  return {
    name,
    paint,
    min: [Math.min(a[0], b[0]) - radius, Math.min(a[1], b[1]) - radius, Math.min(a[2], b[2]) - radius],
    max: [Math.max(a[0], b[0]) + radius, Math.max(a[1], b[1]) + radius, Math.max(a[2], b[2]) + radius],
    sdf: (point) => {
      const px = point[0] - a[0], py = point[1] - a[1], pz = point[2] - a[2];
      const t = clamp01((px * dx + py * dy + pz * dz) / lengthSq);
      return Math.hypot(px - dx * t, py - dy * t, pz - dz * t) - radius;
    },
    surface: "plain",
  };
}

/** A cone standing along its local Y axis, after `rot`. Beaks, spikes, towers, lamp shades. */
function cone(name: string, at: V3, radius: number, height: number, paint: Paint, rot: V3 = [0, 0, 0]): Shape {
  const half: V3 = [radius, height / 2, radius];
  const bounds = rotatedBounds(at, half, rot);
  return {
    name,
    paint,
    min: bounds.min,
    max: bounds.max,
    sdf: (point) => {
      const local = unrotate([point[0] - at[0], point[1] - at[1], point[2] - at[2]], rot);
      const t = clamp01((local[1] + height / 2) / height);
      const ring = Math.hypot(local[0], local[2]) - radius * (1 - t);
      return Math.max(ring, Math.abs(local[1]) - height / 2);
    },
    surface: "plain",
  };
}

/**
 * A ring around the local Y axis: barrel hoops, wheel rims, column collars.
 *
 * The barrel recipe used solid ellipsoids for its hoops. At the lower and upper bands the body's
 * ellipsoid has already tapered inward, so the disc stood off the staves and rendered as a plate
 * skewered through the barrel. A torus keeps the band on the surface at every height.
 */
function band(name: string, at: V3, radius: number, thickness: number, paint: Paint, rot: V3 = [0, 0, 0]): Shape {
  const bounds = rotatedBounds(at, [radius + thickness, thickness, radius + thickness], rot);
  return {
    name,
    paint,
    min: bounds.min,
    max: bounds.max,
    sdf: (point) => {
      const local = unrotate([point[0] - at[0], point[1] - at[1], point[2] - at[2]], rot);
      const radial = Math.hypot(local[0], local[2]) - radius;
      return Math.hypot(radial, local[1]) - thickness;
    },
    surface: "plain",
  };
}

/** A capped cylinder along the local Y axis, after `rot`. Wheels, shafts, rims, posts. */
function cylinder(name: string, at: V3, radius: number, height: number, paint: Paint, rot: V3 = [0, 0, 0]): Shape {
  const bounds = rotatedBounds(at, [radius, height / 2, radius], rot);
  return {
    name,
    paint,
    min: bounds.min,
    max: bounds.max,
    sdf: (point) => {
      const local = unrotate([point[0] - at[0], point[1] - at[1], point[2] - at[2]], rot);
      const radial = Math.hypot(local[0], local[2]) - radius;
      const axial = Math.abs(local[1]) - height / 2;
      const outside = Math.hypot(Math.max(radial, 0), Math.max(axial, 0));
      return outside + Math.min(Math.max(radial, axial), 0);
    },
    surface: "plain",
  };
}

/**
 * A surface of revolution around Y, from a radius profile, for turned forms: a barrel's bulge, a
 * column's taper, a vase's belly. `radiusAt` takes 0 at the base and 1 at the top.
 */
function lathe(
  name: string,
  at: V3,
  height: number,
  maxRadius: number,
  radiusAt: (t: number) => number,
  paint: Paint,
): Shape {
  return {
    name,
    paint,
    min: [at[0] - maxRadius, at[1] - height / 2, at[2] - maxRadius],
    max: [at[0] + maxRadius, at[1] + height / 2, at[2] + maxRadius],
    sdf: (point) => {
      const dy = point[1] - at[1];
      const t = clamp01((dy + height / 2) / height);
      const radial = Math.hypot(point[0] - at[0], point[2] - at[2]) - radiusAt(t);
      const axial = Math.abs(dy) - height / 2;
      const outside = Math.hypot(Math.max(radial, 0), Math.max(axial, 0));
      return outside + Math.min(Math.max(radial, axial), 0);
    },
    surface: "plain",
  };
}

/** A gable roof: a triangular prism running along Z, sitting on its own base. */
function roof(name: string, at: V3, width: number, height: number, depth: number, paint: Paint): Shape {
  const halfW = width / 2;
  return {
    name,
    paint,
    min: [at[0] - halfW, at[1], at[2] - depth / 2],
    max: [at[0] + halfW, at[1] + height, at[2] + depth / 2],
    sdf: (point) => {
      const x = Math.abs(point[0] - at[0]);
      const y = point[1] - at[1];
      const z = Math.abs(point[2] - at[2]);
      // The prism is the region between its base (y = 0) and the sloping ridge
      // (y = height * (1 - x / halfW)). Return a negative value inside that region and a
      // positive one above, below or beside it. The previous expression used the slope with
      // the opposite sign, so every point inside the roof read as outside and the voxeliser
      // silently dropped the gable. That is why a house came out with a flat, body-height top.
      const ridge = height * (1 - x / halfW);
      return Math.max(
        Math.max(x - halfW, z - depth / 2),
        Math.max(-y, y - ridge),
      );
    },
    surface: "plain",
  };
}

/* ------------------------------------------------------------------ */
/* Paint: every face asks the surface what colour it is.               */
/* ------------------------------------------------------------------ */

const solid = (color: Rgb): Paint => () => color;

/** Lighter on the underside (a belly, a blade's flat) and darker on top. */
const belly = (top: Rgb, bottom: Rgb, low: number, high: number): Paint => (point) =>
  mixRgb(top, bottom, 1 - clamp01((point[1] - low) / (high - low || 1)));

const vertical = (bottom: Rgb, top: Rgb, low: number, high: number): Paint => (point) =>
  mixRgb(bottom, top, clamp01((point[1] - low) / (high - low || 1)));

/** Deterministic speckle: spots on a mushroom cap, freckles, rust. */
const speckle = (base: Rgb, spots: Rgb, seed = 1, frequency = 9): Paint => (point) =>
  noise3(point[0] * frequency + seed, point[1] * frequency, point[2] * frequency, seed) > 0.54 ? spots : base;

/** Metal with a lit top edge and a dark underside, so a blade reads from every angle. */
const metalTone = (metal: Rgb): Paint => (point, normal) => {
  const upward = clamp01(normal[1] * 0.5 + 0.5);
  return scaleRgb(metal, 0.78 + upward * 0.34);
};

/* ------------------------------------------------------------------ */
/* Reading the prompt.                                                 */
/* ------------------------------------------------------------------ */

type Look = {
  accent: Rgb;
  /** Whether the prompt actually named a colour, so families can fall back to their own. */
  hasAccent: boolean;
  secondary: Rgb;
  metal: Rgb;
  wood: Rgb;
  leaf: Rgb;
  stone: Rgb;
  dark: Rgb;
  light: Rgb;
  glow: Rgb;
  glowing: boolean;
  weathered: boolean;
  snowy: boolean;
  mossy: boolean;
  wings: boolean;
  horns: boolean;
  helmet: boolean;
  cape: boolean;
  crown: boolean;
  weapon: string | null;
};

const WHITE: Rgb = [236, 236, 230];
const WOOD: Rgb = [112, 76, 44];
const METAL: Rgb = [158, 166, 176];
const LEAF: Rgb = [66, 138, 70];
const STONE: Rgb = [132, 134, 138];

/** Seeded design values for one build. With no seed every accessor returns the authored default. */
export type Design = {
  active: boolean;
  seed: number;
  between: (low: number, high: number) => number;
  int: (low: number, high: number, fallback: number) => number;
  pick: <T>(items: readonly T[], fallback: T) => T;
  chance: (probability: number, fallback: boolean) => boolean;
};

function designFor(seed: number): Design {
  const active = Number.isFinite(seed) && seed > 0;
  let state = (Math.abs(Math.trunc(seed)) >>> 0) || 1;
  const rnd = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  return {
    active,
    seed,
    between: (low, high) => (active ? low + rnd() * (high - low) : (low + high) / 2),
    int: (low, high, fallback) => (active ? low + Math.floor(rnd() * (high - low + 1)) : fallback),
    pick: <T,>(items: readonly T[], fallback: T): T =>
      (active && items.length ? items[Math.floor(rnd() * items.length)] ?? fallback : fallback),
    chance: (probability, fallback) => (active ? rnd() < probability : fallback),
  };
}

// A prompt that names a colour or a species keeps it. Otherwise each build picks a plausible
// material from its own family, which is the difference between six identical oak chairs and a
// set of oak, walnut, cherry and ash ones.
const WOOD_SPECIES: Rgb[] = [
  [152, 104, 58], // oak
  [128, 84, 52], // walnut
  [126, 66, 48], // cherry
  [178, 136, 88], // ash
  [196, 164, 120], // maple
  [124, 86, 50], // teak
  [104, 72, 46], // dark walnut
  [186, 146, 92], // pine
];
const METAL_FINISHES: Rgb[] = [
  [158, 166, 176], // steel
  [178, 184, 192], // bright steel
  [104, 110, 120], // iron
  [188, 150, 76], // aged brass
  [178, 110, 62], // copper
  [150, 118, 72], // bronze
  [78, 80, 86], // blackened steel
];
const STONE_TONES: Rgb[] = [
  [132, 134, 138], // granite
  [176, 168, 150], // limestone
  [96, 102, 110], // slate
  [176, 146, 110], // sandstone
  [148, 148, 144], // fieldstone
  [120, 124, 124], // basalt
];
const LEAF_TONES: Rgb[] = [
  [66, 138, 70], [54, 120, 62], [84, 148, 76], [96, 132, 58], [58, 112, 92],
];

const DARK: Rgb = [32, 32, 36];

const COLOR_WORDS: Array<[RegExp, Rgb]> = [
  [/\b(red|crimson|scarlet|ruby|blood)\b/, [188, 48, 42]],
  [/\b(orange|amber|tangerine)\b/, [226, 124, 40]],
  [/\b(yellow|mustard|lemon)\b/, [232, 200, 62]],
  [/\b(gold|golden|brass)\b/, [246, 190, 58]],
  [/\b(green|emerald|lime|jade)\b/, [64, 148, 74]],
  [/\b(teal|turquoise|mint)\b/, [58, 160, 152]],
  [/\b(cyan|sky blue|ice blue)\b/, [92, 196, 236]],
  [/\b(blue|azure|navy|cobalt)\b/, [52, 96, 190]],
  [/\b(purple|violet|magenta|plum)\b/, [128, 72, 178]],
  [/\b(pink|rose|blush)\b/, [226, 132, 158]],
  [/\b(white|ivory|bone|snow)\b/, WHITE],
  [/\b(black|obsidian|charcoal|shadow)\b/, [38, 38, 44]],
  [/\b(grey|gray|silver|chrome)\b/, [178, 184, 192]],
  [/\b(brown|tan|walnut|mahogany|oak|cedar)\b/, [142, 98, 58]],
  [/\b(copper|bronze)\b/, [178, 110, 62]],
  [/\b(rust|rusty)\b/, [140, 74, 44]],
];

function readLook(prompt: string, knowledge = "", design: Design = designFor(0)): Look {
  const text = prompt.toLowerCase();
  const anatomy = readAnatomy(prompt, knowledge);
  const found: Array<{ at: number; color: Rgb }> = [];
  for (const [pattern, color] of COLOR_WORDS) {
    const match = pattern.exec(text);
    if (match) found.push({ at: match.index, color });
  }
  found.sort((a, b) => a.at - b.at);
  const glowWord = COLOR_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  return {
    accent: found[0]?.color ?? [150, 150, 156],
    hasAccent: found.length > 0,
    secondary: found[1]?.color ?? [70, 86, 110],
    metal: /\b(gold|golden|brass)\b/.test(text) ? [246, 190, 58]
      : /\b(copper|bronze)\b/.test(text) ? [178, 110, 62]
      : /\b(iron|steel|gunmetal|dark metal)\b/.test(text) ? [104, 110, 120]
      : /\b(silver|chrome)\b/.test(text) ? [178, 184, 192]
      : design.pick(METAL_FINISHES, METAL),
    wood: /\b(dark wood|ebony)\b/.test(text) ? [74, 50, 32]
      : /\b(walnut)\b/.test(text) ? [128, 84, 52]
      : /\b(mahogany)\b/.test(text) ? [138, 66, 44]
      : /\b(cherry)\b/.test(text) ? [126, 66, 48]
      : /\b(maple)\b/.test(text) ? [196, 164, 120]
      : /\b(teak)\b/.test(text) ? [124, 86, 50]
      : /\b(pine)\b/.test(text) ? [186, 146, 92]
      : /\b(oak|cedar|warm wood)\b/.test(text) ? [152, 104, 58]
      : design.pick(WOOD_SPECIES, WOOD),
    leaf: /\b(autumn|orange leaves|red leaves)\b/.test(text) ? [206, 118, 44]
      : design.pick(LEAF_TONES, LEAF),
    stone: /\b(snow|icy|frost)\b/.test(text) ? [198, 208, 216]
      : /\b(moss|mossy|ancient|overgrown)\b/.test(text) ? [118, 132, 104]
      : /\b(marble)\b/.test(text) ? [214, 212, 206]
      : /\b(sandstone)\b/.test(text) ? [176, 146, 110]
      : /\b(slate)\b/.test(text) ? [96, 102, 110]
      : /\b(limestone)\b/.test(text) ? [176, 168, 150]
      : design.pick(STONE_TONES, STONE),
    dark: DARK,
    light: WHITE,
    glow: glowWord ?? [92, 220, 236],
    glowing: /\b(glow|glowing|neon|emissive|luminous|magic|magical|enchanted|energy|laser)\b/.test(text),
    weathered: /\b(rust|rusty|worn|weathered|old|ancient|ruined|battered|chipped)\b/.test(text),
    snowy: /\b(snow|snowy|winter|frost|icy)\b/.test(text),
    mossy: /\b(moss|mossy|overgrown|ancient|ruined)\b/.test(text),
    // Traits come from the bundled anatomy knowledge and the researched description. A dragon is
    // known to have wings and horns even on a first offline build; "beetle" is not "bee" because
    // both the concept table and the recipe use whole words.
    wings: anatomy.wings,
    horns: anatomy.horns,
    helmet: /\b(helmet|knight|armou?r|armored|armoured|soldier|guard|viking)\b/.test(text),
    cape: /\b(cape|cloak|mantle)\b/.test(text),
    crown: /\b(crown|king|queen|royal|princess|prince)\b/.test(text),
    weapon: (() => {
      const match = /\b(sword|blade|katana|axe|cleaver|hammer|mace|spear|lance|dagger|knife|staff|wand|bow|pickaxe|shovel|scythe|club)\b/.exec(text);
      return match ? match[1] : null;
    })(),
  };
}


type Family =
  | "humanoid"
  | "quadruped"
  | "insect"
  | "bird"
  | "fish"
  | "weapon"
  | "vehicle"
  | "boat"
  | "avatar"
  | "object"
  | "vessel"
  | "food"
  | "wearable"
  | "instrument"
  | "machine"
  | "building"
  | "tree"
  | "rock"
  | "mushroom"
  | "furniture"
  | "frame"
  | "crate";

// A character that happens to hold a sword is still the character, so weapons are matched last.
const FAMILY_WORDS: Array<{ family: Family; pattern: RegExp }> = [
  // A boat has a hull, a deck and a mast; the car recipe built it as a chassis with wheels.
  { family: "boat", pattern: /\b(boat|ship|sailboat|yacht|canoe|kayak|raft|galleon|frigate|dinghy|ferry|tugboat|schooner|rowboat|gondola|catamaran|barge|freighter|destroyer|clipper|steamboat|jetski)\b/ },
  { family: "vehicle", pattern: /\b(car|truck|bus|van|jeep|plane|jet|aircraft|helicopter|tank|train|kart|cart|wagon|wheelbarrow|handcart|bike|motorcycle|scooter|rocket)\b/ },
  // A Roblox avatar is a blocky person, not a knight: the armour recipe gave a noob a helmet.
  { family: "avatar", pattern: /\b(noob|roblox|robloxian|avatar|blocky|baconhair|minifig|minifigure|guest)\b/ },
  { family: "building", pattern: /\b(house|home|hut|cabin|tower|castle|shop|store|temple|shrine|church|barn|lighthouse|factory|fort|base|tent|windmill|well|mill|forge|gazebo|pavilion|monument|gate|arch|archway|gateway|column|pillar|colonnade)\b/ },
  // Bugs are their own body plan: an oval abdomen, six legs, wings and antennae. Routing them to
  // the quadruped recipe is what built a four-legged dog for a bumblebee.
  { family: "insect", pattern: /\b(bee|bumblebee|honeybee|wasp|hornet|ant|beetle|ladybug|ladybird|butterfly|moth|dragonfly|firefly|grasshopper|cricket|mantis|praying|spider|scorpion|insect|bug|termite|flea|mosquito|centipede)\b/ },
  { family: "bird", pattern: /\b(bird|owl|chicken|parrot|penguin|duck|eagle|crow|raven|phoenix|sparrow|falcon|pigeon)\b/ },
  { family: "fish", pattern: /\b(fish|shark|whale|dolphin|eel|octopus|squid|crab|lobster|jellyfish|seahorse)\b/ },
  { family: "quadruped", pattern: /\b(dog|cat|wolf|fox|horse|cow|pig|sheep|bear|lion|tiger|rabbit|deer|dragon|dinosaur|rex|elephant|monkey|gorilla|goat|lizard|turtle|frog|camel|zebra|pony|puppy|kitten|moose|boar|hyena|panther|axolotl|salamander|newt|gecko|chameleon|hedgehog|otter|raccoon|squirrel|hamster|ferret|badger|sloth|koala|panda)\b/ },
  { family: "humanoid", pattern: /\b(person|human|man|woman|boy|girl|guy|dude|chap|fellow|lady|gentleman|teen|adult|citizen|worker|businessman|businesswoman|knight|warrior|zombie|skeleton|robot|android|wizard|mage|ninja|pirate|soldier|character|hero|villain|alien|golem|guard|viking|king|queen|prince|princess|cowboy|astronaut|dummy|rig|adventurer|explorer|ranger|paladin|rogue|bard|cleric|druid|monk|samurai|barbarian|mercenary|jester|noble|villager|blacksmith|student|schoolboy|schoolgirl|teacher|professor|scholar|snowman|buddha|budda|buddah|buddhist|bodhisattva|gautama|lokeshvara|amitabha|shiva|ganesh|ganesha|vishnu|krishna)\b/ },
  { family: "tree", pattern: /\b(tree|pine|oak|palm|forest|bush|cactus|flower|blossom|cherry|plant|vine|sapling|log)\b/ },
  { family: "mushroom", pattern: /\b(mushroom|toadstool|fungus|shroom)\b/ },
  { family: "rock", pattern: /\b(rock|stone|boulder|crystal|gem|asteroid|meteor|island|cliff|pebble)\b/ },
  { family: "furniture", pattern: /\b(chair|table|desk|bed|sofa|couch|lamp|shelf|bookcase|bookshelf|chest|throne|bench|stool|door|fence|sign|barrel|crate|box|anvil|cabinet|dresser|wardrobe|drawer|cupboard|sideboard)\b/ },
  // A frame is a container-like structure, not a chair. The compound check in readFamily
  // keeps its modifier, so "window frame" does not become a picture frame or a furniture slab.
  { family: "frame", pattern: /\b(frames?)\b/ },
  { family: "weapon", pattern: /\b(sword|blade|katana|axe|cleaver|hammer|mace|spear|lance|dagger|knife|staff|wand|bow|pickaxe|shovel|scythe|club|shield)\b/ },
  { family: "vessel", pattern: /\b(mug|cup|teacup|tankard|goblet|chalice|vase|urn|jar|bottle|flask|decanter|carafe|amphora|pitcher|jug|teapot|kettle|cauldron|bowl|can|canteen|thermos)\b/ },
  { family: "instrument", pattern: /\b(guitar|bass|violin|cello|viola|harp|piano|drum|bongo|conga|timpani|trumpet|trombone|saxophone|flute|clarinet|oboe|bassoon|tuba|horn|banjo|ukulele|mandolin|accordion|harmonica|xylophone|maracas|tambourine|sitar|lute|bagpipes)\b/ },
  { family: "machine", pattern: /\b(machine|device|appliance|fridge|refrigerator|microwave|oven|stove|toaster|blender|dishwasher|vacuum|heater|printer|scanner|projector|generator|engine|motor|espresso|coffee|jukebox|vending|atm|arcade|computer|console|radio|speaker|television|tv|monitor|camera)\b/ },
  { family: "food", pattern: /\b(cake|burger|pizza|donut|doughnut|bread|baguette|croissant|bagel|sandwich|cookie|biscuit|cupcake|muffin|pretzel|waffle|pancake|pie|taco|sushi|ramen|cheese|apple|banana|fruit|loaf|pastry|dessert)\b/ },
  { family: "wearable", pattern: /\b(hat|cap|beret|sombrero|fedora|helmet|crown|tiara|scarf|glove|mittens|boot|shoe|sneaker|sandal|belt|backpack|scarf|mask|visor|goggles)\b/ },
  // Containers and tabletop props only. Furniture words used to sit here too, so "cabinet" and
  // "dresser" fell through to the crate recipe and every one of them built as a shipping box.
  { family: "crate", pattern: /\b(torch|lantern|candle|pot|vase|bottle|potion|flask|jug|urn)\b/ },
];

/** Features after "with", "holding" and friends are not the subject: a sword with a gem is a sword. */
function headClause(text: string): string {
  // The comma is its own alternative. Leaving it inside the word-boundary group never matched
  // (there is no boundary after a comma followed by a space), so "a knight, built as a humanoid"
  // kept the appended instruction and named the subject "Character" instead of "Knight".
  const cut = text.toLowerCase().split(/,|\b(?:with|holding|carrying|wearing|that|which|who|featuring|decorated|covered|filled|surrounded|standing|sitting|on\s+a|in\s+a|for\s+a)\b/)[0];
  return cut.trim() || text.toLowerCase();
}

/**
 * A user can ask for any subject as a character. Those words override the family table: a
 * "golden sword as a humanoid" is a humanoid holding a sword, not a sword. This check is also
 * used by the trained field's planner, so the request works on every generation path.
 */
const HUMANOID_INTENT = /\b(?:humanoid|human[- ]?(?:like|shaped|form)|person[- ]?like|anthropomorphic|humani[sz]ed|personified|as\s+(?:a\s+)?(?:human|person)|into\s+(?:a\s+)?(?:human|person)|human\s+version|make\s+(?:it|this|that)\s+human)\b/i;

export function asksForHumanoid(prompt: string): boolean {
  return HUMANOID_INTENT.test(prompt);
}

/** Adds an explicit humanoid instruction without stacking it on a prompt that already has one. */
export function withHumanoidIntent(prompt: string): string {
  const text = prompt.trim();
  if (!text) return "a humanoid character";
  if (asksForHumanoid(text)) return text.slice(0, 800);
  // Keep the instruction inside the maker's 800-character description limit, even when the
  // original prompt used every allowed character.
  return `${text.slice(0, 800 - ", built as a humanoid character".length)}, built as a humanoid character`;
}

/** Names the subject a forced humanoid is based on, after removing the humanoid instruction. */
function humanoidSubject(prompt: string): string {
  const head = headClause(prompt)
    .replace(/^(?:please\s+)?(?:make|turn|convert|build|create)\s+/i, "")
    .replace(/^(?:a|an|the)\s+/i, "")
    .replace(/\b(?:as|into)\s+(?:a\s+)?(?:humanoid|human|person|character)\b.*$/i, "")
    .replace(/\b(?:humanoid|human[- ]?(?:like|shaped|form)|anthropomorphic|person[- ]?like)\b/gi, " ")
    .replace(/\b(?:version|form)\b.*$/i, "")
    .replace(/[^a-z0-9\s-]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Re-read the cleaned head. The old caller passed the last family word from the full prompt,
  // which was the appended word "character"; a golden sword became a generic Character.
  const found = lastFamilyMatch(head);
  if (found) return found.word.charAt(0).toUpperCase() + found.word.slice(1);
  const words = head.split(" ").filter((word) => word && !/^(?:it|this|that)$/i.test(word)).slice(0, 3);
  if (!words.length) return "Character";
  const label = words.join(" ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** The last subject word is the head noun: "a sword-wielding knight" is a knight. */
function lastFamilyMatch(text: string): { family: Family; word: string; index: number } | null {
  let best: { family: Family; word: string; index: number } | null = null;
  for (const entry of FAMILY_WORDS) {
    const pattern = new RegExp(entry.pattern.source, "g");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      if (!best || match.index > best.index) best = { family: entry.family, word: match[1], index: match.index };
    }
  }
  return best;
}

function readFamily(prompt: string, hint?: KnowledgeCategory | null, reference = ""): { family: Family; subject: string; recognised: boolean } {
  // Read the main clause only. Looking through the whole prompt made an accessory the subject:
  // "a copper teapot with a dragon spout" became a dragon. An unrecognised head noun is better
  // handled by the research planner than by a keyword found later in the sentence.
  const head = headClause(prompt);
  // Keep the modifier on a compound subject. "Window frame" used to fall through every family
  // word and become the last noun, "Frame", which the object recipe then treated as a generic
  // lump. These are the frame compounds whose head and modifier are both structural.
  const compoundFrame = head.match(/\b(window|door|picture|photo|mirror|screen)\s+frames?\b/i);
  if (compoundFrame) {
    const modifier = compoundFrame[1].toLowerCase();
    return {
      family: "frame",
      subject: `${modifier.charAt(0).toUpperCase()}${modifier.slice(1)} frame`,
      recognised: true,
    };
  }
  const found = lastFamilyMatch(head);
  if (asksForHumanoid(prompt)) {
    return { family: "humanoid", subject: humanoidSubject(prompt), recognised: true };
  }
  if (found) {
    // "Potion bottle" still names the potion as the subject; the bottle is its container.
    const potion = /\bpotion\b/.test(head) ? "potion" : /\bflask\b/.test(head) ? "flask" : null;
    if (potion) return { family: found.family, subject: potion.charAt(0).toUpperCase() + potion.slice(1), recognised: true };
    // Misspellings are common enough on a subject this famous that the label should still read
    // correctly in the app, even though the prompt word is what matched.
    const canonical: Record<string, string> = { budda: "Buddha", buddah: "Buddha", buddha: "Buddha" };
    const subject = canonical[found.word] ?? found.word.charAt(0).toUpperCase() + found.word.slice(1);
    return { family: found.family, subject, recognised: true };
  }
  // A stock noun the keyword table does not name still has a construction family in the broad
  // dictionary: a barista is a character, a quokka a creature, a mug a vessel with its own pot
  // branch in the crate recipe. Without this the planner refused to answer and the build fell
  // back to the raw density field, which only looks like anything when a checkpoint is trained.
  const families: Record<KnowledgeCategory, Family> = {
    Character: "humanoid",
    Creature: "quadruped",
    Vehicle: "vehicle",
    Building: "building",
    Weapon: "weapon",
    Plant: "tree",
    Vessel: "vessel",
    Food: "food",
    Accessory: "wearable",
    Prop: "machine",
  };
  const nounOf = (): string => {
    const words = head
      .replace(/^(?:please\s+)?(?:make|build|create|generate|sculpt)\s+/i, "")
      .replace(/^(?:a|an|the|some)\s+/i, "")
      .split(/\s+/)
      .filter(Boolean);
    const noun = words[words.length - 1] ?? head;
    return noun.charAt(0).toUpperCase() + noun.slice(1);
  };
  // A Prop is the dictionary's catch-all, and answering every unknown prop with the appliance
  // machine recipe is what made unrecognised prompts build a box with a panel. Named machines
  // keep that recipe; anything else goes to the prompt-derived object recipe, which reads the
  // words for massing, appendages and crown instead of stamping one silhouette.
  const machineWords = /machine|engine|robot|device|drone|computer|phone|camera|toaster|oven|generator|turbine|reactor|console|terminal|speaker|radio|clock|screen|monitor|vendor|kiosk|vending/i;
  const category = dictionaryCategory(head);
  if (category) {
    const family: Family = families[category];
    // "Prop" is the dictionary's catch-all, not a construction plan. A word filed there is a
    // subject the app has not actually read yet, so research decides its parts instead of the
    // generic object recipe (which is what built an umbrella as a pedestal with a body).
    if (category === "Prop" && !machineWords.test(head)) {
      return { family: "object", subject: nounOf(), recognised: false };
    }
    return { family, subject: nounOf(), recognised: true };
  }
  // What the reference lookup says the thing is beats what its name looks like. A quokka's page
  // says “small macropod”; a barista's says “person who prepares coffee”. This is how a noun the
  // word list has never seen still builds as itself.
  if (hint) {
    // "Prop" is the reference dictionary's catch-all. Only a description that actually says it is
    // an appliance should get the appliance recipe; otherwise the prompt-derived object recipe
    // builds the massing from the words.
    const machineCue = /appliance|kitchen|heat food|cook|toast|oven|kettle|fridge|microwave|blender|washing machine|dryer/i.test(reference);
    const family: Family = families[hint];
    // The description's catch-all category is not proof of structure either; only use it when
    // it actually reads as an appliance. Every other Prop goes to research.
    if (hint === "Prop" && !machineCue) {
      return { family: "object", subject: nounOf(), recognised: false };
    }
    return { family, subject: nounOf(), recognised: true };
  }
  // Truly unknown: a deliberate object, not the raw density field. The old fallback asked for no
  // plan at all, so the trained field produced an unsupported lump.
  return { family: "object", subject: nounOf(), recognised: false };
}

type Context = { look: Look; subject: string; prompt: string; detail: MakerDetail; bust: boolean };
type Recipe = (context: Context) => Shape[];

/**
 * A box written the way a modeller describes a part: the size is the half-extent on each axis.
 * `box` takes the full extent, so a recipe written in half-extents came out half-size and its
 * parts floated apart.
 */
const block = (name: string, at: V3, half: V3, paint: Paint, options: BoxOptions = {}): Shape =>
  box(name, at, [half[0] * 2, half[1] * 2, half[2] * 2], paint, options);

/**
 * A seated deity statue is its own reading of a humanoid: crossed legs, a lotus throne and a halo
 * are the whole silhouette, and a standing figure would miss every one of them. These prompts
 * used to fall through the family table entirely, so "a budda" was built from the raw 32³ field:
 * two red slabs with a floating shard, no head and no throne.
 */
const SEATED_DEITY = /\b(buddha|budda|buddah|buddhist|bodhisattva|gautama|lokeshvara|amitabha|shiva|ganesh|ganesha|vishnu|krishna)\b/i;

/** A bust is head, shoulders and chest; it must not silently become a full-body character. */
function readsAsBust(text: string): boolean {
  return /\b(?:bust|headshot|portrait|head\s*(?:and|&)\s*shoulders)\b/i.test(text)
    && !/\b(?:full[- ]?body|full[- ]?figure|whole[- ]?body|statue)\b/i.test(text);
}

const legPair = (parts: Shape[], y: number, top: number, x: number, radius: number, paint: Paint) => {
  parts.push(limb("LeftLeg", [-x, top, 0], [-x, y, 0], radius, paint));
  parts.push(limb("RightLeg", [x, top, 0], [x, y, 0], radius, paint));
};

/* ------------------------------------------------------------------ */
/* Subject recipes. Each returns the parts a modeller would block out. */
/* ------------------------------------------------------------------ */

/**
 * A meditating figure on a lotus throne.
 *
 * The silhouette is the subject: crossed legs spreading into a wide triangle, hands cupped in the
 * lap, a straight back, and a halo behind the head. Blocked out from ellipsoids and capsules so
 * the same parts feed the plan field and the block maker, and every piece touches its neighbour
 * so the result closes as one solid.
 */
function seatedDeity(look: Look, subject: string): Shape[] {
  // Stone with an ochre robe unless the prompt named a colour, in which case that colour owns both
  // the figure and the throne. A named metal (gold, bronze) still wins for the trim.
  const body: Rgb = look.hasAccent ? mixRgb(look.accent, WHITE, 0.22) : [198, 191, 174];
  const robe: Rgb = look.hasAccent ? scaleRgb(look.accent, 0.88) : [172, 124, 74];
  const trim: Rgb = look.hasAccent ? mixRgb(look.accent, look.metal, 0.4) : [206, 168, 82];
  const hair: Rgb = /gold|bronze|brass/i.test(subject) ? mixRgb(look.metal, DARK, 0.25) : [46, 52, 74];
  const plinth: Rgb = look.hasAccent ? mixRgb(look.accent, STONE, 0.6) : [138, 136, 132];
  const robeShade = scaleRgb(robe, 0.86);
  const parts: Shape[] = [
    // Two stepped slabs and a lotus cushion: the statue has to stand on something deliberate.
    box("Plinth", [0, 0.035, 0], [0.66, 0.07, 0.46], solid(plinth), { round: 0.01 }),
    box("PlinthRim", [0, 0.083, 0], [0.60, 0.028, 0.40], solid(scaleRgb(plinth, 1.12)), { round: 0.008 }),
    ball("LotusSeat", [0, 0.115, 0], [0.33, 0.055, 0.225], solid(trim)),
    // Crossed legs: a wide low mass, two knees pushed out to the sides and the shins crossing in
    // front. Without the knees the lap reads as a crate; without the shins it reads as a skirt.
    box("CrossedLegs", [0, 0.205, 0.01], [0.54, 0.13, 0.30], solid(robe), { round: 0.05 }),
    ball("KneeL", [-0.255, 0.195, 0.05], [0.085, 0.07, 0.10], solid(robeShade)),
    ball("KneeR", [0.255, 0.195, 0.05], [0.085, 0.07, 0.10], solid(robeShade)),
    limb("ShinL", [-0.20, 0.20, 0.115], [0.045, 0.225, 0.145], 0.048, solid(robeShade)),
    limb("ShinR", [0.20, 0.20, 0.115], [-0.045, 0.225, 0.145], 0.048, solid(robeShade)),
    // Bare feet resting sole-up on the crossed shins, which is the readable detail of the pose.
    ball("FootL", [-0.055, 0.232, 0.162], [0.055, 0.04, 0.05], solid(body)),
    ball("FootR", [0.06, 0.24, 0.154], [0.055, 0.04, 0.05], solid(body)),
    box("Lap", [0, 0.30, 0.02], [0.44, 0.12, 0.26], solid(robe), { round: 0.045 }),
    box("RobeSkirt", [0, 0.40, 0], [0.38, 0.16, 0.23], solid(robe), { round: 0.03 }),
    // Folded robe: three shallow ridges, so the drape has direction instead of being one slab.
    box("RobeFoldL", [-0.10, 0.365, 0.113], [0.035, 0.15, 0.022], solid(robeShade), { round: 0.006 }),
    box("RobeFoldC", [0, 0.352, 0.122], [0.032, 0.13, 0.02], solid(robeShade), { round: 0.006 }),
    box("RobeFoldR", [0.10, 0.365, 0.113], [0.035, 0.15, 0.022], solid(robeShade), { round: 0.006 }),
    box("RobeDrape", [0, 0.445, 0.10], [0.30, 0.10, 0.032], solid(robe), { round: 0.012 }),
    // Torso: narrow waist, broader chest, straight back.
    box("Torso", [0, 0.505, 0], [0.29, 0.20, 0.18], solid(body), { round: 0.03 }),
    box("Chest", [0, 0.53, 0.072], [0.235, 0.15, 0.05], solid(body), { round: 0.025 }),
    box("Collar", [0, 0.596, 0.015], [0.225, 0.045, 0.165], solid(trim), { round: 0.012 }),
    box("Sash", [0, 0.475, 0.088], [0.28, 0.055, 0.032], solid(trim), { rot: [0, 0, -0.22], round: 0.008 }),
    ball("ShoulderL", [-0.165, 0.585, 0], [0.078, 0.072, 0.078], solid(body)),
    ball("ShoulderR", [0.165, 0.585, 0], [0.078, 0.072, 0.078], solid(body)),
    // Upper arms down the sides, forearms folding forward into the lap, hands cupped together.
    limb("ArmL", [-0.175, 0.575, 0], [-0.205, 0.44, 0.035], 0.045, solid(body)),
    limb("ArmR", [0.175, 0.575, 0], [0.205, 0.44, 0.035], 0.045, solid(body)),
    limb("ForearmL", [-0.205, 0.44, 0.035], [-0.075, 0.355, 0.10], 0.04, solid(body)),
    limb("ForearmR", [0.205, 0.44, 0.035], [0.075, 0.355, 0.10], 0.04, solid(body)),
    ball("HandL", [-0.045, 0.345, 0.115], [0.045, 0.032, 0.045], solid(body)),
    ball("HandR", [0.045, 0.345, 0.115], [0.045, 0.032, 0.045], solid(body)),
    ball("AlmsBowl", [0, 0.338, 0.132], [0.058, 0.034, 0.058], solid(trim)),
    limb("Neck", [0, 0.585, 0], [0, 0.65, 0], 0.058, solid(body)),
    ball("Head", [0, 0.715, 0], [0.112, 0.122, 0.105], solid(body)),
    // The hair cap, the topknot and the finial are what make the head read as a Buddha rather
    // than a bald bust: they add height and a crown the eye recognises immediately. The cap sits
    // above the brow line. Centred on the skull it reached down past the eyes and buried the
    // whole face, which left a blue helmet with a pale lump under it.
    ball("Hair", [0, 0.802, -0.008], [0.116, 0.058, 0.108], solid(hair)),
    ball("Ushnisha", [0, 0.878, -0.005], [0.05, 0.052, 0.05], solid(hair)),
    cone("Finial", [0, 0.948, -0.005], 0.022, 0.06, solid(trim)),
    box("EarL", [-0.111, 0.715, 0], [0.024, 0.095, 0.042], solid(body), { round: 0.008 }),
    box("EarR", [0.111, 0.715, 0], [0.024, 0.095, 0.042], solid(body), { round: 0.008 }),
    ball("EarLobeL", [-0.111, 0.662, 0.004], [0.022, 0.03, 0.024], solid(body)),
    ball("EarLobeR", [0.111, 0.662, 0.004], [0.022, 0.03, 0.024], solid(body)),
    // Eyes closed, which is the calm expression of a meditating figure: a dark line, not a
    // wide-open eye. Everything on the face is at least a full plan cell thick, because a feature
    // thinner than a cell is simply not represented when the field is meshed.
    // Two separate marks with a gap between them. Wider than this and they meet at the bridge of
    // the nose, which at plan resolution reads as one dark visor across the whole face.
    box("EyeL", [-0.048, 0.728, 0.10], [0.038, 0.02, 0.03], solid(mixRgb(body, DARK, 0.6))),
    box("EyeR", [0.048, 0.728, 0.10], [0.038, 0.02, 0.03], solid(mixRgb(body, DARK, 0.6))),
    box("Nose", [0, 0.708, 0.104], [0.032, 0.05, 0.034], solid(scaleRgb(body, 0.94))),
    box("Mouth", [0, 0.676, 0.10], [0.05, 0.018, 0.026], solid(mixRgb(body, DARK, 0.45))),
    ball("Urna", [0, 0.77, 0.103], [0.014, 0.014, 0.01], solid(trim)),
    // The nimbus sits behind the head and overlaps the hair, so the model stays one solid rather
    // than a disc floating behind a statue.
    ball("Halo", [0, 0.775, -0.105], [0.19, 0.19, 0.028], solid(mixRgb(trim, body, 0.45))),
  ];
  return surfacesFor(parts, [
    [/CrossedLegs|Knee|Shin|Lap|Robe|Drape|Fold|Sash/, "cloth"],
    [/Plinth/, "stone"],
    [/Lotus|Halo|Finial|AlmsBowl|Collar|Urna/, "metal"],
    [/./, "plain"],
  ]);
}

const humanoid: Recipe = ({ look, subject, prompt, bust }) => {
  if (SEATED_DEITY.test(prompt) || SEATED_DEITY.test(subject)) return seatedDeity(look, subject);
  // A snowman and a gingerbread man are humanoid silhouettes but not people: their whole read is
  // three snowballs or a flat iced biscuit. The shared knight/person anatomy erased both.
  const identity = `${subject} ${prompt}`.toLowerCase();
  if (/\bsnowman\b/.test(identity)) return snowmanRecipe(look);
  if (/\bgingerbread\b/.test(identity)) return gingerbreadRecipe(look);
  const artificial = /robot|android|skeleton|golem|dummy|mech/i.test(subject);
  const mech = /robot|android|mech/i.test(subject);
  const armoured = look.helmet && !artificial;
  const beast = /\b(wolf|fox|dog|cat|tiger|lion|bear|rabbit|deer|monkey|horse)\b/i.test(subject);
  const reptile = /\b(dragon|wyvern|drake|dinosaur|rex|lizard|serpent|demon|devil)\b/i.test(subject);
  const creatureTail = reptile || beast;
  const skin: Rgb = artificial
    ? (look.hasAccent ? look.accent : look.metal)
    : reptile
      ? (look.hasAccent ? mixRgb(look.accent, [108, 142, 98], 0.35) : [116, 148, 104])
      : [226, 186, 150];
  const cloth = mixRgb(look.secondary, [44, 56, 78], 0.35);
  const pants = mixRgb(cloth, [28, 32, 44], 0.45);
  const metal = metalTone(look.metal);
  // Belts, straps and boots are leather, not the same blue as the trousers. Besides looking
  // more like a costume, the warm brown keeps the character palette from collapsing to one
  // cool mass when a full helm covers the face.
  const leather = mixRgb(look.wood, DARK, 0.32);
  const hair = scaleRgb(skin, 0.55);
  const wizard = /\b(wizard|mage|sorcerer|witch|warlock)\b/i.test(identity);
  // A pointed hat is part of the wizard silhouette, not an optional accessory. The old
  // condition required the prompt to say "hat", so "a young wizard in a grey coat" produced a
  // bald figure with a staff and lost the subject's most recognisable cue.
  const wizardHat = wizard || /\b(hat|pointed|witch|cap)\b/i.test(identity);
  const wizardBeard = /\b(old|elder|wise|beard|greybeard|white\s+beard)\b/i.test(identity);
  const student = /\b(student|schoolboy|schoolgirl|school\s*(?:kid|child|uniform))\b/i.test(identity);
  const gown = /\b(princess|queen|empress|geisha|kimono|gown|dress|ballgown)\b/i.test(identity);
  const glove = armoured ? metal : solid(skin);
  // A small, repeatable stance change so two builds of the same subject are not identical twins.
  const step = subject.length % 2 === 0 ? 1 : -1;
  // Keep the weapon hand clear of the torso so the grip and guard read as a held object.
  const hand: V3 = [0.30, 0.648, 0.118];

  const parts: Shape[] = [
    limb("Neck", [0, 0.695, 0], [0, 0.735, 0], 0.054, solid(skin)),
    // A rounded cranium with a separate jaw and cheeks reads as a head instead of a cube. The
    // face features sit proud of the front so they survive the voxel surface at game scale. The
    // head is deliberately a little smaller than the shoulders; the old oversized cranium made
    // every character, especially a bust, read as a bobblehead.
    // A full helm is the head volume; keeping a skin sphere just under the metal made the skin
    // poke through the side of the dome as a pale patch. Bare heads keep the skin cranium.
    ...(look.helmet ? [] : [ball("Head", [0, 0.80, -0.004], [0.112, 0.106, 0.10], solid(skin))]),
    ...(look.helmet ? [] : [
      box("Jaw", [0, 0.732, 0.025], [0.096, 0.045, 0.07], solid(skin), { round: 0.02 }),
      ball("Chin", [0, 0.714, 0.042], [0.04, 0.022, 0.024], solid(skin)),
    ]),
    ...(look.helmet ? [] : [
      ball("FaceCheekL", [-0.078, 0.778, 0.046], [0.028, 0.034, 0.024], solid(skin)),
      ball("FaceCheekR", [0.078, 0.778, 0.046], [0.028, 0.034, 0.024], solid(skin)),
    ]),
    // Eyes stand proud of the face, with whites behind dark pupils so they read at any size.
    // A full helm owns the face instead: its visor slit and nasal guard are the expression, and
    // hidden eye boxes would otherwise colour the slit white through the part union.
    ...(look.helmet ? [] : [
      // Simple dark eyes with a single glint read as eyes at game scale. The earlier white
      // sclera boxes were wider than the pupils and turned every face into a pair of goggles.
      box("EyeL", [-0.05, 0.805, 0.108], [0.026, 0.032, 0.02], solid([48, 38, 34])),
      box("EyeR", [0.05, 0.805, 0.108], [0.026, 0.032, 0.02], solid([48, 38, 34])),
      box("EyeGlintL", [-0.056, 0.814, 0.121], [0.006, 0.007, 0.004], solid(WHITE)),
      box("EyeGlintR", [0.044, 0.814, 0.121], [0.006, 0.007, 0.004], solid(WHITE)),
      box("BrowL", [-0.052, 0.842, 0.101], [0.06, 0.014, 0.022], solid(hair), { rot: [0, 0, -0.12] }),
      box("BrowR", [0.052, 0.842, 0.101], [0.06, 0.014, 0.022], solid(hair), { rot: [0, 0, 0.12] }),
    ]),
    ...(look.helmet ? [] : [
      box("Nose", [0, 0.778, 0.10], [0.022, 0.03, 0.02], solid(scaleRgb(skin, 0.9)), { round: 0.006 }),
      box("Mouth", [0, 0.736, 0.098], [0.04, 0.012, 0.014], solid(mixRgb(skin, DARK, 0.55)), { round: 0.006 }),
    ]),
    box("Torso", [0, 0.565, 0], [0.30, 0.275, 0.185], solid(cloth), { round: 0.03 }),
    box("Chest", [0, 0.60, 0.072], [0.24, 0.20, 0.06], armoured ? metal : solid(mixRgb(cloth, WHITE, 0.12)), { round: 0.03 }),
    // A waist, collar and layered tabard turn the torso stack into a costume instead of a slab.
    box("Abdomen", [0, 0.48, 0], [0.265, 0.10, 0.17], solid(pants), { round: 0.015 }),
    box("Collar", [0, 0.69, 0], [0.21, 0.055, 0.17], armoured ? metal : solid(cloth), { round: 0.015 }),
    box("Tabard", [0, 0.50, 0.104], [0.21, 0.17, 0.03], solid(look.hasAccent ? look.accent : mixRgb(cloth, WHITE, 0.08)), { round: 0.008 }),
    box("TabardTrim", [0, 0.425, 0.104], [0.22, 0.026, 0.028], solid(mixRgb(look.accent, WHITE, 0.3))),
    box("Belt", [0, 0.418, 0], [0.298, 0.05, 0.192], solid(DARK)),
    box("Buckle", [0, 0.418, 0.098], [0.058, 0.058, 0.022], metal),
    box("BeltPouch", [-0.15, 0.402, 0.06], [0.07, 0.08, 0.05], solid(leather), { round: 0.01 }),
    // Tassets hang from the belt over the top of each thigh, so the hips have a costume break
    // instead of a pair of tubes disappearing straight into the waist.
    box("TassetL", [-0.105, 0.382, 0.082], [0.115, 0.125, 0.032], solid(pants), { rot: [0, 0, 0.055], round: 0.01 }),
    box("TassetR", [0.105, 0.382, 0.082], [0.115, 0.125, 0.032], solid(pants), { rot: [0, 0, -0.055], round: 0.01 }),
    ball("ShoulderL", [-0.177, 0.662, 0], [0.082, 0.074, 0.082], armoured ? metal : solid(cloth)),
    ball("ShoulderR", [0.177, 0.662, 0], [0.082, 0.074, 0.082], armoured ? metal : solid(cloth)),
    box("PauldronL", [-0.215, 0.70, 0], [0.13, 0.06, 0.16], armoured ? metal : solid(cloth), { rot: [0, 0, 0.16], round: 0.022 }),
    box("PauldronR", [0.215, 0.70, 0], [0.13, 0.06, 0.16], armoured ? metal : solid(cloth), { rot: [0, 0, -0.16], round: 0.022 }),
    // Legs in a staggered stance with knees and boots, so the pose is not a flat mannequin. The
    // pelvis and the thigh/shin split are what make the leg read as anatomy: a single capsule
    // per leg left every character with two straight pipes under a belt.
    box("Pelvis", [0, 0.402, 0], [0.27, 0.10, 0.18], solid(pants), { round: 0.03 }),
    limb("ThighL", [-0.09, 0.402, step * 0.012], [-0.098, 0.245, 0.038], 0.059, solid(pants)),
    limb("ThighR", [0.09, 0.402, -step * 0.012], [0.098, 0.245, 0.012], 0.059, solid(pants)),
    limb("ShinL", [-0.098, 0.25, 0.036], [-0.09, 0.105, 0.025], 0.046, solid(pants)),
    limb("ShinR", [0.098, 0.25, 0.010], [0.09, 0.105, -0.02], 0.046, solid(pants)),
    // A calf mass behind the shin gives the leg a profile instead of a straight stick.
    ball("CalfL", [-0.094, 0.19, -0.012], [0.05, 0.065, 0.042], solid(pants)),
    ball("CalfR", [0.094, 0.19, -0.032], [0.05, 0.065, 0.042], solid(pants)),
    ball("KneeL", [-0.098, 0.242, 0.04], [0.064, 0.052, 0.064], armoured ? metal : solid(pants)),
    ball("KneeR", [0.098, 0.242, 0.014], [0.064, 0.052, 0.064], armoured ? metal : solid(pants)),
    box("BootL", [-0.09, 0.055, 0.05], [0.135, 0.11, 0.235], solid(leather), { round: 0.02 }),
    box("BootR", [0.09, 0.055, -0.025], [0.135, 0.11, 0.235], solid(leather), { round: 0.02 }),
    box("BootSoleL", [-0.09, 0.015, 0.05], [0.15, 0.03, 0.25], solid(DARK), { round: 0.006 }),
    box("BootSoleR", [0.09, 0.015, -0.025], [0.15, 0.03, 0.25], solid(DARK), { round: 0.006 }),
    box("BootCuffL", [-0.09, 0.115, 0.05], [0.145, 0.04, 0.23], solid(pants), { round: 0.01 }),
    box("BootCuffR", [0.09, 0.115, -0.025], [0.145, 0.04, 0.23], solid(pants), { round: 0.01 }),
    box("ToeCapL", [-0.09, 0.065, 0.16], [0.11, 0.07, 0.06], armoured ? metal : solid(leather), { round: 0.012 }),
    box("ToeCapR", [0.09, 0.065, 0.085], [0.11, 0.07, 0.06], armoured ? metal : solid(leather), { round: 0.012 }),
    // Left arm hangs at ease; the right is bent so the weapon is carried up, not dangling.
    limb("ArmL", [-0.185, 0.655, 0], [-0.225, 0.478, 0.02], 0.045, solid(cloth)),
    // The elbow is its own volume, so the hanging arm bends instead of reading as one pipe.
    ball("ElbowL", [-0.225, 0.478, 0.02], [0.052, 0.048, 0.052], armoured ? metal : solid(cloth)),
    limb("ForearmL", [-0.225, 0.478, 0.02], [-0.238, 0.383, 0.032], 0.039, solid(cloth)),
    box("BracerL", [-0.232, 0.425, 0.027], [0.083, 0.075, 0.087], solid(leather), { round: 0.012 }),
    ball("HandL", [-0.24, 0.36, 0.032], [0.047, 0.05, 0.047], glove),
    // Four fingers are one rounded block at this scale; the knuckle ridge and thumb are what make
    // the hand read as a hand instead of a ball stuck on the wrist.
    box("FingersL", [-0.24, 0.318, 0.032], [0.08, 0.062, 0.083], glove, { round: 0.016 }),
    box("FingerGrooveL", [-0.24, 0.30, 0.074], [0.066, 0.012, 0.01], solid(mixRgb(leather, DARK, 0.55))),
    box("KnucklesL", [-0.24, 0.378, 0.069], [0.074, 0.026, 0.03], glove, { round: 0.008 }),
    box("HandCuffL", [-0.238, 0.407, 0.032], [0.076, 0.036, 0.086], solid(leather), { round: 0.01 }),
    ball("ThumbL", [-0.206, 0.365, 0.072], [0.021, 0.027, 0.021], glove),
    limb("ArmR", [0.185, 0.655, 0], [0.265, 0.545, 0.045], 0.045, solid(cloth)),
    ball("ElbowR", [0.265, 0.545, 0.045], [0.052, 0.048, 0.052], armoured ? metal : solid(cloth)),
    limb("ForearmR", [0.265, 0.545, 0.045], [0.30, 0.628, 0.108], 0.039, solid(cloth)),
    box("BracerR", [0.283, 0.587, 0.077], [0.083, 0.075, 0.087], solid(leather), { round: 0.012 }),
    ball("HandR", hand, [0.047, 0.05, 0.047], glove),
    box("KnucklesR", [0.30, 0.655, 0.15], [0.074, 0.026, 0.03], glove, { round: 0.008 }),
    box("HandCuffR", [0.298, 0.688, 0.112], [0.076, 0.036, 0.086], solid(leather), { round: 0.01 }),
    ball("ThumbR", [0.335, 0.642, 0.139], [0.021, 0.027, 0.021], glove),
    // A bust needs a base. Without one the filtered body ended in a flat torso block and read
    // as a head balanced on a crate; the stepped plinth makes it a deliberate statue bust.
    ...(bust ? [
      box("BustBase", [0, 0.415, 0], [0.28, 0.09, 0.19], solid(cloth), { round: 0.02 }),
      box("BustRim", [0, 0.365, 0], [0.34, 0.045, 0.22], metal, { round: 0.015 }),
      box("Plinth", [0, 0.33, 0], [0.29, 0.05, 0.19], solid(DARK), { round: 0.01 }),
    ] : []),
  ];
  if (look.helmet) {
    // A full helm is one volume around the head, not a cap with gaps. The old shallow dome
    // left the skin visible down the sides and made the head read as a bald mask.
    parts.push(ball("Helmet", [0, 0.855, -0.005], [0.132, 0.12, 0.115], metal));
    parts.push(box("Visor", [0, 0.855, 0.10], [0.19, 0.048, 0.03], metal));
    parts.push(box("HelmCrest", [0, 0.962, -0.03], [0.045, 0.075, 0.16], metal, { round: 0.01 }));
    parts.push(box("CrestInlay", [0, 0.968, -0.03], [0.022, 0.065, 0.09], solid(look.hasAccent ? look.accent : mixRgb(look.accent, DARK, 0.35))));
    parts.push(box("CrestFace", [0, 0.968, 0.058], [0.032, 0.055, 0.024], solid(look.hasAccent ? look.accent : mixRgb(look.metal, DARK, 0.3)), { round: 0.004 }));
    parts.push(box("VisorSlit", [0, 0.815, 0.13], [0.17, 0.024, 0.022], solid(DARK)));
    parts.push(box("NasalGuard", [0, 0.795, 0.131], [0.022, 0.075, 0.024], metal));
    // A full helm owns the lower face too. Leaving the skin jaw visible under a visor made
    // knights and busts read as a person wearing sunglasses over a bronze mask.
    parts.push(box("ChinGuard", [0, 0.755, 0.105], [0.15, 0.11, 0.04], metal, { round: 0.012 }));
    parts.push(box("MouthSlit", [0, 0.765, 0.128], [0.085, 0.014, 0.018], solid(DARK)));
    parts.push(box("HelmBrow", [0, 0.884, 0.092], [0.215, 0.028, 0.05], metal, { round: 0.01 }));
    // Close the bottom of the helm over the neck. Without a gorget the skin jaw showed under
    // the dome as a pale beard, even though the visor itself was metal.
    parts.push(box("Gorget", [0, 0.72, 0], [0.24, 0.10, 0.19], metal, { round: 0.02 }));
  } else {
    if (!artificial) {
      parts.push(ball("Hair", [0, 0.892, -0.018], [0.12, 0.07, 0.11], solid(hair)));
      parts.push(box("Fringe", [0, 0.866, 0.082], [0.195, 0.03, 0.05], solid(hair)));
      // A few rounded locks break the hair cap's helmet edge and give the crown a readable
      // silhouette at game scale without turning it into a pile of separate spikes.
      for (let lock = 0; lock < 5; lock += 1) {
        const x = (lock - 2) * 0.035;
        parts.push(ball(`HairLock${lock}`,
          [x, 0.918 - Math.abs(x) * 0.35, 0.035 - Math.abs(x) * 0.2],
          [0.034, 0.032, 0.036], solid(scaleRgb(hair, lock % 2 ? 0.92 : 1.04))));
      }
      parts.push(ball("EarSkinL", [-0.112, 0.785, -0.005], [0.023, 0.042, 0.028], solid(skin)));
      parts.push(ball("EarSkinR", [0.112, 0.785, -0.005], [0.023, 0.042, 0.028], solid(skin)));
      if (beast) {
        // An anthropomorphic animal needs its species ears above the human hairline, otherwise
        // "wolf humanoid" is just a person with a tail. They sit on the crown, not over the face.
        parts.push(cone("BeastEarL", [-0.088, 0.945, -0.012], 0.046, 0.115, solid(hair), [0, 0, 0.22]));
        parts.push(cone("BeastEarR", [0.088, 0.945, -0.012], 0.046, 0.115, solid(hair), [0, 0, -0.22]));
      }
    }
  }
  if (look.crown) {
    for (let i = 0; i < 3; i += 1) {
      parts.push(cone("CrownPoint", [(i - 1) * 0.07, 0.958, 0], 0.028, 0.09, metal, [0, 0, 0]));
    }
  }
  if (wizard) {
    // A grey travelling coat (Rudeus) and a purple pointed-hat wizard are different subjects.
    // Keep the hat and beard for prompts that ask for them; a young mage gets the coat and hair.
    const greyCoat = /\b(grey|gray|silver|ash)\b/i.test(identity);
    const robe: Rgb = greyCoat ? [92, 98, 108] : mixRgb(look.secondary, [86, 62, 148], 0.62);
    const trim: Rgb = look.hasAccent ? look.accent : greyCoat ? [62, 66, 76] : [216, 178, 92];
    parts.push(
      ball("RobeBody", [0, 0.48, 0], [0.21, 0.22, 0.17], solid(robe)),
      box("RobeSkirt", [0, 0.28, 0], [0.38, 0.32, 0.28], solid(robe), { round: 0.07 }),
      box("RobeHem", [0, 0.055, 0], [0.42, 0.08, 0.30], solid(scaleRgb(robe, 0.82)), { round: 0.03 }),
      // A travelling coat reads through its opening, collar and belt. The old white shirt
      // panel and lapels were wider than the coat's V and looked like a chest plate; a narrow
      // recessed opening keeps the silhouette clean at any resolution.
      box("CoatOpening", [0, 0.575, 0.176], [0.016, 0.19, 0.018], solid([52, 56, 64] as Rgb), { round: 0.004 }),
      box("CoatCollar", [0, 0.695, 0], [0.25, 0.04, 0.18], solid(robe), { round: 0.015 }),
      box("CoatBelt", [0, 0.435, 0.172], [0.33, 0.03, 0.024], solid([38, 40, 46] as Rgb), { round: 0.008 }),
      box("CoatBuckle", [0, 0.435, 0.188], [0.042, 0.038, 0.014], metal, { round: 0.005 }),
      ...(wizardHat ? [
        ball("HatBrim", [0, 0.902, 0], [0.225, 0.026, 0.225], solid(robe)),
        cone("HatCone", [0, 1.03, 0], 0.155, 0.30, solid(robe), [0, 0, 0.03]),
        box("HatBand", [0, 0.925, 0.08], [0.16, 0.028, 0.10], solid(trim), { round: 0.008 }),
      ] : []),
      ...(wizardBeard ? [
        ball("Beard", [0, 0.735, 0.075], [0.085, 0.085, 0.055], solid([236, 232, 222] as Rgb)),
        box("BeardTip", [0, 0.672, 0.085], [0.045, 0.06, 0.04], solid([236, 232, 222] as Rgb), { round: 0.02 }),
      ] : []),
      ...heldWeapon("staff", hand, look),
    );
  }
  if (student) {
    // The reference student is a school uniform with both arms out, not a small knight. Replace
    // the weapon arm with a symmetrical open-arms pose and layer the sweater, collar and tie.
    parts.push(
      box("Sweater", [0, 0.60, 0], [0.42, 0.27, 0.25], solid([112, 38, 52] as Rgb), { round: 0.06 }),
      box("Waistband", [0, 0.455, 0], [0.40, 0.035, 0.23], solid([72, 76, 84] as Rgb), { round: 0.012 }),
      box("Tie", [0, 0.617, 0.134], [0.028, 0.085, 0.012], solid([62, 28, 40] as Rgb), { round: 0.006 }),
      // The shirt collar sits on the sweater's real front instead of floating in front of it;
      // the old tie was 7 cm proud of the chest and read as a detached dark chip.
      box("ShirtCollarL", [-0.034, 0.666, 0.132], [0.04, 0.026, 0.016], solid([238, 236, 228] as Rgb), { rot: [0, 0, 0.12], round: 0.004 }),
      box("ShirtCollarR", [0.034, 0.666, 0.132], [0.04, 0.026, 0.016], solid([238, 236, 228] as Rgb), { rot: [0, 0, -0.12], round: 0.004 }),
      box("Skirt", [0, 0.365, 0], [0.40, 0.14, 0.26], solid([72, 76, 84] as Rgb), { round: 0.03 }),
      // Pleat ridges give the uniform skirt a readable construction instead of one smooth
      // grey drum. Alternating tones survive decimation even when the tiny relief does not.
      ...[-0.15, -0.09, -0.03, 0.03, 0.09, 0.15].map((x, index) =>
        box(`Pleat${index}`, [x, 0.365, 0.132], [0.022, 0.125, 0.014],
          solid(index % 2 ? [58, 62, 70] : [88, 92, 100]), { round: 0.003 })),
      box("SockL", [-0.09, 0.19, 0.02], [0.065, 0.11, 0.075], solid([238, 236, 228] as Rgb)),
      box("SockR", [0.09, 0.19, 0.02], [0.065, 0.11, 0.075], solid([238, 236, 228] as Rgb)),
      limb("LegSkinL", [-0.09, 0.235, 0.02], [-0.09, 0.335, 0.02], 0.043, solid(skin)),
      limb("LegSkinR", [0.09, 0.235, 0.02], [0.09, 0.335, 0.02], 0.043, solid(skin)),
      box("ShoeL", [-0.09, 0.075, 0.06], [0.095, 0.06, 0.16], solid([32, 30, 34] as Rgb), { round: 0.025 }),
      box("ShoeR", [0.09, 0.075, 0.06], [0.095, 0.06, 0.16], solid([32, 30, 34] as Rgb), { round: 0.025 }),
      box("ShoeSoleL", [-0.09, 0.042, 0.06], [0.105, 0.022, 0.17], solid([18, 18, 20] as Rgb), { round: 0.006 }),
      box("ShoeSoleR", [0.09, 0.042, 0.06], [0.105, 0.022, 0.17], solid([18, 18, 20] as Rgb), { round: 0.006 }),
      box("ShoeToeL", [-0.09, 0.088, 0.125], [0.082, 0.042, 0.042], solid([48, 46, 50] as Rgb), { round: 0.01 }),
      box("ShoeToeR", [0.09, 0.088, 0.125], [0.082, 0.042, 0.042], solid([48, 46, 50] as Rgb), { round: 0.01 }),
      limb("OpenArmL", [-0.19, 0.66, 0.02], [-0.42, 0.66, 0.09], 0.052, solid([112, 38, 52] as Rgb)),
      limb("OpenArmR", [0.19, 0.66, 0.02], [0.42, 0.66, 0.09], 0.052, solid([112, 38, 52] as Rgb)),
      // Ribbed cuffs and a hem give the sweater a finished edge instead of letting the sleeve
      // fade into a bare sphere of skin.
      box("SweaterCuffL", [-0.405, 0.66, 0.087], [0.035, 0.105, 0.108], solid([86, 28, 40] as Rgb), { round: 0.008 }),
      box("SweaterCuffR", [0.405, 0.66, 0.087], [0.035, 0.105, 0.108], solid([86, 28, 40] as Rgb), { round: 0.008 }),
      ball("OpenHandL", [-0.445, 0.66, 0.10], [0.044, 0.044, 0.044], solid(skin)),
      ball("OpenHandR", [0.445, 0.66, 0.10], [0.044, 0.044, 0.044], solid(skin)),
      // Sideburns break the hair cap's hard lower edge and frame the face.
      box("SideburnL", [-0.098, 0.79, 0.055], [0.018, 0.055, 0.035], solid(hair), { round: 0.004 }),
      box("SideburnR", [0.098, 0.79, 0.055], [0.018, 0.055, 0.035], solid(hair), { round: 0.004 }),
    );
  }
  if (gown) {
    const dress: Rgb = look.hasAccent ? look.accent : [132, 42, 58];
    parts.push(
      box("Gown", [0, 0.30, 0], [0.30, 0.28, 0.20], solid(dress), { round: 0.05 }),
      box("GownHem", [0, 0.045, 0], [0.34, 0.055, 0.23], solid(scaleRgb(dress, 0.82)), { round: 0.02 }),
      box("GownBelt", [0, 0.46, 0.115], [0.20, 0.035, 0.02], solid([216, 178, 92] as Rgb), { round: 0.008 }),
    );
  }
  if (look.cape) {
    parts.push(box("Cape", [0, 0.52, -0.118], [0.32, 0.38, 0.02], solid(look.accent), { rot: [0.12, 0, 0] }));
  }
  if (look.horns) {
    parts.push(cone("HornL", [-0.09, 0.925, 0], 0.03, 0.12, solid(look.accent), [0, 0, 0.5]));
    parts.push(cone("HornR", [0.09, 0.925, 0], 0.03, 0.12, solid(look.accent), [0, 0, -0.5]));
  }
  if (look.wings) {
    // Folded wings behind the shoulders. A humanoid dragon should still be recognisably a dragon
    // after conversion, and the wings do that without widening the silhouette past the height.
    const wing = mixRgb(look.secondary, DARK, 0.24);
    const wingBone = mixRgb(wing, DARK, 0.38);
    for (const side of [-1, 1]) {
      const tag = side < 0 ? "L" : "R";
      parts.push(limb(`WingRoot${tag}`, [side * 0.12, 0.66, -0.08], [side * 0.27, 0.80, -0.16], 0.026, solid(wingBone)));
      parts.push(box(`WingInner${tag}`, [side * 0.235, 0.675, -0.17], [0.20, 0.22, 0.026], solid(wing), { rot: [0.1, side * 0.5, side * 0.28] }));
      parts.push(box(`WingTip${tag}`, [side * 0.335, 0.745, -0.22], [0.13, 0.20, 0.02], solid(wing), { rot: [0.16, side * 0.75, side * 0.18] }));
      parts.push(limb(`WingSpar${tag}`, [side * 0.27, 0.80, -0.15], [side * 0.39, 0.85, -0.23], 0.014, solid(wingBone)));
    }
  }
  if (creatureTail) {
    // A tail is a single readable species cue. It hangs behind the legs and never sets the
    // character's height, so the body proportions stay humanoid.
    parts.push(limb("Tail", [0, 0.43, -0.075], [0, 0.30, -0.34], 0.038, solid(skin)));
    parts.push(limb("TailTip", [0, 0.30, -0.34], [0, 0.37, -0.46], 0.023, solid(skin)));
    if (reptile) {
      parts.push(cone("TailSpike", [0, 0.335, -0.43], 0.035, 0.09, solid(mixRgb(skin, look.secondary, 0.55)), [-1.0, 0, 0]));
    }
  }
  if (mech) {
    // A robot reads as a robot from the head alone: side plates, a jaw seam and an aerial.
    // These stay attached to the head so a bust is one solid model, not loose hardware.
    parts.push(box("EarL", [-0.128, 0.80, 0], [0.028, 0.10, 0.12], metal, { round: 0.01 }));
    parts.push(box("EarR", [0.128, 0.80, 0], [0.028, 0.10, 0.12], metal, { round: 0.01 }));
    parts.push(box("JawPlate", [0, 0.716, 0.108], [0.16, 0.03, 0.025], metal, { round: 0.008 }));
    parts.push(limb("AntennaStem", [0, 0.895, -0.02], [0, 1.0, -0.02], 0.022, solid(look.metal)));
    parts.push(ball("AntennaTip", [0, 1.025, -0.02], [0.045, 0.045, 0.045], solid(mixRgb(look.metal, look.accent, 0.35))));
  }
  if (look.weapon) {
    parts.push(...heldWeapon(look.weapon, hand, look));
  }
  // A bust ends at the chest: keep the head, face, neck, torso, shoulders and any headwear.
  // Keeping the legs and hands would turn a portrait request back into a full character.
  let shown = bust
    ? parts.filter((part) => /^(?:Neck|Head|Eye|Brow|Nose|Mouth|Jaw|Chin|Cheek|Ear|Torso|Chest|Collar|Shoulder|Pauldron|Helmet|Visor|VisorSlit|NasalGuard|ChinGuard|MouthSlit|HelmBrow|Gorget|HelmCrest|CrestInlay|Hair|Fringe|CrownPoint|Cape|Horn|JawPlate|Antenna|BustBase|BustRim|Plinth)/.test(part.name))
    : parts;
  if (student) shown = shown.filter((part) => !/^(?:ArmL|ElbowL|ForearmL|BracerL|HandL|FingersL|FingerGrooveL|KnucklesL|HandCuffL|ThumbL|ArmR|ElbowR|ForearmR|BracerR|HandR|KnucklesR|HandCuffR|ThumbR|Boot|BootSole|BootCuff|ToeCap|Thigh|Shin|Calf|Knee|Tasset|Pauldron|Chest|Tabard|BeltPouch|Torso|Abdomen|Collar|Belt|Buckle|Shoulder|Pelvis)/.test(part.name));
  if (wizard) shown = shown.filter((part) => part.name !== "Chest");
  return surfacesFor(shown, [
    [/Torso|Cape|Arm|Sleeve|Abdomen|Tabard|Collar|BustBase|Thigh|Shin|Calf|Pelvis|Tasset|Elbow/, "cloth"],
    [/Boot|Belt|Pouch|Bracer|HandCuff|Strap/, "leather"],
    [/Shoulder|Chest|Knee|Pauldron|BustRim/, armoured ? "metal" : "cloth"],
    [/Helmet|Visor|VisorSlit|Cheek|Buckle|ToeCap|HelmCrest|CrestInlay|NasalGuard|ChinGuard|MouthSlit|HelmBrow|Gorget/, "metal"],
    // A held weapon is not part of the hand. Without these rules a sword blade and a staff gem
    // inherited the generic hand material and baked as skin-coloured props.
    [/HandBlade|HandGuard|HandPommel|HandAxeHead|HandHammerHead|HandGemCollar/, "metal"],
    [/HandGem/, "membrane"],
    [/HandGrip/, "wood"],
    [/Hand|Finger|Knuckle|Thumb/, armoured ? "metal" : "plain"],
    [/Plinth/, "stone"],
    [/Robe|Hat|Sweater|Skirt|Tie|Sock|Shoe|OpenArm|OpenHand|Gown/, "cloth"],
  ]);
};

/** Three snowballs, coal and a carrot. Deliberately not the shared person anatomy. */
function snowmanRecipe(_look: Look): Shape[] {
  const snow: Rgb = [244, 247, 250];
  const shade: Rgb = [214, 224, 232];
  const coal: Rgb = [34, 36, 40];
  const scarf: Rgb = [176, 42, 48];
  const twig: Rgb = [94, 66, 42];
  const carrot: Rgb = [232, 124, 38];
  const parts: Shape[] = [
    ball("SnowBase", [0, 0.17, 0], [0.21, 0.17, 0.21], solid(snow)),
    ball("SnowBelly", [0, 0.40, 0], [0.155, 0.15, 0.155], solid(snow)),
    ball("SnowHead", [0, 0.62, 0], [0.11, 0.105, 0.10], solid(snow)),
    ball("EyeL", [-0.042, 0.655, 0.106], [0.017, 0.017, 0.014], solid(coal)),
    ball("EyeR", [0.042, 0.655, 0.106], [0.017, 0.017, 0.014], solid(coal)),
    ball("Mouth1", [-0.045, 0.585, 0.108], [0.010, 0.009, 0.009], solid(coal)),
    ball("Mouth2", [0, 0.576, 0.112], [0.010, 0.009, 0.009], solid(coal)),
    ball("Mouth3", [0.045, 0.585, 0.108], [0.010, 0.009, 0.009], solid(coal)),
    cone("Carrot", [0, 0.625, 0.16], 0.032, 0.15, solid(carrot), [Math.PI / 2, 0, 0]),
    ball("Button1", [0, 0.455, 0.15], [0.02, 0.02, 0.016], solid(coal)),
    ball("Button2", [0, 0.385, 0.15], [0.02, 0.02, 0.016], solid(coal)),
    ball("Button3", [0, 0.315, 0.145], [0.02, 0.02, 0.016], solid(coal)),
    box("ScarfWrap", [0, 0.545, 0], [0.185, 0.032, 0.175], solid(scarf), { round: 0.012 }),
    box("ScarfTail", [0.105, 0.49, 0.15], [0.035, 0.09, 0.026], solid(scarf), { round: 0.008 }),
    box("HatBrim", [0, 0.727, 0], [0.125, 0.014, 0.125], solid(coal), { round: 0.008 }),
    box("HatTop", [0, 0.79, 0], [0.078, 0.072, 0.078], solid(coal), { round: 0.01 }),
    limb("TwigArmL", [-0.135, 0.43, 0], [-0.36, 0.53, 0.015], 0.018, solid(twig)),
    limb("TwigFingerL1", [-0.33, 0.515, 0.01], [-0.40, 0.60, 0.03], 0.011, solid(twig)),
    limb("TwigFingerL2", [-0.33, 0.515, 0.01], [-0.405, 0.47, 0.04], 0.011, solid(twig)),
    limb("TwigArmR", [0.135, 0.43, 0], [0.36, 0.53, 0.015], 0.018, solid(twig)),
    limb("TwigFingerR1", [0.33, 0.515, 0.01], [0.40, 0.60, 0.03], 0.011, solid(twig)),
    limb("TwigFingerR2", [0.33, 0.515, 0.01], [0.405, 0.47, 0.04], 0.011, solid(twig)),
  ];
  return surfacesFor(parts, [
    [/^Twig/, "wood"],
    [/^Scarf/, "cloth"],
    [/.*/, "plain"],
  ]);
}

/** A flat iced biscuit with piped trim, gumdrop buttons and a bow tie. */
function gingerbreadRecipe(_look: Look): Shape[] {
  const cookie: Rgb = [176, 112, 62];
  const darkCookie: Rgb = [138, 82, 44];
  const icing: Rgb = [246, 242, 230];
  const red: Rgb = [196, 44, 52];
  const green: Rgb = [58, 146, 88];
  const parts: Shape[] = [
    box("CookieBody", [0, 0.43, 0], [0.185, 0.225, 0.058], solid(cookie), { round: 0.05 }),
    ball("CookieHead", [0, 0.70, 0], [0.125, 0.115, 0.062], solid(cookie)),
    limb("CookieArmL", [-0.16, 0.545, 0], [-0.34, 0.47, 0.006], 0.052, solid(cookie)),
    limb("CookieArmR", [0.16, 0.545, 0], [0.34, 0.47, 0.006], 0.052, solid(cookie)),
    limb("CookieLegL", [-0.085, 0.24, 0], [-0.10, 0.055, 0.012], 0.057, solid(cookie)),
    limb("CookieLegR", [0.085, 0.24, 0], [0.10, 0.055, 0.012], 0.057, solid(cookie)),
    ball("CookieFootL", [-0.105, 0.045, 0.035], [0.078, 0.045, 0.10], solid(darkCookie)),
    ball("CookieFootR", [0.105, 0.045, 0.035], [0.078, 0.045, 0.10], solid(darkCookie)),
    box("IcingCuffL", [-0.315, 0.482, 0.008], [0.045, 0.061, 0.064], solid(icing), { round: 0.01 }),
    box("IcingCuffR", [0.315, 0.482, 0.008], [0.045, 0.061, 0.064], solid(icing), { round: 0.01 }),
    limb("IcingArmL", [-0.21, 0.545, 0.052], [-0.32, 0.485, 0.052], 0.011, solid(icing)),
    limb("IcingArmR", [0.21, 0.545, 0.052], [0.32, 0.485, 0.052], 0.011, solid(icing)),
    box("IcingHemL", [-0.095, 0.080, 0.012], [0.07, 0.018, 0.067], solid(icing), { round: 0.006 }),
    box("IcingHemR", [0.095, 0.080, 0.012], [0.07, 0.018, 0.067], solid(icing), { round: 0.006 }),
    limb("IcingLegL", [-0.085, 0.225, 0.05], [-0.10, 0.10, 0.05], 0.011, solid(icing)),
    limb("IcingLegR", [0.085, 0.225, 0.05], [0.10, 0.10, 0.05], 0.011, solid(icing)),
    box("IcingNeck", [0, 0.585, 0.03], [0.10, 0.024, 0.04], solid(icing), { round: 0.008 }),
    box("IcingBelt", [0, 0.305, 0.058], [0.155, 0.022, 0.012], solid(icing), { round: 0.006 }),
    box("IcingCrown", [0, 0.81, 0.02], [0.19, 0.013, 0.03], solid(icing), { round: 0.006 }),
    box("EyeWhiteL", [-0.05, 0.72, 0.056], [0.054, 0.058, 0.012], solid(icing), { round: 0.012 }),
    box("EyeWhiteR", [0.05, 0.72, 0.056], [0.054, 0.058, 0.012], solid(icing), { round: 0.012 }),
    box("EyeL", [-0.05, 0.72, 0.062], [0.024, 0.03, 0.01], solid([44, 28, 20])),
    box("EyeR", [0.05, 0.72, 0.062], [0.024, 0.03, 0.01], solid([44, 28, 20])),
    box("Smile", [0, 0.655, 0.066], [0.068, 0.014, 0.01], solid(icing), { round: 0.006 }),
    ball("ButtonRed", [0, 0.47, 0.062], [0.024, 0.024, 0.014], solid(red)),
    ball("ButtonGreen", [0, 0.40, 0.062], [0.024, 0.024, 0.014], solid(green)),
    ball("ButtonRed2", [0, 0.33, 0.062], [0.024, 0.024, 0.014], solid(red)),
    box("BowL", [-0.052, 0.565, 0.074], [0.055, 0.035, 0.014], solid(red), { rot: [0, 0, 0.35], round: 0.008 }),
    box("BowR", [0.052, 0.565, 0.074], [0.055, 0.035, 0.014], solid(red), { rot: [0, 0, -0.35], round: 0.008 }),
    ball("BowKnot", [0, 0.565, 0.078], [0.026, 0.026, 0.016], solid(green)),
  ];
  return surfacesFor(parts, [
    [/^Icing|^Bow|^Button|^Eye|^Smile/, "plain"],
    [/.*/, "plain"],
  ]);
}

/** A weapon shrunk into a character's hand, so a knight actually holds a sword. */
/**
 * A low, long salamander with a broad head, four short legs, a finned tail and three feathery
 * external gills per side. The shared dog body could never read as the reference axolotl even
 * after gills were bolted on.
 */
function axolotlRecipe(look: Look): Shape[] {
  const body: Rgb = look.hasAccent ? look.accent : [232, 156, 180];
  const bellyTone = mixRgb(body, WHITE, 0.62);
  const gill = solid([244, 228, 204]);
  const gillTip = solid([255, 247, 232]);
  const paint = belly(body, bellyTone, 0.12, 0.62);
  const parts: Shape[] = [
    ball("Body", [0, 0.23, 0.02], [0.19, 0.13, 0.33], paint),
    ball("Chest", [0, 0.24, 0.24], [0.16, 0.12, 0.18], paint),
    ball("Head", [0, 0.27, 0.43], [0.165, 0.115, 0.14], solid(body)),
    box("Snout", [0, 0.235, 0.545], [0.125, 0.075, 0.065], solid(mixRgb(body, WHITE, 0.18)), { round: 0.02 }),
    box("Mouth", [0, 0.205, 0.582], [0.075, 0.012, 0.012], solid(mixRgb(body, DARK, 0.5))),
    ball("EyeL", [-0.072, 0.312, 0.575], [0.029, 0.032, 0.022], solid(DARK)),
    ball("EyeR", [0.072, 0.312, 0.575], [0.029, 0.032, 0.022], solid(DARK)),
    ball("EyeRingL", [-0.072, 0.312, 0.562], [0.045, 0.047, 0.020], solid(mixRgb(body, WHITE, 0.3))),
    ball("EyeRingR", [0.072, 0.312, 0.562], [0.045, 0.047, 0.020], solid(mixRgb(body, WHITE, 0.3))),
    ball("Belly", [0, 0.175, 0.07], [0.145, 0.075, 0.24], solid(bellyTone)),
    box("DorsalFin", [0, 0.375, -0.05], [0.025, 0.075, 0.30], gill),
  ];
  // External gills: three curved stalks per side with two feather filaments each. They sit behind
  // the eyes and sweep back, as in the reference, instead of reading as two wide wings.
  for (const side of [-1, 1]) {
    const tag = side < 0 ? "L" : "R";
    for (let i = 0; i < 3; i += 1) {
      const baseY = 0.275 + i * 0.045;
      const baseZ = 0.405 - i * 0.022;
      const endX = side * (0.30 + i * 0.012);
      const endY = baseY + 0.055 + i * 0.018;
      const endZ = baseZ - 0.035 - i * 0.018;
      parts.push(ball(`GillBase${tag}${i}`, [side * 0.155, baseY, baseZ], [0.035, 0.03, 0.035], gill));
      parts.push(limb(`GillStem${tag}${i}`, [side * 0.155, baseY, baseZ], [endX, endY, endZ], 0.018, gill));
      parts.push(limb(`GillFeatherA${tag}${i}`, [side * 0.23, baseY + 0.03, baseZ - 0.012], [endX + side * 0.025, endY + 0.045, endZ + 0.025], 0.010, gillTip));
      parts.push(limb(`GillFeatherB${tag}${i}`, [side * 0.23, baseY + 0.03, baseZ - 0.012], [endX + side * 0.018, endY - 0.015, endZ + 0.055], 0.010, gillTip));
      parts.push(ball(`GillTip${tag}${i}`, [endX, endY, endZ], [0.024, 0.028, 0.024], gillTip));
    }
  }
  // Four short legs keep the belly close to the ground; the old dog legs made a tall, leggy body.
  for (const x of [-0.13, 0.13]) {
    for (const z of [-0.15, 0.17]) {
      const side = `${x < 0 ? "L" : "R"}${z < 0 ? "Back" : "Front"}`;
      parts.push(limb(`Leg${side}`, [x, 0.18, z], [x * 1.08, 0.055, z + 0.015], 0.042, paint));
      parts.push(box(`Foot${side}`, [x * 1.08, 0.035, z + 0.045], [0.075, 0.045, 0.12], solid(bellyTone), { round: 0.018 }));
    }
  }
  // A long tail carries a vertical fin; its tip nearly doubles the animal's length.
  parts.push(limb("Tail", [0, 0.23, -0.24], [0, 0.195, -0.48], 0.072, paint));
  parts.push(limb("TailTip", [0, 0.195, -0.48], [0, 0.18, -0.66], 0.038, solid(mixRgb(body, bellyTone, 0.35))));
  parts.push(box("TailFin", [0, 0.255, -0.52], [0.026, 0.15, 0.22], gill));
  parts.push(box("TailFinTip", [0, 0.32, -0.68], [0.020, 0.09, 0.13], gillTip));
  return surfacesFor(parts, [[/Gill|TailFin|Dorsal|Foot/, "membrane"], [/.*/, "plain"]]);
}

/** A weapon shrunk into a character's hand, so a knight actually holds a sword. */
function heldWeapon(kind: string, hand: V3, look: Look): Shape[] {
  const grip = metalTone(look.metal);
  if (/axe|cleaver/.test(kind)) {
    return [
      limb("HandGrip", [hand[0], hand[1] - 0.06, hand[2]], [hand[0], hand[1] + 0.26, hand[2]], 0.016, solid(look.wood)),
      box("HandAxeHead", [hand[0], hand[1] + 0.24, hand[2]], [0.11, 0.09, 0.03], grip),
    ];
  }
  if (/hammer|mace|club/.test(kind)) {
    return [
      limb("HandGrip", [hand[0], hand[1] - 0.06, hand[2]], [hand[0], hand[1] + 0.25, hand[2]], 0.016, solid(look.wood)),
      box("HandHammerHead", [hand[0], hand[1] + 0.26, hand[2]], [0.10, 0.07, 0.07], grip),
    ];
  }
  if (/staff|wand/.test(kind)) {
    // A pointed crystal, not a ball on a stick: the latter reads as a mace at silhouette scale.
    return [
      limb("HandGrip", [hand[0], hand[1] - 0.10, hand[2]], [hand[0], hand[1] + 0.30, hand[2]], 0.014, solid(look.wood)),
      box("HandGemCollar", [hand[0], hand[1] + 0.30, hand[2]], [0.05, 0.022, 0.05], grip, { round: 0.004 }),
      cone("HandGem", [hand[0], hand[1] + 0.37, hand[2]], 0.038, 0.11, solid(look.glow), [0, 0, 0]),
      ball("HandGemCore", [hand[0], hand[1] + 0.37, hand[2]], [0.022, 0.045, 0.022], solid(mixRgb(look.glow, WHITE, 0.24))),
    ];
  }
  return [
    box("HandGrip", [hand[0], hand[1] - 0.02, hand[2]], [0.05, 0.12, 0.05], solid(look.wood)),
    box("HandPommel", [hand[0], hand[1] - 0.105, hand[2]], [0.045, 0.035, 0.045], metalTone(look.metal)),
    // Keep the held blade inside the character's head-to-toe envelope. A taller upright sword
    // used to set the normalization height and make the knight look squat.
    box("HandBlade", [hand[0], hand[1] + 0.19, hand[2]], [0.065, 0.34, 0.03], grip),
    // The guard has to sit above the fist, not inside it. At hand height it disappeared into
    // the hand ball and the weapon read as a plain baton in every render.
    box("HandGuard", [hand[0], hand[1] + 0.072, hand[2]], [0.16, 0.035, 0.06], metalTone(look.metal)),
  ];
}

const quadruped: Recipe = ({ look, subject }) => {
  const dragon = /dragon|wyvern|drake|serpent/i.test(subject);
  const canid = /fox|wolf|dog|coyote|dhole|shiba|husky/i.test(subject);
  const deer = /\b(reindeer|deer|moose|elk|stag|antelope)\b/i.test(subject);
  const axolotl = /\b(axolotl|salamander|newt)\b/i.test(subject);
  if (axolotl) return axolotlRecipe(look);
  const fur: Rgb = axolotl
    ? (look.hasAccent ? look.accent : [232, 156, 180])
    : deer
      ? (look.hasAccent ? look.accent : [150, 108, 74])
      : look.hasAccent ? look.accent : [146, 118, 88];
  const bellyTone = mixRgb(fur, WHITE, 0.55);
  // Scaled hides get a speckled pattern; fur keeps a soft belly gradient.
  const paint = dragon ? speckle(fur, scaleRgb(fur, 0.72), 7, 4) : belly(fur, bellyTone, 0.1, 0.62);
  // A dragon carries its head higher and further out, on a visible neck.
  const headY = dragon ? 0.70 : 0.58;
  const headZ = dragon ? 0.40 : 0.30;
  const parts: Shape[] = [
    ball("Body", [0, 0.46, 0], [0.16, 0.15, 0.26], paint),
    ball("Chest", [0, 0.46, 0.16], [0.15, 0.14, 0.12], paint),
    box("Head", [0, headY, headZ], canid ? [0.17, 0.165, 0.17] : [0.19, 0.18, 0.18], solid(fur), { round: 0.03 }),
    box("Snout", [0, headY - 0.035, headZ + (canid ? 0.12 : 0.10)], canid ? [0.088, 0.075, 0.11] : [0.105, 0.095, 0.09], solid(mixRgb(fur, DARK, 0.25)), { round: 0.02 }),
    box("EyeL", [-0.058, headY + 0.038, headZ + 0.102], [0.045, 0.045, 0.055], solid(dragon ? look.glow : DARK)),
    box("EyeR", [0.058, headY + 0.038, headZ + 0.102], [0.045, 0.045, 0.055], solid(dragon ? look.glow : DARK)),
    box("Nose", [0, headY - 0.032, headZ + 0.152], [0.045, 0.035, 0.035], solid(DARK)),
  ];
  if (dragon) {
    parts.push(limb("Neck", [0, 0.55, 0.18], [0, headY - 0.04, headZ - 0.08], 0.075, paint));
    parts.push(box("Jaw", [0, headY - 0.085, headZ + 0.135], [0.088, 0.045, 0.075], solid(mixRgb(fur, DARK, 0.35))));
    for (const i of [0, 1, 2]) {
      parts.push(box(`Spine${i}`, [0, 0.585 - i * 0.012, 0.10 - i * 0.13], [0.022, 0.075, 0.05], solid(mixRgb(fur, look.secondary, 0.45)), { rot: [-0.3, 0, 0] }));
    }
  }
  if (canid) {
    // Foxes and wolves have visible face, chest and tail markings. Without them a painted
    // reference can leave the whole animal as one red silhouette; the white points are anatomy,
    // not a prompt-specific colour override.
    const marking = mixRgb(WHITE, bellyTone, 0.12);
    parts.push(box("MuzzleMark", [0, headY - 0.052, headZ + 0.178], [0.070, 0.048, 0.028], solid(marking)));
    parts.push(ball("ChestMark", [0, 0.43, 0.255], [0.086, 0.10, 0.038], solid(marking)));
    parts.push(ball("CheekL", [-0.075, headY - 0.035, headZ + 0.06], [0.045, 0.055, 0.07], solid(marking)));
    parts.push(ball("CheekR", [0.075, headY - 0.035, headZ + 0.06], [0.045, 0.055, 0.07], solid(marking)));
    parts.push(ball("TailTip", [0, 0.69, -0.64], [0.065, 0.055, 0.085], solid(marking)));
  }
  if (deer) {
    // Antlers are the reindeer's whole silhouette; the canine ears alone made it a brown dog.
    const antler = solid([224, 210, 184]);
    for (const side of [-1, 1]) {
      const tag = side < 0 ? "L" : "R";
      parts.push(limb(`AntlerStem${tag}`, [side * 0.075, headY + 0.12, headZ - 0.015], [side * 0.16, headY + 0.34, headZ - 0.04], 0.018, antler));
      parts.push(limb(`AntlerTineA${tag}`, [side * 0.13, headY + 0.24, headZ - 0.03], [side * 0.25, headY + 0.31, headZ + 0.02], 0.014, antler));
      parts.push(limb(`AntlerTineB${tag}`, [side * 0.155, headY + 0.31, headZ - 0.04], [side * 0.10, headY + 0.42, headZ - 0.06], 0.013, antler));
      parts.push(limb(`AntlerTineC${tag}`, [side * 0.16, headY + 0.34, headZ - 0.04], [side * 0.27, headY + 0.40, headZ - 0.09], 0.011, antler));
    }
    parts.push(ball("DeerNose", [0, headY - 0.03, headZ + 0.168], [0.055, 0.04, 0.025], solid(mixRgb(fur, DARK, 0.35))));
  }
  const legPaint = solid(mixRgb(fur, DARK, 0.18));
  const pawPaint = solid(mixRgb(fur, DARK, 0.34));
  for (const x of [-0.105, 0.105]) {
    for (const z of [-0.16, 0.16]) {
      const side = `${x < 0 ? "L" : "R"}${z < 0 ? "Back" : "Front"}`;
      // Two tapered segments and a paw. One straight cylinder made every quadruped stand on
      // four thick posts; a knee and a flat foot give the leg an actual silhouette.
      parts.push(limb(`Leg${side}`, [x, 0.38, z], [x, 0.17, z + 0.005], 0.045, legPaint));
      parts.push(limb(`Shin${side}`, [x, 0.18, z + 0.005], [x, 0.065, z + 0.018], 0.034, legPaint));
      parts.push(box(`Paw${side}`, [x, 0.04, z + 0.045], [0.075, 0.055, 0.115], pawPaint, { round: 0.018 }));
    }
  }
  parts.push(limb("Tail", [0, 0.50, -0.26], [0, 0.62, -0.42], 0.028, solid(fur)));
  if (canid) {
    // A fox tail is a brush, not a wire: overlap two ellipsoids so the white tip has a body.
    parts.push(ball("TailBase", [0, 0.52, -0.30], [0.075, 0.075, 0.14], solid(fur)));
    parts.push(ball("TailBrush", [0, 0.61, -0.47], [0.105, 0.095, 0.19], solid(mixRgb(fur, bellyTone, 0.22))));
  }
  if (dragon) {
    parts.push(limb("TailEnd", [0, 0.62, -0.42], [0, 0.55, -0.56], 0.022, solid(fur)));
    parts.push(cone("TailSpike", [0, 0.60, -0.60], 0.035, 0.10, solid(mixRgb(fur, look.secondary, 0.5)), [-0.9, 0, 0]));
  }
  if (!dragon) {
    // A dragon's head carries horns, not canine ears; the old ear pair is what made a winged
    // dragon still read as a blue dog.
    parts.push(cone("EarL", [-0.072, headY + 0.145, headZ - 0.025], 0.048, 0.155, solid(fur), [0.12, 0, 0.16]));
    parts.push(cone("EarR", [0.072, headY + 0.145, headZ - 0.025], 0.048, 0.155, solid(fur), [0.12, 0, -0.16]));
    parts.push(ball("EarInnerL", [-0.072, headY + 0.115, headZ + 0.005], [0.028, 0.06, 0.02], solid(mixRgb(fur, WHITE, 0.35))));
    parts.push(ball("EarInnerR", [0.072, headY + 0.115, headZ + 0.005], [0.028, 0.06, 0.02], solid(mixRgb(fur, WHITE, 0.35))));
  }
  if (look.wings) {
    // The membrane must separate from the body in the atlas. Halfway between the fur and the
    // secondary colour put the dragon's wings within a few levels of its own hide, so the
    // surface code varied while the pixels did not.
    const wing = mixRgb(mixRgb(fur, look.secondary, 0.5), DARK, 0.34);
    const wingBone = mixRgb(wing, DARK, 0.3);
    // Two overlapping swept panels make a tapered bat wing; one wide box read as a table top
    // bolted to the shoulders. The outer panel is narrower, swept further back and raised.
    const rise = dragon ? 0.16 : 0.11;
    for (const side of [-1, 1]) {
      const tag = side < 0 ? "L" : "R";
      parts.push(limb(`WingRoot${tag}`, [side * 0.10, 0.57, 0.0], [side * 0.20, 0.61, -0.04], 0.035, solid(wing)));
      parts.push(box(`WingInner${tag}`, [side * 0.28, 0.635, -0.07], [0.30, 0.028, 0.24], solid(wing), { rot: [0, side * 0.38, side * 0.26] }));
      parts.push(box(`WingOuter${tag}`, [side * 0.44, 0.665 + rise, -0.20], [0.24, 0.022, 0.20], solid(wing), { rot: [0, side * 0.62, side * 0.38] }));
      // A thick leading edge and two fingers carry the membrane, so the wing reads as a limb.
      parts.push(limb(`WingSpar${tag}`, [side * 0.12, 0.62, 0.04], [side * 0.54, 0.70 + rise, -0.26], 0.018, solid(wingBone)));
      parts.push(limb(`WingRib${tag}`, [side * 0.30, 0.635, -0.06], [side * 0.40, 0.60, -0.30], 0.013, solid(wingBone)));
      parts.push(limb(`WingFinger${tag}`, [side * 0.54, 0.70 + rise, -0.26], [side * 0.34, 0.60, -0.34], 0.012, solid(wingBone)));
    }
  }
  if (look.horns) {
    parts.push(cone("HornL", [-0.075, headY + 0.12, headZ + 0.05], 0.028, dragon ? 0.16 : 0.11, solid(WHITE), [-0.35, 0, 0.15]));
    parts.push(cone("HornR", [0.075, headY + 0.12, headZ + 0.05], 0.028, dragon ? 0.16 : 0.11, solid(WHITE), [-0.35, 0, -0.15]));
  }
  return parts;
};

const bird: Recipe = ({ look }) => {
  const feather: Rgb = look.hasAccent ? look.accent : [70, 120, 190];
  const parts: Shape[] = [
    ball("Body", [0, 0.45, 0], [0.17, 0.16, 0.23], belly(feather, mixRgb(feather, WHITE, 0.6), 0.2, 0.6)),
    ball("Head", [0, 0.66, 0.15], [0.11, 0.11, 0.11], solid(feather)),
    cone("Beak", [0, 0.655, 0.28], 0.045, 0.11, solid([232, 168, 62]), [Math.PI / 2, 0, 0]),
    box("EyeL", [-0.075, 0.685, 0.225], [0.03, 0.03, 0.02], solid(DARK)),
    box("EyeR", [0.075, 0.685, 0.225], [0.03, 0.03, 0.02], solid(DARK)),
    box("WingL", [-0.19, 0.47, 0], [0.06, 0.14, 0.24], solid(mixRgb(feather, DARK, 0.22)), { rot: [0, 0, 0.2] }),
    box("WingR", [0.19, 0.47, 0], [0.06, 0.14, 0.24], solid(mixRgb(feather, DARK, 0.22)), { rot: [0, 0, -0.2] }),
    box("Tail", [0, 0.42, -0.27], [0.14, 0.04, 0.14], solid(mixRgb(feather, DARK, 0.3))),
    limb("LegL", [-0.06, 0.30, 0], [-0.06, 0.045, 0.02], 0.018, solid([232, 168, 62])),
    limb("LegR", [0.06, 0.30, 0], [0.06, 0.045, 0.02], 0.018, solid([232, 168, 62])),
  ];
  if (look.horns) parts.push(cone("Crest", [0, 0.78, 0.13], 0.035, 0.10, solid(mixRgb(feather, look.secondary, 0.6))));
  return parts;
};

const fish: Recipe = ({ look }) => {
  const scale: Rgb = look.hasAccent ? look.accent : [72, 148, 190];
  const parts: Shape[] = [
    ball("Body", [0, 0.44, 0], [0.14, 0.18, 0.30], belly(scale, mixRgb(scale, WHITE, 0.72), 0.22, 0.62)),
    box("EyeL", [-0.09, 0.47, 0.19], [0.03, 0.03, 0.02], solid(WHITE)),
    box("EyeR", [0.09, 0.47, 0.19], [0.03, 0.03, 0.02], solid(WHITE)),
    box("PupilL", [-0.092, 0.47, 0.205], [0.015, 0.015, 0.02], solid(DARK)),
    box("PupilR", [0.092, 0.47, 0.205], [0.015, 0.015, 0.02], solid(DARK)),
    box("Dorsal", [0, 0.63, -0.02], [0.025, 0.12, 0.22], solid(mixRgb(scale, DARK, 0.25))),
    box("FinL", [-0.15, 0.40, 0.05], [0.08, 0.02, 0.12], solid(mixRgb(scale, DARK, 0.2)), { rot: [0, 0, -0.3] }),
    box("FinR", [0.15, 0.40, 0.05], [0.08, 0.02, 0.12], solid(mixRgb(scale, DARK, 0.2)), { rot: [0, 0, 0.3] }),
    box("TailTop", [0, 0.52, -0.36], [0.02, 0.16, 0.14], solid(mixRgb(scale, DARK, 0.25)), { rot: [0.35, 0, 0] }),
    box("TailBottom", [0, 0.36, -0.36], [0.02, 0.16, 0.14], solid(mixRgb(scale, DARK, 0.25)), { rot: [-0.35, 0, 0] }),
  ];
  return parts;
};

const weapon: Recipe = ({ look, subject, prompt }) => {
  const grip = belly(look.wood, scaleRgb(look.wood, 0.7), 0.1, 0.9);
  const steel = metalTone(look.metal);
  const lower = subject.toLowerCase();
  const gemColour: Rgb = /\bruby\b/.test(prompt) ? [188, 48, 42]
    : /\bemerald\b/.test(prompt) ? [64, 148, 74]
      : /\bsapphire\b/.test(prompt) ? [52, 96, 190]
        : /\bdiamond\b/.test(prompt) ? WHITE
          : look.hasAccent ? look.secondary : look.glow;
  const parts: Shape[] = [];
  if (/staff|wand/.test(lower)) {
    parts.push(limb("Shaft", [0, 0.04, 0], [0, 0.82, 0], 0.026, grip));
    parts.push(ball("Gem", [0, 0.90, 0], [0.075, 0.09, 0.075], solid(look.glow)));
    parts.push(box("Collar", [0, 0.80, 0], [0.07, 0.035, 0.07], steel));
    parts.push(...[0, 1, 2, 3].map((i) => {
      const a = (i / 4) * TAU;
      return box(`Ring${i}`, [Math.cos(a) * 0.11, 0.90, Math.sin(a) * 0.11], [0.02, 0.10, 0.02], steel, { rot: [0, -a, 0] });
    }));
    return parts;
  }
  if (/axe|cleaver/.test(lower)) {
    parts.push(limb("Handle", [0, 0.02, 0], [0, 0.84, 0], 0.032, grip));
    parts.push(box("Socket", [0, 0.76, 0], [0.09, 0.16, 0.09], steel, { round: 0.015 }));
    parts.push(box("Blade", [0.14, 0.74, 0], [0.24, 0.24, 0.035], steel, { round: 0.02 }));
    parts.push(box("Beard", [0.09, 0.60, 0], [0.10, 0.12, 0.03], steel, { rot: [0, 0, 0.5] }));
    parts.push(box("Spike", [-0.11, 0.77, 0], [0.14, 0.07, 0.05], steel));
    parts.push(box("Band", [0, 0.22, 0], [0.07, 0.03, 0.07], steel));
    return parts;
  }
  if (/hammer|mace|club/.test(lower)) {
    parts.push(limb("Handle", [0, 0.02, 0], [0, 0.78, 0], 0.033, grip));
    parts.push(box("Head", [0, 0.84, 0], [0.30, 0.15, 0.15], steel, { round: 0.02 }));
    parts.push(box("BandL", [-0.13, 0.84, 0], [0.035, 0.17, 0.17], steel));
    parts.push(box("BandR", [0.13, 0.84, 0], [0.035, 0.17, 0.17], steel));
    parts.push(box("Pommel", [0, 0.06, 0], [0.07, 0.05, 0.07], steel));
    return parts;
  }
  if (/spear|lance|pickaxe|shovel|scythe/.test(lower)) {
    parts.push(limb("Shaft", [0, 0.03, 0], [0, 0.86, 0], 0.024, grip));
    parts.push(cone("Tip", [0, 0.94, 0], 0.045, 0.16, steel, [0, 0, 0]));
    parts.push(box("Collar", [0, 0.85, 0], [0.055, 0.03, 0.055], steel));
    return parts;
  }
  if (/shield/.test(lower)) {
    parts.push(box("Face", [0, 0.40, 0], [0.30, 0.35, 0.05], steel, { round: 0.045 }));
    parts.push(ball("Boss", [0, 0.40, 0.045], [0.085, 0.095, 0.045], solid(mixRgb(look.metal, WHITE, 0.18))));
    parts.push(box("BandTop", [0, 0.72, 0], [0.31, 0.045, 0.062], grip));
    parts.push(box("BandBottom", [0, 0.08, 0], [0.31, 0.045, 0.062], grip));
    parts.push(box("Stripe", [0, 0.40, 0], [0.06, 0.70, 0.056], solid(look.accent)));
    return surfacesFor(parts, [[/Band|Stripe/, "wood"], [/Face|Boss/, "metal"]]);
  }
  if (/bow/.test(lower)) {
    parts.push(box("Riser", [0, 0.45, 0], [0.05, 0.30, 0.06], grip));
    parts.push(box("LimbTop", [0, 0.68, -0.02], [0.04, 0.26, 0.04], grip, { rot: [0.45, 0, 0] }));
    parts.push(box("LimbBottom", [0, 0.22, -0.02], [0.04, 0.26, 0.04], grip, { rot: [-0.45, 0, 0] }));
    parts.push(box("String", [0, 0.45, -0.13], [0.008, 0.72, 0.008], solid(WHITE)));
    return parts;
  }
  // Sword, dagger, katana and anything bladed.
  const bladeLength = /dagger|knife/.test(lower) ? 0.32 : 0.52;
  parts.push(limb("Grip", [0, 0.08, 0], [0, 0.26, 0], 0.028, grip));
  parts.push(box("Pommel", [0, 0.065, 0], [0.07, 0.06, 0.07], steel, { round: 0.02 }));
  parts.push(box("Guard", [0, 0.285, 0], [0.26, 0.035, 0.06], steel));
  parts.push(box("Blade", [0, 0.30 + bladeLength / 2, 0], [0.075, bladeLength, 0.022], steel));
  parts.push(box("BladeFuller", [0, 0.30 + bladeLength / 2, 0.012], [0.028, bladeLength * 0.82, 0.018], solid(mixRgb(look.metal, WHITE, 0.45)), { round: 0.003 }));
  parts.push(cone("Point", [0, 0.30 + bladeLength + 0.05, 0], 0.0375, 0.10, steel));
  if (/ruby|gem|jewel|emerald|sapphire|diamond/.test(prompt)) {
    // Put the jewel on the front of the crossguard, where it is visible from the reference view.
    parts.push(ball("Gem", [0, 0.285, 0.045], [0.045, 0.055, 0.035], solid(gemColour)));
  }
  return surfacesFor(parts, [[/Grip|Handle|Shaft|Riser|Limb/, "wood"], [/Blade|Head|Guard|Socket|Band|Tip|Collar|Pommel|Spike|Beard|String|Ring|Hub/, "metal"]]);
};

const insect: Recipe = ({ look, subject, prompt }) => {
  const lower = `${subject} ${prompt}`.toLowerCase();
  // Word boundaries matter here: the old substring test made every "beetle" a bee, so a
  // crystal beetle came out with yellow/black stripes, a stinger and bee wings.
  const bee = /\b(?:bee|bees|honeybee|honey bee|bumblebee|bumble bee|bumble|wasp|hornet)\b/.test(lower);
  const butterfly = /\b(?:butterfly|moth)\b/.test(lower);
  const spider = /\b(?:spider|scorpion|centipede)\b/.test(lower);
  const soft = /\b(?:plush|teddy|fuzzy|fluffy|wool)\b/.test(lower);
  const crystal = /\b(?:crystal|crystalline|gem|gemstone|jewel|diamond|emerald|sapphire|ruby|amethyst)\b/.test(lower);
  const shell: Rgb = look.hasAccent ? look.accent : crystal ? [176, 232, 238] : bee ? [238, 190, 52] : butterfly ? [212, 128, 62] : [72, 60, 48];
  const band: Rgb = bee ? [62, 44, 28] : scaleRgb(shell, crystal ? 0.72 : 0.6);
  const wingTone: Rgb = butterfly ? mixRgb(look.secondary, WHITE, 0.45) : mixRgb(WHITE, shell, 0.12);
  // A plush toy is soft and matte; a real bug is glossy chitin with speckle.
  const body = soft ? belly(shell, mixRgb(shell, WHITE, 0.4), 0.1, 0.6) : speckle(shell, scaleRgb(shell, 0.88), 7, 5);
  const parts: Shape[] = [
    // Three overlapping body segments, which is what makes an insect read as an insect rather
    // than a small four-legged animal.
    ball("Abdomen", [0, 0.30, -0.24], [0.21, 0.20, 0.27], body),
    ball("Thorax", [0, 0.31, 0.06], [0.16, 0.15, 0.17], body),
    ball("Head", [0, 0.33, 0.30], [0.14, 0.135, 0.14], solid(scaleRgb(shell, 1.05))),
    // Big glossy eyes and ball-tipped antennae: the face carries as much of the read as the
    // body does.
    ball("EyeL", [-0.085, 0.36, 0.40], [0.055, 0.062, 0.045], solid(DARK)),
    ball("EyeR", [0.085, 0.36, 0.40], [0.055, 0.062, 0.045], solid(DARK)),
    limb("AntennaL", [-0.06, 0.43, 0.34], [-0.12, 0.60, 0.40], 0.014, solid(band)),
    limb("AntennaR", [0.06, 0.43, 0.34], [0.12, 0.60, 0.40], 0.014, solid(band)),
    ball("AntennaTipL", [-0.12, 0.60, 0.40], [0.028, 0.028, 0.028], solid(band)),
    ball("AntennaTipR", [0.12, 0.60, 0.40], [0.028, 0.028, 0.028], solid(band)),
  ];
  if (bee) {
    for (const z of [-0.32, -0.18]) parts.push(ball("Band", [0, 0.30, z], [0.212, 0.202, 0.035], solid(band)));
    parts.push(cone("Stinger", [0, 0.28, -0.52], 0.03, 0.10, solid(band), [-Math.PI / 2, 0, 0]));
  }
  if (!spider) {
    // Wings lie back over the abdomen, as on the reference plush.
    const spread = butterfly ? 1.5 : 1;
    for (const side of [-1, 1]) {
      parts.push(ball(`Wing${side < 0 ? "L" : "R"}`, [side * 0.13 * spread, butterfly ? 0.52 : 0.46, -0.06], [0.10 * spread, 0.012, 0.20], solid(wingTone)));
    }
  }
  const legCount = spider ? 4 : 3;
  for (const side of [-1, 1]) {
    for (let i = 0; i < legCount; i += 1) {
      const z = 0.14 - i * 0.15;
      parts.push(limb(`Leg${side < 0 ? "L" : "R"}${i}`, [side * 0.11, 0.26, z], [side * 0.24, 0.045, z + 0.05], 0.022, solid(band)));
    }
  }
  // Wings are deliberately not listed: the generic membrane rule covers them, so a butterfly, a
  // bee and a dragonfly all get a wing rather than the body's plush or chitin. The body stays
  // plain so the prompt's own material wins (plush fur, or chitin), and only the eye is metal.
  return surfacesFor(parts, [[/Band|Stinger|Leg|Antenna/, "plain"], [/Eye/, "metal"]]);
};

const boat: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const hullTone = look.hasAccent ? look.accent : mixRgb(look.wood, [86, 58, 34], 0.35);
  const trimRgb = mixRgb(look.wood, WHITE, 0.18);
  const trim = solid(trimRgb);
  const sailTone = solid(mixRgb(WHITE, look.secondary, 0.12));
  const parts: Shape[] = [];
  const length = /canoe|kayak|raft|dinghy/.test(lower) ? 0.9 : 1.15;
  // A hull that tapers at both ends reads as a boat in silhouette and from above; a single box
  // reads as a bathtub.
  parts.push(box("Hull", [0, 0.16, 0], [0.24, 0.13, length * 0.42], solid(hullTone), { round: 0.06 }));
  parts.push(cone("Bow", [0, 0.16, length * 0.46], 0.20, 0.24, solid(hullTone), [Math.PI / 2, 0, 0]));
  parts.push(cone("Stern", [0, 0.16, -length * 0.46], 0.19, 0.18, solid(hullTone), [-Math.PI / 2, 0, 0]));
  parts.push(box("Keel", [0, 0.03, -0.02], [0.03, 0.075, length * 0.36], solid(mixRgb(hullTone, DARK, 0.4))));
  // The deck sits inside the gunwales so the hull keeps a visible rim.
  parts.push(box("Deck", [0, 0.285, -0.02], [0.19, 0.012, length * 0.40], solid(mixRgb(trimRgb, WHITE, 0.2))));
  for (const side of [-1, 1]) {
    parts.push(box(`Gunwale${side < 0 ? "L" : "R"}`, [side * 0.225, 0.30, 0], [0.022, 0.02, length * 0.43], trim));
  }
  if (/canoe|kayak|raft/.test(lower)) {
    parts.push(box("Paddle", [0.16, 0.34, 0.02], [0.03, 0.012, 0.26], trim, { rot: [0, 0.5, 0] }));
    return surfacesFor(parts, [[/Hull|Bow|Stern|Deck|Gunwale|Paddle/, "wood"], [/Keel/, "metal"]]);
  }
  parts.push(box("Cabin", [0, 0.40, -0.16], [0.13, 0.10, 0.15], solid(mixRgb(trimRgb, WHITE, 0.35)), { round: 0.02 }));
  parts.push(box("CabinRoof", [0, 0.505, -0.16], [0.14, 0.018, 0.16], trim, { round: 0.01 }));
  parts.push(box("Window", [0, 0.42, -0.01], [0.10, 0.045, 0.012], solid([120, 168, 190])));
  parts.push(box("Mast", [0, 0.78, 0.06], [0.016, 0.50, 0.016], trim));
  parts.push(box("Boom", [0, 0.60, -0.16], [0.012, 0.012, 0.22], trim));
  // Sails are thin sheets: a main and a jib give the silhouette its triangles.
  parts.push(box("Sail", [0, 0.78, -0.14], [0.006, 0.34, 0.20], sailTone));
  parts.push(box("Jib", [0, 0.72, 0.30], [0.006, 0.26, 0.10], sailTone));
  parts.push(box("Rudder", [0, 0.08, -length * 0.52], [0.012, 0.11, 0.05], trim));
  return surfacesFor(parts, [[/Hull|Bow|Stern|Deck|Gunwale|Cabin|Mast|Boom|Rudder/, "wood"], [/Sail|Jib/, "cloth"], [/Keel/, "metal"]]);
};

/**
 * The Roblox avatar: a blocky person with R6 proportions (legs two tall, torso two, head one).
 *
 * Routing avatars through the knight recipe gave a noob plate armour, a helmet and a tabard. The
 * identity of this subject is the proportions and the flat face, so the recipe is deliberately
 * built from rounded boxes with almost no bevel.
 */
const avatar: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const skin: Rgb = /blue|green|red|black|white/.test(lower) && look.hasAccent ? look.accent : [246, 208, 66];
  const shirt: Rgb = look.hasAccent ? look.accent : [88, 176, 70];
  const pants: Rgb = [58, 96, 190];
  const shoes: Rgb = [48, 46, 54];
  const parts: Shape[] = [
    block("Torso", [0, 0.80, 0], [0.31, 0.28, 0.16], solid(shirt), { round: 0.014 }),
    // Every join overlaps its neighbour by a few millimetres: the field is sampled on a voxel
    // grid, and a mathematically touching pair can leave an empty cell row between them.
    block("Neck", [0, 1.075, 0], [0.08, 0.08, 0.08], solid(scaleRgb(skin, 0.92))),
    // One head to two torso: the blocky R6 proportion is what makes the avatar read as Roblox.
    block("Head", [0, 1.255, 0], [0.155, 0.135, 0.145], solid(skin), { round: 0.025 }),
    // The face has to be geometry: a painted decal vanishes when the model is viewed edge-on.
    // Eyes and mouth are sized as a share of the head (about a fifth of its width each), so they
    // stay readable instead of shrinking to a smear.
    block("EyeL", [-0.062, 1.305, 0.172], [0.028, 0.032, 0.012], solid(DARK)),
    block("EyeR", [0.062, 1.305, 0.172], [0.028, 0.032, 0.012], solid(DARK)),
    block("Mouth", [0, 1.212, 0.172], [0.052, 0.013, 0.012], solid(mixRgb(DARK, [128, 62, 52], 0.45))),
  ];
  for (const side of [-1, 1]) {
    const tag = side < 0 ? "L" : "R";
    // Legs stand apart with a real gap: an R6 avatar reads as two legs, not a skirt.
    parts.push(block(tag === "L" ? "LeftLeg" : "RightLeg", [side * 0.20, 0.275, 0], [0.14, 0.29, 0.16], solid(pants), { round: 0.012 }));
    parts.push(block(`Foot${tag}`, [side * 0.20, 0.035, 0.03], [0.145, 0.05, 0.19], solid(shoes), { round: 0.01 }));
    // The inner edge is buried 0.06 into the torso: a join thinner than one field cell does not
    // survive sampling, and the arm ends up hovering beside the body.
    parts.push(block(`Arm${tag}`, [side * 0.40, 0.80, 0], [0.15, 0.28, 0.155], solid(skin), { round: 0.012 }));
    parts.push(block(`Hand${tag}`, [side * 0.40, 0.49, 0], [0.145, 0.07, 0.15], solid(scaleRgb(skin, 0.94)), { round: 0.01 }));
  }
  if (/bacon|hair|hairdo|afro|ponytail|mohawk/.test(lower)) {
    parts.push(block("Hair", [0, 1.408, 0], [0.15, 0.04, 0.14], solid([122, 70, 44]), { round: 0.018 }));
  }
  return surfacesFor(parts, [[/Torso|Leg/, "cloth"]]);
};

/**
 * The last resort for a noun nobody knows: a deliberate prop, not a lump. A plinth, a bevelled
 * body, a metal band and a finial give the painted reference something to sit on and give the
 * silhouette a top, a middle and a bottom at any angle.
 */
/**
 * Deterministic prompt → structure. Two prompts that share no words must not produce the same
 * silhouette, so the part count, the taper, the appendage directions and the crown all come from
 * a hash of the words the reader typed, mixed with cue words that say what kind of thing it is.
 * This is the difference between an artefact the app imagined and the one fixed plinth-and-box it
 * used to put under every noun it did not know.
 */
const object: Recipe = ({ look, prompt, subject }) => {
  const lower = (prompt + " " + subject).toLowerCase();
  let seed = 2166136261;
  for (const ch of lower) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619) >>> 0;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const tone: Rgb = look.hasAccent ? look.accent : [150, 152, 158];
  const trim = metalTone(look.metal);

  const organic = /creature|beast|critter|animal|bug|insect|thing|being|golem|blob|spirit|larva|drone/.test(lower);
  const spiky = /spike|horn|thorn|crystal|shard|rocket|tower|obelisk|shard/.test(lower) || (!organic && rnd() > 0.55);
  const winged = /wing|fin|sail|blade|fan|flag/.test(lower);
  const heavy = /anvil|hammer|machine|engine|forge|reactor|tank|block|cannon/.test(lower);

  // Massing: a base, a trunk that tapers with the prompt, and a crown. Height, width and taper
  // are all prompt-driven, so no two unknown prompts share one silhouette.
  const height = heavy ? 0.62 + rnd() * 0.14 : organic ? 0.7 + rnd() * 0.35 : 0.8 + rnd() * 0.5;
  const width = heavy ? 0.3 + rnd() * 0.12 : organic ? 0.16 + rnd() * 0.1 : 0.18 + rnd() * 0.14;
  const taper = 0.45 + rnd() * 0.5;
  // A pedestal under a creature hides the legs it is standing on, so organic subjects get a thin
  // ground pad instead (still named Base, because every plan must define one).
  const parts: Shape[] = organic
    ? [ball("Base", [0, 0.022, 0], [width * 0.9, 0.022, width * 0.84], solid(scaleRgb(tone, 0.7)))]
    : [
      block("Base", [0, 0.045, 0], [width * 1.5, 0.045, width * 1.4], solid(scaleRgb(tone, 0.72)), { round: 0.03 }),
      block("Foot", [0, 0.115, 0], [width * 1.18, 0.05, width * 1.12], solid(scaleRgb(tone, 0.88)), { round: 0.025 }),
    ];
  const segments = 2 + Math.floor(rnd() * 2); // 2-3 stacked sections
  for (let i = 0; i < segments; i += 1) {
    const t = i / segments;
    const r = width * (1 - taper * t);
    const y = 0.18 + (height - 0.3) * (t + 0.5 / segments);
    parts.push(ball(i === 0 ? "Body" : `Core${i}`, [0, y, 0], [r, (height - 0.3) / segments * 0.62, r * (0.86 + rnd() * 0.2)], solid(i === 0 ? tone : scaleRgb(tone, 1 + 0.06 * (i - 1)))));
    if (i === 0) parts.push(ball("Collar", [0, y + 0.02, 0], [r * 1.06, 0.03, r * 1.06], trim));
  }
  const crownY = 0.2 + (height - 0.3) * 1.02;
  if (spiky) {
    const shards = 2 + Math.floor(rnd() * 3);
    for (let i = 0; i < shards; i += 1) {
      const a = (i / shards) * TAU + rnd() * 0.6;
      const lean = 0.04 + rnd() * 0.06;
      const shardPaint = i % 2 ? trim : solid(scaleRgb(tone, 0.84));
      parts.push(cone(`Shard${i}`, [Math.cos(a) * lean, crownY + 0.02 + rnd() * 0.05, Math.sin(a) * lean], width * 0.42, 0.14 + rnd() * 0.16, shardPaint));
    }
  } else {
    parts.push(ball("Crown", [0, crownY + 0.02, 0], [width * 0.72, width * 0.5, width * 0.66], solid(scaleRgb(tone, 1.08))));
    parts.push(ball("Finial", [0, crownY + width * 0.42, 0], [width * 0.24, width * 0.24, width * 0.24], trim));
  }

  // Appendages. A creature needs its limbs to reach clear of the torso, or extraction smears them
  // into lobes: legs run from the shoulders down to the ground, arms angle forward and out, and a
  // tail leaves the back. Each one is long relative to the body and thin at the tip, with a joint
  // ball that keeps the root from pinching off at the extraction threshold.
  if (organic) {
    const hipY = Math.max(0.30, height * 0.42);
    const legRadius = Math.max(0.02, width * 0.19);
    const legs = [
      ["LegFL", -1, 1], ["LegFR", 1, 1], ["LegBL", -1, -1], ["LegBR", 1, -1],
    ] as const;
    for (const [name, sx, sz] of legs) {
      const hip: V3 = [sx * width * 0.55, hipY, sz * width * 0.45];
      const knee: V3 = [sx * width * 0.95, hipY * 0.52, sz * width * 0.9];
      const foot: V3 = [sx * width * 1.02, 0.055, sz * width * 1.05];
      parts.push(limb(`${name}Upper`, hip, knee, legRadius, solid(scaleRgb(tone, 0.88))));
      parts.push(ball(`${name}Knee`, knee, [legRadius * 1.25, legRadius * 1.15, legRadius * 1.25], solid(scaleRgb(tone, 0.92))));
      parts.push(limb(`${name}Lower`, knee, foot, legRadius * 0.8, solid(scaleRgb(tone, 0.84))));
      parts.push(ball(`${name}Foot`, [foot[0], 0.045, foot[2] + sz * 0.03], [legRadius * 1.5, legRadius * 0.9, legRadius * 1.7], solid(scaleRgb(tone, 0.78))));
    }
    const armRadius = Math.max(0.018, width * 0.17);
    for (const side of [-1, 1]) {
      const shoulder: V3 = [side * width * 0.62, hipY + height * 0.18, width * 0.18];
      const elbow: V3 = [side * width * 1.15, hipY + height * 0.06, width * 0.62];
      const hand: V3 = [side * width * 1.28, Math.max(0.16, hipY - height * 0.12), width * 1.02];
      parts.push(limb(`Arm${side > 0 ? "R" : "L"}Upper`, shoulder, elbow, armRadius, solid(scaleRgb(tone, 0.9))));
      parts.push(ball(`Arm${side > 0 ? "R" : "L"}Elbow`, elbow, [armRadius * 1.2, armRadius * 1.2, armRadius * 1.2], solid(scaleRgb(tone, 0.94))));
      parts.push(limb(`Arm${side > 0 ? "R" : "L"}Lower`, elbow, hand, armRadius * 0.78, solid(scaleRgb(tone, 0.86))));
      parts.push(ball(`Claw${side > 0 ? "R" : "L"}`, hand, [armRadius * 1.4, armRadius * 0.8, armRadius * 1.5], solid(scaleRgb(tone, 0.8))));
    }
    // Tail: two tapered segments leaving the back low and swinging out behind the feet.
    const tailRoot: V3 = [0, hipY * 0.86, -width * 0.72];
    const tailMid: V3 = [width * 0.2, Math.max(0.14, hipY * 0.6), -width * 1.72];
    const tailTip: V3 = [-width * 0.24, Math.max(0.1, hipY * 0.42), -width * 2.5];
    parts.push(limb("TailBase", tailRoot, tailMid, Math.max(0.02, width * 0.2), solid(scaleRgb(tone, 0.9))));
    parts.push(limb("TailTip", tailMid, tailTip, Math.max(0.012, width * 0.11), solid(scaleRgb(tone, 0.82))));
    // Horns or ears, so the head end reads even at thumbnail size.
    for (const side of [-1, 1]) {
      const base: V3 = [side * width * 0.36, crownY - 0.04, -width * 0.12];
      const tip: V3 = [side * width * 0.62, crownY + 0.28 + rnd() * 0.1, -width * 0.42];
      parts.push(limb(`Horn${side > 0 ? "R" : "L"}`, base, tip, Math.max(0.014, width * 0.1), solid(scaleRgb(tone, 0.88))));
    }
  } else {
    const arms = 2 + Math.floor(rnd() * 2);
    for (let i = 0; i < arms; i += 1) {
      const a = (i / arms) * TAU + rnd() * 0.5;
      const y0 = 0.26 + rnd() * (height * 0.35);
      const reach = width * (1.8 + rnd() * 0.9);
      const lift = rnd() * 0.06;
      const radius = Math.max(0.016, width * (0.14 + rnd() * 0.1));
      parts.push(limb(`Limb${i}`, [Math.cos(a) * width * 0.7, y0, Math.sin(a) * width * 0.7], [Math.cos(a) * reach, y0 + lift, Math.sin(a) * reach], radius, solid(scaleRgb(tone, 0.9))));
      if (rnd() > 0.45) parts.push(ball(`Knuckle${i}`, [Math.cos(a) * reach, y0 + lift, Math.sin(a) * reach], [radius * 1.7, radius * 1.5, radius * 1.7], trim));
    }
  }
  if (winged) {
    const span = width * (2.4 + rnd());
    for (const side of [-1, 1]) {
      parts.push(box(`Wing${side > 0 ? "R" : "L"}`, [side * span * 0.62, height * 0.55, -width * 0.1], [span * 0.52, 0.05, width * 0.5], solid(scaleRgb(tone, 1.05)), { rot: [0, side * 0.35, side * -0.42], round: 0.02 }));
    }
  }
  const eyeColor = mixRgb(look.glow, WHITE, 0.35);
  if (organic) {
    for (const side of [-1, 1]) parts.push(ball(`Eye${side > 0 ? "R" : "L"}`, [side * width * 0.34, crownY - 0.06, width * 0.5], [width * 0.13, width * 0.12, width * 0.1], solid(eyeColor)));
  }
  return surfacesFor(parts, [[/Collar|Knuckle|Finial|Shard\d$/, "metal"], [/Base|Foot/, "stone"], [/Eye/, "plain"]]);
};

/** A cup, bottle, vase, urn or teapot: one lathed silhouette, with the branch each one needs. */
const vessel: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const tone: Rgb = look.hasAccent ? look.accent : [204, 206, 210];
  const glaze = solid(tone);
  const trim = solid(scaleRgb(tone, 1.07));
  const tall = /bottle|decanter|carafe|flask|vase|urn|amphora|canteen|thermos/.test(lower);
  const wide = /bowl|cauldron/.test(lower);
  const parts: Shape[] = [
    block("Foot", [0, 0.035, 0], [0.24, 0.035, 0.24], solid(scaleRgb(tone, 0.84)), { round: 0.02 }),
  ];
  if (wide) {
    parts.push(ball("Bowl", [0, 0.24, 0], [0.36, 0.20, 0.36], glaze));
    parts.push(ball("Rim", [0, 0.43, 0], [0.37, 0.025, 0.37], trim));
    parts.push(ball("Well", [0, 0.435, 0], [0.31, 0.02, 0.31], solid(scaleRgb(tone, 0.78))));
  } else {
    parts.push(ball("Belly", [0, 0.27, 0], tall ? [0.24, 0.25, 0.24] : [0.31, 0.22, 0.31], glaze));
    parts.push(block("Shoulder", [0, 0.47, 0], [0.15, 0.08, 0.15], glaze, { round: 0.04 }));
    parts.push(block("Neck", [0, tall ? 0.60 : 0.54, 0], [0.095, tall ? 0.13 : 0.05, 0.095], glaze, { round: 0.025 }));
    parts.push(ball("Rim", [0, tall ? 0.735 : 0.595, 0], [0.115, 0.022, 0.115], trim));
    parts.push(ball("Mouth", [0, tall ? 0.745 : 0.605, 0], [0.085, 0.012, 0.085], solid(scaleRgb(tone, 0.82))));
  }
  if (/mug|cup|tankard|teacup|jug|pitcher/.test(lower)) {
    parts.push(block("Handle", [0.33, 0.30, 0], [0.045, 0.11, 0.035], glaze, { round: 0.02 }));
    parts.push(block("HandleTop", [0.28, 0.40, 0], [0.06, 0.03, 0.035], glaze, { round: 0.01 }));
  }
  if (/teapot|kettle|pot/.test(lower)) {
    parts.push(limb("Spout", [0.20, 0.30, 0], [0.34, 0.46, 0], 0.035, glaze));
    parts.push(ball("Lid", [0, 0.50, 0], [0.10, 0.025, 0.10], trim));
    parts.push(ball("Knob", [0, 0.545, 0], [0.03, 0.03, 0.03], trim));
  }
  return surfacesFor(parts, [[/Rim|Knob|Lid/, "metal"]]);
};

/** A dish on a board: burger stack, iced cake, or one scored loaf. */
const food: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const tone: Rgb = look.hasAccent ? look.accent : [214, 158, 82];
  const crust = solid(scaleRgb(tone, 0.86));
  const top = solid(scaleRgb(tone, 1.08));
  const parts: Shape[] = [
    block("Board", [0, 0.035, 0], [0.40, 0.035, 0.30], solid(look.wood), { round: 0.015 }),
  ];
  if (/burger|sandwich|taco|pie|pizza|pancake|waffle/.test(lower)) {
    parts.push(block("Base", [0, 0.10, 0], [0.28, 0.05, 0.22], crust, { round: 0.03 }));
    parts.push(block("Filling", [0, 0.17, 0], [0.26, 0.035, 0.20], solid([196, 74, 58]), { round: 0.02 }));
    parts.push(block("Top", [0, 0.24, 0], [0.27, 0.05, 0.21], top, { round: 0.035 }));
  } else if (/cake|cupcake|muffin|donut|doughnut|brownie|cookie|biscuit|pretzel/.test(lower)) {
    parts.push(ball("Base", [0, 0.20, 0], [0.26, 0.14, 0.26], crust));
    parts.push(ball("Icing", [0, 0.31, 0], [0.24, 0.07, 0.24], solid([236, 214, 226])));
    parts.push(ball("Cherry", [0, 0.40, 0], [0.045, 0.045, 0.045], solid([190, 40, 46])));
  } else {
    parts.push(ball("Main", [0, 0.20, 0], [0.30, 0.15, 0.22], crust));
    parts.push(block("Score", [0, 0.33, 0], [0.16, 0.012, 0.03], top, { rot: [0, 0.4, 0] }));
    parts.push(ball("Top", [0, 0.30, 0.02], [0.20, 0.06, 0.14], top));
  }
  return surfacesFor(parts, [[/Board/, "wood"]]);
};

/** Headwear gets a crown and a brim; footwear is its own silhouette; other garments get a stand. */
const wearable: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const tone: Rgb = look.hasAccent ? look.accent : [96, 74, 58];
  const cloth = solid(tone);
  const trim = solid(scaleRgb(tone, 1.15));
  const head = /hat|cap|beret|sombrero|fedora|helmet|crown|tiara|visor|goggles|mask/.test(lower);
  const metal = /helmet|visor|goggles/.test(lower);
  const footwear = /boot|shoe|sneaker|sandal|slipper|loafer|trainer|footwear/.test(lower);
  const parts: Shape[] = [];
  if (footwear) {
    // A boot is a sole, a toe box and a shaft. The old accessory branch put it on a mannequin
    // stand with a waist and chest, so "boot" rendered as a post. The shaft meets the foot inside
    // the toe box so the finished silhouette is one solid boot rather than two stacked props.
    const sole = solid([54, 50, 52]);
    const lace = solid(scaleRgb(tone, 1.4));
    const high = /boot|work|hiking/.test(lower);
    parts.push(box("Sole", [0, 0.035, 0.10], [0.44, 0.07, 0.82], sole, { round: 0.012 }));
    parts.push(box("Heel", [0, 0.035, -0.27], [0.36, 0.07, 0.16], sole, { round: 0.008 }));
    parts.push(box("Foot", [0, 0.13, 0.10], [0.40, 0.12, 0.70], cloth, { round: 0.05 }));
    parts.push(box("Toe", [0, 0.13, 0.42], [0.38, 0.10, 0.16], cloth, { round: 0.045 }));
    parts.push(box("Shaft", [0, high ? 0.35 : 0.28, -0.14], [0.36, high ? 0.42 : 0.26, 0.30], cloth, { round: 0.04 }));
    parts.push(box("Cuff", [0, high ? 0.57 : 0.43, -0.14], [0.38, 0.055, 0.32], trim, { round: 0.015 }));
    parts.push(box("Tongue", [0, high ? 0.36 : 0.29, 0.01], [0.22, 0.18, 0.08], lace, { rot: [0.25, 0, 0], round: 0.02 }));
    for (let i = 0; i < 3; i += 1) {
      parts.push(box(`Lace${i + 1}`, [0, (high ? 0.24 : 0.18) + i * 0.07, 0.035], [0.26, 0.022, 0.028], lace, { round: 0.004 }));
    }
    return surfacesFor(parts, [[/Sole|Heel/, "cloth"], [/.*/, "cloth"]]);
  }
  if (head) {
    if (/helmet|visor|goggles|mask/.test(lower)) {
      // A helmet is not a hat. The shared headwear branch gave every helmet a soft crown and a
      // wide brim, so "a knight helmet" built as a bowler hat — a shape no visor slit could save.
      // A full helm is a shell with a face plate, a dark sight slit, cheek guards, a neck guard and
      // a crest; those are the parts that make the silhouette read as armour at brick scale.
      const steel = solid(look.hasAccent ? look.accent : [148, 154, 164]);
      const sight = solid([34, 36, 42]);
      parts.push(ball("HelmetShell", [0, 0.30, -0.01], [0.205, 0.225, 0.20], steel));
      parts.push(block("FacePlate", [0, 0.275, 0.145], [0.155, 0.145, 0.05], steel, { round: 0.02 }));
      parts.push(block("VisorSlit", [0, 0.305, 0.20], [0.125, 0.024, 0.022], sight));
      parts.push(block("NasalGuard", [0, 0.235, 0.198], [0.022, 0.08, 0.024], steel));
      parts.push(block("CheekL", [-0.165, 0.20, 0.125], [0.035, 0.09, 0.065], steel, { round: 0.01 }));
      parts.push(block("CheekR", [0.165, 0.20, 0.125], [0.035, 0.09, 0.065], steel, { round: 0.01 }));
      parts.push(ball("Gorget", [0, 0.085, 0], [0.20, 0.055, 0.18], solid(look.hasAccent ? scaleRgb(look.accent, 0.82) : [121, 127, 137])));
      parts.push(block("CrestBase", [0, 0.50, -0.03], [0.05, 0.018, 0.18], trim));
      parts.push(block("Crest", [0, 0.555, -0.03], [0.032, 0.055, 0.155], steel, { round: 0.01 }));
      return surfacesFor(parts, [[/VisorSlit/, "leather"], [/CrestBase/, "goldMetal"], [/.*/, "metal"]]);
    }
    parts.push(ball("Crown", [0, 0.26, 0], [0.22, 0.16, 0.22], cloth));
    parts.push(ball("Brim", [0, 0.12, 0], /sombrero|fedora/.test(lower) ? [0.42, 0.022, 0.42] : [0.30, 0.02, 0.30], solid(scaleRgb(tone, 0.92))));
    parts.push(block("Band", [0, 0.17, 0], [0.215, 0.03, 0.215], trim, { round: 0.005 }));
    parts.push(ball("Knob", [0, 0.42, 0], [0.03, 0.03, 0.03], trim));
  } else {
    parts.push(ball("StandBase", [0, 0.03, 0], [0.20, 0.03, 0.20], solid([120, 122, 128])));
    parts.push(limb("Stand", [0, 0.04, 0], [0, 0.35, 0], 0.02, solid([120, 122, 128])));
    parts.push(block("Waist", [0, 0.42, 0], [0.26, 0.07, 0.16], cloth, { round: 0.02 }));
    parts.push(block("Chest", [0, 0.66, 0], [0.30, 0.20, 0.17], cloth, { round: 0.03 }));
    parts.push(block("Shoulder", [0, 0.86, 0], [0.40, 0.06, 0.14], cloth, { round: 0.03 }));
  }
  return surfacesFor(parts, [[/.*/, metal ? "metal" : "cloth"]]);
};

/** A counter-top machine: a shell with a face panel, screen, buttons, feet and a spout. */
const machine: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const shellTone: Rgb = look.hasAccent ? look.accent : [206, 208, 212];
  const shell = solid(shellTone);
  const panel = solid([44, 46, 52]);
  const screen = solid(look.glowing ? look.glow : [96, 156, 190]);
  const parts: Shape[] = [
    block("Body", [0, 0.32, 0], [0.30, 0.27, 0.24], shell, { round: 0.035 }),
    block("Panel", [0, 0.34, 0.235], [0.22, 0.17, 0.012], panel, { round: 0.01 }),
    block("Screen", [0, 0.40, 0.245], [0.15, 0.07, 0.008], screen, { round: 0.005 }),
  ];
  for (let i = 0; i < 3; i += 1) {
    parts.push(block(`Button${i + 1}`, [-0.10 + i * 0.10, 0.28, 0.248], [0.028, 0.018, 0.008], solid(i === 0 ? [198, 82, 62] : [180, 184, 190]), { round: 0.004 }));
  }
  for (const side of [-1, 1]) {
    parts.push(block(`Foot${side < 0 ? "L" : "R"}`, [side * 0.22, 0.03, 0.02], [0.06, 0.03, 0.10], panel, { round: 0.01 }));
  }
  if (/espresso|coffee|kettle|tea/.test(lower)) {
    parts.push(limb("Spout", [0, 0.26, 0.20], [0, 0.16, 0.32], 0.022, solid(mixRgb(shellTone, [40, 42, 48], 0.5))));
    parts.push(block("Drip", [0, 0.06, 0.24], [0.10, 0.012, 0.08], panel, { round: 0.005 }));
    parts.push(block("Mug", [0, 0.13, 0.24], [0.06, 0.045, 0.06], solid([236, 236, 230]), { round: 0.01 }));
  }
  if (/tv|television|monitor|screen|arcade|jukebox/.test(lower)) {
    parts.push(block("Bezel", [0, 0.40, 0.25], [0.235, 0.14, 0.008], panel, { round: 0.006 }));
    parts.push(block("Display", [0, 0.40, 0.258], [0.20, 0.11, 0.006], screen, { round: 0.004 }));
  }
  return surfacesFor(parts, [[/Body|Foot/, "metal"], [/Panel|Button|Bezel|Drip/, "metal"]]);
};

/** A guitar or a horn: two silhouettes that cover nearly every instrument a prompt names. */
const instrument: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const woodTone = solid(mixRgb(look.wood, [150, 96, 52], 0.35));
  const brass = solid(mixRgb(look.metal, [208, 156, 58], 0.55));
  const dark = solid([38, 38, 44]);
  const parts: Shape[] = [];
  if (/drum|bongo|conga|timpani/.test(lower)) {
    const shell = solid(look.hasAccent ? look.accent : [150, 54, 48]);
    parts.push(block("Drum", [0, 0.24, 0], [0.26, 0.22, 0.26], shell, { round: 0.05 }));
    parts.push(block("Head", [0, 0.465, 0], [0.265, 0.012, 0.265], solid([236, 232, 220]), { round: 0.02 }));
    parts.push(block("Hoop", [0, 0.455, 0], [0.27, 0.02, 0.27], brass, { round: 0.01 }));
    for (const side of [-1, 1]) parts.push(block(`Leg${side < 0 ? "L" : "R"}`, [side * 0.18, 0.10, 0.06], [0.012, 0.10, 0.012], brass));
    return surfacesFor(parts, [[/Hoop|Leg/, "metal"], [/Head/, "cloth"]]);
  }
  if (/trumpet|trombone|saxophone|tuba|horn|flute|clarinet|oboe|bassoon|bagpipes/.test(lower)) {
    parts.push(limb("Tube", [0, 0.34, -0.30], [0, 0.34, 0.24], 0.045, brass));
    parts.push(ball("Bell", [0, 0.34, 0.30], [0.15, 0.15, 0.11], brass));
    parts.push(ball("Mouthpiece", [0, 0.34, -0.33], [0.035, 0.035, 0.03], dark));
    for (let i = 0; i < 3; i += 1) {
      parts.push(block(`Key${i + 1}`, [0, 0.40, -0.12 + i * 0.10], [0.05, 0.012, 0.025], dark, { round: 0.004 }));
    }
    return surfacesFor(parts, [[/.*/, "metal"]]);
  }
  // Strings: a waisted body, a neck, a headstock and a bridge.
  parts.push(block("Body", [0, 0.26, -0.10], [0.24, 0.20, 0.20], woodTone, { round: 0.06 }));
  parts.push(block("Waist", [0, 0.26, -0.10], [0.19, 0.175, 0.21], woodTone, { round: 0.05 }));
  parts.push(block("Neck", [0, 0.30, 0.30], [0.045, 0.028, 0.26], solid(scaleRgb([150, 96, 52] as Rgb, 0.85)), { round: 0.01 }));
  parts.push(block("Head", [0, 0.31, 0.56], [0.065, 0.018, 0.06], dark, { round: 0.01 }));
  parts.push(block("Bridge", [0, 0.44, -0.02], [0.09, 0.012, 0.02], dark));
  parts.push(ball("SoundHole", [0, 0.26, 0.06], [0.055, 0.055, 0.008], dark));
  return surfacesFor(parts, [[/Body|Waist|Neck/, "wood"], [/Head|Bridge/, "metal"]]);
};

const vehicle: Recipe = ({ look, subject, prompt }) => {
  const body: Rgb = look.hasAccent ? look.accent : [176, 54, 48];
  const paint = vertical(scaleRgb(body, 0.82), scaleRgb(body, 1.08), 0.16, 0.46);
  const glass: Rgb = look.glowing ? look.glow : [96, 150, 176];
  const tyre = solid([34, 34, 38]);
  const lower = `${subject} ${prompt}`.toLowerCase();
  const parts: Shape[] = [];
  // A spacecraft is not a car with a wing. "Spaceship" used to fall through to the road-car
  // branch and came out as a pickup with wheels, which is the one silhouette the word cannot
  // mean. Build the hull, cockpit, swept wings, engine pods and landing skids explicitly.
  if (/spaceship|spacecraft|starship|starfighter|space\s*fighter|space\s*shuttle|rocket|ufo|saucer|space\s*station/.test(lower)) {
    // A grey hull by default: "spaceship" names no colour, and the vehicle recipe's default red
    // made a pink rocket. A prompt that names a colour still tints it.
    const hullTone = look.hasAccent ? body : mixRgb(look.metal, WHITE, 0.22);
    const hull = solid(scaleRgb(hullTone, 0.88));
    const hullPanel = solid(scaleRgb(hullTone, 1.05));
    const engine = metalTone(scaleRgb(look.metal, 0.72));
    parts.push(ball("Hull", [0, 0.44, 0], [0.115, 0.105, 0.34], hull));
    parts.push(cone("Nose", [0, 0.44, 0.40], 0.10, 0.30, hullPanel, [Math.PI / 2, 0, 0]));
    parts.push(cone("TailCone", [0, 0.44, -0.38], 0.095, 0.14, hull, [-Math.PI / 2, 0, 0]));
    parts.push(box("Stripe", [0, 0.545, 0.02], [0.05, 0.012, 0.40], solid(mixRgb(hullTone, DARK, 0.45)), { round: 0.004 }));
    // A shallow canopy disappeared into the hull at 72³ and baked as a blue smear. Give the
    // bubble enough height to survive voxelisation so the glass reads as its own part.
    parts.push(ball("Canopy", [0, 0.552, 0.15], [0.092, 0.07, 0.135], solid(glass)));
    parts.push(box("CanopyFrame", [0, 0.55, 0.235], [0.115, 0.045, 0.02], hullPanel, { round: 0.006 }));
    for (const side of [-1, 1]) {
      // Swept delta wings: the yaw rotation pulls the tips back, the roll lifts them slightly.
      parts.push(box(`Wing${side < 0 ? "L" : "R"}`, [side * 0.30, 0.42, -0.10], [0.52, 0.018, 0.28], hull, { rot: [0, side * 0.45, side * -0.07], round: 0.01 }));
      // 12 mm thick at 72³ is under one voxel: the inset panel merged into the wing and its
      // accent colour baked as a paint smear. Lift and thicken it into a real raised plate.
      parts.push(box(`WingPanel${side < 0 ? "L" : "R"}`, [side * 0.42, 0.445, -0.12], [0.155, 0.026, 0.165], solid(mixRgb(hullTone, DARK, 0.5)), { rot: [0, side * 0.45, side * -0.07] }));
      // Engine pods sit under the wing root with a glowing exhaust cone.
      parts.push(box(`Pylon${side < 0 ? "L" : "R"}`, [side * 0.16, 0.405, -0.24], [0.035, 0.05, 0.14], engine, { round: 0.008 }));
      parts.push(limb(`Engine${side < 0 ? "L" : "R"}`, [side * 0.18, 0.37, -0.18], [side * 0.20, 0.37, -0.42], 0.05, engine));
      parts.push(cone(`Nozzle${side < 0 ? "L" : "R"}`, [side * 0.20, 0.37, -0.47], 0.055, 0.09, solid(look.glowing ? look.glow : [244, 132, 62]), [-Math.PI / 2, 0, 0]));
      parts.push(box(`Strut${side < 0 ? "L" : "R"}`, [side * 0.15, 0.26, -0.04], [0.032, 0.32, 0.032], engine));
      parts.push(box(`Skid${side < 0 ? "L" : "R"}`, [side * 0.15, 0.13, 0.0], [0.038, 0.04, 0.36], engine, { round: 0.01 }));
    }
    parts.push(box("Fin", [0, 0.60, -0.26], [0.02, 0.20, 0.15], hullPanel, { round: 0.008 }));
    parts.push(box("FinCap", [0, 0.71, -0.30], [0.026, 0.03, 0.10], solid(scaleRgb(hullTone, 1.15)), { round: 0.008 }));
    return surfacesFor(parts, [[/Hull|Nose|TailCone|Wing|Fin|Engine|Strut|Skid|Pylon/, "brushedMetal"], [/Canopy|Nozzle|Stripe|WingPanel/, "plain"]]);
  }
  if (/plane|jet|aircraft|helicopter/.test(lower)) {
    parts.push(ball("Fuselage", [0, 0.42, 0], [0.13, 0.13, 0.46], paint));
    parts.push(cone("Nose", [0, 0.42, 0.52], 0.13, 0.20, paint, [Math.PI / 2, 0, 0]));
    parts.push(box("WingL", [-0.30, 0.40, 0.02], [0.42, 0.035, 0.20], solid(scaleRgb(body, 0.9)), { rot: [0, 0, 0.06] }));
    parts.push(box("WingR", [0.30, 0.40, 0.02], [0.42, 0.035, 0.20], solid(scaleRgb(body, 0.9)), { rot: [0, 0, -0.06] }));
    parts.push(box("TailFin", [0, 0.56, -0.36], [0.03, 0.22, 0.18], solid(scaleRgb(body, 0.9))));
    parts.push(box("TailWing", [0, 0.44, -0.40], [0.28, 0.03, 0.12], solid(scaleRgb(body, 0.9))));
    parts.push(box("Cockpit", [0, 0.53, 0.22], [0.16, 0.09, 0.18], solid(glass)));
    return parts;
  }
  // A cart is not a car. "Cart" used to fall through to the road-car branch, so a wooden cart
  // came back with a cabin, a bonnet and headlights. Build the flat bed, the rails, the two
  // large side wheels and the draw shafts that make the silhouette a cart.
  if (/cart|wagon|wheelbarrow|handcart/.test(lower)) {
    const wood = solid(look.wood);
    const darkWood = solid(scaleRgb(look.wood, 0.8));
    const iron = metalTone(look.metal);
    const parts: Shape[] = [
      box("Bed", [0, 0.42, 0], [0.62, 0.06, 0.46], darkWood, { round: 0.01 }),
      box("AxleBeam", [0, 0.32, -0.03], [0.78, 0.05, 0.08], darkWood, { round: 0.006 }),
      cylinder("Axle", [0, 0.235, -0.03], 0.024, 0.78, iron, [0, 0, Math.PI / 2]),
    ];
    for (const [index, z] of [-0.15, 0, 0.15].entries()) {
      parts.push(box(`Plank${index}`, [0, 0.458, z], [0.62, 0.022, 0.115], wood, { round: 0.004 }));
    }
    for (const side of [-1, 1]) {
      parts.push(box(`SideRail${side < 0 ? "L" : "R"}`, [side * 0.315, 0.53, 0], [0.045, 0.16, 0.46], wood, { round: 0.006 }));
      parts.push(box(`EndRail${side < 0 ? "L" : "R"}`, [0, 0.52, side * 0.238], [0.62, 0.12, 0.04], wood, { round: 0.006 }));
      const x = side * 0.355;
      parts.push(cylinder(`Wheel${side < 0 ? "L" : "R"}`, [x, 0.235, -0.03], 0.225, 0.05, wood, [0, 0, Math.PI / 2]));
      parts.push(band(`Rim${side < 0 ? "L" : "R"}`, [x, 0.235, -0.03], 0.225, 0.012, iron, [0, 0, Math.PI / 2]));
      parts.push(cylinder(`Hub${side < 0 ? "L" : "R"}`, [side * 0.385, 0.235, -0.03], 0.038, 0.06, iron, [0, 0, Math.PI / 2]));
      for (let spoke = 0; spoke < 4; spoke += 1) {
        const angle = (spoke / 4) * Math.PI * 2 + Math.PI / 4;
        parts.push(limb(
          `Spoke${side < 0 ? "L" : "R"}${spoke}`,
          [side * 0.383, 0.235, -0.03],
          [side * 0.383, 0.235 + Math.sin(angle) * 0.19, -0.03 + Math.cos(angle) * 0.19],
          0.013,
          darkWood,
        ));
      }
      // Front prop and draw shaft: a two-wheel cart rests on its legs and is pulled by the shafts.
      parts.push(box(`Leg${side < 0 ? "L" : "R"}`, [side * 0.22, 0.22, 0.16], [0.05, 0.38, 0.05], wood, { round: 0.004 }));
      parts.push(limb(`Shaft${side < 0 ? "L" : "R"}`, [side * 0.18, 0.36, 0.22], [side * 0.18, 0.33, 0.66], 0.022, wood));
    }
    parts.push(box("CrossBar", [0, 0.335, 0.60], [0.42, 0.04, 0.04], wood, { round: 0.006 }));
    return surfacesFor(parts, [[/Rim|Hub|Axle/, "metal"], [/Wheel|Spoke|Shaft|CrossBar/, "wood"], [/./, "wood"]]);
  }
  // A car reads by its proportions before any detail: long, low and wide. The old body was 0.56
  // long and 0.47 tall, which the normaliser turned into a cube with fenders.
  const van = /bus|truck|van|train/.test(lower);
  const sports = /sports|supercar|race|racing|coupe|sedan|saloon/.test(lower) && !van;
  const length = van ? 1.34 : sports ? 1.42 : 1.18;
  const width = van ? 0.56 : sports ? 0.56 : 0.50;
  const waist = van ? 0.34 : sports ? 0.17 : 0.23;
  const bodyHeight = van ? 0.34 : sports ? 0.16 : 0.22;
  const wheelRadius = van ? 0.13 : sports ? 0.135 : 0.115;
  parts.push(box("Chassis", [0, waist, 0], [width, bodyHeight, length], paint, { round: 0.05 }));
  // Bonnet and boot step down from the cabin so the side view is a silhouette, not a slab.
  parts.push(box("Bonnet", [0, waist + bodyHeight * 0.42, length * 0.30], [width * 0.94, 0.07, length * 0.30], paint, { round: 0.04 }));
  parts.push(box("Boot", [0, waist + bodyHeight * 0.38, -length * 0.36], [width * 0.92, 0.06, length * 0.24], paint, { round: 0.04 }));
  const cabinHeight = van ? 0.42 : sports ? 0.105 : 0.19;
  const cabinBase = waist + bodyHeight / 2;
  if (sports) {
    // A low glass canopy on a long body is the strongest car read at this scale. The old tall
    // painted cabin made the sports car look like a pickup with a cap.
    parts.push(ball("Cabin", [0, cabinBase + cabinHeight * 0.38, -length * 0.055], [width * 0.40, cabinHeight * 0.78, length * 0.205], solid(glass)));
    parts.push(box("Roof", [0, cabinBase + cabinHeight * 0.86, -length * 0.075], [width * 0.56, 0.025, length * 0.27], solid(scaleRgb(body, 0.94)), { round: 0.02 }));
    for (const side of [-1, 1]) {
      parts.push(box(`Window${side < 0 ? "L" : "R"}`, [side * width * 0.405, cabinBase + cabinHeight * 0.40, -length * 0.055], [0.018, cabinHeight * 0.45, length * 0.30], solid(glass), { round: 0.008 }));
    }
  } else {
    parts.push(box("Cabin", [0, cabinBase + cabinHeight / 2, -length * 0.05], [width * 0.86, cabinHeight, length * 0.46], paint, { round: 0.06 }));
    parts.push(box("Roof", [0, cabinBase + cabinHeight - 0.01, -length * 0.05], [width * 0.82, 0.035, length * 0.42], solid(scaleRgb(body, 0.94)), { round: 0.02 }));
    // Side glass sits proud of the paint so the cabin has a visible belt line.
    for (const side of [-1, 1]) {
      parts.push(box(`Window${side < 0 ? "L" : "R"}`, [side * width * 0.432, cabinBase + cabinHeight * 0.55, -length * 0.05], [0.012, cabinHeight * 0.52, length * 0.36], solid(glass), { round: 0.008 }));
    }
  }
  // A raked windscreen and rear screen are the difference between a car and a bread van.
  parts.push(box("Windscreen", [0, cabinBase + cabinHeight * 0.52, length * 0.17], [width * 0.78, 0.014, 0.22], solid(glass), { rot: [-0.62, 0, 0] }));
  parts.push(box("RearScreen", [0, cabinBase + cabinHeight * 0.5, -length * 0.27], [width * 0.74, 0.014, 0.18], solid(glass), { rot: [0.7, 0, 0] }));
  parts.push(box("Grille", [0, waist - bodyHeight * 0.18, length / 2 - 0.005], [width * 0.44, bodyHeight * 0.4, 0.02], solid(DARK)));
  if (sports) {
    // A low nose, splitter and side skirts: a sports car's visual signature is its ride height,
    // not another box on the same wheels.
    parts.push(box("Splitter", [0, 0.045, length * 0.46], [width * 0.92, 0.035, 0.16], solid(scaleRgb(body, 0.72)), { round: 0.012 }));
    for (const side of [-1, 1]) {
      parts.push(box(`Skirt${side < 0 ? "L" : "R"}`, [side * width * 0.49, 0.09, 0], [0.035, 0.06, length * 0.58], solid(scaleRgb(body, 0.76)), { round: 0.01 }));
      parts.push(box(`Spoiler${side < 0 ? "L" : "R"}`, [side * width * 0.40, waist + bodyHeight * 0.22, -length * 0.46], [width * 0.18, 0.028, 0.10], solid(scaleRgb(body, 0.8)), { rot: [0, 0, side * 0.08], round: 0.008 }));
    }
  }
  parts.push(box("Bumper", [0, waist - bodyHeight * 0.14, length / 2 - 0.02], [width * 0.9, 0.06, 0.05], solid(scaleRgb(body, 0.8)), { round: 0.02 }));
  for (const x of [-width * 0.34, width * 0.34]) {
    parts.push(box(`Light${x < 0 ? "L" : "R"}`, [x, waist + bodyHeight * 0.12, length / 2 - 0.012], [0.11, 0.055, 0.03], solid(look.glowing ? look.glow : [250, 236, 190]), { round: 0.012 }));
    parts.push(box(`Tail${x < 0 ? "L" : "R"}`, [x, waist + bodyHeight * 0.1, -length / 2 + 0.012], [0.10, 0.045, 0.03], solid([196, 42, 38]), { round: 0.01 }));
  }
  const wheelX = width / 2 + (sports ? 0.06 : 0.012);
  for (const x of [-wheelX, wheelX]) {
    for (const z of [-length * 0.32, length * 0.32]) {
      const side = `${x < 0 ? "L" : "R"}${z < 0 ? "Back" : "Front"}`;
      // An ellipsoid wheel with a metal hub reads as a wheel from every angle. A rounded box
      // read as a fender bolted to the side of the body.
      parts.push(ball(`Wheel${side}`, [x, wheelRadius, z], [0.045, wheelRadius, wheelRadius], tyre));
      parts.push(ball(`Hub${side}`, [x * 1.04, wheelRadius, z], [0.022, wheelRadius * 0.52, wheelRadius * 0.52], metalTone(look.metal)));
      if (sports) parts.push(limb(`Axle${side}`, [x - Math.sign(x) * 0.09, wheelRadius, z], [x, wheelRadius, z], 0.022, metalTone(scaleRgb(look.metal, 0.55))));
      // The thin fender plate was intersecting the tyre and the surface-net extractor turned the
      // overlap into a ragged crown. The wheel itself reads cleanly without it.
      if (!sports) parts.push(box(`Arch${side}`, [x * 0.92, waist - bodyHeight * 0.1, z], [0.02, bodyHeight * 0.8, wheelRadius * 2.6], solid(scaleRgb(body, 0.86)), { rot: [0, 0, 0], round: 0.02 }));
    }
  }
  for (const side of [-1, 1]) {
    parts.push(box(`Mirror${side < 0 ? "L" : "R"}`, [side * width * 0.56, cabinBase + cabinHeight * 0.42, length * 0.13], [0.075, 0.035, 0.045], solid(scaleRgb(body, 0.9)), { round: 0.012 }));
  }
  return parts;
};

const building: Recipe = ({ look, subject }) => {
  const wall = look.stone;
  const lower = subject.toLowerCase();
  // A well is a structure with its own silhouette: a ring of stone, two posts and a small roof.
  // Built from the house recipe it was a doorway with a bucket-sized porch.
  // A lighthouse, tower or windmill is a tapered shaft with a room on top; the house recipe built
  // it as a cottage with a pitched roof and two windows.
  if (/^(lighthouse|tower|skyscraper|obelisk|silo|windmill|monument|clocktower|watchtower|minaret)$/i.test(subject)) {
    const stone = solid(wall);
    const lift = /lighthouse|tower|skyscraper|clocktower|watchtower|minaret/i.test(subject);
    const glow: Rgb = look.glowing ? look.glow : [250, 232, 176];
    const windowTone: Rgb = lift ? glow : [104, 148, 176];
    const crownTone: Rgb = look.hasAccent ? look.accent : [96, 70, 56];
    const parts: Shape[] = [
      block("Base", [0, 0.05, 0], [0.34, 0.05, 0.34], solid(scaleRgb(wall, 0.86)), { round: 0.02 }),
    ];
    for (let i = 0; i < 4; i += 1) {
      const half = 0.20 - i * 0.026;
      parts.push(block(`Shaft${i}`, [0, 0.185 + i * 0.165, 0], [half, 0.0825, half], stone, { round: 0.02 }));
    }
    parts.push(block("Gallery", [0, 0.755, 0], [0.215, 0.022, 0.215], solid(scaleRgb(wall, 0.94)), { round: 0.01 }));
    parts.push(block("Door", [0, 0.17, 0.20], [0.055, 0.09, 0.02], solid(look.wood), { round: 0.008 }));
    for (let i = 0; i < 3; i += 1) {
      const side = i === 0 ? "L" : i === 1 ? "R" : "M";
      const x = i === 0 ? -0.11 : i === 1 ? 0.11 : 0;
      parts.push(block(`Window${side}`, [x, 0.34 + i * 0.12, 0.155 - i * 0.012], [0.03, 0.04, 0.012], solid(windowTone)));
    }
    if (/windmill/.test(subject)) {
      for (let i = 0; i < 4; i += 1) {
        parts.push(block(`Blade${i + 1}`, [0.10 + Math.cos((i * Math.PI) / 2) * 0.18, 0.62 + Math.sin((i * Math.PI) / 2) * 0.18, 0.22], [0.045, 0.16, 0.012], solid(look.wood), { rot: [0, 0, (i * Math.PI) / 2], round: 0.006 }));
      }
    }
    parts.push(block("Lantern", [0, 0.845, 0], [0.115, 0.07, 0.115], solid(lift ? glow : scaleRgb(wall, 0.9)), { round: 0.01 }));
    parts.push(cone("Crown", [0, 0.975, 0], 0.145, 0.12, solid(crownTone), [0, 0, 0]));
    return surfacesFor(parts, [[/Shaft|Base|Gallery/, "stone"], [/Door|Blade/, "wood"], [/Crown/, "roof"]]);
  }
  // An arch is a hole with a ring of stones over it: two piers, a semicircle of voussoirs and a
  // keystone. Without this branch "a stone arch" was planned as a rock, because the only noun the
  // word tables knew was the material.
  if (/arch|archway|gateway/.test(lower)) {
    const stone = solid(wall);
    const trim = solid(scaleRgb(wall, 1.08));
    const spring = 0.62;
    const radius = 0.315;
    const parts: Shape[] = [
      box("Base", [0, 0.012, 0], [0.94, 0.024, 0.36], solid(scaleRgb(wall, 0.85)), { round: 0.006 }),
    ];
    for (const side of [-1, 1]) {
      const name = side < 0 ? "L" : "R";
      parts.push(box(`Pier${name}`, [side * 0.40, spring / 2 + 0.02, 0], [0.22, spring - 0.04, 0.30], stone, { round: 0.012 }));
      parts.push(box(`Plinth${name}`, [side * 0.40, 0.06, 0], [0.28, 0.08, 0.36], trim, { round: 0.01 }));
      parts.push(box(`Capital${name}`, [side * 0.40, spring - 0.055, 0], [0.26, 0.07, 0.34], trim, { round: 0.01 }));
    }
    const blocks = 9;
    for (let i = 0; i < blocks; i += 1) {
      const angle = (Math.PI * (i + 0.5)) / blocks;
      parts.push(box(
        `Voussoir${i}`,
        [Math.cos(angle) * radius, spring + Math.sin(angle) * radius, 0],
        [0.115, 0.155, 0.30],
        stone,
        { rot: [0, 0, angle - Math.PI / 2], round: 0.008 },
      ));
    }
    parts.push(box("Keystone", [0, spring + radius + 0.035, 0], [0.135, 0.19, 0.34], trim, { round: 0.008 }));
    return surfacesFor(parts, [[/./, "stone"]]);
  }
  // A column is a turned shaft on a plinth with a capital, not a house wall.
  if (/column|pillar|colonnade/.test(lower)) {
    const stone = solid(wall);
    const trim = solid(scaleRgb(wall, 1.06));
    return surfacesFor([
      box("Plinth", [0, 0.05, 0], [0.38, 0.10, 0.38], solid(scaleRgb(wall, 0.85)), { round: 0.01 }),
      box("Base", [0, 0.13, 0], [0.32, 0.06, 0.32], trim, { round: 0.008 }),
      lathe("Shaft", [0, 0.63, 0], 0.94, 0.145, (t) => 0.128 - 0.020 * t, stone),
      band("Collar", [0, 1.03, 0], 0.112, 0.016, trim),
      box("Neck", [0, 1.11, 0], [0.26, 0.06, 0.26], trim, { round: 0.008 }),
      box("Abacus", [0, 1.17, 0], [0.36, 0.06, 0.36], solid(scaleRgb(wall, 1.1)), { round: 0.008 }),
    ], [[/./, "stone"]]);
  }
  if (/^(well|mill|forge|gazebo|pavilion|gate)$/i.test(subject)) {
    const stone = solid(wall);
    const roofTone: Rgb = look.hasAccent ? look.accent : [148, 88, 62];
    const parts: Shape[] = [];
    // Ten blocks around a circle: an open ring, not a disc closing the mouth.
    // Eight stones with alternating heights give the wall a castellated silhouette. Ten equal
    // blocks merged into one smooth crown at the plan's extraction resolution.
    for (let i = 0; i < 12; i += 1) {
      const angle = (i / 12) * Math.PI * 2;
      const lift = i % 2 === 0 ? 0.022 : -0.012;
      parts.push(box(`Ring${i}`, [Math.cos(angle) * 0.30, 0.16 + lift, Math.sin(angle) * 0.30], [0.17, 0.30, 0.11], stone, { rot: [0, -angle, 0], round: 0.01 }));
      parts.push(box(`Rim${i}`, [Math.cos(angle) * 0.30, 0.315 + lift, Math.sin(angle) * 0.30], [0.185, 0.045, 0.14], solid(scaleRgb(wall, 1.06)), { rot: [0, -angle, 0], round: 0.008 }));
    }
    for (const side of [-1, 1]) {
      parts.push(box(`Post${side < 0 ? "L" : "R"}`, [side * 0.27, 0.56, 0], [0.10, 0.44, 0.10], solid(look.wood), { round: 0.012 }));
      parts.push(box(`Brace${side < 0 ? "L" : "R"}`, [side * 0.20, 0.66, 0], [0.16, 0.05, 0.06], solid(scaleRgb(look.wood, 0.9)), { rot: [0, 0, side * 0.7] }));
    }
    parts.push(box("Beam", [0, 0.70, 0], [0.66, 0.09, 0.09], solid(scaleRgb(look.wood, 1.06)), { round: 0.01 }));
    // A conical shingle cap, not a gable: a 0.24-tall gable is only three cells at the grid the
    // well actually meshes at, so it arrived as a flat slab. A cone keeps its silhouette.
    parts.push(cone("Roof", [0, 0.90, 0], 0.38, 0.36, solid(roofTone)));
    parts.push(ball("Finial", [0, 1.095, 0], [0.04, 0.045, 0.04], metalTone(look.metal)));
    parts.push(limb("Rope", [0, 0.70, 0], [0, 0.42, 0], 0.011, solid([186, 166, 122])));
    parts.push(limb("Bucket", [0, 0.29, 0], [0, 0.385, 0], 0.07, metalTone(look.metal)));
    parts.push(ball("BucketRim", [0, 0.39, 0], [0.077, 0.014, 0.077], metalTone(scaleRgb(look.metal, 0.85))));
    parts.push(box("BucketHandle", [0, 0.405, 0], [0.13, 0.011, 0.011], metalTone(scaleRgb(look.metal, 0.8))));
    parts.push(limb("Crank", [0.29, 0.70, 0.02], [0.38, 0.63, 0.10], 0.015, metalTone(look.metal)));
    parts.push(ball("CrankKnob", [0.38, 0.63, 0.10], [0.03, 0.03, 0.03], solid(look.wood)));
    // The cap is a shingled roof, not a wooden beam: the wood stencil crossed its rings with its
    // pores on a cone and baked as wickerwork, while the roof stencil lays real courses.
    return surfacesFor(parts, [[/^(Ring|Rim)/, "stone"], [/^(Post|Brace|Beam|CrankKnob)/, "wood"], [/^Roof/, "roof"], [/Bucket|Crank/, "metal"]]);
  }
  const roofTone: Rgb = look.hasAccent ? look.accent : [150, 66, 54];
  const height = 0.52;
  const parts: Shape[] = [
    box("Floor", [0, 0.02, 0], [0.72, 0.04, 0.60], solid(scaleRgb(wall, 0.8))),
    box("BackWall", [0, height / 2, -0.28], [0.72, height, 0.06], solid(wall)),
    box("LeftWall", [-0.33, height / 2, 0], [0.06, height, 0.56], solid(wall)),
    box("RightWall", [0.33, height / 2, 0], [0.06, height, 0.56], solid(wall)),
    // The front wall leaves a real doorway instead of painting one on.
    box("FrontLeft", [-0.235, height / 2, 0.27], [0.25, height, 0.06], solid(wall)),
    box("FrontRight", [0.235, height / 2, 0.27], [0.25, height, 0.06], solid(wall)),
    box("Lintel", [0, height - 0.05, 0.27], [0.24, 0.10, 0.06], solid(wall)),
    roof("Roof", [0, height, 0], 0.84, 0.30, 0.70, solid(roofTone)),
    box("Door", [0, 0.18, 0.245], [0.22, 0.36, 0.03], solid(look.wood)),
    // The old glazing sat wholly inside the 0.06-deep front wall, so the stone shell hid it in the
    // mesher and every rendered house came out with blank walls. Put the pane and its casing on
    // the front face instead; the frame gives the opening a readable reveal at 104³ and up.
    box("WindowL", [-0.22, 0.31, 0.31], [0.13, 0.13, 0.02], solid(look.glowing ? look.glow : [120, 168, 190])),
    box("WindowR", [0.22, 0.31, 0.31], [0.13, 0.13, 0.02], solid(look.glowing ? look.glow : [120, 168, 190])),
    box("CasingLTop", [-0.22, 0.385, 0.309], [0.17, 0.025, 0.026], solid(scaleRgb(wall, 1.08))),
    box("CasingRTop", [0.22, 0.385, 0.309], [0.17, 0.025, 0.026], solid(scaleRgb(wall, 1.08))),
    box("CasingLBottom", [-0.22, 0.235, 0.309], [0.17, 0.025, 0.026], solid(scaleRgb(wall, 1.08))),
    box("CasingRBottom", [0.22, 0.235, 0.309], [0.17, 0.025, 0.026], solid(scaleRgb(wall, 1.08))),
    box("CasingLLeft", [-0.295, 0.31, 0.309], [0.025, 0.175, 0.026], solid(scaleRgb(wall, 1.08))),
    box("CasingLRight", [-0.145, 0.31, 0.309], [0.025, 0.175, 0.026], solid(scaleRgb(wall, 1.08))),
    box("CasingRLeft", [0.145, 0.31, 0.309], [0.025, 0.175, 0.026], solid(scaleRgb(wall, 1.08))),
    box("CasingRRight", [0.295, 0.31, 0.309], [0.025, 0.175, 0.026], solid(scaleRgb(wall, 1.08))),
    box("Chimney", [0.20, height + 0.26, -0.14], [0.10, 0.26, 0.10], solid(scaleRgb(wall, 0.9))),
    box("Step", [0, 0.03, 0.33], [0.30, 0.06, 0.12], solid(scaleRgb(wall, 0.85))),
  ];
  return surfacesFor(parts, [
    // FrontLeft/FrontRight are wall segments too. Leaving them as "plain" made the facade split
    // between stone and the generic body finish, and the window insets never read as glazing.
    [/Wall|Front|Floor|Lintel|Chimney|Step|Casing/, "stone"],
    [/^Window/, "glass"],
    [/^Roof$/, "roof"],
    [/^(Door|Stop)$/, "wood"],
  ]);
};

const tree: Recipe = ({ look, prompt }) => {
  const bark = belly(look.wood, scaleRgb(look.wood, 0.6), 0.0, 0.6);
  const leafPaint = speckle(look.leaf, scaleRgb(look.leaf, 1.25), 3, 7);
  const parts: Shape[] = [
    limb("Trunk", [0, 0, 0], [0, 0.52, 0], 0.075, bark),
    limb("BranchL", [0, 0.40, 0], [-0.14, 0.58, 0.03], 0.035, bark),
    limb("BranchR", [0, 0.44, 0], [0.14, 0.62, -0.03], 0.035, bark),
  ];
  // "Pine" is the modifier, not the matched family word, so the subject is "Tree". Read the
  // prompt for the species; otherwise every conifer became a broadleaf crown.
  if (/pine|fir|conifer/.test(prompt.toLowerCase())) {
    for (let i = 0; i < 3; i += 1) {
      parts.push(cone(`Tier${i}`, [0, 0.62 + i * 0.13, 0], 0.24 - i * 0.06, 0.26, leafPaint));
    }
  } else {
    parts.push(ball("CrownA", [0, 0.72, 0], [0.24, 0.22, 0.24], leafPaint));
    parts.push(ball("CrownB", [-0.16, 0.64, 0.06], [0.16, 0.15, 0.16], leafPaint));
    parts.push(ball("CrownC", [0.15, 0.66, -0.07], [0.17, 0.16, 0.17], leafPaint));
    parts.push(ball("CrownD", [0.02, 0.86, 0.03], [0.15, 0.14, 0.15], leafPaint));
  }
  if (look.snowy) parts.push(ball("SnowCap", [0, 0.88, 0], [0.17, 0.06, 0.17], solid(WHITE)));
  return surfacesFor(parts, [[/^(Trunk|Branch|Root)/, "wood"], [/^(Crown|Tier|Snow)/, "leaf"]]);
};

const rock: Recipe = ({ look, subject }) => {
  const stone = speckle(look.stone, scaleRgb(look.stone, 0.78), 5, 6);
  const parts: Shape[] = [
    ball("Core", [0, 0.22, 0], [0.26, 0.20, 0.24], stone),
    ball("Shoulder", [-0.16, 0.17, 0.08], [0.17, 0.14, 0.16], stone),
    ball("Back", [0.14, 0.15, -0.09], [0.16, 0.12, 0.15], stone),
    ball("Top", [0.03, 0.33, 0.02], [0.15, 0.11, 0.14], stone),
  ];
  if (/crystal|gem/i.test(subject)) {
    parts.push(cone("Crystal", [0, 0.46, 0], 0.07, 0.26, solid(look.glow)));
  }
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * TAU + 0.4;
    parts.push(ball(`Pebble${i}`, [Math.cos(a) * 0.34, 0.06, Math.sin(a) * 0.34], [0.07, 0.05, 0.06], stone));
  }
  if (look.mossy) parts.push(ball("Moss", [0, 0.34, 0], [0.16, 0.05, 0.14], solid(look.leaf)));
  return surfacesFor(parts, [[/^(Core|Shoulder|Back|Top|Pebble)$/, "stone"]]);
};

const mushroom: Recipe = ({ look }) => {
  const cap: Rgb = look.hasAccent ? look.accent : [196, 52, 44];
  const stem: Rgb = [236, 226, 204];
  return [
    limb("Stem", [0, 0, 0], [0, 0.34, 0], 0.075, solid(stem)),
    ball("Cap", [0, 0.42, 0], [0.28, 0.15, 0.28], speckle(cap, WHITE, 2, 11)),
    ball("Gills", [0, 0.35, 0], [0.22, 0.05, 0.22], solid(scaleRgb(stem, 0.82))),
    ball("GrassA", [-0.26, 0.03, 0.10], [0.06, 0.05, 0.06], solid(look.leaf)),
    ball("GrassB", [0.24, 0.03, -0.08], [0.05, 0.04, 0.05], solid(look.leaf)),
  ];
};

/* --- Cabinet and frame recipes ------------------------------------ */

const furniture: Recipe = ({ look, subject, prompt }) => {
  // A gradient clamped to model height put a hard horizontal colour seam through a chair's
  // back and a lighter patch across its seat. One plan colour is continuous; the build's
  // generated maps supply the grain, relief and tonal range.
  const woodTone = solid(scaleRgb(look.wood, 0.9));
  const lower = subject.toLowerCase();
  const headText = headClause(prompt).toLowerCase();
  // A door is not a chair. It shares the furniture table because both are household joinery,
  // but the chair recipe at the bottom of this function is what a door fell through to. Build
  // the slab, stiles, rails, frame and hardware here, before the chair's default geometry.
  if (/\b(?:door|doorway|hatch|shutter|barrier)\b/.test(lower)) {
    const width = 1.28;
    const height = 2.02;
    const thickness = 0.14;
    // A metal door is not a wooden door with a metal-coloured slab. Keep the same proportioned
    // opening, but give the whole shell a metal finish and add visible bands and rivets so the
    // material reads in the silhouette as well as the texture. Wood and the other finishes keep
    // the existing panelled door unchanged.
    const metalDoor = /\b(?:metal|metallic|steel|iron|brass|bronze|copper|chrome|silver|gold|golden|titanium|gunmetal)\b/i.test(headText);
    const bodyMetal: Rgb = look.metal;
    const face = metalDoor ? metalTone(bodyMetal) : solid(scaleRgb(look.wood, 0.94));
    const trim = metalDoor ? metalTone(scaleRgb(bodyMetal, 0.82)) : solid(scaleRgb(look.wood, 0.72));
    // A house door's hardware is dark iron or aged brass, not the same pale steel a sword
    // uses. The stock metal tone baked into bright blue-white chips against the wood, which
    // read as missing texture rather than hinges and a lock. Keep the metal response but use
    // a dark, warm hardware tone so the small parts read as fittings.
    const doorMetal: Rgb = /\b(gold|golden|brass)\b/i.test(lower) ? [174, 132, 62] : [78, 70, 62];
    const metal = metalTone(doorMetal);
    const faceZ = thickness / 2 + 0.006;
    const parts: Shape[] = [
      box("DoorPanel", [0, height / 2, 0], [width, height, thickness], face, { round: 0.02 }),
      // The side and top boards are the door frame; they also give the silhouette the
      // unmistakable vertical opening a chair's ladder back does not have.
      box("PostL", [-(width / 2 + 0.09), height / 2 + 0.06, 0], [0.12, height + 0.24, 0.18], trim, { round: 0.018 }),
      box("PostR", [width / 2 + 0.09, height / 2 + 0.06, 0], [0.12, height + 0.24, 0.18], trim, { round: 0.018 }),
      // Seat the lintel on the leaf instead of leaving an open transom slot above it. The old
      // 0.11-unit gap read as a missing header on every door, metal or wood.
      box("Lintel", [0, height + 0.075, 0], [width + 0.30, 0.16, 0.18], trim, { round: 0.018 }),
      box("Sill", [0, 0.035, 0], [width + 0.30, 0.07, 0.24], trim, { round: 0.01 }),
    ];
    // Raised stiles and rails on both faces. A plain slab reads as a cupboard door; the
    // repeated frame around four panels reads as a panelled door from either side.
    for (const side of [1, -1]) {
      const z = side * faceZ;
      parts.push(box(`StileL${side > 0 ? "F" : "B"}`, [-(width / 2 - 0.08), height / 2, z], [0.15, height - 0.20, 0.032], trim, { round: 0.008 }));
      parts.push(box(`StileR${side > 0 ? "F" : "B"}`, [width / 2 - 0.08, height / 2, z], [0.15, height - 0.20, 0.032], trim, { round: 0.008 }));
      parts.push(box(`RailTop${side > 0 ? "F" : "B"}`, [0, height - 0.16, z], [width - 0.16, 0.16, 0.032], trim, { round: 0.008 }));
      parts.push(box(`RailBottom${side > 0 ? "F" : "B"}`, [0, 0.16, z], [width - 0.16, 0.16, 0.032], trim, { round: 0.008 }));
      for (const x of [-width * 0.25, width * 0.25]) {
        for (const y of [height * 0.32, height * 0.68]) {
          parts.push(box(`Panel${x < 0 ? "L" : "R"}${y < height / 2 ? "Bottom" : "Top"}${side > 0 ? "F" : "B"}`, [x, y, side * (thickness / 2 + 0.017)], [width * 0.34, height * 0.25, 0.034], trim, { round: 0.01 }));
        }
      }
      if (metalDoor) {
        // Riveted reinforcement bands are the door's own construction detail, not a recolour.
        for (const y of [height * 0.14, height * 0.86]) {
          parts.push(box(`MetalBand${side > 0 ? "F" : "B"}${y < height / 2 ? "Low" : "High"}`, [0, y, side * (thickness / 2 + 0.052)], [width * 0.96, 0.055, 0.03], metal, { round: 0.008 }));
        }
        // Bolted corner plates and their studs. The old studs were 0.024 units across, smaller
        // than one voxel of the trained field, so the metal door's rivets vanished on the way to
        // the mesh and it read as a plain slab. These are sized to survive the field and the
        // smoothing pass.
        for (const sx of [-1, 1]) {
          for (const sy of [0, 1]) {
            const x = sx * (width / 2 - 0.13);
            const y = sy ? height - 0.15 : 0.15;
            const corner = `${sx < 0 ? "L" : "R"}${sy ? "High" : "Low"}`;
            const sideName = side > 0 ? "F" : "B";
            parts.push(box(`CornerPlate${sideName}${corner}`, [x, y, side * (thickness / 2 + 0.045)], [0.24, 0.24, 0.03], metal, { round: 0.012 }));
          }
        }
        // Bolted stud rows down both stiles: the frame reads as a riveted steel assembly
        // rather than four boards around a slab.
        for (const sx of [-1, 1]) {
          for (const [index, y] of [height * 0.34, height * 0.5, height * 0.66].entries()) {
            parts.push(ball(
              `RivetStile${side > 0 ? "F" : "B"}${sx < 0 ? "L" : "R"}${["Low", "Mid", "High"][index]}`,
              [sx * (width / 2 - 0.08), y, side * (thickness / 2 + 0.045)],
              [0.05, 0.05, 0.04],
              metal,
            ));
          }
        }
        for (const x of [-width * 0.43, width * 0.43]) {
          for (const y of [height * 0.14, height * 0.86]) {
            parts.push(ball(`Rivet${side > 0 ? "F" : "B"}${x < 0 ? "L" : "R"}${y < height / 2 ? "Low" : "High"}`, [x, y, side * (thickness / 2 + 0.085)], [0.055, 0.055, 0.04], metal));
          }
        }
      }
    }
    // Hinge straps, not hinge nubs: a plate on the leaf plus the knuckle that turns on the
    // frame is what makes a door read as hung rather than glued shut.
    for (const y of [height * 0.30, height * 0.70]) {
      parts.push(box("HingeStrap", [-width / 2 + 0.10, y, thickness / 2 + 0.040], [0.22, 0.060, 0.030], metal, { round: 0.008 }));
      parts.push(box("Hinge", [-width / 2 - 0.055, y, thickness / 2 + 0.038], [0.11, 0.075, 0.045], metal, { round: 0.008 }));
      parts.push(limb("HingeKnuckle", [-width / 2 - 0.085, y - 0.05, thickness / 2 + 0.038], [-width / 2 - 0.085, y + 0.05, thickness / 2 + 0.038], 0.026, metal));
    }
    parts.push(box("LockPlate", [width * 0.33, height * 0.48, thickness / 2 + 0.038], [0.12, 0.15, 0.035], metal, { round: 0.01 }));
    parts.push(box("Keyhole", [width * 0.33, height * 0.47, thickness / 2 + 0.059], [0.035, 0.075, 0.018], solid([30, 27, 25]), { round: 0.008 }));
    // Lever handle: rosette, spindle, bar and grip. A ball on a stick read as a marble; the
    // lever is the fitting a metal or a panelled door actually carries, and its horizontal
    // silhouette tells the viewer which face opens.
    parts.push(limb("HandleRosette", [width * 0.33, height * 0.48, thickness / 2 + 0.02], [width * 0.33, height * 0.48, thickness / 2 + 0.055], 0.052, metal));
    parts.push(limb("HandleSpindle", [width * 0.33, height * 0.48, thickness / 2 + 0.05], [width * 0.33, height * 0.48, thickness / 2 + 0.088], 0.022, metal));
    parts.push(box("HandleLever", [width * 0.33 - 0.075, height * 0.48, thickness / 2 + 0.092], [0.20, 0.030, 0.034], metal, { round: 0.012 }));
    parts.push(box("HandleGrip", [width * 0.33 - 0.165, height * 0.465, thickness / 2 + 0.092], [0.055, 0.055, 0.038], metal, { round: 0.016 }));
    return metalDoor
      ? surfacesFor(parts, [[/Hinge|LockPlate|Keyhole|Handle/, "metal"], [/.*/, "metal"]])
      : surfacesFor(parts, [[/Hinge|LockPlate|Keyhole|Handle/, "metal"], [/.*/, "wood"]]);
  }
  if (/lamp/.test(lower)) {
    return [
      box("Base", [0, 0.03, 0], [0.20, 0.06, 0.20], metalTone(look.metal), { round: 0.02 }),
      limb("Pole", [0, 0.06, 0], [0, 0.46, 0], 0.018, metalTone(look.metal)),
      cone("Shade", [0, 0.54, 0], 0.16, 0.16, solid(look.glowing ? look.glow : [226, 206, 160])),
      ball("Bulb", [0, 0.47, 0], [0.035, 0.035, 0.035], solid([255, 240, 190])),
    ];
  }
  if (/table|desk/.test(lower)) {
    const parts: Shape[] = [box("Top", [0, 0.46, 0], [0.52, 0.06, 0.36], woodTone, { round: 0.015 })];
    for (const x of [-0.21, 0.21]) {
      for (const z of [-0.13, 0.13]) {
        parts.push(box(`Leg${x < 0 ? "L" : "R"}${z < 0 ? "B" : "F"}`, [x, 0.23, z], [0.055, 0.46, 0.055], woodTone));
      }
    }
    // Aprons tie the legs to the top. Four legs under a slab read as a bench; the rails are
    // what make the silhouette a table, and they catch a shadow line under the top.
    for (const z of [-0.115, 0.115]) {
      parts.push(box(`Apron${z > 0 ? "F" : "B"}`, [0, 0.395, z], [0.42, 0.085, 0.028], woodTone, { round: 0.006 }));
    }
    for (const x of [-0.185, 0.185]) {
      parts.push(box(`Apron${x < 0 ? "L" : "R"}`, [x, 0.395, 0], [0.028, 0.085, 0.23], woodTone, { round: 0.006 }));
    }
    return parts;
  }
  // A cabinet is a case with doors, not a shipping crate. The family table used to send it to
  // the crate recipe, which is why asking for a cabinet produced the default box.
  if (/cabinet|dresser|wardrobe|cupboard|sideboard|drawer/.test(lower)) {
    const wardrobe = /wardrobe/.test(lower);
    const sideboard = /sideboard/.test(lower);
    const width = sideboard ? 1.08 : 0.92;
    const height = wardrobe ? 1.34 : sideboard ? 0.82 : 1.02;
    const depth = sideboard ? 0.44 : 0.50;
    const caseTone = solid(scaleRgb(look.wood, 0.93));
    const doorTone = solid(scaleRgb(look.wood, 0.86));
    const insetTone = solid(scaleRgb(look.wood, 0.78));
    const metal = metalTone(look.metal);
    const front = depth / 2 + 0.018;
    const parts: Shape[] = [
      box("Body", [0, height / 2 + 0.08, 0], [width, height, depth], caseTone, { round: 0.012 }),
      box("Top", [0, height + 0.115, 0], [width + 0.08, 0.045, depth + 0.06], caseTone, { round: 0.008 }),
      box("Plinth", [0, 0.055, 0], [width + 0.04, 0.09, depth + 0.03], caseTone, { round: 0.008 }),
    ];
    if (/dresser|drawer/.test(lower)) {
      for (let row = 0; row < 3; row += 1) {
        const y = 0.20 + row * (height * 0.24);
        parts.push(box(`Drawer${row + 1}`, [0, y, front], [width * 0.84, height * 0.20, 0.035], doorTone, { round: 0.006 }));
        parts.push(box(`DrawerInset${row + 1}`, [0, y, front + 0.022], [width * 0.70, height * 0.14, 0.012], insetTone, { round: 0.004 }));
        parts.push(box(`Handle${row + 1}`, [0, y, front + 0.055], [0.18, 0.026, 0.022], metal, { round: 0.008 }));
      }
    } else {
      for (const side of [-1, 1]) {
        const x = side * width * 0.225;
        parts.push(box(`Door${side < 0 ? "L" : "R"}`, [x, height * 0.52, front], [width * 0.415, height * 0.82, 0.035], doorTone, { round: 0.006 }));
        parts.push(box(`DoorPanel${side < 0 ? "L" : "R"}`, [x, height * 0.52, front + 0.022], [width * 0.30, height * 0.62, 0.012], insetTone, { round: 0.004 }));
        parts.push(box(`Knob${side < 0 ? "L" : "R"}`, [side * width * 0.035, height * 0.53, front + 0.055], [0.028, 0.10, 0.024], metal, { round: 0.008 }));
      }
    }
    for (const x of [-width * 0.40, width * 0.40]) {
      for (const z of [-depth * 0.34, depth * 0.34]) {
        parts.push(box(`Foot${x < 0 ? "L" : "R"}${z < 0 ? "B" : "F"}`, [x, 0.035, z], [0.055, 0.07, 0.055], caseTone, { round: 0.006 }));
      }
    }
    return surfacesFor(parts, [[/Knob|Handle/, "metal"], [/./, "wood"]]);
  }
  // A shelf is open boards, not a chest. It was caught by the container branch below and built
  // as a lidded box.
  if (/shelf|bookcase|bookshelf/.test(lower)) {
    const width = 0.94;
    const height = 1.12;
    const depth = 0.34;
    const parts: Shape[] = [
      box("SideL", [-width / 2, height / 2, 0], [0.055, height, depth], woodTone, { round: 0.006 }),
      box("SideR", [width / 2, height / 2, 0], [0.055, height, depth], woodTone, { round: 0.006 }),
      box("Back", [0, height / 2, -depth / 2 + 0.018], [width, height, 0.03], solid(scaleRgb(look.wood, 0.78)), { round: 0.004 }),
    ];
    for (const y of [0.06, 0.32, 0.58, 0.84, 1.08]) {
      parts.push(box(`Shelf${parts.length}`, [0, y, 0], [width - 0.10, 0.04, depth - 0.03], woodTone, { round: 0.004 }));
    }
    // An empty case is a cabinet. Prompts that ask for books get them: four bays of upright
    // volumes of varied height and muted colour, plus one flat stack, so the silhouette breaks
    // into rows instead of reading as a ladder of bare boards.
    if (/book/.test(lower)) {
      const spines: Rgb[] = [
        [122, 58, 52], [60, 84, 66], [58, 66, 96], [150, 120, 70],
        [92, 70, 52], [104, 52, 60], [70, 92, 86], [138, 132, 112],
      ];
      const bays = [0.08, 0.34, 0.60, 0.86];
      for (const [row, base] of bays.entries()) {
        let x = -0.37;
        let index = 0;
        while (x < 0.33) {
          const thickness = 0.045 + ((row * 7 + index * 13) % 5) * 0.008;
          const tall = 0.15 + ((row * 5 + index * 11) % 4) * 0.022;
          const tone = spines[(row * 3 + index) % spines.length];
          parts.push(box(
            `Book${row}_${index}`,
            [x + thickness / 2, base + 0.02 + tall / 2, -0.035],
            [thickness, tall, 0.17],
            solid(tone),
            { round: 0.003 },
          ));
          x += thickness + 0.012;
          index += 1;
        }
        if (row % 2 === 0) {
          parts.push(box(`BookStack${row}`, [0.10, base + 0.045, 0.02], [0.22, 0.035, 0.14], solid(spines[(row + 3) % spines.length]), { round: 0.003 }));
          parts.push(box(`BookStackTop${row}`, [0.10, base + 0.073, 0.02], [0.19, 0.025, 0.12], solid(spines[(row + 5) % spines.length]), { round: 0.003 }));
        }
      }
      return surfacesFor(parts, [[/Book/, "plain"], [/./, "wood"]]);
    }
    return parts;
  }
  // A bench is a seat without a ladder back; the chair recipe below put one on it.
  if (/bench|stool/.test(lower)) {
    const stool = /stool/.test(lower);
    const width = stool ? 0.52 : 1.0;
    const depth = stool ? 0.46 : 0.36;
    const seatY = stool ? 0.44 : 0.42;
    const parts: Shape[] = [box("Seat", [0, seatY, 0], [width, 0.06, depth], woodTone, { round: 0.012 })];
    for (const x of [-width * 0.38, width * 0.38]) {
      for (const z of [-depth * 0.34, depth * 0.34]) {
        parts.push(box(`Leg${x < 0 ? "L" : "R"}${z < 0 ? "B" : "F"}`, [x, seatY / 2, z], [0.05, seatY, 0.05], woodTone, { round: 0.004 }));
      }
    }
    if (!stool) parts.push(box("Stretcher", [0, seatY * 0.42, 0], [width * 0.72, 0.04, 0.04], woodTone));
    return parts;
  }
  if (/bed/.test(lower)) {
    const width = 1.0;
    const length = 1.3;
    const frameY = 0.18;
    const parts: Shape[] = [
      box("Frame", [0, frameY, 0], [width, 0.10, length], woodTone, { round: 0.01 }),
      box("Mattress", [0, frameY + 0.10, 0.03], [width * 0.94, 0.14, length * 0.88], solid([232, 226, 214]), { round: 0.03 }),
      box("Headboard", [0, 0.56, -length / 2 + 0.04], [width, 0.72, 0.07], woodTone, { round: 0.02 }),
      box("Footboard", [0, 0.36, length / 2 - 0.04], [width, 0.36, 0.06], woodTone, { round: 0.015 }),
      box("Blanket", [0, frameY + 0.20, 0.20], [width * 0.92, 0.05, length * 0.40], solid([126, 62, 58]), { round: 0.02 }),
    ];
    for (const side of [-1, 1]) {
      parts.push(box(`Pillow${side < 0 ? "L" : "R"}`, [side * width * 0.24, frameY + 0.22, -length * 0.30], [width * 0.34, 0.10, length * 0.17], solid([242, 238, 228]), { round: 0.05 }));
    }
    for (const x of [-width * 0.44, width * 0.44]) {
      for (const z of [-length * 0.44, length * 0.44]) {
        parts.push(box(`Leg${x < 0 ? "L" : "R"}${z < 0 ? "B" : "F"}`, [x, 0.06, z], [0.06, 0.12, 0.06], woodTone));
      }
    }
    return parts;
  }
  if (/sofa|couch/.test(lower)) {
    const width = 1.12;
    const depth = 0.48;
    const parts: Shape[] = [
      box("Base", [0, 0.24, 0], [width, 0.20, depth], woodTone, { round: 0.02 }),
      box("Back", [0, 0.48, -depth / 2 + 0.07], [width, 0.50, 0.14], woodTone, { round: 0.02 }),
      box("Seat", [0, 0.36, 0.03], [width * 0.82, 0.12, depth * 0.68], solid(scaleRgb(look.wood, 1.08)), { round: 0.03 }),
    ];
    for (const side of [-1, 1]) {
      parts.push(box(`Arm${side < 0 ? "L" : "R"}`, [side * width * 0.46, 0.38, 0], [0.12, 0.34, depth], woodTone, { round: 0.02 }));
      parts.push(box(`Cushion${side < 0 ? "L" : "R"}`, [side * width * 0.22, 0.43, 0.02], [width * 0.36, 0.09, depth * 0.62], solid(scaleRgb(look.wood, 1.12)), { round: 0.035 }));
      parts.push(box(`Foot${side < 0 ? "L" : "R"}`, [side * width * 0.40, 0.06, 0], [0.06, 0.12, 0.06], metalTone(look.metal)));
    }
    return parts;
  }
  if (/throne/.test(lower)) {
    const width = 0.62;
    const depth = 0.52;
    const gold = metalTone(look.metal);
    const parts: Shape[] = [
      box("Seat", [0, 0.42, 0], [width, 0.08, depth], woodTone, { round: 0.015 }),
      box("Back", [0, 0.78, -depth / 2 + 0.06], [width, 0.76, 0.09], woodTone, { round: 0.02 }),
      box("Crest", [0, 1.18, -depth / 2 + 0.06], [width * 1.06, 0.08, 0.11], gold, { round: 0.02 }),
      box("SeatTrim", [0, 0.365, 0], [width * 1.03, 0.035, depth * 1.03], gold, { round: 0.01 }),
    ];
    for (const side of [-1, 1]) {
      parts.push(box(`Arm${side < 0 ? "L" : "R"}`, [side * width * 0.48, 0.55, 0], [0.07, 0.20, depth], woodTone, { round: 0.015 }));
      parts.push(box(`Leg${side < 0 ? "L" : "R"}`, [side * width * 0.40, 0.18, 0], [0.07, 0.36, 0.07], woodTone));
    }
    return surfacesFor(parts, [[/Crest|Trim/, "metal"], [/./, "wood"]]);
  }
  if (/fence|railing/.test(lower)) {
    const width = 1.1;
    const parts: Shape[] = [];
    for (const side of [-1, 1]) parts.push(box(`Post${side < 0 ? "L" : "R"}`, [side * width * 0.5, 0.44, 0], [0.07, 0.88, 0.07], woodTone));
    for (const y of [0.20, 0.50, 0.78]) parts.push(box(`Rail${Math.round(y * 100)}`, [0, y, 0], [width, 0.06, 0.045], woodTone));
    for (let i = -4; i <= 4; i += 1) {
      parts.push(box(`Picket${i + 5}`, [i * width * 0.10, 0.36, 0.035], [0.045, 0.60, 0.03], woodTone, { round: 0.004 }));
    }
    return parts;
  }
  if (/sign|signpost|billboard/.test(lower)) {
    const parts: Shape[] = [
      box("Post", [0, 0.36, 0], [0.06, 0.72, 0.06], woodTone),
      box("Board", [0, 0.68, 0], [0.72, 0.38, 0.055], solid(scaleRgb(look.wood, 1.12)), { round: 0.015 }),
      box("LineA", [0, 0.74, 0.035], [0.48, 0.035, 0.012], solid([56, 48, 40]), { round: 0.004 }),
      box("LineB", [0, 0.64, 0.035], [0.36, 0.035, 0.012], solid([56, 48, 40]), { round: 0.004 }),
    ];
    return parts;
  }
  if (/barrel|keg/.test(lower)) {
    // A real barrel is a turned form: flat ends, a bulged middle. The old body was an ellipsoid
    // whose ends tapered to a point while a separate disc floated above it, and its three hoops
    // were solid ellipsoids of one radius, so the lower and upper bands stood off the staves as
    // plates. The profile below gives the staves a bulge, the lids a flat seat, and each hoop the
    // radius the body actually has at that height.
    const height = 0.88;
    const base = 0.225;
    const bulge = 0.315;
    const radiusAt = (t: number): number => base + (bulge - base) * Math.sin(Math.PI * clamp01(t));
    const stave = solid(scaleRgb(look.wood, 0.92));
    const lidTone = solid(scaleRgb(look.wood, 0.8));
    const hoop = metalTone(look.metal);
    const centre = height / 2 + 0.02;
    const parts: Shape[] = [
      lathe("Body", [0, centre, 0], height, bulge, radiusAt, stave),
      // The lids and hoops are at least one brick tall: a thinner plate disappears in a block
      // build, where a 24-cube barrel gives each brick only ~0.04 of the model's height.
      cylinder("LidTop", [0, height + 0.038, 0], radiusAt(1) * 0.94, 0.048, lidTone),
      cylinder("LidBottom", [0, 0.05, 0], radiusAt(0) * 0.94, 0.048, lidTone),
    ];
    for (const [index, t] of [0.16, 0.5, 0.84].entries()) {
      parts.push(band(`Hoop${index + 1}`, [0, 0.02 + height * t, 0], radiusAt(t) + 0.006, 0.03, hoop));
    }
    return surfacesFor(parts, [[/Hoop/, "metal"], [/./, "wood"]]);
  }
  if (/crate|box/.test(lower)) {
    const width = 0.82;
    const height = 0.72;
    const depth = 0.82;
    const batten = solid(scaleRgb(look.wood, 0.82));
    const parts: Shape[] = [
      box("Body", [0, height / 2 + 0.03, 0], [width, height, depth], woodTone, { round: 0.012 }),
      box("Lid", [0, height + 0.07, 0], [width + 0.05, 0.05, depth + 0.05], solid(scaleRgb(look.wood, 1.10)), { round: 0.008 }),
    ];
    // A crate is a box braced with battens: proud corner posts and two rails per face. Without
    // them the render was a plain cube with wood grain, which reads as a blank block rather than
    // a shipping crate.
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(box(
          `Post${sx < 0 ? "L" : "R"}${sz < 0 ? "B" : "F"}`,
          [sx * width / 2, height / 2 + 0.03, sz * depth / 2],
          [0.075, height + 0.01, 0.075],
          batten,
          { round: 0.006 },
        ));
      }
    }
    for (const y of [height * 0.24, height * 0.76]) {
      parts.push(box(`RailFront${Math.round(y * 100)}`, [0, y + 0.03, depth / 2 + 0.012], [width + 0.02, 0.075, 0.028], batten, { round: 0.005 }));
      parts.push(box(`RailBack${Math.round(y * 100)}`, [0, y + 0.03, -depth / 2 - 0.012], [width + 0.02, 0.075, 0.028], batten, { round: 0.005 }));
      parts.push(box(`RailL${Math.round(y * 100)}`, [-width / 2 - 0.012, y + 0.03, 0], [0.028, 0.075, depth + 0.02], batten, { round: 0.005 }));
      parts.push(box(`RailR${Math.round(y * 100)}`, [width / 2 + 0.012, y + 0.03, 0], [0.028, 0.075, depth + 0.02], batten, { round: 0.005 }));
    }
    // One diagonal brace per face, the way a flat-pack crate is braced.
    parts.push(box("BraceFront", [0, height / 2 + 0.03, depth / 2 + 0.014], [0.055, height * 0.86, 0.022], batten, { rot: [0, 0, 0.66], round: 0.004 }));
    parts.push(box("BraceSide", [width / 2 + 0.014, height / 2 + 0.03, 0], [0.022, height * 0.86, 0.055], batten, { rot: [0.66, 0, 0], round: 0.004 }));
    for (const x of [-width * 0.42, width * 0.42]) {
      for (const z of [-depth * 0.38, depth * 0.38]) {
        parts.push(box(`Foot${x < 0 ? "L" : "R"}${z < 0 ? "B" : "F"}`, [x, 0.035, z], [0.07, 0.07, 0.07], solid(scaleRgb(look.wood, 0.78))));
      }
    }
    return surfacesFor(parts, [[/Post|Rail|Brace/, "wood"], [/./, "wood"]]);
  }
  if (/chest/.test(lower)) {
    // A treasure chest reads from a domed lid, a band around the seam, corner straps that continue
    // over the lid, a hasp and feet. The old flat lid was a box on a box: from three-quarters it
    // looked like a filing cabinet, and the thin straps sank into the body at coarse grids.
    const metal = metalTone(look.metal);
    const lidTone = solid(scaleRgb(look.wood, 1.12));
    const parts: Shape[] = [
      box("Body", [0, 0.19, 0], [0.40, 0.34, 0.30], woodTone, { round: 0.02 }),
      box("LidBase", [0, 0.378, 0], [0.42, 0.05, 0.32], lidTone, { round: 0.015 }),
      ball("LidDome", [0, 0.395, 0], [0.21, 0.10, 0.16], lidTone),
      box("LidRim", [0, 0.353, 0], [0.43, 0.032, 0.33], metal, { round: 0.008 }),
      box("Lock", [0, 0.36, 0.175], [0.09, 0.10, 0.032], metal, { round: 0.008 }),
      box("Keyhole", [0, 0.353, 0.193], [0.022, 0.04, 0.012], solid([28, 26, 30])),
    ];
    for (const x of [-0.195, 0.195]) {
      const side = x < 0 ? "L" : "R";
      parts.push(box(`Trim${side}`, [x, 0.19, 0.152], [0.045, 0.34, 0.035], metal));
      parts.push(box(`TrimTop${side}`, [x, 0.385, 0], [0.045, 0.045, 0.34], metal, { round: 0.008 }));
      parts.push(box(`TrimCrown${side}`, [x, 0.432, 0], [0.045, 0.03, 0.30], metal, { round: 0.008 }));
      parts.push(box(`Hinge${side}`, [x * 0.72, 0.36, -0.155], [0.075, 0.045, 0.025], metal));
      parts.push(box(`FootFront${side}`, [x * 0.72, 0.025, 0.115], [0.06, 0.05, 0.05], metal));
      parts.push(box(`FootBack${side}`, [x * 0.72, 0.025, -0.115], [0.06, 0.05, 0.05], metal));
    }
    return surfacesFor(parts, [[/Trim|Lock|Keyhole|Hinge|Foot|LidRim/, "brushedMetal"], [/./, "wood"]]);
  }
  // An anvil: a waisted iron block with a flat face and a horn. This had no plan at all, so the
  // trained field answered "an iron anvil" with a melted lump.
  if (/anvil/.test(lower)) {
    const iron = metalTone(look.metal);
    const dark = metalTone(scaleRgb(look.metal, 0.78));
    return surfacesFor([
      box("Base", [0, 0.05, 0], [0.36, 0.10, 0.24], dark, { round: 0.01 }),
      box("Step", [0, 0.115, 0], [0.24, 0.06, 0.18], dark, { round: 0.008 }),
      box("Waist", [0, 0.235, 0], [0.15, 0.18, 0.13], iron, { round: 0.01 }),
      box("Body", [0, 0.385, 0], [0.40, 0.13, 0.21], iron, { round: 0.015 }),
      box("Face", [0, 0.46, 0], [0.42, 0.03, 0.23], solid(scaleRgb(look.metal, 1.15)), { round: 0.006 }),
      cone("Horn", [0.27, 0.40, 0], 0.085, 0.24, iron, [0, 0, -Math.PI / 2]),
      box("Heel", [-0.24, 0.40, 0], [0.12, 0.10, 0.18], iron, { rot: [0, 0, -0.15], round: 0.006 }),
      box("Hardy", [0.03, 0.478, 0], [0.04, 0.04, 0.04], dark),
    ], [[/./, "metal"]]);
  }
  // Chair only. Every other furniture noun above has its own construction; an unlisted noun
  // returns no plan instead of silently becoming a chair (or a crate).
  if (!/chair/.test(lower)) return [];
  // A ladder-back chair: two stiles and three slats leave real gaps, so the back reads as
  // joinery instead of a solid plate. Stretchers tie the legs together, which is most of the
  // difference between a chair and four posts holding a board.
  const parts: Shape[] = [
    box("Seat", [0, 0.28, 0], [0.36, 0.05, 0.34], woodTone, { round: 0.015 }),
    box("BackPostL", [-0.155, 0.45, -0.145], [0.035, 0.34, 0.05], woodTone, { round: 0.012 }),
    box("BackPostR", [0.155, 0.45, -0.145], [0.035, 0.34, 0.05], woodTone, { round: 0.012 }),
  ];
  for (const y of [0.35, 0.44, 0.53]) {
    parts.push(box("BackSlat", [0, y, -0.145], [0.30, 0.045, 0.045], woodTone, { round: 0.01 }));
  }
  for (const x of [-0.14, 0.14]) {
    for (const z of [-0.13, 0.13]) {
      parts.push(box(`Leg${x < 0 ? "L" : "R"}${z < 0 ? "B" : "F"}`, [x, 0.13, z], [0.05, 0.26, 0.05], woodTone));
    }
    parts.push(box(`Stretcher${x < 0 ? "L" : "R"}`, [x, 0.10, 0], [0.028, 0.035, 0.28], woodTone));
  }
  parts.push(box("StretcherBack", [0, 0.10, -0.13], [0.28, 0.035, 0.028], woodTone));
  parts.push(box("StretcherFront", [0, 0.10, 0.13], [0.28, 0.035, 0.028], woodTone));
  // The apron is the rail frame that ties the four legs into a seat. Without it the legs read as
  // four posts under a slab; with it the chair has the torsion frame a joiner would actually
  // build. The top rail closes the stiles and gives the ladder-back a finished crown.
  parts.push(
    box("ApronFront", [0, 0.2375, 0.118], [0.28, 0.035, 0.022], woodTone, { round: 0.004 }),
    box("ApronBack", [0, 0.2375, -0.118], [0.28, 0.035, 0.022], woodTone, { round: 0.004 }),
    box("ApronL", [-0.118, 0.2375, 0], [0.022, 0.035, 0.23], woodTone, { round: 0.004 }),
    box("ApronR", [0.118, 0.2375, 0], [0.022, 0.035, 0.23], woodTone, { round: 0.004 }),
    box("BackTopRail", [0, 0.607, -0.145], [0.30, 0.035, 0.038], woodTone, { round: 0.006 }),
  );
  return surfacesFor(parts, [[/.*/, "wood"]]);
};

/**
 * Frames are a structural family: they are mostly an opening. A distance-field mesh can round
 * that opening into a ring, so the recognised plan owns the four rails and the empty aperture.
 * The recipe is shared by window, door, picture and mirror frames; only the proportions differ.
 */
const frame: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  const window = /window/.test(lower);
  const door = /door/.test(lower);
  const width = door ? 0.94 : 1.0;
  const height = window ? 1.44 : door ? 2.02 : 0.78;
  const rail = window ? 0.10 : door ? 0.12 : 0.08;
  const depth = window ? 0.10 : door ? 0.14 : 0.07;
  const tone = solid(scaleRgb(look.wood, 0.92));
  // Full extents, not half-extents. The stiles run the full height and the rails the full width,
  // so the four corners overlap into one watertight rectangle and the centre stays empty.
  const parts: Shape[] = [
    box("StileL", [-(width - rail) / 2, height / 2, 0], [rail, height, depth], tone, { round: 0.004 }),
    box("StileR", [(width - rail) / 2, height / 2, 0], [rail, height, depth], tone, { round: 0.004 }),
    box("RailTop", [0, height - rail / 2, 0], [width, rail, depth], tone, { round: 0.004 }),
    box("RailBottom", [0, rail / 2, 0], [width, rail, depth], tone, { round: 0.004 }),
  ];
  return surfacesFor(parts, [[/.*/, "wood"]]);
};


const crate: Recipe = ({ look, subject }) => {
  const lower = subject.toLowerCase();
  if (/torch|lantern|candle/.test(lower)) {
    return surfacesFor([
      box("Post", [0, 0.30, 0], [0.055, 0.60, 0.055], solid(look.wood), { round: 0.01 }),
      box("Grip", [0, 0.16, 0], [0.075, 0.14, 0.075], solid(scaleRgb(look.wood, 0.7))),
      box("Cup", [0, 0.60, 0], [0.11, 0.06, 0.11], metalTone(look.metal)),
      ball("Flame", [0, 0.70, 0], [0.085, 0.14, 0.085], solid(look.glow)),
      ball("Core", [0, 0.675, 0], [0.055, 0.08, 0.055], solid(mixRgb(look.glow, WHITE, 0.6))),
    ], [[/Post|Grip/, "wood"], [/Cup/, "metal"]]);
  }
  // Cups and bowls read from a rim and a handle, not from a lid: a mug planned as a wooden crate
  // was the worst answer the dictionary could give for one of the most common props.
  // Flat round props are discs, not boxes. Without this the generic object plan answered a coin
  // with a crate, which is the one thing a coin cannot be.
  if (/coin|medal|token|badge|disc\b|record\b/.test(lower)) {
    const face: Rgb = look.hasAccent ? look.accent : look.metal;
    return surfacesFor([
      ball("Disc", [0, 0.055, 0], [0.30, 0.045, 0.30], metalTone(face)),
      ball("Rim", [0, 0.055, 0], [0.312, 0.032, 0.312], solid(scaleRgb(face, 0.82))),
      ball("Face", [0, 0.093, 0], [0.235, 0.018, 0.235], metalTone(mixRgb(face, WHITE, 0.18))),
      box("Device", [0, 0.105, 0], [0.16, 0.012, 0.16], solid(scaleRgb(face, 0.7)), { rot: [0, 0.6, 0], round: 0.006 }),
    ], [[/Disc|Rim|Face|Device/, "metal"]]);
  }
  if (/mug|cup|goblet|chalice|bowl|kettle|teapot|pitcher|cauldron|jar|can\b/.test(lower)) {
    const glaze: Rgb = look.hasAccent ? look.accent : [226, 222, 214];
    const parts: Shape[] = [
      ball("Body", [0, 0.22, 0], [0.20, 0.23, 0.20], solid(glaze)),
      ball("Rim", [0, 0.44, 0], [0.205, 0.028, 0.205], solid(scaleRgb(glaze, 1.08))),
      ball("Foot", [0, 0.035, 0], [0.135, 0.035, 0.135], solid(scaleRgb(glaze, 0.86))),
      ball("Belly", [0, 0.20, 0], [0.208, 0.10, 0.208], solid(mixRgb(glaze, look.secondary, 0.25))),
    ];
    if (/mug|cup|goblet|chalice|teapot|kettle|pitcher|can\b/.test(lower)) {
      parts.push(
        limb("HandleTop", [0.185, 0.36, 0], [0.30, 0.34, 0], 0.034, solid(glaze)),
        limb("HandleBack", [0.30, 0.34, 0], [0.30, 0.14, 0], 0.034, solid(glaze)),
        limb("HandleBottom", [0.30, 0.14, 0], [0.185, 0.13, 0], 0.034, solid(glaze)),
      );
    }
    return surfacesFor(parts, [[/^\.$/, "plain"]]);
  }
  if (/pot|vase|bottle|potion|flask|jug|urn/.test(lower)) {
    return surfacesFor([
      ball("Body", [0, 0.20, 0], [0.17, 0.20, 0.17], solid(look.accent)),
      limb("Neck", [0, 0.34, 0], [0, 0.47, 0], 0.055, solid(scaleRgb(look.accent, 0.9))),
      box("Cork", [0, 0.50, 0], [0.062, 0.055, 0.062], solid(look.wood)),
      box("Label", [0, 0.20, 0], [0.176, 0.06, 0.176], solid(mixRgb(look.accent, WHITE, 0.4))),
    ], [[/Cork/, "wood"], [/Body/, "plain"]]);
  }
  // No default crate. A word that reached this recipe without matching one of its real props
  // returns no plan instead of silently becoming the shipping box that caused this report.
  return [];
};

const RECIPES: Record<Family, Recipe> = {
  humanoid,
  quadruped,
  insect,
  bird,
  fish,
  weapon,
  vehicle,
  boat,
  avatar,
  object,
  vessel,
  food,
  wearable,
  instrument,
  machine,
  building,
  tree,
  rock,
  mushroom,
  furniture,
  frame,
  crate,
};

/* ------------------------------------------------------------------ */
/* Voxelising and extracting clean block faces.                        */
/* ------------------------------------------------------------------ */

const FACE_COLOUR = [0.92, 0.92, 1.0, 0.74, 0.97, 0.95];

type Direction = { normal: V3; corners: V3[] };

/** Corner offsets per face, wound outward; the emitter flips any that come out reversed. */
const DIRECTIONS: Direction[] = [
  { normal: [1, 0, 0], corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { normal: [-1, 0, 0], corners: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
  { normal: [0, 1, 0], corners: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { normal: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { normal: [0, 0, 1], corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { normal: [0, 0, -1], corners: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
];

export function encodeGlb(
  positions: Float32Array,
  normals: Float32Array,
  colours: Float32Array,
  indices: Uint32Array,
  materials?: Uint8Array,
): Buffer {
  const pad4 = (n: number) => (n + 3) & ~3;
  const posBytes = Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength);
  const normBytes = Buffer.from(normals.buffer, normals.byteOffset, normals.byteLength);
  const colBytes = Buffer.from(colours.buffer, colours.byteOffset, colours.byteLength);
  const indexBytes = Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength);
  const matBytes = materials && materials.length === positions.length / 3
    ? Buffer.from(materials.buffer, materials.byteOffset, materials.byteLength)
    : null;
  const binary = Buffer.concat([
    posBytes, Buffer.alloc(pad4(posBytes.length) - posBytes.length),
    normBytes, Buffer.alloc(pad4(normBytes.length) - normBytes.length),
    colBytes, Buffer.alloc(pad4(colBytes.length) - colBytes.length),
    ...(matBytes ? [matBytes, Buffer.alloc(pad4(matBytes.length) - matBytes.length)] : []),
    indexBytes, Buffer.alloc(pad4(indexBytes.length) - indexBytes.length),
  ]);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[i + axis]);
      max[axis] = Math.max(max[axis], positions[i + axis]);
    }
  }
  const document = {
    asset: { version: "2.0", generator: "StudioForge Brick Maker" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "StudioForgeModel" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2, ...(matBytes ? { _MATERIAL: 3 } : {}) }, indices: matBytes ? 4 : 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.05, roughnessFactor: 0.86 }, doubleSided: false }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes.length), byteLength: normBytes.length, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes.length) + pad4(normBytes.length), byteLength: colBytes.length, target: 34962 },
      ...(matBytes ? [{ buffer: 0, byteOffset: pad4(posBytes.length) + pad4(normBytes.length) + pad4(colBytes.length), byteLength: matBytes.length, target: 34962 }] : []),
      { buffer: 0, byteOffset: pad4(posBytes.length) + pad4(normBytes.length) + pad4(colBytes.length) + (matBytes ? pad4(matBytes.length) : 0), byteLength: indexBytes.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: colours.length / 3, type: "VEC3" },
      ...(matBytes ? [{ bufferView: 3, componentType: 5121, count: positions.length / 3, type: "SCALAR" }] : []),
      { bufferView: matBytes ? 4 : 3, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
  };
  const text = JSON.stringify(document);
  const json = Buffer.from(text + " ".repeat((4 - (text.length % 4)) % 4), "utf8");
  const padded = Buffer.concat([binary, Buffer.alloc(pad4(binary.length) - binary.length)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + padded.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(json.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(padded.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, json, binHeader, padded]);
}

const RESOLUTION: Record<MakerDetail, number> = { "Game-ready": 32, Balanced: 44, Detailed: 56 };
const MAX_TRIANGLES = 19_000;

type VoxelBuild = {
  positions: Float32Array;
  normals: Float32Array;
  colours: Float32Array;
  /** Per-vertex surface code, so the bake can keep components on their own material. */
  materials: Uint8Array;
  indices: Uint32Array;
  quads: number;
  resolution: number;
  palette: string[];
  size: { x: number; y: number; z: number };
};

/**
 * Fills a voxel grid from the parts, then emits one quad per exposed face. Occlusion at each
 * corner darkens the seams between blocks, which is what makes a blocky model read as solid
 * instead of as a flat silhouette.
 */
function voxelise(shapes: Shape[], resolution: number): VoxelBuild | null {
  let low: V3 = [Infinity, Infinity, Infinity];
  let high: V3 = [-Infinity, -Infinity, -Infinity];
  for (const shape of shapes) {
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis], shape.min[axis]);
      high[axis] = Math.max(high[axis], shape.max[axis]);
    }
  }
  if (!Number.isFinite(low[0])) return null;
  // One margin voxel so a shape touching the grid edge still gets a closed surface.
  const spans: V3 = [high[0] - low[0], high[1] - low[1], high[2] - low[2]];
  const longest = Math.max(spans[0], spans[1], spans[2], 1e-4);
  const cell = longest / resolution;
  const dims: V3 = [
    Math.max(1, Math.ceil(spans[0] / cell) + 2),
    Math.max(1, Math.ceil(spans[1] / cell) + 2),
    Math.max(1, Math.ceil(spans[2] / cell) + 2),
  ];
  const origin: V3 = [low[0] - cell, low[1] - cell, low[2] - cell];
  const total = dims[0] * dims[1] * dims[2];
  if (total > 1_200_000) return null;

  const owner = new Int16Array(total).fill(-1);
  const index = (i: number, j: number, k: number): number => i + dims[0] * (j + dims[1] * k);
  for (let k = 0; k < dims[2]; k += 1) {
    const z = origin[2] + (k + 0.5) * cell;
    for (let j = 0; j < dims[1]; j += 1) {
      const y = origin[1] + (j + 0.5) * cell;
      for (let i = 0; i < dims[0]; i += 1) {
        const x = origin[0] + (i + 0.5) * cell;
        for (let s = 0; s < shapes.length; s += 1) {
          const shape = shapes[s];
          if (x < shape.min[0] || x > shape.max[0] || y < shape.min[1] || y > shape.max[1] || z < shape.min[2] || z > shape.max[2]) continue;
          // Sample half a cell outside the surface: features thinner than one block (blades,
          // straps, eyes) would otherwise fall between sample points and vanish from the mesh.
          if (shape.sdf([x, y, z]) <= cell * 0.5) {
            owner[index(i, j, k)] = s;
            break;
          }
        }
      }
    }
  }

  const solid = (i: number, j: number, k: number): boolean =>
    i >= 0 && j >= 0 && k >= 0 && i < dims[0] && j < dims[1] && k < dims[2] && owner[index(i, j, k)] >= 0;
  const gridToWorld = (i: number, j: number, k: number): V3 => [origin[0] + i * cell, origin[1] + j * cell, origin[2] + k * cell];

  const positions: number[] = [];
  const normals: number[] = [];
  const colours: number[] = [];
  const materials: number[] = [];
  const indices: number[] = [];
  const palette = new Set<string>();
  let quads = 0;

  /**
   * One merged rectangle of exposed faces. Merging coplanar neighbours is what buys the extra
   * resolution: a flat wall costs one quad instead of thousands, so blocks can get smaller
   * without passing Roblox's triangle limit.
   */
  const emit = (axis: number, sign: number, plane: number, u0: number, v0: number, w: number, h: number, rgb: Rgb, surfaceCode: number) => {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const normal: V3 = [0, 0, 0];
    normal[axis] = sign;
    const shade = FACE_COLOUR[axis * 2 + (sign > 0 ? 0 : 1)];

    // Classic voxel ambient occlusion, sampled at each rectangle corner.
    const corner = (cu: number, cv: number): { point: V3; factor: number } => {
      const p: V3 = [0, 0, 0];
      p[axis] = plane;
      p[u] = u0 + cu * w;
      p[v] = v0 + cv * h;
      const uFace = u0 + (cu ? w - 1 : 0);
      const vFace = v0 + (cv ? h - 1 : 0);
      const su = cu ? 1 : -1;
      const sv = cv ? 1 : -1;
      const at = (du: number, dv: number): boolean => {
        const q: V3 = [0, 0, 0];
        q[axis] = plane + sign;
        q[u] = uFace + du;
        q[v] = vFace + dv;
        return solid(q[0], q[1], q[2]);
      };
      const side1 = at(su, 0);
      const side2 = at(0, sv);
      const cornerSolid = at(su, sv);
      const occlusion = side1 && side2 ? 3 : Number(side1) + Number(side2) + Number(cornerSolid);
      return { point: gridToWorld(p[0], p[1], p[2]), factor: shade * (1 - occlusion * 0.085) };
    };

    const corners = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
    // Winding: flip the quad if its computed normal disagrees with the face normal.
    const a = corners[0].point, b = corners[1].point, c = corners[2].point;
    const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cross: V3 = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const order = cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2] < 0 ? [0, 3, 2, 1] : [0, 1, 2, 3];

    const start = positions.length / 3;
    for (const slot of order) {
      const { point, factor } = corners[slot];
      positions.push(point[0], point[1], point[2]);
      normals.push(normal[0], normal[1], normal[2]);
      colours.push(clamp01((rgb[0] * factor) / 255), clamp01((rgb[1] * factor) / 255), clamp01((rgb[2] * factor) / 255));
      materials.push(surfaceCode);
    }
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
    quads += 1;
  };

  // Greedy meshing: per axis, direction and slice, identical neighbours become one quad.
  for (let axis = 0; axis < 3; axis += 1) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const sign of [1, -1] as const) {
      for (let d = 0; d < dims[axis]; d += 1) {
        const mask: Array<{ shape: Shape; key: string; rgb: Rgb; surfaceCode: number } | null> = new Array(dims[u] * dims[v]).fill(null);
        for (let bv = 0; bv < dims[v]; bv += 1) {
          for (let au = 0; au < dims[u]; au += 1) {
            const p: V3 = [0, 0, 0];
            p[axis] = d;
            p[u] = au;
            p[v] = bv;
            if (!solid(p[0], p[1], p[2])) continue;
            const n: V3 = [p[0], p[1], p[2]];
            n[axis] += sign;
            if (solid(n[0], n[1], n[2])) continue;
            const shape = shapes[owner[index(p[0], p[1], p[2])]];
            const centre = gridToWorld(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5);
            const facing: V3 = [0, 0, 0];
            facing[axis] = sign;
            const rgb = faceColour(shape, centre, facing, 1, cell);
            // Coarse colour buckets let near-identical faces merge without visible banding.
            const key = `${Math.round(rgb[0] / 8)},${Math.round(rgb[1] / 8)},${Math.round(rgb[2] / 8)}`;
            mask[au + dims[u] * bv] = { shape, key, rgb, surfaceCode: surfaceCodeOf(shape.surface) };
            palette.add(key);
          }
        }
        for (let bv = 0; bv < dims[v]; bv += 1) {
          for (let au = 0; au < dims[u];) {
            const here = mask[au + dims[u] * bv];
            if (!here) {
              au += 1;
              continue;
            }
            let w = 1;
            while (au + w < dims[u]) {
              const next = mask[au + w + dims[u] * bv];
              if (!next || next.shape !== here.shape || next.key !== here.key) break;
              w += 1;
            }
            let h = 1;
            grow: while (bv + h < dims[v]) {
              for (let k = 0; k < w; k += 1) {
                const next = mask[au + k + dims[u] * (bv + h)];
                if (!next || next.shape !== here.shape || next.key !== here.key) break grow;
              }
              h += 1;
            }
            emit(axis, sign, d + (sign > 0 ? 1 : 0), au, bv, w, h, here.rgb, here.surfaceCode);
            for (let hh = 0; hh < h; hh += 1) {
              for (let k = 0; k < w; k += 1) mask[au + k + dims[u] * (bv + hh)] = null;
            }
            au += w;
          }
        }
      }
    }
  }
  if (quads === 0) return null;

  // Normalise: largest side is one unit, centred on X/Z, standing on y = 0.
  const posArray = new Float32Array(positions);
  let minP: V3 = [Infinity, Infinity, Infinity];
  let maxP: V3 = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < posArray.length; at += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      minP[axis] = Math.min(minP[axis], posArray[at + axis]);
      maxP[axis] = Math.max(maxP[axis], posArray[at + axis]);
    }
  }
  const span: V3 = [maxP[0] - minP[0], maxP[1] - minP[1], maxP[2] - minP[2]];
  const scale = 1 / Math.max(span[0], span[1], span[2], 1e-6);
  const centreX = (minP[0] + maxP[0]) / 2;
  const centreZ = (minP[2] + maxP[2]) / 2;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  for (let at = 0; at < posArray.length; at += 3) {
    posArray[at] = round((posArray[at] - centreX) * scale);
    posArray[at + 1] = round((posArray[at + 1] - minP[1]) * scale);
    posArray[at + 2] = round((posArray[at + 2] - centreZ) * scale);
  }

  return {
    positions: posArray,
    normals: new Float32Array(normals),
    colours: new Float32Array(colours),
    materials: Uint8Array.from(materials),
    indices: new Uint32Array(indices),
    quads,
    resolution,
    palette: [...palette].slice(0, 8),
    size: {
      x: round(span[0] * scale),
      y: round(span[1] * scale),
      z: round(span[2] * scale),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Public entry point.                                                 */
/* ------------------------------------------------------------------ */

/**
 * Builds a finished model for a prompt. Resolution steps down until the triangle count fits
 * Roblox's budget, so a dense subject loses block detail rather than failing.
 */
export function makeVoxelModel(prompt: string, detail: MakerDetail = "Balanced"): MakerResult {
  const text = prompt.trim();
  if (!text) throw new Error("Describe the 3D model you want to create.");
  if (text.length > 800) throw new Error("Model descriptions must be 800 characters or shorter.");

  // A known word keeps its authored recipe. An unread word goes through the planner, which reads
  // the research description and refuses a generic body when neither source names a structure.
  const look = readLook(text);
  const local = readFamily(text);
  const planned = local.recognised ? null : planShapes(text, detail, { variationSeed: 0 });
  if (!local.recognised && !planned) {
    throw new Error("The maker could not recognise this subject. Add a shape or material detail, or try again when the research lookup is available.");
  }
  const family = (planned?.family ?? local.family) as Family;
  const subject = planned?.subject ?? local.subject;
  const bust = planned?.bust ?? (family === "humanoid" && readsAsBust(text));
  const shapes = planned
    ? planned.shapes
    : refinePromptSurfaces(RECIPES[family]({ look, subject, prompt: text, detail, bust }), text, subject);

  let resolution = RESOLUTION[detail];
  let built: VoxelBuild | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    built = voxelise(shapes, resolution);
    if (built && built.quads * 2 <= MAX_TRIANGLES) break;
    resolution = Math.max(10, Math.round(resolution * 0.82));
  }
  if (!built) throw new Error("The maker could not close a surface for this prompt. Try a simpler object.");
  if (built.quads * 2 > MAX_TRIANGLES) {
    throw new Error("This model is too detailed for Roblox's 20,000 triangle limit. Try Game-ready.");
  }

  // The surface code is the component/material assignment. Dropping it here made every part
  // look up material 0 in the bake, so a door's wood, iron and glass all shared one finish.
  const glb = encodeGlb(built.positions, built.normals, built.colours, built.indices, built.materials);
  const notes: string[] = [];
  if (built.resolution < RESOLUTION[detail]) {
    notes.push(`Built at ${built.resolution} blocks for detail instead of ${RESOLUTION[detail]} to stay inside Roblox's triangle budget.`);
  }
  return {
    glb,
    triangles: built.indices.length / 3,
    quads: built.quads,
    vertices: built.positions.length / 3,
    size: built.size,
    subject: bust ? `${subject} bust` : subject,
    family,
    palette: built.palette,
    resolution: built.resolution,
    parts: shapes.length,
    notes,
  };
}

/* ------------------------------------------------------------------ */
/* Model-authored parts: the same block engine, but an AI picks the    */
/* shapes instead of a keyword table.                                  */
/* ------------------------------------------------------------------ */

export type AiPart = {
  shape: "box" | "ball" | "limb" | "cone";
  name?: string;
  at?: [number, number, number];
  to?: [number, number, number];
  size?: [number, number, number];
  radius?: number;
  height?: number;
  rot?: [number, number, number];
  colour: [number, number, number];
  surface?: Surface;
  /** Rounds the corners of a box, in model units. */
  round?: number;
  /** How the part is painted: flat, lit from above, lighter belly, or dappled. */
  paint?: "solid" | "vertical" | "belly" | "speckle";
};

/** Builds a model from parts a language model wrote, through the normal voxel/paint pipeline. */
export function makeAiPartsModel(parts: AiPart[], detail: MakerDetail = "Balanced", label = "AI model"): MakerResult {
  if (!parts.length) throw new Error("The AI returned no parts.");
  const degrees = (value?: [number, number, number]): [number, number, number] => {
    const rotation = value ?? [0, 0, 0];
    return [(rotation[0] * Math.PI) / 180, (rotation[1] * Math.PI) / 180, (rotation[2] * Math.PI) / 180];
  };
  const shapes = parts.slice(0, 40).map((part, index): Shape => {
    const name = (part.name ?? `Part${index + 1}`).slice(0, 24);
    const colour: Rgb = [clamp01(part.colour[0]) * 255, clamp01(part.colour[1]) * 255, clamp01(part.colour[2]) * 255];
    const paint = part.paint === "vertical"
      ? vertical(scaleRgb(colour, 0.8), scaleRgb(colour, 1.1), 0.12, 0.72)
      : part.paint === "belly"
        ? belly(colour, mixRgb(colour, WHITE, 0.55), 0.18, 0.62)
        : part.paint === "speckle"
          ? speckle(colour, scaleRgb(colour, 1.24), 11, 5)
          : solid(colour);
    const at = part.at ?? [0, 0, 0];
    let shape: Shape;
    switch (part.shape) {
      case "ball": {
        const size = part.size ?? [0.2, 0.2, 0.2];
        shape = ball(name, at, [size[0] / 2, size[1] / 2, size[2] / 2], paint);
        break;
      }
      case "limb":
        shape = limb(name, at, part.to ?? [0, 1, 0], Math.max(0.01, part.radius ?? 0.05), paint);
        break;
      case "cone":
        shape = cone(name, at, Math.max(0.01, part.radius ?? 0.1), Math.max(0.02, part.height ?? 0.2), paint, degrees(part.rot));
        break;
      default:
        shape = box(name, at, part.size ?? [0.2, 0.2, 0.2], paint, { rot: degrees(part.rot), round: Math.max(0, part.round ?? 0) });
    }
    return withSurface(shape, part.surface ?? "plain");
  });

  let resolution = RESOLUTION[detail];
  let built: VoxelBuild | null = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    built = voxelise(shapes, resolution);
    if (built && built.quads * 2 <= MAX_TRIANGLES) break;
    resolution = Math.max(10, Math.round(resolution * 0.82));
  }
  if (!built) throw new Error("The AI's parts could not be closed into a surface. Try again.");
  if (built.quads * 2 > MAX_TRIANGLES) throw new Error("The AI's model went past Roblox's triangle limit. Try again.");

  const notes: string[] = [];
  if (built.resolution < RESOLUTION[detail]) {
    notes.push(`Built at ${built.resolution} blocks instead of ${RESOLUTION[detail]} to stay inside Roblox's triangle budget.`);
  }
  return {
    glb: encodeGlb(built.positions, built.normals, built.colours, built.indices, built.materials),
    triangles: built.indices.length / 3,
    quads: built.quads,
    vertices: built.positions.length / 3,
    size: built.size,
    subject: label,
    family: "ai",
    palette: built.palette,
    resolution: built.resolution,
    parts: shapes.length,
    notes,
  };
}

/* ------------------------------------------------------------------ */
/* Shape plan for the trained field: the same parts, as an occupancy   */
/* volume the neural builder can follow, so a weak prediction cannot   */
/* turn a sword into a ball.                                           */
/* ------------------------------------------------------------------ */

export type PromptPlan = {
  /**
   * Cubic grid of a soft signed-distance field: above 0.5 is inside a part, 0.5 is its surface,
   * and values fall smoothly outside. Surface nets can therefore cut a clean contour at any
   * angle instead of stepping between binary occupied/empty cells.
   */
  size: number;
  values: Float32Array;
  /** Base colour per grid cell, RGB 0..1. Planned parts have deliberate materials. */
  colours?: Float32Array;
  family: string;
  subject: string;
  parts: number;
  /** True when research or the prompt's own structure decided the parts, not a fallback guess. */
  recognised: boolean;
  /** Surface code per grid cell, from the part that owns the cell. */
  materials?: Uint8Array;
  /** 1 where the part under the cell had a colour/material explicitly named by the prompt. */
  authored?: Uint8Array;
  /** Studied facts this plan used, in words, for the result notes. */
  studied?: string[];
};

/** The authored parts for a prompt, with whatever the app studied applied to them. */
export type PlanParts = {
  family: string;
  subject: string;
  recognised: boolean;
  bust: boolean;
  shapes: Shape[];
  /** Studied facts the recipe actually used, in words. */
  studied: string[];
};

/**
 * The parts a modeller would block out for this prompt, before they are voxelised.
 *
 * Kept separate from the field so the anatomy can be inspected and measured on its own — the
 * study benchmark and the build notes both need to know which surface a named part ended up
 * with, which the sampled grid no longer says.
 */
/**
 * Hard-surface subjects are authored assemblies: legs, slats and rails must stay on their own
 * axes. Rotating each part a few degrees per build warps the joinery and is the difference
 * between a chair and a pile of skewed sticks.
 */
function variationModeFor(family: string): "organic" | "rigid" {
  return /^(vehicle|furniture|frame|crate|building|weapon)$/.test(family) ? "rigid" : "organic";
}

function varyShapes(shapes: Shape[], seed: number, mode: "organic" | "rigid" = "organic"): Shape[] {
  if (!Number.isFinite(seed) || seed <= 0 || !shapes.length) return shapes;
  let state = seed >>> 0 || 1;
  const rnd = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const between = (low: number, high: number): number => low + rnd() * (high - low);
  const scaleX = between(0.90, 1.10);
  const scaleY = between(0.90, 1.10);
  const scaleZ = between(0.90, 1.10);
  const tint: Rgb = [between(0.95, 1.05), between(0.95, 1.05), between(0.95, 1.05)];
  // A rigid build varies its finish without changing its hue. Per-channel tinting turned a
  // named neutral black frame into a slightly mauve one, which is not what the prompt asked
  // for; one shared exposure keeps black black, brass brass and red red.
  const rigidShade = between(0.90, 1.10);
  const tinted = (shape: Shape): Shape => ({
    ...shape,
    paint: (point: V3, normal: V3) => {
      const rgb = shape.paint(point, normal);
      const shade = (channel: number): number => mode === "rigid" ? rigidShade : tint[channel];
      return [
        Math.min(255, Math.max(0, rgb[0] * shade(0))),
        Math.min(255, Math.max(0, rgb[1] * shade(1))),
        Math.min(255, Math.max(0, rgb[2] * shade(2))),
      ];
    },
  });
  // A manufactured object changes its measurements, not its construction: one enlargement per
  // axis is applied to every part through the same transform. Different sizes read as a
  // different piece, while table legs, chair slats, door rails and car panels keep their
  // authored lines because nothing is nudged on its own.
  if (mode === "rigid") {
    const midX = (Math.min(...shapes.map((shape) => shape.min[0])) + Math.max(...shapes.map((shape) => shape.max[0]))) / 2;
    const midY = (Math.min(...shapes.map((shape) => shape.min[1])) + Math.max(...shapes.map((shape) => shape.max[1]))) / 2;
    const midZ = (Math.min(...shapes.map((shape) => shape.min[2])) + Math.max(...shapes.map((shape) => shape.max[2]))) / 2;
    const growX = between(0.88, 1.12);
    const growY = between(0.88, 1.12);
    const growZ = between(0.88, 1.12);
    return shapes.map((shape) => scaleShape(
      scaleShape(scaleShape(tinted(shape), growX, "x", midX), growY, "y", midY), growZ, "z", midZ));
  }
  // Organic builds still get a gentle whole-body warp, but each part keeps its own orientation.
  // The old per-part yaw rotated eyes, hands and feet independently, which made faces look
  // crooked and joints shear even when the overall silhouette was fine.
  const amplitude = between(0.007, 0.020);
  const flowA = between(1.4, 5.2);
  const flowB = between(1.3, 4.6);
  const phaseA = between(0, Math.PI * 2);
  const phaseB = between(0, Math.PI * 2);
  return shapes.map((shape) => {
    const centre: V3 = [
      (shape.min[0] + shape.max[0]) / 2,
      (shape.min[1] + shape.max[1]) / 2,
      (shape.min[2] + shape.max[2]) / 2,
    ];
    const span = Math.max(
      shape.max[0] - shape.min[0],
      shape.max[1] - shape.min[1],
      shape.max[2] - shape.min[2],
      0.01,
    );
    const sdf = (point: V3): number => {
      const wx = amplitude * Math.sin(point[1] * flowA + phaseA);
      const wy = amplitude * (0.5 + 0.5 * Math.sin(point[2] * flowB + phaseB));
      const wz = amplitude * Math.cos(point[1] * flowA + phaseB);
      const dx = point[0] / scaleX - wx - centre[0];
      const dy = point[1] / scaleY - wy - centre[1];
      const dz = point[2] / scaleZ - wz - centre[2];
      const local: V3 = [centre[0] + dx, centre[1] + dy, centre[2] + dz];
      return shape.sdf(local) * Math.min(scaleX, scaleY, scaleZ);
    };
    const expand = amplitude * 2.5 + span * 0.04;
    return {
      ...shape,
      sdf,
      min: [shape.min[0] * scaleX - expand, Math.max(0, shape.min[1] * scaleY - expand), shape.min[2] * scaleZ - expand],
      max: [shape.max[0] * scaleX + expand, shape.max[1] * scaleY + expand, shape.max[2] * scaleZ + expand],
      paint: tinted(shape).paint,
    };
  });
}

export function planShapes(
  prompt: string,
  detail: MakerDetail = "Balanced",
  options: { study?: StudyApplication; description?: string; variationSeed?: number } = {},
): PlanParts | null {
  const text = prompt.trim();
  if (!text) return null;
  try {
    // The prompt's own head noun decides the subject first. Research is for a noun the word
    // tables do not know; a researched page can otherwise rename an obvious object ("Golden
    // Sword" is a racehorse on Wikipedia) and turn a sword into a quadruped. Known archetypes
    // keep their authored recipe and still receive the study's material/anatomy facts below.
    const known = resolveWorldKnowledge(text);
    const knownText = [known?.identity ?? "", ...(known?.build ?? []), ...(known?.look ?? [])].join(" ");
    const knowledge = [options.description ?? "", options.study?.study.extract ?? "", known?.identity ?? "", ...(known?.look ?? [])].join(" ");
    const design = designFor(options.variationSeed ?? 0);
    const look = readLook(text, knowledge, design);
    const wordFamily = readFamily(
      text,
      options.description ? classifyDescription(options.description) : null,
      options.description ?? "",
    );
    if (options.study && !wordFamily.recognised) {
      const researched = planResearchShapes(text, options.study, knownText, design);
      if (researched) {
        // Research supplies the structure and its material facts first. The prompt is the
        // authority after that: a researched "wooden door" must not turn a requested metal door
        // back to wood, and a later "wooden frame" must still own only the frame.
        const studiedShapes = applyStudyToShapes(membraneParts(researched.shapes), options.study);
        let shapes = varyShapes(studiedShapes.shapes, options.variationSeed ?? 0, variationModeFor(researched.family));
        shapes = refinePromptSurfaces(shapes, text, researched.subject);
        return {
          family: researched.family,
          subject: researched.subject,
          recognised: true,
          bust: researched.bust,
          shapes,
          studied: studiedShapes.applied,
        };
      }
    }
    // Without a lookup, a prompt whose own head noun or curated knowledge gives a structure is
    // still built from that structure. This is what keeps a door a panel and a house a building
    // offline, instead of dropping both into a family recipe's default chair.
    //
    // An explicit humanoid request is different: the authored humanoid recipe is the whole point,
    // and the research fallback would route it to the much simpler generic biped builder. Keeping
    // it out of research is what makes a knight, a dragon, a pizza or a chair convert with the
    // same full anatomy instead of losing the head, hands, hips and knees on the way.
    // A recognised head noun already has a deliberately authored recipe. Running the generic
    // research decomposer first replaced that recipe with a box approximation: a house became a
    // flat-roofed slab instead of the gable, chimney and recessed door below. Research is the
    // fallback for subjects the word tables do not know, not a second opinion on known ones.
    if (!options.study && !wordFamily.recognised && !asksForHumanoid(text)
      && wordFamily.family !== "humanoid"
      && wordFamily.family !== "quadruped"
      && wordFamily.family !== "vehicle") {
      const fallback = planResearchShapes(text, {
        study: {
          query: text,
          title: text,
          extract: [options.description ?? "", knownText].join(" ").trim(),
          materials: [],
          scales: [],
          colours: [],
          source: "Wikipedia",
          studiedAt: 0,
        },
        lesson: { runs: 0, strength: STARTING_STRENGTH, bestScore: 0, updatedAt: 0 },
      }, knownText, design);
      if (fallback && (fallback.family !== "object" || knownText.trim())) {
        let shapes = varyShapes(membraneParts(fallback.shapes), options.variationSeed ?? 0, variationModeFor(fallback.family));
        shapes = refinePromptSurfaces(shapes, text, fallback.subject);
        return {
          family: fallback.family,
          subject: fallback.subject,
          recognised: true,
          bust: fallback.bust,
          shapes,
          studied: [],
        };
      }
    }
    // A subject the word lists do not name can still be classified from what the reference says
    // it is; the caller passes that description in. The same reading was taken before research
    // so a recognized prompt can keep its recipe.
    const { family, subject, recognised } = wordFamily;
    // An unread noun gets no plan. Answering it with the generic object (a base and a body) is
    // the silent default this app must never produce. Research runs before this point; when it
    // could not name the subject's parts, the caller builds without a plan instead.
    if (!recognised) return null;
    const bust = family === "humanoid" && readsAsBust(text);
    let shapes = membraneParts(RECIPES[family]({ look, subject, prompt: text, detail, bust }));
    if (!shapes.length) return null;
    let studied: string[] = [];
    if (options.study) {
      const result = applyStudyToShapes(shapes, options.study);
      shapes = result.shapes;
      studied = result.applied;
    }
    // Every build gets a different body from the same words. Without this, a recognised recipe
    // returned byte-identical geometry on every press, which made the generator look stuck.
    shapes = varyShapes(shapes, options.variationSeed ?? 0, variationModeFor(family));
    // Prompt colour/material intent is applied last, after the recipe and any research facts, so
    // it cannot be silently replaced by a category default or a page about the subject.
    shapes = refinePromptSurfaces(shapes, text, subject);
    // A statue is the subject on a plinth, not the subject standing on the floor. "A stone statue
    // of a lion" was planned as a plain lion, which reads as a pet rather than a monument. The
    // plinth is added here, and the animal is scaled and lifted onto it, for every statue prompt
    // that resolves to a body plan rather than a building.
    if (/statue|sculpture|idol|monument/.test(text.toLowerCase())) {
      // A stone statue has to be stone all over. The animal recipe carries fur/wood tones, so the
      // lion baked brown on a grey plinth; the prompt's material now owns every part of the piece.
      const statueSurface: Surface = /\b(?:wood|wooden|timber|oak)\b/.test(text.toLowerCase())
        ? "wood"
        : /\b(?:metal|metallic|bronze|brass|iron|steel|copper|gold|golden)\b/.test(text.toLowerCase())
          ? "metal"
          : "stone";
      const statueTone: Rgb = statueSurface === "metal" ? look.metal : statueSurface === "wood" ? look.wood : look.stone;
      const lift = 0.14;
      const plinth = withSurface(box("Plinth", [0, 0.06, 0], [0.66, 0.12, 0.66], solid(look.stone), { round: 0.012 }), "stone");
      const plinthTop = withSurface(box("PlinthTop", [0, 0.135, 0], [0.56, 0.03, 0.56], solid(scaleRgb(look.stone, 1.08)), { round: 0.008 }), "stone");
      shapes = [
        plinth,
        plinthTop,
        ...shapes.map((shape) => {
          let scaled = shape;
          for (const axis of ["x", "y", "z"] as const) scaled = scaleShape(scaled, 0.82, axis, 0);
          return {
            ...scaled,
            min: [scaled.min[0], scaled.min[1] + lift, scaled.min[2]] as V3,
            max: [scaled.max[0], scaled.max[1] + lift, scaled.max[2]] as V3,
            sdf: (point: V3): number => scaled.sdf([point[0], point[1] - lift, point[2]]),
          };
        }),
      ].map((shape) => withSurface({ ...shape, paint: solid(statueTone) }, statueSurface));
    }
    return {
      family,
      subject: bust ? `${subject} bust` : subject,
      recognised,
      bust,
      shapes,
      studied,
    };
  } catch {
    return null;
  }
}

/**
 * Occupancy of the parts a modeller would block out for this prompt, in the same frame the mesh
 * ends up in: longest side one unit, centred on X/Z, standing on y = 0. Research decides the
 * structure first; the family recipes are the offline fallback, not the default reading.
 */
export function planPromptField(
  prompt: string,
  detail: MakerDetail = "Balanced",
  grid = 32,
  options: { gridOnly?: boolean; study?: StudyApplication; description?: string; variationSeed?: number } = {},
): PromptPlan | null {
  if (!prompt.trim() || grid < 4) return null;
  try {
    const parts = planShapes(prompt, detail, options);
    if (!parts) {
      // An unread subject still needs the caller's sampling grid, but never a generic body. The
      // empty plan carries no composition (recognised is false), so the trained field stays the
      // shape while the frame and extraction ladder remain the same as every other build.
      if (!options.gridOnly) return null;
      return {
        size: grid,
        values: new Float32Array(grid ** 3),
        colours: new Float32Array(grid ** 3 * 3),
        materials: new Uint8Array(grid ** 3),
        authored: new Uint8Array(grid ** 3),
        family: "object",
        subject: prompt.trim(),
        parts: 0,
        recognised: false,
        studied: [],
      };
    }
    const { family, subject, recognised, bust, shapes, studied } = parts;
    const low: V3 = [Infinity, Infinity, Infinity];
    const high: V3 = [-Infinity, -Infinity, -Infinity];
    for (const shape of shapes) {
      for (let axis = 0; axis < 3; axis += 1) {
        low[axis] = Math.min(low[axis], shape.min[axis]);
        high[axis] = Math.max(high[axis], shape.max[axis]);
      }
    }
    if (!Number.isFinite(low[0])) return null;
    const longest = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2], 1e-4);
    // Reserve empty cells on every side. The plan deliberately samples half a cell outside a
    // part, so one margin cell still counts as inside and surface nets leaves the crown and
    // soles open; two cells give the extractor a clean outside layer to close against.
    const cell = longest / Math.max(1, grid - 4);
    const span = cell * grid;
    const centreX = (low[0] + high[0]) / 2;
    const centreZ = (low[2] + high[2]) / 2;
    const originX = centreX - span / 2;
    const originY = low[1] - cell * 2;
    const originZ = centreZ - span / 2;
    const values = new Float32Array(grid ** 3);
    const colours = new Float32Array(grid ** 3 * 3);
    const materials = new Uint8Array(grid ** 3);
    const authored = new Uint8Array(grid ** 3);
    // Which solid cells actually received a part's colour. The fill below paints only a thin shell
    // around each part's surface, because that is the only place the model's own surface can be;
    // everything deeper stays black. The colour sampler then reads the nearest solid cell, which
    // on a thick part is an interior one, so a third of the visible texels baked black. Growing the
    // painted shell inward through the solid volume gives every solid cell a colour instead.
    const painted = new Uint8Array(grid ** 3);
    // A quarter-cell reach keeps thin blades, straps and eyes from falling between samples
    // without inflating every part. The old half-cell margin rounded a 3cm blade into a pill;
    // the narrow ramp still gives surface nets a clean diagonal rather than a staircase.
    // Hard-surface subjects get a tighter reach and a faster ramp: a car's panels, a crate's
    // edges and a well's stones should read as planes, not as soap. Organics keep the soft
    // margin because a creature's legs and ears are the things that vanish when it narrows.
    const hardSurface = /^(vehicle|furniture|frame|crate|building|weapon)$/.test(family);
    // Hard surfaces get a tight contour: a manufactured edge should arrive as an edge, not as
    // the one-cell soap bar a wide organic ramp produces. Parts still inflate enough to overlap
    // at exact joints, so the result remains one closed shell.
    const surfaceMargin = cell * (hardSurface ? 0.10 : 0.25);
    const fieldWidth = cell * (hardSurface ? 0.36 : 1.0);
    // Organic bodies are a smooth union, not a pile of overlapping primitives. Plain min()
    // keeps a crease wherever two parts meet, which is why a shoulder, hip or wrist read as a
    // welded seam under the texture. A sub-cell smooth-min blends only the junction: the plan's
    // eyes, nose, buttons and other small features are larger than this radius and keep their
    // form. Hard-surface subjects deliberately stay a sharp union so panels and rims read as
    // manufactured edges.
    const blend = hardSurface ? 0 : cell * 0.55;
    // Every part is sampled half a cell fatter. Two parts that meet at exactly the same
    // coordinate otherwise leave an empty cell row between them: the head floated above the neck
    // and a lighthouse's tiers arrived as separate shells. Half a cell is under 1% of the model
    // and it is what makes a joined plan actually join.
    const inflate = cell * (hardSurface ? 0.30 : 0.45);
    // A junction needs one owner, and colour is the visible half of ownership. Where two parts
    // both contain a cell, the larger part keeps it: a wooden post entering a stone ring is
    // inside the ring, and the ring's rim is what a viewer sees there, so the rim must stay
    // stone instead of taking the post's brown. Geometry still uses the true nearest distance.
    const volumes = shapes.map((shape) => Math.max(1e-9,
      (shape.max[0] - shape.min[0]) * (shape.max[1] - shape.min[1]) * (shape.max[2] - shape.min[2])));
    // Two surfaces this close are indistinguishable at mesh resolution, so the larger part takes
    // the cell. A post meeting a rim is inside half a cell of both; the rim must win, or the
    // post's brown paints the rim. A window sill proud of a car body is more than half a cell
    // nearer, so trim still keeps its own material.
    const ownershipTie = cell * 0.6;
    // Every cell used to evaluate every part's signed distance: a 128³ plan with 56 parts is
    // 117 million SDF calls, and it dominated the whole build. A part can only move a cell that
    // lies inside its bounds grown by the distance the field can still read (inflation, contour
    // width, blend radius and one cell of slack). Cells outside that envelope are already zero
    // and paint nothing, so the sum below is unchanged while most of the calls disappear.
    const reach = inflate + fieldWidth + blend + ownershipTie + cell;
    const bounds = shapes.map((shape) => [
      shape.min[0] - reach, shape.max[0] + reach,
      shape.min[1] - reach, shape.max[1] + reach,
      shape.min[2] - reach, shape.max[2] + reach,
    ]);
    for (let k = 0; k < grid; k += 1) {
      for (let j = 0; j < grid; j += 1) {
        for (let i = 0; i < grid; i += 1) {
          const point: V3 = [
            originX + (i + 0.5) * cell,
            originY + (j + 0.5) * cell,
            originZ + (k + 0.5) * cell,
          ];
          const offset = i + j * grid + k * grid * grid;
          let nearest = Infinity;
          let blended = Infinity;
          let hasBlended = false;
          let owner: Shape | null = null;
          // Colour and material belong to the surface nearest the cell, not to whichever part
          // reaches deepest. A post standing in a stone rim is *inside* the rim, and the deepest
          // test gave the post the rim's whole junction; the nearest-surface test keeps the rim
          // stone right up to the post's wall and leaves the visible post wood.
          let ownerDistance = Infinity;
          let ownerVolume = 0;
          for (let s = 0; s < shapes.length; s += 1) {
            const box = bounds[s];
            if (point[0] < box[0] || point[0] > box[1]
              || point[1] < box[2] || point[1] > box[3]
              || point[2] < box[4] || point[2] > box[5]) continue;
            const shape = shapes[s];
            const distance = shape.sdf(point);
            if (!Number.isFinite(distance)) continue;
            if (distance < nearest) nearest = distance;
            if (blend > 0) {
              if (!hasBlended) {
                blended = distance;
                hasBlended = true;
              } else {
                const h = clamp01(0.5 + 0.5 * (distance - blended) / blend);
                blended = distance * (1 - h) + blended * h - blend * h * (1 - h);
              }
            }
            const surfaceDistance = Math.abs(distance);
            if (!owner
              || surfaceDistance < ownerDistance - ownershipTie
              || (surfaceDistance <= ownerDistance + ownershipTie && volumes[s] > ownerVolume)) {
              owner = shape;
              ownerDistance = surfaceDistance;
              ownerVolume = volumes[s];
            }
          }
          if (!owner) continue;
          // Which parts may contribute an authored colour. A prompt that names only one area
          // must not let the recipe's defaults fill every other part; every unauthored cell is
          // painted by the trained colour head and finished by the trained material model.
          if (owner.explicitSurface) authored[offset] = 1;
          // Encode the signed distance as a density. The surface sits slightly outside the
          // part, matching the old half-cell reach while keeping the contour continuous.
          const contour = blend > 0 ? blended : nearest;
          values[offset] = clamp01(0.5 + (surfaceMargin - (contour - inflate)) / fieldWidth);
          // Preserve the material the recipe chose for this part. Sampling the neural colour
          // head alone made recognised subjects come back as rainbow speckle.
          if (ownerDistance <= surfaceMargin + cell * 0.8) {
            const rgb = faceColour(owner, point, [0, 1, 0], 1, cell);
            colours[offset * 3] = rgb[0] / 255;
            colours[offset * 3 + 1] = rgb[1] / 255;
            colours[offset * 3 + 2] = rgb[2] / 255;
            materials[offset] = surfaceCodeOf(owner.surface);
            painted[offset] = 1;
          }
        }
      }
    }
    // Flood the painted shell inward: every solid cell inherits the colour and surface code of the
    // nearest painted cell. Breadth-first from the whole shell keeps a thick part's centre in its
    // own material instead of black, and a junction stays on the side the ownership test chose.
    const queue: number[] = [];
    for (let offset = 0; offset < painted.length; offset += 1) if (painted[offset]) queue.push(offset);
    for (let head = 0; head < queue.length; head += 1) {
      const offset = queue[head];
      const i = offset % grid;
      const j = Math.floor(offset / grid) % grid;
      const k = Math.floor(offset / (grid * grid));
      for (let axis = 0; axis < 3; axis += 1) {
        for (const step of [-1, 1]) {
          const ni = i + (axis === 0 ? step : 0);
          const nj = j + (axis === 1 ? step : 0);
          const nk = k + (axis === 2 ? step : 0);
          if (ni < 0 || nj < 0 || nk < 0 || ni >= grid || nj >= grid || nk >= grid) continue;
          const next = ni + nj * grid + nk * grid * grid;
          if (painted[next] || values[next] <= 0.5) continue;
          painted[next] = 1;
          colours[next * 3] = colours[offset * 3];
          colours[next * 3 + 1] = colours[offset * 3 + 1];
          colours[next * 3 + 2] = colours[offset * 3 + 2];
          materials[next] = materials[offset];
          queue.push(next);
        }
      }
    }
    return {
      size: grid,
      values,
      colours,
      authored,
      materials,
      family,
      subject,
      parts: shapes.length,
      recognised,
      studied,
    };
  } catch {
    return null;
  }
}
