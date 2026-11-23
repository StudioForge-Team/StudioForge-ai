import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  appendMeshTraining,
  buildMeshBrief,
  cleanMeshPrompt,
  readMeshTraining,
} from "../dist-electron/meshUnderstanding.js";
import { imagePrompt } from "../dist-electron/meshGeneratorImage.js";

test("the 3D tool prompt is a description, not a request", () => {
  assert.equal(cleanMeshPrompt("  make me a   rusted axe please "), "rusted axe");
  assert.equal(cleanMeshPrompt("build a low-poly fox"), "low-poly fox");
  assert.equal(cleanMeshPrompt("Can you create a crystal crab?"), "crystal crab");
  assert.equal(cleanMeshPrompt("give me a wooden crate"), "wooden crate");
  // No leading verb to remove: the description is left alone.
  assert.equal(cleanMeshPrompt("a four-legged stone golem"), "a four-legged stone golem");
  assert.equal(cleanMeshPrompt(""), "");
  // A bare verb is kept rather than returning nothing.
  assert.equal(cleanMeshPrompt("build"), "build");
});

test("mesh brief turns a creature prompt into construction and look direction", () => {
  const brief = buildMeshBrief("a red dragon with horns and folded wings");
  assert.equal(brief.category, "Creature");
  assert.match(brief.subject, /dragon/i);
  assert.ok(brief.construction.some((line) => /wings/i.test(line)), "wings are part of the build");
  assert.ok(brief.construction.some((line) => /horns/i.test(line)), "horns are part of the build");
  assert.ok(brief.look.some((line) => /red/i.test(line)), "red is part of the look");
  assert.match(brief.referencePrompt, /full body/i);
  assert.match(brief.referencePrompt, /no text/i);
  assert.match(brief.referencePrompt, /one subject only/i);
});

test("a fox gets a full-body animal brief instead of a humanoid costume", () => {
  const brief = buildMeshBrief("a red fox");
  assert.equal(brief.subject, "red fox");
  assert.equal(brief.category, "Creature");
  assert.equal(brief.quadruped, true);
  assert.match(brief.identity, /four-legged/i);
  assert.ok(brief.construction.some((line) => /four legs/i.test(line)));
  const prompt = imagePrompt("a red fox", null, brief);
  assert.match(prompt, /full-body red fox/i);
  assert.match(prompt, /direct side profile/i);
  assert.match(prompt, /all four legs clearly separated/i);
  assert.doesNotMatch(prompt, /head to shoes/i);
  assert.equal(buildMeshBrief("a horse").subject, "horse");
});

test("a horse head request stays a portrait, not a four-legged animal", () => {
  const brief = buildMeshBrief("a horse head sculpture");
  assert.equal(brief.quadruped, false);
  const prompt = imagePrompt("a horse head sculpture", null, brief);
  assert.match(prompt, /close-up head-and-neck/i);
  assert.doesNotMatch(prompt, /all four legs/i);
});

test("mesh brief knows John Pork's character and outfit", () => {
  const brief = buildMeshBrief("jhon pork");
  assert.equal(brief.category, "Character");
  assert.equal(brief.subject, "John Pork");
  assert.match(brief.identity, /pig head/i);
  assert.match(brief.identity, /red flannel/i);
  assert.match(brief.identity, /blue jeans/i);
  assert.ok(brief.construction.some((line) => /smartphone/i.test(line)));
  assert.ok(brief.look.some((line) => /red flannel/i.test(line)));
});

test("a generic pig-headed man keeps the clothing the user typed", () => {
  const brief = buildMeshBrief("a pig-headed man in a black suit");
  assert.equal(brief.category, "Character");
  assert.equal(brief.subject, "pig-headed man");
  assert.match(brief.identity, /pig head/i);
  assert.doesNotMatch(brief.identity, /red flannel|blue jeans/i);
  const prompt = imagePrompt("a pig-headed man in a black suit", null, brief);
  assert.match(prompt, /black suit/i);
  assert.doesNotMatch(prompt, /red flannel|casual shirt and jeans/i);
});

test("the painter asks for John Pork's canonical outfit", () => {
  const brief = buildMeshBrief("jhon pork");
  const prompt = imagePrompt("jhon pork", null, brief);
  assert.match(prompt, /red flannel/i);
  assert.match(prompt, /blue jeans/i);
  assert.match(prompt, /smartphone/i);
});

test("the prompt decides the category, not incidental reference wording", () => {
  const brief = buildMeshBrief("a sword", {
    title: "Sword",
    extract: "A sword is a bladed weapon used by a human in battle.",
    source: "Wikipedia",
  });
  assert.equal(brief.category, "Weapon");
});

test("mesh brief gives a weapon its own construction rules", () => {
  const brief = buildMeshBrief("a golden sword with a ruby gem");
  assert.equal(brief.category, "Weapon");
  assert.ok(brief.construction.some((line) => /grip, guard and blade/i.test(line)));
  assert.ok(brief.construction.some((line) => /gem/i.test(line)));
  assert.ok(brief.look.some((line) => /gold/i.test(line)));
  assert.ok(brief.avoid.some((line) => /hand/i.test(line)));
});

