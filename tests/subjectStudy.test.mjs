import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyStudyToShapes, planPromptField, planShapes } from "../dist-electron/meshMaker.js";
import { looksDescriptive, readReferenceCache, rememberReference } from "../dist-electron/reference.js";
import {
  EMPTY_LESSON,
  learnFromBuild,
  normalizePart,
  parseStudy,
  readColours,
  readMaterials,
  readScales,
  recordOutcome,
  studySubject,
  studySummary,
} from "../dist-electron/subjectStudy.js";

const reference = (title, extract) => ({ title, extract, source: "Wikipedia", url: "https://example.test/page" });
const studyOf = (prompt, extract, title = "Subject") => parseStudy(prompt, reference(title, extract));

/** A part with the shape fields the planner uses; the paint and distance are never inspected here. */
const shape = (name, surface, min, max) => ({
  name,
  surface,
  min,
  max,
  paint: () => [200, 200, 200],
  sdf: () => -0.01,
});

const response = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/** A stand-in for the keyless lookups, so the study loop is tested without the network. */
function wikipediaStub(title, summary, body) {
  const calls = { count: 0 };
  const fetchImpl = async (url) => {
    calls.count += 1;
    const text = String(url);
    if (text.includes("list=search")) return response({ query: { search: [{ title }] } });
    if (text.includes("rest_v1/page/summary")) return response({ title, extract: summary, description: "test subject" });
    return response({ query: { pages: { 1: { extract: body } } } });
  };
  return { calls, fetchImpl };
}

test("part words compare in their singular form", () => {
  assert.equal(normalizePart("wings"), "wing");
  assert.equal(normalizePart("WingL"), "wingl");
  assert.equal(normalizePart("antennae"), "antennae");
  assert.equal(normalizePart("ladybirds"), "ladybird");
});

test("a material is tied to the part the description puts it on", () => {
  const materials = readMaterials("A wishing well is a stone ring with wooden posts. The roof is made of thatch.");
  const bySurface = (surface) => materials.filter((fact) => fact.surface === surface).map((fact) => fact.part);
  // "stone ring" and "wooden posts" are adjectives before their noun: the nearest part after.
  assert.deepEqual(bySurface("stone"), ["ring"]);
  assert.deepEqual(bySurface("wood"), ["post"]);
  // "the roof is made of thatch" is a predicate: the part came first.
  assert.deepEqual(bySurface("roof"), ["roof"]);
});

test("a material with no part nearby belongs to the subject, not to a neighbour", () => {
  const materials = readMaterials("The sculpture is carved from granite and stands in a park with benches.");
  assert.equal(materials[0].surface, "stone");
  assert.equal(materials[0].part, null);
});

test("a stated ratio becomes a size the planner can apply", () => {
  const scales = readScales("The wingspan is twice the body length in most species.");
  assert.equal(scales.length, 1);
  assert.equal(scales[0].part, "wing");
  assert.equal(scales[0].factor, 2);
  // “Long” is measured on the part's own longest axis; the body is the comparison.
  assert.equal(scales[0].axis, "longest");
  assert.equal(scales[0].relativeTo, "body");

  const tall = readScales("The legs are half as tall as the body.");
  assert.equal(tall[0].part, "leg");
  assert.equal(tall[0].factor, 0.5);
  assert.equal(tall[0].axis, "y");
});

test("colours are reported in the order the description names them", () => {
  assert.deepEqual(readColours("Adults are yellow with black bands and grey wings."), ["black", "yellow", "grey"].sort((a, b) => {
    const text = "Adults are yellow with black bands and grey wings.";
    return text.search(new RegExp(a)) - text.search(new RegExp(b));
  }));
});

