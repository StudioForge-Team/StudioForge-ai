const test = require("node:test");
const assert = require("node:assert/strict");

const { preflightLuau, preflightStudioWrite } = require("../dist-electron/luauPreflight.js");

test("deprecated globals become task calls, and strings and comments are untouched", () => {
  const code = [
    "local part = Instance.new(\"Part\")",
    "wait(1)",
    "spawn(function() end)",
    "delay(2, fn)",
    "print(\"wait(99) and spawn(1)\")",
    "-- wait(5) in a comment",
  ].join("\n");
  const result = preflightLuau(code, "Edit");
  assert.match(result.code, /task\.wait\(1\)/);
  assert.match(result.code, /task\.spawn\(function\(\) end\)/);
  assert.match(result.code, /task\.delay\(2, fn\)/);
  assert.match(result.code, /print\("wait\(99\) and spawn\(1\)"\)/);
  assert.match(result.code, /-- wait\(5\) in a comment/);
  assert.equal(result.errors.length, 0);
  assert.equal(result.fixes.length, 3);
});

test("task.wait and a user-defined wait are not touched", () => {
  const code = "task.wait(1)\nlocal function wait(seconds) return seconds end\nobj.wait(2)";
  const result = preflightLuau(code, "Edit");
  assert.equal(result.code, code);
  assert.deepEqual(result.fixes, []);
});

test("workspace and the old lowercase connect are corrected", () => {
  const result = preflightLuau("local p = game.Workspace.Part\np.Touched:connect(function() end)", "Edit");
  assert.match(result.code, /local p = workspace\.Part/);
  assert.match(result.code, /p\.Touched:Connect\(function\(\) end\)/);
  assert.deepEqual(result.fixes, ["game.Workspace changed to workspace", ":connect() changed to :Connect()"]);
});

test("a CFrame assigned to Position is wrapped instead of failing in Studio", () => {
  const result = preflightLuau("part.Position = CFrame.new(1, 2, 3)", "Edit");
  assert.equal(result.code, "part.Position = (CFrame.new(1, 2, 3)).Position");
  assert.equal(result.errors.length, 0);
});

test("a trailing comment is never pulled inside the Position wrapper", () => {
  const result = preflightLuau("part.Position = CFrame.new(1, 2, 3) -- move it", "Edit");
  assert.equal(result.code, "part.Position = (CFrame.new(1, 2, 3)).Position -- move it");
  assert.equal(result.errors.length, 0);
});

test("valid Luau type annotations are accepted, not treated as syntax errors", () => {
  const code = [
    "local Players = game:GetService(\"Players\")",
    "local function coins(player: Player): number",
    "    local total: number = 0",
    "    total += 10",
    "    return total",
    "end",
    "Players.PlayerAdded:Connect(function(player: Player)",
    "    print(coins(player))",
    "end)",
  ].join("\n");
  assert.deepEqual(preflightLuau(code, "Server").errors, []);
});

test("the bundled Luau parser is installed and accepts a typed script", () => {
  const { parse } = require("luau-parser");
  assert.doesNotThrow(() => parse("local function add(a: number, b: number): number return a + b end"));
});

test("the real Luau parser catches an incomplete expression the block checks miss", () => {
  const result = preflightLuau("local x = 1 +", "Edit");
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /Luau syntax error/);
});

test("a \\z string that spans lines is not reported as unterminated", () => {
  const code = "local s = \"line one \\z\n    line two\"\nprint(s)";
  assert.deepEqual(preflightLuau(code, "Edit").errors, []);
});

test("a script that declares its own wait keeps that function", () => {
  const code = "local wait = function(seconds) return seconds end\nwait(1)";
  const result = preflightLuau(code, "Edit");
  assert.equal(result.code, code);
  assert.deepEqual(result.fixes, []);
});

test("a single equals in an if or while condition becomes a comparison", () => {
  const code = "if coins = 5 then\n\tprint(\"low\")\nelseif coins == 10 then\n\tprint(\"ten\")\nend\nwhile x = 1 do end\nfor i = 1, 3 do end";
  const result = preflightLuau(code, "Edit");
  assert.match(result.code, /if coins == 5 then/);
  assert.match(result.code, /elseif coins == 10 then/);
  assert.match(result.code, /while x == 1 do/);
  assert.match(result.code, /for i = 1, 3 do/);
  assert.equal(result.errors.length, 0);
});

