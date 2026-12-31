"""Local, tested answer patterns for common Roblox requests.

The small student model cannot draft every common Roblox feature from scratch,
and the bundled lesson bank does not yet cover every frequent request. This
module composes focused, self-contained Luau answers from local knowledge.
Each pattern is plain deterministic Python and returns complete code plus a
short explanation and an honest thinking note. No network and no third-party
packages are used.
"""

from __future__ import annotations

import re
from typing import Any, Callable

Builder = Callable[[str, dict[str, Any]], tuple[str, str]]


def _has(text: str, pattern: str) -> bool:
    return bool(re.search(pattern, text, re.I))


def _code(language: str, code: str) -> str:
    return f"```{language}\n{code.strip()}\n```"


def _answer(*blocks: str) -> str:
    return "\n\n".join(block.strip() for block in blocks if block and block.strip())





# ---------------------------------------------------------------------------
# Sprint / speed
# ---------------------------------------------------------------------------

def _sprint(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    cooldown = 2 if flags.get("cooldown") else 0.5
    code = f"""
local Players = game:GetService("Players")
local ContextActionService = game:GetService("ContextActionService")

local player = Players.LocalPlayer
local WALK_SPEED = 16
local SPRINT_SPEED = 24
local COOLDOWN_SECONDS = {cooldown}
local sprinting = false
local lastSprintEnd = 0

local function setSprinting(active)
    local character = player.Character
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        sprinting = false
        return
    end
    if active then
        if sprinting or os.clock() - lastSprintEnd < COOLDOWN_SECONDS then
            return
        end
        sprinting = true
        humanoid.WalkSpeed = SPRINT_SPEED
    elseif sprinting then
        sprinting = false
        lastSprintEnd = os.clock()
        humanoid.WalkSpeed = WALK_SPEED
    end
end

local function onSprintAction(_, state)
    if state == Enum.UserInputState.Begin then
        setSprinting(true)
    elseif state == Enum.UserInputState.End or state == Enum.UserInputState.Cancel then
        setSprinting(false)
    end
    return Enum.ContextActionResult.Pass
end

ContextActionService:BindAction("Sprint", onSprintAction, true, Enum.KeyCode.LeftShift, Enum.KeyCode.RightShift)
ContextActionService:SetTitle("Sprint", "Sprint")

player.CharacterAdded:Connect(function()
    sprinting = false
    lastSprintEnd = 0
end)
"""
    answer = _answer(
        "Place this LocalScript in StarterPlayerScripts. Hold Shift to sprint; on mobile or touch devices, "
        "ContextActionService adds an on-screen Sprint button automatically.",
        _code("lua", code),
        "The script changes the Humanoid's WalkSpeed while sprinting and restores it when you let go. "
        f"It also enforces a {cooldown}-second cooldown before the next sprint, so holding and tapping cannot spam the speed change.",
    )
    thinking = (
        "You asked for a sprint system. I treated it as a client-side movement feature: a LocalScript changes the "
        "local Humanoid's WalkSpeed, and ContextActionService gives keyboard plus touch support without extra input code. "
        + ("I added a cooldown gate before sprinting can start again." if flags.get("cooldown") else "I kept the cooldown short because you did not ask for a long one.")
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Double jump
# ---------------------------------------------------------------------------

def _double_jump(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local UserInputService = game:GetService("UserInputService")

local player = Players.LocalPlayer
local canDoubleJump = false
local doubleJumped = false
local lastDoubleJump = 0

local function trackCharacter(character)
    local humanoid = character:WaitForChild("Humanoid")
    canDoubleJump = false
    doubleJumped = false
    humanoid.StateChanged:Connect(function(_, newState)
        if newState == Enum.HumanoidStateType.Landed or newState == Enum.HumanoidStateType.Running then
            canDoubleJump = false
            doubleJumped = false
        elseif newState == Enum.HumanoidStateType.Freefall then
            canDoubleJump = true
        end
    end)
end

UserInputService.JumpRequest:Connect(function()
    if not canDoubleJump or doubleJumped then
        return
    end
    local character = player.Character
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    if humanoid.FloorMaterial ~= Enum.Material.Air then
        return
    end
    if os.clock() - lastDoubleJump < 0.2 then
        return
    end
    lastDoubleJump = os.clock()
    doubleJumped = true
    local root = humanoid.RootPart
    if not root then
        return
    end
    local jumpVelocity = 50
    if humanoid.UseJumpPower then
        jumpVelocity = humanoid.JumpPower
    elseif humanoid.JumpHeight > 0 then
        jumpVelocity = math.sqrt(2 * workspace.Gravity * humanoid.JumpHeight)
    end
    local velocity = root.AssemblyLinearVelocity
    root.AssemblyLinearVelocity = Vector3.new(velocity.X, jumpVelocity, velocity.Z)
end)

if player.Character then
    trackCharacter(player.Character)
end
player.CharacterAdded:Connect(trackCharacter)
"""
    answer = _answer(
        "Place this LocalScript in StarterPlayerScripts. Press jump once to leave the ground, then press jump again while in the air.",
        _code("lua", code),
        "The script watches the Humanoid state. It unlocks one extra jump while the character is falling, "
        "sets an upward velocity using JumpPower or JumpHeight, and resets on landing so the player cannot jump forever.",
    )
    thinking = (
        "You asked for a double jump. I thought through the state flow: the first jump is normal, Freefall unlocks one "
        "air jump, Landed resets it, and JumpRequest keeps the controls working on keyboard, gamepad and mobile."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Leaderboards
# ---------------------------------------------------------------------------

def _leaderstats(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    if re.search(r"\bdeaths?\b", request, re.I):
        stats = ["Deaths"]
    elif re.search(r"\bkills?\b", request, re.I):
        stats = ["Kills"]
    elif re.search(r"\bwins?\b", request, re.I):
        stats = ["Wins"]
    elif re.search(r"\bpoints?\b|\bscore\b", request, re.I):
        stats = ["Points"]
    elif re.search(r"\bcoins?\b", request, re.I):
        stats = ["Coins"]
    else:
        stats = ["Coins", "Wins"]
    add_lines = "\n".join(f'    addStat(leaderstats, "{name}", 0)' for name in stats)
    code = f"""
local Players = game:GetService("Players")

local function addStat(leaderstats, statName, defaultValue)
    if leaderstats:FindFirstChild(statName) then
        return
    end
    local value = Instance.new("IntValue")
    value.Name = statName
    value.Value = defaultValue
    value.Parent = leaderstats
end

local function onPlayerAdded(player)
    local leaderstats = player:FindFirstChild("leaderstats")
    if not leaderstats then
        leaderstats = Instance.new("Folder")
        leaderstats.Name = "leaderstats"
        leaderstats.Parent = player
    end
{add_lines}
end

Players.PlayerAdded:Connect(onPlayerAdded)
for _, player in ipairs(Players:GetPlayers()) do
    onPlayerAdded(player)
end
"""
    names = " and ".join(f"`{name}`" for name in stats)
    answer = _answer(
        "Place this server Script in ServerScriptService. It creates Roblox's built-in leaderboard column for every player.",
        _code("lua", code),
        f"Every player gets a `leaderstats` folder with {names} values. Roblox shows those values in the "
        f"player list automatically. Change a value from a server Script, for example `{stats[0].lower()}.Value += 1`.",
    )
    thinking = (
        f"You asked for a leaderboard or counter. I used Roblox leaderstats with {', '.join(stats)} because that is the built-in player-list scoreboard. "
        "The server creates the folder and values so clients cannot fake their own scores."
    )
    return answer, thinking


def _leaderboard_top(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    server_code = """
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local scoreStore = DataStoreService:GetOrderedDataStore("TopCoins")
local profileStore = DataStoreService:GetDataStore("PlayerCoins")

local getTop = Instance.new("RemoteFunction")
getTop.Name = "GetTopCoins"
getTop.Parent = ReplicatedStorage

local function updateScore(player, coins)
    local ok, err = pcall(function()
        scoreStore:SetAsync(tostring(player.UserId), math.floor(coins))
    end)
    if not ok then
        warn("Score update failed for " .. player.Name .. ": " .. tostring(err))
    end
end

local lastScoreWrite = {}
local pendingScoreWrite = {}

local function ensureCoins(player)
    local leaderstats = player:FindFirstChild("leaderstats")
    if not leaderstats then
        leaderstats = Instance.new("Folder")
        leaderstats.Name = "leaderstats"
        leaderstats.Parent = player
    end
    local coins = leaderstats:FindFirstChild("Coins")
    if not coins then
        coins = Instance.new("IntValue")
        coins.Name = "Coins"
        coins.Parent = leaderstats
    end
    return coins
end

local function onPlayerAdded(player)
    local coins = ensureCoins(player)
    local ok, saved = pcall(function()
        return profileStore:GetAsync(tostring(player.UserId))
    end)
    coins.Value = ok and tonumber(saved) or 0
    lastScoreWrite[player] = os.clock()
    updateScore(player, coins.Value)
    coins.Changed:Connect(function(value)
        local now = os.clock()
        local elapsed = now - (lastScoreWrite[player] or 0)
        if elapsed >= 6 then
            lastScoreWrite[player] = now
            updateScore(player, value)
        elseif not pendingScoreWrite[player] then
            pendingScoreWrite[player] = true
            task.delay(6 - elapsed, function()
                pendingScoreWrite[player] = nil
                local leaderstats = player:FindFirstChild("leaderstats")
                local current = leaderstats and leaderstats:FindFirstChild("Coins")
                if current then
                    lastScoreWrite[player] = os.clock()
                    updateScore(player, current.Value)
                end
            end)
        end
    end)
end

getTop.OnServerInvoke = function()
    local ok, pages = pcall(function()
        return scoreStore:GetSortedAsync(false, 10)
    end)
    if not ok or not pages then
        return {}
    end
    local rows = {}
    for _, entry in ipairs(pages:GetCurrentPage()) do
        local name = "Player " .. tostring(entry.key)
        local nameOk, fetched = pcall(function()
            return Players:GetNameFromUserIdAsync(tonumber(entry.key))
        end)
        if nameOk and type(fetched) == "string" then
            name = fetched
        end
        table.insert(rows, { name = name, coins = entry.value })
    end
    return rows
end

local function savePlayer(player)
    local leaderstats = player:FindFirstChild("leaderstats")
    local coins = leaderstats and leaderstats:FindFirstChild("Coins")
    if not coins then
        return
    end
    local ok, err = pcall(function()
        profileStore:SetAsync(tostring(player.UserId), coins.Value)
    end)
    if not ok then
        warn("Save failed for " .. player.Name .. ": " .. tostring(err))
    end
    updateScore(player, coins.Value)
    lastScoreWrite[player] = nil
    pendingScoreWrite[player] = nil
end

Players.PlayerAdded:Connect(onPlayerAdded)
for _, player in ipairs(Players:GetPlayers()) do
    onPlayerAdded(player)
end
Players.PlayerRemoving:Connect(savePlayer)

game:BindToClose(function()
    for _, player in ipairs(Players:GetPlayers()) do
        savePlayer(player)
    end
    task.wait(1)
end)
"""
    client_code = """
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local getTop = ReplicatedStorage:WaitForChild("GetTopCoins")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "TopCoinsGui"
screenGui.ResetOnSpawn = false
screenGui.Parent = playerGui

local frame = Instance.new("Frame")
frame.Size = UDim2.fromOffset(280, 300)
frame.Position = UDim2.new(1, -296, 0, 20)
frame.BackgroundColor3 = Color3.fromRGB(25, 25, 30)
frame.BackgroundTransparency = 0.2
frame.Parent = screenGui

local title = Instance.new("TextLabel")
title.Size = UDim2.new(1, 0, 0, 36)
title.Text = "Top 10 Coins"
title.TextColor3 = Color3.new(1, 1, 1)
title.TextScaled = true
title.BackgroundTransparency = 1
title.Parent = frame

local list = Instance.new("TextLabel")
list.Size = UDim2.new(1, -12, 1, -44)
list.Position = UDim2.new(0, 6, 0, 40)
list.BackgroundTransparency = 1
list.TextColor3 = Color3.new(1, 1, 1)
list.TextXAlignment = Enum.TextXAlignment.Left
list.TextYAlignment = Enum.TextYAlignment.Top
list.TextSize = 18
list.Text = "Loading..."
list.Parent = frame

local function refresh()
    local ok, rows = pcall(function()
        return getTop:InvokeServer()
    end)
    if not ok or type(rows) ~= "table" then
        list.Text = "Could not load the leaderboard."
        return
    end
    local lines = {}
    for index, row in ipairs(rows) do
        table.insert(lines, string.format("%d. %s - %d coins", index, row.name or "Player", row.coins or 0))
    end
    list.Text = #lines > 0 and table.concat(lines, "\\n") or "No scores yet."
end

refresh()
task.spawn(function()
    while true do
        task.wait(15)
        refresh()
    end
end)
"""
    answer = _answer(
        "Use two scripts: a server Script in ServerScriptService keeps sorted scores, and a LocalScript in "
        "StarterPlayerScripts shows the top 10 list on screen.",
        "**Server Script (ServerScriptService)**",
        _code("lua", server_code),
        "**LocalScript (StarterPlayerScripts)**",
        _code("lua", client_code),
        "The server uses OrderedDataStore for the sorted top 10 and a normal DataStore for each player's saved Coins value. "
        "It reuses an existing `leaderstats` folder and `Coins` value instead of creating duplicates, and throttles sorted-score "
        "writes to once every 6 seconds so fast coin changes do not hit DataStore limits. "
        "The client asks the server for the list through a RemoteFunction, so the client never writes scores.",
    )
    thinking = (
        "You asked for a leaderboard that shows the top 10 players. I split the design into server authority and client display: "
        "OrderedDataStore ranks scores, a RemoteFunction exposes only the read-only top list, and the LocalScript renders a ScreenGui. "
        "I added pcall around every DataStore call and a BindToClose save."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Inventory
# ---------------------------------------------------------------------------

def _inventory(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    server_code = """
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local getInventory = Instance.new("RemoteFunction")
getInventory.Name = "GetInventory"
getInventory.Parent = ReplicatedStorage

local useItem = Instance.new("RemoteEvent")
useItem.Name = "UseItem"
useItem.Parent = ReplicatedStorage

local inventories = {}

local function addItem(player, itemName, amount)
    inventories[player] = inventories[player] or {}
    inventories[player][itemName] = (inventories[player][itemName] or 0) + (amount or 1)
end

local function onPlayerAdded(player)
    inventories[player] = {}
    addItem(player, "Sword", 1)
    addItem(player, "Potion", 2)
end

getInventory.OnServerInvoke = function(player)
    local copy = {}
    for itemName, amount in pairs(inventories[player] or {}) do
        copy[itemName] = amount
    end
    return copy
end

useItem.OnServerEvent:Connect(function(player, itemName)
    if type(itemName) ~= "string" then
        return
    end
    local inventory = inventories[player]
    if not inventory or (inventory[itemName] or 0) <= 0 then
        return
    end
    inventory[itemName] -= 1
    if inventory[itemName] <= 0 then
        inventory[itemName] = nil
    end
    print(player.Name .. " used " .. itemName)
end)

Players.PlayerAdded:Connect(onPlayerAdded)
Players.PlayerRemoving:Connect(function(player)
    inventories[player] = nil
end)
for _, player in ipairs(Players:GetPlayers()) do
    onPlayerAdded(player)
end
"""
    client_code = """
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local getInventory = ReplicatedStorage:WaitForChild("GetInventory")
local useItem = ReplicatedStorage:WaitForChild("UseItem")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "InventoryGui"
screenGui.ResetOnSpawn = false
screenGui.Parent = playerGui

local frame = Instance.new("Frame")
frame.Size = UDim2.fromOffset(220, 260)
frame.Position = UDim2.new(0, 16, 1, -276)
frame.BackgroundColor3 = Color3.fromRGB(30, 30, 30)
frame.BackgroundTransparency = 0.2
frame.Parent = screenGui

local title = Instance.new("TextLabel")
title.Size = UDim2.new(1, 0, 0, 32)
title.Text = "Inventory"
title.TextColor3 = Color3.new(1, 1, 1)
title.TextScaled = true
title.BackgroundTransparency = 1
title.Parent = frame

local list = Instance.new("Frame")
list.Size = UDim2.new(1, -12, 1, -44)
list.Position = UDim2.new(0, 6, 0, 38)
list.BackgroundTransparency = 1
list.Parent = frame

local function refresh()
    for _, child in ipairs(list:GetChildren()) do
        child:Destroy()
    end
    local ok, inventory = pcall(function()
        return getInventory:InvokeServer()
    end)
    if not ok or type(inventory) ~= "table" then
        return
    end
    local orderedNames = {}
    for itemName in pairs(inventory) do
        table.insert(orderedNames, itemName)
    end
    table.sort(orderedNames)
    for index, itemName in ipairs(orderedNames) do
        local button = Instance.new("TextButton")
        button.Size = UDim2.new(1, 0, 0, 32)
        button.Position = UDim2.new(0, 0, 0, (index - 1) * 36)
        button.Text = string.format("%s x%d", itemName, inventory[itemName])
        button.TextColor3 = Color3.new(1, 1, 1)
        button.BackgroundColor3 = Color3.fromRGB(60, 90, 140)
        button.Parent = list
        button.Activated:Connect(function()
            useItem:FireServer(itemName)
            task.wait(0.1)
            refresh()
        end)
    end
    if #orderedNames == 0 then
        local empty = Instance.new("TextLabel")
        empty.Size = UDim2.new(1, 0, 0, 32)
        empty.Text = "Inventory is empty"
        empty.TextColor3 = Color3.new(1, 1, 1)
        empty.BackgroundTransparency = 1
        empty.Parent = list
    end
end

refresh()
"""
    answer = _answer(
        "Use a server Script in ServerScriptService for the real inventory data and a LocalScript in StarterPlayerScripts for the on-screen hotbar.",
        "**Server Script (ServerScriptService)**",
        _code("lua", server_code),
        "**LocalScript (StarterPlayerScripts)**",
        _code("lua", client_code),
        "The server owns each player's items and checks every use request. The client only asks for a copy and shows buttons. "
        "Every player starts with a demo Sword and two Potions so the hotbar is visible at once; edit the starter items in `onPlayerAdded`. "
        "`addItem` is local to this server Script, so call it from code inside this script, or move the inventory functions into a "
        "ModuleScript if pickups or shop scripts also need to add items.",
    )
    thinking = (
        "You asked for an inventory system. I used a server-owned table keyed by player, RemoteFunction for reading, "
        "RemoteEvent for using an item with server validation, and a LocalScript hotbar. "
        "I kept item changes on the server so a client cannot invent items."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# GUI button / shop panel
# ---------------------------------------------------------------------------

def _gui_shop_button(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
local purchaseRemote = ReplicatedStorage:FindFirstChild("PurchaseRemote") or ReplicatedStorage:FindFirstChild("PurchaseEvent")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "ShopGui"
screenGui.ResetOnSpawn = false
screenGui.Parent = playerGui

local openButton = Instance.new("TextButton")
openButton.Name = "OpenShop"
openButton.Size = UDim2.fromOffset(140, 44)
openButton.Position = UDim2.new(0, 16, 0, 16)
openButton.Text = "Shop"
openButton.TextScaled = true
openButton.Parent = screenGui

local shopFrame = Instance.new("Frame")
shopFrame.Name = "ShopFrame"
shopFrame.Size = UDim2.fromOffset(300, 240)
shopFrame.Position = UDim2.new(0.5, -150, 0.5, -120)
shopFrame.BackgroundColor3 = Color3.fromRGB(30, 30, 36)
shopFrame.Visible = false
shopFrame.Parent = screenGui

local title = Instance.new("TextLabel")
title.Size = UDim2.new(1, -60, 0, 36)
title.Position = UDim2.new(0, 12, 0, 8)
title.Text = "Shop"
title.TextColor3 = Color3.new(1, 1, 1)
title.TextScaled = true
title.BackgroundTransparency = 1
title.Parent = shopFrame

local items = { "SpeedBoost", "Sword", "Shield" }
for index, itemName in ipairs(items) do
    local itemButton = Instance.new("TextButton")
    itemButton.Size = UDim2.new(1, -24, 0, 42)
    itemButton.Position = UDim2.new(0, 12, 0, 48 + (index - 1) * 48)
    itemButton.Text = "Buy " .. itemName
    itemButton.TextScaled = true
    itemButton.Parent = shopFrame
    itemButton.Activated:Connect(function()
        if purchaseRemote and purchaseRemote:IsA("RemoteEvent") then
            purchaseRemote:FireServer(itemName)
        else
            warn("Add a RemoteEvent named PurchaseRemote to ReplicatedStorage to connect this shop to a server.")
        end
    end)
end

local closeButton = Instance.new("TextButton")
closeButton.Size = UDim2.fromOffset(36, 30)
closeButton.Position = UDim2.new(1, -42, 0, 8)
closeButton.Text = "X"
closeButton.Parent = shopFrame

openButton.Activated:Connect(function()
    shopFrame.Visible = not shopFrame.Visible
end)
closeButton.Activated:Connect(function()
    shopFrame.Visible = false
end)
"""
    answer = _answer(
        "Place this LocalScript in StarterPlayerScripts. It builds a ScreenGui with a Shop button that opens and closes the shop panel; "
        "TextButtons use `Activated`, so the same button works with mouse, touch and gamepad.",
        _code("lua", code),
        "Each Buy button fires the server RemoteEvent named `PurchaseRemote` (or `PurchaseEvent` if that is the name you already use) "
        "with the item name. The server must check the price and coins before granting an item. "
        "If your shop uses another RemoteEvent name, change the `purchaseRemote` line to match it.",
    )
    thinking = (
        "You asked for a GUI button that opens a shop. I built the panel on the client with a toggle button and close button, "
        "used Activated so touch works, and connected item buttons to the existing server RemoteEvent instead of trusting the client with purchases."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Touch / mobile
# ---------------------------------------------------------------------------

def _mobile_detect(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local UserInputService = game:GetService("UserInputService")

local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "DeviceHintGui"
screenGui.ResetOnSpawn = false
screenGui.Parent = playerGui

local label = Instance.new("TextLabel")
label.Size = UDim2.fromOffset(220, 36)
label.Position = UDim2.new(0, 16, 0, 16)
label.BackgroundColor3 = Color3.fromRGB(20, 20, 20)
label.BackgroundTransparency = 0.3
label.TextColor3 = Color3.new(1, 1, 1)
label.TextScaled = true
label.Parent = screenGui

local function updateHint(inputType)
    local onTouchDevice = UserInputService.TouchEnabled and not UserInputService.KeyboardEnabled
    local usingTouch = inputType == nil or inputType == Enum.UserInputType.Touch
    if onTouchDevice or (UserInputService.TouchEnabled and usingTouch) then
        label.Text = "Touch controls active"
    else
        label.Text = "Keyboard and mouse active"
    end
end

updateHint(nil)
UserInputService.LastInputTypeChanged:Connect(updateHint)
"""
    answer = _answer(
        "Place this LocalScript in StarterPlayerScripts. It checks the device once, then listens for input changes so a hybrid tablet or laptop updates its hint.",
        _code("lua", code),
        "`UserInputService.TouchEnabled` is true on phones and tablets, while `KeyboardEnabled` tells you whether a physical keyboard is present. "
        "Use the same condition to switch UI sizes or show touch-only buttons. For an action button, bind it with `ContextActionService:BindAction(..., true, ...)`; the `true` adds a touch button.",
    )
    thinking = (
        "You asked how to detect mobile players. I combined TouchEnabled and KeyboardEnabled for the device type, "
        "then added LastInputTypeChanged so a device that switches between touch and keyboard is handled correctly."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Part disappear and kill brick
# ---------------------------------------------------------------------------

def _part_disappear(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local part = script.Parent
local RESPAWN_SECONDS = 5
local busy = false

local function onTouched(hit)
    if busy then
        return
    end
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    busy = true
    part.Transparency = 1
    part.CanCollide = false
    task.wait(RESPAWN_SECONDS)
    part.Transparency = 0
    part.CanCollide = true
    busy = false
end

part.Touched:Connect(onTouched)
"""
    reward = bool(flags.get("reward"))
    if reward:
        code = code.replace(
            "local part = script.Parent\nlocal RESPAWN_SECONDS = 5\nlocal busy = false\n",
            "local Players = game:GetService(\"Players\")\nlocal part = script.Parent\nlocal RESPAWN_SECONDS = 5\nlocal busy = false\n\n"
            "local function addCoin(player)\n"
            "    local leaderstats = player:FindFirstChild(\"leaderstats\")\n"
            "    if not leaderstats then\n"
            "        leaderstats = Instance.new(\"Folder\")\n"
            "        leaderstats.Name = \"leaderstats\"\n"
            "        leaderstats.Parent = player\n"
            "    end\n"
            "    local coins = leaderstats:FindFirstChild(\"Coins\")\n"
            "    if not coins then\n"
            "        coins = Instance.new(\"IntValue\")\n"
            "        coins.Name = \"Coins\"\n"
            "        coins.Parent = leaderstats\n"
            "    end\n"
            "    coins.Value += 1\n"
            "end\n",
        )
        code = code.replace(
            "    busy = true\n    part.Transparency = 1",
            "    local player = Players:GetPlayerFromCharacter(character)\n"
            "    if player then\n"
            "        addCoin(player)\n"
            "    end\n"
            "    busy = true\n    part.Transparency = 1",
        )
    reward_note = " Each successful touch also gives the player 1 coin in a server-owned `leaderstats` Coins value." if reward else ""
    answer = _answer(
        "Place this server Script directly inside the Part. Set the Part's `Anchored` property to true.",
        _code("lua", code),
        "When a character touches the Part, it turns invisible and non-colliding for 5 seconds, then comes back. "
        "The `busy` flag is a debounce so one touch cannot trigger the effect many times." + reward_note +
        " If you want it gone for good, replace the respawn lines with `part:Destroy()`.",
    )
    thinking = (
        "You asked for a Part that disappears when touched. I put the Script inside the Part, checked that a live "
        "Humanoid touched it, added a debounce, and made it reappear so the player cannot fall through a missing path forever."
        + (" I also added the coin reward into the same Touched handler so one debounced touch gives 1 coin." if reward else "")
    )
    return answer, thinking


def _kill_brick_point(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local part = script.Parent
local lastKill = {}

local function addPoint(player)
    local leaderstats = player:FindFirstChild("leaderstats")
    if not leaderstats then
        leaderstats = Instance.new("Folder")
        leaderstats.Name = "leaderstats"
        leaderstats.Parent = player
    end
    local points = leaderstats:FindFirstChild("Points")
    if not points then
        points = Instance.new("IntValue")
        points.Name = "Points"
        points.Parent = leaderstats
    end
    points.Value += 1
end

part.Touched:Connect(function(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local player = Players:GetPlayerFromCharacter(character)
    if not player then
        return
    end
    local now = os.clock()
    if lastKill[player] and now - lastKill[player] < 0.5 then
        return
    end
    lastKill[player] = now
    humanoid.Health = 0
    addPoint(player)
end)

Players.PlayerRemoving:Connect(function(player)
    lastKill[player] = nil
end)
"""
    answer = _answer(
        "Place this server Script directly inside the kill Part. Set the Part's `Anchored` property to true.",
        _code("lua", code),
        "When a live player character touches the Part, the server sets the Humanoid's health to 0 and adds 1 to a "
        "`Points` value in that player's `leaderstats`. A short per-player guard stops one touch from scoring many times. "
        "The Script creates `leaderstats` and `Points` if they do not exist yet.",
    )
    thinking = (
        "You asked for a kill brick that gives a point. I used a server Script inside the Part, made the server change "
        "Humanoid.Health so the client cannot block it, and incremented a server-owned leaderstats value with a debounce."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Safe zone, keycard door, teleport pad
# ---------------------------------------------------------------------------

def _safe_zone(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local zone = workspace:WaitForChild("SafeZone")
local DAMAGE_PER_SECOND = 10
local TICK_SECONDS = 1
local elapsed = 0

RunService.Heartbeat:Connect(function(dt)
    elapsed += dt
    if elapsed < TICK_SECONDS then
        return
    end
    elapsed = 0
    local zoneSize = zone.Size
    local zoneCFrame = zone.CFrame
    for _, player in ipairs(Players:GetPlayers()) do
        local character = player.Character
        local humanoid = character and character:FindFirstChildOfClass("Humanoid")
        local root = character and character:FindFirstChild("HumanoidRootPart")
        if humanoid and root and humanoid.Health > 0 then
            local offset = zoneCFrame:PointToObjectSpace(root.Position)
            local inside = math.abs(offset.X) <= zoneSize.X / 2
                and math.abs(offset.Y) <= zoneSize.Y / 2
                and math.abs(offset.Z) <= zoneSize.Z / 2
            if not inside then
                humanoid:TakeDamage(DAMAGE_PER_SECOND)
            end
        end
    end
end)
"""
    answer = _answer(
        "Place this server Script in ServerScriptService, then make a Part named `SafeZone` in Workspace and stretch it over the safe area.",
        _code("lua", code),
        "The script converts each player's root position into the Part's local space and checks whether it is inside the box. "
        "Players outside take 10 damage each second on the server, so a client cannot cancel it. "
        "Rename the Part or change `DAMAGE_PER_SECOND` if you want a different behavior.",
    )
    thinking = (
        "You asked for a safe zone that damages players outside. I avoided relying on Touched edges and used a timed "
        "box test in the Part's local space, because it handles jumping, lag and moving zones cleanly."
    )
    return answer, thinking


def _keycard_door(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local TweenService = game:GetService("TweenService")
local door = script.Parent
local open = false

local prompt = door:FindFirstChildOfClass("ProximityPrompt")
if not prompt then
    prompt = Instance.new("ProximityPrompt")
    prompt.ActionText = "Open"
    prompt.ObjectText = "Keycard Door"
    prompt.HoldDuration = 0.5
    prompt.MaxActivationDistance = 8
    prompt.Parent = door
end

local function hasKeycard(player)
    local character = player.Character
    if character then
        for _, item in ipairs(character:GetChildren()) do
            if item:IsA("Tool") and item.Name == "Keycard" then
                return true
            end
        end
    end
    local backpack = player:FindFirstChildOfClass("Backpack")
    if backpack then
        for _, item in ipairs(backpack:GetChildren()) do
            if item:IsA("Tool") and item.Name == "Keycard" then
                return true
            end
        end
    end
    return false
end

prompt.Triggered:Connect(function(player)
    if open then
        return
    end
    if not hasKeycard(player) then
        prompt.ActionText = "Keycard needed"
        task.wait(1.5)
        prompt.ActionText = "Open"
        return
    end
    open = true
    local closedCFrame = door.CFrame
    local openCFrame = closedCFrame * CFrame.Angles(0, math.rad(90), 0)
    local tween = TweenService:Create(door, TweenInfo.new(0.6, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), { CFrame = openCFrame })
    tween:Play()
    tween.Completed:Wait()
    task.wait(3)
    TweenService:Create(door, TweenInfo.new(0.6), { CFrame = closedCFrame }):Play()
    task.wait(0.7)
    open = false
end)
"""
    answer = _answer(
        "Place this server Script inside the door Part. Set the door's `Anchored` property to true and add a Tool named `Keycard` to StarterPack.",
        _code("lua", code),
        "The script adds a ProximityPrompt if the door lacks one. When a player interacts, the server checks their character and Backpack "
        "for a Tool named `Keycard`, then rotates the door open for 3 seconds with TweenService. If the card is missing, the prompt briefly says it is needed.",
    )
    thinking = (
        "You asked for a keycard door. I checked for the keycard on the server, used ProximityPrompt so it works on mobile, "
        "and tweened the anchored door instead of moving the character through it."
    )
    return answer, thinking


def _teleport_pad(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local pad = script.Parent
local destination = workspace:WaitForChild("TeleportDestination")
local sound = pad:FindFirstChildOfClass("Sound")
local COOLDOWN_SECONDS = 2
local lastUsed = {}

local function onTouched(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local player = Players:GetPlayerFromCharacter(character)
    if not player then
        return
    end
    local now = os.clock()
    if lastUsed[player] and now - lastUsed[player] < COOLDOWN_SECONDS then
        return
    end
    lastUsed[player] = now
    if sound then
        sound:Play()
    end
    character:PivotTo(destination.CFrame * CFrame.new(0, 4, 0))
end

pad.Touched:Connect(onTouched)
Players.PlayerRemoving:Connect(function(player)
    lastUsed[player] = nil
end)
"""
    extra_sound = (
        "Add a Sound object inside the pad Part; the script plays it on each teleport."
        if flags.get("sound")
        else "If you want a sound, add a Sound object inside the pad; the script already plays one when it exists."
    )
    answer = _answer(
        "Place this server Script inside the teleport pad Part. Add a Part named `TeleportDestination` in Workspace, and set both Parts to `Anchored`.",
        _code("lua", code),
        "When a live player touches the pad, the script checks a per-player cooldown, plays the Sound if one is inside the pad, "
        f"and moves the character above the destination with PivotTo. {extra_sound} The cooldown is {2} seconds and can be changed with `COOLDOWN_SECONDS`.",
    )
    thinking = (
        "You asked for a teleport pad. I used a server Script with a per-player cooldown, PivotTo for the whole character, "
        "and an optional Sound inside the pad so the teleport cannot be triggered repeatedly by one touch."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Tools: flashlight, projectile
# ---------------------------------------------------------------------------

def _flashlight_tool(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local tool = script.Parent
local handle = tool:WaitForChild("Handle")

local light = handle:FindFirstChildOfClass("SpotLight")
if not light then
    light = Instance.new("SpotLight")
    light.Brightness = 3
    light.Range = 30
    light.Angle = 60
    light.Face = Enum.NormalId.Front
    light.Enabled = false
    light.Parent = handle
end

tool.Activated:Connect(function()
    light.Enabled = not light.Enabled
end)

tool.Unequipped:Connect(function()
    light.Enabled = false
end)
"""
    answer = _answer(
        "Place this server Script inside the Tool, and make sure the Tool has a Part named `Handle`.",
        _code("lua", code),
        "Activating the tool toggles a SpotLight on the Handle. The light is created on the server, so every player sees it, "
        "and it turns off when the tool is unequipped. Activated works with mouse click, tap and gamepad.",
    )
    thinking = (
        "You asked for a flashlight tool. I put a server Script inside the Tool, attached a SpotLight to the Handle, "
        "and toggled it with Tool.Activated so it works on each device."
    )
    return answer, thinking


def _jump_pad(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local pad = script.Parent
local JUMP_SPEED = 95
local COOLDOWN_SECONDS = 0.5
local lastJump = {}

pad.Touched:Connect(function(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local root = character:FindFirstChild("HumanoidRootPart")
    if not root then
        return
    end
    local now = os.clock()
    if lastJump[character] and now - lastJump[character] < COOLDOWN_SECONDS then
        return
    end
    lastJump[character] = now
    humanoid:ChangeState(Enum.HumanoidStateType.Jumping)
    root.AssemblyLinearVelocity = Vector3.new(root.AssemblyLinearVelocity.X, JUMP_SPEED, root.AssemblyLinearVelocity.Z)
end)
"""
    answer = _answer(
        "Place this server Script inside the jump pad Part. Keep the Part Anchored and raise it slightly above the floor, like the speed pad.",
        _code("lua", code),
        "When a character touches the pad, the server sends their Humanoid into the jumping state and sets their upward velocity to `JUMP_SPEED`, "
        "so the launch works with both the JumpPower and JumpHeight jump modes. A short per-character cooldown stops the Touched event from firing twice.",
    )
    thinking = (
        "You asked for a jump pad. I put a server Script inside the Part and connected Touched to set the character's HumanoidRootPart upward "
        "AssemblyLinearVelocity with a per-character cooldown, which works for every jump mode."
    )
    return answer, thinking


def _coin_pickup(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    amount = 10
    match = re.search(
        r"\b(?:gives?|adds?|rewards?|worth)\s+(?:the\s+player\s+|you\s+)?(\d{1,5})\s*(?:coins?|cash|money|gold|points?)\b",
        request,
        re.I,
    )
    if match:
        amount = max(1, min(10000, int(match.group(1))))
    has_coin = bool(re.search(r"\bcoins?\b", request, re.I))
    stat = "Coins"
    if re.search(r"\bpoints?\b", request, re.I) and not has_coin:
        stat = "Points"
    elif re.search(r"\bcash\b|\bmoney\b", request, re.I) and not has_coin:
        stat = "Cash"
    if re.search(r"\bores?\b", request, re.I):
        thing = "ore"
    elif re.search(r"\bgems?\b", request, re.I):
        thing = "gem"
    elif stat == "Coins":
        thing = "coin"
    else:
        thing = "pickup"
    code = f"""
local Players = game:GetService("Players")
local pickup = script.Parent
local AMOUNT = {amount}
local STAT_NAME = "{stat}"
local RESPAWN_SECONDS = 10
local busy = false

local function giveReward(player)
    local leaderstats = player:FindFirstChild("leaderstats")
    if not leaderstats then
        leaderstats = Instance.new("Folder")
        leaderstats.Name = "leaderstats"
        leaderstats.Parent = player
    end
    local stat = leaderstats:FindFirstChild(STAT_NAME)
    if not stat then
        stat = Instance.new("IntValue")
        stat.Name = STAT_NAME
        stat.Parent = leaderstats
    end
    stat.Value += AMOUNT
end

pickup.Touched:Connect(function(hit)
    if busy then
        return
    end
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local player = Players:GetPlayerFromCharacter(character)
    if not player then
        return
    end
    busy = true
    giveReward(player)
    pickup.Transparency = 1
    pickup.CanCollide = false
    task.wait(RESPAWN_SECONDS)
    pickup.Transparency = 0
    pickup.CanCollide = true
    busy = false
end)
"""
    answer = _answer(
        f"Place this server Script inside the {thing} Part. Set the Part's `Anchored` property to true and keep it slightly raised so players can touch it.",
        _code("lua", code),
        f"When a player touches the {thing}, the server adds {amount} to their `leaderstats` {stat} value (it creates the folder and value if missing), "
        f"hides the {thing} for 10 seconds, then shows it again. The `busy` flag stops one touch from paying out many times, and only the server changes the value.",
    )
    thinking = (
        f"You asked for a {thing} pickup. I put a server Script inside the {thing} Part that gives {amount} {stat} in a server-owned leaderstats value on touch, "
        f"hides the {thing}, and respawns it after a short wait."
    )
    return answer, thinking


def _health_pack(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local pack = script.Parent
local HEAL_AMOUNT = 40
local RESPAWN_SECONDS = 12
local busy = false

pack.Touched:Connect(function(hit)
    if busy then
        return
    end
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 or humanoid.Health >= humanoid.MaxHealth then
        return
    end
    busy = true
    humanoid.Health = math.min(humanoid.MaxHealth, humanoid.Health + HEAL_AMOUNT)
    pack.Transparency = 1
    pack.CanCollide = false
    task.wait(RESPAWN_SECONDS)
    pack.Transparency = 0
    pack.CanCollide = true
    busy = false
end)
"""
    answer = _answer(
        "Place this server Script inside the health pack Part. Set the Part's `Anchored` property to true.",
        _code("lua", code),
        "When a hurt player touches the pack, the server heals their Humanoid by 40 (never above `MaxHealth`), hides the pack for 12 seconds, then "
        "brings it back. Healthy players do not waste the pack, and the server owns the health change.",
    )
    thinking = (
        "You asked for a health pack. I put a server Script inside the pack Part that heals a hurt Humanoid on touch, then hides and respawns the pack."
    )
    return answer, thinking


def _health_regen(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    rate_match = re.search(r"\b(\d{1,4})\s*(?:hp|health)\s*(?:per|/|a|every)\s*(?:second|sec|s)\b", request, re.I)
    rate = max(1, min(500, int(rate_match.group(1)))) if rate_match else 2
    code = f"""
local Players = game:GetService("Players")
local REGEN_PER_SECOND = {rate}

local function watchCharacter(character)
    local humanoid = character:WaitForChild("Humanoid")
    task.spawn(function()
        while character.Parent and humanoid.Health > 0 do
            task.wait(1)
            if humanoid.Health > 0 and humanoid.Health < humanoid.MaxHealth then
                humanoid.Health = math.min(humanoid.MaxHealth, humanoid.Health + REGEN_PER_SECOND)
            end
        end
    end)
end

local function onPlayerAdded(player)
    player.CharacterAdded:Connect(watchCharacter)
    if player.Character then
        watchCharacter(player.Character)
    end
end

Players.PlayerAdded:Connect(onPlayerAdded)
for _, player in Players:GetPlayers() do
    onPlayerAdded(player)
end
"""
    answer = _answer(
        "Place this server Script in ServerScriptService. Every player heals a little each second until they reach full health.",
        _code("lua", code),
        f"Each living character gets {rate} health back per second while hurt; dead players and full-health players are skipped. The server changes "
        "`Humanoid.Health`, so every client sees the same value. Roblox characters also have the default health regen script, so this script sets the "
        "custom rate: change `REGEN_PER_SECOND` to tune it, and keep health changes on the server.",
    )
    thinking = (
        f"You asked for a health regen script. I made a server Script in ServerScriptService that heals each living character {rate} HP per second with Humanoid.Health."
    )
    return answer, thinking


def _touch_door(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local TweenService = game:GetService("TweenService")
local door = script.Parent
local OPEN_HEIGHT = 7
local OPEN_SECONDS = 0.4
local STAY_OPEN_SECONDS = 2
local closedCFrame = door.CFrame
local openCFrame = closedCFrame * CFrame.new(0, OPEN_HEIGHT, 0)
local openInfo = TweenInfo.new(OPEN_SECONDS, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)
local closeInfo = TweenInfo.new(OPEN_SECONDS, Enum.EasingStyle.Quad, Enum.EasingDirection.InOut)
local busy = false

door.Touched:Connect(function(hit)
    if busy then
        return
    end
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    busy = true
    local openTween = TweenService:Create(door, openInfo, { CFrame = openCFrame })
    openTween:Play()
    openTween.Completed:Wait()
    task.wait(STAY_OPEN_SECONDS)
    local closeTween = TweenService:Create(door, closeInfo, { CFrame = closedCFrame })
    closeTween:Play()
    closeTween.Completed:Wait()
    busy = false
end)
"""
    answer = _answer(
        "Place this server Script inside the door Part. Set the door's `Anchored` property to true. The Script remembers the door's closed position when the server starts.",
        _code("lua", code),
        "When a player touches the door, it slides up 7 studs with TweenService, waits 2 seconds, then slides back down. The `busy` flag keeps the door from "
        "restarting mid-move. For a locked door, use the keycard recipe instead.",
    )
    thinking = (
        "You asked for a door that opens when touched. I put a server Script inside the door Part that tweens it up on touch, waits, then closes it again."
    )
    return answer, thinking


def _damage_trap(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local trap = script.Parent
local DAMAGE = 25
local COOLDOWN_SECONDS = 2
local lastHit = {}

trap.Touched:Connect(function(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local now = os.clock()
    if lastHit[character] and now - lastHit[character] < COOLDOWN_SECONDS then
        return
    end
    lastHit[character] = now
    humanoid:TakeDamage(DAMAGE)
end)
"""
    answer = _answer(
        "Place this server Script inside the trap Part. Set the Part's `Anchored` property to true.",
        _code("lua", code),
        "When a character touches the trap, the server calls `TakeDamage(25)` on their Humanoid. A per-character cooldown of 2 seconds stops the Touched "
        "event from draining health in one frame, so a player loses 25 health per touch.",
    )
    thinking = (
        "You asked for a trap that damages players. I put a server Script inside the trap Part that calls TakeDamage on touch with a per-character cooldown."
    )
    return answer, thinking


def _checkpoint(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local checkpoint = script.Parent
local respawns = {}

local function onCharacterAdded(player, character)
    local saved = respawns[player]
    if not saved then
        return
    end
    task.wait(0.2)
    if character.Parent then
        character:PivotTo(saved + Vector3.new(0, 4, 0))
    end
end

local function onPlayerAdded(player)
    player.CharacterAdded:Connect(function(character)
        onCharacterAdded(player, character)
    end)
    if player.Character then
        onCharacterAdded(player, player.Character)
    end
end

for _, player in Players:GetPlayers() do
    onPlayerAdded(player)
end
Players.PlayerAdded:Connect(onPlayerAdded)
Players.PlayerRemoving:Connect(function(player)
    respawns[player] = nil
end)

checkpoint.Touched:Connect(function(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local player = Players:GetPlayerFromCharacter(character)
    if not player then
        return
    end
    respawns[player] = checkpoint.CFrame
end)
"""
    answer = _answer(
        "Place this server Script inside the checkpoint Part. Set the Part's `Anchored` property to true and raise it slightly above the floor.",
        _code("lua", code),
        "When a player touches the checkpoint, the server remembers that player's checkpoint position. After the character respawns (`CharacterAdded`), the "
        "Script moves the character to the saved checkpoint 0.2 seconds after spawn. It does not add a SpawnLocation, so the place's own spawn points "
        "keep working as before. Add more copies of the Part and Script for more stages.",
    )
    thinking = (
        "You asked for a checkpoint. I put a server Script inside the checkpoint Part that saves the touched position per player and moves the character "
        "there on respawn with PivotTo, without adding a SpawnLocation to the place."
    )
    return answer, thinking


def _ladder(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Workspace = game:GetService("Workspace")
local base = script.Parent
local HEIGHT = 24
local WIDTH = 2

local old = Workspace:FindFirstChild("ForgeLadder")
if old then
    old:Destroy()
end

local ladder = Instance.new("Model")
ladder.Name = "ForgeLadder"

local rungCount = math.floor(HEIGHT / 2)
for index = 0, rungCount - 1 do
    local truss = Instance.new("TrussPart")
    truss.Name = "Rung" .. tostring(index + 1)
    truss.Anchored = true
    truss.Size = Vector3.new(WIDTH, 2, 2)
    truss.CFrame = base.CFrame * CFrame.new(0, 1 + index * 2, 0)
    truss.Parent = ladder
end

ladder.Parent = Workspace
print("Ladder built with " .. tostring(rungCount) .. " climbable truss rungs")
"""
    answer = _answer(
        "Place this server Script inside a Part named `LadderBase` at the foot of the ladder, and set the Part's `Anchored` property to true.",
        _code("lua", code),
        "Roblox characters climb `TrussPart` objects like a ladder. The Script stacks 12 anchored truss rungs (24 studs tall) above the base Part in a "
        "Model named `ForgeLadder`, and rebuilds it cleanly if you run the Script again. Raise `HEIGHT` for a taller ladder or rotate the base Part to "
        "place the ladder against a wall.",
    )
    thinking = (
        "You asked for a ladder. I made a server Script that stacks anchored TrussPart rungs above a base Part, because TrussParts are what Roblox characters climb."
    )
    return answer, thinking


def _moving_platform(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    dist_match = re.search(r"\b(\d{1,3})\s*studs?\b", request, re.I)
    distance = max(2, min(200, int(dist_match.group(1)))) if dist_match else 20
    vertical = bool(re.search(r"\b(?:up|vertical|lift|elevator|higher|lower)\b", request, re.I))
    if not vertical and re.search(r"\b(?:sideways|left|right)\b", request, re.I):
        offset = f"Vector3.new({distance}, 0, 0)"
    elif not vertical and re.search(r"\b(?:forward|back(?:ward)?s?)\b", request, re.I):
        offset = f"Vector3.new(0, 0, {distance})"
    else:
        offset = f"Vector3.new(0, {distance}, 0)"
    code = f"""
local TweenService = game:GetService("TweenService")
local platform = script.Parent
local OFFSET = {offset}
local MOVE_TIME = 3

local startCFrame = platform.CFrame
local info = TweenInfo.new(MOVE_TIME, Enum.EasingStyle.Sine, Enum.EasingDirection.InOut, -1, true)
local move = TweenService:Create(platform, info, {{ CFrame = startCFrame + OFFSET }})
move:Play()
"""
    answer = _answer(
        "Place this server Script inside the Part you want to move. Set the Part's `Anchored` property to true and keep it above the ground.",
        _code("lua", code),
        f"The platform slides {distance} studs away from its starting position and back in a smooth loop. `MOVE_TIME` is the seconds for one way, `-1` repeats "
        "forever and `true` plays the tween in reverse on the way back. The tween moves the real Part on the server, so all clients see the same motion and "
        "players can stand on it. Change `OFFSET` for another direction or distance, and keep the Part `Anchored` so physics does not pull it down.",
    )
    thinking = (
        f"You asked for a moving platform. I put a server Script inside the Part that tweens its CFrame {distance} studs and back forever with TweenService."
    )
    return answer, thinking


def _conveyor_belt(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    speed_match = re.search(
        r"\bspeed\s*(?:of\s*)?(\d{1,3})\b|\b(\d{1,3})\s*(?:speed|studs?\s*(?:per|/)\s*s(?:ec(?:ond)?)?)\b",
        request,
        re.I,
    )
    speed = 12
    if speed_match:
        speed = max(2, min(100, int(speed_match.group(1) or speed_match.group(2))))
    code = f"""
local RunService = game:GetService("RunService")
local belt = script.Parent
local SPEED = {speed}

RunService.Heartbeat:Connect(function()
    local direction = belt.CFrame.LookVector
    local zone = belt.CFrame * CFrame.new(0, 2, 0)
    local size = belt.Size + Vector3.new(0, 4, 0)
    for _, part in workspace:GetPartBoundsInBox(zone, size) do
        if part ~= belt then
            local character = part.Parent
            local root = character and character:FindFirstChild("HumanoidRootPart")
            if part == root then
                part.AssemblyLinearVelocity = Vector3.new(direction.X * SPEED, part.AssemblyLinearVelocity.Y, direction.Z * SPEED)
            elseif not root and not part.Anchored then
                part.AssemblyLinearVelocity = Vector3.new(direction.X * SPEED, part.AssemblyLinearVelocity.Y, direction.Z * SPEED)
            end
        end
    end
end)
"""
    answer = _answer(
        "Place this server Script inside the conveyor Part. Set the Part's `Anchored` property to true and rotate it so its front faces the direction players and drops should move.",
        _code("lua", code),
        f"Every frame on the server, the Script finds the parts inside a low box above the belt. When it finds a player's `HumanoidRootPart`, it sets that part's horizontal "
        f"velocity to the belt's front direction (`LookVector`) times `SPEED` ({speed} studs per second), keeping vertical speed so gravity and jumping still work. It "
        "gives loose, unanchored Parts on the belt, such as ore drops, the same push, and it leaves anchored parts alone. The Part must be `Anchored`, and its front is the "
        "direction of travel: rotate the Part or use the Move tool's arrow to aim the belt.",
    )
    thinking = (
        f"You asked for a conveyor belt. I put a server Script inside the Part that finds characters and loose parts above the belt each Heartbeat and pushes them along the Part's LookVector at {speed} studs per second."
    )
    return answer, thinking


def _spinner_part(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    degrees = re.search(r"\b(\d{1,3})\s*(?:degrees?|°)", request, re.I)
    if degrees:
        turn = max(1, min(360, int(degrees.group(1))))
        code = f"""
local part = script.Parent
local TURN_DEGREES = {turn}

part.CFrame = part.CFrame * CFrame.Angles(0, math.rad(TURN_DEGREES), 0)
"""
        answer = _answer(
            "Place this server Script inside the Part. It turns the Part once by the angle you asked for.",
            _code("lua", code),
            f"The Script multiplies the Part's `CFrame` by `CFrame.Angles(0, math.rad(TURN_DEGREES), 0)`, which turns it {turn} degrees around its vertical (Y) axis. "
            "Keep the Part `Anchored` so it stays where you put it. Put the angle in the first argument for a forward roll (X axis) or the third for a side roll (Z axis).",
        )
        thinking = f"You asked for a part that turns {turn} degrees. I put a server Script inside the Part that turns it once with CFrame.Angles."
        return answer, thinking
    code = """
local RunService = game:GetService("RunService")
local part = script.Parent
local SPIN_SPEED = 60

RunService.Heartbeat:Connect(function(dt)
    part.CFrame = part.CFrame * CFrame.Angles(0, math.rad(SPIN_SPEED) * dt, 0)
end)
"""
    answer = _answer(
        "Place this server Script inside the Part. Set the Part's `Anchored` property to true.",
        _code("lua", code),
        "`RunService.Heartbeat` runs every frame and passes `dt`, the seconds since the last frame. The Script multiplies the Part's `CFrame` by "
        "`CFrame.Angles(0, math.rad(SPIN_SPEED) * dt, 0)`, which spins it 60 degrees per second around its vertical (Y) axis. Put the angle in the first argument "
        "for a forward roll (X axis) or the third for a side roll (Z axis); the server moves the Part, so every client sees the same spin.",
    )
    thinking = "You asked for a spinning part. I put a server Script inside the Part that turns it every Heartbeat with CFrame.Angles."
    return answer, thinking


def _sword_tool(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local tool = script.Parent
local handle = tool:WaitForChild("Handle")
local DAMAGE = 35
local COOLDOWN_SECONDS = 0.6
local lastHit = {}

handle.Touched:Connect(function(hit)
    local owner = tool.Parent
    if not owner or not owner:IsA("Model") then
        return
    end
    if not owner:FindFirstChildOfClass("Humanoid") then
        return
    end
    if hit:IsDescendantOf(owner) then
        return
    end
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local now = os.clock()
    if lastHit[character] and now - lastHit[character] < COOLDOWN_SECONDS then
        return
    end
    lastHit[character] = now
    humanoid:TakeDamage(DAMAGE)
end)
"""
    answer = _answer(
        "Place this server Script inside the Tool, and make sure the Tool has a Part named `Handle`.",
        _code("lua", code),
        "When the sword is equipped and its Handle touches another character, the server takes `DAMAGE` health from that Humanoid. "
        "The per-character cooldown stops one swing from hitting many times, and the hit is skipped for the wielder and for unequipped swords. "
        "Damage is handled on the server, so no RemoteEvent is needed.",
    )
    thinking = (
        "You asked for a sword tool. I put a server Script inside the Tool and connected Handle.Touched to a damage handler with "
        "a per-character cooldown and an equipped check, so a swing hurts another character once and never the wielder."
    )
    return answer, thinking


def _projectile_tool(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local Debris = game:GetService("Debris")
local tool = script.Parent
local handle = tool:WaitForChild("Handle")
local SPEED = 120
local DAMAGE = 25
local COOLDOWN_SECONDS = 0.35
local lastFired = 0

local function onActivated()
    if os.clock() - lastFired < COOLDOWN_SECONDS then
        return
    end
    lastFired = os.clock()
    local ownerCharacter = tool.Parent:IsA("Model") and tool.Parent or nil
    local projectile = Instance.new("Part")
    projectile.Name = "Projectile"
    projectile.Shape = Enum.PartType.Ball
    projectile.Size = Vector3.new(1, 1, 1)
    projectile.Material = Enum.Material.Neon
    projectile.Color = Color3.fromRGB(255, 220, 80)
    projectile.Anchored = false
    projectile.CanCollide = false
    projectile.CFrame = handle.CFrame * CFrame.new(0, 0, -2)
    projectile.AssemblyLinearVelocity = handle.CFrame.LookVector * SPEED
    projectile.Parent = workspace
    Debris:AddItem(projectile, 4)
    projectile.Touched:Connect(function(hit)
        if ownerCharacter and hit:IsDescendantOf(ownerCharacter) then
            return
        end
        local character = hit.Parent
        local humanoid = character and character:FindFirstChildOfClass("Humanoid")
        if humanoid and humanoid.Health > 0 then
            humanoid:TakeDamage(DAMAGE)
        end
        projectile:Destroy()
    end)
end

tool.Activated:Connect(onActivated)
"""
    answer = _answer(
        "Place this server Script inside the Tool and give the Tool a Part named `Handle`. Point the Handle along the direction you want to fire; `LookVector` is the Handle's front direction.",
        _code("lua", code),
        "Activating the tool spawns a small neon Part at the Handle and launches it forward with AssemblyLinearVelocity. "
        "The server applies damage and ignores hits on the owner's own character. A cooldown blocks rapid fire and Debris removes old projectiles.",
    )
    thinking = (
        "You asked for a projectile from a tool. I created the projectile on the server, launched it along the Handle's "
        "LookVector, filtered the owner's character, and added a cooldown plus Debris cleanup."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Pet, teams, day/night, NPC, waves
# ---------------------------------------------------------------------------

def _pet_follow(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")

local pets = {}

local function makePet(player)
    local character = player.Character
    local root = character and character:FindFirstChild("HumanoidRootPart")
    if not root then
        return
    end
    if pets[player] then
        pets[player]:Destroy()
    end
    local model = Instance.new("Model")
    model.Name = player.Name .. "_Pet"
    local body = Instance.new("Part")
    body.Name = "Body"
    body.Shape = Enum.PartType.Ball
    body.Size = Vector3.new(2, 2, 2)
    body.Material = Enum.Material.Neon
    body.Color = Color3.fromRGB(120, 220, 255)
    body.Anchored = true
    body.CanCollide = false
    body.Parent = model
    model.PrimaryPart = body
    model.Parent = workspace
    pets[player] = model
end

local function onPlayerAdded(player)
    player.CharacterAdded:Connect(function()
        task.wait(0.5)
        makePet(player)
    end)
    if player.Character then
        makePet(player)
    end
end

Players.PlayerAdded:Connect(onPlayerAdded)
for _, player in ipairs(Players:GetPlayers()) do
    onPlayerAdded(player)
end
Players.PlayerRemoving:Connect(function(player)
    if pets[player] then
        pets[player]:Destroy()
        pets[player] = nil
    end
end)

RunService.Heartbeat:Connect(function(dt)
    for player, pet in pairs(pets) do
        local character = player.Character
        local root = character and character:FindFirstChild("HumanoidRootPart")
        local body = pet.PrimaryPart
        if root and body then
            local target = root.CFrame * CFrame.new(0, -1, 4)
            body.CFrame = body.CFrame:Lerp(target, math.clamp(dt * 6, 0, 1))
        else
            pet:Destroy()
            pets[player] = nil
        end
    end
end)
"""
    reward = bool(flags.get("reward"))
    if reward:
        code = code.replace(
            "local pets = {}\n",
            "local pets = {}\nlocal rewardTimers = {}\n\n"
            "local function addCoins(player, amount)\n"
            "    local leaderstats = player:FindFirstChild(\"leaderstats\")\n"
            "    if not leaderstats then\n"
            "        leaderstats = Instance.new(\"Folder\")\n"
            "        leaderstats.Name = \"leaderstats\"\n"
            "        leaderstats.Parent = player\n"
            "    end\n"
            "    local coins = leaderstats:FindFirstChild(\"Coins\")\n"
            "    if not coins then\n"
            "        coins = Instance.new(\"IntValue\")\n"
            "        coins.Name = \"Coins\"\n"
            "        coins.Parent = leaderstats\n"
            "    end\n"
            "    coins.Value += amount\n"
            "end\n",
        )
        code = code.replace(
            "        if root and body then\n            local target = root.CFrame * CFrame.new(0, -1, 4)\n            body.CFrame = body.CFrame:Lerp(target, math.clamp(dt * 6, 0, 1))\n",
            "        if root and body then\n            local target = root.CFrame * CFrame.new(0, -1, 4)\n            body.CFrame = body.CFrame:Lerp(target, math.clamp(dt * 6, 0, 1))\n"
            "            rewardTimers[player] = (rewardTimers[player] or 0) + dt\n"
            "            if rewardTimers[player] >= 1 then\n"
            "                rewardTimers[player] -= 1\n"
            "                addCoins(player, 1)\n"
            "            end\n",
        )
        code = code.replace(
            "    if pets[player] then\n        pets[player]:Destroy()\n        pets[player] = nil\n    end\nend)\n\nRunService.Heartbeat",
            "    if pets[player] then\n        pets[player]:Destroy()\n        pets[player] = nil\n    end\n    rewardTimers[player] = nil\nend)\n\nRunService.Heartbeat",
        )
    reward_note = " While it follows, the pet gives the owner 1 Coin per second through a server-owned `leaderstats` value." if reward else ""
    answer = _answer(
        "Place this server Script in ServerScriptService. It creates a glowing orb pet for each player that smoothly follows behind their character.",
        _code("lua", code),
        "The pet is a server-owned anchored Part inside a Model. On every Heartbeat the server moves it toward a point behind "
        "the player's HumanoidRootPart with CFrame:Lerp, so it eases into place instead of snapping. It is cleaned up on respawn and when the player leaves."
        + reward_note,
    )
    thinking = (
        "You asked for a pet that follows the player. I made it server-side so all players see it, used Heartbeat with "
        "CFrame interpolation for smooth follow, and cleaned up old pets when a character respawns."
        + (" I also added a 1-second Heartbeat timer that awards 1 coin while the pet is active." if reward else "")
    )
    return answer, thinking


def _teams_balance(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local Teams = game:GetService("Teams")

local teamNames = { "Red", "Blue" }
local teams = {}

for _, name in ipairs(teamNames) do
    local team = Teams:FindFirstChild(name) or Instance.new("Team")
    team.Name = name
    team.AutoAssignable = false
    team.Parent = Teams
    teams[name] = team
end

local function playerCount(team)
    local count = 0
    for _, player in ipairs(Players:GetPlayers()) do
        if player.Team == team then
            count += 1
        end
    end
    return count
end

local function balanceTeams()
    local maxMoves = #Players:GetPlayers()
    for _ = 1, maxMoves do
        local red = playerCount(teams.Red)
        local blue = playerCount(teams.Blue)
        local difference = red - blue
        if math.abs(difference) <= 1 then
            break
        end
        local from = difference > 1 and teams.Red or teams.Blue
        local to = difference > 1 and teams.Blue or teams.Red
        local moved = false
        for _, player in ipairs(Players:GetPlayers()) do
            if player.Team == from then
                player.Team = to
                moved = true
                break
            end
        end
        if not moved then
            break
        end
    end
end

Players.PlayerAdded:Connect(function(player)
    local red = playerCount(teams.Red)
    local blue = playerCount(teams.Blue)
    player.Team = red <= blue and teams.Red or teams.Blue
    balanceTeams()
end)
Players.PlayerRemoving:Connect(function()
    task.defer(balanceTeams)
end)
for _, player in ipairs(Players:GetPlayers()) do
    local red = playerCount(teams.Red)
    local blue = playerCount(teams.Blue)
    player.Team = red <= blue and teams.Red or teams.Blue
end
balanceTeams()
"""
    answer = _answer(
        "Place this server Script in ServerScriptService. It creates Red and Blue teams and keeps their player counts within one.",
        _code("lua", code),
        "New players join the smaller team, and after someone leaves the script moves players from the larger team until the counts differ by at most one. "
        "`AutoAssignable` is off so Roblox does not put new players on a team first. Set `player.Team` before spawning or call `player:LoadCharacter()` if you want the team color to refresh.",
    )
    thinking = (
        "You asked for teams with auto-balance. I create the teams on the server, assign joiners to the smaller side, "
        "and rebalance when players leave so one team cannot pile up."
    )
    return answer, thinking


def _day_night(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Lighting = game:GetService("Lighting")
local CYCLE_SECONDS = 120
local clockTime = 6

Lighting.ClockTime = clockTime
while true do
    local dt = task.wait(1)
    clockTime += (24 / CYCLE_SECONDS) * dt
    if clockTime >= 24 then
        clockTime -= 24
    end
    Lighting.ClockTime = clockTime
end
"""
    answer = _answer(
        "Place this server Script in ServerScriptService. It moves Lighting.ClockTime through a full day and night in 120 seconds.",
        _code("lua", code),
        "One game day takes `CYCLE_SECONDS` seconds. Change that value to speed up or slow down the cycle. "
        "ClockTime is replicated by the server, so every player sees the same sky and lighting.",
    )
    thinking = (
        "You asked for a day and night cycle. I used Lighting.ClockTime on the server and advanced it with task.wait, "
        "which keeps the time smooth and shared by every player."
    )
    return answer, thinking


def _npc_waypoints(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local npc = workspace:WaitForChild("NPC")
local waypointsFolder = workspace:WaitForChild("Waypoints")
local humanoid = npc:WaitForChild("Humanoid")
local root = npc:WaitForChild("HumanoidRootPart")

local waypoints = {}
for _, part in ipairs(waypointsFolder:GetChildren()) do
    if part:IsA("BasePart") then
        table.insert(waypoints, part)
    end
end
table.sort(waypoints, function(a, b)
    local numberA, numberB = tonumber(a.Name), tonumber(b.Name)
    if numberA and numberB and numberA ~= numberB then
        return numberA < numberB
    end
    if numberA and not numberB then
        return true
    end
    if numberB and not numberA then
        return false
    end
    return a.Name < b.Name
end)

if #waypoints == 0 then
    warn("Add Parts inside workspace.Waypoints for the NPC to walk between.")
    return
end

local index = 1
while true do
    if humanoid.Health <= 0 then
        break
    end
    local target = waypoints[index]
    humanoid:MoveTo(target.Position)
    local arrived = false
    local connection
    connection = humanoid.MoveToFinished:Connect(function(reached)
        arrived = reached
    end)
    local started = os.clock()
    while not arrived and os.clock() - started < 8 do
        task.wait(0.2)
        if humanoid.Health <= 0 then
            break
        end
    end
    if connection then
        connection:Disconnect()
    end
    if arrived then
        index += 1
        if index > #waypoints then
            index = 1
        end
        task.wait(1)
    end
end
"""
    answer = _answer(
        "Place this server Script in ServerScriptService. Put your rigged NPC Model in Workspace named `NPC` with a Humanoid and HumanoidRootPart, and put Part waypoints inside a Folder named `Waypoints`.",
        _code("lua", code),
        "The NPC walks through the waypoint Parts in name order (use names like 1, 2, 3). If it cannot reach a waypoint in 8 seconds, "
        "it retries that waypoint instead of getting stuck forever. The loop stops if the Humanoid dies.",
    )
    thinking = (
        "You asked for an NPC that walks between waypoints. I used Humanoid:MoveTo and MoveToFinished on the server, "
        "sorted numbered waypoint Parts, and added a timeout so an unreachable waypoint does not freeze the NPC."
    )
    return answer, thinking


def _wave_system(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local ServerStorage = game:GetService("ServerStorage")

local template = ServerStorage:WaitForChild("EnemyTemplate")
local spawnLocation = workspace:FindFirstChildOfClass("SpawnLocation")
local BASE_ENEMIES = 3
local wave = 0
local alive = {}

local function countAlive()
    local count = 0
    for enemy in pairs(alive) do
        if enemy.Parent then
            count += 1
        end
    end
    return count
end

local function nearestPlayer(position)
    local best = nil
    local bestDistance = math.huge
    for _, player in ipairs(Players:GetPlayers()) do
        local character = player.Character
        local root = character and character:FindFirstChild("HumanoidRootPart")
        if root then
            local distance = (root.Position - position).Magnitude
            if distance < bestDistance then
                bestDistance = distance
                best = root
            end
        end
    end
    return best
end

local function spawnEnemy()
    local enemy = template:Clone()
    local base = spawnLocation and spawnLocation.Position or Vector3.new(0, 10, 0)
    enemy:PivotTo(CFrame.new(base + Vector3.new(math.random(-8, 8), 5, math.random(-8, 8))))
    enemy.Parent = workspace
    local humanoid = enemy:FindFirstChildOfClass("Humanoid")
    alive[enemy] = true
    if humanoid then
        humanoid.Died:Connect(function()
            alive[enemy] = nil
            enemy:Destroy()
        end)
        task.spawn(function()
            while enemy.Parent and humanoid.Health > 0 do
                local target = nearestPlayer(enemy:GetPivot().Position)
                if target then
                    humanoid:MoveTo(target.Position)
                end
                task.wait(0.4)
            end
        end)
    end
end

task.spawn(function()
    repeat
        task.wait(1)
    until #Players:GetPlayers() > 0
    task.wait(3)
    while true do
        wave += 1
        local total = BASE_ENEMIES + wave
        for _ = 1, total do
            spawnEnemy()
            task.wait(0.4)
        end
        print("Wave " .. wave .. " started")
        repeat
            task.wait(1)
        until countAlive() == 0 or #Players:GetPlayers() == 0
        print("Wave " .. wave .. " cleared")
        task.wait(4)
    end
end)
"""
    answer = _answer(
        "Place this server Script in ServerScriptService. Add a rigged Model named `EnemyTemplate` inside ServerStorage with a Humanoid, and add a SpawnLocation to your map.",
        _code("lua", code),
        "Each wave spawns a few more enemies than the last. Enemies clone from your template and walk toward the nearest player while alive. "
        "When every enemy dies, the next wave starts after a short break. Add your own attack logic to the enemy template or player tools.",
    )
    thinking = (
        "You asked for a wave system with enemies. I used a server manager, cloned enemies from a ServerStorage template, "
        "tracked living enemies with Humanoid.Died, and added simple chase movement so the spawned enemies are active."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Saving multiple values, tweening a model, nil error repair
# ---------------------------------------------------------------------------

def _save_multiple(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local DataStoreService = game:GetService("DataStoreService")
local Players = game:GetService("Players")

local profileStore = DataStoreService:GetDataStore("PlayerProfiles")
local DEFAULT_DATA = { Coins = 0, Wins = 0, Level = 1 }
local playerData = {}

local function loadData(player)
    local ok, saved = pcall(function()
        return profileStore:GetAsync(tostring(player.UserId))
    end)
    local data = {}
    for key, value in pairs(DEFAULT_DATA) do
        data[key] = value
    end
    if ok and type(saved) == "table" then
        for key, value in pairs(DEFAULT_DATA) do
            if type(saved[key]) == type(value) then
                data[key] = saved[key]
            end
        end
    end
    return data
end

local function saveData(player, data)
    local ok, err = pcall(function()
        profileStore:SetAsync(tostring(player.UserId), data)
    end)
    if not ok then
        warn("Could not save data for " .. player.Name .. ": " .. tostring(err))
    end
end

local function onPlayerAdded(player)
    local data = loadData(player)
    playerData[player] = data
    local leaderstats = Instance.new("Folder")
    leaderstats.Name = "leaderstats"
    leaderstats.Parent = player
    for _, statName in ipairs({ "Coins", "Wins", "Level" }) do
        local value = Instance.new("IntValue")
        value.Name = statName
        value.Value = data[statName] or 0
        value.Parent = leaderstats
        value.Changed:Connect(function(newValue)
            if playerData[player] then
                playerData[player][statName] = newValue
            end
        end)
    end
end

Players.PlayerAdded:Connect(onPlayerAdded)
for _, player in ipairs(Players:GetPlayers()) do
    onPlayerAdded(player)
end

Players.PlayerRemoving:Connect(function(player)
    local data = playerData[player]
    if data then
        saveData(player, data)
        playerData[player] = nil
    end
end)

game:BindToClose(function()
    for player, data in pairs(playerData) do
        saveData(player, data)
    end
    task.wait(1)
end)
"""
    answer = _answer(
        "Place this server Script in ServerScriptService. It saves Coins, Wins and Level in one table per player, so they load and save together.",
        _code("lua", code),
        "The script loads one profile table with `GetAsync`, fills missing keys from `DEFAULT_DATA`, and copies each value into leaderstats. "
        "Changing a leaderstats value updates the table, and the table is saved with `SetAsync` inside `pcall` on leave and on server close.",
    )
    thinking = (
        "You asked to save multiple values per player. I chose one profile table keyed by UserId instead of separate DataStores, "
        "validated saved field types, wrapped every DataStore request in pcall, and added PlayerRemoving plus BindToClose saves."
    )
    return answer, thinking


def _tween_model(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local TweenService = game:GetService("TweenService")

local model = workspace:WaitForChild("MyModel")
local startCFrame = model:GetPivot()
local goalCFrame = startCFrame * CFrame.new(0, 10, 0)
local tweenInfo = TweenInfo.new(2, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)

local alpha = Instance.new("NumberValue")
alpha.Value = 0
local tween = TweenService:Create(alpha, tweenInfo, { Value = 1 })
alpha.Changed:Connect(function(value)
    model:PivotTo(startCFrame:Lerp(goalCFrame, value))
end)

tween:Play()
tween.Completed:Wait()
alpha:Destroy()
"""
    answer = _answer(
        "Place this server Script in ServerScriptService and rename `MyModel` to your Model's name. TweenService cannot tween a Model's CFrame directly, so tween a NumberValue and move the Model's pivot each step.",
        _code("lua", code),
        "`startCFrame:Lerp(goalCFrame, value)` moves the whole Model smoothly through its parts. "
        "For a single Part you can tween `CFrame` directly; for a Model with welds or many parts, PivotTo is the safe choice.",
    )
    thinking = (
        "You asked to move a Model with TweenService. Models do not have a CFrame property, so I tweened a NumberValue from 0 to 1 "
        "and called PivotTo with a CFrame:Lerp on each change."
    )
    return answer, thinking


def _error_nil_findfirstchild(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")

local function getCoins(player)
    local leaderstats = player:WaitForChild("leaderstats", 5)
    if not leaderstats then
        return nil
    end
    local coins = leaderstats:FindFirstChild("Coins")
    if not coins then
        return nil
    end
    return coins
end

Players.PlayerAdded:Connect(function(player)
    local coins = getCoins(player)
    if coins then
        coins.Value += 10
    end
end)
"""
    answer = _answer(
        "That error means the object on the left of `:FindFirstChild` was `nil`. For example, `player.Character:FindFirstChild(\"Humanoid\")` fails before the character spawns, "
        "or `player.leaderstats:FindFirstChild(\"Coins\")` fails before your leaderstats script creates the folder.",
        "Use `WaitForChild` for an object that is expected to exist soon, and use `FindFirstChild` only after you check the parent is not nil. Here is a safe server Script pattern in ServerScriptService:",
        _code("lua", code),
        "Check the line named in the error message and ask which object can be nil at that moment. A common fix is to wait for the player's character, "
        "wait for `leaderstats`, then check the value before changing it. Never assume the client or another Script has already created the object.",
    )
    thinking = (
        "You asked how to fix 'attempt to index nil with FindFirstChild'. I traced the error to calling FindFirstChild on a missing parent, "
        "then wrote a guarded helper with WaitForChild for expected objects and nil checks for optional ones."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# HUD, pads, movement, dialogue and quests
# ---------------------------------------------------------------------------

def _error_call_nil(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")

local function giveCoins(player, amount)
    print(player.Name, "received", amount, "coins")
end

local function rewardAll(amount)
    for _, player in Players:GetPlayers() do
        giveCoins(player, amount)
    end
end

rewardAll(10)
"""
    answer = _answer(
        "`Attempt to call a nil value` means the thing before the parentheses is `nil` at that moment. Luau names it in the message, for example "
        "`(global 'giveCoins')` or `(method 'Play')`. Put this working pattern in a server Script in ServerScriptService and compare the names and order:",
        _code("lua", code),
        "Common causes: a misspelled or wrongly capitalised method (`part.Touchd`), a function used before its `local function` line, a missing child "
        "(`workspace.Coins:Destroy()` when `Coins` is not there; use `FindFirstChild` and check for `nil`), or calling a property as a function "
        "(`part.Name()` is not callable). Methods on objects use a colon (`sound:Play()`), global functions and your own `local function` names use plain "
        "parentheses, and every name must match its definition exactly. A `nil` value can also come from a function that returned nothing; check the "
        "return value before calling it.",
    )
    thinking = (
        "You asked about the attempt to call a nil value error. I explained that the name before the parentheses is nil and showed a small working script plus the usual causes: spelling, order and missing children."
    )
    return answer, thinking


def _error_cast(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")

local function giveItem(player, itemName)
    if typeof(player) ~= "Instance" or not player:IsA("Player") then
        warn("giveItem needs a Player, got", typeof(player))
        return
    end
    if type(itemName) ~= "string" then
        warn("giveItem needs a string item name, got", typeof(itemName))
        return
    end
    print(player.Name, "received", itemName)
end

Players.PlayerAdded:Connect(function(player)
    giveItem(player, "Sword")
end)
"""
    answer = _answer(
        "`Unable to cast value to Object` means a value of the wrong type reached a function or property that needs an Instance (a Roblox object). "
        "Read the line in the error and the value in the message, then check what type it really is. Put this working pattern in a server Script in ServerScriptService:",
        _code("lua", code),
        "The cast error comes from an Instance-typed argument that received another type. Typical causes: `Instance.new(\"Part\", \"Workspace\")` passes a string as the parent "
        "(the second argument must be an Instance: use `Instance.new(\"Part\", workspace)` or set `part.Parent = workspace`); `TweenService:Create(\"Door\", info, goals)` "
        "passes the Part's name instead of the Part Instance (use `local door = workspace:FindFirstChild(\"Door\")` and stop when it is `nil`); "
        "`CollectionService:AddTag(\"Crate\", \"Pickup\")` passes a string where the Instance is needed; and `remote:FireClient(playerName, 10)` passes a player's name "
        "where the Player Instance is needed (pass `player`). Use `typeof(value)` to see the real type (`Instance`, `string`, `number`, `nil`), check the object exists and "
        "`:IsA()` the right class, then pass the Instance itself. A similar message, `Unable to assign property ... Object expected`, means the same thing for a property: "
        "give it an Instance, not a name.",
    )
    thinking = (
        "You asked about the Unable to cast value to Object error. I explained that the value type does not match the Instance the code expects and showed a script that checks typeof and type with the common causes."
    )
    return answer, thinking


def _error_script_timeout(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local seconds = 0

while true do
    task.wait(1)
    seconds += 1
    print("Seconds running:", seconds)
end
"""
    answer = _answer(
        "`Script timeout: Exhausted allowed execution time` appears when one script runs too long in a single frame without yielding. A `while true do ... end` loop "
        "that never waits is the usual cause: it repeats forever inside one frame and Studio stops it. Put this fixed loop in a server Script in ServerScriptService:",
        _code("lua", code),
        "`task.wait(1)` yields once per second, so the loop can run forever without freezing. Never put `while true do` inside `RunService.Heartbeat` or a `Touched` handler "
        "without a wait, and add `task.wait()` to a very long `for` loop (for example `if i % 1000 == 0 then task.wait() end`) or split the work across several frames. "
        "`repeat ... until` loops and functions that call themselves without a wait hit the same limit. Open the line named in the error and look for the loop.",
    )
    thinking = (
        "You asked about the script timeout or exhausted allowed execution time error. I explained that a loop ran too long in one frame and showed the same loop fixed with task.wait(1)."
    )
    return answer, thinking


def _error_http_403(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local HttpService = game:GetService("HttpService")

local URL = "https://example.com"

local ok, result = pcall(function()
    return HttpService:GetAsync(URL)
end)

if ok then
    print("Request worked, bytes:", #result)
else
    warn("Request failed:", result)
end
"""
    answer = _answer(
        "`HTTP 403 (Forbidden)` means the server you requested received the call and refused it. The request left your game; the target server said no. Common causes: the URL "
        "or path is wrong (copy a webhook URL again if it was deleted), the site blocks Roblox servers or that port (Roblox allows ports 80 and 443 and blocks most others), "
        "or the site needs an API key or token that was not sent. Put this checked request in a server Script in ServerScriptService and replace `URL` with the address you need:",
        _code("lua", code),
        "If the error instead says `Http requests are not enabled`, HTTP is off for the place: in Studio open **File > Experience Settings > Security** (older versions: "
        "**Game Settings > Security**) and turn on **Allow HTTP Requests**; for a published place, enable it on the Creator Dashboard. That setting error is different from "
        "a 403. `HttpService` only works in server Scripts, never in LocalScripts, and always wrap requests in `pcall` because network errors are normal. Never put a "
        "private API key or webhook secret where players can read it.",
    )
    thinking = (
        "You asked about HTTP 403 Forbidden. I explained that the target server refused the request, listed the real causes (wrong URL, blocked site or port, missing API key), showed a pcall-wrapped HttpService request and how to turn on Allow HTTP Requests if the error is about that setting instead."
    )
    return answer, thinking


def _error_infinite_yield(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local function waitForCoins()
    local coins = workspace:WaitForChild("Coins", 5)
    if not coins then
        warn("Coins never appeared in Workspace. Check the exact name, its parent and which Script creates it.")
        return nil
    end
    return coins
end

local coins = waitForCoins()
if coins then
    print("Found", coins:GetFullName())
end
"""
    answer = _answer(
        "`Infinite yield possible on ...:WaitForChild` means the script is still waiting for an object that never appears at that path. Put this timeout "
        "check in the LocalScript or server Script where the wait happens:",
        _code("lua", code),
        "Common causes: a wrong name or capital letter, the wrong parent, the object living in `ServerStorage` or `ServerScriptService` (these never copy to "
        "players), a server Script that stops before it creates the object, or a LocalScript waiting for something another LocalScript made. Add a timeout "
        "to `WaitForChild` and handle `nil` as above. If the object should come from the server, create it in `ReplicatedStorage` or `Workspace` on the "
        "server before the client asks for it.",
    )
    thinking = (
        "You asked about the Infinite yield warning from WaitForChild. I explained that the object never appears at that path and showed a timeout version with a nil check."
    )
    return answer, thinking


def _error_invalid_member(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")

local function findPlayer(name)
    local player = Players:FindFirstChild(name)
    if not player then
        player = Players:GetPlayerByUserId(tonumber(name) or 0)
    end
    if not player then
        warn("No player named " .. tostring(name) .. " is in the server right now.")
        return nil
    end
    return player
end

for _, player in Players:GetPlayers() do
    print(player.Name, player.UserId)
end

local target = findPlayer("Builderman")
if target then
    print("Found player", target.Name)
end
"""
    answer = _answer(
        "`... is not a valid member of ...` means the object on the right has no child or property with that exact name. `Players.Player1` is not a real "
        "player: players are keyed by their Roblox username. Use this safe lookup in a server Script:",
        _code("lua", code),
        "Use `Players:GetPlayers()` to list everyone, `Players:GetPlayerByUserId(id)` when you have a UserId, or `Players:FindFirstChild(\"Username\")` "
        "when the player may not be connected yet. In a LocalScript, `Players.LocalPlayer` is the player who runs the script. The same rule applies to any "
        "instance: a child must exist with the exact name and capital letters before you index it (use `WaitForChild` or `FindFirstChild`), and a GUI in "
        "`StarterGui` only exists for a player inside `player.PlayerGui`.",
    )
    thinking = (
        "You asked about the not a valid member error. I explained that the child or property name does not exist on that object and showed how to look up a player safely."
    )
    return answer, thinking


def _error_argument_missing(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local remote = ReplicatedStorage:FindFirstChild("PurchaseEvent")
if not remote or not remote:IsA("RemoteEvent") then
    warn("Create a RemoteEvent named PurchaseEvent in ReplicatedStorage first.")
    return
end

remote.OnServerEvent:Connect(function(player, itemName)
    if type(itemName) ~= "string" or itemName == "" then
        warn(player.Name .. " sent a purchase without an item name.")
        return
    end
    print(player.Name .. " wants to buy " .. itemName)
end)
"""
    answer = _answer(
        "`Argument 1 missing or nil` means a function was called without a value it needs. With RemoteEvents, `remote:FireServer()` sends nothing, so the "
        "server handler's first argument after `player` is `nil`. Here is a server Script that checks the value:",
        _code("lua", code),
        "On the client, pass every value the server reads: `remote:FireServer(\"SpeedBoost\")`. On the server, list the handler parameters and check each one "
        "with `type` before using it. The error message names the function, so count the arguments in that call. Other common cases are `Instance.new()` with "
        "no class name, `string.sub(text)` with no number, and calling your own function with fewer arguments than it declares.",
    )
    thinking = (
        "You asked about the Argument 1 missing or nil error. I explained that a function or RemoteEvent handler received no value and showed a handler that checks the missing argument."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# HUD, pads, movement, dialogue and quests
# ---------------------------------------------------------------------------

def _health_bar(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "HealthGui"
screenGui.ResetOnSpawn = false
screenGui.Parent = playerGui

local frame = Instance.new("Frame")
frame.Size = UDim2.fromOffset(220, 24)
frame.Position = UDim2.new(0, 16, 1, -40)
frame.BackgroundColor3 = Color3.fromRGB(35, 35, 40)
frame.BorderSizePixel = 0
frame.Parent = screenGui

local fill = Instance.new("Frame")
fill.Name = "Fill"
fill.Size = UDim2.fromScale(1, 1)
fill.BackgroundColor3 = Color3.fromRGB(80, 200, 100)
fill.BorderSizePixel = 0
fill.Parent = frame

local label = Instance.new("TextLabel")
label.Size = UDim2.fromScale(1, 1)
label.BackgroundTransparency = 1
label.TextColor3 = Color3.new(1, 1, 1)
label.TextScaled = true
label.Text = "100 / 100"
label.ZIndex = 2
label.Parent = frame

local function bindCharacter(character)
    local humanoid = character:WaitForChild("Humanoid")
    local function update()
        local maxHealth = math.max(1, humanoid.MaxHealth)
        local ratio = math.clamp(humanoid.Health / maxHealth, 0, 1)
        fill.Size = UDim2.fromScale(ratio, 1)
        if ratio > 0.5 then
            fill.BackgroundColor3 = Color3.fromRGB(80, 200, 100)
        elseif ratio > 0.25 then
            fill.BackgroundColor3 = Color3.fromRGB(240, 190, 60)
        else
            fill.BackgroundColor3 = Color3.fromRGB(220, 70, 70)
        end
        label.Text = string.format("%d / %d", math.ceil(humanoid.Health), math.ceil(maxHealth))
    end
    update()
    humanoid.HealthChanged:Connect(update)
    humanoid:GetPropertyChangedSignal("MaxHealth"):Connect(update)
end

if player.Character then
    bindCharacter(player.Character)
end
player.CharacterAdded:Connect(bindCharacter)
"""
    answer = _answer(
        "Place this LocalScript in StarterPlayerScripts. It builds a health bar on screen and binds it to the player's Humanoid.",
        _code("lua", code),
        "The bar reads the Humanoid's current and maximum health, changes the fill width and color, and shows numbers such as "
        "`75 / 100`. It updates on `HealthChanged` and reconnects on every respawn.",
    )
    thinking = (
        "You asked for a health bar. I built it on the client with a ScreenGui and bound it to the local Humanoid's "
        "Health and MaxHealth so it updates smoothly and survives respawns."
    )
    return answer, thinking


def _speed_pad(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local pad = script.Parent
local BOOST_SPEED = 32
local NORMAL_SPEED = 16
local DURATION = 3
local COOLDOWN = 1
local lastBoost = {}

pad.Touched:Connect(function(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid or humanoid.Health <= 0 then
        return
    end
    local player = Players:GetPlayerFromCharacter(character)
    if not player then
        return
    end
    local now = os.clock()
    if lastBoost[player] and now - lastBoost[player] < COOLDOWN then
        return
    end
    lastBoost[player] = now
    humanoid.WalkSpeed = BOOST_SPEED
    task.delay(DURATION, function()
        if humanoid.Parent and humanoid.WalkSpeed == BOOST_SPEED then
            humanoid.WalkSpeed = NORMAL_SPEED
        end
    end)
end)

Players.PlayerRemoving:Connect(function(player)
    lastBoost[player] = nil
end)
"""
    answer = _answer(
        "Place this server Script inside the Part you want to use as the speed pad. Set the Part's `Anchored` property to true and keep it slightly raised above the floor.",
        _code("lua", code),
        "When a live player character touches the pad, the server raises their Humanoid's WalkSpeed from 16 to 32 for 3 seconds, "
        "then restores it. A 1-second per-player guard stops the boost from stacking, and the boost does not depend on the client.",
    )
    thinking = (
        "You asked for a speed boost pad. I put a server Script in the pad, checked the Humanoid, raised WalkSpeed for 3 seconds, "
        "and added a per-player cooldown plus cleanup when the player leaves."
    )
    return answer, thinking


def _dash(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local ContextActionService = game:GetService("ContextActionService")
local player = Players.LocalPlayer
local DASH_SPEED = 70
local COOLDOWN = 2
local lastDash = 0

local function onDash(_, state)
    if state ~= Enum.UserInputState.Begin then
        return Enum.ContextActionResult.Pass
    end
    if os.clock() - lastDash < COOLDOWN then
        return Enum.ContextActionResult.Pass
    end
    local character = player.Character
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    local root = character and character:FindFirstChild("HumanoidRootPart")
    if not humanoid or not root or humanoid.Health <= 0 then
        return Enum.ContextActionResult.Pass
    end
    lastDash = os.clock()
    local direction = humanoid.MoveDirection
    if direction.Magnitude < 0.1 then
        direction = root.CFrame.LookVector
    end
    local velocity = root.AssemblyLinearVelocity
    root.AssemblyLinearVelocity = Vector3.new(direction.X * DASH_SPEED, velocity.Y, direction.Z * DASH_SPEED)
    return Enum.ContextActionResult.Pass
end

ContextActionService:BindAction("Dash", onDash, true, Enum.KeyCode.Q)
ContextActionService:SetTitle("Dash", "Dash")
"""
    answer = _answer(
        "Place this LocalScript in StarterPlayerScripts. Press Q to dash in the direction you are moving; ContextActionService also adds a touch button on mobile.",
        _code("lua", code),
        "The dash uses the Humanoid's MoveDirection, or the character's look direction when standing still, and sets the root's "
        "horizontal velocity while keeping the current vertical velocity. A 2-second cooldown stops dash spam.",
    )
    thinking = (
        "You asked for a dash system. I made it client-side on the local character, read MoveDirection for the dash direction, "
        "kept vertical velocity so the dash works in the air, and added a cooldown plus a mobile button through ContextActionService."
    )
    return answer, thinking


def _sound_play(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local part = script.Parent
local sound = part:FindFirstChildOfClass("Sound")
if not sound then
    sound = Instance.new("Sound")
    sound.Name = "Effect"
    sound.SoundId = "rbxassetid://0000000000"
    sound.Parent = part
end

local debounce = false
part.Touched:Connect(function(hit)
    if debounce then
        return
    end
    local character = hit.Parent
    if not character or not character:FindFirstChildOfClass("Humanoid") then
        return
    end
    debounce = true
    sound:Play()
    task.wait(0.5)
    debounce = false
end)
"""
    answer = _answer(
        "Place this server Script inside the Part, then replace `rbxassetid://0000000000` with your uploaded sound's asset id. "
        "A Sound object needs an uploaded asset id (or a Roblox library id); `generate_sound` WAV files must be uploaded once first.",
        _code("lua", code),
        "The Script reuses a Sound child on the Part or creates one, then plays it when a character touches the Part. The debounce "
        "stops many Touched events from stacking the same sound. For a button click, put the Sound and a LocalScript in the ScreenGui "
        "and call `sound:Play()` inside `button.Activated:Connect(function() ... end)`.",
    )
    thinking = (
        "You asked how to play a sound in Roblox. I put a server Script in the Part that creates or reuses a Sound, plays it on "
        "Touched with a debounce, and explained the LocalScript button equivalent and the uploaded asset id requirement."
    )
    return answer, thinking


def _dialogue_system(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local ProximityPromptService = game:GetService("ProximityPromptService")

local DIALOGUE = {
    "Hello, traveler!",
    "The keycard is inside the red crate.",
    "Bring it back here when you are ready.",
}

local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "DialogueGui"
screenGui.ResetOnSpawn = false
screenGui.Parent = playerGui

local frame = Instance.new("Frame")
frame.Size = UDim2.fromOffset(420, 120)
frame.Position = UDim2.new(0.5, -210, 1, -150)
frame.BackgroundColor3 = Color3.fromRGB(20, 20, 26)
frame.BackgroundTransparency = 0.1
frame.Visible = false
frame.Parent = screenGui

local nameLabel = Instance.new("TextLabel")
nameLabel.Size = UDim2.new(1, -20, 0, 28)
nameLabel.Position = UDim2.new(0, 10, 0, 6)
nameLabel.BackgroundTransparency = 1
nameLabel.TextColor3 = Color3.fromRGB(255, 220, 100)
nameLabel.TextXAlignment = Enum.TextXAlignment.Left
nameLabel.TextScaled = true
nameLabel.Text = ""
nameLabel.Parent = frame

local textLabel = Instance.new("TextLabel")
textLabel.Size = UDim2.new(1, -20, 1, -42)
textLabel.Position = UDim2.new(0, 10, 0, 36)
textLabel.BackgroundTransparency = 1
textLabel.TextColor3 = Color3.new(1, 1, 1)
textLabel.TextWrapped = true
textLabel.TextXAlignment = Enum.TextXAlignment.Left
textLabel.TextYAlignment = Enum.TextYAlignment.Top
textLabel.TextSize = 18
textLabel.Text = ""
textLabel.Parent = frame

local nextButton = Instance.new("TextButton")
nextButton.Size = UDim2.fromOffset(90, 28)
nextButton.Position = UDim2.new(1, -100, 1, -34)
nextButton.Text = "Next"
nextButton.TextScaled = true
nextButton.Parent = frame

local index = 1
local function showLine()
    if index > #DIALOGUE then
        frame.Visible = false
        index = 1
        return
    end
    textLabel.Text = DIALOGUE[index]
    index += 1
end

nextButton.Activated:Connect(showLine)

ProximityPromptService.PromptTriggered:Connect(function(prompt, triggerPlayer)
    if triggerPlayer ~= player then
        return
    end
    nameLabel.Text = prompt.ObjectText ~= "" and prompt.ObjectText or prompt.Parent.Name
    index = 1
    frame.Visible = true
    showLine()
end)
"""
    answer = _answer(
        "Place this LocalScript in StarterPlayerScripts, then add a ProximityPrompt to your NPC (or turn on `Enabled` on an existing one) with ActionText set to `Talk`.",
        _code("lua", code),
        "When the player triggers a ProximityPrompt, a dialogue box appears at the bottom of the screen with the NPC name and the "
        "first line. Each click on Next shows the next line, and after the last line the box closes. Edit the `DIALOGUE` table to change the words.",
    )
    thinking = (
        "You asked for a dialogue system. I used ProximityPromptService on the client so any NPC prompt triggers the same dialogue box, "
        "showed lines one click at a time, and kept the words in one DIALOGUE table for easy editing."
    )
    return answer, thinking


def _quest_system(request: str, flags: dict[str, Any]) -> tuple[str, str]:
    code = """
local Players = game:GetService("Players")
local Workspace = workspace
local QUEST_GOAL = 5
local REWARD_COINS = 50

local active = {}
local progress = {}

local function getStat(player, statName)
    local leaderstats = player:FindFirstChild("leaderstats")
    if not leaderstats then
        leaderstats = Instance.new("Folder")
        leaderstats.Name = "leaderstats"
        leaderstats.Parent = player
    end
    local value = leaderstats:FindFirstChild(statName)
    if not value then
        value = Instance.new("IntValue")
        value.Name = statName
        value.Parent = leaderstats
    end
    return value
end

local function finishQuest(player)
    active[player] = nil
    progress[player] = 0
    getStat(player, "Quest").Value = 0
    getStat(player, "Coins").Value += REWARD_COINS
    print(player.Name .. " finished the quest and earned " .. REWARD_COINS .. " coins.")
end

local function startQuest(player)
    if active[player] then
        return
    end
    active[player] = true
    progress[player] = 0
    getStat(player, "Quest").Value = 0
    for _, item in ipairs(Workspace:GetDescendants()) do
        if item:IsA("BasePart") and item.Name == "QuestItem" then
            item:SetAttribute("Taken", false)
            item.Transparency = 0
            item.CanCollide = true
        end
    end
end

local giver = Workspace:WaitForChild("QuestGiver")
local prompt = giver:FindFirstChildOfClass("ProximityPrompt")
if not prompt then
    prompt = Instance.new("ProximityPrompt")
    prompt.ActionText = "Start Quest"
    prompt.ObjectText = "Quest Giver"
    prompt.HoldDuration = 0.3
    prompt.Parent = giver
end
prompt.Triggered:Connect(startQuest)

for _, item in ipairs(Workspace:GetDescendants()) do
    if item:IsA("BasePart") and item.Name == "QuestItem" then
        item.Touched:Connect(function(hit)
            local character = hit.Parent
            local humanoid = character and character:FindFirstChildOfClass("Humanoid")
            local player = humanoid and Players:GetPlayerFromCharacter(character)
            if not player or not active[player] or item:GetAttribute("Taken") then
                return
            end
            item:SetAttribute("Taken", true)
            item.Transparency = 1
            item.CanCollide = false
            progress[player] = (progress[player] or 0) + 1
            getStat(player, "Quest").Value = progress[player]
            if progress[player] >= QUEST_GOAL then
                finishQuest(player)
            end
        end)
    end
end

Players.PlayerRemoving:Connect(function(player)
    active[player] = nil
    progress[player] = nil
end)
"""
    answer = _answer(
        "Place this server Script in ServerScriptService. Put a Model or Part named `QuestGiver` in Workspace (add a ProximityPrompt or the script creates one), and add at least 5 Parts named `QuestItem` in Workspace.",
        _code("lua", code),
        "Talking to `QuestGiver` starts the quest and resets the `QuestItem` parts. Touching an item hides it and raises the player's "
        "`Quest` value by 1; at 5 items the quest finishes, resets progress and adds 50 `Coins` in `leaderstats`. Change `QUEST_GOAL`, "
        "`REWARD_COINS` and the item/giver names at the top or in Workspace to fit your game.",
    )
    thinking = (
        "You asked for a quest system. I made a server Script with a quest giver prompt, collectible QuestItem parts, "
        "server-owned leaderstats progress, and a coin reward when the goal is reached."
    )
    return answer, thinking


# ---------------------------------------------------------------------------
# Recipe registry and matching
# ---------------------------------------------------------------------------

def _flags(lower: str) -> dict[str, Any]:
    return {
        "cooldown": _has(lower, r"\bcooldown\b|\bdelay\b"),
        "mobile": _has(lower, r"\bmobile\b|\bphone\b|\btouch\b"),
        "sound": _has(lower, r"\bsound\b|\bmusic\b|\baudio\b"),
        "top": _has(lower, r"\btop\s+\d+\b|\btop\s+(?:players?|scores?)\b|\bglobal\b|\ball players\b"),
        "saved": _has(lower, r"\bsave[ds]?\b|\bdatastore\b|\bpersist\w*\b"),
        "reward": _has(lower, r"\bcoins?\b|\bpoints?\b|\bcash\b|\bmoney\b|\breward\b|\baward\b"),
    }





def _match_double_jump(lower: str) -> bool:
    return _has(lower, r"\b(?:double|second|extra|air)\s*jump\b|\bjump\s+twice\b|\bjump\s+in\s+the\s+air\b")


def _match_sprint(lower: str) -> bool:
    return _has(lower, r"\bsprint(?:ing)?\b|\brun\s+(?:faster|speed)\b|\bwalk\s*speed\s*(?:boost|system)\b|\bspeed\s+boost\s+(?:system|ability|button)\b")


def _match_leaderboard_top(lower: str) -> bool:
    if _has(lower, r"\bpickup\b|\bcollect\b|\bshop\b|\bpurchase\b|\bbuy\b|\bsell\b"):
        return False
    return _has(lower, r"\btop\s+\d+\b.*\b(?:players?|leaderboard|scores?)\b|\btop\s+(?:players?|leaderboard)\b|\bglobal\s+leaderboard\b|\bordered\s*datastore\b|\bleaderboard\b.*\btop\b|\btop\b.*\bleaderboard\b")


def _match_leaderboard(lower: str) -> bool:
    if _match_leaderboard_top(lower):
        return False
    if _has(lower, r"\bpickup\b|\bcollect\b|\bshop\b|\bpurchase\b|\bbuy\b|\bsell\b|\bsaved\s+coins\b"):
        return False
    # "create leaderstats.Coins ... loads and saves ... DataStore": that is a saving script.
    if _has(lower, r"\b(?:datastore\w*|getasync|setasync|updateasync|save[ds]?|saving|loads?|loading|pcall|bindtoclose)\b") and not _has(lower, r"\bleaderboard\b"):
        return False
    if _has(lower, r"\b(?:kill|death|win|point|score)s?\s*(?:counter|tracker|stat)s?\b"):
        return True
    return _has(lower, r"\bleaderboard\b|\bleaderstats?\b")


def _match_inventory(lower: str) -> bool:
    if not _has(lower, r"\binventory\b|\bhotbar\b"):
        return False
    # "grants a BoolValue named Sword under Inventory" names a folder, not an inventory system.
    if re.search(r"\b(?:under|inside|into|from)\s+(?:the\s+)?inventory\b|\bnamed\s+inventory\b", lower) and not _has(
        lower, r"\binventory\s+(?:system|gui|ui|screen|menu|hotbar|slot|slots)\b|\b(?:make|create|build|add)\s+(?:an?\s+|the\s+)?inventory\b"
    ):
        return False
    return True


def _match_gui_shop_button(lower: str) -> bool:
    if _match_inventory(lower):
        return False
    if not _has(lower, r"\b(?:shop|store)\b"):
        return False
    if _has(lower, r"\b(?:gui|ui|menu|button|frame|panel|screen|hud|window)\b"):
        return True
    # "make a gun shop" is the small GUI shop button recipe. A server Script for a
    # RemoteEvent purchase handler with prices, an Inventory BoolValue or DataStore is a
    # server-side shop, not a GUI button.
    if _has(lower, r"\b(?:serverscriptservice|onserverevent|remoteevent|datastore|inventory|boolvalue|leaderstats)\b"):
        return False
    return _has(lower, r"\b(?:guns?|swords?|bows?|weapons?|items?|armor|potions?|upgrades?)\b")


def _match_mobile_detect(lower: str) -> bool:
    return _has(lower, r"\b(?:detect|check|know|find|tell)\b.*\b(?:mobile|phone|touch|device|platform)\b|\bmobile\s+(?:detect|detection|device|platform)\b|\bis\s+(?:the\s+)?player\s+on\s+(?:mobile|a\s+phone)\b|\bdetect\s+if\s+a\s+player\s+is\s+on\s+mobile\b")


def _match_part_disappear(lower: str) -> bool:
    if _has(lower, r"\breward\s+parts?\b"):
        return True
    return _has(lower, r"\b(?:disappear(?:s|ing)?|vanish(?:es|ing)?|destroy(?:s|ing)?|remove(?:s|ing)?)\b") and _has(lower, r"\b(?:touch(?:ed)?|part|platform|tile|floor|bridge|block)\b")


def _match_sword_tool(lower: str) -> bool:
    if not _has(lower, r"\bswords?\b"):
        return False
    if _has(lower, r"\b(?:shop|store|inventory|leaderboard)\b"):
        return False
    if _has(lower, r"\b(?:sound|sounds|sfx|music|icon|image|texture|decal|logo|model|mesh|animation|animat\w*|"
                     r"hilt|handle|sheath|scabbard|rack|display|stand|pedestal)\b"):
        return False
    if _has(lower, r"\b(?:tool|weapon|equip\w*|swing\w*|attack\w*|damag\w*|combat|fight\w*|kill\w*|slay\w*)\b"):
        return True
    # "make a sword" and "how do I make a sword?" count; a sword prop such as a hilt does not.
    probe = re.sub(r"[\s?.!]+$", "", lower)
    return bool(re.search(
        r"\b(?:make|create|build|give\s+me|add|need|want|craft)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:\w+\s+){0,2}swords?\b"
        r"(?:\s+(?:that|which|for|to|in|please)\b.*)?$",
        probe,
    ))


def _match_jump_pad(lower: str) -> bool:
    if _has(lower, r"\b(?:health|heal|speed)\b"):
        return False
    return _has(
        lower,
        r"\bjump\s*(?:pad|platform|zone|boost)\b|\bjump\s+boost\b|\btrampoline\b|\bbounce\s+pad\b|\bbouncy\s+pad\b",
    )


def _match_coin_pickup(lower: str) -> bool:
    if _has(lower, r"\b(?:shop|store|inventory|leaderboard|leaderstats|datastore|currency\s+system)\b"):
        return False
    if _has(lower, r"\b(?:ores?|gems?|crystals?|orbs?|nuggets?)\b") and _has(
        lower, r"\b(?:points?|coins?|cash|money|gold|score)\b"
    ) and _has(lower, r"\b(?:giv(?:e|es|ing)|adds?|rewards?|worth|collect\w*|pickups?|touch\w*)\b"):
        return True
    return _has(
        lower,
        r"\bcoins?\s*(?:pickups?|collect\w*|parts?|models?|items?)\b|\bpickups?\s+coins?\b|\bpickups?\b[^.?!]{0,25}\bcoins?\b|"
        r"\bcoins?\s+that\s+(?:give|gives|adds?|rewards?)\b|\bcollect(?:able|ible)\s+coins?\b|\bcoin\s+on\s+(?:touch|collect)\b",
    )


def _match_health_pack(lower: str) -> bool:
    if _has(lower, r"\b(?:health\s*bar|health\s+(?:gui|ui|hud)|respawn)\b"):
        return False
    if _has(lower, r"\bregen\w*\s+(?:script|system|over\s+time|slowly|health)\b|\bhealth\s+regenerat\w+\b"):
        return False
    return _has(
        lower,
        r"\bhealth\s*(?:pack|packs|kit|kits|orb|crystal|pad|station)\b|\bmed\s*kit\b|\bmedkit\b|"
        r"\bheal(?:ing)?\s*(?:pad|pack|station|part|crystal)\b|\bheal\s+players?\b|"
        r"\bregen\w*\s*(?:pad|zone|station|part|platform|area)\b|\bregenerat\w+\s+(?:pad|zone|station|part|platform|area)\b",
    )


def _match_health_regen(lower: str) -> bool:
    if _has(lower, r"\b(?:health\s*bar|health\s+(?:gui|ui|hud)|health\s*(?:pack|kit|orb|station)|med\s*kit|medkit)\b"):
        return False
    return _has(
        lower,
        r"\b(?:health\s+regen\w*|regen\w*\s+(?:script|system|health|hp)|health\s+regenerat\w+|natural\s+(?:health\s+)?(?:regen|healing)|"
        r"heal\w*\s+over\s+time|slowly\s+heal\w*)\b|\bregen\b[^.?!]{0,25}\b(?:script|health|hp|over\s+time|slowly)\b",
    )


def _match_touch_door(lower: str) -> bool:
    if not _has(lower, r"\bdoors?\b|\bgate\b"):
        return False
    if _has(lower, r"\b(?:key\s*card|keycard|card|key|code|password|locked|lock|button|click|prompt)\b"):
        return False
    return _has(
        lower,
        r"\b(?:touch|touched|walk(?:s|ing)?\s+(?:in|into|through|up)|step(?:s|ping)?\s+(?:on|into)|auto(?:matic(?:ally)?)?)\b|"
        r"\bopens?\s+(?:when|on|as)\s+(?:you\s+|a\s+player\s+)?(?:touch|walk|step|approach)|\bopens?\s+automatically\b",
    )


def _match_damage_trap(lower: str) -> bool:
    if _has(lower, r"\b(?:kill\s*brick|safe\s*zone|health\s*pack|health\s*bar|beat|music|song|mouse|mousetrap|bear\s*trap)\b"):
        return False
    return _has(
        lower,
        r"\b(?:traps?|spikes?|spike\s*(?:traps?|parts?|strips?)|lava\s*(?:traps?|parts?|floors?)|damage\s*(?:traps?|parts?|zones?|floors?))\b",
    ) and _has(
        lower,
        r"\b(?:make|create|build|add|damage|damages|hurt|hurts|harm|harms|kills?|takes?\s+damage|deal\w*\s+damage)\b",
    )


def _match_ladder(lower: str) -> bool:
    if _has(lower, r"\b(?:leaderboard|leaderstats)\b"):
        return False
    return _has(lower, r"\bladders?\b|\bclimb(?:able|ing)?\s+(?:wall|rungs?|truss|trusses)\b|\btruss(?:es)?\b")


def _match_checkpoint(lower: str) -> bool:
    if _has(lower, r"\b(?:leaderboard|leaderstats|datastore)\b"):
        return False
    return _has(lower, r"\bcheckpoints?\b")


def _match_moving_platform(lower: str) -> bool:
    if _has(lower, r"\b(?:moving\s+platform|moving\s+part|platform\s+that\s+moves?|oscillating\s+platform|elevator|lift\s+platform|moving\s+floor)\b"):
        return True
    return _has(lower, r"\b(?:platform|part)\b") and _has(
        lower,
        r"\b(?:moves?\s+back\s+and\s+forth|moves?\s+up\s+and\s+down|moves?\s+automatically|moves?\s+on\s+its\s+own|tweens?\s+back\s+and\s+forth)\b",
    )


def _match_conveyor_belt(lower: str) -> bool:
    return _has(lower, r"\bconveyor(?:\s*belt)?s?\b|\bbelt\s+that\s+moves?\b")


def _match_spinner_part(lower: str) -> bool:
    if _has(lower, r"\b(?:wheel|fan|blade|turret|windmill|propeller|when\s+touched|on\s+touch|face\s+(?:the\s+)?player)\b"):
        return False
    return _has(
        lower,
        r"\b(?:make|create|build|add)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:spinning|rotating)\s+(?:part|block|platform|object|brick)\b|"
        r"\b(?:make|create|build|add)\s+(?:me\s+)?(?:a\s+|the\s+)?part\s+(?:that\s+)?(?:spins?|rotates?|turns?)\b|"
        r"\b(?:make|create|build)\s+(?:me\s+)?(?:a\s+|the\s+)?part\s+(?:spin|rotate)\b",
    )


def _match_kill_brick(lower: str) -> bool:
    if _has(lower, r"\b(?:kill|death)\s*(?:counter|tracker|leaderboard|stat)\b"):
        return False
    if _has(lower, r"\b(?:kill\s*brick|kill\s*wall|death\s*wall|instant\s+death|lava\s+wall|wall\s+of\s+death)\b"):
        return True
    if _has(lower, r"\bwall(?:s)?\s+that\s+(?:kills?|damages?|hurts?)\b"):
        return True
    return _has(lower, r"\bkill(?:s|ing)?\b") and _has(lower, r"\bpart\b|\bbrick\b|\bwall\b|\bfloor\b") and _has(lower, r"\btouch|\bstep|\bwalk")


def _match_safe_zone(lower: str) -> bool:
    return _has(lower, r"\bsafe\s*zone\b|\bdamage(?:s)?\s+players?\s+outside\b|\bhurt(?:s)?\s+players?\s+outside\b")


def _match_keycard_door(lower: str) -> bool:
    if _has(lower, r"\bkeycard\b|\bkey\s+card\b"):
        return True
    return _has(lower, r"\bdoor\b") and _has(lower, r"\b(?:key|card|unlock|locked|opens?\s+with)\b")


def _match_teleport_pad(lower: str) -> bool:
    if _has(lower, r"\bcheckpoint\b") and not _has(lower, r"\bpad\b|\bcooldown\b|\bsound\b|\bteleporter\b"):
        return False
    return _has(
        lower,
        r"\bteleport(?:er)?\b|\bteleport(?:er)?\s*(?:pad|platform)\b|\bteleport\b.*\b(?:pad|platform|cooldown|sound)\b|"
        r"\b(?:pad|platform)\b.*\bteleport\b",
    )


def _match_flashlight(lower: str) -> bool:
    return _has(lower, r"\bflashlight\b|\btorch\b|\btool\b.*\b(?:light|spotlight)\b|\b(?:light|spotlight)\b.*\btool\b")


def _match_projectile(lower: str) -> bool:
    if _has(lower, r"\b(?:shooter|fps)\s+game\b|\bgun\s+game\b|\bgame\s+with\s+guns\b"):
        return False
    if _has(lower, r"\b(?:sound|sounds|sound\s+effect|sfx|noise|audio|3d\s+model|model\s+of|shop|store|menu|gui|ui)\b"):
        return False
    return _has(
        lower,
        r"\bprojectile\b|\bbullet\b|\b(?:tool|gun|blaster|launcher)\b.*\b(?:shoots?|shooting|fires?|firing|launch(?:es)?|projectile)\b|"
        r"\b(?:shoots?|shooting|fires?|firing)\b.*\b(?:tool|gun|blaster|launcher|projectile)\b|"
        r"\b(?:make|create|build)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:basic\s+|simple\s+|working\s+|shooting\s+)?(?:guns?|blasters?|pistols?|rifles?|lasers?(?:\s+guns?)?|bows?|slingshots?|zappers?)\b",
    )


def _match_pet_follow(lower: str) -> bool:
    return _has(lower, r"\bpet(?:s)?\b") and _has(lower, r"\b(?:follow|follows|follower|player|chase|make|create|spawn)\b")


def _match_teams_balance(lower: str) -> bool:
    if not _has(lower, r"\bteams?\b"):
        return False
    if _has(lower, r"\b(?:balance|balanced|auto|assign|even)\b"):
        return True
    if _has(lower, r"\b(?:scoreboard|leaderboard|score|points)\b"):
        return False
    return _has(
        lower,
        r"\b(?:make|create|build|add|setup|set\s+up|give)\s+(?:a\s+|me\s+|the\s+)?teams?\b|\bteams?\s+(?:system|setup)\b|\bteam\s+up\s+players\b",
    )


def _match_day_night(lower: str) -> bool:
    return _has(lower, r"\bday\b.*\bnight\b|\bnight\b.*\bday\b") and _has(lower, r"\b(?:cycle|lighting|clock|time|sky)\b")


def _match_npc_waypoints(lower: str) -> bool:
    return (_has(lower, r"\bnpc\b") and _has(lower, r"\b(?:waypoint|waypoints|walk|walks|patrol|route|between)\b")) or (
        _has(lower, r"\bwaypoints?\b") and _has(lower, r"\b(?:npc|walk|patrol|move)\b")
    )


def _match_wave_system(lower: str) -> bool:
    return _has(lower, r"\bwaves?\b") and _has(lower, r"\b(?:system|enem|enemies|monster|spawn|round|survive)\b")


def _match_save_multiple(lower: str) -> bool:
    if _has(lower, r"\bshop\b|\bleaderboard\b"):
        return False
    return _has(lower, r"\bsave\b|\bsaving\b|\bdatastore\b|\bpersist\w*\b") and _has(
        lower, r"\b(?:multiple|values|stats|profile|table|many|all|coins?|points?|progress|data)\b"
    )


def _match_tween_model(lower: str) -> bool:
    return _has(lower, r"\btween(?:service)?\b") and _has(lower, r"\bmodel\b")


def _match_error_nil(lower: str) -> bool:
    return _has(lower, r"attempt\s+to\s+index\s+(?:a\s+)?nil|findfirstchild.*\bnil\b|\bnil\b.*findfirstchild|index\s+nil\s+with")


def _match_error_infinite_yield(lower: str) -> bool:
    if _has(lower, r"\binfinite\s+yield\b"):
        return True
    return _has(lower, r"\bwaitforchild\b") and _has(
        lower, r"\b(?:hang|hangs|hanging|stuck|forever|never\s+(?:loads?|appears?|returns?|finishes?))\b"
    )


def _match_error_call_nil(lower: str) -> bool:
    return _has(lower, r"\battempt\s+to\s+call\s+(?:a\s+)?nil\b|\bcall\s+a\s+nil\s+value\b|\bnil\s+value\b[^.?!]{0,20}\bcall")


def _match_error_cast(lower: str) -> bool:
    return _has(lower, r"\bunable\s+to\s+cast(?:\s+value)?\b|\bcast\s+value\s+to\s+object\b|\bcannot\s+cast\b")


def _match_error_script_timeout(lower: str) -> bool:
    return _has(
        lower,
        r"\bexhausted\s+allowed\s+execution\s+time\b|\bexceeded\s+allowed\s+execution\s+time\b|\bscript\s+timeout\b|\bscript\s+exhausted\b|\bscript\s+ran\s+too\s+long\b",
    )


def _match_error_http_403(lower: str) -> bool:
    return _has(
        lower,
        r"\bhttp\s*403\b|\b403\s*(?:error|forbidden)\b|\berror\s+403\b|\b403\s*\(\s*forbidden\s*\)|"
        r"\b(?:httpservice|getasync|postasync|requestasync)\b[^.?!]{0,40}\b(?:403|forbidden)\b|"
        r"\b(?:403|forbidden)\b[^.?!]{0,40}\b(?:httpservice|getasync|postasync|requestasync)\b",
    )


def _match_error_invalid_member(lower: str) -> bool:
    return _has(lower, r"\bnot\s+a\s+valid\s+member\b|\bis\s+not\s+a\s+member\s+of\b|\bnot\s+a\s+member\s+of\b")


def _match_error_argument_missing(lower: str) -> bool:
    return _has(lower, r"\bargument\s*#?\d*\s+(?:is\s+)?missing\b|\bmissing\s+or\s+nil\b|\bmissing\s+argument\b")


def _match_health_bar(lower: str) -> bool:
    # A bar above an NPC, enemy or part is a BillboardGui scripting lesson, not the on-screen HUD
    # recipe; keep this recipe for the player's own screen health bar.
    if _has(
        lower,
        r"\b(?:floating|overhead|above|over)\b[^.?!]{0,30}\b(?:health\s*bar|hp\s*bar)\b|"
        r"\b(?:health\s*bar|hp\s*bar)\b[^.?!]{0,30}\b(?:npc|enem(?:y|ies)|mob|boss|monster|billboard)\b|"
        r"\b(?:npc|enem(?:y|ies)|mob|boss|monster)\s+(?:health\s*bar|hp\s*bar)\b|"
        r"\bbillboard\s*gui\b",
    ):
        return False
    return _has(lower, r"\bhealth\s*bar\b|\bhp\s*bar\b|\bhealth\s+(?:gui|ui|hud)\b")


def _match_speed_pad(lower: str) -> bool:
    return _has(lower, r"\bspeed\s+boost\s+(?:pad|platform|zone)\b|\bspeed\s+pad\b|\bboost\s+pad\b|"
                         r"\bspeed\s+(?:pad|platform)\b")


def _match_dash(lower: str) -> bool:
    return _has(lower, r"\bdash\b|\bdash(?:ing)?\s+(?:system|ability|move|mechanic|key)\b|\bmake\s+(?:a\s+)?dash\b")


def _match_sound_play(lower: str) -> bool:
    if _has(lower, r"\b(?:generate|design|synthesize)\b"):
        return False
    if _has(
        lower,
        r"\b(?:make|create|build)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+|some\s+|new\s+)?(?:[a-z0-9'-]+\s+){0,5}?(?:sound|sfx|audio|music|sound\s+effect)\b",
    ) and not _has(lower, r"\bplay(?:s|ing)?\b|\bwhen\s+(?:clicked|touched|pressed)\b|\bsound\s+system\b"):
        return False
    return _has(
        lower,
        r"\bhow\s+do\s+i\s+play\s+(?:a\s+|the\s+)?sound\b|\bplay(?:s|ing)?\s+(?:a\s+|the\s+|some\s+)?(?:sound|sound\s+effect|music|audio)\b|"
        r"\bsound\s+when\s+(?:clicked|touched|pressed)\b|"
        r"\b(?:add|attach|insert|put)\s+(?:a\s+)?sound\b"
        r"(?!\s+(?:to|on|in|into)\s+(?:a\s+|the\s+|my\s+)?(?:tools?|weapons?|swords?|guns?|blasters?|flashlights?)\b)|"
        r"\bsound\s+(?:system|effect)\b.*\b(?:play|button|click|touch|part)\b|"
        r"\bplay\b[^.\n]{0,20}\bsound\b[^.\n]{0,30}\b(?:when|on\s+(?:click|touch|press))\b|"
        r"\bsound\b[^.\n]{0,15}\bplay(?:s|ing)?\b[^.\n]{0,30}\b(?:when|on\s+(?:click|touch|press))\b",
    )


def _match_dialogue(lower: str) -> bool:
    return _has(lower, r"\bdialogue\b|\bdialog\s+(?:system|box|tree|ui|gui)\b|\bnpc\s+(?:talk|talking|conversation)\b|"
                         r"\btalk(?:ing)?\s+to\s+(?:an?\s+)?npc\b")


def _match_quest(lower: str) -> bool:
    return _has(lower, r"\bquests?\b")


def _match_mobile_followup(lower: str) -> bool:
    return _has(lower, r"\bmobile\b|\bphone\b|\btouch\s+controls?\b") and _has(lower, r"^\s*(?:make|add|support|for|on)\b|\bmake\s+it\b|\badd\b|\bsupport\b")


RECIPES: list[tuple[str, Callable[[str], bool], Builder]] = [
    ("error_nil_findfirstchild", _match_error_nil, _error_nil_findfirstchild),
    ("error_call_nil", _match_error_call_nil, _error_call_nil),
    ("error_cast", _match_error_cast, _error_cast),
    ("error_script_timeout", _match_error_script_timeout, _error_script_timeout),
    ("error_http_403", _match_error_http_403, _error_http_403),
    ("error_infinite_yield", _match_error_infinite_yield, _error_infinite_yield),
    ("error_invalid_member", _match_error_invalid_member, _error_invalid_member),
    ("error_argument_missing", _match_error_argument_missing, _error_argument_missing),
    ("double_jump", _match_double_jump, _double_jump),
    ("sprint", _match_sprint, _sprint),
    ("leaderboard_top", _match_leaderboard_top, _leaderboard_top),
    ("leaderboard", _match_leaderboard, _leaderstats),
    ("inventory", _match_inventory, _inventory),
    ("gui_shop_button", _match_gui_shop_button, _gui_shop_button),
    ("mobile_detect", _match_mobile_detect, _mobile_detect),
    ("part_disappear", _match_part_disappear, _part_disappear),
    ("kill_brick_point", _match_kill_brick, _kill_brick_point),
    ("safe_zone", _match_safe_zone, _safe_zone),
    ("keycard_door", _match_keycard_door, _keycard_door),
    ("teleport_pad", _match_teleport_pad, _teleport_pad),
    ("flashlight_tool", _match_flashlight, _flashlight_tool),
    ("projectile_tool", _match_projectile, _projectile_tool),
    ("pet_follow", _match_pet_follow, _pet_follow),
    ("teams_balance", _match_teams_balance, _teams_balance),
    ("day_night", _match_day_night, _day_night),
    ("npc_waypoints", _match_npc_waypoints, _npc_waypoints),
    ("wave_system", _match_wave_system, _wave_system),
    ("save_multiple", _match_save_multiple, _save_multiple),
    ("tween_model", _match_tween_model, _tween_model),
    ("health_bar", _match_health_bar, _health_bar),
    ("speed_pad", _match_speed_pad, _speed_pad),
    ("jump_pad", _match_jump_pad, _jump_pad),
    ("coin_pickup", _match_coin_pickup, _coin_pickup),
    ("health_pack", _match_health_pack, _health_pack),
    ("health_regen", _match_health_regen, _health_regen),
    ("touch_door", _match_touch_door, _touch_door),
    ("damage_trap", _match_damage_trap, _damage_trap),
    ("checkpoint", _match_checkpoint, _checkpoint),
    ("ladder", _match_ladder, _ladder),
    ("moving_platform", _match_moving_platform, _moving_platform),
    ("conveyor_belt", _match_conveyor_belt, _conveyor_belt),
    ("spinner_part", _match_spinner_part, _spinner_part),
    ("dash", _match_dash, _dash),
    ("sword_tool", _match_sword_tool, _sword_tool),
    ("sound_play", _match_sound_play, _sound_play),
    ("dialogue_system", _match_dialogue, _dialogue_system),
    ("quest_system", _match_quest, _quest_system),
]


def match_recipe(
    request: str,
    *,
    parts: list[str] | None = None,
    follow_up: bool = False,
    previous_user: str = "",
) -> dict[str, Any] | None:
    """Return the best matching local recipe, or None when no recipe fits."""
    lower = re.sub(r"\s+", " ", (request or "").strip().lower())
    if not lower:
        return None
    flags = _flags(lower)
    matched: list[tuple[str, str, str]] = []
    for name, matcher, builder in RECIPES:
        if not matcher(lower):
            continue
        answer, thinking = builder(request, flags)
        matched.append((name, answer, thinking))
    if not matched:
        if follow_up and previous_user and _match_mobile_followup(lower):
            answer, thinking = _mobile_followup(request, flags, previous_user)
            return {
                "id": "mobile_followup",
                "answer": answer,
                "thinking": thinking,
                "title": "mobile support",
                "follow_up": True,
            }
        return None
    combines = bool(re.search(r"\b(?:and|plus|also)\b|&", lower)) or bool(parts and len(parts) >= 2)
    if len(matched) >= 2 and combines:
        chosen = matched[:2]
        (name1, answer1, thinking1), (name2, answer2, thinking2) = chosen
        label1, label2 = name1.replace("_", " "), name2.replace("_", " ")
        answer = _answer(
            f"Your request has two parts, so here are both checked scripts with their own placement notes.",
            f"**Part 1: {label1}**",
            answer1,
            f"**Part 2: {label2}**",
            answer2,
        )
        thinking = (
            f"You asked for {label1} and {label2} together. I combined two tested local recipes instead of keeping only one: "
            f"{thinking1} {thinking2}"
        )
        return {
            "id": f"{name1}+{name2}",
            "answer": answer,
            "thinking": thinking,
            "title": f"{label1} and {label2}",
            "follow_up": follow_up,
        }
    name, answer, thinking = matched[0]
    if parts and len(parts) >= 2:
        combined_text = f"{answer} {thinking}".lower()
        stop = {
            "make", "create", "build", "write", "that", "when", "with", "from", "into", "player", "players",
            "system", "part", "parts", "and", "the", "for", "give", "gives", "every", "then", "also", "that",
        }
        for part in parts:
            terms = [t for t in re.findall(r"[a-z]{3,}", (part or "").lower()) if t not in stop]
            if terms and not any(t in combined_text for t in terms):
                return None
    return {
        "id": name,
        "answer": answer,
        "thinking": thinking,
        "title": name.replace("_", " "),
        "follow_up": follow_up,
    }


def _mobile_followup(request: str, flags: dict[str, Any], previous_user: str) -> tuple[str, str]:
    prev = previous_user.lower()
    if _has(prev, r"\bshop\b|\bpurchase\b|\bbuy\b|\bsaved\s+coins\b"):
        code = """
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
local purchaseRemote = ReplicatedStorage:FindFirstChild("PurchaseRemote") or ReplicatedStorage:FindFirstChild("PurchaseEvent")

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "MobileShopGui"
screenGui.ResetOnSpawn = false
screenGui.Parent = playerGui

local button = Instance.new("TextButton")
button.Size = UDim2.fromOffset(150, 56)
button.Position = UDim2.new(0, 16, 1, -72)
button.Text = "Buy SpeedBoost"
button.TextScaled = true
button.Parent = screenGui

button.Activated:Connect(function()
    if purchaseRemote and purchaseRemote:IsA("RemoteEvent") then
        purchaseRemote:FireServer("SpeedBoost")
    end
end)
"""
        answer = _answer(
            f'Your earlier "{previous_user}" server Script already works on mobile because the server handles the purchase. '
            "For touch input, add this LocalScript in StarterPlayerScripts to create a large mobile shop button that fires the same RemoteEvent.",
            _code("lua", code),
            "The client never changes coins directly; it only sends the item name to the server, and the server still checks the price and cooldown. "
            "If your RemoteEvent has a different name, change the `purchaseRemote` line.",
        )
        thinking = (
            f'You asked to make the previous "{previous_user}" request work on mobile. I checked what needs touch input: '
            "the server purchase logic is device-independent, so I added a client TextButton that fires the existing RemoteEvent."
        )
        return answer, thinking
    code = """
local ContextActionService = game:GetService("ContextActionService")

local function onAction(_, state)
    if state == Enum.UserInputState.Begin then
        print("Touch button pressed")
    end
    return Enum.ContextActionResult.Pass
end

ContextActionService:BindAction("UseAction", onAction, true, Enum.KeyCode.E)
ContextActionService:SetTitle("UseAction", "Use")
"""
    answer = _answer(
        f'For your earlier "{previous_user}" work, ScreenGui buttons and ProximityPrompts already work on mobile. '
        "If the feature uses a keyboard key, replace the key handler with ContextActionService and pass `true` so Roblox adds a touch button:",
        _code("lua", code),
        "Put this LocalScript in StarterPlayerScripts. Replace the print with the same action your keyboard key runs. "
        "Use `UserInputService.TouchEnabled` when you only want to show mobile controls.",
    )
    thinking = (
        f'You asked to make the previous "{previous_user}" request work on mobile. I identified the input layer as the part that changes '
        "and used ContextActionService with createTouchButton enabled so the same action gets an on-screen button."
    )
    return answer, thinking


def selftest() -> list[tuple[str, bool]]:
    """Quick checks used by the reasoner selftest and Node tests."""
    checks: list[tuple[str, bool]] = []
    for prompt, recipe_id in [
        ("make a sprint system with a cooldown", "sprint"),
        ("How do I make a double jump?", "double_jump"),
        ("make a leaderboard that shows the top 10 players", "leaderboard_top"),
        ("make an inventory system", "inventory"),
        ("how do I use TweenService to move a model?", "tween_model"),
        ("How do I fix 'attempt to index nil with FindFirstChild'?", "error_nil_findfirstchild"),
    ]:
        match = match_recipe(prompt)
        checks.append((f"recipe {recipe_id}", bool(match and match["id"] == recipe_id and "```lua" in match["answer"] and match["thinking"])))
    return checks
