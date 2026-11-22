import { test } from "node:test";
import assert from "node:assert/strict";
import { applyKnownReasoning, normalizeReasoning } from "../dist-electron/knownReasoning.js";
import { effortToSend } from "../dist-electron/reasoning.js";

const base = { streaming: true, toolCalls: true, free: false };

test("NVIDIA's Step 5 exposes its documented levels and faster default", () => {
  const [known] = applyKnownReasoning("nvidia", [{ id: "stepfun-ai/step-5-preview", ...base }]);
  assert.deepEqual(known.reasoning.efforts, ["low", "medium", "high"]);
  assert.equal(known.reasoning.defaultEffort, "low");
  assert.match(known.reasoning.note, /Low is StudioForge's faster default/);
  const [model] = normalizeReasoning("nvidia", [known]);
  assert.deepEqual(model.reasoning.efforts, ["low", "medium", "high", "max"]);
  assert.equal(model.reasoning.maxIsMapped, true);
  assert.match(model.reasoning.note, /Max uses the highest published level/);
  assert.equal(effortToSend(model.reasoning, "high"), "high");
  assert.equal(effortToSend(model.reasoning, "low"), "low");
  assert.equal(effortToSend(model.reasoning, "max"), "high");
  assert.equal(effortToSend(model.reasoning, "auto"), undefined);
});

test("GPT-OSS keeps its documented levels plus an honest Max", () => {
  const [known] = applyKnownReasoning("nvidia", [{ id: "openai/gpt-oss-20b", ...base }]);
  assert.deepEqual(known.reasoning?.efforts, ["low", "medium", "high"]);
  const [model] = normalizeReasoning("nvidia", [known]);
  assert.deepEqual(model.reasoning?.efforts, ["low", "medium", "high", "max"]);
  assert.equal(effortToSend(model.reasoning, "max"), "high");
  assert.equal(effortToSend(model.reasoning, "low"), "low");
});

test("OpenRouter gets the full documented ladder", () => {
  const normalized = normalizeReasoning("openrouter", [
    { id: "some/model:free", ...base, reasoning: { supported: true, efforts: ["low", "medium", "high"], defaultEffort: "medium" } },
  ]);
  assert.deepEqual(normalized[0].reasoning.efforts, ["minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.equal(normalized[0].reasoning.maxIsMapped, false);
  assert.equal(effortToSend(normalized[0].reasoning, "max"), "max");
  assert.equal(effortToSend(normalized[0].reasoning, "xhigh"), "xhigh");
});

test("a model that only reaches medium is not given a fake Max", () => {
  const [model] = normalizeReasoning("", [
    { id: "small/model", ...base, reasoning: { supported: true, efforts: ["low", "medium"] } },
  ]);
  assert.deepEqual(model.reasoning.efforts, ["low", "medium"]);
  assert.equal(model.reasoning.maxIsMapped, undefined);
});

test("providers without a record are left untouched", () => {
  const [model] = applyKnownReasoning("openrouter", [{ id: "stepfun-ai/step-5-preview", ...base }]);
  assert.equal(model.reasoning, undefined);
});