test("an unclosed bracket at the end of a script is closed and verified", () => {
  const result = preflightLuau("local t = {\n\t1,\n\t2", "Edit");
  assert.equal(result.errors.length, 0);
  assert.equal(result.code, "local t = {\n\t1,\n\t2}");
  assert.ok(result.fixes.some((fix) => /missing "\}" added/.test(fix)));

  const mismatched = preflightLuau("local t = { 1, 2 )", "Edit");
  assert.equal(mismatched.errors.length, 1);
  assert.match(mismatched.errors[0], /has no matching/);
});

test("valid nested blocks without else are counted exactly", () => {
  const code = [
    "local function f(n)",
    "\tif n > 0 then",
    "\t\tfor i = 1, n do",
    "\t\t\twhile i < 2 do",
    "\t\t\t\trepeat",
    "\t\t\t\t\ti += 1",
    "\t\t\t\tuntil i >= 2",
    "\t\t\tend",
    "\t\tend",
    "\tend",
    "end",
    "print(f(2))",
  ].join("\n");
  assert.deepEqual(preflightLuau(code, "Server").errors, []);
});

test("valid nested blocks and Luau if-expressions are not refused", () => {
  const code = [
    "local function f(n, flag)",
    "\tif n > 0 then",
    "\t\tfor i = 1, n do",
    "\t\t\twhile i < 2 do",
    "\t\t\t\trepeat",
    "\t\t\t\t\ti += 1",
    "\t\t\t\tuntil i >= 2",
    "\t\t\tend",
    "\t\tend",
    "\telseif n == 0 then",
    "\t\tdo print(0) end",
    "\telse",
    "\t\tprint(-n)",
    "\tend",
    "\tlocal label = if flag then if n > 0 then \"up\" else \"down\" else \"none\"",
    "\tlocal picked = (if flag then 1 else 2)",
    "\treturn if label == \"up\" then 1 else 0",
    "end",
    "print(f(2, true))",
  ].join("\n");
  assert.deepEqual(preflightLuau(code, "Server").errors, []);
});

test("an if-expression that starts on the next line is not a block", () => {
  const code = "local x =\n\tif a then 1 else 2\nprint(x)";
  assert.deepEqual(preflightLuau(code, "Edit").errors, []);
});

test("a statement if after a value on the previous line is balanced", () => {
  const code = "local n = 1\nif n > 0 then\n\tprint(n)\nend";
  assert.deepEqual(preflightLuau(code, "Edit").errors, []);
});

test("a missing end is refused with the open block line", () => {
  const code = "local function giveCoins(player, amount)\n\tif amount > 0 then\n\t\tplayer.Coins.Value += amount\nend";
  const result = preflightLuau(code, "Server");
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /Line 1/);
  assert.match(result.errors[0], /missing "end"/);
});

test("a missing close before an end is repaired, and the missing block end is still refused", () => {
  const code = [
    "local function connect(part)",
    "    if part:IsA(\"BasePart\") then",
    "        part.Touched:Connect(function(hit)",
    "            print(hit)",
    "    end",
    "end",
    "print(\"top\")",
  ].join("\n");
  const result = preflightLuau(code, "Server");
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /Line 1/);
  assert.match(result.errors[0], /missing "end"/);
  assert.ok(result.fixes.some((fix) => /missing "\)" added at the end of line 5/.test(fix)));
  assert.match(result.code, /    end\)\nend\nprint\("top"\)/);
});

test("a stray end is removed, while a bad until and an until without repeat are refused", () => {
  const stray = preflightLuau("print(1)\nend", "Edit");
  assert.equal(stray.errors.length, 0);
  assert.equal(stray.code, "print(1)\n");
  assert.ok(stray.fixes.some((fix) => /stray "end" on line 2 removed/.test(fix)));
  assert.match(preflightLuau("repeat\nprint(1)\nend", "Edit").errors[0], /Use "until"/);
  assert.match(preflightLuau("print(1)\nuntil true", "Edit").errors[0], /no matching "repeat"/);
});

