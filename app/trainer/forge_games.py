"""Complete starter games that Forge V1.0 installs in one step.

Each game is a tested set of three parts: an Edit-mode map setup block, a server Script
that owns state, saving and rewards, and a client LocalScript that builds the HUD and talks
to the server through RemoteEvents. Every script passes the app's preflight and Roblox
review, and every object name a script waits for is created by its setup block. The four
sets match the full-game sample games in the test suite (checkpoint-obby, tycoon-loop,
simulator-loop, round-arena), so the same behaviour checks cover both.
"""

from __future__ import annotations

import re
from typing import Any

# The tested game sets (map setup, server Script, client LocalScript). Generated from the
# full-game samples so the shipped scripts and the tested samples cannot drift apart.
_GAMES: tuple[dict[str, Any], ...] = (
    {
        "id": "obby",
        "title": "Complete obby game",
        "label": "obby",
        "sampleId": "checkpoint-obby",
        "serverName": "ForgeObbyServer",
        "clientName": "ForgeObbyClient",
        "paths": [
            "Workspace.Checkpoints (Folder: StartPad, Checkpoint1 to Checkpoint8, Finish)",
            "ServerScriptService.ForgeObbyServer (Script)",
            "StarterPlayer.StarterPlayerScripts.ForgeObbyClient (LocalScript)",
        ],
        "setup": (
            r"""-- Edit-mode map setup. Run once with execute_luau in Edit mode before play.
local old = workspace:FindFirstChild("Checkpoints")
if old then old:Destroy() end
local checkpoints = Instance.new("Folder")
checkpoints.Name = "Checkpoints"
checkpoints.Parent = workspace

if not workspace:FindFirstChildOfClass("SpawnLocation") then
    local spawn = Instance.new("SpawnLocation")
    spawn.Name = "StartSpawn"
    spawn.Anchored = true
    spawn.Size = Vector3.new(12, 1, 12)
    spawn.Position = Vector3.new(40, 3, 34)
    spawn.Parent = workspace
end

local function pad(name, position, stage, finish)
    local part = Instance.new("Part")
    part.Name = name
    part.Anchored = true
    part.Size = finish and Vector3.new(12, 1, 12) or Vector3.new(8, 1, 8)
    part.Position = position
    part.Material = Enum.Material.SmoothPlastic
    part.Color = finish and Color3.fromRGB(255, 196, 60) or Color3.fromRGB(90, 170, 255)
    part:SetAttribute("Stage", stage)
    if finish then part:SetAttribute("Finish", true) end
    part.Parent = checkpoints
end

pad("StartPad", Vector3.new(40, 3, 22), 0, false)
for stage = 1, 8 do
    local z = 22 - stage * 8
    local y = 3 + (stage - 1) * 2
    local x = 40 + ((stage % 2 == 0) and 2 or -2)
    pad("Checkpoint" .. stage, Vector3.new(x, y, z), stage, false)
end
pad("Finish", Vector3.new(40, 19, -58), 9, true)"""
        ),
        "server": (
            r"""-- Publish the place and enable Studio Access to API Services before DataStore can save.
-- Server Script in ServerScriptService. The server owns stage, save and finish reward.
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")
local store = DataStoreService:GetDataStore("ObbyProgress_v1")
local checkpoints = workspace:WaitForChild("Checkpoints")

local function ensureStats(player)
    local stats = player:FindFirstChild("leaderstats")
    if not stats then
        stats = Instance.new("Folder")
        stats.Name = "leaderstats"
        stats.Parent = player
    end
    local stage = stats:FindFirstChild("Stage")
    if not stage then
        stage = Instance.new("IntValue")
        stage.Name = "Stage"
        stage.Value = 0
        stage.Parent = stats
    end
    local wins = stats:FindFirstChild("Wins")
    if not wins then
        wins = Instance.new("IntValue")
        wins.Name = "Wins"
        wins.Parent = stats
    end
    return stage, wins
end

local function loadStage(player)
    local ok, result = pcall(function()
        return store:GetAsync("player_" .. player.UserId)
    end)
    if not ok then
        warn("Load failed for " .. player.Name .. ": " .. tostring(result))
        return 0
    end
    return math.max(0, tonumber(result) or 0)
end

local function saveStage(player, stage)
    local ok, err = pcall(function()
        store:SetAsync("player_" .. player.UserId, stage)
    end)
    if not ok then warn("Save failed for " .. player.Name .. ": " .. tostring(err)) end
end

local function checkpointFor(stage)
    for _, part in checkpoints:GetChildren() do
        if part:IsA("BasePart") then
            local value = part:GetAttribute("Stage")
            if type(value) ~= "number" then value = tonumber(string.match(part.Name, "%d+")) end
            if value == stage then return part end
        end
    end
    return nil
end

local cooldown = {}

Players.PlayerAdded:Connect(function(player)
    local stage = ensureStats(player)
    stage.Value = loadStage(player)
    player.CharacterAdded:Connect(function(character)
        task.wait(0.2)
        local part = checkpointFor(stage.Value)
        if part then character:PivotTo(part.CFrame * CFrame.new(0, 4, 0)) end
    end)
end)

local function connectCheckpoint(part)
    if part:IsA("BasePart") then
    part.Anchored = true
    part.Touched:Connect(function(hit)
        local character = hit.Parent
        local humanoid = character and character:FindFirstChildOfClass("Humanoid")
        local player = character and Players:GetPlayerFromCharacter(character)
        if not humanoid or not player then return end
        local now = os.clock()
        if now - (cooldown[player] or 0) < 0.5 then return end
        cooldown[player] = now
        local stats = player:FindFirstChild("leaderstats")
        local stage = stats and stats:FindFirstChild("Stage")
        local wins = stats and stats:FindFirstChild("Wins")
        if not stage or not wins then return end
        if part:GetAttribute("Finish") == true then
            wins.Value = wins.Value + 1
            stage.Value = 0
            saveStage(player, 0)
            player:LoadCharacter()
            return
        end
        local value = part:GetAttribute("Stage")
        if type(value) ~= "number" then value = tonumber(string.match(part.Name, "%d+")) end
        if not value or value <= stage.Value then return end
        stage.Value = value
        saveStage(player, value)
    end)
    end
end

for _, part in checkpoints:GetChildren() do
    connectCheckpoint(part)
end
checkpoints.ChildAdded:Connect(connectCheckpoint)

local function savePlayer(player)
    local stats = player:FindFirstChild("leaderstats")
    local stage = stats and stats:FindFirstChild("Stage")
    if stage then saveStage(player, stage.Value) end
end

Players.PlayerRemoving:Connect(function(player)
    cooldown[player] = nil
    savePlayer(player)
end)

for _, player in Players:GetPlayers() do
    if not player:FindFirstChild("leaderstats") then
        local stage = ensureStats(player)
        stage.Value = loadStage(player)
    end
end

game:BindToClose(function()
    for _, player in Players:GetPlayers() do savePlayer(player) end
end)"""
        ),
        "client": (
            r"""-- LocalScript in StarterPlayer.StarterPlayerScripts. Shows Stage and Wins from leaderstats.
local Players = game:GetService("Players")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")

local gui = Instance.new("ScreenGui")
gui.Name = "ObbyHud"
gui.ResetOnSpawn = false
gui.Parent = playerGui

local stageLabel = Instance.new("TextLabel")
stageLabel.Name = "StageLabel"
stageLabel.Size = UDim2.fromOffset(180, 44)
stageLabel.Position = UDim2.new(0, 16, 0, 16)
stageLabel.BackgroundColor3 = Color3.fromRGB(20, 22, 30)
stageLabel.BackgroundTransparency = 0.2
stageLabel.TextColor3 = Color3.fromRGB(245, 245, 250)
stageLabel.TextSize = 18
stageLabel.Text = "Stage: 0"
stageLabel.Parent = gui

local winsLabel = Instance.new("TextLabel")
winsLabel.Name = "WinsLabel"
winsLabel.Size = UDim2.fromOffset(180, 44)
winsLabel.Position = UDim2.new(1, -16, 0, 16)
winsLabel.AnchorPoint = Vector2.new(1, 0)
winsLabel.BackgroundColor3 = Color3.fromRGB(20, 22, 30)
winsLabel.BackgroundTransparency = 0.2
winsLabel.TextColor3 = Color3.fromRGB(245, 245, 250)
winsLabel.TextSize = 18
winsLabel.Text = "Wins: 0"
winsLabel.Parent = gui

local hint = Instance.new("TextLabel")
hint.Name = "GoalHint"
hint.Size = UDim2.new(0.6, 0, 0, 32)
hint.Position = UDim2.new(0.5, 0, 1, -24)
hint.AnchorPoint = Vector2.new(0.5, 1)
hint.BackgroundTransparency = 1
hint.TextColor3 = Color3.fromRGB(245, 245, 250)
hint.TextSize = 16
hint.Text = "Reach the next checkpoint. Touch Finish for +1 Win!"
hint.Parent = gui

local function trackStats()
    local stats = player:WaitForChild("leaderstats", 15)
    local stage = stats and stats:WaitForChild("Stage", 5)
    local wins = stats and stats:WaitForChild("Wins", 5)
    if not stage or not wins then return end
    local function refresh()
        stageLabel.Text = string.format("Stage: %d", stage.Value)
        winsLabel.Text = string.format("Wins: %d", wins.Value)
    end
    refresh()
    stage.Changed:Connect(refresh)
    wins.Changed:Connect(refresh)
end
task.spawn(trackStats)"""
        ),
    },
    {
        "id": "tycoon",
        "title": "Complete tycoon game",
        "label": "tycoon",
        "sampleId": "tycoon-loop",
        "serverName": "ForgeTycoonServer",
        "clientName": "ForgeTycoonClient",
        "paths": [
            "Workspace.TycoonBase (Model: Pad, Dropper, Sign)",
            "ServerScriptService.ForgeTycoonServer (Script)",
            "StarterPlayer.StarterPlayerScripts.ForgeTycoonClient (LocalScript)",
        ],
        "setup": (
            r"""-- Edit-mode map setup. Run once with execute_luau in Edit mode before play.
local oldBase = workspace:FindFirstChild("TycoonBase")
if oldBase then oldBase:Destroy() end

if not workspace:FindFirstChild("Baseplate") and not workspace:FindFirstChild("TycoonFloor") then
    local floor = Instance.new("Part")
    floor.Name = "TycoonFloor"
    floor.Anchored = true
    floor.Size = Vector3.new(120, 1, 120)
    floor.Position = Vector3.new(0, -0.5, 0)
    floor.Color = Color3.fromRGB(64, 70, 84)
    floor.Parent = workspace
end

if not workspace:FindFirstChildOfClass("SpawnLocation") then
    local spawn = Instance.new("SpawnLocation")
    spawn.Name = "StartSpawn"
    spawn.Anchored = true
    spawn.Size = Vector3.new(12, 1, 12)
    spawn.Position = Vector3.new(0, 3, 20)
    spawn.Parent = workspace
end

local base = Instance.new("Model")
base.Name = "TycoonBase"
base.Parent = workspace

local function piece(name, size, position, color, material)
    local part = Instance.new("Part")
    part.Name = name
    part.Anchored = true
    part.Size = size
    part.Position = position
    part.Color = color
    part.Material = material or Enum.Material.SmoothPlastic
    part.Parent = base
    return part
end

piece("Pad", Vector3.new(36, 1, 36), Vector3.new(0, 0.5, -14), Color3.fromRGB(70, 78, 96), Enum.Material.Slate)
piece("Dropper", Vector3.new(8, 10, 8), Vector3.new(0, 6, -24), Color3.fromRGB(255, 170, 60), Enum.Material.Metal)
piece("Sign", Vector3.new(12, 6, 1), Vector3.new(0, 8, -5), Color3.fromRGB(40, 46, 60))"""
        ),
        "server": (
            r"""-- Publish the place and enable Studio Access to API Services before DataStore can save.
-- Server Script in ServerScriptService. The server owns Cash, Rate, upgrades and saves.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local DataStoreService = game:GetService("DataStoreService")
local store = DataStoreService:GetDataStore("TycoonData_v1")

local remotes = ReplicatedStorage:FindFirstChild("Remotes")
if not remotes then
    remotes = Instance.new("Folder")
    remotes.Name = "Remotes"
    remotes.Parent = ReplicatedStorage
end
local upgradeRemote = remotes:FindFirstChild("Upgrade")
if not upgradeRemote then
    upgradeRemote = Instance.new("RemoteEvent")
    upgradeRemote.Name = "Upgrade"
    upgradeRemote.Parent = remotes
end

local BASE_INCOME = 5
local INCOME_INTERVAL = 2
local UPGRADE_COST = 50
local UPGRADE_STEP = 5

local function ensureStats(player)
    local stats = player:FindFirstChild("leaderstats")
    if not stats then
        stats = Instance.new("Folder")
        stats.Name = "leaderstats"
        stats.Parent = player
    end
    local cash = stats:FindFirstChild("Cash")
    if not cash then
        cash = Instance.new("IntValue")
        cash.Name = "Cash"
        cash.Parent = stats
    end
    local rate = stats:FindFirstChild("Rate")
    if not rate then
        rate = Instance.new("IntValue")
        rate.Name = "Rate"
        rate.Value = BASE_INCOME
        rate.Parent = stats
    end
    return cash, rate
end

local function loadData(player, cash, rate)
    local ok, saved = pcall(function()
        return store:GetAsync("player_" .. player.UserId)
    end)
    if ok and type(saved) == "table" then
        cash.Value = math.max(0, tonumber(saved.cash) or 0)
        rate.Value = math.max(BASE_INCOME, tonumber(saved.rate) or BASE_INCOME)
    elseif not ok then
        warn("Load failed for " .. player.Name .. ": " .. tostring(saved))
    end
end

local function saveData(player)
    local stats = player:FindFirstChild("leaderstats")
    local cash = stats and stats:FindFirstChild("Cash")
    local rate = stats and stats:FindFirstChild("Rate")
    if not cash or not rate then return end
    local ok, err = pcall(function()
        store:SetAsync("player_" .. player.UserId, { cash = cash.Value, rate = rate.Value })
    end)
    if not ok then warn("Save failed for " .. player.Name .. ": " .. tostring(err)) end
end

Players.PlayerAdded:Connect(function(player)
    local cash, rate = ensureStats(player)
    loadData(player, cash, rate)
end)

upgradeRemote.OnServerEvent:Connect(function(player)
    local stats = player:FindFirstChild("leaderstats")
    local cash = stats and stats:FindFirstChild("Cash")
    local rate = stats and stats:FindFirstChild("Rate")
    if not cash or not rate then return end
    if cash.Value < UPGRADE_COST then
        upgradeRemote:FireClient(player, false, rate.Value)
        return
    end
    cash.Value = cash.Value - UPGRADE_COST
    rate.Value = rate.Value + UPGRADE_STEP
    upgradeRemote:FireClient(player, true, rate.Value)
end)

task.spawn(function()
    while true do
        task.wait(INCOME_INTERVAL)
        for _, player in Players:GetPlayers() do
            local stats = player:FindFirstChild("leaderstats")
            local cash = stats and stats:FindFirstChild("Cash")
            local rate = stats and stats:FindFirstChild("Rate")
            if cash and rate then
                cash.Value = cash.Value + rate.Value
            end
        end
    end
end)

Players.PlayerRemoving:Connect(saveData)

game:BindToClose(function()
    for _, player in Players:GetPlayers() do saveData(player) end
end)"""
        ),
        "client": (
            r"""-- LocalScript in StarterPlayer.StarterPlayerScripts. Shows Cash and Rate and buys upgrades.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
local remotes = ReplicatedStorage:WaitForChild("Remotes")
local upgrade = remotes:WaitForChild("Upgrade")

local gui = Instance.new("ScreenGui")
gui.Name = "TycoonHud"
gui.ResetOnSpawn = false
gui.Parent = playerGui

local panel = Instance.new("Frame")
panel.Name = "Panel"
panel.Size = UDim2.fromOffset(220, 170)
panel.Position = UDim2.new(0, 16, 0, 16)
panel.BackgroundColor3 = Color3.fromRGB(20, 22, 30)
panel.BackgroundTransparency = 0.2
panel.Parent = gui

local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 12)
corner.Parent = panel

local cashLabel = Instance.new("TextLabel")
cashLabel.Name = "CashLabel"
cashLabel.Size = UDim2.new(1, -20, 0, 34)
cashLabel.Position = UDim2.new(0, 10, 0, 8)
cashLabel.BackgroundTransparency = 1
cashLabel.TextColor3 = Color3.fromRGB(245, 245, 250)
cashLabel.TextSize = 20
cashLabel.TextXAlignment = Enum.TextXAlignment.Left
cashLabel.Text = "Cash: $0"
cashLabel.Parent = panel

local rateLabel = Instance.new("TextLabel")
rateLabel.Name = "RateLabel"
rateLabel.Size = UDim2.new(1, -20, 0, 24)
rateLabel.Position = UDim2.new(0, 10, 0, 42)
rateLabel.BackgroundTransparency = 1
rateLabel.TextColor3 = Color3.fromRGB(190, 200, 220)
rateLabel.TextSize = 16
rateLabel.TextXAlignment = Enum.TextXAlignment.Left
rateLabel.Text = "Income: $5"
rateLabel.Parent = panel

local statusLabel = Instance.new("TextLabel")
statusLabel.Name = "StatusLabel"
statusLabel.Size = UDim2.new(1, -20, 0, 24)
statusLabel.Position = UDim2.new(0, 10, 0, 68)
statusLabel.BackgroundTransparency = 1
statusLabel.TextColor3 = Color3.fromRGB(140, 230, 160)
statusLabel.TextSize = 15
statusLabel.Text = "Upgrades raise your income."
statusLabel.Parent = panel

local upgradeButton = Instance.new("TextButton")
upgradeButton.Name = "UpgradeButton"
upgradeButton.Size = UDim2.new(1, -20, 0, 44)
upgradeButton.Position = UDim2.new(0, 10, 1, -54)
upgradeButton.BackgroundColor3 = Color3.fromRGB(255, 170, 60)
upgradeButton.TextColor3 = Color3.fromRGB(20, 22, 30)
upgradeButton.TextSize = 18
upgradeButton.Text = "Upgrade ($50)"
upgradeButton.Parent = panel

local COST = 50

local function trackStats()
    local stats = player:WaitForChild("leaderstats", 15)
    local cash = stats and stats:WaitForChild("Cash", 5)
    local rate = stats and stats:WaitForChild("Rate", 5)
    if not cash or not rate then return end
    local function refresh()
        cashLabel.Text = string.format("Cash: $%d", cash.Value)
        rateLabel.Text = string.format("Income: $%d", rate.Value)
        upgradeButton.Text = cash.Value >= COST and "Upgrade ($50)" or "Need $50"
    end
    refresh()
    cash.Changed:Connect(refresh)
    rate.Changed:Connect(refresh)
end
task.spawn(trackStats)

upgradeButton.Activated:Connect(function()
    upgrade:FireServer()
end)

upgrade.OnClientEvent:Connect(function(ok, newRate)
    if ok then
        statusLabel.Text = string.format("Upgraded! Income is now $%d.", newRate)
    else
        statusLabel.Text = "Not enough Cash yet."
    end
end)"""
        ),
    },
    {
        "id": "simulator",
        "title": "Complete simulator game",
        "label": "simulator",
        "sampleId": "simulator-loop",
        "serverName": "ForgeSimulatorServer",
        "clientName": "ForgeSimulatorClient",
        "paths": [
            "Workspace.Collectibles (Folder: Gem1 to Gem6)",
            "Workspace.SellPad (Part)",
            "ServerScriptService.ForgeSimulatorServer (Script)",
            "StarterPlayer.StarterPlayerScripts.ForgeSimulatorClient (LocalScript)",
        ],
        "setup": (
            r"""-- Edit-mode map setup. Run once with execute_luau in Edit mode before play.
local oldCollectibles = workspace:FindFirstChild("Collectibles")
if oldCollectibles then oldCollectibles:Destroy() end
local oldSellPad = workspace:FindFirstChild("SellPad")
if oldSellPad then oldSellPad:Destroy() end

if not workspace:FindFirstChild("Baseplate") and not workspace:FindFirstChild("SimulatorFloor") then
    local floor = Instance.new("Part")
    floor.Name = "SimulatorFloor"
    floor.Anchored = true
    floor.Size = Vector3.new(140, 1, 140)
    floor.Position = Vector3.new(0, -0.5, 0)
    floor.Color = Color3.fromRGB(64, 70, 84)
    floor.Parent = workspace
end

if not workspace:FindFirstChildOfClass("SpawnLocation") then
    local spawn = Instance.new("SpawnLocation")
    spawn.Name = "StartSpawn"
    spawn.Anchored = true
    spawn.Size = Vector3.new(12, 1, 12)
    spawn.Position = Vector3.new(0, 3, 24)
    spawn.Parent = workspace
end

local collectibles = Instance.new("Folder")
collectibles.Name = "Collectibles"
collectibles.Parent = workspace

local function gem(name, position, color)
    local part = Instance.new("Part")
    part.Name = name
    part.Anchored = true
    part.Size = Vector3.new(4, 4, 4)
    part.Position = position
    part.Color = color
    part.Material = Enum.Material.Neon
    part:SetAttribute("Value", 1)
    part.Parent = collectibles
end

gem("Gem1", Vector3.new(-18, 3, -8), Color3.fromRGB(90, 200, 255))
gem("Gem2", Vector3.new(0, 3, -12), Color3.fromRGB(120, 255, 170))
gem("Gem3", Vector3.new(18, 3, -8), Color3.fromRGB(255, 140, 200))
gem("Gem4", Vector3.new(-18, 3, -28), Color3.fromRGB(255, 210, 90))
gem("Gem5", Vector3.new(0, 3, -32), Color3.fromRGB(180, 140, 255))
gem("Gem6", Vector3.new(18, 3, -28), Color3.fromRGB(255, 120, 90))

local sellPad = Instance.new("Part")
sellPad.Name = "SellPad"
sellPad.Anchored = true
sellPad.Size = Vector3.new(14, 1, 14)
sellPad.Position = Vector3.new(0, 3, 8)
sellPad.Color = Color3.fromRGB(80, 200, 120)
sellPad.Material = Enum.Material.SmoothPlastic
sellPad.Parent = workspace"""
        ),
        "server": (
            r"""-- Publish the place and enable Studio Access to API Services before DataStore can save.
-- Server Script in ServerScriptService. The server owns Cash, Ore, Rebirths and saves.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local DataStoreService = game:GetService("DataStoreService")
local store = DataStoreService:GetDataStore("SimulatorData_v1")
local collectibles = workspace:WaitForChild("Collectibles")
local sellPad = workspace:WaitForChild("SellPad")

local remotes = ReplicatedStorage:FindFirstChild("Remotes")
if not remotes then
    remotes = Instance.new("Folder")
    remotes.Name = "Remotes"
    remotes.Parent = ReplicatedStorage
end
local sellRemote = remotes:FindFirstChild("Sell")
if not sellRemote then
    sellRemote = Instance.new("RemoteEvent")
    sellRemote.Name = "Sell"
    sellRemote.Parent = remotes
end
local rebirthRemote = remotes:FindFirstChild("Rebirth")
if not rebirthRemote then
    rebirthRemote = Instance.new("RemoteEvent")
    rebirthRemote.Name = "Rebirth"
    rebirthRemote.Parent = remotes
end

local COLLECT_AMOUNT = 1
local COLLECT_COOLDOWN = 0.5
local SELL_PRICE = 5
local REBIRTH_COST = 100
local REBIRTH_BONUS = 0.5

local function ensureStats(player)
    local stats = player:FindFirstChild("leaderstats")
    if not stats then
        stats = Instance.new("Folder")
        stats.Name = "leaderstats"
        stats.Parent = player
    end
    local cash = stats:FindFirstChild("Cash")
    if not cash then
        cash = Instance.new("IntValue")
        cash.Name = "Cash"
        cash.Parent = stats
    end
    local ore = stats:FindFirstChild("Ore")
    if not ore then
        ore = Instance.new("IntValue")
        ore.Name = "Ore"
        ore.Parent = stats
    end
    local rebirths = stats:FindFirstChild("Rebirths")
    if not rebirths then
        rebirths = Instance.new("IntValue")
        rebirths.Name = "Rebirths"
        rebirths.Parent = stats
    end
    return cash, ore, rebirths
end

local function sellMultiplier(rebirths)
    return 1 + rebirths * REBIRTH_BONUS
end

local function loadData(player, cash, ore, rebirths)
    local ok, saved = pcall(function()
        return store:GetAsync("player_" .. player.UserId)
    end)
    if ok and type(saved) == "table" then
        cash.Value = math.max(0, tonumber(saved.cash) or 0)
        ore.Value = math.max(0, tonumber(saved.ore) or 0)
        rebirths.Value = math.max(0, tonumber(saved.rebirths) or 0)
    elseif not ok then
        warn("Load failed for " .. player.Name .. ": " .. tostring(saved))
    end
end

local function saveData(player)
    local stats = player:FindFirstChild("leaderstats")
    local cash = stats and stats:FindFirstChild("Cash")
    local ore = stats and stats:FindFirstChild("Ore")
    local rebirths = stats and stats:FindFirstChild("Rebirths")
    if not cash or not ore or not rebirths then return end
    local ok, err = pcall(function()
        store:SetAsync("player_" .. player.UserId, {
            cash = cash.Value,
            ore = ore.Value,
            rebirths = rebirths.Value,
        })
    end)
    if not ok then warn("Save failed for " .. player.Name .. ": " .. tostring(err)) end
end

local function sellOre(player)
    local stats = player:FindFirstChild("leaderstats")
    local cash = stats and stats:FindFirstChild("Cash")
    local ore = stats and stats:FindFirstChild("Ore")
    local rebirths = stats and stats:FindFirstChild("Rebirths")
    if not cash or not ore or not rebirths then return end
    if ore.Value <= 0 then
        sellRemote:FireClient(player, false, 0)
        return
    end
    local earned = math.floor(ore.Value * SELL_PRICE * sellMultiplier(rebirths.Value))
    ore.Value = 0
    cash.Value = cash.Value + earned
    saveData(player)
    sellRemote:FireClient(player, true, earned)
end

local function tryRebirth(player)
    local stats = player:FindFirstChild("leaderstats")
    local cash = stats and stats:FindFirstChild("Cash")
    local ore = stats and stats:FindFirstChild("Ore")
    local rebirths = stats and stats:FindFirstChild("Rebirths")
    if not cash or not ore or not rebirths then return end
    if cash.Value < REBIRTH_COST then
        rebirthRemote:FireClient(player, false, rebirths.Value)
        return
    end
    cash.Value = 0
    ore.Value = 0
    rebirths.Value = rebirths.Value + 1
    saveData(player)
    rebirthRemote:FireClient(player, true, rebirths.Value)
end

Players.PlayerAdded:Connect(function(player)
    local cash, ore, rebirths = ensureStats(player)
    loadData(player, cash, ore, rebirths)
end)

sellRemote.OnServerEvent:Connect(function(player)
    sellOre(player)
end)

rebirthRemote.OnServerEvent:Connect(function(player)
    tryRebirth(player)
end)

local cooldown = {}

local function connectCollectible(part)
    if not part:IsA("BasePart") then return end
    part.Anchored = true
    part.Touched:Connect(function(hit)
        local character = hit.Parent
        local humanoid = character and character:FindFirstChildOfClass("Humanoid")
        local player = character and Players:GetPlayerFromCharacter(character)
        if not humanoid or not player then return end
        local now = os.clock()
        if now - (cooldown[player] or 0) < COLLECT_COOLDOWN then return end
        cooldown[player] = now
        local stats = player:FindFirstChild("leaderstats")
        local ore = stats and stats:FindFirstChild("Ore")
        if not ore then return end
        local value = part:GetAttribute("Value")
        if type(value) ~= "number" then value = COLLECT_AMOUNT end
        ore.Value = ore.Value + value
    end)
end

for _, part in collectibles:GetChildren() do
    connectCollectible(part)
end
collectibles.ChildAdded:Connect(connectCollectible)

sellPad.Touched:Connect(function(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    local player = character and Players:GetPlayerFromCharacter(character)
    if not humanoid or not player then return end
    local now = os.clock()
    if now - (cooldown[player] or 0) < COLLECT_COOLDOWN then return end
    cooldown[player] = now
    sellOre(player)
end)

Players.PlayerRemoving:Connect(function(player)
    cooldown[player] = nil
    saveData(player)
end)

for _, player in Players:GetPlayers() do
    if not player:FindFirstChild("leaderstats") then
        local cash, ore, rebirths = ensureStats(player)
        loadData(player, cash, ore, rebirths)
    end
end

game:BindToClose(function()
    for _, player in Players:GetPlayers() do saveData(player) end
end)"""
        ),
        "client": (
            r"""-- LocalScript in StarterPlayer.StarterPlayerScripts. Shows Cash, Ore and Rebirths and sends Sell/Rebirth requests.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
local remotes = ReplicatedStorage:WaitForChild("Remotes")
local sellRemote = remotes:WaitForChild("Sell")
local rebirthRemote = remotes:WaitForChild("Rebirth")

local gui = Instance.new("ScreenGui")
gui.Name = "SimulatorHud"
gui.ResetOnSpawn = false
gui.Parent = playerGui

local panel = Instance.new("Frame")
panel.Name = "Panel"
panel.Size = UDim2.fromOffset(240, 220)
panel.Position = UDim2.new(0, 16, 0, 16)
panel.BackgroundColor3 = Color3.fromRGB(20, 22, 30)
panel.BackgroundTransparency = 0.2
panel.Parent = gui

local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 12)
corner.Parent = panel

local cashLabel = Instance.new("TextLabel")
cashLabel.Name = "CashLabel"
cashLabel.Size = UDim2.new(1, -20, 0, 32)
cashLabel.Position = UDim2.new(0, 10, 0, 8)
cashLabel.BackgroundTransparency = 1
cashLabel.TextColor3 = Color3.fromRGB(245, 245, 250)
cashLabel.TextSize = 20
cashLabel.TextXAlignment = Enum.TextXAlignment.Left
cashLabel.Text = "Cash: $0"
cashLabel.Parent = panel

local oreLabel = Instance.new("TextLabel")
oreLabel.Name = "OreLabel"
oreLabel.Size = UDim2.new(1, -20, 0, 26)
oreLabel.Position = UDim2.new(0, 10, 0, 42)
oreLabel.BackgroundTransparency = 1
oreLabel.TextColor3 = Color3.fromRGB(190, 200, 220)
oreLabel.TextSize = 16
oreLabel.TextXAlignment = Enum.TextXAlignment.Left
oreLabel.Text = "Ore: 0"
oreLabel.Parent = panel

local rebirthLabel = Instance.new("TextLabel")
rebirthLabel.Name = "RebirthLabel"
rebirthLabel.Size = UDim2.new(1, -20, 0, 26)
rebirthLabel.Position = UDim2.new(0, 10, 0, 70)
rebirthLabel.BackgroundTransparency = 1
rebirthLabel.TextColor3 = Color3.fromRGB(190, 200, 220)
rebirthLabel.TextSize = 16
rebirthLabel.TextXAlignment = Enum.TextXAlignment.Left
rebirthLabel.Text = "Rebirths: 0"
rebirthLabel.Parent = panel

local statusLabel = Instance.new("TextLabel")
statusLabel.Name = "StatusLabel"
statusLabel.Size = UDim2.new(1, -20, 0, 24)
statusLabel.Position = UDim2.new(0, 10, 0, 98)
statusLabel.BackgroundTransparency = 1
statusLabel.TextColor3 = Color3.fromRGB(140, 230, 160)
statusLabel.TextSize = 15
statusLabel.Text = "Collect ore, then sell it."
statusLabel.Parent = panel

local sellButton = Instance.new("TextButton")
sellButton.Name = "SellButton"
sellButton.Size = UDim2.new(1, -20, 0, 40)
sellButton.Position = UDim2.new(0, 10, 0, 128)
sellButton.BackgroundColor3 = Color3.fromRGB(90, 170, 255)
sellButton.TextColor3 = Color3.fromRGB(20, 22, 30)
sellButton.TextSize = 17
sellButton.Text = "Sell Ore"
sellButton.Parent = panel

local rebirthButton = Instance.new("TextButton")
rebirthButton.Name = "RebirthButton"
rebirthButton.Size = UDim2.new(1, -20, 0, 40)
rebirthButton.Position = UDim2.new(0, 10, 0, 174)
rebirthButton.BackgroundColor3 = Color3.fromRGB(255, 170, 60)
rebirthButton.TextColor3 = Color3.fromRGB(20, 22, 30)
rebirthButton.TextSize = 17
rebirthButton.Text = "Rebirth ($100)"
rebirthButton.Parent = panel

local function trackStats()
    local stats = player:WaitForChild("leaderstats", 15)
    local cash = stats and stats:WaitForChild("Cash", 5)
    local ore = stats and stats:WaitForChild("Ore", 5)
    local rebirths = stats and stats:WaitForChild("Rebirths", 5)
    if not cash or not ore or not rebirths then return end
    local function refresh()
        cashLabel.Text = string.format("Cash: $%d", cash.Value)
        oreLabel.Text = string.format("Ore: %d", ore.Value)
        rebirthLabel.Text = string.format("Rebirths: %d", rebirths.Value)
        rebirthButton.Text = cash.Value >= 100 and "Rebirth ($100)" or "Need $100"
    end
    refresh()
    cash.Changed:Connect(refresh)
    ore.Changed:Connect(refresh)
    rebirths.Changed:Connect(refresh)
end
task.spawn(trackStats)

sellButton.Activated:Connect(function()
    sellRemote:FireServer()
end)

rebirthButton.Activated:Connect(function()
    rebirthRemote:FireServer()
end)

sellRemote.OnClientEvent:Connect(function(ok, earned)
    if ok then
        statusLabel.Text = string.format("Sold ore for $%d.", earned)
    else
        statusLabel.Text = "No ore to sell yet."
    end
end)

rebirthRemote.OnClientEvent:Connect(function(ok, count)
    if ok then
        statusLabel.Text = string.format("Rebirth %d! Sell prices are higher.", count)
    else
        statusLabel.Text = "You need $100 to rebirth."
    end
end)"""
        ),
    },
    {
        "id": "arena",
        "title": "Complete round-based team arena game",
        "label": "arena",
        "sampleId": "round-arena",
        "serverName": "ForgeArenaServer",
        "clientName": "ForgeArenaClient",
        "paths": [
            "Workspace.LobbySpawn, Workspace.ArenaSpawn, Workspace.ArenaCover1, Workspace.ArenaCover2",
            "ServerScriptService.ForgeArenaServer (Script)",
            "StarterPlayer.StarterPlayerScripts.ForgeArenaClient (LocalScript)",
        ],
        "setup": (
            r"""-- Edit-mode map setup. Run once with execute_luau in Edit mode before play.
local function clear(name)
    local old = workspace:FindFirstChild(name)
    if old then old:Destroy() end
end

local function build(className, name, size, position, color)
    clear(name)
    local part = Instance.new(className)
    part.Name = name
    part.Anchored = true
    part.Size = size
    part.Position = position
    part.Color = color
    part.Parent = workspace
    return part
end

if not workspace:FindFirstChild("Baseplate") then
    build("Part", "ArenaFloor", Vector3.new(160, 1, 160), Vector3.new(0, -0.5, 0), Color3.fromRGB(64, 70, 84))
end
local lobby = build("SpawnLocation", "LobbySpawn", Vector3.new(12, 1, 12), Vector3.new(0, 3, 55), Color3.fromRGB(80, 200, 120))
lobby.Neutral = true
local arena = build("SpawnLocation", "ArenaSpawn", Vector3.new(12, 1, 12), Vector3.new(0, 3, -30), Color3.fromRGB(240, 170, 70))
arena.Neutral = true
build("Part", "ArenaCover1", Vector3.new(4, 6, 14), Vector3.new(-16, 3, -30), Color3.fromRGB(90, 96, 112))
build("Part", "ArenaCover2", Vector3.new(4, 6, 14), Vector3.new(16, 3, -30), Color3.fromRGB(90, 96, 112))"""
        ),
        "server": (
            r"""-- Server Script in ServerScriptService. The server owns round state, teams and wins.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Teams = game:GetService("Teams")

local remotes = ReplicatedStorage:FindFirstChild("Remotes")
if not remotes then
    remotes = Instance.new("Folder")
    remotes.Name = "Remotes"
    remotes.Parent = ReplicatedStorage
end
local roundState = remotes:FindFirstChild("RoundState")
if not roundState then
    roundState = Instance.new("RemoteEvent")
    roundState.Name = "RoundState"
    roundState.Parent = remotes
end
local attack = remotes:FindFirstChild("Attack")
if not attack then
    attack = Instance.new("RemoteEvent")
    attack.Name = "Attack"
    attack.Parent = remotes
end

local MIN_PLAYERS = 2
local INTERMISSION = 8
local ROUND_TIME = 60
local lobbySpawn = workspace:FindFirstChild("LobbySpawn")
local arenaSpawn = workspace:FindFirstChild("ArenaSpawn")
local state = "Waiting"
local timeLeft = 0

local function ensureTeam(name, color)
    local team = Teams:FindFirstChild(name)
    if not team then
        team = Instance.new("Team")
        team.Name = name
        team.TeamColor = color
        team.AutoAssignable = false
        team.Parent = Teams
    end
    return team
end

local redTeam = ensureTeam("Red", BrickColor.new("Bright red"))
local blueTeam = ensureTeam("Blue", BrickColor.new("Bright blue"))

local function ensureWins(player)
    local stats = player:FindFirstChild("leaderstats")
    if not stats then
        stats = Instance.new("Folder")
        stats.Name = "leaderstats"
        stats.Parent = player
    end
    local wins = stats:FindFirstChild("Wins")
    if not wins then
        wins = Instance.new("IntValue")
        wins.Name = "Wins"
        wins.Parent = stats
    end
    return wins
end

local function broadcast()
    roundState:FireAllClients(state, timeLeft, #Players:GetPlayers(), MIN_PLAYERS)
end

local function place(player, target)
    local character = player.Character
    if character and target then
        character:PivotTo(target.CFrame * CFrame.new(0, 4, 0))
        local humanoid = character:FindFirstChildOfClass("Humanoid")
        if humanoid then humanoid.Health = humanoid.MaxHealth end
    end
end

local ATTACK_COOLDOWN = 0.45
local ATTACK_RANGE = 7
local ATTACK_DAMAGE = 18
local lastAttack = {}

attack.OnServerEvent:Connect(function(player)
    if state ~= "Playing" then return end
    local character = player.Character
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    local root = character and character:FindFirstChild("HumanoidRootPart")
    if not humanoid or not root or humanoid.Health <= 0 then return end
    local now = os.clock()
    local previous = lastAttack[player]
    if previous and now - previous < ATTACK_COOLDOWN then return end
    lastAttack[player] = now
    local params = RaycastParams.new()
    params.FilterType = Enum.RaycastFilterType.Exclude
    params.FilterDescendantsInstances = { character }
    local result = workspace:Raycast(root.Position, root.CFrame.LookVector * ATTACK_RANGE, params)
    local target = result and result.Instance and result.Instance.Parent
    local targetHumanoid = target and target:FindFirstChildOfClass("Humanoid")
    if not targetHumanoid or targetHumanoid == humanoid then return end
    local targetPlayer = Players:GetPlayerFromCharacter(target)
    if not targetPlayer or targetPlayer.Team == player.Team then return end
    targetHumanoid:TakeDamage(ATTACK_DAMAGE)
end)

local function balanceTeams()
    for index, player in Players:GetPlayers() do
        if index % 2 == 1 then
            player.Team = redTeam
        else
            player.Team = blueTeam
        end
        player.Neutral = false
    end
end

local function teamHealth(team)
    local total = 0
    for _, player in team:GetPlayers() do
        local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
        if humanoid and humanoid.Health > 0 then total = total + humanoid.Health end
    end
    return total
end

Players.PlayerAdded:Connect(function(player)
    ensureWins(player)
    player.CharacterAdded:Connect(function()
        task.wait(0.2)
        if state == "Playing" then
            place(player, arenaSpawn)
        else
            place(player, lobbySpawn)
        end
    end)
end)

task.spawn(function()
    while true do
        state = "Waiting"
        timeLeft = 0
        broadcast()
        while #Players:GetPlayers() < MIN_PLAYERS do
            task.wait(1)
            broadcast()
        end

        state = "Intermission"
        for seconds = INTERMISSION, 1, -1 do
            timeLeft = seconds
            broadcast()
            task.wait(1)
        end

        balanceTeams()
        for _, player in Players:GetPlayers() do
            place(player, arenaSpawn)
        end
        state = "Playing"
        for seconds = ROUND_TIME, 1, -1 do
            if #Players:GetPlayers() < MIN_PLAYERS then break end
            timeLeft = seconds
            broadcast()
            task.wait(1)
        end

        state = "Results"
        timeLeft = 5
        local redScore = teamHealth(redTeam)
        local blueScore = teamHealth(blueTeam)
        local winners = redScore > blueScore and redTeam or blueScore > redScore and blueTeam or nil
        if winners then
            for _, player in winners:GetPlayers() do
                local wins = ensureWins(player)
                wins.Value = wins.Value + 1
            end
        end
        broadcast()
        task.wait(5)
        for _, player in Players:GetPlayers() do
            place(player, lobbySpawn)
        end
    end
end)"""
        ),
        "client": (
            r"""-- LocalScript in StarterPlayer.StarterPlayerScripts. The HUD displays server state and sends attack input.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ContextActionService = game:GetService("ContextActionService")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
local remotes = ReplicatedStorage:WaitForChild("Remotes")
local roundState = remotes:WaitForChild("RoundState")
local attack = remotes:WaitForChild("Attack")

local gui = Instance.new("ScreenGui")
gui.Name = "RoundHud"
gui.ResetOnSpawn = false
gui.Parent = playerGui

local banner = Instance.new("TextLabel")
banner.Name = "RoundBanner"
banner.Size = UDim2.fromOffset(340, 56)
banner.Position = UDim2.new(0.5, 0, 0, 16)
banner.AnchorPoint = Vector2.new(0.5, 0)
banner.BackgroundColor3 = Color3.fromRGB(20, 22, 30)
banner.BackgroundTransparency = 0.2
banner.TextColor3 = Color3.fromRGB(245, 245, 250)
banner.TextSize = 20
banner.Text = "Waiting for players"
banner.Parent = gui

local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 12)
corner.Parent = banner

local winsLabel = Instance.new("TextLabel")
winsLabel.Name = "WinsLabel"
winsLabel.Size = UDim2.fromOffset(180, 44)
winsLabel.Position = UDim2.new(1, -16, 0, 16)
winsLabel.AnchorPoint = Vector2.new(1, 0)
winsLabel.BackgroundColor3 = Color3.fromRGB(20, 22, 30)
winsLabel.BackgroundTransparency = 0.2
winsLabel.TextColor3 = Color3.fromRGB(245, 245, 250)
winsLabel.TextSize = 18
winsLabel.Text = "Wins: 0"
winsLabel.Parent = gui

local function trackWins()
    local stats = player:WaitForChild("leaderstats", 15)
    local wins = stats and stats:WaitForChild("Wins", 5)
    if not wins then return end
    local function refresh()
        winsLabel.Text = string.format("Wins: %d", wins.Value)
    end
    refresh()
    wins.Changed:Connect(refresh)
end
task.spawn(trackWins)

local busy = false
local function onAttack()
    if busy then return end
    local character = player.Character
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then return end
    busy = true
    attack:FireServer()
    task.delay(0.2, function() busy = false end)
end

ContextActionService:BindAction("ForgeArenaAttack", function(_, inputState)
    if inputState == Enum.UserInputState.Begin then onAttack() end
    return Enum.ContextActionResult.Sink
end, true, Enum.UserInputType.MouseButton1, Enum.UserInputType.Touch, Enum.KeyCode.ButtonR2, Enum.KeyCode.F)

roundState.OnClientEvent:Connect(function(state, timeLeft, playerCount, minPlayers)
    if state == "Waiting" then
        banner.Text = string.format("Waiting for players (%d/%d)", playerCount, minPlayers)
    elseif state == "Intermission" then
        banner.Text = string.format("Round starts in %d", timeLeft)
    elseif state == "Playing" then
        banner.Text = string.format("Round time: %d", timeLeft)
    else
        banner.Text = string.format("Results - next round in %d", timeLeft)
    end
end)"""
        ),
    },
)