test("studied facts reach the plan and are reported on the result", () => {
  const study = studyOf("a cottage", "The walls are stone and the roof is made of wood.", "Cottage");
  const plan = planPromptField("a cottage", "Balanced", 32, {
    study: { study, lesson: { ...EMPTY_LESSON, strength: 1 } },
  });
  assert.ok(plan, "a cottage has an authored plan");
  assert.ok(plan.studied.some((fact) => /wood on the roof/.test(fact)), `expected the roof fact, got ${plan.studied}`);
});

test("a studied material changes only the part it names", () => {
  const study = studyOf("a well", "The roof is made of stone.", "Wishing well");
  const shaped = [
    shape("Roof", "wood", [-0.4, 1, -0.4], [0.4, 1.3, 0.4]),
    shape("PostL", "wood", [-0.3, 0.4, -0.3], [-0.24, 1.05, -0.24]),
  ];
  const result = applyStudyToShapes(shaped, { study, lesson: { ...EMPTY_LESSON, strength: 1 } });
  assert.equal(result.shapes[0].surface, "stone");
  assert.equal(result.shapes[1].surface, "wood");
  assert.deepEqual(result.applied, ["stone on the roof"]);
});

test("a studied ratio is blended by how far the book has learned to trust it", () => {
  const study = { ...studyOf("a bee", "The wings are broad."), scales: [{ part: "wing", factor: 2, axis: "x", evidence: "twice" }], materials: [] };
  const wing = () => shape("WingL", "membrane", [0, 1, 0], [0.2, 1.02, 0.2]);
  const at = (strength) => applyStudyToShapes([wing()], { study, lesson: { ...EMPTY_LESSON, strength } }).shapes[0].max[0];
  // Centre 0.1: full strength doubles the half-width to 0.3, the starting share reaches 0.26.
  assert.equal(Number(at(1).toFixed(3)), 0.3);
  assert.equal(Number(at(0.6).toFixed(3)), 0.26);
});

test("each build walks the applied strength toward what scores best, then holds", () => {
  let lesson = { ...EMPTY_LESSON };
  lesson = learnFromBuild(lesson, 0.52, 1);
  assert.equal(lesson.runs, 1);
  assert.equal(lesson.strength, 0.8, "a build that beats the best keeps walking up");
  assert.equal(lesson.bestScore, 0.52);
  lesson = learnFromBuild(lesson, 0.6, 2);
  assert.equal(lesson.strength, 1, "still improving, still rising (clamped at 1)");
  // A tie at the ceiling holds instead of oscillating.
  lesson = learnFromBuild(lesson, 0.6, 3);
  assert.equal(lesson.strength, 1);
  assert.equal(lesson.runs, 3);
  // A drop reverses and takes a smaller step, without lowering the recorded best.
  lesson = learnFromBuild(lesson, 0.4, 4);
  assert.equal(lesson.bestScore, 0.6);
  assert.equal(lesson.direction, -1);
  assert.ok(lesson.strength < 1);
  assert.ok(lesson.step < 0.2);
  // The floor holds when the climb turns downward at the bottom.
  const low = learnFromBuild({ ...EMPTY_LESSON, strength: 0.2, bestScore: 0.9, direction: 1 }, 0.2, 5);
  assert.equal(low.strength, 0.2);
  assert.equal(low.direction, -1);
});

test("a fact the recipe already satisfies is declined instead of inflating a part", () => {
  // A mushroom's cap is already several stem-widths wide, so “twice as wide as the stem” is met.
  const study = studyOf("a mushroom", "A mushroom has a cap on a stem. The cap is twice as wide as the stem.", "Mushroom");
  const bare = planShapes("a mushroom", "Balanced", { generic: true });
  const studied = planShapes("a mushroom", "Balanced", { generic: true, study: { study, lesson: { ...EMPTY_LESSON, strength: 1 } } });
  assert.ok(bare && studied);
  assert.ok(!studied.studied.some((fact) => fact.startsWith("cap")), `the cap fact should be declined, got ${studied.studied}`);
  const cap = (plan) => plan.shapes.find((shape) => shape.name === "Cap");
  assert.equal(cap(studied).max[0], cap(bare).max[0]);
});

