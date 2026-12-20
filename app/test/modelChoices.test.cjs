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
  modelFamilyKey,
  stepModelCursor,
  MODEL_DIRECTORY_LIMIT,
} = require("../dist-chat/modelChoices.js");
const { modelLabel } = require("../dist-models/modelNames.js");

const PROVIDERS = [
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
  assert.equal(choices.length, 4);
  assert.deepEqual(
    [...new Set(choices.map((choice) => choice.tier))],
    ["powerful", "standard"],
    "Powerful and Standard are the only sections",
  );
  assert.deepEqual(
    choices.filter((choice) => choice.tier === "powerful").map((choice) => choice.model.id),
    [
      "nvidia/nemotron-3.5-super-vl:free",
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "meta/muse-ember-1.1:free",
    ],
    "the strongest free models lead the powerful section",
  );
  assert.equal(choices[3].model.id, "gpt-oss:20b", "the active standard model leads its own section");
  assert.equal(choices.some((choice) => /gemma/i.test(choice.model.id)), false, "the weak Gemma row is gone");
  assert.equal(choices.some((choice) => /flint|particle|nano/i.test(choice.model.id)), false, "weak and capped rows never reach the directory");
  assert.equal(choices[0].providerLabel, "Kilo", "the provider label keeps only its short name");
  assert.match(modelLabel(choices[0].model), /Nemotron 3\.5 Super/, "the technical id is formatted for people");
  assert.ok(
    choices.filter((choice) => choice.providerId === "kilo").every((choice) => !("providerNote" in choice)),
    "the old provider warning is not carried to rows",
  );
  assert.doesNotMatch(
    choices.find((choice) => choice.providerId === "kilo").searchText,
    /may train on prompts/,
  );
});

