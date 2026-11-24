const test = require("node:test");
const assert = require("node:assert/strict");
const { meshSlug } = require("../dist-electron/meshOutput");

test("mesh file names are reduced to a safe slug", () => {
  assert.equal(meshSlug("A friendly fox"), "a-friendly-fox");
  assert.equal(meshSlug("../../Windows/System32"), "windows-system32");
  assert.equal(meshSlug("!!!"), "model");
});
