const test = require("node:test");
const assert = require("node:assert/strict");

const {
  classifyModel,
  isQualityFreeModel,
  modelTierMeta,
  qualityRank,
} = require("../dist-chat/modelQuality.js");

test("known free flagships lead the Powerful section", () => {
  assert.equal(classifyModel("blockrun", { id: "thinkingmachines/inkling-2-small" }), "powerful");
  assert.equal(classifyModel("blockrun", { id: "nvidia/minimax-m3.1-flash" }), "powerful");
  assert.equal(classifyModel("blockrun", { id: "stepfun/step-5-preview" }), "powerful");
  assert.equal(classifyModel("ovh", { id: "Qwen3.8-27B" }), "powerful");
  assert.equal(classifyModel("ovh", { id: "Qwen3.6-27B" }), "powerful");
  assert.equal(classifyModel("ovh", { id: "qwen3.6-35b-a3b" }), "powerful");
  assert.equal(classifyModel("blockrun", { id: "nvidia/nemotron-3.5-bolt" }), "powerful");
  assert.equal(classifyModel("kilo", { id: "reflection/beam-contributor" }), "powerful");
  assert.equal(classifyModel("kilo", { id: "nvidia/nemotron-3-ultra-550b-a55b:free" }), "powerful");
  assert.equal(classifyModel("kilo", { id: "nvidia/nemotron-3.5-super-vl:free" }), "powerful");
  assert.equal(classifyModel("kilo", { id: "meta/muse-ember-1.1:free" }), "powerful");
  assert.equal(classifyModel("ovh", { id: "DeepSeek-V4.1-Flash-1017" }), "powerful");
  assert.equal(classifyModel("ovh", { id: "gpt-oss-120b" }), "powerful");
  assert.equal(classifyModel("nvidia", { id: "z-ai/glm-5.3-flash" }), "powerful");
  assert.equal(classifyModel("nvidia", { id: "minimaxai/minimax-m3.1-flash" }), "powerful");
  assert.equal(classifyModel("nvidia", { id: "thinkingmachines/inkling-2-mini" }), "powerful");
  assert.equal(classifyModel("nvidia", { id: "nvidia/nemotron-3.5-super-vl-120b-a12b" }), "powerful");
  assert.equal(classifyModel("nvidia", { id: "nvidia/nemotron-3-ultra-550b-a55b" }), "powerful");
  assert.equal(classifyModel("nvidia", { id: "mistralai/mistral-large-4-1t-a52b" }), "powerful");
  assert.equal(classifyModel("nvidia", { id: "stepfun-ai/step-5-preview" }), "powerful");
  assert.equal(classifyModel("google", { id: "gemini-4-hydrogen" }), "powerful");
  assert.equal(classifyModel("google", { id: "gemini-3.8-flash" }), "powerful");
  assert.equal(classifyModel("relay", { id: "gemini-4-hydrogen" }), "powerful");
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
  assert.equal(isQualityFreeModel("llm7", { id: "gpt-oss:20b", free: true }), true, "the cheap standard fallback must stay offered");
  for (const id of [
    "stepfun/step-5-preview",
    "thinkingmachines/inkling-2-small",
    "nvidia/minimax-m3.1-flash",
    "nvidia/nemotron-3.5-bolt",
  ]) {
    assert.equal(isQualityFreeModel("blockrun", { id, free: true }), true, `${id} must be offered`);
  }
  for (const id of [
    "z-ai/glm-5.3-flash",
    "minimaxai/minimax-m3.1-flash",
    "thinkingmachines/inkling-2-mini",
    "nvidia/nemotron-3.5-super-vl-120b-a12b",
    "nvidia/nemotron-3-ultra-550b-a55b",
    "stepfun-ai/step-5-preview",
    "mistralai/mistral-large-4-1t-a52b",
  ]) {
    assert.equal(isQualityFreeModel("nvidia", { id, free: true }), true, `${id} must be offered`);
  }
  assert.equal(qualityRank("nvidia", { id: "z-ai/glm-5.3-flash" }), 102);
  assert.equal(qualityRank("nvidia", { id: "minimaxai/minimax-m3.1-flash" }), 103);
  assert.equal(qualityRank("nvidia", { id: "mistralai/mistral-large-4-1t-a52b" }), 101);
  assert.equal(qualityRank("nvidia", { id: "thinkingmachines/inkling-2-mini" }), 100);
  assert.equal(qualityRank("ovh", { id: "DeepSeek-V4.1-Flash-1017" }), 104);
  assert.equal(qualityRank("nvidia", { id: "unranked/model" }), 40);
  for (const id of ["gemini-4-hydrogen", "gemini-3.8-flash"]) {
    assert.equal(isQualityFreeModel("google", { id, free: true }), true, `${id} must be offered`);
  }
  assert.equal(isQualityFreeModel("relay", { id: "gemini-4-hydrogen", free: true }), true);
  assert.equal(qualityRank("google", { id: "gemini-4-hydrogen" }), 115);
  assert.equal(qualityRank("google", { id: "gemini-3.8-flash" }), 110);
  assert.equal(qualityRank("relay", { id: "gemini-4-hydrogen" }), 115);
  assert.equal(qualityRank("relay", { id: "gemini-3.8-flash" }), 110);
  for (const id of ["Qwen3.8-27B", "Qwen3.6-27B", "qwen3.6-35b-a3b", "gpt-oss-120b"]) {
    assert.equal(isQualityFreeModel("ovh", { id, free: true }), true, `${id} must be offered`);
  }
  for (const id of [
    "reflection/beam-contributor",
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia/nemotron-3.5-super-vl:free",
    "meta/muse-ember-1.1:free",
  ]) {
    assert.equal(isQualityFreeModel("kilo", { id, free: true }), true, `${id} must be offered`);
  }
});

