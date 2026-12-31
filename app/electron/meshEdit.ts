/**
 * Word-based edits for a generated GLB mesh.
 *
 * The editor changes the existing model in place — it never rebuilds or replaces the shape. It
 * reads a short plain-language note ("make it 30% taller and red", "mirror it, smoother",
 * "turn it around" ) into whole-model operations: proportion, colour, rotation, mirror,
 * smoothing and grounding. Positions, normals and vertex colours are written back into the
 * GLB's own buffers, so UVs and embedded texture maps stay valid. The parser is deliberately
 * honest: an edit aimed at one part ("make the wings bigger") or an add/remove request is
 * refused with a clear message instead of silently scaling the whole model.
 */

export type MeshEditOp =
  | { kind: "scale"; x: number; y: number; z: number; label: string }
  | { kind: "rotate"; axis: "x" | "y" | "z"; degrees: number; label: string }
  | { kind: "mirror"; axis: "x" | "z"; label: string }
  | { kind: "smooth"; passes: number; label: string }
  | { kind: "paint"; rgb: [number, number, number]; strength: number; label: string }
  | { kind: "shade"; factor: number; label: string }
  | { kind: "ground"; label: string }
  | { kind: "center"; label: string };

export type ParsedMeshEdit = { ops: MeshEditOp[]; summary: string };

export type MeshEditResult = {
  glb: Buffer;
  applied: string[];
  summary: string;
  size: { x: number; y: number; z: number };
  triangles: number;
  wasTextured: boolean;
};

export const MESH_EDIT_HELP =
  "I can change the whole model with words: size (\"taller\", \"30% bigger\", \"slimmer\"), colour (\"red\", \"gold\", \"darker\"), " +
  "rotation (\"turn it around\", \"lay it down\"), mirror, smoothing and grounding. Say something like \"make it taller and red\" or \"mirror it, smoother\".";

const COLOURS: Record<string, [number, number, number]> = {
  red: [200, 45, 45],
  crimson: [180, 25, 50],
  maroon: [115, 30, 40],
  blue: [50, 90, 210],
  navy: [30, 45, 110],
  sky: [110, 180, 235],
  green: [55, 160, 75],
  lime: [130, 220, 70],
  yellow: [240, 205, 60],
  gold: [212, 175, 55],
  golden: [212, 175, 55],
  orange: [235, 130, 45],
  purple: [130, 70, 190],
  violet: [150, 90, 200],
  pink: [235, 120, 170],
  magenta: [210, 60, 190],
  brown: [125, 85, 55],
  tan: [210, 180, 140],
  beige: [210, 190, 150],
  bronze: [170, 110, 60],
  gray: [130, 130, 135],
  grey: [130, 130, 135],
  silver: [192, 192, 200],
  white: [245, 245, 245],
  black: [24, 24, 28],
  cyan: [45, 165, 180],
  teal: [45, 150, 150],
  turquoise: [60, 200, 190],
};

const COLOUR_WORDS = Object.keys(COLOURS).join("|");
const PART_WORDS =
  "heads?|ears?|wings?|tails?|legs?|arms?|eyes?|hands?|feet|foot|horns?|snouts?|noses?|nose|mouths?|teeth|tooth|necks?|bell(?:y|ies)|bodies|body|handles?|blades?|wheels?|roofs?|doors?|windows?|chest|shoulders?";
const SIZE_WORDS =
  "bigger|larger|smaller|taller|shorter|wider|narrower|thinner|fatter|slimmer|longer|smoother|smooth|rounder|thicker|darker|lighter|brighter";
const PART_EDIT_RE = new RegExp(
  `\\b(?:${PART_WORDS})\\b[^.,;]{0,26}\\b(?:${SIZE_WORDS}|${COLOUR_WORDS})\\b|` +
    `\\b(?:make|paint|colou?r|turn|flip|scale|shrink|grow|stretch|smooth|widen|thicken|sharpen|enlarge)\\b[^.,;]{0,24}\\b(?:${PART_WORDS})\\b`,
  "i",
);
const ADD_REMOVE_RE = /\b(?:add|remove|delete|attach|detach|cut\s+off|chop\s+off|hollow|carve)\b/i;

function clampFactor(value: number): number {
  return Math.min(6, Math.max(0.15, value));
}

function percentLabel(factor: number, more: string, less: string): string {
  const pct = Math.round(Math.abs(factor - 1) * 100);
  return factor >= 1 ? `${pct}% ${more}` : `${pct}% ${less}`;
}

function scaleLabel(sx: number, sy: number, sz: number): string {
  const changed = (value: number) => Math.abs(value - 1) > 0.001;
  if (!changed(sx) && !changed(sy) && !changed(sz)) return "";
  if (changed(sx) && changed(sy) && changed(sz) && Math.abs(sx - sy) < 0.001 && Math.abs(sx - sz) < 0.001) {
    return percentLabel(sx, "bigger", "smaller");
  }
  const parts: string[] = [];
  if (changed(sy)) parts.push(percentLabel(sy, "taller", "shorter"));
  if (changed(sx) && Math.abs(sx - sz) < 0.001) {
    parts.push(percentLabel(sx, "wider", "slimmer"));
  } else {
    if (changed(sx)) parts.push(percentLabel(sx, "wider", "narrower"));
    if (changed(sz)) parts.push(percentLabel(sz, "longer", "shorter front to back"));
  }
  return parts.join(" and ");
}