# Genre words that name a buildable starter game. A specific genre wins over the plain
# "game" fallback.
_GENRE_RULES: tuple[tuple[str, str], ...] = (
    ("obby", r"\bobby\b|\bobstacle\s+course\b|\bparkour\s+(?:game|course)\b|\btower\s+of\s+hell\b"),
    ("tycoon", r"\btycoon\b"),
    ("simulator", r"\b(?:mining\s+)?simulator\b"),
    ("arena", r"\b(?:round[- ]based\s+)?(?:team\s+)?arena\b|\bbattleground\b|\bpvp\s+game\b|\bround[- ]based\s+(?:team\s+)?(?:game|minigame)\b"),
)
# A feature the starter sets do not include (a shop, pets, guns, zombies, a race ...). The ask
# stays a blueprint answer or a single piece instead of installing a starter game without it.
_UNSUPPORTED_RE = re.compile(
    r"\b(?:shops?|stores?|pets?|clicker|battle\s+royale|tower\s+defen[cs]e|boss(?:es)?|zombies?|"
    r"guns?|weapons?|cars?|vehicles?|racing|race|fishing|farming)\b",
    re.I,
)
# A "make a full game with ..." tail the obby starter really has: checkpoints and saving.
_GENERIC_TAIL_OK_RE = re.compile(r"\b(?:checkpoints?|stages?|saving|save|wins?|hud|leaderstats|finish)\b", re.I)
_WHOLE_RE = re.compile(r"\b(?:full|complete|whole|entire|playable)\b", re.I)
_GENERIC_GAME_RE = re.compile(r"\b(?:game|experience|place)\b", re.I)
_GAME_PASS_RE = re.compile(r"\bgame\s+pass(?:es)?\b", re.I)
# A code word means the ask is one piece (a script, a GUI, a system), not the whole game,
# unless the ask also says "full" or "complete".
_CODE_PIECE_RE = re.compile(
    r"\b(?:scripts?|code|system|module|function|gui|hud|ui|interface|button|menu|leaderboard|"
    r"datastore|remote|event|leaderstats|fix|bug|error|part|parts|piece|feature|refactor)\b",
    re.I,
)
# Filler words around the genre name that do not add a feature request.
_STRIP_WORDS_RE = re.compile(
    r"\b(?:please|pls|can|could|would|will|you|u|make|build|create|start|give|me|i|want|need|"
    r"a|an|the|new|my|own|for|in|on|roblox|studio|from|scratch|now|game|games|mode|experience|"
    r"minigame|playable|real|small|simple|starter|beginner|fun)\b",
    re.I,
)
_WITH_TAIL_RE = re.compile(r"^(?:with|and|plus|that|which|where|including)\b", re.I)


