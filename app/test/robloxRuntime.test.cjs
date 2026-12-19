const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("the sample games run in the real Luau runtime", () => {
  const result = spawnSync(process.execPath, ["scripts/roblox-runtime-harness.mjs"], {
    cwd: path.join(__dirname, ".."),
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /10\/10 sample game scenarios ran in real Luau/);
  assert.match(result.stdout, /GUI claim button and server grant/);
  assert.match(result.stdout, /server-authoritative melee hit/);
  assert.match(result.stdout, /DataStore load, save and close/);
  assert.match(result.stdout, /full arena setup, teams, remotes and client HUD/);
  assert.match(result.stdout, /full obby loop: setup pads, saved stage, finish win, respawn and HUD/);
  assert.match(result.stdout, /full tycoon loop: setup base, upgrade remote, saved cash and HUD/);
  assert.match(result.stdout, /full simulator loop: setup gems, collect, sell, rebirth, saved progress and HUD/);
});