/** Reads a plain-language change note into whole-model operations. */
export function parseMeshEdit(change: string): ParsedMeshEdit {
  const raw = (change ?? "").replace(/\s+/g, " ").trim();
  if (!raw) throw new Error(`Tell me how to change the model. ${MESH_EDIT_HELP}`);
  if (raw.length > 200) throw new Error("Keep the change note under 200 characters.");
  let work = raw.toLowerCase();
  // Base forms and dimension nouns read as their comparative: "make it big" -> "bigger",
  // "2x as tall" -> "2x as taller", "double its height" -> "double its taller".
  work = work.replace(
    /\b(big|large|small|tall|short|wide|thin|thick|long|slim|height|width|length)\b/g,
    (word) =>
      ({
        big: "bigger",
        large: "larger",
        small: "smaller",
        tall: "taller",
        short: "shorter",
        wide: "wider",
        thin: "thinner",
        thick: "thicker",
        long: "longer",
        slim: "slimmer",
        height: "taller",
        width: "wider",
        length: "longer",
      } as Record<string, string>)[word] ?? word,
  );
  const ops: MeshEditOp[] = [];

  if (PART_EDIT_RE.test(work)) {
    throw new Error(
      "I can only edit the whole model with words — I cannot change one part yet. Say \"make it bigger\" for the whole model, or build a new model with the part you want.",
    );
  }
  if (ADD_REMOVE_RE.test(work)) {
    throw new Error(
      "I can only edit the whole model with words: size, colour, rotation, mirror and smoothing. To add or remove parts, build a new model and describe what it should have.",
    );
  }

  const take = (pattern: RegExp): RegExpMatchArray | null => {
    const match = work.match(pattern);
    if (match) work = work.replace(pattern, " ");
    return match;
  };

  // Rotation first, so "flip it upside down" is not read as a mirror.
  const yaw = take(/\b(?:turn(?:ed)?|rotate|spin)(?:\s+(?:it|the\s+model|the\s+mesh))?\s+(?:to\s+the\s+)?(left|right)\b/);
  if (yaw) {
    const degrees = yaw[1] === "left" ? 90 : -90;
    ops.push({ kind: "rotate", axis: "y", degrees, label: `turned ${degrees > 0 ? "left" : "right"} 90°` });
  }
  const explicitTurn = take(/\b(?:turn(?:ed)?|rotate|spin)(?:\s+(?:it|the\s+model|the\s+mesh))?[^.]{0,24}?(-?\d{1,3})\s*(?:degrees?|deg|°)\b/);
  if (explicitTurn) {
    const degrees = Math.max(-360, Math.min(360, Number(explicitTurn[1])));
    if (degrees && !ops.some((op) => op.kind === "rotate" && op.axis === "y")) {
      ops.push({ kind: "rotate", axis: "y", degrees, label: `turned ${Math.abs(degrees)}°` });
    }
  }
  const upsideDown = take(/\b(?:upside\s+down|inverted|flip(?:ped)?\s+(?:it\s+)?over)\b/);
  if (upsideDown) ops.push({ kind: "rotate", axis: "x", degrees: 180, label: "flipped upside down" });
  const layDown = take(/\b(?:lay(?:ing)?\s+(?:it\s+)?(?:down|flat)|lie\s+flat|lay\s+it\s+on\s+its\s+side|knock\s+(?:it\s+)?over|tip\s+(?:it\s+)?over)\b/);
  if (layDown) ops.push({ kind: "rotate", axis: "x", degrees: 90, label: "laid it down" });
  const standUp = take(/\b(?:stand\s+(?:it\s+)?(?:back\s+)?up|stand\s+upright|upright)\b/);
  if (standUp) ops.push({ kind: "rotate", axis: "x", degrees: -90, label: "stood it upright" });
  const turnAround = take(/\b(?:turn(?:ed)?\s+(?:it\s+)?around|spin\s+(?:it\s+)?around|face\s+(?:it\s+)?(?:the\s+other\s+way|backwards?|away)|turn\s+(?:it\s+)?180|reverse\s+(?:it|its\s+direction))\b/);
  if (turnAround && !ops.some((op) => op.kind === "rotate" && op.axis === "y")) {
    ops.push({ kind: "rotate", axis: "y", degrees: 180, label: "turned around" });
  }

  // Mirror and smoothing.
  const mirrorFront = take(/\b(?:mirror(?:ed)?|reflect(?:ed)?|flip)\b[^.]{0,16}\b(?:front\s+to\s+back|back\s+to\s+front|forwards?|backwards?)\b/);
  if (mirrorFront) ops.push({ kind: "mirror", axis: "z", label: "mirrored front to back" });
  const mirrorSide = take(
    /\b(?:mirror(?:ed)?|reflect(?:ed)?|flip\s+(?:it\s+)?(?:left\s+to\s+right|horizontally|sideways|sides)|swap\s+(?:its\s+)?sides|flip\s+(?:it|the\s+model|the\s+mesh))\b/,
  );
  if (mirrorSide) ops.push({ kind: "mirror", axis: "x", label: "mirrored left to right" });

  const smoothWord = take(/\b(?:(very|extra|super)\s+)?(?:smooth(?:er|ing)?|polish(?:ed)?|soften(?:ed)?|round(?:er)?(?:\s+the)?\s+edges?|less\s+blocky|less\s+sharp)\b/);
  if (smoothWord) {
    const passes = smoothWord[1] ? 4 : 2;
    ops.push({ kind: "smooth", passes, label: passes > 2 ? "smoothed the surface well" : "smoothed the surface" });
  }

  // Scale: per-axis multipliers from words and from an explicit multiplier or percent.
  let sx = 1;
  let sy = 1;
  let sz = 1;
  const all = (factor: number) => {
    sx *= factor;
    sy *= factor;
    sz *= factor;
  };

  const percent = take(/\b(\d+(?:\.\d+)?)\s*%\s*(bigger|larger|smaller|taller|shorter|wider|narrower|thinner|fatter|slimmer|longer|thicker)\b/);
  if (percent) {
    const amount = Number(percent[1]);
    const word = percent[2];
    const grow = /^(?:bigger|larger|taller|wider|fatter|thicker|longer)$/.test(word);
    const factor = clampFactor(grow ? 1 + amount / 100 : 1 - amount / 100);
    if (word === "bigger" || word === "larger") all(factor);
    else if (word === "taller" || word === "shorter") sy *= factor;
    else if (word === "longer") sz *= factor;
    else {
      sx *= factor;
      sz *= factor;
    }
  }
  const times = take(/\b(?:(\d+(?:\.\d+)?)\s*(?:x|times)|x\s*(\d+(?:\.\d+)?))(?:\s*(?:as\s+)?(bigger|larger|smaller|taller|shorter|wider|thinner|slimmer|fatter|longer|thicker))?\b/);
  const wordTimes = take(/\b(twice|double|triple|quadruple|half)(?:\s+(?:as\s+|its\s+|the\s+)?(bigger|larger|taller|wider|longer))?\b/);
  if (times) {
    const word = times[3] ?? "";
    // "3x smaller" and "2x thinner" divide instead of multiply.
    const shrink = /^(?:smaller|shorter|thinner|slimmer|narrower)$/.test(word);
    const raw = Number(times[1] ?? times[2]);
    const factor = clampFactor(shrink ? 1 / raw : raw);
    if (!word || word === "bigger" || word === "larger" || word === "smaller") all(factor);
    else if (word === "taller" || word === "shorter") sy *= factor;
    else if (word === "longer") sz *= factor;
    else {
      sx *= factor;
      sz *= factor;
    }
  } else if (wordTimes) {
    const factor = wordTimes[1] === "half" ? 0.5 : wordTimes[1] === "triple" ? 3 : wordTimes[1] === "quadruple" ? 4 : 2;
    const word = wordTimes[2] ?? "";
    if (word === "taller") sy *= factor;
    else if (word === "wider") {
      sx *= factor;
      sz *= factor;
    } else if (word === "longer") sz *= factor;
    else all(factor);
  }

  const rest = work;
  if (/\b(?:bigger|larger|huge|giant|massive|enlarge|grow)\b/.test(rest)) all(1.3);
  if (/\b(?:smaller|tinier|tiny|mini(?:ature)?|shrink|miniature)\b/.test(rest)) all(0.76);
  if (/\b(?:taller|height|raise)\b/.test(rest)) sy *= 1.3;
  if (/\b(?:shorter|lower)\b/.test(rest)) sy *= 0.78;
  if (/\b(?:flatter|flatten|squash(?:ed)?)\b/.test(rest)) {
    sy *= 0.7;
    sx *= 1.06;
    sz *= 1.06;
  }
  if (/\b(?:wider|widen)\b/.test(rest)) {
    sx *= 1.22;
    sz *= 1.22;
  }
  if (/\b(?:fatter|thicker|bulkier|fuller|chubbier|rounder|plumper)\b/.test(rest)) {
    sx *= 1.28;
    sz *= 1.28;
  }
  if (/\b(?:thinner|slimmer|skinnier|narrower|leaner)\b/.test(rest)) {
    sx *= 0.8;
    sz *= 0.8;
  }
  if (/\b(?:longer|stretch(?:ed)?|elongate)\b/.test(rest)) sz *= 1.3;

  sx = clampFactor(sx);
  sy = clampFactor(sy);
  sz = clampFactor(sz);
  const label = scaleLabel(sx, sy, sz);
  if (label) ops.push({ kind: "scale", x: sx, y: sy, z: sz, label });

  // Colour: paint, then an optional dark/light shade.
  const colourWord = Object.keys(COLOURS).find((name) => new RegExp(`\\b${name}\\b`).test(raw.toLowerCase()));
  if (colourWord) {
    const rgb = COLOURS[colourWord];
    const strength = /\b(?:tint|slight(?:ly)?|a\s+bit|touch\s+of|hint\s+of)\b/.test(work) ? 0.45
      : /\b(?:all|fully|solid|entirely|completely)\b/.test(work) ? 0.95
        : 0.8;
    const name = colourWord === "golden" ? "gold" : colourWord === "grey" ? "gray" : colourWord;
    ops.push({ kind: "paint", rgb, strength, label: strength < 0.6 ? `tinted it ${name}` : `painted it ${name}` });
    if (new RegExp(`\\b(?:dark(?:er)?|deep)\\s+${colourWord}\\b`).test(raw.toLowerCase())) {
      ops.push({ kind: "shade", factor: 0.7, label: "made the colour darker" });
    } else if (new RegExp(`\\b(?:light|pale|soft)\\s+${colourWord}\\b`).test(raw.toLowerCase())) {
      ops.push({ kind: "shade", factor: 1.3, label: "made the colour lighter" });
    }
  } else if (/\b(?:dark(?:er)?|darken|dimmer|dim)\b/.test(work)) {
    ops.push({ kind: "shade", factor: 0.7, label: "made it darker" });
  } else if (/\b(?:lighter|lighten|brighter|brighten)\b/.test(work)) {
    ops.push({ kind: "shade", factor: 1.35, label: "made it lighter" });
  }

  // Grounding and centring.
  if (/\b(?:on\s+the\s+(?:ground|floor)|sit(?:s|ting)?\s+(?:flat|on\s+the\s+(?:ground|floor))|rest(?:s|ing)?\s+on\s+the\s+(?:ground|floor)|drop\s+(?:it\s+)?(?:to|on)\s+the\s+(?:ground|floor)|set\s+(?:it\s+)?(?:down\s+)?on\s+the\s+(?:ground|floor)|grounded)\b/.test(work)) {
    ops.push({ kind: "ground", label: "set it on the ground" });
  }
  if (/\b(?:re-?center(?:ed)?|center(?:ed)?\s+(?:it\s+)?(?:on\s+the\s+origin|at\s+the\s+origin|in\s+place)|centre(?:d)?\s+(?:it\s+)?(?:on\s+the\s+origin|at\s+the\s+origin)|keep\s+it\s+cent(?:er|re)d)\b/.test(work)) {
    ops.push({ kind: "center", label: "centred it" });
  }

  if (!ops.length) {
    throw new Error(`I could not find a shape or colour change in that note. ${MESH_EDIT_HELP}`);
  }
  return { ops, summary: `Edited the mesh: ${ops.map((op) => op.label).join(", ")}.` };
}

