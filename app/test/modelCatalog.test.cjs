const test = require("node:test");
const assert = require("node:assert/strict");

const { listableModels, mapModels } = require("../dist-electron/modelList");

test("LLM7 keeps only the anonymous turbo lane, not paid pro ids", () => {
  const raw = [
    { id: "gemma4:31b", tier: "turbo", model_type: "chat", stream: true, usage_based_only: false },
    { id: "gpt-oss:20b", tier: "turbo", model_type: "chat", stream: true, usage_based_only: false },
    { id: "gpt-oss:120b", tier: "pro", model_type: "chat", stream: true, usage_based_only: false },
    { id: "kimi-k2.7-code", tier: "pro", model_type: "chat", stream: true, usage_based_only: false },
    { id: "minimax-m3", tier: "pro", model_type: "chat", stream: true, usage_based_only: false },
    { id: "mistral-Nemo-Instruct-2407", tier: "turbo", model_type: "chat", stream: true, usage_based_only: false },
    { id: "gemini-3-flash", tier: "pro", model_type: "chat", stream: true, usage_based_only: true },
    { id: "claude-opus-4-6", tier: "pro", model_type: "chat", stream: true, usage_based_only: true },
    { id: "whisper-large", tier: "turbo", model_type: "audio_to_text", stream: false },
  ];
  assert.deepEqual(
    listableModels("llm7", raw).map((model) => model.id),
    ["gemma4:31b", "gpt-oss:20b", "mistral-Nemo-Instruct-2407"],
    "pro ids can omit usage_based_only but still answer 402 without a funded account",
  );
});

test("Kilo keeps only the ids its anonymous free lane can serve", () => {
  const raw = [
    { id: "nvidia/nemotron-3.5-super-vl:free", model_type: "chat", stream: true, isFree: true },
    { id: "meta/muse-ember-1.1:free", model_type: "chat", stream: true, isFree: true },
    { id: "reflection/beam-contributor", model_type: "chat", stream: true, isFree: true },
    { id: "liquid/lfm-3-1.7b:free", model_type: "chat", stream: true, isFree: true },
    { id: "nvidia/nemotron-3.5-super-vl", model_type: "chat", stream: true, isFree: false },
    { id: "openai/gpt-5.4", model_type: "chat", stream: true },
    { id: "voxtral-large", model_type: "audio_to_text", stream: false },
  ];
  assert.deepEqual(
    listableModels("kilo", raw).map((model) => model.id),
    [
      "nvidia/nemotron-3.5-super-vl:free",
      "meta/muse-ember-1.1:free",
      "reflection/beam-contributor",
      "liquid/lfm-3-1.7b:free",
    ],
    "only ids marked free by Kilo reach the directory; the renderer's quality filter trims weak ones",
  );
});

test("a future LLM7 catalogue without a tier is not silently emptied", () => {
  const raw = [{ id: "new-chat-model", model_type: "chat", stream: true, usage_based_only: false }];
  assert.deepEqual(listableModels("llm7", raw).map((model) => model.id), ["new-chat-model"]);
});

test("Kilo's training flag and published tool support survive mapping", () => {
  const [training] = mapModels([
    {
      id: "free-chat",
      model_type: "chat",
      stream: true,
      supported_parameters: ["tools", "reasoning"],
      mayTrainOnYourPrompts: true,
    },
  ]);
  assert.equal(training.toolCalls, true);
  assert.equal(training.trainsOnPrompts, true);

  const [noTools] = mapModels([
    { id: "no-tools", model_type: "chat", stream: true, supported_parameters: ["temperature"] },
  ]);
  assert.equal(noTools.toolCalls, false, "a published tool list without tools means no tools");

  const [unknown] = mapModels([{ id: "unknown-capabilities" }]);
  assert.equal(unknown.toolCalls, true, "a provider that publishes no tool list keeps the old default");
  assert.equal(Object.hasOwn(unknown, "trainsOnPrompts"), false);
});

test("LLM7's native modality and tool fields become picker capabilities", () => {
  const mapped = mapModels([
    {
      id: "vision-chat",
      model_type: "chat",
      stream: true,
      tools_calling: true,
      modalities: { input: ["text", "image"] },
    },
    {
      id: "text-only",
      model_type: "chat",
      stream: true,
      tools_calling: false,
      modalities: { input: ["text"] },
    },
  ]);
  assert.equal(mapped[0].vision, true);
  assert.equal(mapped[0].toolCalls, true);
  assert.equal(mapped[1].vision, false);
  assert.equal(mapped[1].toolCalls, false);
});
