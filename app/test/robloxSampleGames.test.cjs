const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { SAMPLE_GAMES } = require("./fixtures/robloxSampleGames.cjs");
const { preflightLuau } = require("../dist-electron/luauPreflight.js");
const { reviewRobloxWrite } = require("../dist-electron/robloxReview.js");
const { buildGuidance } = require("../dist-electron/chatMode.js");

function luaCompile(code) {
  const { lauxlib, lua, lualib, to_luastring } = require("fengari");
  const L = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);
  const status = lauxlib.luaL_loadstring(L, to_luastring(code));
  const error = status === lua.LUA_OK ? "" : lua.lua_tojsstring(L, -1);
  lua.lua_close(L);
  return { ok: status === lua.LUA_OK, error };
}

test("every sample game script is valid for its intended side", () => {
  for (const game of SAMPLE_GAMES) {
    for (const part of game.scripts) {
      const check = preflightLuau(part.code, part.context);
      assert.deepEqual(check.errors, [], `${game.id} (${part.label}): ${check.errors.join("; ")}`);
      assert.deepEqual(check.fixes, [], `${game.id} (${part.label}): the sample must not need repairs`);
    }
  }
});

test("every sample game script parses as Lua syntax", () => {
  for (const game of SAMPLE_GAMES) {
    for (const part of game.scripts) {
      const result = luaCompile(part.code);
      assert.equal(result.ok, true, `${game.id} (${part.label}): ${result.error}`);
    }
  }
});

test("every full-game sample carries a working Edit-mode setup block", () => {
  const fullIds = ["round-arena", "checkpoint-obby", "tycoon-loop", "simulator-loop"];
  for (const id of fullIds) {
    const entry = SAMPLE_GAMES.find((item) => item.id === id);
    assert(entry, `${id}: missing sample game`);
    assert(entry.setup, `${id}: missing map setup`);
    assert.match(entry.setup.label, /Edit mode/i);
    const check = preflightLuau(entry.setup.code, "Edit");
    assert.deepEqual(check.errors, [], `${id}: setup preflight: ${check.errors.join("; ")}`);
    assert.deepEqual(check.fixes, [], `${id}: setup must not need repairs`);
    assert.equal(luaCompile(entry.setup.code).ok, true, `${id}: setup Lua syntax`);
    const review = reviewRobloxWrite("execute_luau", { code: entry.setup.code, datamodel_type: "Edit" }, "Edit");
    assert.deepEqual(review.errors, [], `${id}: setup review errors`);
    assert.deepEqual(review.warnings, [], `${id}: setup review warnings`);
  }
});

test("the app ships no copyable game recipes and the Build contract does not mention them", () => {
  const root = path.join(__dirname, "..");
  const mainSource = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");
  assert.doesNotMatch(mainSource, /robloxRecipes|robloxTurnGuidance|selectRobloxRecipes|recipeSources|recipe/i);
  const requestSource = fs.readFileSync(path.join(root, "electron", "studioRequest.ts"), "utf8");
  assert.doesNotMatch(requestSource, /recipe/i);
  assert.doesNotMatch(buildGuidance("Build"), /recipe/i);
  for (const gone of [
    "electron/robloxRecipes.ts",
    "electron/recipeHelpers.ts",
    "dist-electron/robloxRecipes.js",
    "dist-electron/recipeHelpers.js",
  ]) {
    assert.equal(fs.existsSync(path.join(root, gone)), false, `${gone} must not exist`);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.doesNotMatch(pkg.build.files.join("\n"), /test\/|fixtures/, "the test sample games must not be packaged");
});
