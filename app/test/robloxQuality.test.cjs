const test = require("node:test");
const assert = require("node:assert/strict");

const { SAMPLE_GAMES } = require("./fixtures/robloxSampleGames.cjs");
const { TRAINING_PACKS, autoTrainingBlock, autoTrainingPacks, findTrainingPack, trainingIndexLines } = require("../dist-electron/training.js");
const { uiPromptBlock } = require("../dist-electron/uiPlaybook.js");
const { reviewRobloxWrite } = require("../dist-electron/robloxReview.js");
const { preflightLuau } = require("../dist-electron/luauPreflight.js");

function sample(id) {
  const found = SAMPLE_GAMES.find((entry) => entry.id === id);
  assert(found, `missing sample game ${id}`);
  return found;
}

function luaCompile(code) {
  const { lauxlib, lua, lualib, to_luastring } = require("fengari");
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadstring(L, to_luastring(code));
  const error = status === lua.LUA_OK ? "" : lua.lua_tojsstring(L, -1);
  lua.lua_close(L);
  return { ok: status === lua.LUA_OK, error };
}

// The bar a strong Roblox model is expected to clear for each system. These are design
// requirements, not keyword decoration: each one is what makes the pattern work in a real place.
const SENIOR_BAR = {
  "round-arena": [/RemoteEvent/, /FireAllClients/, /Teams/, /leaderstats/, /task\.wait/, /PivotTo/, /"Wins"/, /Attack/, /TakeDamage/],
  "checkpoint-obby": [/GetAsync/, /SetAsync/, /pcall/, /BindToClose/, /PlayerRemoving/, /\.Touched/, /PivotTo/, /GetAttribute\("Finish"\)/],
  "tycoon-loop": [/GetAsync/, /SetAsync/, /pcall/, /BindToClose/, /PlayerRemoving/, /leaderstats/, /OnServerEvent/, /FireServer/],
  "simulator-loop": [/GetAsync/, /SetAsync/, /pcall/, /BindToClose/, /PlayerRemoving/, /leaderstats/, /OnServerEvent/, /FireServer/, /\.Touched/, /Rebirths/],
  "datastore-currency": [/pcall/, /BindToClose/, /PlayerRemoving/, /leaderstats/, /SetAsync/],
  "touch-currency": [/GetPlayerFromCharacter/, /cooldown/, /os\.clock/, /leaderstats/, /coins\.Value = coins\.Value \+ GRANT/],
  "server-authority": [/OnServerEvent/, /type\(itemName\)/, /PRICES/, /ensureInventory/, /inventory:FindFirstChild\(itemName\)/, /coins\.Value = coins\.Value - price/],
  "combat-hit": [/Raycast/, /FilterDescendantsInstances/, /COOLDOWN/, /TakeDamage/, /FireServer/],
  "gui-button": [/Activated:Connect/, /FireServer/, /OnServerEvent/, /ensureCoins/, /UDim2\.fromOffset/],
  "part-motion": [/Anchored = true/, /TweenService/, /while platform\.Parent do/, /task\.wait/],
};

test("every sample game clears the senior Roblox bar", () => {
  for (const [id, patterns] of Object.entries(SENIOR_BAR)) {
    const entry = sample(id);
    const code = entry.scripts.map((script) => script.code).join("\n");
    for (const pattern of patterns) {
      assert.match(code, pattern, `${id} is missing the senior pattern ${pattern}`);
    }
    for (const script of entry.scripts) {
      assert.deepEqual(preflightLuau(script.code, script.context).errors, [], `${id}: preflight`);
      assert.equal(luaCompile(script.code).ok, true, `${id}: Lua syntax`);
      const review = reviewRobloxWrite("multi_edit", {
        file_path: script.context === "Client" ? "game.StarterPlayer.StarterPlayerScripts.Main" : "game.ServerScriptService.Main",
        className: script.context === "Client" ? "LocalScript" : "Script",
        edits: [{ old_string: "", new_string: script.code }],
      }, script.context);
      assert.deepEqual(review.errors, [], `${id}: review errors`);
      assert.deepEqual(review.warnings, [], `${id}: review warnings`);
    }
  }
});

