const test = require("node:test");
const assert = require("node:assert/strict");

const {
  classifyModel,
  isQualityFreeModel,
  modelTierMeta,
  qualityRank,
} = require("../dist-chat/modelQuality.js");

test("known free flagships lead the Powerful section", () => {
  assert.equal(classifyModel("pollinations", { id: "openai-fast" }), "powerful");
  assert.equal(classifyModel("kilo", { id: "nvidia/nemotron-3-ultra-550b-a55b:free" }), "powerful");
  assert.equal(classifyModel("kilo", { id: "nvidia/nemotron-3.5-super-vl:free" }), "powerful");
  assert.equal(classifyModel("kilo", { id: "meta/muse-ember-1.1:free" }), "powerful");
});

test("good everyday models stay in Standard and installed models stay local", () => {
  assert.equal(classifyModel("llm7", { id: "gpt-oss:20b" }), "standard");
  assert.equal(classifyModel("llm7", { id: "gemma4:31b" }), "standard");
  assert.equal(classifyModel("llm7", { id: "mistral-Nemo-Instruct-2407" }), "standard");
  assert.equal(classifyModel("kilo", { id: "recursive/flint-v1.1:free" }), "standard");
  assert.equal(classifyModel("ollama", { id: "qwen3:8b" }), "local");
  assert.equal(classifyModel("lmstudio", { id: "any-model" }), "local");
});

test("the free-quality filter keeps every good free model the shipped lanes offer", () => {
  const llm7 = [
    "gemma4:31b",
    "gpt-oss:20b",
    "mistral-Nemo-Instruct-2407",
  ];
  for (const id of llm7) {
    assert.equal(isQualityFreeModel("llm7", { id, free: true }), true, `${id} must be offered`);
  }
  for (const id of [
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia/nemotron-3.5-super-vl:free",
    "meta/muse-ember-1.1:free",
    "google/gemma-4-31b-it:free",
    "particle-ai/particle-1:free",
    "recursive/flint-v1.1:free",
  ]) {
    assert.equal(isQualityFreeModel("kilo", { id, free: true }), true, `${id} must be offered`);
  }
});

test("low-value, tiny and paid catalogue entries never reach a row", () => {
  assert.equal(isQualityFreeModel("llm7", { id: "gpt-oss:20b", free: true }), true);
  assert.equal(isQualityFreeModel("llm7", { id: "paid-model", free: false }), false);
  assert.equal(isQualityFreeModel("llm7", { id: "test-model", free: true }), false);
  assert.equal(isQualityFreeModel("llm7", { id: "tiny-chat", free: true }), false);
  assert.equal(isQualityFreeModel("llm7", { id: "gemma-3-4b", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "liquid/lfm-3-1.7b:free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "scaledown/toolcall:free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "kilo-auto/free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "openrouter/free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "stealth/glyph-cluster", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "reflection/beam-contributor", free: true }), false);
});

test("a model installed on this PC is never hidden by the remote quality rules", () => {
  assert.equal(isQualityFreeModel("ollama", { id: "tinyllama:1b", free: true }), true);
  assert.equal(isQualityFreeModel("lmstudio", { id: "some-experimental-model" }), true);
});

test("sections and ranks are stable and put the strongest free models first", () => {
  assert.deepEqual(
    ["powerful", "standard", "local"].map((tier) => modelTierMeta(tier).label),
    ["Powerful", "Standard", "On this PC"],
  );
  assert.equal(modelTierMeta("powerful").order < modelTierMeta("standard").order, true);
  assert.equal(modelTierMeta("standard").order < modelTierMeta("local").order, true);
  assert.equal(qualityRank("pollinations", { id: "openai-fast" }), 100);
  assert.equal(
    qualityRank("kilo", { id: "nvidia/nemotron-3-ultra-550b-a55b:free" }) >
      qualityRank("llm7", { id: "gpt-oss:20b" }),
    true,
  );
});
