const test = require("node:test");
const assert = require("node:assert/strict");

const { reviewRobloxWrite, reviewStudioWrite } = require("../dist-electron/robloxReview.js");

function script(code, className = "Script", context) {
  return reviewRobloxWrite("multi_edit", {
    file_path: className === "LocalScript" ? "game.StarterPlayer.StarterPlayerScripts.Main" : "game.ServerScriptService.Main",
    className,
    edits: [{ old_string: "", new_string: code }],
  }, context ?? (className === "LocalScript" ? "Client" : "Server"));
}

test("a server Script cannot call FireServer and a LocalScript cannot run OnServerEvent", () => {
  const server = script("buy:FireServer()", "Script");
  assert.equal(server.errors.length, 1);
  assert.match(server.errors[0], /FireServer.*LocalScript/);

  const client = script("buy.OnServerEvent:Connect(function(player) end)", "LocalScript");
  assert.equal(client.errors.length, 1);
  assert.match(client.errors[0], /OnServerEvent.*server Script/);

  const clientSend = script("buy:FireClient(player)", "LocalScript");
  assert.equal(clientSend.errors.length, 1);
  assert.match(clientSend.errors[0], /server-only/);

  const bind = script("game:BindToClose(function() end)", "LocalScript");
  assert.equal(bind.errors.length, 1);
  assert.match(bind.errors[0], /BindToClose/);
});

test("a command block cannot bypass the side checks", () => {
  const server = reviewStudioWrite("execute_luau", { code: "buy:FireServer()", datamodel_type: "Server" });
  assert.equal(server.errors.length, 1);
  assert.match(server.errors[0], /FireServer/);

  const client = reviewStudioWrite("execute_luau", { code: "buy.OnServerEvent:Connect(function(player) end)", datamodel_type: "Client" });
  assert.equal(client.errors.length, 1);
  assert.match(client.errors[0], /OnServerEvent/);
});

test("a Script with RunContext Client cannot run a server-only handler", () => {
  const review = reviewStudioWrite("multi_edit", {
    file_path: "game.Workspace.Effect",
    className: "Script",
    runContext: "Client",
    edits: [{ old_string: "", new_string: "remote.OnServerEvent:Connect(function() end)" }],
  });
  assert.ok(review.errors.some((error) => /OnServerEvent/.test(error)));
});

test("the matching side and a shared ModuleScript are not refused", () => {
  assert.deepEqual(script("buy.OnServerEvent:Connect(function(player) end)", "Script").errors, []);
  assert.deepEqual(script("buy:FireServer()", "LocalScript").errors, []);
  assert.deepEqual(script("buy.OnServerEvent:Connect(function(player) end)", "ModuleScript", "ModuleScript").errors, []);
});

test("unprotected DataStore work and a missing BindToClose save are warnings", () => {
  const raw = script([
    "local store = game:GetService(\"DataStoreService\"):GetDataStore(\"Saves\")",
    "store:SetAsync(\"k\", 1)",
  ].join("\n"));
  assert.equal(raw.errors.length, 0);
  assert.ok(raw.warnings.some((warning) => /pcall/.test(warning)));

  const safe = script([
    "local store = game:GetService(\"DataStoreService\"):GetDataStore(\"Saves\")",
    "pcall(function() store:SetAsync(\"k\", 1) end)",
  ].join("\n"));
  assert.ok(!safe.warnings.some((warning) => /pcall/.test(warning)));

  const leaveOnly = script([
    "local store = game:GetService(\"DataStoreService\"):GetDataStore(\"Saves\")",
    "Players.PlayerRemoving:Connect(function(player)",
    "    pcall(function() store:SetAsync(\"k\", 1) end)",
    "end)",
  ].join("\n"));
  assert.ok(leaveOnly.warnings.some((warning) => /BindToClose/.test(warning)));
});

