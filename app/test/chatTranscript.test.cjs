const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  branchTitleFrom,
  chatTitleFromMessages,
  filterChats,
  findMessageIndices,
  findMessageMatches,
  findRevealKey,
  clampChatSearchCursor,
  EMPTY_CHAT_SEARCH,
  isAutoChatTitle,
  orderChatsByPins,
  resolveChatSearchHit,
  searchChats,
  stepChatSearchCursor,
  recoverStoredMessages,
  stepFindPosition,
  titleFrom,
  transcriptText,
  withPendingText,
} = require("../dist-chat/chatTranscript.js");
const { ASSISTANT_NAME, ASSISTANT_VERSION } = require("../dist-chat/assistantIdentity.js");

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

test("a renamed chat title is not mistaken for an automatic one", () => {
  const source = [{ role: "user", content: "Fix the lobby sign" }];
  assert.equal(isAutoChatTitle("Fix the lobby sign", source), true);
  assert.equal(isAutoChatTitle("Lobby cleanup", source), false);
  assert.equal(branchTitleFrom("Lobby cleanup"), "Branch · Lobby cleanup");
});

test("pinned conversations sort first while each group stays newest first", () => {
  const ordered = orderChatsByPins([
    { id: "new", updatedAt: 30 },
    { id: "old-pin", updatedAt: 10 },
    { id: "old", updatedAt: 20 },
    { id: "new-pin", updatedAt: 40 },
  ], ["old-pin", "new-pin"]);
  assert.deepEqual(ordered.map((chat) => chat.id), ["new-pin", "old-pin", "new", "old"]);
});

const searchableChats = [
  { id: "body-new", title: "Lobby work", updatedAt: 50, messages: [{ role: "user", content: "The lava code needs a fix" }] },
  { id: "title-old", title: "Lava cleanup", updatedAt: 10, messages: [{ role: "user", content: "Check the sign" }] },
  { id: "title-new", title: "Lava camera", updatedAt: 40, messages: [{ role: "user", content: "Check the camera" }] },
  { id: "body-old", title: "Sign", updatedAt: 20, messages: [{ role: "assistant", content: "I moved the lava code" }] },
  { id: "unrelated", title: "Inventory", updatedAt: 100, messages: [{ role: "user", content: "Sort the backpack" }] },
];

test("chat quick search ranks title hits above message-body hits", () => {
  const hits = searchChats(searchableChats, "lava", []);
  assert.deepEqual(hits.map((hit) => hit.chat.id), ["title-new", "title-old", "body-new", "body-old"]);
  assert.equal(hits.find((hit) => hit.chat.id === "body-new").match, "message");
  assert.match(hits.find((hit) => hit.chat.id === "body-new").snippet, /lava/i);
  assert.equal(hits.some((hit) => hit.chat.id === "unrelated"), false);
  assert.deepEqual(searchChats(searchableChats, "LAVA", []).map((hit) => hit.chat.id), ["title-new", "title-old", "body-new", "body-old"]);
});

test("a chat matching both title and body is a title hit with a body excerpt", () => {
  const hits = searchChats([
    { id: "both", title: "Lava cleanup", updatedAt: 10, messages: [{ role: "user", content: "The lava killed me" }] },
  ], "lava", []);
  assert.equal(hits[0].match, "title");
  assert.match(hits[0].snippet, /lava/i);
});

test("chat quick search keeps pins first, then title hits, then recency", () => {
  const hits = searchChats(searchableChats, "lava", ["body-old"]);
  assert.deepEqual(hits.map((hit) => hit.chat.id), ["body-old", "title-new", "title-old", "body-new"]);
});

test("an empty chat search is the pinned-first full list and unknown queries are empty", () => {
  const all = searchChats(searchableChats, "  ", ["body-old"]);
  assert.deepEqual(all.map((hit) => hit.chat.id), ["body-old", "unrelated", "body-new", "title-new", "title-old"]);
  assert.equal(all.every((hit) => hit.match === "all"), true);
  assert.deepEqual(searchChats(searchableChats, "nothing-here", []), []);
});

