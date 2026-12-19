const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { prepareStudioRequest, reviewRepairDecision } = require("../dist-electron/studioRequest.js");
const { studioLaunchFromEnv } = require("../dist-electron/roblox.js");

const offered = new Set([
  "execute_luau",
  "multi_edit",
  "script_read",
  "get_studio_state",
  "start_stop_play",
  "load_skill",
  "ask_user",
]);

test("a nickname, a fenced code block, a wrong mode name and deprecated Luau are all repaired", () => {
  const prepared = prepareStudioRequest("run_luau", {
    luau: "```lua\nlocal p = game.Workspace.Coin\np.Touched:connect(function() wait(1) end)\n```",
    mode: "edit",
  }, offered);
  assert.equal(prepared.name, "execute_luau");
  assert.equal(prepared.args.datamodel_type, "Edit");
  assert.equal(prepared.args.code.includes("```"), false);
  assert.match(prepared.args.code, /workspace\.Coin/);
  assert.match(prepared.args.code, /:Connect\(/);
  assert.match(prepared.args.code, /task\.wait\(1\)/);
  assert.equal(prepared.errors.length, 0);
  assert.ok(prepared.preflightFixes.length >= 3);
  assert.match(prepared.modelNote, /\[StudioForge preflight\]/);
  assert.equal(prepared.changed, true);
});

test("a wrong edit name and serialized edits become the exact multi_edit shape", () => {
  const prepared = prepareStudioRequest("edit_script", {
    path: "game.ServerScriptService.Main",
    class_name: "Script",
    changes: JSON.stringify([{ oldString: "", newString: "print(1)" }]),
  }, offered);
  assert.equal(prepared.name, "multi_edit");
  assert.equal(prepared.args.file_path, "game.ServerScriptService.Main");
  assert.equal(prepared.args.className, "Script");
  assert.equal(prepared.args.datamodel_type, "Edit");
  assert.deepEqual(prepared.args.edits, [{ old_string: "", new_string: "print(1)" }]);
  assert.equal(prepared.errors.length, 0);
  assert.ok(prepared.argNotes.includes("datamodel_type set to Edit"));
});

test("a RunContext hint is used for checks and never reaches Studio", () => {
  const prepared = prepareStudioRequest("multi_edit", {
    file_path: "game.Workspace.Effect",
    className: "Script",
    runContext: "Client",
    edits: [{ old_string: "", new_string: "local player = game:GetService(\"Players\").LocalPlayer\nprint(player.Name)" }],
  }, offered);
  assert.equal(prepared.errors.length, 0);
  assert.equal(prepared.args.runContext, undefined);
  assert.equal(prepared.args.RunContext, undefined);
});

test("review issues get two repair rounds and then a hard stop", () => {
  const first = reviewRepairDecision(["Line 1: no pcall"], 0);
  assert.equal(first.action, "repair");
  assert.match(first.message, /Nothing was sent to Studio/);
  assert.match(first.message, /no pcall/);
  assert.equal(reviewRepairDecision([], 0), null);
  assert.equal(reviewRepairDecision(["Line 1: no pcall"], 1).action, "repair");
  const stop = reviewRepairDecision(["Line 1: no pcall"], 2);
  assert.equal(stop.action, "stop");
  assert.match(stop.message, /after 2 repair attempts/);
});

test("the chat loop routes review issues through the bounded enforcement", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  assert.match(source, /reviewRepairDecision\(/);
  assert.match(source, /reviewRepairAttempts/);
});

test("a server script with Players.LocalPlayer is refused before Studio", () => {
  const prepared = prepareStudioRequest("multi_edit", {
    file_path: "game.ServerScriptService.Bad",
    className: "Script",
    edits: [{ old_string: "", new_string: "local p = game.Players.LocalPlayer\nprint(p.Name)" }],
  }, offered);
  assert.equal(prepared.errors.length, 1);
  assert.match(prepared.errors[0], /LocalPlayer/);
  assert.ok(prepared.preflightFixes.length === 0);
});

test("a full script that calls a missing helper is refused and the app adds no helper", () => {
  const code = "Players.PlayerAdded:Connect(function(player)\n    setupPlayer(player)\nend)";
  const prepared = prepareStudioRequest("multi_edit", {
    file_path: "game.ServerScriptService.Obby",
    className: "Script",
    edits: [{ old_string: "", new_string: code }],
  }, offered);
  assert.equal(prepared.errors.length, 1);
  assert.match(prepared.errors[0], /setupPlayer.*never defined/);
  assert.equal(prepared.args.edits[0].new_string, code, "the app must not add a helper to the model's script");
  assert.deepEqual(prepared.preflightFixes, []);

  const partial = prepareStudioRequest("multi_edit", {
    file_path: "game.ServerScriptService.Obby",
    className: "Script",
    edits: [{ old_string: "old()", new_string: "setupPlayer(player)" }],
  }, offered);
  assert.equal(partial.errors.length, 0, "a partial edit may call a helper that lives elsewhere in the file");
});

test("a missing end is refused, and correct code passes clean", () => {
  const broken = prepareStudioRequest("execute_luau", {
    code: "local function f()\n    if true then\n        print(1)\nend",
    datamodel_type: "Edit",
  }, offered);
  assert.equal(broken.errors.length, 1);
  assert.match(broken.errors[0], /missing "end"/);

  const clean = prepareStudioRequest("execute_luau", {
    code: "local part = workspace:WaitForChild(\"Coin\")\npart.Anchored = true\nprint(part.Name)",
    datamodel_type: "Edit",
  }, offered);
  assert.equal(clean.errors.length, 0);
  assert.deepEqual(clean.preflightFixes, []);
  assert.equal(clean.modelNote, "");
  assert.equal(clean.changed, false);
});

test("an unknown nickname is not invented into a tool", () => {
  const prepared = prepareStudioRequest("do_magic", { code: "print(1)" }, offered);
  assert.equal(prepared.name, "do_magic");
  assert.equal(prepared.errors.length, 0);
  assert.deepEqual(prepared.args, { code: "print(1)" });
});

test("SF_MCP_COMMAND builds the same launch configuration the app uses", () => {
  assert.deepEqual(
    studioLaunchFromEnv({ SF_MCP_COMMAND: "node", SF_MCP_ARGS: "server.js --flag" }),
    { command: "node", args: ["server.js", "--flag"] },
  );
  assert.equal(studioLaunchFromEnv({}), undefined);
});
