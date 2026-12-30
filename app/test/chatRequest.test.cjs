const test = require("node:test");
const assert = require("node:assert/strict");

const { buildChatRequestBody } = require("../dist-electron/chatRequest.js");
const { CHAT_DEFAULTS_REVISION, FREE_DEFAULT, freeDefaults, isRetiredChatSelection, isRetiredLocalChatProvider, migrateChatProfile } = require("../dist-electron/freeDefault.js");
const { mapModels } = require("../dist-electron/modelList.js");
const { normalizeReasoning } = require("../dist-electron/modelReasoning.js");
const { highestEffort } = require("../dist-electron/reasoning.js");
const { resolveThinkingLevel } = require("../dist-electron/thinkingPolicy.js");
const fs = require("node:fs");
const path = require("node:path");
const { replyThinkingForTurn } = require("../dist-electron/forgeChat.js");

const effortOptions = (...values) => [{ type: "effort", values }];
const variantsFor = (...values) => Object.fromEntries(
  values.map((effort) => [effort, { reasoning: { enabled: effort !== "none", effort } }]),
);
const kiloModel = (id, options, variantValues) => ({
  id,
  model_type: "chat",
  stream: true,
  billing_mode: "free",
  supported_parameters: ["tools", "reasoning", "reasoning_effort"],
  opencode: {
    ...(options ? { reasoning_options: options } : {}),
    ...(variantValues ? { variants: variantsFor(...variantValues) } : {}),
  },
});

// The live Kilo catalogue publishes these exact values in opencode.reasoning_options and
// opencode.variants. The two models with only a toggle or variant are covered too.
const freeModelsWithLevels = [
  kiloModel(
    "meta/muse-ember-1.1:free",
    effortOptions("minimal", "low", "medium", "high", "xhigh", "max"),
    ["minimal", "low", "medium", "high", "xhigh", "max"],
  ),
  kiloModel(
    "reflection/beam-contributor",
    effortOptions("low", "medium", "high", "xhigh", "max"),
    ["low", "medium", "high", "xhigh", "max"],
  ),
  kiloModel(
    "nvidia/nemotron-3-ultra-550b-a55b:free",
    effortOptions("none", "medium", "high"),
    ["none", "medium", "high"],
  ),
  kiloModel("nvidia/nemotron-3.5-super-vl:free", [{ type: "toggle" }], ["none", "high"]),
  kiloModel("nvidia/nemotron-3.5-lightning:free", [{ type: "toggle" }], ["none", "high"]),
  kiloModel("nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free", [{ type: "toggle" }], ["none", "high"]),
  kiloModel("recursive/flint-v1.1:free", [], ["high"]),
  kiloModel(
    "stealth/glyph-cluster",
    effortOptions("low", "medium", "high", "xhigh"),
    ["low", "medium", "high", "xhigh"],
  ),
  {
    id: "relay/high-effort:free",
    model_type: "chat",
    stream: true,
    pricing: { prompt: "0", completion: "0" },
    reasoning: { supported_efforts: ["low", "high"] },
  },
];

function bodyFor(model, reasoning, thinking) {
  const resolved = resolveThinkingLevel({ thinking, modelReasoning: reasoning });
  return JSON.parse(buildChatRequestBody({
    model: model.id ?? model.model,
    messages: [{ role: "user", content: "Inspect the place." }],
    stream: true,
    includeUsage: true,
    includeReasoning: true,
    reasoning,
    thinking: resolved.thinking,
  }));
}

test("every free model with published levels reaches its highest level through the shared policy", () => {
  const models = normalizeReasoning(mapModels(freeModelsWithLevels))
    .filter((model) => model.free && model.reasoning?.efforts?.length);
  assert.equal(models.length, freeModelsWithLevels.length, "all free level models survived mapping");

  for (const model of models) {
    const highest = highestEffort(model.reasoning);
    assert.ok(highest, `${model.id} publishes a highest level`);
    const body = bodyFor(model, model.reasoning);
    assert.equal(body.reasoning_effort, highest, `${model.id} sends its highest published level`);
    assert.equal(model.reasoning.efforts.includes(highest), true, `${model.id} publishes the level it sends`);
    assert.equal(body.stream, true);
    assert.equal(body.model, model.id);
  }
});

