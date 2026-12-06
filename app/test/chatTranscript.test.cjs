const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  chatTitleFromMessages,
  filterChats,
  findMessageIndices,
  findMessageMatches,
  findRevealKey,
  recoverStoredMessages,
  stepFindPosition,
  titleFrom,
  transcriptText,
  withPendingText,
} = require("../dist-chat/chatTranscript.js");

const messages = [
  { role: "user", content: "The lava cave kills players twice", image: { name: "cavern-reference.png" } },
  {
    role: "assistant",
    content: "I moved the cooldown key to the humanoid.",
    reasoning: "The console showed duplicate damage.",
    tools: [{ name: "write_script", label: "Edit script", detail: "Updated CaveController cooldown" }],
  },
  { role: "user", content: "Now fix the warning sign" },
  { role: "assistant", content: "The sign is readable from spawn.", errorMessage: "provider timeout" },
];

test("find is case-insensitive and does not need a full phrase", () => {
  assert.deepEqual(findMessageIndices(messages, "LAVA"), [0]);
  assert.deepEqual(findMessageIndices(messages, "warning sign"), [2]);
});

test("find searches reasoning, failures, attachment names and tool records", () => {
  assert.deepEqual(findMessageIndices(messages, "duplicate damage"), [1]);
  assert.deepEqual(findMessageIndices(messages, "provider timeout"), [3]);
  assert.deepEqual(findMessageIndices(messages, "cavern-reference"), [0]);
  assert.deepEqual(findMessageIndices(messages, "CaveController"), [1]);
});

test("multiple terms must all appear in the same message", () => {
  assert.deepEqual(findMessageIndices(messages, "lava twice"), [0]);
  assert.deepEqual(findMessageIndices(messages, "lava sign"), []);
});

test("a hit names the field and tool step that owns it, with a readable excerpt", () => {
  const tool = findMessageMatches(messages, "CaveController")[0];
  assert.equal(tool.index, 1);
  assert.deepEqual(tool.fields, ["tool"]);
  assert.deepEqual(tool.toolIndices, [0]);
  assert.equal(tool.label, "Match in Edit script");
  assert.match(tool.snippet, /Updated CaveController cooldown/);

  const thought = findMessageMatches(messages, "duplicate")[0];
  assert.deepEqual(thought.fields, ["reasoning"]);
  assert.equal(thought.label, "Match in reasoning");

  const own = findMessageMatches(messages, "LAVA")[0];
  assert.equal(own.label, "Match in your message");
  assert.match(own.snippet, /lava cave/);
});

test("blank queries match nothing and no terms means no hits", () => {
  assert.deepEqual(findMessageIndices(messages, ""), []);
  assert.deepEqual(findMessageIndices(messages, "   "), []);
  assert.deepEqual(findMessageIndices([], "lava"), []);
});

test("a new match key reveals the same message again when the query hits another field", () => {
  const reply = findMessageMatches(messages, "cooldown")[0];
  const tool = findMessageMatches(messages, "CaveController")[0];
  assert.equal(reply.index, tool.index);
  assert.notEqual(findRevealKey(reply), findRevealKey(tool));
  // Repeating the same query must not force another scroll.
  assert.equal(findRevealKey(findMessageMatches(messages, "cooldown")[0]), findRevealKey(reply));
  assert.equal(findRevealKey(undefined), null);
});

test("restored messages close a turn and its tools that a dead app left running", () => {
  const restored = recoverStoredMessages([
    { role: "user", content: "build it" },
    {
      role: "assistant",
      content: "Working",
      tools: [{ id: "t1", name: "write_script", status: "running", startedAt: 1 }],
    },
  ], 1234);

  assert.equal(restored[1].stopped, true);
  assert.equal(restored[1].endedAt, 1234);
  assert.equal(restored[1].tools[0].status, "failed");
  assert.equal(restored[1].tools[0].endedAt, 1234);
  assert.match(restored[1].tools[0].detail, /app closed/i);

  const noEnd = recoverStoredMessages([
    { role: "assistant", content: "cut off" },
  ], 77);
  assert.equal(noEnd[0].stopped, true);
  assert.equal(noEnd[0].endedAt, 77);

  const complete = [
    { role: "assistant", content: "done", endedAt: 5, tools: [{ id: "t2", name: "read", status: "ok", endedAt: 5 }] },
  ];
  assert.deepEqual(recoverStoredMessages(complete, 99), complete);
});

