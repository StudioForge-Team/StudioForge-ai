const test = require("node:test");
const assert = require("node:assert/strict");

const { prepareStudioRequest } = require("../dist-electron/studioRequest.js");
const { ROBLOX_RECIPES } = require("../dist-electron/robloxRecipes.js");
const { reviewRobloxWrite } = require("../dist-electron/robloxReview.js");

const offered = new Set(["execute_luau", "multi_edit", "script_read", "load_skill"]);

test("a wrong-side API call is refused through the shared prepare path", () => {
  const prepared = prepareStudioRequest("multi_edit", {
    file_path: "game.ServerScriptService.Bad",
    className: "Script",
    edits: [{ old_string: "", new_string: "buy:FireServer()" }],
  }, offered);
  assert.equal(prepared.errors.length, 1);
  assert.match(prepared.errors[0], /FireServer/);
  assert.deepEqual(prepared.reviewWarnings, []);
});

test("a command-block write goes through the same side review", () => {
  const prepared = prepareStudioRequest("execute_luau", {
    code: "buy:FireServer()",
    datamodel_type: "Server",
  }, offered);
  assert.equal(prepared.errors.length, 1);
  assert.match(prepared.errors[0], /FireServer/);
});

test("a client-trusted amount is refused, not a silent pass", () => {
  const prepared = prepareStudioRequest("multi_edit", {
    file_path: "game.ServerScriptService.Buy",
    className: "Script",
    edits: [{
      old_string: "",
      new_string: "buy.OnServerEvent:Connect(function(player, amount)\n    local coins = player.leaderstats.Coins\n    coins.Value = coins.Value + amount\nend)",
    }],
  }, offered);
  assert.equal(prepared.errors.length, 1);
  assert.match(prepared.errors[0], /client-supplied amount/);
});

test("a non-security review warning reaches the model as a note", () => {
  const prepared = prepareStudioRequest("multi_edit", {
    file_path: "game.StarterPlayer.StarterPlayerScripts.Button",
    className: "LocalScript",
    edits: [{
      old_string: "",
      new_string: "local button = Instance.new(\"TextButton\")\nbutton.MouseButton1Click:Connect(function() end)",
    }],
  }, offered);
  assert.equal(prepared.errors.length, 0);
  assert.ok(prepared.reviewWarnings.some((warning) => /Activated/.test(warning)));
  assert.match(prepared.modelNote, /\[StudioForge review\]/);
});

test("every shipped recipe passes the intent review in its real context", () => {
  for (const recipe of ROBLOX_RECIPES) {
    for (const script of recipe.scripts) {
      const review = reviewRobloxWrite("multi_edit", {
        file_path: script.context === "Client" ? "game.StarterPlayer.StarterPlayerScripts.Main" : "game.ServerScriptService.Main",
        className: script.context === "Client" ? "LocalScript" : "Script",
        edits: [{ old_string: "", new_string: script.code }],
      }, script.context);
      assert.deepEqual(review.errors, [], `${recipe.id} (${script.label})`);
      assert.deepEqual(review.warnings, [], `${recipe.id} (${script.label})`);
    }
  }
});