test("a client-supplied amount used to change coins is refused", () => {
  const result = script([
    "buy.OnServerEvent:Connect(function(player, amount)",
    "    local coins = player.leaderstats.Coins",
    "    coins.Value = coins.Value + amount",
    "end)",
  ].join("\n"));
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /client-supplied amount/);

  const derived = script([
    "local PRICES = { Sword = 50 }",
    "buy.OnServerEvent:Connect(function(player, itemName)",
    "    local price = PRICES[itemName]",
    "    coins.Value = coins.Value - price",
    "end)",
  ].join("\n"));
  assert.ok(!derived.warnings.some((warning) => /client-supplied/.test(warning)));

  const compound = script([
    "buy.OnServerEvent:Connect(function(player, amount)",
    "    coins.Value += amount",
    "end)",
  ].join("\n"));
  assert.ok(compound.errors.some((error) => /client-supplied amount/.test(error)));

  const direct = script("buy.OnServerEvent:Connect(function(player, amount)\n    coins.Value = amount\nend)");
  assert.ok(direct.errors.some((error) => /client-supplied amount/.test(error)));

  const invoke = script([
    "buy.OnServerInvoke = function(player, amount)",
    "    coins.Value = coins.Value + amount",
    "end",
  ].join("\n"));
  assert.ok(invoke.errors.some((error) => /client-supplied amount/.test(error)));

  const clamped = script([
    "buy.OnServerEvent:Connect(function(player, amount)",
    "    coins.Value = coins.Value + math.clamp(amount, 1, 10)",
    "end)",
  ].join("\n"));
  assert.deepEqual(clamped.errors, []);
  assert.ok(!clamped.warnings.some((warning) => /client-supplied/.test(warning)));
});

test("a runtime GUI must be parented to PlayerGui, not StarterPlayer", () => {
  const review = script(
    "local button = Instance.new(\"TextButton\")\nbutton.Parent = game.StarterPlayer.StarterPlayerScripts",
    "LocalScript",
  );
  assert.ok(review.warnings.some((warning) => /PlayerGui/.test(warning)));
});

test("a touched grant needs a cooldown, and a button needs Activated", () => {
  const touch = script([
    "coin.Touched:Connect(function(hit)",
    "    coins.Value = coins.Value + 10",
    "end)",
  ].join("\n"));
  assert.ok(touch.warnings.some((warning) => /per-player debounce/.test(warning)));

  const cooled = script([
    "local cooldown = {}",
    "coin.Touched:Connect(function(hit)",
    "    coins.Value = coins.Value + 10",
    "end)",
  ].join("\n"));
  assert.ok(!cooled.warnings.some((warning) => /per-player debounce/.test(warning)));

  const button = script([
    "local button = Instance.new(\"TextButton\")",
    "button.MouseButton1Click:Connect(function() end)",
  ].join("\n"), "LocalScript");
  assert.ok(button.warnings.some((warning) => /Activated/.test(warning)));

  const activated = script([
    "local button = Instance.new(\"TextButton\")",
    "button.Activated:Connect(function() end)",
  ].join("\n"), "LocalScript");
  assert.ok(!activated.warnings.some((warning) => /Activated/.test(warning)));
});

test("an infinite loop without a yield, a client leaderstats and a client remote are warnings", () => {
  const loop = script("while true do print(1) end");
  assert.ok(loop.warnings.some((warning) => /no yield/.test(warning)));
  const yielding = script("while true do task.wait(1) end");
  assert.ok(!yielding.warnings.some((warning) => /no yield/.test(warning)));

  const clientBoard = script("local stats = Instance.new(\"Folder\")\nstats.Name = \"leaderstats\"\nstats.Parent = player", "LocalScript");
  assert.ok(clientBoard.warnings.some((warning) => /^Line 2:.*leaderstats/.test(warning)));

  const clientRemote = script("local buy = Instance.new(\"RemoteEvent\")\nbuy.Parent = script", "LocalScript");
  assert.ok(clientRemote.warnings.some((warning) => /RemoteEvent/.test(warning)));
});

test("a clean server and client pair produce no review comments", () => {
  const server = script([
    "local Players = game:GetService(\"Players\")",
    "local remotes = game:GetService(\"ReplicatedStorage\"):WaitForChild(\"Remotes\")",
    "remotes.Attack.OnServerEvent:Connect(function(player)",
    "    local character = player.Character",
    "    if not character then return end",
    "end)",
  ].join("\n"));
  assert.deepEqual(server.errors, []);
  assert.deepEqual(server.warnings, []);

  const client = script([
    "local Players = game:GetService(\"Players\")",
    "local remotes = game:GetService(\"ReplicatedStorage\"):WaitForChild(\"Remotes\")",
    "remotes.Attack:FireServer()",
    "local button = Instance.new(\"TextButton\")",
    "button.Activated:Connect(function() end)",
  ].join("\n"), "LocalScript");
  assert.deepEqual(client.errors, []);
  assert.deepEqual(client.warnings, []);
});

test("a raw write gets its context from the class name, not from the model", () => {
  const client = reviewStudioWrite("multi_edit", {
    file_path: "game.StarterPlayer.StarterPlayerScripts.Main",
    className: "LocalScript",
    edits: [{ old_string: "", new_string: "buy.OnServerEvent:Connect(function(player) end)" }],
  });
  assert.equal(client.errors.length, 1);
});
