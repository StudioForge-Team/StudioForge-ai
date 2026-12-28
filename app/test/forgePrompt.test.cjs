const assert = require("node:assert/strict");
const test = require("node:test");

const { buildForgePromptBlocks } = require("../dist-electron/forgeChatPrompt.js");
const {
  FORGE_CHAT_MEMORY_CHARS,
  FORGE_LESSON_MEMORY_CHARS,
  FORGE_OLDER_CHAT_MEMORY_CHARS,
} = require("../dist-electron/forgeChatLimits.js");

test("Forge V1.0 prompt blocks keep one owner for the chat memory, lesson and older-chat limits", () => {
  assert.equal(FORGE_CHAT_MEMORY_CHARS, 1_800);
  assert.equal(FORGE_LESSON_MEMORY_CHARS, 12_000);
  assert.equal(FORGE_OLDER_CHAT_MEMORY_CHARS, 6_000);
});

test("Forge V1.0 gets chat memory, local lessons and older chat when the window fills, while other models get none", () => {
  const calls = [];
  const deps = {
    memory: (maxChars) => {
      calls.push(["memory", maxChars]);
      return "## Forge V1.0 chat memory\n- Your name is Alex.";
    },
    lessons: (query, maxChars, context) => {
      calls.push(["lessons", query, maxChars, context]);
      return "## Forge V1.0 local lessons\nUse a debounced Touched event.";
    },
    olderChat: (messages, request, maxChars) => {
      calls.push(["olderChat", request, maxChars]);
      return "## Earlier chat memory\nEarlier goal: save coins.";
    },
  };
  const base = {
    forge: true,
    latestRequest: "fix the coin reward",
    conversationContext: "the coin pickup we built",
    messages: [{ role: "user", content: "build a coin pickup" }],
    systemCoreHead: "CORE",
    systemTail: "TAIL",
    modelContext: 1_000_000,
    extraTokens: 500,
  };

  const full = buildForgePromptBlocks(base, deps);
  assert.equal(
    full.systemHead,
    "CORE\n\n## Forge V1.0 chat memory\n- Your name is Alex.\n\n## Forge V1.0 local lessons\nUse a debounced Touched event.",
    "chat memory and local lessons attach before the identity and voice tail",
  );
  assert.equal(full.memoryGuidance, "", "a 1M window keeps the whole chat without older-chat recall");
  assert.deepEqual(calls, [
    ["memory", 1_800],
    ["lessons", "fix the coin reward", 12_000, "the coin pickup we built"],
  ]);

  const tight = buildForgePromptBlocks({
    ...base,
    modelContext: 4_096,
    messages: [{ role: "user", content: "x".repeat(20_000) }],
  }, deps);
  assert.equal(tight.memoryGuidance, "\n\n## Earlier chat memory\nEarlier goal: save coins.");
  assert.deepEqual(calls[4], ["olderChat", "fix the coin reward", 6_000]);

  const other = buildForgePromptBlocks({ ...base, forge: false }, deps);
  assert.equal(other.systemHead, "CORE");
  assert.equal(other.memoryGuidance, "");
  assert.equal(calls.length, 5, "a non-Forge profile calls none of the three Forge memory blocks");
});

test("Forge V1.0 older-chat recall uses the same 4,608-token reply reserve as the request fit", () => {
  const calls = [];
  const deps = {
    memory: () => "",
    lessons: () => "",
    olderChat: () => {
      calls.push("memory");
      return "MEMORY";
    },
  };
  // About 8,000 estimated tokens: above the default 8,192-reserve budget (7,139 with tools)
  // and below the Forge budget (10,723 with the same tools).
  const base = {
    forge: true,
    latestRequest: "go on",
    conversationContext: "",
    messages: [{ role: "user", content: "x".repeat(8_000 * 4) }],
    systemCoreHead: "CORE",
    systemTail: "TAIL",
    modelContext: 16_384,
    extraTokens: 1_053,
  };
  const withDefault = buildForgePromptBlocks(base, deps);
  assert.equal(withDefault.memoryGuidance, "\n\nMEMORY", "without the Forge reserve the request looks over budget");
  calls.length = 0;
  const withForgeReserve = buildForgePromptBlocks({ ...base, reserveTokens: 4_608 }, deps);
  assert.equal(withForgeReserve.memoryGuidance, "", "with the Forge reserve the same request fits");
  assert.deepEqual(calls, [], "no older-chat recall is triggered when the request fits");
});

test("an empty lesson result leaves the core prompt unchanged", () => {
  const result = buildForgePromptBlocks({
    forge: true,
    latestRequest: "hello",
    conversationContext: "",
    messages: [{ role: "user", content: "hello" }],
    systemCoreHead: "CORE",
    systemTail: "TAIL",
    modelContext: 1_000_000,
  }, { memory: () => "", lessons: () => "", olderChat: () => "should not run" });
  assert.equal(result.systemHead, "CORE");
  assert.equal(result.memoryGuidance, "");
});