def _game(game_id: str) -> dict[str, Any]:
    for game in _GAMES:
        if game["id"] == game_id:
            return game
    raise KeyError(game_id)


def _leftover(text: str, match: re.Match[str] | None) -> str:
    rest = text if match is None else text[: match.start()] + " " + text[match.end() :]
    rest = _STRIP_WORDS_RE.sub(" ", rest)
    return re.sub(r"[\s,.;:!?\-]+", " ", rest).strip()


def match_full_game(request: str) -> dict[str, Any] | None:
    """The complete starter game for a whole-game ask, or None for a single piece or question."""
    text = re.sub(r"\s+", " ", request or "").strip()
    if not text or _GAME_PASS_RE.search(text):
        return None
    genre = ""
    match: re.Match[str] | None = None
    # The first genre word in the request names the game: "make a tycoon in my obby game" is a tycoon.
    for key, pattern in _GENRE_RULES:
        found = re.search(pattern, text, re.I)
        if found and (match is None or found.start() < match.start()):
            genre, match = key, found
    whole = bool(_WHOLE_RE.search(text))
    if not genre:
        # "make a full game" or "build a complete game in studio": the obby is the starter game,
        # unless the ask names a feature the starter sets do not include.
        if (
            whole
            and _GENERIC_GAME_RE.search(text)
            and not _CODE_PIECE_RE.search(text)
            and not _UNSUPPORTED_RE.search(text)
        ):
            tail = re.search(r"\bwith\b(.+)$", text, re.I)
            if tail and not _GENERIC_TAIL_OK_RE.search(tail.group(1)):
                return None
            return dict(_game("obby"))
        return None
    # A code word (a script, a GUI, a system, a leaderboard ...) keeps the ask a single piece even
    # when the user says "full" or "complete"; an unbuilt feature keeps the question a blueprint.
    if _CODE_PIECE_RE.search(text) or _UNSUPPORTED_RE.search(text):
        return None
    leftover = _leftover(text, match)
    bare = not leftover
    named_game = bool(
        match
        and re.search(rf"{re.escape(match.group(0))}\s+(?:game|experience|minigame|place)\b", text, re.I)
    )
    with_more = bool(_WITH_TAIL_RE.match(leftover)) and len(leftover.split()) <= 6
    # "make a tycoon" (bare), "make an arena game" (named game), "make a full tycoon" (whole)
    # and "make an obby with checkpoints" (short feature tail) are whole-game asks. Anything
    # else, such as "make a tycoon upgrade button", stays a single piece.
    if not (whole or bare or named_game or with_more):
        return None
    return dict(_game(genre))


def game_scripts(game: dict[str, Any]) -> list[dict[str, str]]:
    """The server Script and client LocalScript a complete game installs, with their parents."""
    return [
        {
            "className": "Script",
            "parent": "ServerScriptService",
            "name": game["serverName"],
            "role": "server",
            "source": game["server"],
        },
        {
            "className": "LocalScript",
            "parent": "StarterPlayerScripts",
            "name": game["clientName"],
            "role": "client",
            "source": game["client"],
        },
    ]
