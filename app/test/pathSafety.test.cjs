const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { isExternalUrl, isPathWithin } = require("../dist-electron/pathSafety");

test("external links allow only web and mail protocols", () => {
  assert.equal(isExternalUrl("https://example.com/a"), true);
  assert.equal(isExternalUrl("http://localhost:8080"), true);
  assert.equal(isExternalUrl("mailto:help@example.com"), true);
  assert.equal(isExternalUrl("file:///C:/Windows/System32"), false);
  assert.equal(isExternalUrl("data:text/html,hello"), false);
  assert.equal(isExternalUrl("javascript:alert(1)"), false);
  assert.equal(isExternalUrl("not a URL"), false);
});

test("path boundaries reject siblings and parent traversal", () => {
  const root = path.resolve("test-root", "output");
  assert.equal(isPathWithin(root, root), true);
  assert.equal(isPathWithin(root, path.join(root, "nested", "model.glb")), true);
  assert.equal(isPathWithin(root, path.resolve(root, "..", "outside.glb")), false);
  assert.equal(isPathWithin(root, path.resolve(root, "..", "output-evil", "model.glb")), false);
});