// --- GLB reading and writing -------------------------------------------------------------

type Gltf = Record<string, any>;
type Glb = { json: Gltf; bin: Buffer };
type View = {
  componentType: number;
  components: number;
  count: number;
  base: number;
  stride: number;
  size: number;
  normalized: boolean;
  accessor: Record<string, any>;
};

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
const COMPONENT_SIZE: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };

export function parseGlb(glb: Buffer): Glb {
  if (glb.length < 20 || glb.readUInt32LE(0) !== 0x46546c67) throw new Error("That file is not a binary glTF model.");
  let offset = 12;
  let json: Gltf | null = null;
  let bin: Buffer | null = null;
  while (offset + 8 <= glb.length) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > glb.length) throw new Error("That model file is truncated.");
    if (type === 0x4e4f534a) json = JSON.parse(glb.toString("utf8", start, start + length)) as Gltf;
    else if (type === 0x004e4942) bin = glb.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error("That model has no scene data.");
  if (!bin) throw new Error("That model has no geometry data.");
  return { json, bin };
}

export function packGlb(json: Gltf, bin: Buffer): Buffer {
  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad)]);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsonChunk.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(binChunk.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHead, jsonChunk, binHead, binChunk]);
}

function accessorView(json: Gltf, bin: Buffer, index: unknown): View | null {
  if (typeof index !== "number") return null;
  const accessor = json.accessors?.[index];
  if (!accessor || typeof accessor.bufferView !== "number" || accessor.sparse) return null;
  const view = json.bufferViews?.[accessor.bufferView];
  if (!view) return null;
  const components = COMPONENTS[accessor.type as string] ?? 0;
  const size = COMPONENT_SIZE[accessor.componentType as number] ?? 0;
  if (!components || !size) return null;
  const stride = typeof view.byteStride === "number" && view.byteStride > 0 ? view.byteStride : size * components;
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  if (base < 0 || base + accessor.count * stride > bin.length) return null;
  return {
    componentType: accessor.componentType,
    components,
    count: accessor.count,
    base,
    stride,
    size,
    normalized: accessor.normalized === true,
    accessor,
  };
}

