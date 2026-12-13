const test = require("node:test");
const assert = require("node:assert/strict");

const { ROBLOX_RECIPES, robloxTurnGuidance, selectRobloxRecipes } = require("../dist-electron/robloxRecipes.js");
const { TRAINING_PACKS, autoTrainingBlock, findTrainingPack, trainingIndexLines } = require("../dist-electron/training.js");
const { uiPromptBlock } = require("../dist-electron/uiPlaybook.js");
const { reviewRobloxWrite } = require("../dist-electron/robloxReview.js");
const { preflightLuau } = require("../dist-electron/luauPreflight.js");

function recipe(id) {
  const found = ROBLOX_RECIPES.find((entry) => entry.id === id);
  assert(found, `missing recipe ${id}`);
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
  "datastore-currency": [/pcall/, /BindToClose/, /PlayerRemoving/, /leaderstats/, /SetAsync/],
  "touch-currency": [/GetPlayerFromCharacter/, /cooldown/, /os\.clock/, /leaderstats/, /coins\.Value = coins\.Value \+ GRANT/],
  "server-authority": [/OnServerEvent/, /type\(itemName\)/, /PRICES/, /ensureInventory/, /inventory:FindFirstChild\(itemName\)/, /coins\.Value = coins\.Value - price/],
  "combat-hit": [/Raycast/, /FilterDescendantsInstances/, /COOLDOWN/, /TakeDamage/, /FireServer/],
  "gui-button": [/Activated:Connect/, /FireServer/, /OnServerEvent/, /ensureCoins/, /UDim2\.fromOffset/],
  "part-motion": [/Anchored = true/, /TweenService/, /while platform\.Parent do/, /task\.wait/],
};

test("every shipped recipe clears the senior Roblox bar", () => {
  for (const [id, patterns] of Object.entries(SENIOR_BAR)) {
    const entry = recipe(id);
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

test("a high-value request gets both the copyable pattern and the training depth", () => {
  const cases = [
    { prompt: "Make a coin that gives 10 coins on touch and saves the total.", recipes: ["touch-currency", "datastore-currency"] },
    { prompt: "Make a GUI button that grants a reward.", recipes: ["gui-button"] },
    { prompt: "Make a sword attack that damages players.", recipes: ["combat-hit"] },
    { prompt: "Make a secure shop purchase remote.", recipes: ["server-authority"] },
    { prompt: "Make a moving platform that moves on touch.", recipes: ["part-motion"] },
  ];
  for (const entry of cases) {
    const selected = selectRobloxRecipes(entry.prompt).map((item) => item.id);
    for (const id of entry.recipes) {
      assert.ok(selected.includes(id), `${entry.prompt}: ${id} was not selected (${selected.join(",")})`);
    }
    const guidance = robloxTurnGuidance(entry.prompt);
    for (const id of entry.recipes) {
      for (const script of recipe(id).scripts) assert.ok(guidance.includes(script.code), `${entry.prompt}: ${id} code is not in the prompt`);
    }
    assert.ok(autoTrainingBlock(entry.prompt).length > 0, `${entry.prompt}: no training pack attached`);
  }
});