test("a span stated against the body widens the span, not just one part", () => {
  const study = studyOf("a bee", "The wingspan is twice the body length.", "Bumblebee");
  const plan = planShapes("a bee", "Balanced", { generic: true, study: { study, lesson: { ...EMPTY_LESSON, strength: 1 } } });
  const bare = planShapes("a bee", "Balanced", { generic: true });
  assert.ok(plan && bare);
  const span = (shapes) => {
    const wings = shapes.filter((shape) => /wing/i.test(shape.name));
    return Math.max(...wings.map((w) => w.max[0])) - Math.min(...wings.map((w) => w.min[0]));
  };
  assert.ok(plan.studied.some((fact) => fact.startsWith("wing")), `expected the wing fact, got ${plan.studied}`);
  assert.ok(span(plan.shapes) > span(bare.shapes) * 1.6, `span should grow toward target, ${span(bare.shapes)} -> ${span(plan.shapes)}`);
});

test("a throttled Wikipedia is retried and still yields the description", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-study-"));
  const file = path.join(directory, "mesh-study.json");
  let searches = 0;
  const fetchImpl = async (url) => {
    const text = String(url);
    if (text.includes("list=search")) {
      searches += 1;
      if (searches === 1) return new Response("too many requests", { status: 429, headers: { "retry-after": "0" } });
      return response({ query: { search: [{ title: "Wishing well" }] } });
    }
    if (text.includes("rest_v1/page/summary")) {
      return response({ title: "Wishing well", extract: "A wishing well is a small structure built over a well.", description: "structure" });
    }
    return response({ query: { pages: { 1: { extract: "== Description == The well has a stone ring and a thatched roof." } } } });
  };
  const found = await studySubject("a wishing well", { studyFile: file, fetchImpl });
  assert.ok(found, "a 429 must not lose the lookup");
  assert.equal(searches, 2, "the throttled request is retried once");
  assert.ok(found.record.study.materials.some((fact) => fact.surface === "roof"), `expected the thatch fact, got ${JSON.stringify(found.record.study.materials)}`);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("a bare abstract is enriched from search snippets so the study still applies facts", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-study-"));
  const file = path.join(directory, "mesh-study.json");
  const fetchImpl = async (url) => {
    const text = String(url);
    if (text.includes("en.wikipedia.org")) return new Response("nope", { status: 404 });
    if (text.includes("api.duckduckgo.com")) {
      return response({ Heading: "Wishing well", AbstractText: "A wishing well is a structure built over a well.", AbstractURL: "https://example.test/well", Image: "" });
    }
    return new Response(
      `<a class="result__a" href="https://example.test/a">Wishing well</a><a class="result__snippet">A stone well usually has a thatched roof over the windlass.</a>`,
      { status: 200, headers: { "content-type": "text/html" } },
    );
  };
  const found = await studySubject("a wishing well", { studyFile: file, fetchImpl });
  assert.ok(found);
  assert.ok(looksDescriptive(found.record.study.extract), "the bare abstract must be enriched");
  const plan = planPromptField("a wishing well", "Balanced", 32, { study: { study: found.record.study, lesson: { ...EMPTY_LESSON, strength: 1 } } });
  assert.ok(plan && plan.studied.length > 0, `the enriched study should apply a fact, got ${JSON.stringify(plan?.studied)}`);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("a bare lookup does not overwrite a description already in the cache", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-ref-"));
  const file = path.join(directory, "knowledge.json");
  rememberReference(file, "wishing well", {
    title: "Wishing well",
    extract: "The well has a stone ring and a wooden roof over the bucket.",
    source: "Wikipedia",
  });
  rememberReference(file, "wishing well", { title: "Wishing well", extract: "A structure built over a well.", source: "DuckDuckGo" });
  const cached = readReferenceCache(file)[0];
  assert.match(cached.reference.extract, /stone ring/, "the thinner lookup must not replace what was learned");
  fs.rmSync(directory, { recursive: true, force: true });
});

test("a subject is studied once, then recalled from the book", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-study-"));
  const file = path.join(directory, "mesh-study.json");
  const { calls, fetchImpl } = wikipediaStub(
    "Bumblebee",
    "Bumblebees are yellow and black flying insects.",
    "== Description == The body is furry. The wings are translucent membranes.",
  );
  const first = await studySubject("a bumblebee", { studyFile: file, fetchImpl, now: () => 1 });
  assert.ok(first);
  assert.equal(first.fromMemory, false);
  assert.equal(first.record.study.title, "Bumblebee");
  // The description's translucency is read as the wings' material, not the body's.
  assert.ok(first.record.study.materials.some((fact) => fact.surface === "membrane" && fact.part === "wing"));
  const lookups = calls.count;
  assert.ok(lookups > 0);

  const second = await studySubject("a bumblebee", { studyFile: file, fetchImpl, now: () => 2 });
  assert.ok(second);
  assert.equal(second.fromMemory, true, "the second prompt must not use the network");
  assert.equal(calls.count, lookups);
  assert.equal(studySummary(second.record.study).length > 0, true);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("a damaged study book is empty rather than fatal, and is rewritten by the next study", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-study-"));
  const file = path.join(directory, "mesh-study.json");
  fs.writeFileSync(file, "{ this is not json");
  const { fetchImpl } = wikipediaStub("Owl", "Owls are birds of prey with large eyes.", "== Description == Feathers are brown.");
  const found = await studySubject("an owl", { studyFile: file, fetchImpl });
  assert.ok(found);
  assert.equal(found.fromMemory, false);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.version, 1);
  assert.ok(Object.keys(saved.subjects).length >= 1);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("a name that resolves to a place named after the object is re-searched by its head noun", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-study-"));
  const file = path.join(directory, "mesh-study.json");
  const fetchImpl = async (url) => {
    const text = String(url);
    if (text.includes("list=search")) {
      if (text.includes(encodeURIComponent("stone well"))) {
        return response({ query: { search: [{ title: "Stone Well, South Australia" }] } });
      }
              return response({ query: { search: [{ title: "Well" }] } });
    }
    if (text.includes("rest_v1/page/summary")) {
      const title = decodeURIComponent(text.split("/summary/")[1]);
      return response({ title, extract: `${title} is a structure built to reach water.`, description: "test subject" });
    }
    return response({ query: { pages: { 1: { extract: "== Description == A stone-lined shaft with a wooden winch." } } } });
  };
  const found = await studySubject("a stone well", { studyFile: file, fetchImpl });
  assert.ok(found);
  assert.equal(found.record.study.title, "Well", "a place named Stone Well is not the object asked for");
  fs.rmSync(directory, { recursive: true, force: true });
});

test("build outcomes are only recorded for a subject that was studied", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-study-"));
  const file = path.join(directory, "mesh-study.json");
  const { fetchImpl } = wikipediaStub("Bumblebee", "Bumblebees are yellow and black.", "== Description == The wings are translucent.");
  await studySubject("a bumblebee", { studyFile: file, fetchImpl });
  const recorded = recordOutcome(file, "a bumblebee", {
    score: 0.61,
    detail: "Balanced",
    triangles: 12_000,
    parts: 28,
    applied: ["membrane on the wing"],
  });
  assert.ok(recorded);
  assert.equal(recorded.lesson.runs, 1);
  assert.equal(recorded.builds.length, 1);
  assert.equal(recorded.builds[0].score, 0.61);
  assert.equal(recordOutcome(file, "a toaster", { score: 0.5, detail: "Balanced", triangles: 1, parts: 1, applied: [] }), null);
  fs.rmSync(directory, { recursive: true, force: true });
});
