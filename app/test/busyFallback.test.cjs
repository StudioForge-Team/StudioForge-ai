const test = require("node:test");
const assert = require("node:assert/strict");

const {
  QUIET_MODELS,
  isModelBusy,
  markModelBusy,
  modelKey,
  quietFallbackFor,
  resetBusyState,
} = require("../dist-electron/busyFallback.js");

test("every quiet route is a free HTTPS route with a real window", () => {
  assert.ok(QUIET_MODELS.length >= 10, "the fallback has enough routes to survive several busy models");
  const urls = {
    kilo: "https://ai-gateway.kilo.ai/api/v1",
    blockrun: "https://blockrun.ai/api/v1",
    ovh: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    llm7: "https://api.llm7.io/v1",
  };
  const keys = new Set();
  for (const candidate of QUIET_MODELS) {
    assert.equal(candidate.baseUrl, urls[candidate.providerId], `${candidate.model} uses its shipped URL`);
    const key = modelKey(candidate.providerId, candidate.model);
    assert.equal(keys.has(key), false, `${key} appears once`);
    keys.add(key);
    assert.ok(candidate.model.trim().length > 0);
    assert.ok(candidate.modelName.trim().length > 0);
    assert.ok(candidate.contextWindow >= 128_000, `${candidate.model} has a usable window`);
    assert.ok(["kilo", "blockrun", "ovh", "llm7"].includes(candidate.providerId));
  }
  assert.equal(QUIET_MODELS.find((candidate) => candidate.providerId === "kilo").trainsOnPrompts, true);
  assert.equal(QUIET_MODELS.find((candidate) => candidate.providerId === "blockrun").trainsOnPrompts, true);
  assert.equal(QUIET_MODELS.find((candidate) => candidate.providerId === "ovh").trainsOnPrompts, undefined);
  assert.ok(
    QUIET_MODELS.some((candidate) => candidate.providerId === "blockrun" && candidate.model === "nvidia/nemotron-3.5-lightning"),
    "BlockRun's spare Lightning route is available without adding a duplicate picker row",
  );
});

test("a busy Kilo model tries BlockRun's spare capacity first", () => {
  resetBusyState();
  const pick = quietFallbackFor("kilo", "reflection/beam-contributor");
  assert.equal(pick.providerId, "blockrun");
  assert.equal(pick.model, "stepfun/step-5-preview");
});

test("a busy BlockRun model tries Kilo's fast model first", () => {
  resetBusyState();
  const pick = quietFallbackFor("blockrun", "stepfun/step-5-preview");
  assert.equal(pick.providerId, "kilo");
  assert.equal(pick.model, "nvidia/nemotron-3.5-lightning:free");
});

test("a busy OVH DeepSeek route tries BlockRun's spare capacity first", () => {
  resetBusyState();
  const pick = quietFallbackFor("ovh", "DeepSeek-V4.1-Flash-1017");
  assert.equal(pick.providerId, "blockrun");
  assert.equal(pick.model, "stepfun/step-5-preview");
});

test("tried and recently busy routes are skipped", () => {
  resetBusyState();
  markModelBusy("blockrun", "stepfun/step-5-preview", 120);
  const tried = new Set([modelKey("kilo", "nvidia/nemotron-3.5-lightning:free")]);
  const pick = quietFallbackFor("kilo", "reflection/beam-contributor", tried);
  assert.equal(pick.providerId, "ovh");
  assert.equal(pick.model, "DeepSeek-V4.1-Flash-1017");
});

test("the second fallback is chosen relative to the route that just failed", () => {
  resetBusyState();
  let provider = "kilo";
  let model = "reflection/beam-contributor";
  const tried = new Set([modelKey(provider, model)]);
  const picks = [];
  for (let i = 0; i < 2; i += 1) {
    const pick = quietFallbackFor(provider, model, tried);
    picks.push(pick);
    tried.add(modelKey(provider, model));
    tried.add(modelKey(pick.providerId, pick.model));
    provider = pick.providerId;
    model = pick.model;
  }
  assert.equal(picks[0].providerId, "blockrun");
  assert.equal(picks[1].providerId, "kilo");
  assert.equal(picks[1].model, "nvidia/nemotron-3.5-lightning:free");
});

test("the current route is never returned, and all-busy returns null", () => {
  resetBusyState();
  const current = QUIET_MODELS.find((candidate) => candidate.providerId === "kilo");
  const pick = quietFallbackFor(current.providerId, current.model);
  assert.equal(pick.providerId, "blockrun");
  assert.notEqual(pick.model, current.model);
  for (const candidate of QUIET_MODELS) markModelBusy(candidate.providerId, candidate.model, 60);
  assert.equal(quietFallbackFor("kilo", current.model), null);
});

test("busy memory expires, and a long quota is capped at ten minutes", () => {
  resetBusyState();
  markModelBusy("ovh", "Qwen3.8-27B", 60, 1_000);
  assert.equal(isModelBusy("ovh", "Qwen3.8-27B", 1_000 + 30_000), true);
  assert.equal(isModelBusy("ovh", "Qwen3.8-27B", 1_000 + 60_001), false);

  markModelBusy("ovh", "Qwen3.6-27B", 7_200, 0);
  assert.equal(isModelBusy("ovh", "Qwen3.6-27B", 599_999), true);
  assert.equal(isModelBusy("ovh", "Qwen3.6-27B", 600_001), false);
});