function readComponent(bin: Buffer, view: View, item: number, channel: number): number {
  const at = view.base + item * view.stride + channel * view.size;
  switch (view.componentType) {
    case 5126: return bin.readFloatLE(at);
    case 5125: return bin.readUInt32LE(at);
    case 5123: return bin.readUInt16LE(at);
    case 5121: return bin.readUInt8(at);
    case 5122: return bin.readInt16LE(at);
    case 5120: return bin.readInt8(at);
    default: return 0;
  }
}

function writeComponent(bin: Buffer, view: View, item: number, channel: number, value: number): void {
  const at = view.base + item * view.stride + channel * view.size;
  switch (view.componentType) {
    case 5126: bin.writeFloatLE(value, at); break;
    case 5125: bin.writeUInt32LE(Math.max(0, Math.round(value)), at); break;
    case 5123: bin.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(value))), at); break;
    case 5121: bin.writeUInt8(Math.max(0, Math.min(255, Math.round(value))), at); break;
    case 5122: bin.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), at); break;
    case 5120: bin.writeInt8(Math.max(-128, Math.min(127, Math.round(value))), at); break;
    default: break;
  }
}

function maxFor(view: View): number {
  if (view.componentType === 5126) return 1;
  if (view.componentType === 5123) return 65535;
  if (view.componentType === 5121) return 255;
  if (view.componentType === 5122) return 32767;
  if (view.componentType === 5120) return 127;
  return 1;
}