test("the brief carries a senior modeler's plan and deliberate PBR finish", () => {
  const sword = buildMeshBrief("a golden sword with a ruby gem");
  assert.equal(sword.workflow.length, 5);
  assert.equal(sword.workflow[0].title, "Blockout");
  assert.ok(sword.finish.metallic > 0.5);
  assert.match(sword.finish.note, /metal/i);
  assert.match(sword.referencePrompt, /neutral studio/i);
  assert.match(sword.referencePrompt, /no hard cast shadow/i);

  const cloth = buildMeshBrief("a red fabric cloak");
  assert.ok(cloth.finish.roughness > 0.8);
  assert.match(cloth.finish.note, /matte/i);
});

test("the reference painter asks for a neutral studio presentation", () => {
  const prompt = imagePrompt("a red dragon", null);
  assert.match(prompt, /even soft key and fill/i);
  assert.match(prompt, /no dramatic shadows/i);
  assert.match(prompt, /no watermark, no logo\.$/i);
  assert.ok(prompt.length <= 3_000);
});

test("an ordinary prop gets a short product-shot reference", () => {
  const brief = buildMeshBrief("a low-poly blue sword", null);
  const prompt = imagePrompt("a blue sword", null, brief);
  assert.match(prompt, /single complete blue sword/i);
  assert.match(prompt, /clean side view/i);
  assert.match(prompt, /low-poly game asset/i);
  assert.doesNotMatch(prompt, /Design brief:/);
  assert.ok(prompt.length < 600, `the prop prompt should stay a product shot, got ${prompt.length} characters`);
});

test("a correction is retrieved for similar subjects and only those", () => {
  const corrected = {
    id: "correction-1",
    prompt: "red dragon with wings",
    subject: "red dragon",
    category: "Creature",
    verdict: "corrected",
    notes: "make the wings larger and the snout shorter",
    look: ["red scales"],
    construction: ["one dragon"],
    createdAt: 1,
  };
  const learned = buildMeshBrief("a red dragon with horns", null, [corrected]);
  assert.equal(learned.learned, 1);
  assert.match(learned.referencePrompt, /wings larger/i);
  assert.ok(learned.construction.some((line) => /wings larger/i.test(line)));

  const unrelated = buildMeshBrief("a golden sword", null, [corrected]);
  assert.equal(unrelated.learned, 0);
  assert.doesNotMatch(unrelated.referencePrompt, /wings larger/i);
});

test("approved examples carry their look into similar prompts", () => {
  const approved = {
    id: "approved-1",
    prompt: "a wooden mug",
    subject: "wooden mug",
    category: "Vessel",
    verdict: "approved",
    notes: "",
    look: ["dark walnut wood", "brass rim"],
    construction: ["one vessel with a handle"],
    createdAt: 2,
  };
  const brief = buildMeshBrief("a wooden mug", null, [approved]);
  assert.equal(brief.learned, 1);
  assert.match(brief.referencePrompt, /dark walnut wood/i);
  assert.match(brief.referencePrompt, /brass rim/i);
});

test("compound subjects are classified by their head noun", () => {
  const truck = buildMeshBrief("a monster truck");
  assert.equal(truck.category, "Vehicle");
  assert.match(truck.construction.join(" "), /chassis|wheels/i);

  const sword = buildMeshBrief("a dragon sword");
  assert.equal(sword.category, "Weapon");
  assert.match(sword.construction.join(" "), /grip|guard|blade/i);
});

test("a gun gets a firearm plan instead of a clarification prompt", () => {
  const gun = buildMeshBrief("a gun");
  assert.equal(gun.category, "Weapon");
  assert.equal(gun.reasoning.status, "ready");
  assert.match(gun.construction.join(" "), /barrel|receiver|trigger|grip/i);
});

test("teaching examples persist locally and replace identical duplicates", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-mesh-training-"));
  const file = path.join(directory, "mesh-training.json");
  const example = {
    id: "example-1",
    prompt: "a red dragon",
    subject: "red dragon",
    category: "Creature",
    verdict: "corrected",
    notes: "keep the wings folded",
    look: ["red scales"],
    construction: ["one dragon"],
    createdAt: 10,
  };
  try {
    appendMeshTraining(file, example);
    const saved = appendMeshTraining(file, { ...example, id: "example-2", createdAt: 11 });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, "example-2");
    const read = readMeshTraining(file);
    assert.equal(read.length, 1);
    assert.equal(read[0].notes, "keep the wings folded");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("missing or damaged training stores are treated as empty", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "studioforge-mesh-training-bad-"));
  const file = path.join(directory, "mesh-training.json");
  try {
    assert.deepEqual(readMeshTraining(file), []);
    fs.writeFileSync(file, "{not json", "utf8");
    assert.deepEqual(readMeshTraining(file), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
