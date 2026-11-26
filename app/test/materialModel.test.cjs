const assert = require("node:assert/strict");
const test = require("node:test");

const {
  familyForPrompt,
  generateMaterial,
  materialForSurface,
  teacherMaterialForSurface,
} = require("../dist-electron/generatedMaterial");
const { MATERIAL_MODEL_INFO, synthesizeMaterial } = require("../dist-electron/materialModel");
const { MATERIAL_PARAM_COUNT } = require("../dist-electron/materialSchema");

test("the runtime material path is a trained model, not a family lookup", () => {
  assert.equal(MATERIAL_MODEL_INFO.trained, true, "no trained material weights are installed");
  assert.ok(MATERIAL_MODEL_INFO.version >= 1, "the material model has no version");
  assert.ok(MATERIAL_MODEL_INFO.samples > 1_000, "the material model was trained on too few materials");
  assert.ok(
    MATERIAL_MODEL_INFO.metrics.heldOutMae < MATERIAL_MODEL_INFO.metrics.baselineMae * 0.5,
    `the material model does not beat its held-out mean baseline: ${JSON.stringify(MATERIAL_MODEL_INFO.metrics)}`,
  );

  const base = generateMaterial("a stone well", 7);
  const family = familyForPrompt("a stone well");
  const predicted = materialForSurface(base, 2, family, "a stone well");
  const direct = synthesizeMaterial({
    prompt: "a stone well",
    family: "stone",
    code: 2,
    seed: base.seed,
  });
  assert.equal(predicted.id, direct.id, "the baker bypassed the trained material model");
  assert.match(predicted.id, /^trained-/, "the material id is not from the trained model");
  assert.equal(MATERIAL_PARAM_COUNT, 31);
  for (const value of [predicted.roughness, predicted.metalness, predicted.plate, predicted.flow]) {
    assert.ok(Number.isFinite(value) && value >= 0, `the trained material produced an invalid value: ${value}`);
  }
});

test("the trained model preserves the structural material distinctions", () => {
  const base = generateMaterial("a stone well", 7);
  const family = familyForPrompt("a stone well");
  const wood = materialForSurface(base, 1, family, "a stone well");
  const stone = materialForSurface(base, 2, family, "a stone well");
  const metal = materialForSurface(base, 3, family, "a stone well");

  assert.ok(stone.plate > wood.plate * 3, "the trained stone lost its courses against wood");
  assert.ok(wood.flow > stone.flow * 2, "the trained wood lost its directionality against stone");
  assert.ok(metal.metalness > 0.3 && stone.metalness < 0.1, "the trained metal response was lost");
  assert.ok(stone.roughness > 0.75 && metal.roughness < 0.5, "the trained roughness response was lost");
  assert.notEqual(wood.id, stone.id, "two trained material families share one descriptor");
});

test("the teacher stays out of the runtime path", () => {
  const base = generateMaterial("a red sports car", 20260101);
  const predicted = materialForSurface(base, 3, familyForPrompt("a red sports car"), "a red sports car");
  const teacher = teacherMaterialForSurface(
    "a red sports car",
    base.seed,
    3,
    "metal",
  );
  assert.match(predicted.id, /^trained-/);
  assert.notEqual(predicted.id, teacher.id, "the runtime is still returning the hand-authored teacher");
  assert.ok(
    Math.abs(predicted.metalness - teacher.metalness) < 0.12,
    "the trained metal response is not close to its teacher",
  );
});
