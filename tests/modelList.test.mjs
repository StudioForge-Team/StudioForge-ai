import { test } from "node:test";
import assert from "node:assert/strict";
import { isFreeModel, listableModels, mapModels, rawModelList } from "../dist-electron/modelList.js";

test("zero pricing from the provider marks a model free", () => {
  assert.equal(isFreeModel("some/model", { prompt: "0", completion: "0" }), true);
  assert.equal(isFreeModel("some/model", { prompt: "0.0000001", completion: "0" }), false);
  assert.equal(isFreeModel("some/model", { prompt: "0.4", completion: "1.2" }), false);
});

test("provider catalogs are accepted as an envelope, Google models array or a bare array", () => {
  assert.deepEqual(rawModelList({ data: [{ id: "a" }] }).map((m) => m.id), ["a"]);
  assert.deepEqual(rawModelList([{ id: "b" }]).map((m) => m.id), ["b"]);
  assert.deepEqual(rawModelList({ models: [{ id: "models/c" }] }).map((m) => m.id), ["models/c"]);
  assert.deepEqual(rawModelList({ data: null }), []);
  assert.deepEqual(rawModelList(null), []);
});

test("LLM7's keyless catalog keeps only free turbo chat models", () => {
  const raw = [
    { id: "pro-chat", tier: "pro", model_type: "chat" },
    { id: "free-chat", tier: "turbo", model_type: "chat" },
    { id: "free-audio", tier: "turbo", model_type: "audio_to_text" },
    { id: "free-untyped", tier: "turbo" },
  ];
  assert.deepEqual(listableModels("llm7", raw).map((m) => m.id), ["free-chat", "free-untyped"]);
  // Gemini's OpenAI-compatible chat endpoint takes model ids without the native `models/` prefix.
  assert.deepEqual(listableModels("gemini", [{ id: "models/gemini-2.5-flash" }]).map((m) => m.id), ["gemini-2.5-flash"]);
  // Other providers keep their complete catalog, including paid entries.
  assert.deepEqual(listableModels("openrouter", raw).map((m) => m.id), raw.map((m) => m.id));
});

test("free id conventions are recognised", () => {
  assert.equal(isFreeModel("openrouter/free"), true);
  assert.equal(isFreeModel("vendor/model:free"), true);
  assert.equal(isFreeModel("beam-free"), true);
});

test("a model with no pricing and no free id is not labelled free", () => {
  assert.equal(isFreeModel("nvidia/nemotron-3-super-120b-a12b"), false);
  assert.equal(isFreeModel("meta/llama-3.3-70b-instruct", {}), false);
});

test("mapModels keeps names, defaults capabilities and marks free entries", () => {
  const models = mapModels([
    { id: "vendor/paid", name: "Paid Model", pricing: { prompt: "0.5", completion: "1" } },
    { id: "vendor/free-one:free", display_name: "Free One" },
    { id: "vendor/plain", capabilities: { streaming: false, toolCalls: false } },
    { id: "vendor/zero", pricing: { prompt: "0", completion: "0", request: "0" } },
  ]);
  assert.deepEqual(
    models.map((m) => [m.id, m.name, m.streaming, m.toolCalls, m.free]),
    [
      ["vendor/paid", "Paid Model", true, true, false],
      ["vendor/free-one:free", "Free One", true, true, true],
      ["vendor/plain", undefined, false, false, false],
      ["vendor/zero", undefined, true, true, true],
    ],
  );
});

test("reasoning levels come only from provider-published fields", () => {
  const [gpt5, claude, gemini, llama, vercelGpt5, unknown] = mapModels([
    {
      id: "openai/gpt-5",
      supported_parameters: ["reasoning", "reasoning_effort", "tools"],
      reasoning: { mandatory: true, supported_efforts: ["minimal", "low", "medium", "high"], default_effort: "medium" },
    },
    {
      id: "anthropic/claude-sonnet-4.5",
      supported_parameters: ["reasoning", "tools"],
      reasoning: { mandatory: false },
    },
    { id: "google/gemini-2.5-pro", supported_parameters: ["reasoning"], reasoning: { mandatory: true } },
    { id: "meta/llama-3.3-70b", supported_parameters: ["tools", "temperature"] },
    {
      id: "openai/gpt-5",
      supported_parameters: ["reasoning"],
      reasoning_options: [{ type: "effort", values: ["minimal", "low", "medium", "high"] }],
    },
    { id: "nvidia/nemotron" },
  ]);
  assert.deepEqual(gpt5.reasoning, {
    supported: true,
    efforts: ["minimal", "low", "medium", "high"],
    defaultEffort: "medium",
    mandatory: true,
  });
  // Reasoning is available but no effort levels are published: the app must not invent them.
  assert.deepEqual(claude.reasoning, { supported: true });
  assert.deepEqual(gemini.reasoning, { supported: true, mandatory: true });
  // The provider enumerated the parameters and reasoning is not one of them.
  assert.deepEqual(llama.reasoning, { supported: false });
  assert.deepEqual(vercelGpt5.reasoning, { supported: true, efforts: ["minimal", "low", "medium", "high"] });
  // Nothing published at all: no capability, so the UI keeps its unverified fallback.
  assert.equal(unknown.reasoning, undefined);
});
