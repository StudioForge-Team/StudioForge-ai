/**
 * Measures what the study step is worth.
 *
 * For each subject prompt it builds the model twice — once with the studied facts applied, once
 * without them — and scores both on the same rubric:
 *
 *   materials  does the part the description names carry the material it names, and does that
 *              material actually reach the baked mesh (a per-vertex `_MATERIAL` code)?
 *   proportion how close the studied part is to the size the description states, measured as the
 *              ratio of the built part to the recipe's own part (so a fact of "twice as long"
 *              scores the untouched recipe 0.5 and the correct build 1.0);
 *   structure  the app's own silhouette-independent mesh score (scoreMeshShape), which catches a
 *              study that follows the text but breaks the model.
 *
 * likeness = 0.75 * facts + 0.25 * structure
 *
 * The study fixtures are the kind of sentence a Wikipedia description actually carries. Building
 * them from fixtures keeps the run offline and repeatable; the live lookup is exercised separately
 * by tests/subjectStudy.test.mjs and by the app itself.
 *
 *   node scripts/study-benchmark.mjs            # table + aggregate
 *   node scripts/study-benchmark.mjs --repeat   # also the repeated-build learning run
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateOwnModel } from "../dist-electron/ownVoxelModel.js";
import { planShapes, studyPartMatches, surfaceCodeOf } from "../dist-electron/meshMaker.js";
import { scoreMeshShape } from "../dist-electron/meshRevision.js";
import {
  EMPTY_LESSON,
  parseStudy,
  readStudyBook,
  recordOutcome,
  rememberStudy,
  studySummary,
} from "../dist-electron/subjectStudy.js";

const DETAIL = "Balanced";

/** subject prompt, page title, and the kind of description the lookup returns. */
const PROMPTS = [
  {
    prompt: "a bumblebee",
    title: "Bumblebee",
    extract: "Bumblebees are plump, hairy insects with black and yellow bands. The wingspan is twice the body length. The wings are translucent membranes with a network of veins.",
  },
  {
    prompt: "a cozy cottage",
    title: "Cottage",
    extract: "A cottage is a small house with stone walls and a steep roof. In this one the walls are stone and the roof is made of wooden planks.",
  },
  {
    prompt: "a stone well",
    title: "Wishing well",
    extract: "A wishing well is a stone ring with two upright posts. The roof is thatched with straw to keep the bucket dry.",
  },
  {
    prompt: "a wooden chair",
    title: "Chair",
    extract: "A wooden chair has four turned wooden legs. The seat is upholstered in cloth over a woven frame.",
  },
  {
    prompt: "a red dragon",
    title: "Dragon",
    extract: "Dragons are scaly reptiles with a long tail. The tail is twice as long as the body and ends in a spike.",
  },
  {
    prompt: "a mushroom",
    title: "Mushroom",
    extract: "A mushroom has a cap on a stem. The cap is twice as wide as the stem and carries gills underneath.",
  },
  {
    prompt: "a rabbit",
    title: "Rabbit",
    extract: "Rabbits are small mammals with long ears. The ears are twice as long as the head and stand upright.",
  },
  {
    prompt: "a sailing boat",
    title: "Sailing boat",
    extract: "A sailing boat has a hull, a cabin and a mast. The cabin is made of wood and the roof is cloth stretched over a frame.",
  },
  {
    prompt: "a sports car",
    title: "Sports car",
    extract: "A sports car is a low two-seat car. The chassis is made of steel and the roof is made of metal.",
  },
  {
    prompt: "a lighthouse",
    title: "Lighthouse",
    extract: "A lighthouse is a tower with a lantern at the top. The roof is made of metal to shed the weather.",
  },
];

/** Per-vertex material codes from the GLB the modeler emits (stored as bytes, not floats). */
function materialCodes(glb) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
  const binStart = 20 + jsonLength + 8;
  const primitive = json.meshes?.[0]?.primitives?.[0];
  const accessor = primitive?.attributes?._MATERIAL;
  if (accessor === undefined) return [];
  const meta = json.accessors[accessor];
  const view = json.bufferViews[meta.bufferView];
  const start = binStart + (view.byteOffset ?? 0) + (meta.byteOffset ?? 0);
  const size = meta.componentType === 5126 ? 4 : meta.componentType === 5123 ? 2 : 1;
  const codes = [];
  for (let i = 0; i < meta.count; i += 1) {
    const at = start + i * size;
    const raw = size === 4 ? glb.readFloatLE(at) : size === 2 ? glb.readUInt16LE(at) : glb.readUInt8(at);
    codes.push(Math.round(meta.normalized && size < 4 ? (raw / 255) * 255 : raw));
  }
  return codes;
}

