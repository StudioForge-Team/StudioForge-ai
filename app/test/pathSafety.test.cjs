const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { isExternalUrl, isPathWithin, isTrustedRendererUrl } = require("../dist-electron/pathSafety");

test("external links allow only web and mail protocols", () => {
  assert.equal(isExternalUrl("https://example.com/a"), true);
  assert.equal(isExternalUrl("http://localhost:8080"), true);
  assert.equal(isExternalUrl("mailto:help@example.com"), true);
  assert.equal(isExternalUrl("file:///C:/Windows/System32"), false);
  assert.equal(isExternalUrl("data:text/html,hello"), false);
  assert.equal(isExternalUrl("javascript:alert(1)"), false);
  assert.equal(isExternalUrl("not a URL"), false);
  assert.equal(isExternalUrl(`https://example.com/${"a".repeat(5000)}`), false);
});

test("path boundaries reject siblings and parent traversal", () => {
  const root = path.resolve("test-root", "output");
  assert.equal(isPathWithin(root, root), true);
  assert.equal(isPathWithin(root, path.join(root, "nested", "model.glb")), true);
  assert.equal(isPathWithin(root, path.resolve(root, "..", "outside.glb")), false);
  assert.equal(isPathWithin(root, path.resolve(root, "..", "output-evil", "model.glb")), false);
});

test("only the packaged renderer or the dev origin may navigate", () => {
  const index = path.resolve("test-root", "dist-renderer", "index.html");
  const rendererUrl = pathToFileURL(index).href;

  assert.equal(isTrustedRendererUrl(rendererUrl, index), true);
  assert.equal(isTrustedRendererUrl(`${rendererUrl}#chat`, index), true);
  assert.equal(isTrustedRendererUrl(pathToFileURL(path.resolve("test-root", "other.html")).href, index), false);
  assert.equal(isTrustedRendererUrl("https://example.com/", index), false);
  assert.equal(isTrustedRendererUrl("about:blank", index), false);
  assert.equal(isTrustedRendererUrl(rendererUrl, index, "http://127.0.0.1:5173/"), false);
  assert.equal(isTrustedRendererUrl("http://127.0.0.1:5173/settings", index, "http://127.0.0.1:5173/"), true);
  assert.equal(isTrustedRendererUrl("http://127.0.0.1:9999/", index, "http://127.0.0.1:5173/"), false);
});
