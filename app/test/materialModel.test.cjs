const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  explicitSurfaceFamily,
  familyForPrompt,
  generateMaterial,
  materialForSurface,
  teacherMaterialForSurface,
} = require("../dist-electron/generatedMaterial");
const { MATERIAL_MODEL_INFO, setMaterialModelCheckpoint, synthesizeMaterial } = require("../dist-electron/materialModel");
const { MATERIAL_FEATURE_COUNT, materialFeatures } = require("../dist-electron/materialFeatures");
const { MATERIAL_MODEL, MATERIAL_VOCAB, MATERIAL_WEIGHTS_B64 } = require("../dist-electron/materialModelWeights");
const { MATERIAL_PARAM_COUNT } = require("../dist-electron/materialSchema");

test("the runtime material path is a trained model, not a family lookup", () => {
  assert.equal(MATERIAL_MODEL_INFO.trained, true, "no trained material weights are installed");
  assert.equal(MATERIAL_MODEL_INFO.version, 4, "the upgraded texture model is not the installed checkpoint");
  assert.equal(MATERIAL_MODEL_INFO.architecture, "residual-mlp-128-96-96-silu", "the installed checkpoint is not the residual model");
  assert.ok(MATERIAL_MODEL_INFO.samples > 1_000, "the material model was trained on too few materials");
  assert.ok(
    MATERIAL_MODEL_INFO.metrics.heldOutMae < MATERIAL_MODEL_INFO.metrics.baselineMae * 0.5,
    `the material model does not beat its held-out mean baseline: ${JSON.stringify(MATERIAL_MODEL_INFO.metrics)}`,
  );
  assert.ok(
    MATERIAL_MODEL_INFO.metrics.unseenPromptMae < MATERIAL_MODEL_INFO.metrics.unseenBaselineMae * 0.5,
    `the material model does not generalise to unseen prompts: ${JSON.stringify(MATERIAL_MODEL_INFO.metrics)}`,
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
  assert.equal(MATERIAL_PARAM_COUNT, 36);
  for (const value of [
    predicted.roughness, predicted.metalness, predicted.plate, predicted.flow,
    predicted.microNormal, predicted.edgeWear, predicted.cavityDirt,
    predicted.roughnessVariation, predicted.detailScale,
  ]) {
    assert.ok(Number.isFinite(value) && value >= 0, `the trained material produced an invalid value: ${value}`);
  }
  assert.ok(predicted.detailScale >= 0.5 && predicted.detailScale <= 3.5, "the trained detail scale left its range");
});

test("in-app texture training can replace the bundled checkpoint at runtime", () => {
  const file = path.join(os.tmpdir(), `sf-material-runtime-${process.pid}.json`);
  const request = { prompt: "a wooden chair", family: "wood", code: 0, seed: 20260101 };
  const bundled = synthesizeMaterial(request);
  fs.writeFileSync(
    file,
    JSON.stringify({
      trained: true,
      version: MATERIAL_MODEL.version,
      architecture: MATERIAL_MODEL.architecture,
      features: MATERIAL_MODEL.features,
      hidden: MATERIAL_MODEL.hidden,
      vocab: MATERIAL_VOCAB,
      samples: MATERIAL_MODEL.samples,
      metrics: MATERIAL_MODEL.metrics,
      weights: MATERIAL_WEIGHTS_B64,
    }),
  );
  try {
    setMaterialModelCheckpoint(file);
    const runtime = synthesizeMaterial(request);
    assert.equal(runtime.id, bundled.id, "the runtime checkpoint did not produce the same material");
    assert.equal(runtime.roughness, bundled.roughness, "the runtime checkpoint changed the material response");

    fs.writeFileSync(file, "{ truncated");
    setMaterialModelCheckpoint(file);
    const fallback = synthesizeMaterial(request);
    assert.equal(fallback.id, bundled.id, "a corrupt checkpoint broke the bundled fallback");
  } finally {
    setMaterialModelCheckpoint("");
    fs.rmSync(file, { force: true });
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
  assert.ok(metal.edgeWear > stone.edgeWear * 2, "metal did not learn its polished edge wear against stone");
  assert.ok(stone.cavityDirt > metal.cavityDirt * 2, "stone did not learn its crevice grime against metal");
  assert.ok(stone.roughnessVariation > metal.roughnessVariation, "stone lost its roughness breakup");
  assert.ok(metal.detailScale > stone.detailScale, "metal's fine normal should be smaller than stone's");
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

test("lava is a trained heat family and keeps its own surface on every plan code", () => {
  assert.equal(familyForPrompt("lava"), "lava", "lava still resolves to the plain family");
  assert.equal(explicitSurfaceFamily("a pool of molten lava"), "lava", "explicit lava intent was dropped");
  const base = generateMaterial("lava", 7);
  const lava = materialForSurface(base, 0, "lava", "lava");
  const stone = materialForSurface(base, 2, "lava", "lava");
  const brick = materialForSurface(base, 20, "lava", "lava");
  assert.match(lava.id, /lava/, "the lava prompt did not reach the trained lava family");
  assert.match(stone.id, /lava/, "a planned stone part reverted a lava build to stone");
  assert.match(brick.id, /lava/, "a planned brick part repainted lava as masonry");
  assert.ok(lava.vein > 0.45, `the trained lava has no fracture network: ${lava.vein.toFixed(3)}`);
  assert.ok(lava.roughness > 0.5, `lava should read as rough basalt, not polished glass: ${lava.roughness.toFixed(3)}`);
  assert.ok(lava.light[0] > lava.light[1] && lava.light[1] > lava.light[2], "the lava ramp lost its orange heat order");
});

test("the encoder learned a corpus vocabulary instead of colliding every word", () => {
  assert.equal(MATERIAL_FEATURE_COUNT, 512, "the material encoder kept its old feature width");
  assert.ok(MATERIAL_VOCAB.length >= 200, `the model ships too small a vocabulary: ${MATERIAL_VOCAB.length}`);

  const oak = materialFeatures("a polished oak chair", "wood", 1, 3);
  const stone = materialFeatures("a rough stone chair", "stone", 2, 3);
  assert.equal(oak.length, MATERIAL_FEATURE_COUNT);
  let distance = 0;
  for (let index = 0; index < oak.length; index += 1) distance += Math.abs(oak[index] - stone[index]);
  assert.ok(distance > 1.5, `two different prompts share one feature vector: ${distance}`);

  const oakSlot = MATERIAL_VOCAB.indexOf("oak");
  assert.ok(oakSlot >= 0 && oakSlot < 256, "the corpus vocabulary lost a common material word");
  assert.equal(oak[oakSlot], 1, "a known word did not occupy its dedicated vocabulary slot");
});

test("marble is a distinct finished-stone family, not generic stone", () => {
  assert.equal(familyForPrompt("white marble"), "marble", "marble still resolves to construction stone");
  assert.equal(explicitSurfaceFamily("a veined marble statue"), "marble", "explicit marble intent was dropped");
  const base = generateMaterial("white marble", 7);
  const marble = materialForSurface(base, 0, "marble", "white marble");
  const stone = materialForSurface(base, 2, "stone", "a stone well");
  assert.match(marble.id, /marble/, "the marble prompt did not reach the trained marble family");
  assert.ok(marble.vein > stone.vein * 2, `marble did not grow its vein network: ${marble.vein.toFixed(3)} vs ${stone.vein.toFixed(3)}`);
  assert.ok(marble.roughness < stone.roughness * 0.6, `marble is still as rough as construction stone: ${marble.roughness.toFixed(3)} vs ${stone.roughness.toFixed(3)}`);
  assert.ok(marble.normalScale >= stone.normalScale, "marble lost its relief amplitude");
});
