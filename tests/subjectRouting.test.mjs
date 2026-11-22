import assert from "node:assert/strict";
import test from "node:test";
import { planPromptField, planShapes } from "../dist-electron/meshMaker.js";
import { classifyDescription, dictionaryCategory } from "../dist-electron/worldKnowledge.js";

/** Family routing is the contract: a noun the app knows must never build as the wrong archetype. */
const ROUTES = [
  ["roblox noob", "avatar"],
  ["a minifig", "avatar"],
  ["a barista", "humanoid"],
  ["a zookeeper", "humanoid"],
  ["a knight", "humanoid"],
  ["a quokka", "quadruped"],
  ["a cheetah", "quadruped"],
  ["a pufferfish", "quadruped"],
  ["a saxophone", "instrument"],
  ["a trombone", "instrument"],
  ["a guitar", "instrument"],
  ["an espresso machine", "machine"],
  ["a jukebox", "machine"],
  ["a baguette", "food"],
  ["a croissant", "food"],
  ["a decanter", "vessel"],
  ["a teapot", "vessel"],
  ["a beret", "wearable"],
  ["a sombrero", "wearable"],
  ["a lighthouse", "building"],
  ["a windmill", "building"],
  ["a skyscraper", "building"],
  ["a gondola", "boat"],
  ["a sailing boat", "boat"],
  ["a rapier", "weapon"],
  ["a sword", "weapon"],
  ["a willow", "tree"],
  ["a mushroom", "mushroom"],
  ["a wooden chair", "furniture"],
  ["a sports car", "vehicle"],
];

test("a broad table of nouns routes to the right archetype", () => {
  for (const [prompt, family] of ROUTES) {
    const plan = planShapes(prompt, "Balanced", { generic: true });
    assert.ok(plan, `${prompt} produced no plan at all`);
    assert.equal(plan.family, family, `${prompt} built as ${plan.family}`);
    assert.ok(plan.shapes.length >= 4, `${prompt} produced ${plan.shapes.length} parts`);
  }
});

test("every noun gets a deliberate plan, including ones nobody has heard of", () => {
  for (const prompt of ["xyzzy", "a blob of goo", "a flibbertigibbet", "some glorp"]) {
    const plan = planShapes(prompt, "Balanced", { generic: true });
    assert.ok(plan, `${prompt} must still produce a plan`);
    assert.equal(plan.family, "object");
    assert.ok(plan.shapes.some((shape) => shape.name === "Base"));
    assert.ok(plan.shapes.some((shape) => shape.name === "Body"));
  }
});

test("a roblox avatar is a blocky person, not a knight in armour", () => {
  const plan = planShapes("roblox noob", "Balanced", { generic: true });
  const names = plan.shapes.map((shape) => shape.name);
  for (const part of ["Head", "Torso", "ArmL", "ArmR", "LeftLeg", "RightLeg", "EyeL", "EyeR", "Mouth"]) {
    assert.ok(names.includes(part), `expected a ${part}, got ${names.join(",")}`);
  }
  assert.ok(!names.some((name) => /helmet|paulдрон|tabard|visor/i.test(name)), "a noob wears no armour");
  // R6 proportions: the legs and torso are two units tall, the head one.
  const head = plan.shapes.find((shape) => shape.name === "Head");
  const torso = plan.shapes.find((shape) => shape.name === "Torso");
  assert.ok(head && torso);
  const headHeight = head.max[1] - head.min[1];
  const torsoHeight = torso.max[1] - torso.min[1];
  assert.ok(torsoHeight > headHeight * 1.6, `torso ${torsoHeight} should be about twice the head ${headHeight}`);
});

test("occupation and instrument endings classify words outside the lexicon", () => {
  assert.equal(dictionaryCategory("a puppeteer"), "Character");
  assert.equal(dictionaryCategory("a zookeeper"), "Character");
  assert.equal(dictionaryCategory("a barometer"), "Prop");
  assert.equal(dictionaryCategory("a synthesizer"), "Prop");
  // A tool is not an occupation just because it ends in -er.
  assert.notEqual(dictionaryCategory("a toaster"), "Character");
});

test("a description classifies a subject the word lists do not know", () => {
  assert.equal(classifyDescription("The quokka is a small macropod, a species of marsupial found in Australia."), "Creature");
  assert.equal(classifyDescription("A barista is a person who prepares and serves espresso coffee."), "Character");
  assert.equal(classifyDescription("The tower is a historic building and a landmark of the city."), "Building");
  assert.equal(classifyDescription("A saxophone is a brass instrument played with a reed."), "Prop");
  assert.equal(classifyDescription("It is a type of pastry made from flour, butter and sugar."), "Food");
  assert.equal(classifyDescription("zzz"), null);
});

test("the reference description routes an unknown prompt before the fallback object", () => {
  const prompt = "a wobblesworth";
  const bare = planShapes(prompt, "Balanced", { generic: true });
  assert.equal(bare.family, "object", "without knowledge it must be the deliberate fallback");
  const known = planShapes(prompt, "Balanced", {
    generic: true,
    description: "A wobblesworth is a small appliance used in kitchens to heat food.",
  });
  assert.equal(known.family, "machine", "the description says what it is, so it builds as one");
  assert.ok(known.shapes.some((shape) => shape.name === "Screen"));
});

test("the field plan follows the same route", () => {
  const plan = planPromptField("a roblox noob", "Balanced", 32, { generic: true });
  assert.ok(plan);
  assert.equal(plan.family, "avatar");
  assert.ok(plan.parts >= 10);
});