/** Unit value of a colour or normal component (0..1 for normalised integers, raw for floats). */
function readUnit(bin: Buffer, view: View, item: number, channel: number): number {
  const raw = readComponent(bin, view, item, channel);
  return view.componentType === 5126 ? raw : raw / maxFor(view);
}

function writeUnit(bin: Buffer, view: View, item: number, channel: number, value: number): void {
  if (view.componentType === 5126) writeComponent(bin, view, item, channel, value);
  // Integer colour accessors store the unit value scaled to their full range.
  else writeComponent(bin, view, item, channel, Math.min(1, Math.max(0, value)) * maxFor(view));
}

/** Normals range from -1 to 1; signed integer accessors store that range directly. */
function readNormalUnit(bin: Buffer, view: View, item: number, channel: number): number {
  const raw = readComponent(bin, view, item, channel);
  if (view.componentType === 5126) return raw;
  if (view.componentType === 5120 || view.componentType === 5122) return Math.max(-1, raw / maxFor(view));
  return (raw / maxFor(view)) * 2 - 1;
}

function writeNormal(bin: Buffer, view: View, item: number, channel: number, value: number): void {
  if (view.componentType === 5126) writeComponent(bin, view, item, channel, value);
  else if (view.componentType === 5120 || view.componentType === 5122) writeComponent(bin, view, item, channel, value * maxFor(view));
  else writeComponent(bin, view, item, channel, (Math.min(1, Math.max(-1, value)) * 0.5 + 0.5) * maxFor(view));
}

type Primitive = {
  positions: View;
  normals: View | null;
  colours: View | null;
  indices: View | null;
  triangles: number;
  material: number | null;
};

function collectPrimitives(json: Gltf, bin: Buffer): Primitive[] {
  const out: Primitive[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh?.primitives ?? []) {
      if (typeof primitive?.mode === "number" && primitive.mode !== 4) continue;
      const positions = accessorView(json, bin, primitive?.attributes?.POSITION);
      if (!positions || positions.components < 3) continue;
      const indices = accessorView(json, bin, primitive.indices);
      const rows = indices ? indices.count : positions.count;
      out.push({
        positions,
        normals: accessorView(json, bin, primitive.attributes?.NORMAL),
        colours: accessorView(json, bin, primitive.attributes?.COLOR_0),
        indices,
        triangles: Math.floor(rows / 3),
        material: typeof primitive.material === "number" ? primitive.material : null,
      });
    }
  }
  if (!out.length) throw new Error("That model contains no triangle geometry to edit.");
  return out;
}

function corners(primitive: Primitive, bin: Buffer, triangle: number): [number, number, number] {
  const row = triangle * 3;
  const at = (offset: number): number => {
    if (primitive.indices) {
      const raw = readComponent(bin, primitive.indices, row + offset, 0);
      return Math.max(0, Math.min(primitive.positions.count - 1, Math.round(raw)));
    }
    return Math.min(primitive.positions.count - 1, row + offset);
  };
  return [at(0), at(1), at(2)];
}

function bounds(primitives: Primitive[], bin: Buffer): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const primitive of primitives) {
    for (let i = 0; i < primitive.positions.count; i += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = readComponent(bin, primitive.positions, i, axis);
        if (value < min[axis]) min[axis] = value;
        if (value > max[axis]) max[axis] = value;
      }
    }
  }
  for (let axis = 0; axis < 3; axis += 1) {
    if (!Number.isFinite(min[axis]) || !Number.isFinite(max[axis])) {
      min[axis] = 0;
      max[axis] = 0;
    }
  }
  return { min, max };
}

