const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { luauSourceWithoutComments } = require("../dist-electron/luauPreflight.js");

const promptsPath = path.join(__dirname, "..", "benchmark", "roblox-prompts.json");
const prompts = JSON.parse(fs.readFileSync(promptsPath, "utf8"));
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));

test("the fixed benchmark covers GUI, combat, DataStore, economy and touch", () => {
  assert.equal(prompts.length, 5);
  assert.deepEqual(prompts.map((entry) => entry.id), [
    "gui-claim",
    "combat-remote",
    "datastore-save",
    "shop-economy",
    "touch-coin",
  ]);
  for (const prompt of prompts) {
    assert.ok(prompt.request.length > 80, `${prompt.id}: request is too short`);
    assert.ok(prompt.required.length >= 1, `${prompt.id}: no required script`);
    const roles = new Set(prompt.required.map((entry) => entry.role));
    assert.ok(roles.has("server"), `${prompt.id}: no server script`);
    for (const entry of prompt.required) {
      assert.ok(["server", "client"].includes(entry.role), `${prompt.id}: bad role ${entry.role}`);
      assert.ok(entry.className === "Script" || entry.className === "LocalScript", `${prompt.id}: bad class`);
      assert.ok(entry.behaviors.length >= 3, `${prompt.id}: too few capability checks`);
      for (const check of entry.behaviors) {
        if (check.pattern) assert.doesNotThrow(() => new RegExp(check.pattern, "m"), `${prompt.id}: bad pattern`);
        if (check.absent) assert.doesNotThrow(() => new RegExp(check.absent, "m"), `${prompt.id}: bad absent pattern`);
      }
    }
  }
});

test("the capability checks accept both valid RemoteEvent and RemoteFunction designs", () => {
  const gui = prompts.find((entry) => entry.id === "gui-claim");
  const server = gui.required.find((entry) => entry.role === "server");
  const checks = Object.fromEntries(server.behaviors.map((check) => [check.label, check.pattern]));
  const eventCode = "local claim = Instance.new(\"RemoteEvent\")\nclaim.OnServerEvent:Connect(function(player)\n  coins.Value = coins.Value + 10\nend)";
  const functionCode = "local claim = Instance.new(\"RemoteFunction\")\nclaim.OnServerInvoke = function(player)\n  coins.Value += 10\nend";
  for (const code of [eventCode, functionCode]) {
    for (const [label, pattern] of Object.entries(checks)) {
      if (label === "handles OnServerEvent or OnServerInvoke" || label === "grants 10 Coins on the server") {
        assert.match(code, new RegExp(pattern, "m"), label);
      }
    }
  }
});

test("the touch check accepts a named amount only when it is 10", () => {
  const touch = prompts.find((entry) => entry.id === "touch-coin");
  const checks = Object.fromEntries(touch.required[0].behaviors.map((check) => [check.label, check.pattern]));
  const named = "local COIN_AMOUNT = 10\ncoins.Value += COIN_AMOUNT";
  assert.match(named, new RegExp(checks["grants 10 Coins"], "m"));
  assert.match(named, new RegExp(checks["defines the grant as 10"], "m"));
  const literal = "local COOLDOWN_TIME = 1\nif tick() - last < COOLDOWN_TIME then return end\ncoins.Value += 10";
  assert.match(literal, new RegExp(checks["enforces a per-player cooldown"], "m"));
  assert.match(literal, new RegExp(checks["defines the grant as 10"], "m"));
  const wrong = "local COIN_AMOUNT = 5\ncoins.Value += COIN_AMOUNT";
  assert.doesNotMatch(wrong, new RegExp(checks["defines the grant as 10"], "m"));
});

test("an absent capability check ignores comments and strings", () => {
  const code = "-- the server never reads Players.LocalPlayer\nprint('Players.LocalPlayer')\nlocal ok = true";
  const masked = luauSourceWithoutComments(code);
  assert.doesNotMatch(masked, /\bPlayers\s*\.\s*LocalPlayer\b/);
  assert.match(masked, /local ok = true/);
});

test("the GUI check rejects a client-local Coins grant", () => {
  const gui = prompts.find((entry) => entry.id === "gui-claim");
  const check = gui.required[0].behaviors.find((entry) => entry.label === "does not grant Coins locally");
  const unsafe = "local coins = player.leaderstats.Coins\ncoins.Value = 10";
  const unsafeFull = "local coins = player:FindFirstChild(\"leaderstats\").Coins\ncoins.Value = 10";
  assert.match(unsafe, new RegExp(check.absent, "m"));
  assert.match(unsafeFull, new RegExp(check.absent, "m"));
  const safe = "claim:FireServer()";
  assert.doesNotMatch(safe, new RegExp(check.absent, "m"));
});

test("the benchmark has one documented command and reports the shipped, stress and strong paths", () => {
  assert.equal(packageJson.scripts["benchmark:roblox"], "npm run build:electron && node scripts/roblox-benchmark.cjs");
  assert.equal(packageJson.scripts["harness:roblox-runtime"], "npm run build:electron && node scripts/roblox-runtime-harness.mjs");
  const script = fs.readFileSync(path.join(__dirname, "..", "scripts", "roblox-benchmark.cjs"), "utf8");
  assert.match(script, /runApp\(prompt, bridge, APP_MODEL\)/);
  assert.match(script, /runApp\(prompt, bridge, WEAK_MODEL\)/);
  assert.match(script, /runStrong\(prompt, bridge\)/);
  assert.match(script, /roblox-benchmark\.json/);
  assert.match(script, /roblox-benchmark\.md/);
  assert.match(script, /aggregate\.passed/);
  assert.match(script, /require\("luau-parser"\)/);
  assert.match(script, /luauSyntax\(/);
  const readme = fs.readFileSync(path.join(__dirname, "..", "benchmark", "README.md"), "utf8");
  assert.match(readme, /npm run benchmark:roblox/);
  assert.match(readme, /npm run harness:roblox-runtime/);
});
