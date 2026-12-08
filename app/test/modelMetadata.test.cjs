const test = require("node:test");
const assert = require("node:assert/strict");

const { MODEL_INFO, RECOMMENDED } = require("../dist-models/modelInfo.js");
const { PROVIDERS } = require("../dist-models/providers.js");

const shipped = new Set(PROVIDERS.map((provider) => provider.id));

test("model metadata names only providers this build actually ships", () => {
  assert.ok(shipped.has("pollinations") && shipped.has("llm7") && shipped.has("kilo"), "the shipped list includes every free gateway");
  assert.equal(
    PROVIDERS.find((provider) => provider.id === "kilo")?.trainsOnPrompts,
    true,
    "Kilo's free lane is disclosed at the provider level for saved fallbacks",
  );
  for (const providerId of Object.keys(MODEL_INFO)) {
    assert.ok(shipped.has(providerId), `MODEL_INFO has unreachable provider ${providerId}`);
  }
  for (const providerId of Object.keys(RECOMMENDED)) {
    assert.ok(shipped.has(providerId), `RECOMMENDED has unreachable provider ${providerId}`);
  }
  for (const retired of ["groq", "gemini", "nvidia", "openrouter"]) {
    assert.equal(Object.hasOwn(MODEL_INFO, retired), false, `${retired} provider metadata must stay deleted`);
    assert.equal(Object.hasOwn(RECOMMENDED, retired), false, `${retired} recommendation must stay deleted`);
  }
});

test("every recommendation still names documented data for a shipped model", () => {
  for (const [providerId, modelId] of Object.entries(RECOMMENDED)) {
    assert.ok(
      MODEL_INFO[providerId]?.[modelId],
      `${providerId}'s recommended model ${modelId} lost its metadata`,
    );
  }
});

test("the free models the directory surfaces have a published strength", () => {
  for (const modelId of [
    "gemma4:31b",
    "gpt-oss:20b",
    "mistral-Nemo-Instruct-2407",
  ]) {
    assert.ok(MODEL_INFO.llm7[modelId], `LLM7/${modelId} is listed but has no strength`);
  }
  for (const modelId of [
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia/nemotron-3.5-super-vl:free",
    "meta/muse-ember-1.1:free",
    "google/gemma-4-31b-it:free",
  ]) {
    assert.ok(MODEL_INFO.kilo[modelId], `Kilo/${modelId} is listed but has no strength`);
  }
});

test("the metadata carries only the fact the directory actually renders", () => {
  for (const [providerId, models] of Object.entries(MODEL_INFO)) {
    for (const [modelId, facts] of Object.entries(models)) {
      assert.deepEqual(
        Object.keys(facts),
        ["strengths"],
        `${providerId}/${modelId} carries a field the directory no longer renders`,
      );
    }
  }
});
