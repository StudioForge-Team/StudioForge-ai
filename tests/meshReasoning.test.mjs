import assert from "node:assert/strict";
import test from "node:test";
import { buildMeshBrief } from "../dist-electron/meshUnderstanding.js";

test("a vague request is stopped instead of being guessed", () => {
  const brief = buildMeshBrief("make it cool");
  assert.equal(brief.reasoning.status, "needs-clarification");
  assert.equal(brief.reasoning.confidence, 0.15);
  assert.match(brief.reasoning.clarification, /can't tell what to build/i);
  assert.ok(brief.reasoning.concerns.some((line) => /nothing was generated/i.test(line)));
});

test("an unknown name needs at least one visual detail", () => {
  const bare = buildMeshBrief("a zorblax");
  assert.equal(bare.reasoning.status, "needs-clarification");
  assert.match(bare.reasoning.clarification, /don't know "zorblax"/i);

  const detailed = buildMeshBrief("a zorblax with six legs and horns");
  assert.equal(detailed.reasoning.status, "ready");
  assert.ok(detailed.reasoning.confidence < 0.7);
  assert.ok(detailed.reasoning.assumptions.some((line) => /no published reference/i.test(line)));
});

test("bundled culture is grounded and high confidence", () => {
  const brief = buildMeshBrief("a skibidi toilet");
  assert.equal(brief.reasoning.status, "ready");
  assert.ok(brief.reasoning.confidence >= 0.9);
  assert.match(brief.reasoning.evidence, /bundled visual knowledge/i);
  assert.ok(brief.reasoning.checks.some((line) => /generic stand-in/i.test(line)));
});

test("a reference or uploaded image is enough for an unfamiliar name", () => {
  const reference = {
    title: "Quokka",
    extract: "A small macropod with a rounded face and brown fur.",
    source: "Wikipedia",
  };
  const withReference = buildMeshBrief("a zorblax", reference);
  assert.equal(withReference.reasoning.status, "ready");
  assert.match(withReference.reasoning.evidence, /Wikipedia reference/i);

  const uploaded = buildMeshBrief("a zorblax", null, [], { hasUploadedImage: true });
  assert.equal(uploaded.reasoning.status, "ready");
  assert.match(uploaded.reasoning.evidence, /uploaded reference image/i);
});

test("negated features and colours are not added just because the words appear", () => {
  const brief = buildMeshBrief("a red dragon without wings and no blue");
  assert.equal(brief.reasoning.status, "ready");
  assert.ok(!brief.construction.some((line) => /wings/i.test(line)), "wings were excluded");
  assert.ok(!brief.look.some((line) => /blue/i.test(line)), "blue was excluded");
  assert.ok(brief.reasoning.assumptions.some((line) => /respecting exclusions/i.test(line)));
  assert.match(brief.referencePrompt, /Do not include:/i);
});

test("a negation in an earlier clause does not remove a later feature", () => {
  const brief = buildMeshBrief("a dragon with a saddle, not a horse, and wings");
  assert.ok(brief.construction.some((line) => /wings/i.test(line)), "wings belong to the dragon");
});

test("more than one described subject is a clarification, not a merge", () => {
  const brief = buildMeshBrief("a red dragon and a blue knight");
  assert.equal(brief.reasoning.status, "needs-clarification");
  assert.match(brief.reasoning.clarification, /more than one subject/i);
});

test("conflicting style words are surfaced and resolved explicitly", () => {
  const brief = buildMeshBrief("a realistic low-poly dragon");
  assert.equal(brief.reasoning.status, "ready");
  assert.equal(brief.style, "low-poly game asset");
  assert.ok(brief.reasoning.assumptions.some((line) => /style conflict/i.test(line)));
  assert.ok(brief.reasoning.concerns.some((line) => /incompatible styles/i.test(line)));
  assert.ok(brief.reasoning.confidence < 0.6);
});

test("a bare animal noun gets real anatomy instead of a generic creature", () => {
  const brief = buildMeshBrief("pig");
  assert.equal(brief.reasoning.status, "ready");
  assert.equal(brief.quadruped, true);
  assert.match(brief.identity, /domestic pig/i);
  assert.match(brief.construction.join(" "), /four sturdy legs/i);
  assert.match(brief.construction.join(" "), /disc snout/i);
  assert.match(brief.reasoning.evidence, /built-in anatomy profile/i);
  assert.ok(brief.reasoning.assumptions.some((line) => /built-in domestic pig anatomy/i.test(line)));
  assert.ok(brief.reasoning.assumptions.some((line) => /canonical pink/i.test(line)));
  assert.match(brief.referencePrompt, /all four legs/i);
  assert.ok(brief.reasoning.confidence >= 0.75);
});

test("a user colour overrides the profile default", () => {
  const brief = buildMeshBrief("a blue pig");
  assert.ok(brief.look.some((line) => /blue/i.test(line)));
  assert.ok(!brief.look.some((line) => /pink/i.test(line)));
  assert.ok(!brief.referencePrompt.includes("pink"));
  assert.ok(brief.reasoning.assumptions.some((line) => /colour is taken from the prompt/i.test(line)));
});

test("animal anatomy does not turn a pig-headed character into a quadruped", () => {
  const brief = buildMeshBrief("a pig-headed man in a black suit");
  assert.equal(brief.quadruped, false);
  assert.match(brief.identity, /human man with a realistic pig head/i);
  assert.ok(!brief.construction.some((line) => /barrel-shaped torso/i.test(line)));
  assert.ok(brief.reasoning.assumptions.some((line) => /full-body pose/i.test(line)));
});
