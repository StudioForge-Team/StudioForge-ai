const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  composerDraftLabel,
  hasSendableMessage,
  outgoingContent,
} = require("../dist-chat/chatComposer.js");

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