const extents = (shapes, axis) => {
  if (!shapes.length) return 0;
  const lo = Math.min(...shapes.map((s) => s.min[axis]));
  const hi = Math.max(...shapes.map((s) => s.max[axis]));
  return hi - lo;
};

/** “Twice as wide as the stem” is satisfied at or above the stated size, not only exactly at it. */
const satisfied = (built, target) => (target > 0 ? Math.min(1, built / target) : 0);

/** Mirrors the planner: “long” is the part's own longest axis, “tall” is Y. */
const axisOf = (scale, shapes) => (scale.axis === "y" ? 1
  : scale.axis === "x" ? 0
    : scale.axis === "z" ? 2
      : [0, 1, 2].reduce((best, axis) => (extents(shapes, axis) > extents(shapes, best) ? axis : best), 0));

const matching = (parts, name) => parts.shapes.filter((shape) => studyPartMatches(shape.name, name));

function measure(prompt, study) {
  const application = study ? { study, lesson: { ...EMPTY_LESSON, strength: 1 } } : null;
  const plan = planShapes(prompt, DETAIL, { generic: true, ...(application ? { study: application } : {}) });
  const bare = planShapes(prompt, DETAIL, { generic: true });
  if (!plan || !bare) return null;
  const made = generateOwnModel(prompt, DETAIL, "smooth", undefined, undefined, undefined, undefined, undefined, application);
  const codes = new Set(materialCodes(made.glb));
  const structure = scoreMeshShape(made.glb, null, { parts: made.parts, triangles: made.triangles });

  const materials = study ? study.materials.filter((fact) => fact.part) : [];
  const materialScores = materials.map((fact) => {
    const shapes = matching(plan, fact.part);
    if (!shapes.length) return null; // the description named a part this subject does not have
    // “The cabin is wood” is met when the cabin is wood, even if the cabin's own roof is cloth.
    const rightSurface = shapes.some((shape) => shape.surface === fact.surface);
    const onMesh = codes.has(surfaceCodeOf(fact.surface));
    return rightSurface && onMesh ? 1 : 0;
  }).filter((score) => score !== null);

  const scales = study ? study.scales : [];
  const scaleScores = scales.map((scale) => {
    const onShapes = matching(plan, scale.part);
    const baseShapes = matching(bare, scale.part);
    if (!onShapes.length || !baseShapes.length) return null;
    const axis = axisOf(scale, baseShapes);
    // Measure against the part the description compares to, using the untouched recipe for the
    // reference size. Nothing here comes from the studied build, so a studied part that is too
    // small cannot score itself as correct.
    const against = scale.relativeTo ? matching(bare, scale.relativeTo) : [];
    const base = against.length ? extents(against, axis) : extents(matching(bare, scale.part), axis);
    const target = base * scale.factor;
    if (!(target > 0)) return null;
    return satisfied(extents(onShapes, axis), target);
  }).filter((score) => score !== null);

  const facts = [...materialScores, ...scaleScores];
  const factScore = facts.length ? facts.reduce((sum, value) => sum + value, 0) / facts.length : 0;
  return {
    plan,
    made,
    facts: facts.length,
    factScore,
    structure: structure.score,
    likeness: 0.75 * factScore + 0.25 * structure.score,
  };
}

function row(name, off, on) {
  const pct = (value) => `${(value * 100).toFixed(1)}%`;
  const delta = (on.likeness - off.likeness) * 100;
  return `${name.padEnd(18)} facts ${String(on.facts).padStart(2)}  likeness off ${pct(off.likeness)}  on ${pct(on.likeness)}  ${delta >= 0 ? "+" : ""}${delta.toFixed(1)} pts   structure ${pct(off.structure)}/${pct(on.structure)}`;
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);