function moveVertices(
  primitives: Primitive[],
  bin: Buffer,
  transform: (x: number, y: number, z: number) => [number, number, number],
): void {
  for (const primitive of primitives) {
    for (let i = 0; i < primitive.positions.count; i += 1) {
      const x = readComponent(bin, primitive.positions, i, 0);
      const y = readComponent(bin, primitive.positions, i, 1);
      const z = readComponent(bin, primitive.positions, i, 2);
      const [nx, ny, nz] = transform(x, y, z);
      writeComponent(bin, primitive.positions, i, 0, nx);
      writeComponent(bin, primitive.positions, i, 1, ny);
      writeComponent(bin, primitive.positions, i, 2, nz);
    }
  }
}

function recomputeNormals(primitive: Primitive, bin: Buffer): void {
  if (!primitive.normals || primitive.normals.count !== primitive.positions.count) return;
  const count = primitive.positions.count;
  const accum = new Float64Array(count * 3);
  for (let t = 0; t < primitive.triangles; t += 1) {
    const [a, b, c] = corners(primitive, bin, t);
    const ax = readComponent(bin, primitive.positions, a, 0);
    const ay = readComponent(bin, primitive.positions, a, 1);
    const az = readComponent(bin, primitive.positions, a, 2);
    const bx = readComponent(bin, primitive.positions, b, 0);
    const by = readComponent(bin, primitive.positions, b, 1);
    const bz = readComponent(bin, primitive.positions, b, 2);
    const cx = readComponent(bin, primitive.positions, c, 0);
    const cy = readComponent(bin, primitive.positions, c, 1);
    const cz = readComponent(bin, primitive.positions, c, 2);
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const vertex of [a, b, c]) {
      accum[vertex * 3] += nx;
      accum[vertex * 3 + 1] += ny;
      accum[vertex * 3 + 2] += nz;
    }
  }
  for (let i = 0; i < count; i += 1) {
    const nx = accum[i * 3];
    const ny = accum[i * 3 + 1];
    const nz = accum[i * 3 + 2];
    const length = Math.hypot(nx, ny, nz);
    const fallback = primitive.normals ? readNormalUnit(bin, primitive.normals, i, 1) : 0;
    if (length > 1e-12) {
      writeNormal(bin, primitive.normals, i, 0, nx / length);
      writeNormal(bin, primitive.normals, i, 1, ny / length);
      writeNormal(bin, primitive.normals, i, 2, nz / length);
    } else {
      writeNormal(bin, primitive.normals, i, 0, 0);
      writeNormal(bin, primitive.normals, i, 1, fallback || 1);
      writeNormal(bin, primitive.normals, i, 2, 0);
    }
  }
  if (Array.isArray((primitive.normals.accessor as any).min)) (primitive.normals.accessor as any).min = [-1, -1, -1];
  if (Array.isArray((primitive.normals.accessor as any).max)) (primitive.normals.accessor as any).max = [1, 1, 1];
}

function smoothPositions(primitive: Primitive, bin: Buffer, passes: number): void {
  const count = primitive.positions.count;
  const positions = new Float64Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    positions[i * 3] = readComponent(bin, primitive.positions, i, 0);
    positions[i * 3 + 1] = readComponent(bin, primitive.positions, i, 1);
    positions[i * 3 + 2] = readComponent(bin, primitive.positions, i, 2);
  }
  // Neighbour lists from the triangle edges.
  const sums = new Float64Array(count * 3);
  const counts = new Uint32Array(count);
  for (let pass = 0; pass < passes; pass += 1) {
    sums.fill(0);
    counts.fill(0);
    for (let t = 0; t < primitive.triangles; t += 1) {
      const [a, b, c] = corners(primitive, bin, t);
      for (const [p, q] of [[a, b], [b, c], [c, a]] as Array<[number, number]>) {
        sums[p * 3] += positions[q * 3];
        sums[p * 3 + 1] += positions[q * 3 + 1];
        sums[p * 3 + 2] += positions[q * 3 + 2];
        counts[p] += 1;
        sums[q * 3] += positions[p * 3];
        sums[q * 3 + 1] += positions[p * 3 + 1];
        sums[q * 3 + 2] += positions[p * 3 + 2];
        counts[q] += 1;
      }
    }
    const next = new Float64Array(positions);
    for (let i = 0; i < count; i += 1) {
      if (!counts[i]) continue;
      // A half-step toward the neighbour average keeps the volume and softens seams.
      const strength = pass === 0 ? 0.5 : 0.42;
      for (let axis = 0; axis < 3; axis += 1) {
        const average = sums[i * 3 + axis] / counts[i];
        next[i * 3 + axis] = positions[i * 3 + axis] + (average - positions[i * 3 + axis]) * strength;
      }
    }
    positions.set(next);
  }
  for (let i = 0; i < count; i += 1) {
    writeComponent(bin, primitive.positions, i, 0, positions[i * 3]);
    writeComponent(bin, primitive.positions, i, 1, positions[i * 3 + 1]);
    writeComponent(bin, primitive.positions, i, 2, positions[i * 3 + 2]);
  }
  recomputeNormals(primitive, bin);
}

function blend(rgb: [number, number, number], toward: [number, number, number], amount: number): [number, number, number] {
  return [
    rgb[0] * (1 - amount) + toward[0] * amount,
    rgb[1] * (1 - amount) + toward[1] * amount,
    rgb[2] * (1 - amount) + toward[2] * amount,
  ];
}

