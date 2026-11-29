const test = require("node:test");
const assert = require("node:assert/strict");

const { chooseMeshProfile } = require("../dist-electron/meshProfile");

test("a fast machine with room chooses Detailed detail and 4K maps", () => {
  const profile = chooseMeshProfile({ cores: 12, memoryGb: 31.9, freeDiskGb: 120 });
  assert.equal(profile.tier, "ultra");
  assert.equal(profile.detail, "Detailed");
  assert.equal(profile.textureResolution, 4096);
  assert.equal(profile.textureQuality, "high");
  assert.equal(profile.maxTextureResolution, 4096);
  assert.equal(profile.limitedBy, null);
  assert.match(profile.summary, /12 cores/);
  assert.match(profile.summary, /4096 px/);
});

test("a fast machine with little disk drops the map before the topology", () => {
  const limited = chooseMeshProfile({ cores: 12, memoryGb: 31.9, freeDiskGb: 2 });
  assert.equal(limited.tier, "ultra");
  assert.equal(limited.detail, "Detailed");
  assert.equal(limited.textureResolution, 2048);
  assert.equal(limited.maxTextureResolution, 2048);
  assert.equal(limited.limitedBy, "space");
  assert.match(limited.summary, /space-safe/);

  const cramped = chooseMeshProfile({ cores: 12, memoryGb: 31.9, freeDiskGb: 0.4 });
  assert.equal(cramped.textureResolution, 512);
  assert.equal(cramped.textureQuality, "standard");
});

test("a mid machine chooses Balanced detail and 2K maps", () => {
  const profile = chooseMeshProfile({ cores: 8, memoryGb: 16, freeDiskGb: 50 });
  assert.equal(profile.tier, "high");
  assert.equal(profile.detail, "Balanced");
  assert.equal(profile.textureResolution, 2048);
  assert.equal(profile.textureQuality, "high");
});

test("a low-power machine chooses Fastest detail and a small map", () => {
  const profile = chooseMeshProfile({ cores: 4, memoryGb: 8, freeDiskGb: 20 });
  assert.equal(profile.tier, "balanced");
  assert.equal(profile.detail, "Game-ready");
  assert.equal(profile.textureResolution, 512);
  assert.equal(profile.limitedBy, "performance");
});

test("unknown free space falls back to the performance ceiling", () => {
  const profile = chooseMeshProfile({ cores: 12, memoryGb: 32, freeDiskGb: null });
  assert.equal(profile.textureResolution, 4096);
  assert.equal(profile.freeDiskGb, null);
  assert.match(profile.summary, /free space unknown/);
});