const rows = [];
for (const entry of PROMPTS) {
  const study = parseStudy(entry.prompt, { title: entry.title, extract: entry.extract, source: "Wikipedia" });
  const off = measure(entry.prompt, null);
  const on = measure(entry.prompt, study);
  if (!off || !on) {
    console.log(`${entry.prompt.padEnd(18)} no plan — skipped`);
    continue;
  }
  rows.push({ name: entry.prompt, off, on, study });
  console.log(row(entry.prompt, off, on));
}

const studied = rows.filter(({ on }) => on.facts > 0);
const aggregate = {
  off: mean(rows.map(({ off }) => off.likeness)),
  on: mean(rows.map(({ on }) => on.likeness)),
  offStudied: mean(studied.map(({ off }) => off.likeness)),
  onStudied: mean(studied.map(({ on }) => on.likeness)),
  structureOff: mean(rows.map(({ off }) => off.structure)),
  structureOn: mean(rows.map(({ on }) => on.structure)),
};
console.log("");
console.log(`prompts ${rows.length} (${studied.length} with part-level facts)`);
console.log(`aggregate likeness      off ${(aggregate.off * 100).toFixed(1)}%  on ${(aggregate.on * 100).toFixed(1)}%   ${((aggregate.on - aggregate.off) * 100).toFixed(1)} pts`);
console.log(`aggregate where studied off ${(aggregate.offStudied * 100).toFixed(1)}%  on ${(aggregate.onStudied * 100).toFixed(1)}%   ${((aggregate.onStudied - aggregate.offStudied) * 100).toFixed(1)} pts`);
console.log(`aggregate structure     off ${(aggregate.structureOff * 100).toFixed(1)}%  on ${(aggregate.structureOn * 100).toFixed(1)}%   (a study must not break the mesh)`);

if (process.argv.includes("--repeat")) {
  console.log("\nrepeated builds of one prompt — the same path the app takes: recall the book, build,\nrecord the score, learn how hard to apply the studied facts next time.\n");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-repeat-"));
  const file = path.join(directory, "mesh-study.json");
  const entry = PROMPTS.find((item) => item.prompt === "a bumblebee");
  const study = parseStudy(entry.prompt, { title: entry.title, extract: entry.extract, source: "Wikipedia" });
  rememberStudy(file, study);
  console.log(`  studied: ${studySummary(study)}`);
  const key = Object.keys(readStudyBook(file).subjects)[0];
  let previous = 0;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    const lesson = readStudyBook(file).subjects[key].lesson;
    const plan = planShapes(entry.prompt, DETAIL, { generic: true, study: { study, lesson } });
    const bare = planShapes(entry.prompt, DETAIL, { generic: true });
    if (!plan || !bare) break;
    const scale = study.scales[0];
    const axis = axisOf(scale, matching(bare, scale.part));
    const against = scale.relativeTo ? matching(bare, scale.relativeTo) : [];
    const target = (against.length ? extents(against, axis) : extents(matching(bare, scale.part), axis)) * scale.factor;
    const built = extents(matching(plan, scale.part), axis);
    const score = satisfied(built, target);
    const made = generateOwnModel(entry.prompt, DETAIL, "smooth", undefined, undefined, undefined, undefined, undefined, { study, lesson });
    const structure = scoreMeshShape(made.glb, null, { parts: made.parts, triangles: made.triangles });
    const likeness = 0.75 * score + 0.25 * structure.score;
    console.log(`  attempt ${attempt}: study applied at ${Math.round(lesson.strength * 100)}%  wing ${(built / target * 100).toFixed(0)}% of the studied size  score ${(score * 100).toFixed(1)}%  likeness ${(likeness * 100).toFixed(1)}%${attempt > 1 ? `  (${likeness * 100 - previous * 100 >= 0 ? "+" : ""}${(likeness * 100 - previous * 100).toFixed(1)})` : ""}`);
    previous = likeness;
    recordOutcome(file, entry.prompt, { score, detail: DETAIL, triangles: made.triangles, parts: made.parts, applied: plan.studied });
  }
  const learned = readStudyBook(file).subjects[key].lesson;
  console.log(`  final: ${learned.runs} builds, study applied at ${Math.round(learned.strength * 100)}%, best ${(learned.bestScore * 100).toFixed(1)}%`);
  fs.rmSync(directory, { recursive: true, force: true });
}