test("retired UI style packs are removed from the skill index and the UI prompt", () => {
  const retired = ["sf-ui-components", "sf-ui-motion", "sf-ui-responsive"];
  for (const name of retired) {
    assert.equal(TRAINING_PACKS.some((pack) => pack.name === name), false, `${name} is still listed`);
    assert.equal(findTrainingPack(name), undefined, `${name} is still loadable`);
  }
  assert.doesNotMatch(trainingIndexLines(), /sf-ui-(?:components|motion|responsive)/);
  const block = uiPromptBlock(true);
  assert.match(block, /Inspect the open place/);
  assert.doesNotMatch(block, /Reference shape/);
  assert.doesNotMatch(block, /#0E1116/);
  assert.doesNotMatch(block, /Body 14, secondary 12/);
});

test("a high-value request gets training depth and no recipe code", () => {
  const prompts = [
    "Make a coin that gives 10 coins on touch and saves the total.",
    "Make a GUI button that grants a reward.",
    "Make a sword attack that damages players.",
    "Make a secure shop purchase remote.",
    "Make a moving platform that moves on touch.",
  ];
  for (const prompt of prompts) {
    const block = autoTrainingBlock(prompt);
    assert.ok(block.length > 0, `${prompt}: no training pack attached`);
    assert.doesNotMatch(block, /copyable .*recipe|recipe gives|matching recipe/i, `${prompt}: training still points at a recipe`);
  }
});

test("a full-game request gets the game loop pack first", () => {
  const arena = "Build a complete round-based team arena minigame with a HUD and saved wins.";
  const packs = autoTrainingPacks(arena);
  assert.equal(packs[0].name, "sf-game-build", "the full-game pack must lead the attached training");
  assert.ok(packs.length <= 2, "a full-game turn stays within two packs");
  assert.ok(packs.some((pack) => pack.name === "sf-logic"), "round-based full games attach the logic playbook");
  assert.match(packs[0].body, /Build order/);
  assert.match(packs[0].body, /Never leave TODO comments/);
  assert.doesNotMatch(packs[0].body, /\brecipe\b/i);
  assert.match(autoTrainingBlock(arena), /Full Roblox games that are playable/);

  const obby = "Build a complete obby with checkpoints, a saved stage and a finish reward.";
  assert.equal(autoTrainingPacks(obby)[0].name, "sf-game-build");

  const tycoon = "Make a complete tycoon game with upgrades and saving.";
  assert.equal(autoTrainingPacks(tycoon)[0].name, "sf-game-build");
  assert.match(autoTrainingBlock(tycoon), /Create the map objects first with execute_luau in Edit mode/);
  for (const phrase of [
    "make full good roblox games",
    "build full Roblox games with my friend",
    "Create a complete Roblox game.",
  ]) {
    assert.equal(autoTrainingPacks(phrase)[0]?.name, "sf-game-build", `${phrase}: the full-game pack must attach`);
  }
});

test("live Studio playtest guidance has one owner per rule", () => {
  const { STUDIO_SYSTEM_PROMPT, ROBLOX_RULES } = require("../dist-electron/studioTools.js");
  assert.match(ROBLOX_RULES, /Studio access to APIs is not allowed/);
  assert.match(ROBLOX_RULES, /keep the pcall fallback and the saving code, and say that saving was not tested in Studio/);
  assert.match(STUDIO_SYSTEM_PROMPT, /datamodel_type Server reads live server state/);
  assert.match(STUDIO_SYSTEM_PROMPT, /datamodel_type Client reads PlayerGui labels/);
  assert.match(STUDIO_SYSTEM_PROMPT, /server PlayerGui does not contain client-created ScreenGuis/);
  assert.match(STUDIO_SYSTEM_PROMPT, /PivotTo the character onto the pad, wait with task\.wait\(1\)/);
  assert.doesNotMatch(STUDIO_SYSTEM_PROMPT, /Studio access to APIs is not allowed/, "the DataStore rule belongs to ROBLOX_RULES");
  const body = findTrainingPack("sf-game-build").body;
  assert.doesNotMatch(body, /Studio access to APIs is not allowed|datamodel_type "Server"|datamodel_type "Client"/, "playtest steps and DataStore policy stay in the always-sent rules and the Studio prompt");
});
