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

  const clientInvoke = script("buy:InvokeClient(player)", "LocalScript");
  assert.equal(clientInvoke.errors.length, 1);
  assert.match(clientInvoke.errors[0], /server-only/);

  const serverClientEvent = script("buy.OnClientEvent:Connect(function() end)", "Script");
  assert.equal(serverClientEvent.errors.length, 1);
  assert.match(serverClientEvent.errors[0], /OnClientEvent.*LocalScript/);

  const serverClientInvoke = script("buy.OnClientInvoke = function() end", "Script");
  assert.equal(serverClientInvoke.errors.length, 1);
  assert.match(serverClientInvoke.errors[0], /OnClientInvoke.*LocalScript/);

  const serverCompare = script("if buy.OnClientInvoke == nil then print(\"none\") end", "Script");
  assert.deepEqual(serverCompare.errors, [], "a comparison is not an assignment");
  const clientCompare = script("if buy.OnServerInvoke == nil then print(\"none\") end", "LocalScript");
  assert.deepEqual(clientCompare.errors, [], "a comparison is not an assignment");

  const removed = script("player.Removed:Connect(function() end)", "Script");
  assert.ok(removed.errors.some((error) => /no Removed event/.test(error)), removed.errors.join("\n"));
  const targetRemoved = script("target.Removed:Connect(function() end)", "Script");
  assert.ok(targetRemoved.errors.some((error) => /no Removed event/.test(error)), targetRemoved.errors.join("\n"));
  const properRemoval = script("local Players = game:GetService(\"Players\")\nPlayers.PlayerRemoving:Connect(function(player) end)", "Script");
  assert.deepEqual(properRemoval.errors, []);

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

test("health and value comparisons are reads, not writes", () => {
  const client = script([
    "local humanoid = character:FindFirstChildOfClass(\"Humanoid\")",
    "if humanoid.Health == 0 then print(\"down\") end",
  ].join("\n"), "LocalScript");
  assert.ok(!client.warnings.some((warning) => /cannot change the real health/.test(warning)));

  const server = script([
    "buy.OnServerEvent:Connect(function(player, amount)",
    "    if coins.Value == amount then return end",
    "    coins.Value = coins.Value + 10",
    "end)",
  ].join("\n"));
  assert.ok(!server.errors.some((error) => /client-supplied amount/.test(error)));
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
  const clientRemoteFunction = script("local buy = Instance.new(\"RemoteFunction\")\nbuy.Parent = script", "LocalScript");
  assert.ok(clientRemoteFunction.warnings.some((warning) => /RemoteEvent or RemoteFunction/.test(warning)));
  const commentedRemote = script("-- local buy = Instance.new(\"RemoteFunction\")\nprint(\"ok\")", "LocalScript");
  assert.ok(!commentedRemote.warnings.some((warning) => /RemoteEvent or RemoteFunction/.test(warning)), "a comment is not a created remote");
});

