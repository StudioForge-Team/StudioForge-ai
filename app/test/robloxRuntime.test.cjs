const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("the copyable Roblox recipes run in the real Luau runtime", () => {
  const result = spawnSync(process.execPath, ["scripts/roblox-runtime-harness.mjs"], {
    cwd: path.join(__dirname, ".."),
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /6\/6 recipe scenarios ran in real Luau/);
  assert.match(result.stdout, /GUI claim button and server grant/);
  assert.match(result.stdout, /server-authoritative melee hit/);
  assert.match(result.stdout, /DataStore load, save and close/);
});