test("the shared relay keeps its good keyed models and drops the retired Z.ai 4.5", () => {
  const relayModels = [
    "glm-4.7-flash",
    "glm-4.6v-flash",
    "gpt-oss-120b",
    "qwen-3-235b-a22b-instruct-2507",
    "deepseek/deepseek-r1:free",
    "qwen/qwen3-235b-a22b:free",
    "meta-llama/llama-4-maverick:free",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
  ];
  for (const id of relayModels) {
    assert.equal(isQualityFreeModel("relay", { id, free: true, toolCalls: true }), true, `${id} must be offered through the relay`);
  }
  assert.equal(qualityRank("relay", { id: "deepseek/deepseek-r1:free" }), 99);
  assert.equal(qualityRank("relay", { id: "gpt-oss-120b" }), 93);
  assert.equal(qualityRank("relay", { id: "qwen-3-235b-a22b-instruct-2507" }), 88);
  assert.equal(qualityRank("relay", { id: "glm-4.7-flash" }), 86);
  assert.equal(qualityRank("relay", { id: "qwen/qwen3-235b-a22b:free" }), 86);
  assert.equal(qualityRank("relay", { id: "glm-4.6v-flash" }), 84);
  assert.equal(qualityRank("relay", { id: "meta-llama/llama-4-maverick:free" }), 82);
  assert.equal(classifyModel("relay", { id: "gpt-oss-120b" }), "powerful");
  assert.equal(classifyModel("relay", { id: "deepseek/deepseek-r1:free" }), "powerful");
  assert.equal(classifyModel("relay", { id: "meta-llama/llama-4-maverick:free" }), "powerful");
  assert.equal(qualityRank("zai", { id: "glm-4.5-flash" }), 40, "the retired Z.ai 4.5 has no rank");
  assert.equal(isQualityFreeModel("zai", { id: "glm-4.5-flash", free: true, toolCalls: true }), false);
});

test("weak or unranked free models stay out of the short list", () => {
  for (const id of [
    "particle-ai/particle-1:free",
    "recursive/flint-v1.1:free",
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    "mistral-Nemo-Instruct-2407",
    "gemma4:31b",
    "google/gemma-4-31b-it:free",
    "unranked/new-model:free",
  ]) {
    assert.equal(isQualityFreeModel("kilo", { id, free: true }), false, `${id} is not a top pick`);
  }
});

