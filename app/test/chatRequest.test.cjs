const test = require("node:test");
const assert = require("node:assert/strict");

const { buildChatRequestBody } = require("../dist-electron/chatRequest.js");
const { FREE_DEFAULT, freeDefaults } = require("../dist-electron/freeDefault.js");
const { mapModels } = require("../dist-electron/modelList.js");
const { normalizeReasoning } = require("../dist-electron/modelReasoning.js");
const { highestEffort } = require("../dist-electron/reasoning.js");
const { resolveThinkingLevel } = require("../dist-electron/thinkingPolicy.js");
const { forgeThinkingDirective, withForgeThinking } = require("../dist-electron/forgeChat.js");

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

test("the fresh-install default is Forge V1.0 with every thinking level", () => {
  assert.equal(FREE_DEFAULT.providerId, "forge", "the default is the Forge V1.0 app model");
  assert.equal(FREE_DEFAULT.model, "forge-ai-v1.0");
  assert.equal(FREE_DEFAULT.modelName, "Forge V1.0");
  assert.deepEqual(
    FREE_DEFAULT.modelReasoning.efforts,
    ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    "Forge V1.0 exposes every level",
  );
  assert.equal(FREE_DEFAULT.modelReasoning.source, "model");
  const first = freeDefaults();
  assert.notEqual(first.modelReasoning.efforts, FREE_DEFAULT.modelReasoning.efforts);
  // A fresh install goes through the same normalisation the startup refresh uses.
  const [normalized] = normalizeReasoning([{
    id: first.model,
    streaming: true,
    toolCalls: true,
    free: true,
    reasoning: first.modelReasoning,
  }]);
  assert.ok(normalized.reasoning.efforts.includes("max"), "the picker keeps its Max entry");
  assert.equal(first.thinking, "max", "the fresh setting starts at the strongest level");
  const body = bodyFor({ id: first.model }, normalized.reasoning, first.thinking);
  assert.equal(body.reasoning_effort, "max", "Forge V1.0 carries the selected level");
});

test("Forge's chosen level changes its own instructions", () => {
  assert.equal(forgeThinkingDirective("auto"), "", "Auto adds no level instruction");
  assert.match(forgeThinkingDirective("max"), /maximum care/i);
  const messages = [
    { role: "system", content: "Base instructions." },
    { role: "user", content: "Build it." },
  ];
  const next = withForgeThinking(messages, "low");
  assert.notEqual(next, messages, "the saved conversation is not mutated");
  assert.match(next[0].content, /Forge V1\.0 reasoning level: low/);
  assert.equal(next[1].content, "Build it.");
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