test("the fresh-install default is Forge V1.0 with every thinking level on the local engine", () => {
  assert.equal(FREE_DEFAULT.providerId, "forge");
  assert.equal(FREE_DEFAULT.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(FREE_DEFAULT.model, "forge-ai-v1.0");
  assert.equal(FREE_DEFAULT.modelName, "Forge V1.0");
  assert.equal(FREE_DEFAULT.modelContext, 16_384);
  assert.equal(FREE_DEFAULT.modelVision, false, "the local Qwen model has no image input");
  assert.equal(FREE_DEFAULT.modelReasoning.supported, true, "Forge V1.0 exposes thinking levels");
  assert.deepEqual(
    FREE_DEFAULT.modelReasoning.efforts,
    ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
    "Forge V1.0 exposes every level",
  );
  assert.equal(FREE_DEFAULT.modelReasoning.source, "model");
  const first = freeDefaults();
  assert.equal(first.thinking, "max", "the fresh setting starts at the strongest level");
  assert.equal(first.chatDefaultsRevision, CHAT_DEFAULTS_REVISION);
  assert.notEqual(first.modelReasoning.efforts, FREE_DEFAULT.modelReasoning.efforts);
  // Forge's level goes in its own prompt; the local engine gets no reasoning_effort field.
  const transportReasoning = { supported: true, source: "model" };
  const body = bodyFor({ id: first.model }, transportReasoning, first.thinking);
  assert.equal(Object.hasOwn(body, "reasoning_effort"), false, "the local engine receives no reasoning_effort field");
});

test("saved local runtimes and older Forge profiles move once to Forge V1.0 on the local engine", () => {
  assert.equal(CHAT_DEFAULTS_REVISION, 5);
  assert.equal(isRetiredLocalChatProvider("forge"), false, "Forge V1.0 is the app's local profile, not a retired runtime");
  assert.equal(isRetiredLocalChatProvider("ollama"), true);
  assert.equal(isRetiredLocalChatProvider("lmstudio"), true);
  assert.equal(isRetiredLocalChatProvider("kilo"), false, "a free remote model is kept");
  assert.equal(isRetiredLocalChatProvider(undefined), false);
  assert.equal(isRetiredChatSelection("forge", "Forge V1.0"), true, "a legacy Forge selection with no revision is migrated");
  assert.equal(isRetiredChatSelection("forge", "Forge V1.0", 4), true, "a Forge selection from the remote-route revision moves to the local engine");
  assert.equal(isRetiredChatSelection("forge", "Forge V1.0", 5), false, "a current Forge V1.0 selection is kept");
  assert.equal(isRetiredChatSelection("custom", "Forge V1.0", 5), true, "the old Forge label alone marks a local pick");
  assert.equal(isRetiredChatSelection("ollama", undefined), true);
  assert.equal(isRetiredChatSelection("kilo", "Nemotron 3.5 Super VL", 5), false, "a free remote selection is not migrated");
});

test("saved local, old Forge and prior automatic Kilo settings migrate once to the Forge V1.0 local profile", () => {
  const legacyForge = {
    providerId: "forge",
    baseUrl: "http://127.0.0.1:11435/v1",
    model: "forge-ai-v1.0",
    modelName: "Forge V1.0",
    thinking: "max",
    modelReasoning: { supported: true, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"], source: "model" },
    modelContext: 16_384,
    chatDefaultsRevision: 2,
  };
  const migratedForge = migrateChatProfile(structuredClone(legacyForge), 2);
  assert.equal(migratedForge.changed, true);
  assert.equal(migratedForge.settings.providerId, "forge");
  assert.equal(migratedForge.settings.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(migratedForge.settings.model, "forge-ai-v1.0");
  assert.equal(migratedForge.settings.modelName, "Forge V1.0");
  assert.equal(migratedForge.settings.thinking, "max", "a saved Forge thinking level is kept");
  assert.deepEqual(migratedForge.settings.modelReasoning.efforts, ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.equal(migratedForge.settings.modelContext, 16_384);
  assert.equal(migratedForge.settings.modelVision, false);
  assert.equal(migratedForge.settings.chatDefaultNotice, true);

  const ollama = migrateChatProfile({ providerId: "ollama", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:8b" }, 5);
  assert.equal(ollama.changed, true);
  assert.equal(ollama.settings.providerId, "forge");
  assert.equal(ollama.settings.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(ollama.settings.model, "forge-ai-v1.0");
  assert.equal(ollama.settings.chatDefaultNotice, true);

  const priorKiloDefault = migrateChatProfile({
    providerId: "kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "nvidia/nemotron-3.5-super-vl:free",
    modelName: "Nemotron 3.5 Super VL",
    thinking: "high",
    chatDefaultsRevision: 3,
  }, 3);
  assert.equal(priorKiloDefault.changed, true);
  assert.equal(priorKiloDefault.settings.providerId, "forge");
  assert.equal(priorKiloDefault.settings.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(priorKiloDefault.settings.model, "forge-ai-v1.0");
  assert.equal(priorKiloDefault.settings.chatDefaultNotice, true);

  const remoteForge = {
    providerId: "forge",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "forge-ai-v1.0",
    modelName: "Forge V1.0",
    thinking: "high",
    modelReasoning: { supported: true, efforts: ["none", "high"], source: "provider" },
    modelContext: 1_000_000,
    modelVision: true,
    chatDefaultsRevision: 4,
  };
  const localForge = migrateChatProfile(structuredClone(remoteForge), 4);
  assert.equal(localForge.changed, true, "a revision-4 Forge profile moves once to the local engine");
  assert.equal(localForge.settings.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(localForge.settings.modelContext, 16_384);
  assert.equal(localForge.settings.modelVision, false);
  assert.deepEqual(localForge.settings.modelReasoning.efforts, ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.equal(localForge.settings.thinking, "high", "the reader's chosen level is kept");
  assert.equal(localForge.settings.chatDefaultNotice, true);

  const currentForge = { ...structuredClone(localForge.settings), chatDefaultNotice: undefined, chatDefaultsRevision: 5 };
  const keptForge = migrateChatProfile(structuredClone(currentForge), 5);
  assert.equal(keptForge.changed, false, "a current Forge V1.0 selection is not migrated again");
  assert.equal(keptForge.settings.thinking, "high");
  assert.equal(keptForge.settings.chatDefaultNotice, undefined);

  const staleContext = migrateChatProfile({
    providerId: "forge",
    baseUrl: "http://127.0.0.1:11435/v1",
    model: "forge-ai-v1.0",
    modelName: "Forge V1.0",
    modelContext: 1_000_000,
    modelVision: true,
    modelReasoning: { supported: true, efforts: ["none", "high"], source: "provider" },
    chatDefaultsRevision: 5,
  }, 5);
  assert.equal(staleContext.changed, true, "a stale remote-era window on a revision-5 Forge profile is repaired");
  assert.equal(staleContext.settings.modelContext, 16_384);
  assert.equal(staleContext.settings.modelVision, false);
  assert.deepEqual(staleContext.settings.modelReasoning.efforts, ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);

  const deliberateKilo = migrateChatProfile({ providerId: "kilo", model: "meta/muse-ember-1.1:free", chatDefaultsRevision: 5 }, 5);
  assert.equal(deliberateKilo.changed, false, "a current non-default remote pick is kept");
});

test("simple greetings skip hidden reasoning while code and logic keep the chosen level", () => {
  const settings = {
    providerId: "kilo",
    thinking: "high",
    modelReasoning: { supported: true, efforts: ["none", "high"] },
  };
  assert.equal(replyThinkingForTurn(settings, "hey"), "none");
  assert.equal(replyThinkingForTurn(settings, "thanks, that fixed it"), "none");
  assert.equal(replyThinkingForTurn(settings, "fix my round logic"), "high");
  assert.equal(replyThinkingForTurn(settings, "make a shop"), "high");
  assert.equal(replyThinkingForTurn({ ...settings, thinking: "none" }, "fix my round logic"), "none");
  assert.equal(replyThinkingForTurn({ ...settings, providerId: "forge" }, "hey"), "none", "Forge V1.0 skips reasoning for small talk");
  assert.equal(
    replyThinkingForTurn({ ...settings, modelReasoning: { supported: true, efforts: ["low", "high"] } }, "hey"),
    "high",
    "a model without an instant level keeps its chosen level",
  );
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  const turnAt = main.indexOf("const turnThinking = replyThinkingForTurn(s, latestRequest)");
  const depthAt = main.indexOf("const depth =");
  assert.ok(turnAt > 0, "the chat turn applies the instant small-talk rule");
  assert.ok(depthAt > turnAt, "the max-depth prompt follows the effective turn thinking");
});

test("an automatic or unpublished model never receives an invented effort", () => {
  const [automatic] = mapModels([{
    id: "stepfun/step-5-preview",
    model_type: "chat",
    stream: true,
    capabilities: { reasoning: true },
  }]);
  assert.equal(highestEffort(automatic.reasoning), undefined);
  const autoBody = bodyFor(automatic, automatic.reasoning, "auto");
  assert.equal(Object.hasOwn(autoBody, "reasoning_effort"), false);

  const [unpublished] = mapModels([{
    id: "no-reasoning-info",
    model_type: "chat",
    stream: true,
    supported_parameters: ["tools"],
  }]);
  assert.equal(highestEffort(unpublished.reasoning), undefined);
  const plainBody = bodyFor(unpublished, unpublished.reasoning, "medium");
  assert.equal(Object.hasOwn(plainBody, "reasoning_effort"), false);
});