function applyPaint(primitives: Primitive[], json: Gltf, bin: Buffer, op: { rgb: [number, number, number]; strength: number } | { factor: number }): void {
  const hasColours = primitives.some((primitive) => primitive.colours && primitive.colours.count === primitive.positions.count);
  if (hasColours) {
    for (const primitive of primitives) {
      if (!primitive.colours || primitive.colours.count !== primitive.positions.count) continue;
      for (let i = 0; i < primitive.positions.count; i += 1) {
        const current: [number, number, number] = [
          readUnit(bin, primitive.colours, i, 0),
          readUnit(bin, primitive.colours, i, 1),
          readUnit(bin, primitive.colours, i, 2),
        ];
        let next: [number, number, number];
        if ("rgb" in op) {
          const target: [number, number, number] = [op.rgb[0] / 255, op.rgb[1] / 255, op.rgb[2] / 255];
          next = blend(current, target, op.strength);
        } else if (op.factor < 1) {
          next = [current[0] * op.factor, current[1] * op.factor, current[2] * op.factor];
        } else {
          next = blend(current, [1, 1, 1], 1 - 1 / op.factor);
        }
        writeUnit(bin, primitive.colours, i, 0, next[0]);
        writeUnit(bin, primitive.colours, i, 1, next[1]);
        writeUnit(bin, primitive.colours, i, 2, next[2]);
      }
    }
    return;
  }
  // No vertex colours: edit the material's base colour. A base-colour texture multiplies the
  // factor, so a paint keeps that texture's detail with a strong tint instead of flattening it.
  let materials: any[] = Array.isArray(json.materials) ? json.materials : [];
  if (!materials.length) {
    materials = [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.05, roughnessFactor: 0.85 } }];
    json.materials = materials;
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh?.primitives ?? []) {
        if (typeof primitive.material !== "number") primitive.material = 0;
      }
    }
  }
  for (const primitive of primitives) {
    const material = primitive.material !== null ? materials[primitive.material] : null;
    if (!material) continue;
    const pbr = material.pbrMetallicRoughness ?? (material.pbrMetallicRoughness = {});
    const currentFactor = Array.isArray(pbr.baseColorFactor) ? pbr.baseColorFactor : [1, 1, 1, 1];
    const current: [number, number, number] = [Number(currentFactor[0]) || 0, Number(currentFactor[1]) || 0, Number(currentFactor[2]) || 0];
    const textured = pbr.baseColorTexture !== undefined;
    let next: [number, number, number];
    if ("rgb" in op) {
      const target: [number, number, number] = [op.rgb[0] / 255, op.rgb[1] / 255, op.rgb[2] / 255];
      next = textured
        ? [0.25 + target[0] * 0.75, 0.25 + target[1] * 0.75, 0.25 + target[2] * 0.75]
        : blend(current, target, op.strength);
    } else if (op.factor < 1) {
      next = [current[0] * op.factor, current[1] * op.factor, current[2] * op.factor];
    } else {
      next = blend(current, [1, 1, 1], 1 - 1 / op.factor);
    }
    pbr.baseColorFactor = [Math.min(1, next[0]), Math.min(1, next[1]), Math.min(1, next[2]), Number(currentFactor[3]) || 1];
  }
}

/**
 * Applies a word-based edit to an existing GLB. Returns new GLB bytes; the input buffer is not
 * changed. Throws an Error with a plain explanation when the note cannot be applied.
 */
