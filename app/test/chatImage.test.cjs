const test = require("node:test");
const assert = require("node:assert/strict");
const {
  chatImageProblem,
  isChatImageFile,
  MAX_CHAT_IMAGE_BYTES,
} = require("../dist-chat/chatImage.js");

const image = (overrides = {}) => ({
  name: "screenshot.png",
  type: "image/png",
  size: 1024,
  ...overrides,
});

test("the chat accepts the same raster formats as the image picker", () => {
  for (const type of ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"]) {
    assert.equal(isChatImageFile(image({ type })), true, `${type} is an image`);
  }
  assert.equal(isChatImageFile(image({ type: "", name: "screenshot.PNG" })), true, "a MIME-less file with a known extension is accepted");
  assert.equal(isChatImageFile(image({ type: "image/svg+xml", name: "icon.svg" })), false, "SVG is not a raster attachment");
  assert.equal(isChatImageFile(image({ type: "application/pdf", name: "brief.pdf" })), false);
});

test("the chat rejects empty and oversized images with a clear reason", () => {
  assert.equal(chatImageProblem(image()), null);
  assert.match(chatImageProblem(image({ size: 0 })), /empty/i);
  assert.equal(chatImageProblem(image({ size: MAX_CHAT_IMAGE_BYTES })), null, "the 20 MB limit is inclusive");
  assert.match(chatImageProblem(image({ size: MAX_CHAT_IMAGE_BYTES + 1 })), /20 MB/);
  assert.match(
    chatImageProblem(image({ type: "application/pdf", name: "brief.pdf" })),
    /PNG, JPG, WebP or GIF/,
  );
});
