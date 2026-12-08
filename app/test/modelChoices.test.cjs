const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildModelChoices,
  clampModelCursor,
  fallbackModelChoice,
  filterModelChoices,
  groupModelChoices,
  insertFallbackChoice,
  modelChoiceAt,
  modelChoiceKey,
  modelCursorFor,
  stepModelCursor,
} = require("../dist-chat/modelChoices.js");

const PROVIDERS = [
  {
    id: "pollinations",
    name: "Pollinations (free)",
    description: "Free keyless chat.",
    baseUrl: "https://text.pollinations.ai/openai",
    keyless: true,
    recommended: true,
    recommendedModel: "openai-fast",
  },
  {
    id: "llm7",
    name: "LLM7 (free)",
    description: "Free keyless gateway.",
    baseUrl: "https://api.llm7.io/v1",
    keyless: true,
    recommendedModel: "gpt-oss:20b",
  },
  {
    id: "kilo",
    name: "Kilo (free)",
    description: "Free keyless gateway.",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    keyless: true,
    recommendedModel: "nvidia/nemotron-3.5-super-vl:free",
    trainsOnPrompts: true,
  },
  {
    id: "ollama",
    name: "Ollama (local, free)",
    description: "Models on this PC.",
    baseUrl: "http://127.0.0.1:11434/v1",
    keyless: true,
  },
];

const CATALOG = {
  pollinations: [
    { id: "openai-fast", name: "OpenAI Fast", streaming: true, toolCalls: true, free: true },
  ],
  llm7: [
    { id: "gemma4:31b", streaming: true, toolCalls: true, free: true },
    { id: "gpt-oss:20b", streaming: true, toolCalls: true, free: true },
    { id: "mistral-Nemo-Instruct-2407", streaming: true, toolCalls: false, free: true },
  ],
  kilo: [
    { id: "nvidia/nemotron-3-ultra-550b-a55b:free", streaming: true, toolCalls: true, free: true },
    { id: "nvidia/nemotron-3.5-super-vl:free", streaming: true, toolCalls: true, free: true },
    { id: "meta/muse-ember-1.1:free", streaming: true, toolCalls: true, free: true },
    { id: "recursive/flint-v1.1:free", streaming: true, toolCalls: true, free: true },
  ],
  ollama: [
    { id: "qwen3:8b", streaming: true, toolCalls: true, free: true },
  ],
};

test("the directory lists every good free model and puts quality sections first", () => {
  const choices = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(choices.length, 9);
  assert.deepEqual(
    [...new Set(choices.map((choice) => choice.tier))],
    ["powerful", "standard", "local"],
    "Powerful, Standard and On this PC are the only sections",
  );
  assert.deepEqual(
    choices.filter((choice) => choice.tier === "powerful").map((choice) => choice.model.id),
    [
      "openai-fast",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "meta/muse-ember-1.1:free",
    ],
    "the strongest free models lead the powerful section",
  );
  assert.equal(choices[4].model.id, "gpt-oss:20b", "the active standard model leads its own section");
  assert.equal(choices[choices.length - 1].model.id, "qwen3:8b");
  assert.equal(choices[0].providerLabel, "Pollinations", "the provider label keeps only its short name");
});

test("the directory groups by quality, not by provider", () => {
  const choices = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  const groups = groupModelChoices(choices);
  assert.deepEqual(groups.map((group) => group.label), ["Powerful", "Standard", "On this PC"]);
  assert.deepEqual(groups.map((group) => group.choices.length), [4, 4, 1]);
  assert.equal(groups[1].choices[0].model.id, "gpt-oss:20b");
  assert.equal(groups[1].choices[0].recommended, true, "LLM7 recommends gpt-oss:20b");
  assert.equal(groups[2].choices[0].providerLabel, "Ollama");
  assert.equal(groups[2].tier, "local");
  assert.ok(groups.every((group) => group.hint.length > 0), "each section explains itself");
});

test("junk and paid catalogue entries are removed before grouping", () => {
  const choices = buildModelChoices(
    PROVIDERS,
    {
      ...CATALOG,
      kilo: [
        ...CATALOG.kilo,
        { id: "liquid/lfm-3-1.7b:free", streaming: true, toolCalls: true, free: true },
        { id: "scaledown/toolcall:free", streaming: true, toolCalls: true, free: true },
        { id: "kilo-auto/free", streaming: true, toolCalls: true, free: true },
        { id: "nvidia/nemotron-3.5-super-vl", streaming: true, toolCalls: true, free: false },
      ],
    },
    { providerId: "llm7", model: "gpt-oss:20b" },
  );
  assert.equal(choices.length, 9);
  assert.equal(
    choices.some((choice) => /lfm|toolcall|kilo-auto|nemotron-3\.5-super-vl$/i.test(choice.model.id)),
    false,
    "only good free models reach a row",
  );
});

