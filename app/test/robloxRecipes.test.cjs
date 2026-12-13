const test = require("node:test");
const assert = require("node:assert/strict");

const { ROBLOX_RECIPES, robloxTurnGuidance, robloxTurnGuidanceForMode, selectRobloxRecipes } = require("../dist-electron/robloxRecipes.js");
const { preflightLuau } = require("../dist-electron/luauPreflight.js");
const { buildGuidance } = require("../dist-electron/chatMode.js");

function script(recipe, index = 0) {
  const found = ROBLOX_RECIPES.find((entry) => entry.id === recipe);
  assert(found, `missing recipe ${recipe}`);
  assert(found.scripts[index], `missing script ${index} in ${recipe}`);
  return found.scripts[index];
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

test("every recipe script is valid for its intended side", () => {
  for (const recipe of ROBLOX_RECIPES) {
    for (const part of recipe.scripts) {
      const check = preflightLuau(part.code, part.context);
      assert.deepEqual(check.errors, [], `${recipe.id} (${part.label}): ${check.errors.join("; ")}`);
      assert.deepEqual(check.fixes, [], `${recipe.id} (${part.label}): the recipe must not need repairs`);
    }
  }
});

test("every recipe script parses as Lua syntax", () => {
  for (const recipe of ROBLOX_RECIPES) {
    for (const part of recipe.scripts) {
      const result = luaCompile(part.code);
      assert.equal(result.ok, true, `${recipe.id} (${part.label}): ${result.error}`);
    }
  }
});

test("each recipe is selected by the request it is meant to answer", () => {
  const requests = {
    "datastore-currency": "Save the player's coins in a leaderboard.",
    "touch-currency": "Make a coin that gives 10 coins on touch.",
    "server-authority": "Make a secure shop purchase remote.",
    "combat-hit": "Make a sword attack that damages another player.",
    "gui-button": "Add a GUI button that claims a reward.",
    "part-motion": "Make a moving platform that moves on touch.",
  };
  for (const recipe of ROBLOX_RECIPES) {
    const picked = selectRobloxRecipes(requests[recipe.id]).map((entry) => entry.id);
    assert.ok(picked.includes(recipe.id), `${recipe.id} did not match its own request: ${picked.join(",")}`);
  }
});

test("the fixed weak-model request gets currency, touch and motion patterns", () => {
  const picked = selectRobloxRecipes("Make a coin that spins, gives 10 coins on touch, and saves the total in a leaderboard.");
  assert.deepEqual(picked.map((recipe) => recipe.id), ["datastore-currency", "touch-currency", "part-motion"]);
});

test("the recipe block is copyable and the Build contract points at it", () => {
  const block = robloxTurnGuidance("Make a coin that spins, gives 10 coins on touch, and saves the total in a leaderboard.");
  assert.match(block, /Copyable Roblox recipes/);
  assert.match(block, /```lua/);
  assert.match(block, /copy only one/i);
  assert.match(block, /Enable Studio Access to API Services/);
  assert.ok(block.includes(script("datastore-currency").code), "the DataStore script is not copyable in the prompt");
  assert.ok(block.includes(script("touch-currency").code), "the touch-currency script is not copyable in the prompt");
  assert.ok(block.includes(script("part-motion", 0).code), "the loop script is not copyable in the prompt");
  assert.ok(block.includes(script("part-motion", 1).code), "the touch script is not copyable in the prompt");
  assert.match(buildGuidance("Build"), /copyable Roblox recipe/i);
  assert.equal(robloxTurnGuidance("How do I publish this game?"), "", "an unrelated turn must not pay for recipes");
  assert.equal(robloxTurnGuidanceForMode("Plan", "Add a GUI button"), "", "Plan mode must not receive copy-this-script guidance");
  assert.match(robloxTurnGuidanceForMode("Build", "Add a GUI button"), /Copyable Roblox recipes/);
});

test("the GUI and server requests receive both scripts of their pattern", () => {
  const gui = robloxTurnGuidance("Add a GUI button that claims a reward.");
  assert.ok(gui.includes(script("gui-button", 0).code), "the LocalScript half is missing");
  assert.ok(gui.includes(script("gui-button", 1).code), "the server half is missing");

  const server = robloxTurnGuidance("Make a secure shop purchase remote.");
  assert.ok(server.includes(script("server-authority").code), "the server-authority script is missing");
});

test("a follow-up keeps the previous request's recipe", () => {
  const block = robloxTurnGuidance("Save the player's coins in a leaderboard.\nDo it now.");
  assert.match(block, /Saved currency/);
});