test("the sidebar filter finds reasoning, failures, attachments and tool records", () => {
  const chats = [
    { id: "lava", title: "Lava fix", messages },
    { id: "other", title: "Other", messages: [{ role: "assistant", content: "Clean run" }] },
  ];
  const titles = (query) => filterChats(chats, query).map((chat) => chat.title);

  assert.deepEqual(titles("duplicate damage"), ["Lava fix"]);
  assert.deepEqual(titles("provider timeout"), ["Lava fix"]);
  assert.deepEqual(titles("cavern-reference"), ["Lava fix"]);
  assert.deepEqual(titles("CaveController"), ["Lava fix"]);
  assert.deepEqual(titles("lava fix"), ["Lava fix"]);
  assert.deepEqual(titles("clean"), ["Other"]);
  assert.deepEqual(titles("not present anywhere"), []);
  assert.deepEqual(titles("   "), ["Lava fix", "Other"]);
});

test("a chat title falls back to the attachment name and then the supplied default", () => {
  assert.equal(
    chatTitleFromMessages([{ role: "user", content: "  Fix the sign  " }], "New chat"),
    "Fix the sign",
  );
  assert.equal(
    chatTitleFromMessages([{ role: "user", content: "", image: { name: "cavern-reference.png" } }], "New chat"),
    "cavern-reference.png",
  );
  assert.equal(
    chatTitleFromMessages([{ role: "user", content: "   ", image: { name: "shot.png" } }], "New chat"),
    "shot.png",
  );
  assert.equal(chatTitleFromMessages([], "New chat"), "New chat");
  assert.equal(
    chatTitleFromMessages([{ role: "assistant", content: "hello" }], "New chat"),
    "New chat",
  );
});

test("stepping wraps forwards and backwards and clamps a stale position", () => {
  assert.equal(stepFindPosition(3, 0, 1), 1);
  assert.equal(stepFindPosition(3, 2, 1), 0);
  assert.equal(stepFindPosition(3, 0, -1), 2);
  assert.equal(stepFindPosition(3, 99, 0), 2);
  assert.equal(stepFindPosition(0, 0, 1), 0);
});

test("buffered stream text merges into the last assistant turn for persistence", () => {
  const base = [
    { role: "user", content: "hi" },
    { role: "assistant", content: "Hel", reasoning: "Th" },
  ];
  const merged = withPendingText(base, { text: "lo", reasoning: "ought" });
  assert.equal(merged[1].content, "Hello");
  assert.equal(merged[1].reasoning, "Thought");
  // The live state is never mutated; only the saved copy gets the buffered words.
  assert.equal(base[1].content, "Hel");
  assert.equal(withPendingText(base, { text: "", reasoning: "" }), base);
  const userOnly = [{ role: "user", content: "hi" }];
  assert.equal(withPendingText(userOnly, { text: "late", reasoning: "" }), userOnly);
});

test("titles collapse whitespace and truncate with an ellipsis", () => {
  assert.equal(titleFrom("  A   tiny\nmission "), "A tiny mission");
  assert.equal(titleFrom("x".repeat(60)), `${"x".repeat(48)}…`);
});

test("a copied transcript keeps roles, attachments and step records", () => {
  const text = transcriptText(messages);
  assert.match(text, /^You:\n\[Image: cavern-reference\.png\]\nThe lava cave/);
  assert.match(text, /StudioForge:\nI moved the cooldown/);
  assert.match(text, /\[Steps\]\n- Edit script: Updated CaveController cooldown/);
});