test("search spans models, providers, sections and published descriptions", () => {
  const choices = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.deepEqual(filterModelChoices(choices, "mistral").map((choice) => choice.model.id), [
    "mistral-Nemo-Instruct-2407",
  ]);
  assert.deepEqual(filterModelChoices(choices, "gemma").map((choice) => choice.model.id), ["gemma4:31b"]);
  assert.deepEqual(filterModelChoices(choices, "ollama").map((choice) => choice.model.id), ["qwen3:8b"]);
  assert.equal(filterModelChoices(choices, "keyless").length, 8, "every remote free row matches keyless");
  assert.equal(filterModelChoices(choices, "powerful").length, 4, "a section name is searchable");
  assert.deepEqual(filterModelChoices(choices, "on this pc").map((choice) => choice.model.id), ["qwen3:8b"]);
  assert.deepEqual(filterModelChoices(choices, "free chat").map((choice) => choice.model.id), ["openai-fast"]);
  assert.equal(filterModelChoices(choices, "nothing-here").length, 0);
});

test("arrow movement clamps, Enter resolves the highlighted choice, and the current model is located", () => {
  const choices = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(modelCursorFor(choices, { providerId: "llm7", model: "gpt-oss:20b" }), 4);
  assert.equal(modelCursorFor(choices, { providerId: "ollama", model: "qwen3:8b" }), 8);
  assert.equal(modelCursorFor(choices, { providerId: "missing", model: "missing" }), 0);

  assert.equal(stepModelCursor(choices.length, 4, 1), 5);
  assert.equal(stepModelCursor(choices.length, choices.length - 1, 1), choices.length - 1);
  assert.equal(stepModelCursor(choices.length, 0, -1), 0);
  assert.equal(stepModelCursor(0, 8, 1), 0);
  assert.equal(clampModelCursor(0, 4), 0);
  assert.equal(clampModelCursor(3, 8), 2);
  assert.equal(modelChoiceAt(choices, 99).model.id, "qwen3:8b");
});

test("a catalogue failure puts the saved model at the head of its own section", () => {
  const withoutSaved = {
    ...CATALOG,
    llm7: CATALOG.llm7.filter((model) => model.id !== "gpt-oss:20b"),
  };
  const base = buildModelChoices(PROVIDERS, withoutSaved, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(base.some((choice) => choice.model.id === "gpt-oss:20b"), false);
  const saved = fallbackModelChoice(PROVIDERS[1], "gpt-oss:20b", "GPT OSS 20B");
  const choices = insertFallbackChoice(base, saved);
  assert.equal(choices.length, 9);
  assert.equal(choices[4].model.id, "gpt-oss:20b");
  assert.equal(choices[4].tier, "standard");
  assert.equal(choices[4].providerLabel, "LLM7");
  assert.deepEqual(
    groupModelChoices(choices).map((group) => group.label),
    ["Powerful", "Standard", "On this PC"],
    "the fallback cannot split its section",
  );
  assert.equal(insertFallbackChoice(choices, saved).length, 9, "an already-present fallback is not duplicated");
});

test("the saved-model fallback keeps its saved reasoning and vision capabilities", () => {
  const reasoning = { supported: true, efforts: ["medium", "high"], defaultEffort: "medium", source: "provider" };
  const current = fallbackModelChoice(PROVIDERS[1], "gpt-oss:20b", "GPT OSS 20B", undefined, reasoning, true);
  assert.equal(current.label, "GPT OSS 20B");
  assert.equal(current.key, modelChoiceKey("llm7", "gpt-oss:20b"));
  assert.equal(current.recommended, true);
  assert.equal(current.savedFallback, true, "an unconfirmed saved row is not presented as a listed free model");
  assert.equal(current.providerName, "LLM7 (free)");
  assert.equal(current.tier, "standard");
  assert.deepEqual(current.model.reasoning, reasoning);
  assert.equal(current.model.vision, true);

  const kilo = fallbackModelChoice(PROVIDERS[2], "nvidia/nemotron-3.5-super-vl:free", "Nemotron 3.5 Super VL");
  assert.equal(kilo.savedFallback, true);
  assert.equal(kilo.model.trainsOnPrompts, true, "a saved Kilo row keeps its training warning when the catalogue fails");
});

test("an empty provider catalogue adds no rows and raises no selection", () => {
  const choices = buildModelChoices(
    PROVIDERS,
    { ...CATALOG, ollama: [] },
    { providerId: "ollama", model: "qwen3:8b" },
  );
  assert.equal(choices.some((choice) => choice.providerId === "ollama"), false);
  assert.equal(choices.length, 8);
  assert.equal(modelCursorFor(choices, { providerId: "ollama", model: "qwen3:8b" }), 0);
  assert.equal(groupModelChoices([]).length, 0, "an empty directory groups into nothing");
  assert.equal(modelChoiceAt([], 0), undefined, "Enter has no choice to activate");
  assert.equal(stepModelCursor(0, 0, 1), 0, "arrow keys stay put in an empty directory");
  assert.deepEqual(filterModelChoices(choices, "nothing-here"), [], "a search with no match clears the list");
  assert.equal(filterModelChoices(choices, "  ").length, choices.length, "clearing the search restores every row");
});