test("an unterminated string is refused before anything runs", () => {
  const result = preflightLuau("print(\"hello)", "Edit");
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /string that starts on line 1/);
  assert.match(result.errors[0], /closing quote/);
});

test("LocalPlayer is refused in server and edit code and allowed on the client", () => {
  const code = "local player = game.Players.LocalPlayer";
  assert.equal(preflightLuau(code, "Server").errors.length, 1);
  assert.equal(preflightLuau(code, "Edit").errors.length, 1);
  assert.equal(preflightLuau(code, "Client").errors.length, 0);
  assert.equal(preflightLuau(code, "LocalScript").errors.length, 0);
  assert.match(preflightLuau(code, "Server").errors[0], /RemoteEvent/);
});

test("GetService(\"Players\").LocalPlayer is refused on the server too", () => {
  const code = "local plr = game:GetService(\"Players\").LocalPlayer";
  assert.equal(preflightLuau(code, "Edit").errors.length, 1);
  assert.equal(preflightLuau(code, "Server").errors.length, 1);
  assert.equal(preflightLuau(code, "Client").errors.length, 0);
});

test("a DataStore call is refused in a LocalScript and allowed on the server", () => {
  const code = "local store = game:GetService(\"DataStoreService\"):GetDataStore(\"Saves\")";
  assert.equal(preflightLuau(code, "Client").errors.length, 1);
  assert.match(preflightLuau(code, "Client").errors[0], /server Script/);
  assert.equal(preflightLuau(code, "Server").errors.length, 0);
});

test("the same words in comments or strings cannot trigger a context error", () => {
  const code = "-- LocalPlayer is fine in a LocalScript\nprint(\"Players.LocalPlayer\")";
  assert.deepEqual(preflightLuau(code, "Server").errors, []);
});

test("a local field named LocalPlayer is not the Players singleton", () => {
  const code = "local state = { LocalPlayer = true }\nprint(state.LocalPlayer)";
  assert.deepEqual(preflightLuau(code, "Server").errors, []);
});

test("execute_luau is repaired and a server-only mistake is refused", () => {
  const repaired = preflightStudioWrite("execute_luau", { code: "wait(2)", datamodel_type: "Edit" });
  assert.equal(repaired.args.code, "task.wait(2)");
  assert.equal(repaired.errors.length, 0);

  const refused = preflightStudioWrite("execute_luau", {
    code: "local p = game.Players.LocalPlayer",
    datamodel_type: "Edit",
  });
  assert.equal(refused.errors.length, 1);
});

test("a new script with no class name is not assumed to be server code", () => {
  const shared = preflightStudioWrite("multi_edit", {
    file_path: "ReplicatedStorage/Shared/Input",
    edits: [{ old_string: "", new_string: "local p = game.Players.LocalPlayer" }],
  });
  assert.equal(shared.errors.length, 0);

  const server = preflightStudioWrite("multi_edit", {
    file_path: "ServerScriptService/Input",
    edits: [{ old_string: "", new_string: "local p = game.Players.LocalPlayer" }],
  });
  assert.equal(server.errors.length, 1);
});

test("a statement if/else does not hide a missing function end", () => {
  const code = [
    "local function f()",
    "    if true then",
    "        print(1)",
    "    else",
    "        print(2)",
    "    end",
  ].join("\n");
  const result = preflightLuau(code, "Server");
  assert.equal(result.errors.length, 0);
  assert.match(result.code, /\nend$/);
  assert.ok(result.fixes.some((fix) => /missing final "end"/.test(fix)));

  const balanced = [
    "local function f()",
    "    if true then print(1) else print(2) end",
    "end",
  ].join("\n");
  assert.deepEqual(preflightLuau(balanced, "Server").errors, []);
});

test("a partial edit cannot add server-illegal code", () => {
  const localPlayer = preflightStudioWrite("multi_edit", {
    file_path: "ServerScriptService/Main",
    className: "Script",
    edits: [{ old_string: "print(\"old\")", new_string: "local p = game.Players.LocalPlayer\nprint(p.Name)" }],
  });
  assert.equal(localPlayer.errors.length, 1);
  assert.match(localPlayer.errors[0], /LocalPlayer/);

  const dataStore = preflightStudioWrite("multi_edit", {
    file_path: "StarterPlayer/StarterPlayerScripts/Save",
    className: "LocalScript",
    edits: [{ old_string: "local store = nil", new_string: "local store = game:GetService(\"DataStoreService\"):GetDataStore(\"Saves\")" }],
  });
  assert.equal(dataStore.errors.length, 1);
  assert.match(dataStore.errors[0], /server Script/);
});