export function editMeshGlb(glb: Buffer, change: string): MeshEditResult {
  const parsed = parseMeshEdit(change);
  const { json, bin: source } = parseGlb(glb);
  const bin = Buffer.from(source);
  const primitives = collectPrimitives(json, bin);
  const triangles = primitives.reduce((sum, primitive) => sum + primitive.triangles, 0);
  const before = bounds(primitives, bin);
  let wasTextured = false;

  for (const op of parsed.ops) {
    if (op.kind === "scale") {
      const sx = op.x;
      const sy = op.y;
      const sz = op.z;
      moveVertices(primitives, bin, (x, y, z) => [x * sx, y * sy, z * sz]);
      for (const primitive of primitives) {
        if (!primitive.normals || primitive.normals.count !== primitive.positions.count) continue;
        for (let i = 0; i < primitive.positions.count; i += 1) {
          const nx = readNormalUnit(bin, primitive.normals, i, 0) / sx;
          const ny = readNormalUnit(bin, primitive.normals, i, 1) / sy;
          const nz = readNormalUnit(bin, primitive.normals, i, 2) / sz;
          const length = Math.hypot(nx, ny, nz) || 1;
          writeNormal(bin, primitive.normals, i, 0, nx / length);
          writeNormal(bin, primitive.normals, i, 1, ny / length);
          writeNormal(bin, primitive.normals, i, 2, nz / length);
        }
      }
    } else if (op.kind === "rotate") {
      const box = bounds(primitives, bin);
      const cx = (box.min[0] + box.max[0]) / 2;
      const cy = (box.min[1] + box.max[1]) / 2;
      const cz = (box.min[2] + box.max[2]) / 2;
      const angle = (op.degrees * Math.PI) / 180;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const rotate = (x: number, y: number, z: number): [number, number, number] => {
        if (op.axis === "y") return [x * cos + z * sin, y, -x * sin + z * cos];
        if (op.axis === "x") return [x, y * cos - z * sin, y * sin + z * cos];
        return [x * cos - y * sin, x * sin + y * cos, z];
      };
      moveVertices(primitives, bin, (x, y, z) => {
        const [rx, ry, rz] = rotate(x - cx, y - cy, z - cz);
        return [rx + cx, ry + cy, rz + cz];
      });
      for (const primitive of primitives) {
        if (!primitive.normals || primitive.normals.count !== primitive.positions.count) continue;
        for (let i = 0; i < primitive.positions.count; i += 1) {
          const [nx, ny, nz] = rotate(readNormalUnit(bin, primitive.normals, i, 0), readNormalUnit(bin, primitive.normals, i, 1), readNormalUnit(bin, primitive.normals, i, 2));
          const length = Math.hypot(nx, ny, nz) || 1;
          writeNormal(bin, primitive.normals, i, 0, nx / length);
          writeNormal(bin, primitive.normals, i, 1, ny / length);
          writeNormal(bin, primitive.normals, i, 2, nz / length);
        }
      }
      // A turned or laid-down model goes back on the ground, so it does not sink below y = 0.
      const after = bounds(primitives, bin);
      const shift = after.min[1];
      if (shift !== 0) moveVertices(primitives, bin, (x, y, z) => [x, y - shift, z]);
    } else if (op.kind === "mirror") {
      const box = bounds(primitives, bin);
      const centreX = (box.min[0] + box.max[0]) / 2;
      const centreZ = (box.min[2] + box.max[2]) / 2;
      if (op.axis === "x") moveVertices(primitives, bin, (x, y, z) => [2 * centreX - x, y, z]);
      else moveVertices(primitives, bin, (x, y, z) => [x, y, 2 * centreZ - z]);
      for (const primitive of primitives) {
        // Mirroring turns faces inside out, so the winding order must flip back.
        if (primitive.indices) {
          for (let t = 0; t < primitive.triangles; t += 1) {
            const row = t * 3;
            const second = readComponent(bin, primitive.indices, row + 1, 0);
            const third = readComponent(bin, primitive.indices, row + 2, 0);
            writeComponent(bin, primitive.indices, row + 1, 0, third);
            writeComponent(bin, primitive.indices, row + 2, 0, second);
          }
        } else {
          throw new Error("That model has no index list, so it cannot be mirrored safely.");
        }
        if (primitive.normals && primitive.normals.count === primitive.positions.count) {
          for (let i = 0; i < primitive.positions.count; i += 1) {
            const axis = op.axis === "x" ? 0 : 2;
            writeNormal(bin, primitive.normals, i, axis, -readNormalUnit(bin, primitive.normals, i, axis));
          }
        }
      }
    } else if (op.kind === "smooth") {
      for (const primitive of primitives) smoothPositions(primitive, bin, op.passes);
    } else if (op.kind === "paint") {
      applyPaint(primitives, json, bin, op);
    } else if (op.kind === "shade") {
      applyPaint(primitives, json, bin, { factor: op.factor });
    } else if (op.kind === "ground") {
      const box = bounds(primitives, bin);
      if (box.min[1] !== 0) moveVertices(primitives, bin, (x, y, z) => [x, y - box.min[1], z]);
    } else if (op.kind === "center") {
      const box = bounds(primitives, bin);
      const dx = (box.min[0] + box.max[0]) / 2;
      const dz = (box.min[2] + box.max[2]) / 2;
      moveVertices(primitives, bin, (x, y, z) => [x - dx, y, z - dz]);
    }
  }

  // Every POSITION accessor carries min/max in glTF; they must describe the edited vertices.
  const final = bounds(primitives, bin);
  for (const primitive of primitives) {
    primitive.positions.accessor.min = [final.min[0], final.min[1], final.min[2]];
    primitive.positions.accessor.max = [final.max[0], final.max[1], final.max[2]];
  }
  wasTextured = (json.images?.length ?? 0) > 0 || primitives.some((primitive) => primitive.material !== null && json.materials?.[primitive.material]?.pbrMetallicRoughness?.baseColorTexture !== undefined);
  if (Array.isArray(json.buffers) && json.buffers[0]) json.buffers[0].byteLength = bin.length;
  const packed = packGlb(json, bin);
  return {
    glb: packed,
    applied: parsed.ops.map((op) => op.label),
    summary: parsed.summary,
    size: {
      x: Math.round((final.max[0] - final.min[0]) * 1000) / 1000,
      y: Math.round((final.max[1] - final.min[1]) * 1000) / 1000,
      z: Math.round((final.max[2] - final.min[2]) * 1000) / 1000,
    },
    triangles,
    wasTextured,
  };
}
