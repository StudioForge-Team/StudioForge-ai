const assert = require("node:assert/strict");
const test = require("node:test");

const { isWebLink, resolveAiAssetPath } = require("../dist-electron/aiFileAccess.js");

test("web links are recognised so they are never resolved as local paths", () => {
  for (const link of [
    "https://example.com/coin_front.png",
    "http://example.com/coin_back.png",
    "https:\\example.com\\coin_front.png",
    "file:///C:/Users/me/coin.png",
    "data:image/png;base64,AAAA",
  ]) {
    assert.equal(isWebLink(link), true, `${link} is a web link`);
  }
});

test("real local paths are not mistaken for web links", () => {
  for (const file of [
    "C:\\Users\\me\\Downloads\\coin.png",
    "C:/Users/me/Downloads/coin.png",
    "/tmp/coin.png",
    "coin_front.png",
    "",
    null,
    undefined,
  ]) {
    assert.equal(isWebLink(file), false, `${String(file)} is a local path or empty`);
  }
});

test("an AI asset request rejects a web link before touching the file system", () => {
  for (const link of ["https://example.com/coin_front.png", "https:\\example.com\\coin_front.png"]) {
    assert.throws(() => resolveAiAssetPath(link), /web link, not a local file/);
  }
});