test("a Script whose RunContext is Client is checked as client code", () => {
  const check = preflightStudioWrite("multi_edit", {
    file_path: "game.Workspace.Effect",
    className: "Script",
    runContext: "Client",
    edits: [{ old_string: "", new_string: "local player = game:GetService(\"Players\").LocalPlayer\nprint(player.Name)" }],
  });
  assert.deepEqual(check.errors, []);
});

test("a Script in a client container is checked as client code", () => {
  const client = preflightStudioWrite("multi_edit", {
    file_path: "game.StarterPlayer.StarterPlayerScripts.Preview",
    className: "Script",
    edits: [{ old_string: "", new_string: "local p = game.Players.LocalPlayer" }],
  });
  assert.equal(client.errors.length, 0);

  const server = preflightStudioWrite("multi_edit", {
    file_path: "game.ServerScriptService.Preview",
    className: "Script",
    edits: [{ old_string: "", new_string: "local p = game.Players.LocalPlayer" }],
  });
  assert.equal(server.errors.length, 1);
});

test("common weak-model Luau mistakes are repaired", () => {
  const code = [
    "local ReplicatedStorage = game:getService(\"Replicatedstorage\")",
    "local DataStoreService = game:GetService(\"DataStoreService\")",
    "local store = DataStoreService:getDataStore(\"Saves\")",
    "local value = null",
    "if value != nil && true then",
    "    local part = workspace:findFirstChild(\"Part\")",
    "    if part then part:destroy() end",
    "end",
    "local params = RaycastParams.new()",
    "params.FilterType = Enum.RaycastFilterType.Blacklist",
  ].join("\n");
  const result = preflightLuau(code, "Server");
  assert.match(result.code, /GetService\("ReplicatedStorage"\)/);
  assert.match(result.code, /:GetDataStore\(/);
  assert.match(result.code, /local value = nil/);
  assert.match(result.code, /if value ~= nil and true then/);
  assert.match(result.code, /workspace:FindFirstChild\("Part"\)/);
  assert.match(result.code, /part:Destroy\(\)/);
  assert.match(result.code, /Enum\.RaycastFilterType\.Exclude/);
  assert.equal(result.errors.length, 0);
  assert.ok(result.fixes.some((fix) => /Replicatedstorage/.test(fix)));
  assert.ok(result.fixes.some((fix) => /!= changed to ~=/.test(fix)));
  assert.ok(result.fixes.some((fix) => /null changed to nil/.test(fix)));
});

test("a closing paren placed after the next end is moved to the function end", () => {
  const code = [
    "local function connect(part)",
    "    if part then",
    "        part.Touched:Connect(function(hit)",
    "            print(hit)",
    "        end",
    "    end)",
    "end",
  ].join("\n");
  const result = preflightLuau(code, "Server");
  assert.equal(result.errors.length, 0);
  assert.match(result.code, /        end\)\n    end\nend$/);
  assert.ok(result.fixes.some((fix) => /moved "\)" from line 6/.test(fix)));
});

test("parser-guided repairs fix common weak-model syntax shapes", () => {
  const cases = [
    ["local x = = 5", /local x = 5/, /stray "="/],
    ["for i = = 1, 10 do end", /for i = 1, 10 do end/, /stray "="/],
    ["local x 5", /local x = 5/, /missing "="/],
    ["local x = 5 5", /local x = 5\s*$/, /extra "5"/],
    ["local x = foo(1 2)", /foo\(1 , 2\)/, /missing ","/],
    ["local x = foo(1, 2))", /foo\(1, 2\)/, /extra "\)"/],
    ["local function f(a b) end", /function f\(a , b\) end/, /missing ","/],
    ["for i = 1, 10 print(i) end", /for i = 1, 10 do print\(i\) end/, /missing "do"/],
    ["for i, v pairs(t) do end", /for i, v in pairs\(t\) do end/, /missing "in"/],
    ["local x = {a = 1 b = 2}", /\{a = 1 , b = 2\}/, /missing ","/],
    ["local x = foo(, 1)", /foo\( 1\)/, /stray ","/],
    ["local function f(= 1) end", /local function f\(\) end/, /default value removed/],
    ["local x = 5 end", /local x = 5\s*$/, /stray "end"/],
  ];
  for (const [input, code, fix] of cases) {
    const result = preflightLuau(input, "Edit");
    assert.equal(result.errors.length, 0, `${input}: ${result.errors.join("; ")}`);
    assert.match(result.code, code, input);
    assert.ok(result.fixes.some((item) => fix.test(item)), `${input}: ${result.fixes.join("; ")}`);
  }
});

