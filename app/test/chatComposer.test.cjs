const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  composerDraftLabel,
  hasSendableMessage,
  outgoingContent,
} = require("../dist-chat/chatComposer.js");
const {
  createComposerHistory,
  recordComposerChange,
  recordComposerReset,
  redoComposer,
  undoComposer,
} = require("../dist-chat/composerHistory.js");

const image = { name: "reference.png" };

test("a message is sendable with text or with an image alone", () => {
  assert.equal(hasSendableMessage("", null), false);
  assert.equal(hasSendableMessage("   ", null), false);
  assert.equal(hasSendableMessage("hello", null), true);
  assert.equal(hasSendableMessage("", image), true);
  assert.equal(hasSendableMessage("   ", image), true);
});

test("an image-only send keeps the image and omits the empty text part", () => {
  const onlyImage = outgoingContent("", "data:image/png;base64,abc");
  assert.deepEqual(onlyImage, [
    { type: "image_url", image_url: { url: "data:image/png;base64,abc" } },
  ]);

  const withText = outgoingContent("look at this", "data:image/png;base64,abc");
  assert.deepEqual(withText, [
    { type: "text", text: "look at this" },
    { type: "image_url", image_url: { url: "data:image/png;base64,abc" } },
  ]);

  assert.equal(outgoingContent("plain text", undefined), "plain text");
});

test("the context label distinguishes an image-only draft from text and nothing", () => {
  assert.equal(composerDraftLabel("", null), "None");
  assert.equal(composerDraftLabel("   ", null), "None");
  assert.equal(composerDraftLabel("hi", null), "Text");
  assert.equal(composerDraftLabel("", image), "Image");
  assert.equal(composerDraftLabel("   ", image), "Image");
  assert.equal(composerDraftLabel("hi", image), "Text + image");
});

test("Ctrl+Z restores the draft across one typing burst", () => {
  const history = createComposerHistory("");
  recordComposerChange(history, "h", 100);
  recordComposerChange(history, "he", 200);
  recordComposerChange(history, "hel", 300);
  assert.equal(undoComposer(history, "hel"), "");
  assert.equal(redoComposer(history, ""), "hel");
});

test("a pause starts a new undo step, and new typing clears redo", () => {
  const history = createComposerHistory("");
  recordComposerChange(history, "one", 100);
  recordComposerChange(history, "one two", 1_200);
  assert.equal(undoComposer(history, "one two"), "one");
  assert.equal(undoComposer(history, "one"), "");
  assert.equal(redoComposer(history, ""), "one");
  recordComposerChange(history, "new", 2_000);
  assert.equal(redoComposer(history, "new"), null, "typing after undo must clear the redo stack");
});

test("a programmatic clear is one undo step, so Ctrl+Z restores a sent or replaced draft", () => {
  const history = createComposerHistory("");
  recordComposerChange(history, "sent message", 100);
  recordComposerReset(history, "");
  assert.equal(undoComposer(history, ""), "sent message");
  assert.equal(redoComposer(history, ""), "");
});

test("an unrecorded programmatic change is still undoable", () => {
  const history = createComposerHistory("");
  recordComposerChange(history, "typed", 100);
  assert.equal(undoComposer(history, ""), "typed");
});

test("undo with no history returns null instead of eating the key", () => {
  const history = createComposerHistory("");
  assert.equal(undoComposer(history, ""), null);
  assert.equal(redoComposer(history, ""), null);
});