test("the cloud directory adds Forge V1.0 as our local AI row and no retired local rows", () => {
  const plain = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(plain.some((choice) => choice.providerId === "forge"), false, "provider catalogues alone add no brand row");
  assert.equal(plain.some((choice) => choice.providerId === "ollama"), false, "Ollama is not a chat provider");
  assert.equal(plain.some((choice) => choice.tier === "local"), false, "local chat runtimes stay out");

  const richCatalog = {
    ...CATALOG,
    kilo: [
      ...CATALOG.kilo,
      { id: "openai/gpt-oss-120b", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/nemotron-3.5-bolt", streaming: true, toolCalls: true, free: true },
    ],
  };
  const choices = buildModelChoices(
    PROVIDERS,
    richCatalog,
    { providerId: "forge", model: "forge-ai-v1.0" },
    { brandForge: true },
  );
  assert.equal(choices.length, MODEL_DIRECTORY_LIMIT, "Forge V1.0 plus four free routes fill the short list");
  const forge = choices.find((choice) => choice.providerId === "forge");
  assert.ok(forge, "Forge V1.0 is a selectable model");
  assert.equal(forge.model.id, "forge-ai-v1.0");
  assert.equal(forge.label, "Forge V1.0");
  assert.equal(forge.providerLabel, "Forge AI");
  assert.equal(forge.tier, "powerful");
  assert.equal(forge.model.free, true);
  assert.equal(forge.model.vision, false);
  assert.equal(forge.contextWindow, 16_384);
  assert.equal(forge.facts.strengths, "local AI · 16K context · runs on this PC");
  assert.doesNotMatch(forge.facts.strengths, /free remote AI|may train on prompts/i);
  assert.equal(choices[0].key, forge.key, "Forge V1.0 leads the directory");
  assert.equal(choices.filter((choice) => choice.providerId !== "forge").length, MODEL_DIRECTORY_LIMIT - 1);
  assert.ok(
    choices.every((choice) => choice.providerId === "forge" || choice.label !== "Forge V1.0"),
    "Forge V1.0 is never duplicated by a raw route",
  );
  assert.equal(choices.some((choice) => choice.providerId === "kilo" && choice.tier === "local"), false, "remote routes stay remote");
  assert.equal(choices.filter((choice) => choice.tier === "local").length, 0, "the Forge row leads Powerful and retired local runtimes stay out");
  assert.equal(modelCursorFor(choices, { providerId: "forge", model: "forge-ai-v1.0" }), 0);
  assert.equal(filterModelChoices(choices, "forge").length, 1, "search finds Forge V1.0");
  assert.deepEqual(filterModelChoices(choices, "ollama"), [], "retired local models stay unsearchable");

  const savedRaw = buildModelChoices(
    PROVIDERS,
    richCatalog,
    { providerId: "kilo", model: "nvidia/nemotron-3.5-super-vl:free" },
    { brandForge: true },
  );
  assert.ok(
    savedRaw.some((choice) => choice.providerId === "kilo" && choice.model.id === "nvidia/nemotron-3.5-super-vl:free"),
    "a saved raw route stays visible until the reader changes it",
  );
});

test("the directory keeps a short list and never hides the saved model", () => {
  const catalog = {
    ...CATALOG,
    kilo: [
      ...CATALOG.kilo,
      { id: "stepfun/step-5-preview", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/minimax-m3.1-flash", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/nemotron-3.5-bolt", streaming: true, toolCalls: true, free: true },
      { id: "openai/gpt-oss-120b", streaming: true, toolCalls: true, free: true },
    ],
  };
  const choices = buildModelChoices(PROVIDERS, catalog, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(choices.length, MODEL_DIRECTORY_LIMIT, "the directory is short");
  assert.equal(choices.some((choice) => choice.key === modelChoiceKey("llm7", "gpt-oss:20b")), true, "the saved model stays visible");

  const saved = buildModelChoices(PROVIDERS, catalog, { providerId: "kilo", model: "nvidia/nemotron-3.5-bolt" });
  assert.equal(saved.length, MODEL_DIRECTORY_LIMIT);
  assert.equal(saved.some((choice) => choice.model.id === "nvidia/nemotron-3.5-bolt"), true, "a saved model outside the top rows is kept");
});

test("a benchmarked free reasoning model keeps its label and top rank", () => {
  const providers = [{
    id: "kilo",
    name: "Kilo (free)",
    description: "Free keyless gateway.",
    recommendedModel: "nvidia/nemotron-3.5-super-vl:free",
    trainsOnPrompts: true,
  }];
  const catalog = {
    kilo: [
      { id: "reflection/beam-contributor", name: "Reflection: Beam 1.0 Contributor", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/nemotron-3-ultra-550b-a55b:free", name: "NVIDIA: Nemotron 3 Ultra (free)", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/nemotron-3.5-super-vl:free", name: "NVIDIA: Nemotron 3.5 Super VL (free)", streaming: true, toolCalls: true, free: true },
    ],
  };
  const choices = buildModelChoices(providers, catalog, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(choices[0].model.id, "reflection/beam-contributor", "Beam leads this three-model catalogue");
  assert.equal(choices[0].tier, "powerful");
  assert.match(modelLabel(choices[0].model), /Beam 1\.0 Contributor/);
  assert.equal(choices[0].rank > choices[1].rank, true, "Beam outranks the previous free flagships");
});

test("the new free flagships outrank Beam and stay in the Powerful section", () => {
  const providers = [
    { id: "kilo", name: "Kilo (free)", description: "Free keyless gateway.", trainsOnPrompts: true },
    {
      id: "ovh",
      name: "OVHcloud (free)",
      description: "Top open models with no key.",
      rateLimitNote: "OVHcloud allows 2 requests a minute per model.",
    },
    {
      id: "blockrun",
      name: "BlockRun (free)",
      description: "Strong open models with no key.",
      rateLimitNote: "BlockRun can answer a busy model with another free model.",
    },
  ];
  const catalog = {
    kilo: [
      { id: "reflection/beam-contributor", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/nemotron-3.5-super-vl:free", streaming: true, toolCalls: true, free: true },
    ],
    ovh: [
      { id: "Qwen3.8-27B", streaming: true, toolCalls: true, free: true },
    ],
    blockrun: [
      { id: "stepfun/step-5-preview", streaming: true, toolCalls: true, free: true },
      { id: "thinkingmachines/inkling-2-small", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/minimax-m3.1-flash", streaming: true, toolCalls: true, free: true },
    ],
  };
  const choices = buildModelChoices(providers, catalog, { providerId: "none", model: "none" });
  assert.deepEqual(
    choices.slice(0, 5).map((choice) => choice.model.id),
    [
      "nvidia/minimax-m3.1-flash",
      "stepfun/step-5-preview",
      "Qwen3.8-27B",
      "reflection/beam-contributor",
      "nvidia/nemotron-3.5-super-vl:free",
    ],
    "the measured-fast top free models lead, with Beam and Super still strong picks",
  );
  assert.ok(choices.slice(0, 5).every((choice) => choice.tier === "powerful"), "all five are top-tier picks");
  assert.equal(choices[0].providerId, "blockrun");
  assert.equal(choices[2].providerId, "ovh");
  assert.equal("providerNote" in choices[0], false, "the old BlockRun note is gone");
});

test("OVHcloud's top-tier models join the Powerful section", () => {
  const providers = [{
    id: "ovh",
    name: "OVHcloud (free)",
    description: "Top open models with no key.",
    recommendedModel: "DeepSeek-V4.1-Flash-1017",
    rateLimitNote: "OVHcloud allows 2 requests a minute per model.",
  }];
  const catalog = {
    ovh: [
      { id: "DeepSeek-V4.1-Flash-1017", name: "DeepSeek V4.1 Flash 1017", streaming: true, toolCalls: true, free: true },
      { id: "Qwen3.6-27B", name: "Qwen3.6 27B", streaming: true, toolCalls: true, free: true },
      { id: "gpt-oss-120b", name: "GPT OSS 120B", streaming: true, toolCalls: true, free: true },
    ],
  };
  const choices = buildModelChoices(providers, catalog, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.deepEqual(choices.map((choice) => choice.model.id), [
    "DeepSeek-V4.1-Flash-1017",
    "Qwen3.6-27B",
    "gpt-oss-120b",
  ]);
  assert.ok(choices.every((choice) => choice.tier === "powerful"), "all three are top-tier picks");
  assert.equal(choices[0].recommended, true, "DeepSeek V4.1 is OVHcloud's recommendation");
  assert.equal("providerNote" in choices[0], false, "the old OVHcloud limit is gone");
});

test("the real OVH and BlockRun order puts DeepSeek first for a fresh profile", () => {
  const providers = [
    {
      id: "ovh",
      name: "OVHcloud (free)",
      description: "Top open models with no key.",
      recommendedModel: "DeepSeek-V4.1-Flash-1017",
      rateLimitNote: "OVHcloud allows 2 requests a minute per model.",
    },
    {
      id: "blockrun",
      name: "BlockRun (free)",
      description: "Strong open models with no key.",
      rateLimitNote: "BlockRun can answer a busy model with another free model.",
    },
  ];
  const catalog = {
    ovh: [{ id: "DeepSeek-V4.1-Flash-1017", streaming: true, toolCalls: true, free: true }],
    blockrun: [
      { id: "stepfun/step-5-preview", streaming: true, toolCalls: true, free: true },
      { id: "nvidia/minimax-m3.1-flash", streaming: true, toolCalls: true, free: true },
    ],
  };
  const fresh = buildModelChoices(providers, catalog, {
    providerId: "ovh",
    model: "DeepSeek-V4.1-Flash-1017",
  });
  assert.deepEqual(fresh.map((choice) => choice.model.id), [
    "DeepSeek-V4.1-Flash-1017",
    "nvidia/minimax-m3.1-flash",
    "stepfun/step-5-preview",
  ], "the fresh default leads, then MiniMax, then Step 5");
  assert.equal(fresh[0].recommended, true, "DeepSeek is the OVH recommendation");
  assert.equal("providerNote" in fresh[0], false);

  const savedStep = buildModelChoices(providers, catalog, {
    providerId: "blockrun",
    model: "stepfun/step-5-preview",
  });
  assert.deepEqual(savedStep.map((choice) => choice.model.id), [
    "stepfun/step-5-preview",
    "DeepSeek-V4.1-Flash-1017",
    "nvidia/minimax-m3.1-flash",
  ], "a saved Step 5 stays first, then DeepSeek, then MiniMax");
});

test("the directory groups by quality, not by provider", () => {
  const choices = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  const groups = groupModelChoices(choices);
  assert.deepEqual(groups.map((group) => group.label), ["Powerful", "Standard"]);
  assert.deepEqual(groups.map((group) => group.choices.length), [3, 1]);
  assert.equal(groups[1].choices[0].model.id, "gpt-oss:20b");
  assert.equal(groups[1].choices[0].recommended, true, "LLM7 recommends gpt-oss:20b");
  assert.equal(groups.some((group) => group.tier === "local"), false, "local models stay out of the free directory");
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
  assert.equal(choices.length, 4);
  assert.equal(
    choices.some((choice) => /lfm|toolcall|kilo-auto|nemotron-3\.5-super-vl$/i.test(choice.model.id)),
    false,
    "only good free models reach a row",
  );
});

test("search spans models, providers, sections and published descriptions", () => {
  const choices = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.deepEqual(filterModelChoices(choices, "mistral"), [], "chat-only models are not searchable");
  assert.deepEqual(filterModelChoices(choices, "gemma"), [], "the retired Gemma row is not searchable");
  assert.deepEqual(filterModelChoices(choices, "gpt-oss").map((choice) => choice.model.id), ["gpt-oss:20b"]);
  assert.deepEqual(filterModelChoices(choices, "ollama"), [], "local models are not searchable");
  assert.equal(filterModelChoices(choices, "keyless").length, 4, "every free row matches keyless");
  assert.equal(filterModelChoices(choices, "powerful").length, 3, "a section name is searchable");
  assert.deepEqual(filterModelChoices(choices, "on this pc"), [], "there is no local section");
  assert.equal(filterModelChoices(choices, "nothing-here").length, 0);
});

test("arrow movement clamps, Enter resolves the highlighted choice, and the current model is located", () => {
  const choices = buildModelChoices(PROVIDERS, CATALOG, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(modelCursorFor(choices, { providerId: "llm7", model: "gpt-oss:20b" }), 3);
  assert.equal(modelCursorFor(choices, { providerId: "ollama", model: "qwen3:8b" }), 0);
  assert.equal(modelCursorFor(choices, { providerId: "missing", model: "missing" }), 0);

  assert.equal(stepModelCursor(choices.length, 2, 1), 3);
  assert.equal(stepModelCursor(choices.length, choices.length - 1, 1), choices.length - 1);
  assert.equal(stepModelCursor(choices.length, 0, -1), 0);
  assert.equal(stepModelCursor(0, 8, 1), 0);
  assert.equal(clampModelCursor(0, 4), 0);
  assert.equal(clampModelCursor(3, 8), 2);
  assert.equal(modelChoiceAt(choices, 99).model.id, "gpt-oss:20b");
});

test("a catalogue failure puts the saved model at the head of its own section", () => {
  const withoutSaved = {
    ...CATALOG,
    llm7: CATALOG.llm7.filter((model) => model.id !== "gpt-oss:20b"),
  };
  const base = buildModelChoices(PROVIDERS, withoutSaved, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(base.some((choice) => choice.model.id === "gpt-oss:20b"), false);
  const saved = fallbackModelChoice(PROVIDERS[0], "gpt-oss:20b", "GPT OSS 20B");
  const choices = insertFallbackChoice(base, saved);
  assert.equal(choices.length, 4);
  assert.equal(choices[3].model.id, "gpt-oss:20b");
  assert.equal(choices[3].tier, "standard");
  assert.equal(choices[3].providerLabel, "LLM7");
  assert.deepEqual(
    groupModelChoices(choices).map((group) => group.label),
    ["Powerful", "Standard"],
    "the fallback cannot split its section",
  );
  assert.equal(insertFallbackChoice(choices, saved).length, 4, "an already-present fallback is not duplicated");
});

test("the saved-model fallback keeps its saved reasoning and vision capabilities", () => {
  const reasoning = { supported: true, efforts: ["medium", "high"], defaultEffort: "medium", source: "provider" };
  const current = fallbackModelChoice(PROVIDERS[0], "gpt-oss:20b", "GPT OSS 20B", undefined, reasoning, true);
  assert.equal(current.label, "GPT OSS 20B");
  assert.equal(current.key, modelChoiceKey("llm7", "gpt-oss:20b"));
  assert.equal(current.recommended, true);
  assert.equal(current.savedFallback, true, "an unconfirmed saved row is not presented as a listed free model");
  assert.equal(current.providerName, "LLM7 (free)");
  assert.equal(current.tier, "standard");
  assert.deepEqual(current.model.reasoning, reasoning);
  assert.equal(current.model.vision, true);

  const kilo = fallbackModelChoice(PROVIDERS[1], "nvidia/nemotron-3.5-super-vl:free", "Nemotron 3.5 Super VL");
  assert.equal(kilo.savedFallback, true);
  assert.equal("trainsOnPrompts" in kilo.model, false, "the old training warning is gone");
});

test("duplicate model families keep the best route and point the cursor at it", () => {
  const providers = [
    { id: "kilo", name: "Kilo (free)", description: "Free keyless gateway.", trainsOnPrompts: true },
    { id: "blockrun", name: "BlockRun (free)", description: "Free keyless gateway.", trainsOnPrompts: true },
  ];
  const duplicateLightning = {
    kilo: [{ id: "nvidia/nemotron-3.5-lightning:free", name: "Nemotron 3.5 Lightning", streaming: true, toolCalls: true, free: true }],
    blockrun: [{ id: "nvidia/nemotron-3.5-lightning", name: "Nemotron 3.5 Lightning", streaming: true, toolCalls: true, free: true }],
  };
  const choices = buildModelChoices(providers, duplicateLightning, { providerId: "llm7", model: "gpt-oss:20b" });
  assert.equal(choices.length, 1, "one Lightning row is enough");
  assert.equal(choices[0].providerId, "kilo", "the first stronger route wins");
  assert.equal(choices[0].model.id, "nvidia/nemotron-3.5-lightning:free");

  const active = buildModelChoices(providers, duplicateLightning, { providerId: "blockrun", model: "nvidia/nemotron-3.5-lightning" });
  assert.equal(active.length, 1, "the duplicate route is not shown twice");
  assert.equal(active[0].providerId, "blockrun", "an equally ranked active route stays visible");
  assert.equal(modelCursorFor(active, { providerId: "blockrun", model: "nvidia/nemotron-3.5-lightning" }), 0, "the cursor points at the visible family route");
});

test("NVIDIA's parameter suffix keeps the keyless family together", () => {
  assert.equal(
    modelFamilyKey("nvidia/nemotron-3.5-super-vl-120b-a12b"),
    modelFamilyKey("nvidia/nemotron-3.5-super-vl:free"),
    "the same Super model is one family",
  );
  assert.equal(
    modelFamilyKey("nvidia/nemotron-3.5-lightning-30b-a3b"),
    modelFamilyKey("nvidia/nemotron-3.5-lightning:free"),
    "the same Lightning model is one family",
  );
  assert.notEqual(
    modelFamilyKey("Qwen3.6-27B"),
    modelFamilyKey("qwen3.6-35b-a3b"),
    "two real Qwen sizes stay separate families",
  );
  assert.notEqual(
    modelFamilyKey("thinkingmachines/inkling-2-mini"),
    modelFamilyKey("thinkingmachines/inkling-2-small"),
    "the Mini and Small are separate families",
  );
});

test("the configured NVIDIA MiniMax route wins at 262K, while the keyless copy keeps 1M", () => {
  const providers = [
    { id: "blockrun", name: "BlockRun (free)", description: "No key." },
    {
      id: "nvidia",
      name: "NVIDIA (free)",
      description: "Uses the app key.",
      keyed: true,
      recommendedModel: "minimaxai/minimax-m3.1-flash",
    },
  ];
  const catalog = {
    blockrun: [{ id: "nvidia/minimax-m3.1-flash", name: "MiniMax M3.1 Flash", streaming: true, toolCalls: true, free: true, contextWindow: 1_048_576 }],
    nvidia: [{ id: "minimaxai/minimax-m3.1-flash", name: "MiniMax M3.1 Flash", streaming: true, toolCalls: true, free: true, contextWindow: 262_144 }],
  };
  const choices = buildModelChoices(providers, catalog, {
    providerId: "nvidia",
    model: "minimaxai/minimax-m3.1-flash",
  });
  assert.equal(choices.length, 1, "the same model keeps one row");
  assert.equal(choices[0].providerId, "nvidia", "the configured app key wins the duplicate");
  assert.equal(choices[0].contextWindow, 262_144, "the NVIDIA host cap is shown, not the model's 1M ceiling");
  assert.equal(choices[0].recommended, true, "the NVIDIA default is the recommended row");

  const keyless = buildModelChoices([providers[0]], { blockrun: catalog.blockrun }, {
    providerId: "blockrun",
    model: "nvidia/minimax-m3.1-flash",
  });
  assert.equal(keyless.length, 1);
  assert.equal(keyless[0].contextWindow, 1_048_576, "the keyless BlockRun copy keeps its 1M window");
});

test("a configured Google key wins the Gemini duplicate family over the relay", () => {
  const providers = [
    { id: "relay", name: "Shared relay (free)", description: "No key for you.", shared: true },
    {
      id: "google",
      name: "Google (free)",
      description: "Uses the app key.",
      keyed: true,
      recommendedModel: "gemini-4-hydrogen",
    },
  ];
  const catalog = {
    relay: [{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", streaming: true, toolCalls: true, free: true, contextWindow: 1_048_576 }],
    google: [{ id: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", streaming: true, toolCalls: true, free: true, contextWindow: 1_048_576 }],
  };
  const choices = buildModelChoices(providers, catalog, {
    providerId: "google",
    model: "gemini-4-hydrogen",
  });
  assert.equal(choices.length, 1, "the same model keeps one row");
  assert.equal(choices[0].providerId, "google", "the configured app key wins the duplicate");
  assert.equal(choices[0].appKey, true);
  assert.equal(choices[0].recommended, true);
  assert.equal(choices[0].contextWindow, 1_048_576);
});

test("a configured app key wins a duplicate family", () => {
  const providers = [
    { id: "kilo", name: "Kilo (free)", description: "No key." },
    { id: "zai", name: "Z.ai (free)", description: "Uses the app key.", keyed: true },
  ];
  const catalog = {
    kilo: [{ id: "openai/gpt-oss-120b", streaming: true, toolCalls: true, free: true }],
    zai: [{ id: "openai/gpt-oss-120b", streaming: true, toolCalls: true, free: true }],
  };
  const choices = buildModelChoices(providers, catalog, {
    providerId: "kilo",
    model: "openai/gpt-oss-120b",
  });
  assert.equal(choices.length, 1, "the duplicate family keeps one row");
  assert.equal(choices[0].providerId, "zai", "the configured app key wins the duplicate");
  assert.equal(choices[0].appKey, true);
  assert.equal(filterModelChoices(choices, "app key").length, 1, "the row is searchable by its access kind");
  assert.equal(filterModelChoices(choices, "keyless").length, 0);
});

test("a configured NVIDIA Step route wins its duplicate family", () => {
  const providers = [
    { id: "blockrun", name: "BlockRun (free)", description: "No key." },
    { id: "nvidia", name: "NVIDIA (free)", description: "Uses the app key.", keyed: true },
  ];
  const catalog = {
    blockrun: [{ id: "stepfun/step-5-preview", streaming: true, toolCalls: true, free: true }],
    nvidia: [{ id: "stepfun-ai/step-5-preview", streaming: true, toolCalls: true, free: true }],
  };
  const choices = buildModelChoices(providers, catalog, {
    providerId: "nvidia",
    model: "stepfun-ai/step-5-preview",
  });
  assert.equal(choices.length, 1, "the duplicate family keeps one row");
  assert.equal(choices[0].providerId, "nvidia", "the configured app key wins the duplicate");
  assert.equal(choices[0].model.id, "stepfun-ai/step-5-preview");
  assert.equal(choices[0].tier, "powerful");
});

test("the shared relay adds good keyed models beside keyless rows", () => {
  const providers = [
    { id: "kilo", name: "Kilo (free)", description: "No key." },
    { id: "relay", name: "Shared relay (free)", description: "The owner relay holds the keys." },
  ];
  const catalog = {
    kilo: [{ id: "openai/gpt-oss-120b", streaming: true, toolCalls: true, free: true }],
    relay: [
      { id: "glm-4.7-flash", streaming: true, toolCalls: true, free: true },
      { id: "deepseek/deepseek-r1:free", streaming: true, toolCalls: true, free: true },
    ],
  };
  const choices = buildModelChoices(providers, catalog, { providerId: "relay", model: "glm-4.7-flash" });
  assert.equal(choices.some((choice) => choice.providerId === "relay" && choice.model.id === "glm-4.7-flash"), true);
  assert.equal(choices.some((choice) => choice.providerId === "relay" && choice.model.id === "deepseek/deepseek-r1:free"), true);
  assert.equal(choices.some((choice) => choice.providerId === "kilo" && choice.model.id === "openai/gpt-oss-120b"), true);
});

test("an empty provider catalogue adds no rows and raises no selection", () => {
  const choices = buildModelChoices(
    PROVIDERS,
    { ...CATALOG, ollama: [] },
    { providerId: "ollama", model: "qwen3:8b" },
  );
  assert.equal(choices.some((choice) => choice.providerId === "ollama"), false);
  assert.equal(choices.length, 4);
  assert.equal(modelCursorFor(choices, { providerId: "ollama", model: "qwen3:8b" }), 0);
  assert.equal(groupModelChoices([]).length, 0, "an empty directory groups into nothing");
  assert.equal(modelChoiceAt([], 0), undefined, "Enter has no choice to activate");
  assert.equal(stepModelCursor(0, 0, 1), 0, "arrow keys stay put in an empty directory");
  assert.deepEqual(filterModelChoices(choices, "nothing-here"), [], "a search with no match clears the list");
  assert.equal(filterModelChoices(choices, "  ").length, choices.length, "clearing the search restores every row");
});