test("an elseif condition with one equals becomes a comparison", () => {
  const result = preflightLuau("if a == 1 then\n    print(1)\nelseif b = 2 then\n    print(2)\nend", "Edit");
  assert.match(result.code, /elseif b == 2 then/);
  assert.equal(result.errors.length, 0);
});

test("a four-argument UDim2.fromOffset becomes UDim2.new", () => {
  const result = preflightLuau("local hint = Instance.new(\"TextLabel\")\nhint.Size = UDim2.fromOffset(0.6, 0, 0, 32)", "Edit");
  assert.match(result.code, /UDim2\.new\(0\.6, 0, 0, 32\)/);
  assert.equal(result.errors.length, 0);
  assert.ok(result.fixes.some((fix) => /UDim2\.fromOffset with 4 arguments/.test(fix)));
  const two = preflightLuau("local a = UDim2.fromOffset(100, 40)", "Edit");
  assert.equal(two.code, "local a = UDim2.fromOffset(100, 40)");
  assert.deepEqual(two.fixes, []);
});

test("a declared null name and strings or comments are not changed", () => {
  for (const source of [
    "local null = 1\nprint(null)",
    "local a, null = 1, 2\nprint(null)",
    "for null in pairs({}) do print(null) end",
    "local function f(null) return null end",
  ]) {
    const declared = preflightLuau(source, "Edit");
    assert.equal(declared.code, source, source);
    assert.deepEqual(declared.fixes, [], source);
  }
  const text = "-- game:GetService(\"Replicatedstorage\") and x != y\nprint(\"game:GetService('Replicatedstorage') != null\")";
  const result = preflightLuau(text, "Edit");
  assert.equal(result.code, text);
  assert.deepEqual(result.fixes, []);
});

test("method case repair skips user method definitions and type annotations", () => {
  const source = "local obj = {}\nfunction obj:destroy() end\nlocal x: clone = nil\nobj:destroy()";
  const result = preflightLuau(source, "Edit");
  assert.equal(result.code, "local obj = {}\nfunction obj:destroy() end\nlocal x: clone = nil\nobj:Destroy()");
  assert.deepEqual(result.fixes, [":destroy() changed to :Destroy()"]);
});

test("a complete new script is checked, while a partial replacement only gets repairs", () => {
  const full = preflightStudioWrite("multi_edit", {
    file_path: "ServerScriptService/Main",
    className: "Script",
    edits: [{ old_string: "", new_string: "local p = game.Players.LocalPlayer" }],
  });
  assert.equal(full.errors.length, 1);

  const partial = preflightStudioWrite("multi_edit", {
    file_path: "ServerScriptService/Main",
    className: "Script",
    edits: [{ old_string: "old line", new_string: "wait(1)" }],
  });
  assert.equal(partial.errors.length, 0);
  assert.equal(partial.args.edits[0].new_string, "task.wait(1)");
  assert.deepEqual(partial.fixes, ["wait() changed to task.wait()"]);

  for (const fragment of [
    "    if x > 0 then\n        print(x)",
    "    local x = foo(1",
    "    local t = {\n        1,",
    "    print(1))",
  ]) {
    const result = preflightStudioWrite("multi_edit", {
      file_path: "ServerScriptService/Main",
      className: "Script",
      edits: [{ old_string: "old line", new_string: fragment }],
    });
    assert.equal(result.errors.length, 0, fragment);
    assert.equal(result.args.edits[0].new_string, fragment, `fragment changed: ${fragment}`);
    assert.deepEqual(result.fixes, [], fragment);
  }
});