test("clearing the quick switcher restores the empty query and pinned-first list", () => {
  assert.deepEqual(EMPTY_CHAT_SEARCH, { query: "", cursor: 0 });
  assert.deepEqual(
    searchChats(searchableChats, EMPTY_CHAT_SEARCH.query, ["body-old"]).map((hit) => hit.chat.id),
    ["body-old", "unrelated", "body-new", "title-new", "title-old"],
  );
});

test("quick-switcher arrows move and clamp at both ends", () => {
  assert.equal(stepChatSearchCursor(3, 0, 1), 1);
  assert.equal(stepChatSearchCursor(3, 2, 1), 2);
  assert.equal(stepChatSearchCursor(3, 0, -1), 0);
  assert.equal(stepChatSearchCursor(3, 99, 1), 2);
  assert.equal(stepChatSearchCursor(3, -5, -1), 0);
  assert.equal(stepChatSearchCursor(0, 8, 1), 0);
  assert.equal(clampChatSearchCursor(0, 4), 0);
  assert.equal(clampChatSearchCursor(3, 8), 2);
});

test("quick-switcher Enter resolves the highlighted row and stays in bounds after deletion", () => {
  const hits = [
    { chat: { id: "pinned" } },
    { chat: { id: "title" } },
    { chat: { id: "message" } },
  ];
  assert.equal(resolveChatSearchHit(hits, 1).hit.chat.id, "title");
  assert.equal(resolveChatSearchHit(hits, 99).hit.chat.id, "message");

  const afterDelete = hits.slice(0, 2);
  const resolved = resolveChatSearchHit(afterDelete, 99);
  assert.equal(resolved.index, 1);
  assert.equal(resolved.hit.chat.id, "title");
  assert.equal(stepChatSearchCursor(afterDelete.length, 99, 1), 1);
});

test("copied transcripts label assistant replies Forge V1.0", () => {
  assert.equal(ASSISTANT_NAME, "Forge V1.0");
  assert.equal(ASSISTANT_VERSION, "V1.0");
  assert.match(transcriptText(messages), /^Forge V1\.0:/m);
  assert.doesNotMatch(transcriptText(messages), /^StudioForge:/m);
  assert.doesNotMatch(transcriptText(messages), /Mr\. Forge/);
});

test("the renderer and Electron builds use the same assistant names", () => {
  const electron = fs.readFileSync(path.join(__dirname, "../electron/assistantIdentity.ts"), "utf8");
  assert.match(electron, new RegExp(`ASSISTANT_NAME = "${ASSISTANT_NAME}"`));
  assert.match(electron, new RegExp(`ASSISTANT_VERSION = "${ASSISTANT_VERSION}"`));
  assert.doesNotMatch(electron, /ASSISTANT_SELF_NAME|Mr\. Forge/);
});

test("the system prompt calls the assistant Forge V1.0 and hides its base model", () => {
  const main = fs.readFileSync(path.join(__dirname, "../electron/main.ts"), "utf8");
  assert.match(main, /You are \$\{ASSISTANT_NAME\}/);
  assert.match(main, /Never name or describe the underlying model or provider/);
  assert.doesNotMatch(main, /ASSISTANT_SELF_NAME|Mr\. Forge|running on \$\{s\.modelName/);
});

test("a copied transcript keeps roles, attachments and step records", () => {
  const text = transcriptText(messages);
  assert.match(text, /^You:\n\[Image: cavern-reference\.png\]\nThe lava cave/);
  assert.match(text, /Forge V1\.0:\nI moved the cooldown/);
  assert.match(text, /\[Steps\]\n- Edit script: Updated CaveController cooldown/);
});

test("an image-only prompt is copied as an attachment, not a missing reply", () => {
  const text = transcriptText([{ role: "user", content: "", image: { name: "screenshot.png" } }]);
  assert.equal(text, "You:\n[Image: screenshot.png]");
  assert.doesNotMatch(text, /No reply/);
});
