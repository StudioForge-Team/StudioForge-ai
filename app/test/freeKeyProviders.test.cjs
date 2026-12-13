const test = require("node:test");
const assert = require("node:assert/strict");

const {
  FREE_KEY_PROVIDERS,
  cleanFreeKey,
  configuredFreeKeyProviderIds,
  freeKeyFor,
  isFreeKeyProvider,
  keyedModelContext,
} = require("../dist-electron/freeKeyProviders");
const { mapModels } = require("../dist-electron/modelList");
const { classifyModel, isQualityFreeModel } = require("../dist-chat/modelQuality");
const { PROVIDERS } = require("../dist-models/providers");

const providerById = (id) => FREE_KEY_PROVIDERS.find((provider) => provider.id === id);

test("the app ships three embedded free providers", () => {
  assert.deepEqual(
    FREE_KEY_PROVIDERS.map((provider) => provider.id),
    ["zai", "nvidia", "google"],
  );

  const zai = providerById("zai");
  assert.ok(zai, "Z.ai is still shipped");
  assert.match(zai.baseUrl, /^https:\/\/api\.z\.ai\//, "Z.ai uses a secure endpoint");
  assert.equal(zai.envVar, "STUDIOFORGE_ZAI_KEY");
  assert.ok(zai.models.length > 0, "Z.ai ships at least one model");
  assert.equal(zai.models.some((model) => model.id === "glm-4.5-flash"), false, "the retired 4.5 model is not advertised");

  const nvidia = providerById("nvidia");
  assert.ok(nvidia, "NVIDIA is shipped");
  assert.equal(nvidia.baseUrl, "https://integrate.api.nvidia.com/v1");
  assert.equal(nvidia.envVar, "STUDIOFORGE_NVIDIA_KEY");
  assert.ok(nvidia.models.some((model) => model.id === "z-ai/glm-5.3-flash"), "GLM 5.3 Flash is listed");
  assert.ok(nvidia.models.some((model) => model.id === "minimaxai/minimax-m3.1-flash"), "MiniMax M3.1 Flash is listed");
  assert.ok(
    nvidia.models.some((model) => model.id === "thinkingmachines/inkling-2-mini"),
    "Inkling 2 Mini is listed",
  );
  assert.ok(
    nvidia.models.some((model) => model.id === "nvidia/nemotron-3.5-super-vl-120b-a12b"),
    "Nemotron 3.5 Super is listed",
  );
  assert.ok(
    nvidia.models.some((model) => model.id === "mistralai/mistral-large-4-1t-a52b"),
    "Mistral Large 4 is listed",
  );
  assert.equal(
    nvidia.models.some((model) => model.id === "moonshotai/kimi-k3.1-pro"),
    false,
    "a free endpoint that did not answer the tool probe is not advertised",
  );

  const google = providerById("google");
  assert.ok(google, "Google is shipped");
  assert.equal(google.baseUrl, "https://generativelanguage.googleapis.com/v1beta/openai");
  assert.equal(google.envVar, "STUDIOFORGE_GOOGLE_KEY");
  assert.ok(
    google.models.some((model) => model.id === "gemini-4-hydrogen"),
    "Gemini 4 Hydrogen is listed",
  );
  assert.ok(
    google.models.some((model) => model.id === "gemini-3.8-flash"),
    "Gemini 3.8 Flash is listed",
  );

  for (const provider of FREE_KEY_PROVIDERS) {
    assert.equal(
      new Set(provider.models.map((model) => model.id)).size,
      provider.models.length,
      `${provider.id} has no duplicate model ids`,
    );
    for (const model of provider.models) {
      assert.equal(typeof model.id, "string");
      assert.ok(model.id.length > 0);
      assert.notEqual(model.id, "undefined");
      assert.equal(typeof model.context_length, "number");
      assert.ok(model.context_length >= 4_096);
    }
  }
});

test("the embedded routes match the picker presets", () => {
  for (const providerId of ["zai", "nvidia", "google"]) {
    const preset = PROVIDERS.find((provider) => provider.id === providerId);
    assert.ok(preset, `the picker has a ${providerId} preset`);
    assert.equal(preset.baseUrl, providerById(providerId).baseUrl, "both routes must be the same endpoint");
    assert.equal(preset.keyed, true);
  }
  assert.equal(PROVIDERS.some((provider) => provider.id === "groq"), false);
});

test("a key must be one complete value to turn the provider on", () => {
  assert.equal(freeKeyFor("zai", { zai: "  zai_test_key  " }), "zai_test_key");
  assert.equal(freeKeyFor("zai", { zai: "   " }), null);
  assert.equal(freeKeyFor("zai", { zai: "short" }), null, "a short field is not a key");
  assert.equal(freeKeyFor("zai", { zai: "has space key" }), null);
  assert.equal(freeKeyFor("zai", {}), null);
  assert.equal(freeKeyFor("nvidia", { nvidia: "  nvapi-test-key  " }), "nvapi-test-key");
  assert.equal(freeKeyFor("nvidia", { nvidia: "" }), null);
  assert.equal(freeKeyFor("nvidia", { nvidia: "short" }), null);
  assert.equal(freeKeyFor("nvidia", { nvidia: "has space key" }), null);
  assert.equal(freeKeyFor("nvidia", {}), null);
  assert.equal(freeKeyFor("unknown", { unknown: "unknown_key_123" }), null);
  assert.equal(isFreeKeyProvider("zai"), true);
  assert.equal(isFreeKeyProvider("nvidia"), true);
  assert.equal(isFreeKeyProvider("google"), true);
  assert.equal(isFreeKeyProvider("groq"), false, "Groq is not shipped");
  assert.equal(isFreeKeyProvider("llm7"), false, "a keyless provider is not a keyed one");
  assert.equal(isFreeKeyProvider(null), false);
  assert.equal(cleanFreeKey("  zai_12345678  "), "zai_12345678");
  assert.equal(cleanFreeKey("x".repeat(513)), null);
  assert.equal(cleanFreeKey(42), null);
});

test("only the configured providers are listed", () => {
  assert.deepEqual(configuredFreeKeyProviderIds({}), []);
  assert.deepEqual(configuredFreeKeyProviderIds({ zai: "zai_key_123" }), ["zai"]);
  assert.deepEqual(configuredFreeKeyProviderIds({ nvidia: "nvidia_key_123" }), ["nvidia"]);
  assert.deepEqual(configuredFreeKeyProviderIds({ google: "google_key_123" }), ["google"]);
  assert.deepEqual(
    configuredFreeKeyProviderIds({ zai: "zai_key_123", nvidia: "nvidia_key_123" }),
    ["zai", "nvidia"],
  );
  assert.deepEqual(
    configuredFreeKeyProviderIds({
      zai: "zai_key_123",
      nvidia: "nvidia_key_123",
      google: "google_key_123",
    }),
    ["zai", "nvidia", "google"],
  );
  assert.deepEqual(
    configuredFreeKeyProviderIds({ groq: "groq_key_123" }),
    [],
    "removed providers cannot be enabled by an old key",
  );
  assert.deepEqual(
    configuredFreeKeyProviderIds({ zai: "zai_key_123", groq: "groq_key_123" }),
    ["zai"],
  );
});

test("every embedded model passes the free-model quality gate", () => {
  for (const provider of FREE_KEY_PROVIDERS) {
    for (const model of mapModels(provider.models)) {
      assert.equal(
        isQualityFreeModel(provider.id, { ...model, free: true }),
        true,
        `${provider.id}/${model.id} must reach the picker`,
      );
    }
  }
});

test("every embedded NVIDIA model lands in the Powerful section", () => {
  const nvidia = providerById("nvidia");
  assert.ok(nvidia);
  for (const model of nvidia.models) {
    assert.equal(classifyModel("nvidia", model), "powerful", `${model.id} must be Powerful`);
  }
});

test("every embedded Google model lands in the Powerful section", () => {
  const google = providerById("google");
  assert.ok(google);
  for (const model of google.models) {
    assert.equal(classifyModel("google", model), "powerful", `${model.id} must be Powerful`);
  }
});

test("keyed context windows are returned from the embedded catalogue", () => {
  assert.equal(keyedModelContext("zai", "glm-4.7-flash"), 200000);
  assert.equal(keyedModelContext("zai", "glm-4.6v-flash"), 128000);
  assert.equal(keyedModelContext("zai", "not-a-model"), undefined);
  assert.equal(keyedModelContext("nvidia", "z-ai/glm-5.3-flash"), 1048576);
  assert.equal(keyedModelContext("nvidia", "minimaxai/minimax-m3.1-flash"), 262144);
  assert.equal(keyedModelContext("nvidia", "thinkingmachines/inkling-2-mini"), 1048576);
  assert.equal(keyedModelContext("nvidia", "nvidia/nemotron-3-ultra-550b-a55b"), 1048576);
  assert.equal(keyedModelContext("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b"), 262144);
  assert.equal(keyedModelContext("nvidia", "mistralai/mistral-large-4-1t-a52b"), 262144);
  assert.equal(keyedModelContext("google", "gemini-4-hydrogen"), 1048576);
  assert.equal(keyedModelContext("google", "gemini-3.8-flash"), 1048576);
  assert.equal(keyedModelContext("google", "not-a-model"), undefined);
  assert.equal(keyedModelContext("nvidia", "not-a-model"), undefined);
  assert.equal(keyedModelContext("groq", "openai/gpt-oss-120b"), undefined);
});