test("setting an end flag before calling a guarded next-round function is a logic warning", () => {
  const make = (reset) => script([
    "local roundEnded = false",
    "local function startNext()",
    "    if roundEnded then return end",
    "    print(\"next round\")",
    "end",
    "function endRound()",
    "    roundEnded = true",
    ...(reset ? ["    roundEnded = false"] : []),
    "    startNext()",
    "end",
    "endRound()",
  ].join("\n"));
  const bug = make(false);
  assert.equal(bug.errors.length, 0);
  assert.ok(bug.warnings.some((warning) => /sets roundEnded = true and then calls startNext/.test(warning)), bug.warnings.join("\n"));
  const fixed = make(true);
  assert.ok(!fixed.warnings.some((warning) => /sets roundEnded = true and then calls startNext/.test(warning)));
  const unrelated = script([
    "local paused = false",
    "local function cleanup()",
    "    if paused then return end",
    "    print(\"cleaned\")",
    "end",
    "function stop()",
    "    paused = true",
    "    cleanup()",
    "end",
    "stop()",
  ].join("\n"));
  assert.ok(!unrelated.warnings.some((warning) => /paused = true and then calls cleanup/.test(warning)), "a deliberately guarded cleanup call is not a next-round start");

  const oop = (reset) => script([
    "local RoundManager = {}",
    "RoundManager.__index = RoundManager",
    "function RoundManager.new()",
    "    return setmetatable({ roundEnded = false }, RoundManager)",
    "end",
    "function RoundManager:_startNextRound()",
    "    if self.roundEnded then return end",
    "    print(\"next round\")",
    "end",
    "function RoundManager:endRound()",
    "    self.roundEnded = true",
    ...(reset ? ["    self.roundEnded = false"] : []),
    "    self:_startNextRound()",
    "end",
    "return RoundManager",
  ].join("\n"));
  const oopBug = oop(false);
  assert.equal(oopBug.errors.length, 0);
  assert.ok(
    oopBug.warnings.some((warning) => /sets self\.roundEnded = true and then calls _startNextRound/.test(warning)),
    oopBug.warnings.join("\n"),
  );
  const oopFixed = oop(true);
  assert.ok(!oopFixed.warnings.some((warning) => /_startNextRound/.test(warning)));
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

test("a bare call to a helper that is never defined stops the script", () => {
  const missing = script([
    "local function refresh()",
    "    updateLabel()",
    "end",
    "refresh()",
  ].join("\n"));
  assert.equal(missing.errors.length, 1);
  assert.match(missing.errors[0], /updateLabel is called here but is never defined/);

  const command = reviewStudioWrite("execute_luau", { code: "savePlayer(player)", datamodel_type: "Edit" });
  assert.equal(command.errors.length, 1);
  assert.match(command.errors[0], /savePlayer.*never defined/);

  const fragment = reviewRobloxWrite("multi_edit", {
    file_path: "game.ServerScriptService.Main",
    className: "Script",
    edits: [{ old_string: "old line", new_string: "updateLabel()" }],
  }, "Server");
  assert.equal(fragment.errors.length, 0, "a partial edit may call a helper defined elsewhere in the file");
});

test("helper definitions, parameters, loop variables and Roblox globals are not flagged", () => {
  const code = [
    "local Players = game:GetService(\"Players\")",
    "local function ensureStats(player)",
    "    return player:FindFirstChild(\"leaderstats\")",
    "end",
    "local function grant(player, amount: number)",
    "    local stats = ensureStats(player)",
    "    if stats then",
    "        print(tostring(amount), typeof(stats), math.max(0, amount))",
    "        task.wait(0.1)",
    "    end",
    "end",
    "function globalHelper(value: (number) -> string)",
    "    return value(1)",
    "end",
    "laterHelper = function() end",
    "for index, callback in ipairs({ grant, globalHelper }) do",
    "    callback(Players, index)",
    "end",
    "local object = { run = function(self) return self end }",
    "object.run(object)",
    "laterHelper()",
    "function declaredLater() end",
    "declaredLater()",
  ].join("\n");
  assert.deepEqual(script(code).errors, []);

  const dynamic = script("local loader = loadstring(\"return function() end\")\nlocal helper = getfenv().helper\nhelper()");
  assert.deepEqual(dynamic.errors, [], "dynamic environments can define helpers at runtime");
});

test("generic function declarations and their typed callbacks are not flagged", () => {
  const code = [
    "local function map<T>(value: T, fn: (T) -> T): T",
    "    return fn(value)",
    "end",
    "function globalMap<T, U>(item: T, convert: (T) -> U): U",
    "    return convert(item)",
    "end",
    "map(1, function(x: number) return x end)",
    "globalMap(2, function(x: number) return x end)",
    "local spaced = { run = function(self) return self end }",
    "spaced . run(spaced)",
  ].join("\n");
  assert.deepEqual(script(code).errors, []);
});

test("a raw write gets its context from the class name, not from the model", () => {
  const client = reviewStudioWrite("multi_edit", {
    file_path: "game.StarterPlayer.StarterPlayerScripts.Main",
    className: "LocalScript",
    edits: [{ old_string: "", new_string: "buy.OnServerEvent:Connect(function(player) end)" }],
  });
  assert.equal(client.errors.length, 1);
});

test("a TODO placeholder, client-side damage and a += touch grant are review warnings", () => {
  const placeholder = script("local function grant()\n    -- TODO finish this reward\nend");
  assert.ok(placeholder.warnings.some((warning) => /TODO or placeholder/.test(warning)));
  const wouldGoHere = script("local function hit()\n    -- range/cooldown validation would go here\n    print(1)\nend");
  assert.ok(wouldGoHere.warnings.some((warning) => /TODO or placeholder/.test(warning)), wouldGoHere.warnings.join("\n"));
  const descriptiveFill = script("local function hit()\n    -- fill in the health bar after damage\n    print(1)\nend");
  assert.ok(!descriptiveFill.warnings.some((warning) => /TODO or placeholder/.test(warning)), "a descriptive comment is not a placeholder");
  const longPlaceholder = script("--[[\n  placeholder: connect the shop later\n]]\nlocal ready = true");
  assert.ok(longPlaceholder.warnings.some((warning) => /TODO or placeholder/.test(warning)));
  const equalsPlaceholder = script("--[=[\n  TODO: finish the shop\n]=]\nlocal ready = true");
  assert.ok(equalsPlaceholder.warnings.some((warning) => /TODO or placeholder/.test(warning)), "--[=[ ]=] long comments must be checked");

  const misleadingComment = script("local gui = Instance.new(\"ScreenGui\")\n-- Parent this to PlayerGui later\ngui.Parent = player", "LocalScript");
  assert.ok(misleadingComment.warnings.some((warning) => /PlayerGui parent/.test(warning)), "a comment that mentions PlayerGui must not hide a missing parent");

  const clientDamage = script("local humanoid = player.Character:FindFirstChildOfClass(\"Humanoid\")\nhumanoid:TakeDamage(10)", "LocalScript");
  assert.ok(clientDamage.warnings.some((warning) => /Damage and health are owned by the server/.test(warning)));
  const clientHealth = script("humanoid.Health = 0", "LocalScript");
  assert.ok(clientHealth.warnings.some((warning) => /Damage and health are owned by the server/.test(warning)));

  const plusGrant = script([
    "local coin = workspace:WaitForChild(\"Coin\")",
    "coin.Touched:Connect(function(hit)",
    "    local player = game.Players:GetPlayerFromCharacter(hit.Parent)",
    "    player.leaderstats.Coins.Value += 10",
    "end)",
  ].join("\n"));
  assert.ok(plusGrant.warnings.some((warning) => /per-player debounce/.test(warning)), "a += grant without a cooldown must warn");

  const unrelatedLoop = script([
    "local coin = workspace:Coin",
    "coin.Touched:Connect(function(hit)",
    "    print(\"touched\")",
    "end)",
    "while true do",
    "    task.wait(1)",
    "    local score = workspace:FindFirstChild(\"Score\")",
    "    score.Value = score.Value + 1",
    "end",
  ].join("\n"));
  assert.ok(!unrelatedLoop.warnings.some((warning) => /per-player debounce/.test(warning)), "a value grant outside Touched must not warn");
});