test("low-value, tiny and paid catalogue entries never reach a row", () => {
  assert.equal(isQualityFreeModel("llm7", { id: "gpt-oss:20b", free: true }), true);
  assert.equal(isQualityFreeModel("llm7", { id: "paid-model", free: false }), false);
  assert.equal(isQualityFreeModel("llm7", { id: "mistral-Nemo-Instruct-2407", free: true, toolCalls: false }), false, "a remote model without Studio tools is hidden");
  assert.equal(isQualityFreeModel("llm7", { id: "test-model", free: true }), false);
  assert.equal(isQualityFreeModel("llm7", { id: "tiny-chat", free: true }), false);
  assert.equal(isQualityFreeModel("llm7", { id: "gemma-3-4b", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "liquid/lfm-3-1.7b:free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "scaledown/toolcall:free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "kilo-auto/free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "openrouter/free", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "stealth/glyph-cluster", free: true }), false);
  assert.equal(isQualityFreeModel("kilo", { id: "reflection/beam-contributor", free: true }), true, "the benchmarked Beam contributor route is a top pick");
});

test("a model installed on this PC is never hidden by the remote quality rules", () => {
  assert.equal(isQualityFreeModel("ollama", { id: "tinyllama:1b", free: true, toolCalls: false }), true);
  assert.equal(isQualityFreeModel("lmstudio", { id: "some-experimental-model" }), true);
});

test("sections and ranks are stable and put the strongest free models first", () => {
  assert.deepEqual(
    ["powerful", "standard", "local"].map((tier) => modelTierMeta(tier).label),
    ["Powerful", "Standard", "On this PC"],
  );
  assert.equal(modelTierMeta("powerful").order < modelTierMeta("standard").order, true);
  assert.equal(modelTierMeta("standard").order < modelTierMeta("local").order, true);
  assert.equal(
    qualityRank("blockrun", { id: "nvidia/minimax-m3.1-flash" }) >
      qualityRank("blockrun", { id: "stepfun/step-5-preview" }),
    true,
    "MiniMax M3.1 Flash leads the measured-fast top tier",
  );
  assert.equal(
    qualityRank("blockrun", { id: "stepfun/step-5-preview" }) >
      qualityRank("kilo", { id: "nvidia/nemotron-3.5-lightning:free" }),
    true,
    "the fast Step 5 Preview leads the slower rows",
  );
  assert.equal(
    qualityRank("kilo", { id: "nvidia/nemotron-3.5-lightning:free" }) >
      qualityRank("blockrun", { id: "thinkingmachines/inkling-2-small" }),
    true,
    "a slow-starting Inkling drops below the responsive rows",
  );
  assert.equal(
    qualityRank("blockrun", { id: "stepfun/step-5-preview" }) >
      qualityRank("ovh", { id: "Qwen3.8-27B" }),
    true,
    "Step 5 Preview edges Qwen3.8 27B",
  );
  assert.equal(
    qualityRank("ovh", { id: "Qwen3.8-27B" }) >
      qualityRank("kilo", { id: "reflection/beam-contributor" }),
    true,
    "Qwen3.8 27B edges Beam",
  );
  assert.equal(
    qualityRank("kilo", { id: "reflection/beam-contributor" }) >
      qualityRank("kilo", { id: "nvidia/nemotron-3.5-super-vl:free" }),
    true,
    "Beam still outranks the 3.5 Super",
  );
  assert.equal(
    qualityRank("kilo", { id: "nvidia/nemotron-3.5-super-vl:free" }) >
      qualityRank("kilo", { id: "nvidia/nemotron-3-ultra-550b-a55b:free" }),
    true,
    "the newer 3.5 Super leads the older Ultra",
  );
  assert.equal(
    qualityRank("ovh", { id: "Qwen3.6-27B" }) >
      qualityRank("kilo", { id: "nvidia/nemotron-3.5-super-vl:free" }),
    true,
    "the newer Qwen3.6 leads the 3.5 Super",
  );
  assert.equal(
    qualityRank("kilo", { id: "nvidia/nemotron-3.5-super-vl:free" }) >
      qualityRank("blockrun", { id: "nvidia/nemotron-3.5-bolt" }),
    true,
    "the full Super stays above the fast Bolt",
  );
  assert.equal(
    qualityRank("blockrun", { id: "nvidia/nemotron-3.5-bolt" }) >
      qualityRank("kilo", { id: "meta/muse-ember-1.1:free" }),
    true,
    "the fast Bolt stays above the everyday rows",
  );
  assert.equal(
    qualityRank("kilo", { id: "meta/muse-ember-1.1:free" }) >
      qualityRank("ovh", { id: "qwen3.6-35b-a3b" }),
    true,
    "the unproven OVH lane stays below the steady rows",
  );
  assert.equal(
    qualityRank("ovh", { id: "qwen3.6-35b-a3b" }) >
      qualityRank("blockrun", { id: "thinkingmachines/inkling-2-small" }),
    true,
    "the lighter Qwen still leads the slow-starting Inkling",
  );
  assert.equal(
    qualityRank("kilo", { id: "nvidia/nemotron-3-ultra-550b-a55b:free" }) >
      qualityRank("llm7", { id: "gpt-oss:20b" }),
    true,
  );
  assert.equal(
    qualityRank("ovh", { id: "DeepSeek-V4.1-Flash-1017" }) >
      qualityRank("ovh", { id: "gpt-oss-120b" }),
    true,
    "DeepSeek V4.1 leads the OVH top tier",
  );
  assert.equal(
    qualityRank("nvidia", { id: "mistralai/mistral-large-4-1t-a52b" }) >
      qualityRank("nvidia", { id: "thinkingmachines/inkling-2-mini" }),
    true,
    "Mistral Large 4 stays above the compact Inkling",
  );
  assert.equal(
    qualityRank("nvidia", { id: "thinkingmachines/inkling-2-mini" }) >
      qualityRank("nvidia", { id: "nvidia/nemotron-3.5-super-vl-120b-a12b" }),
    true,
    "the fast Inkling 2 Mini leads the older Super",
  );
  assert.equal(
    qualityRank("google", { id: "gemini-4-hydrogen" }) >
      qualityRank("nvidia", { id: "minimaxai/minimax-m3.1-flash" }),
    true,
    "Gemini 4 Hydrogen leads the strongest free flagships",
  );
  assert.equal(
    qualityRank("ovh", { id: "DeepSeek-V4.1-Flash-1017" }) >
      qualityRank("blockrun", { id: "nvidia/minimax-m3.1-flash" }),
    true,
    "DeepSeek V4.1 is the top free model that works without an extra key",
  );
});
