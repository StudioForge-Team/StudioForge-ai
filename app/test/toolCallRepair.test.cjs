const test = require("node:test");
const assert = require("node:assert/strict");

const { repairToolArgs, repairToolName, stripCodeFence, textToolAliases } = require("../dist-electron/toolCallRepair.js");

const offered = new Set(["execute_luau", "multi_edit", "script_read", "inspect_instance", "start_stop_play", "load_skill", "ask_user"]);

test("a known nickname resolves only when that tool is offered", () => {
  assert.equal(repairToolName("run_luau", offered), "execute_luau");
  assert.equal(repairToolName("Run_Luau", offered), "execute_luau");
  assert.equal(repairToolName("execute_luau", offered), "execute_luau");
  assert.equal(repairToolName("totally_new_tool", offered), null);
  assert.equal(repairToolName("run_luau", new Set(["script_read"])), null);
});

test("only distinctive aliases are offered to the text-recovery pass", () => {
  assert.ok(textToolAliases(offered).includes("run_luau"));
  assert.ok(!textToolAliases(offered).includes("execute_luau"));
  assert.ok(!textToolAliases(new Set(["script_read"])).includes("run_luau"));
});

test("execute_luau takes code and mode from their common aliases", () => {
  const repair = repairToolArgs("execute_luau", {
    luau: "```lua\nprint(\"hi\")\n```",
    mode: "client",
  });
  assert.equal(repair.args.code, "print(\"hi\")");
  assert.equal(repair.args.datamodel_type, "client");
  assert.ok(repair.notes.some((note) => note.includes("code")));
});

test("a canonical argument is never overwritten by an alias", () => {
  const repair = repairToolArgs("execute_luau", { code: "print(1)", luau: "print(2)" });
  assert.equal(repair.args.code, "print(1)");
});

test("multi_edit moves the script path and parses edits sent as a JSON string", () => {
  const repair = repairToolArgs("multi_edit", {
    path: "ReplicatedStorage/Config",
    edits: JSON.stringify([{ old: "A", new: "B" }]),
  });
  assert.equal(repair.args.file_path, "ReplicatedStorage/Config");
  assert.deepEqual(repair.args.edits, [{ old_string: "A", new_string: "B" }]);
  assert.equal(repair.notes.filter((note) => note === "old_string was read from old").length, 1);
});

test("multi_edit always gets the required Edit datamodel type", () => {
  const repair = repairToolArgs("multi_edit", { file_path: "A", edits: [{ old_string: "a", new_string: "b" }] });
  assert.equal(repair.args.datamodel_type, "Edit");
  assert.ok(repair.notes.includes("datamodel_type set to Edit"));
});

test("one edit sent at the top level is wrapped in a list", () => {
  const repair = repairToolArgs("multi_edit", {
    script_path: "ServerScriptService/Main",
    old_string: "print(1)",
    new_string: "print(2)",
  });
  assert.deepEqual(repair.args.edits, [{ old_string: "print(1)", new_string: "print(2)" }]);
  assert.equal(repair.args.old_string, undefined);
});

test("the two script searches keep their own argument names", () => {
  assert.equal(repairToolArgs("script_search", { query: "Coins" }).args.keywords, "Coins");
  assert.equal(repairToolArgs("script_grep", { keywords: "Coins" }).args.query, "Coins");
  assert.equal(repairToolArgs("script_grep", { pattern: "Coins" }).args.query, "Coins");
});

test("script_read fills the full-file flag and accepts a plain path", () => {
  const repair = repairToolArgs("script_read", { path: "StarterPlayer/StarterPlayerScripts/Hud" });
  assert.equal(repair.args.target_file, "StarterPlayer/StarterPlayerScripts/Hud");
  assert.equal(repair.args.should_read_entire_file, true);
});

test("an explicit partial read keeps its flag", () => {
  const repair = repairToolArgs("script_read", { target_file: "A", should_read_entire_file: false });
  assert.equal(repair.args.should_read_entire_file, false);
});

test("inspect_instance accepts the instance path under another name", () => {
  const repair = repairToolArgs("inspect_instance", { instance: "Workspace.Spawn" });
  assert.equal(repair.args.path, "Workspace.Spawn");
});

test("play mode accepts a boolean or a start/stop action", () => {
  assert.equal(repairToolArgs("start_stop_play", { start: true }).args.is_start, true);
  assert.equal(repairToolArgs("start_stop_play", { action: "stop" }).args.is_start, false);
});

test("load_skill accepts skill_name and an arguments object sent as text", () => {
  const repair = repairToolArgs("load_skill", { skill_name: "get_studio_state", arguments: "{\"path\":\"Workspace\"}" });
  assert.equal(repair.args.name, "get_studio_state");
  assert.deepEqual(repair.args.arguments, { path: "Workspace" });
});

test("ask_user accepts a question alias and a list written as one string", () => {
  const repair = repairToolArgs("ask_user", { prompt: "Which style?", options: "Clean, Bold" });
  assert.equal(repair.args.question, "Which style?");
  assert.deepEqual(repair.args.options, ["Clean", "Bold"]);
});

test("a fence is removed but surrounding text is kept", () => {
  assert.equal(stripCodeFence("```lua\nprint(1)\n```"), "print(1)");
  assert.equal(stripCodeFence("print(1)\nprint(2)"), "print(1)\nprint(2)");
});

test("code sent as a list of lines is joined into one script string", () => {
  const exec = repairToolArgs("execute_luau", { code: ["local x = 1", "print(x)"] });
  assert.equal(exec.args.code, "local x = 1\nprint(x)");
  assert.ok(exec.notes.includes("code was joined from a list of lines"));

  const edit = repairToolArgs("multi_edit", {
    file_path: "ServerScriptService/Main",
    edits: [{ old_string: "", new_string: ["local x = 1", "print(x)"] }],
  });
  assert.equal(edit.args.edits[0].new_string, "local x = 1\nprint(x)");
  assert.ok(edit.notes.includes("new_string was joined from a list of lines"));

  const topLevel = repairToolArgs("multi_edit", {
    path: "A",
    old_string: ["a"],
    new_string: ["local a = 2", "print(a)"],
  });
  assert.equal(topLevel.args.edits[0].new_string, "local a = 2\nprint(a)");
});
