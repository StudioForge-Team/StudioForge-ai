const test = require("node:test");
const assert = require("node:assert/strict");

const { MODEL_INFO, RECOMMENDED } = require("../dist-models/modelInfo.js");
const { PROVIDERS } = require("../dist-models/providers.js");

const shipped = new Set(PROVIDERS.map((provider) => provider.id));

test("model metadata names only providers this build actually ships", () => {
  assert.ok(
    shipped.has("pollinations") && shipped.has("llm7") && shipped.has("kilo") && shipped.has("ovh")
      && shipped.has("blockrun") && shipped.has("relay") && shipped.has("zai") && shipped.has("nvidia")
      && shipped.has("google"),
    "the shipped list includes every free and embedded free gateway",
  );
  const forge = PROVIDERS.find((provider) => provider.id === "forge");
  assert.ok(forge && forge.virtual === true, "Forge V1.0 ships as the app's virtual model profile");
  assert.equal(forge.baseUrl, "http://127.0.0.1:11435/v1");
  assert.match(forge.description, /runs each reply on the local engine on this PC/);
  for (const retired of ["gemini", "groq", "ollama", "lmstudio"]) {
    assert.equal(shipped.has(retired), false, `${retired} is not a shipped chat provider`);
  }
  for (const providerId of Object.keys(MODEL_INFO)) {
    assert.ok(shipped.has(providerId), `MODEL_INFO has unreachable provider ${providerId}`);
  }
  for (const providerId of Object.keys(RECOMMENDED)) {
    assert.ok(shipped.has(providerId), `RECOMMENDED has unreachable provider ${providerId}`);
  }
  for (const retired of ["openrouter", "cohere", "groq"]) {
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
  assert.ok(MODEL_INFO.llm7["gpt-oss:20b"], "LLM7's standard fallback has a strength");
  for (const modelId of [
    "reflection/beam-contributor",
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia/nemotron-3.5-super-vl:free",
    "meta/muse-ember-1.1:free",
  ]) {
    assert.ok(MODEL_INFO.kilo[modelId], `Kilo/${modelId} is listed but has no strength`);
  }
  for (const modelId of ["DeepSeek-V4.1-Flash-1017", "Qwen3.8-27B", "Qwen3.6-27B", "qwen3.6-35b-a3b", "gpt-oss-120b"]) {
    assert.ok(MODEL_INFO.ovh[modelId], `OVH/${modelId} is listed but has no strength`);
  }
  for (const modelId of [
    "stepfun/step-5-preview",
    "thinkingmachines/inkling-2-small",
    "nvidia/minimax-m3.1-flash",
    "nvidia/nemotron-3.5-bolt",
  ]) {
    assert.ok(MODEL_INFO.blockrun[modelId], `BlockRun/${modelId} is listed but has no strength`);
  }
  for (const modelId of ["glm-4.7-flash", "glm-4.6v-flash"]) {
    assert.ok(MODEL_INFO.zai[modelId], `Z.ai/${modelId} is listed but has no strength`);
  }
  for (const modelId of [
    "z-ai/glm-5.3-flash",
    "minimaxai/minimax-m3.1-flash",
    "thinkingmachines/inkling-2-mini",
    "nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/nemotron-3-ultra-550b-a55b",
    "stepfun-ai/step-5-preview",
    "mistralai/mistral-large-4-1t-a52b",
  ]) {
    assert.ok(MODEL_INFO.nvidia[modelId], `NVIDIA/${modelId} is listed but has no strength`);
  }
  for (const modelId of [
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
  ]) {
    assert.ok(MODEL_INFO.google[modelId], `Google/${modelId} is listed but has no strength`);
  }
  for (const modelId of [
    "glm-4.7-flash",
    "glm-4.6v-flash",
    "gpt-oss-120b",
    "qwen-3-235b-a22b-instruct-2507",
    "deepseek/deepseek-r1:free",
    "qwen/qwen3-235b-a22b:free",
    "meta-llama/llama-4-maverick:free",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
  ]) {
    assert.ok(MODEL_INFO.relay[modelId], `relay/${modelId} is listed but has no strength`);
  }
  assert.equal(Object.hasOwn(RECOMMENDED, "gemini"), false, "Gemini has no recommendation");
  assert.equal(RECOMMENDED.zai, "glm-4.7-flash", "Z.ai starts on GLM 4.7 Flash");
  assert.equal(RECOMMENDED.nvidia, "minimaxai/minimax-m3.1-flash", "NVIDIA starts on MiniMax M3.1 Flash");
  assert.equal(RECOMMENDED.google, "gemini-4-hydrogen", "Google starts on Gemini 4 Hydrogen");
  assert.equal(RECOMMENDED.relay, "glm-4.7-flash", "the shared relay starts on GLM 4.7 Flash");
  assert.equal(RECOMMENDED.ovh, "DeepSeek-V4.1-Flash-1017", "DeepSeek V4.1 is OVH's recommended top model");
  assert.equal(RECOMMENDED.kilo, "nvidia/nemotron-3.5-super-vl:free", "Kilo starts on the default reasoning model");
});

test("the metadata carries only the facts the directory actually renders", () => {
  for (const [providerId, models] of Object.entries(MODEL_INFO)) {
    for (const [modelId, facts] of Object.entries(models)) {
      assert.ok(
        Object.keys(facts).every((key) => key === "strengths" || key === "quickStart"),
        `${providerId}/${modelId} carries a field the directory no longer renders`,
      );
      if (facts.quickStart !== undefined) {
        assert.equal(typeof facts.quickStart, "boolean", `${providerId}/${modelId} has a non-boolean quickStart`);
      }
    }
  }
  for (const modelId of [
    "stepfun/step-5-preview",
    "nvidia/minimax-m3.1-flash",
    "nvidia/nemotron-3.5-bolt",
  ]) {
    assert.equal(MODEL_INFO.blockrun[modelId].quickStart, true, `${modelId} keeps its measured Fast badge`);
  }
  assert.equal(MODEL_INFO.blockrun["thinkingmachines/inkling-2-small"].quickStart, undefined, "the slow-starting Inkling has no Fast badge");
});
