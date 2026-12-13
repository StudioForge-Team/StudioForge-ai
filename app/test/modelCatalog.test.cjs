const test = require("node:test");
const assert = require("node:assert/strict");

const { contextWindowFor, listableModels, mapModels, OVH_MODELS, publishedContextWindow } = require("../dist-electron/modelList");

test("LLM7 keeps only the anonymous turbo lane, not paid pro ids", () => {
  const raw = [
    { id: "gemma4:31b", tier: "turbo", model_type: "chat", stream: true, usage_based_only: false },
    { id: "gpt-oss:20b", tier: "turbo", model_type: "chat", stream: true, usage_based_only: false },
    { id: "gpt-oss:120b", tier: "pro", model_type: "chat", stream: true, usage_based_only: false },
    { id: "kimi-k2.7-code", tier: "pro", model_type: "chat", stream: true, usage_based_only: false },
    { id: "minimax-m3", tier: "pro", model_type: "chat", stream: true, usage_based_only: false },
    { id: "mistral-Nemo-Instruct-2407", tier: "turbo", model_type: "chat", stream: true, usage_based_only: false },
    { id: "paid-chat-model", tier: "pro", model_type: "chat", stream: true, usage_based_only: true },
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

test("OVH keeps only its top-tier anonymous chat models", () => {
  assert.deepEqual(
    OVH_MODELS.map((model) => model.id),
    ["DeepSeek-V4.1-Flash-1017", "Qwen3.8-27B", "Qwen3.6-27B", "qwen3.6-35b-a3b", "gpt-oss-120b"],
    "the static OVH list is the same top tier the picker shows",
  );
  const raw = [
    { id: "DeepSeek-V4.1-Flash-1017", pricing: { prompt: "0.00000031", completion: "0.00000125" } },
    { id: "Qwen3.6-27B", pricing: { prompt: "0.00000071", completion: "0.00000425" } },
    { id: "qwen3.6-35b-a3b", pricing: { prompt: "0.00000012", completion: "0.00000047" } },
    { id: "gpt-oss-120b", pricing: { prompt: "0.00000009", completion: "0.00000047" } },
    { id: "Qwen3.8-27B", pricing: { prompt: "0.00000047", completion: "0.00000319" } },
    { id: "Qwen3.5-9B", pricing: { prompt: "0.00000012", completion: "0.00000018" } },
    { id: "bge-m3", pricing: { prompt: "0.00000001", completion: "0" } },
    { id: "stable-diffusion-xl-base-v10", pricing: { prompt: "0", completion: "0" } },
  ];
  assert.deepEqual(
    listableModels("ovh", raw).map((model) => model.id),
    ["DeepSeek-V4.1-Flash-1017", "Qwen3.6-27B", "qwen3.6-35b-a3b", "gpt-oss-120b", "Qwen3.8-27B"],
    "OVH's anonymous lane exposes many models, but only the top tier belongs in the picker",
  );
});

test("BlockRun keeps only its four free flagships, not the paid catalog", () => {
  const raw = [
    { id: "stepfun/step-5-preview", model_type: "chat", stream: true, billing_mode: "free" },
    { id: "thinkingmachines/inkling-2-small", model_type: "chat", stream: true, billing_mode: "free" },
    { id: "nvidia/minimax-m3.1-flash", model_type: "chat", stream: true, billing_mode: "free" },
    { id: "nvidia/nemotron-3.5-lightning", model_type: "chat", stream: true, billing_mode: "free" },
    { id: "nvidia/nemotron-3.5-bolt", model_type: "chat", stream: true, billing_mode: "free" },
    { id: "nvidia/nemotron-3-ultra-550b", model_type: "chat", stream: true, billing_mode: "free" },
    { id: "anthropic/claude-opus-5", model_type: "chat", stream: true, billing_mode: "paid" },
    { id: "openai/gpt-6-astra", model_type: "chat", stream: true },
    { id: "stepfun/step-5-preview-embed", model_type: "embedding", stream: false, billing_mode: "free" },
  ];
  assert.deepEqual(
    listableModels("blockrun", raw).map((model) => model.id),
    [
      "stepfun/step-5-preview",
      "thinkingmachines/inkling-2-small",
      "nvidia/minimax-m3.1-flash",
      "nvidia/nemotron-3.5-bolt",
    ],
    "only the strongest and fastest free BlockRun flagships reach the directory",
  );
});

test("the shared relay keeps chat models and drops non-chat rows", () => {
  const raw = [
    { id: "glm-4.7-flash", model_type: "chat", context_length: 200_000, capabilities: { streaming: true } },
    { id: "deepseek/deepseek-r1:free", model_type: "chat", context_length: 163_840 },
    { id: "embed-model", model_type: "embedding", stream: false },
    { id: "whisper-large", model_type: "audio_to_text", stream: false },
  ];
  assert.deepEqual(
    listableModels("relay", raw).map((model) => model.id),
    ["glm-4.7-flash", "deepseek/deepseek-r1:free"],
    "the relay catalogue only offers chat rows",
  );
});

test("published context windows survive mapping and have a saved-model fallback", () => {
  const [flat] = mapModels([{ id: "big-window", model_type: "chat", stream: true, context_length: 1_048_576 }]);
  assert.equal(flat.contextWindow, 1_048_576, "a flat context_length becomes the window");

  const [nested] = mapModels([{ id: "nested-window", model_type: "chat", stream: true, context_window: { tokens: 262_144 } }]);
  assert.equal(nested.contextWindow, 262_144, "LLM7's nested window becomes the same field");

  const [openrouter] = mapModels([{ id: "served-window", model_type: "chat", stream: true, top_provider: { context_length: 131_072 } }]);
  assert.equal(openrouter.contextWindow, 131_072, "the serving endpoint's window is accepted too");

  const [unknown] = mapModels([{ id: "no-window", model_type: "chat", stream: true }]);
  assert.equal(Object.hasOwn(unknown, "contextWindow"), false, "a provider that says nothing gets no guessed window");

  const [zero] = mapModels([{ id: "zero-window", model_type: "chat", stream: true, context_length: 0 }]);
  assert.equal(Object.hasOwn(zero, "contextWindow"), false, "OVH's zero placeholder is not a window");

  assert.equal(contextWindowFor({ id: "short", context_length: 2_048 }), undefined, "a non-chat window is ignored");
  assert.equal(publishedContextWindow("ovh", "DeepSeek-V4.1-Flash-1017"), 1_048_576);
  assert.equal(publishedContextWindow("ovh", "Qwen3.8-27B"), 262_144);
  assert.equal(publishedContextWindow("ovh", "Qwen3.6-27B"), 262_144);
  assert.equal(publishedContextWindow("ovh", "qwen3.6-35b-a3b"), 262_144);
  assert.equal(publishedContextWindow("ovh", "gpt-oss-120b"), 131_072);
  assert.equal(publishedContextWindow("kilo", "nvidia/nemotron-3.5-super-vl:free"), 1_000_000);
  assert.equal(publishedContextWindow("blockrun", "stepfun/step-5-preview"), 1_048_576);
  assert.equal(publishedContextWindow("blockrun", "nvidia/nemotron-3.5-bolt"), 131_072);
  assert.equal(publishedContextWindow("llm7", "gemma4:31b"), 256_000);
  assert.equal(publishedContextWindow("ollama", "qwen3:8b"), undefined, "a local model is never given a remote window");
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

test("BlockRun's free flag, vision and reasoning survive mapping", () => {
  const [step] = mapModels([
    {
      id: "stepfun/step-5-preview",
      model_type: "chat",
      stream: true,
      billing_mode: "free",
      capabilities: { streaming: true, vision: true, reasoning: true },
    },
  ]);
  assert.equal(step.free, true, "billing_mode free is a free model");
  assert.equal(step.vision, true, "BlockRun publishes image input");
  assert.equal(step.toolCalls, true, "tools were tested live");
  assert.deepEqual(step.reasoning, { supported: true }, "always-on thinking shows as Automatic");

  const [textOnly] = mapModels([
    {
      id: "text-only",
      model_type: "chat",
      stream: true,
      capabilities: { streaming: true, vision: false, reasoning: false },
    },
  ]);
  assert.equal(textOnly.free, false, "a row without free billing is not claimed as free");
  assert.equal(textOnly.vision, false);
  assert.equal(Object.hasOwn(textOnly, "reasoning"), false, "a false flag is not a known reasoning capability");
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
