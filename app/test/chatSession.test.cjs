const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  chatSessionReducer,
  createChatSession,
} = require("../dist-chat/chatSession.js");

const image = { name: "reference.png", dataUrl: "data:image/png;base64,abc" };
const reduce = (state, action) => chatSessionReducer(state, action);

test("the composer and draft map start empty", () => {
  const state = createChatSession("chat-a");
  assert.equal(state.input, "");
  assert.equal(state.pendingImage, null);
  assert.equal(state.editAt, null);
  assert.deepEqual(state.missionRestore, []);
  assert.equal(state.draftKey, "chat-a");
  assert.deepEqual(state.drafts, {});
});

test("starting an edit backs up the real draft and loads the old prompt", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "unfinished draft" });
  state = reduce(state, { type: "attach", value: image });
  state = reduce(state, { type: "pushRestore", snapshot: { text: "older", image: null } });
  state = reduce(state, {
    type: "startEdit",
    index: 2,
    content: "old prompt",
    image: null,
    streaming: false,
  });

  assert.equal(state.editAt, 2);
  assert.equal(state.input, "old prompt");
  assert.equal(state.pendingImage, null);
  assert.deepEqual(state.editBackup, { text: "unfinished draft", image });
  // The kept draft tray is hidden while editing, but it must survive a cancel.
  assert.deepEqual(state.missionRestore, [{ text: "older", image: null }]);
  assert.equal(state.editAcknowledged, false);
});

test("an edit cannot arm while streaming or while another edit is armed", () => {
  const base = createChatSession("chat-a");
  const streaming = reduce(base, {
    type: "startEdit", index: 0, content: "old", image: null, streaming: true,
  });
  assert.equal(streaming, base);

  let editing = reduce(base, {
    type: "startEdit", index: 0, content: "old", image: null, streaming: false,
  });
  const again = reduce(editing, {
    type: "startEdit", index: 1, content: "other", image: null, streaming: false,
  });
  assert.equal(again, editing);
});

test("cancelling an edit restores the draft and image exactly", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "real draft" });
  state = reduce(state, { type: "attach", value: image });
  state = reduce(state, {
    type: "startEdit", index: 1, content: "old prompt", image: null, streaming: false,
  });
  state = reduce(state, { type: "acknowledge", value: true });
  state = reduce(state, { type: "cancelEdit" });

  assert.equal(state.editAt, null);
  assert.equal(state.editAcknowledged, false);
  assert.equal(state.editBackup, null);
  assert.equal(state.input, "real draft");
  assert.deepEqual(state.pendingImage, image);
});

test("cancelling an edit keeps the kept draft tray", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "my own prompt" });
  state = reduce(state, { type: "mission", prompt: "starter brief" });
  state = reduce(state, {
    type: "startEdit", index: 0, content: "old prompt", image: null, streaming: false,
  });
  assert.deepEqual(state.missionRestore, [{ text: "my own prompt", image: null }]);

  state = reduce(state, { type: "cancelEdit" });
  assert.equal(state.input, "starter brief");
  assert.deepEqual(state.missionRestore, [{ text: "my own prompt", image: null }]);
});

test("replacing an edited message clears the edit and its draft", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "real draft" });
  state = reduce(state, { type: "remember" });
  state = reduce(state, {
    type: "startEdit", index: 1, content: "old prompt", image: null, streaming: false,
  });
  state = reduce(state, { type: "finishSend" });

  assert.equal(state.editAt, null);
  assert.equal(state.editBackup, null);
  assert.equal(state.input, "");
  assert.equal(state.drafts["chat-a"], undefined);
});

test("a send can keep an attachment that did not belong to that request", () => {
  let state = reduce(createChatSession("chat-a"), { type: "attach", value: image });
  state = reduce(state, { type: "finishSend", chatId: "chat-a", keepImage: true });
  assert.deepEqual(state.pendingImage, image);
  state = reduce(state, { type: "finishSend", chatId: "chat-a" });
  assert.equal(state.pendingImage, null);
});

test("remember saves the pre-edit backup, not the edited prompt, while editing", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "real draft" });
  state = reduce(state, {
    type: "startEdit", index: 0, content: "old prompt", image: null, streaming: false,
  });
  state = reduce(state, { type: "remember" });
  assert.equal(state.drafts["chat-a"].text, "real draft");
});

test("switching chats saves and restores independent drafts and attachments", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "draft A" });
  state = reduce(state, { type: "remember" });
  state = reduce(state, { type: "switch", key: "chat-b" });
  assert.equal(state.input, "");
  assert.equal(state.draftKey, "chat-b");

  state = reduce(state, { type: "input", value: "draft B" });
  state = reduce(state, { type: "attach", value: image });
  state = reduce(state, { type: "remember" });
  state = reduce(state, { type: "switch", key: "chat-a" });
  assert.equal(state.input, "draft A");
  assert.equal(state.pendingImage, null);

  state = reduce(state, { type: "switch", key: "chat-b" });
  assert.equal(state.input, "draft B");
  assert.deepEqual(state.pendingImage, image);
});

test("switching chats clears an armed edit without leaking it into the next chat", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "draft A" });
  state = reduce(state, {
    type: "startEdit", index: 0, content: "old", image: null, streaming: false,
  });
  state = reduce(state, { type: "switch", key: "chat-b" });
  assert.equal(state.editAt, null);
  assert.equal(state.editBackup, null);
  assert.equal(state.draftKey, "chat-b");
});

test("loading a starter keeps the displaced prompt for restore", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "my own prompt" });
  state = reduce(state, { type: "mission", prompt: "starter brief" });
  assert.equal(state.input, "starter brief");
  assert.deepEqual(state.missionRestore, [{ text: "my own prompt", image: null }]);

  state = reduce(state, { type: "restoreKept" });
  assert.equal(state.input, "my own prompt");
  assert.deepEqual(state.missionRestore, []);
});

test("a starter with no draft does not create an empty restore entry", () => {
  const state = reduce(createChatSession("chat-a"), { type: "mission", prompt: "starter brief" });
  assert.equal(state.input, "starter brief");
  assert.deepEqual(state.missionRestore, []);
});

test("sending the first message of a new chat clears the __new__ draft too", () => {
  let state = reduce(createChatSession("__new__"), { type: "input", value: "first message" });
  state = reduce(state, { type: "remember" });
  assert.equal(state.drafts["__new__"].text, "first message");

  state = reduce(state, { type: "finishSend", chatId: "chat-a" });
  assert.equal(state.draftKey, "chat-a");
  assert.equal(state.input, "");
  assert.equal(state.drafts["__new__"], undefined);
  assert.equal(state.drafts["chat-a"], undefined);

  // Starting the next new chat must not resurrect the text that was just sent.
  state = reduce(state, { type: "switch", key: "__new__" });
  assert.equal(state.input, "");
});

test("finishing a send forgets that chat's saved draft", () => {
  let state = reduce(createChatSession("chat-a"), { type: "input", value: "one-off" });
  state = reduce(state, { type: "remember" });
  state = reduce(state, { type: "forgetDraft", key: "chat-a" });
  assert.equal(state.drafts["chat-a"], undefined);
  state = reduce(state, { type: "finishSend", chatId: "chat-a" });
  assert.equal(state.input, "");
});
