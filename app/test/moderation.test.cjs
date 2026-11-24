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

test("the app's own name is not mistaken for impersonation", () => {
  for (const name of ["StudioForge", "StudioForge AI", "StudioForgeAI"]) {
    const result = checkDisplayName(name);
    assert.equal(result.ok, true, name);
    assert.equal(result.name, name);
    assert.equal(cleanDisplayName(name), name);
  }
  for (const name of ["StudioForge Support", "StudioForge Team", "StudioForge Official"]) {
    assert.equal(checkDisplayName(name).ok, false, name);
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
