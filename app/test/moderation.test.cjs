const { test } = require("node:test");
const assert = require("node:assert/strict");
const { checkDisplayName, cleanDisplayName } = require("../dist-electron/nameModeration.js");

test("ordinary names stay allowed", () => {
  for (const name of ["Alex", "Class President", "Grape Soda", "Dickinson", "Nazareth", "Shitake", "pass"]) {
    const result = checkDisplayName(name);
    assert.equal(result.ok, true, name);
    assert.equal(result.name, name);
  }
});

test("StudioForge names are reserved for the owner account", () => {
  const brandNames = [
    "StudioForge",
    "StudioForge AI",
    "StudioForgeAI",
    "Studio Forge AI",
    "StudioForge Labs",
    "StudioForge Support",
    "StudioForge Owner",
    "StudioForge AI Official",
  ];
  for (const name of brandNames) {
    assert.equal(checkDisplayName(name).ok, false, name);
    assert.equal(cleanDisplayName(name), "", name);
    const owner = checkDisplayName(name, { allowProductName: true });
    assert.equal(owner.ok, true, name);
    assert.equal(owner.name, name);
    assert.equal(cleanDisplayName(name, { allowProductName: true }), name);
  }
  for (const name of ["StudioForge Fuck", "StudioForge shit"]) {
    assert.equal(checkDisplayName(name, { allowProductName: true }).ok, false, name);
  }
});

test("obfuscated explicit names are rejected", () => {
  for (const name of ["f.u.c.k", "F4gg0t", "n1gger", "sh1t", "b1tch", "fuckface", "white power"]) {
    assert.equal(checkDisplayName(name).ok, false, name);
    assert.equal(cleanDisplayName(name), "", name);
  }
});

test("reserved and link-like names are rejected", () => {
  for (const name of ["StudioForge Support", "Admin", "www.example.com", "name@example.com"]) {
    assert.equal(checkDisplayName(name).ok, false, name);
  }
});

test("names are normalized before saving", () => {
  assert.deepEqual(checkDisplayName("  Alex   Smith  "), { ok: true, name: "Alex Smith" });
  assert.deepEqual(checkDisplayName(""), { ok: true, name: "" });
});
