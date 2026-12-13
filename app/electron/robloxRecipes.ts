/**
 * Copyable Roblox recipes for the systems weak models get wrong most often.
 *
 * These are not training prose: every script is a complete, runnable pattern the model can adapt
 * instead of inventing one. A recipe may have more than one script (a LocalScript and its server
 * half), or two alternative versions (loop or touch); each is a separate labelled fence so the
 * model never has to guess which lines belong together. Recipes are selected only when the
 * request names the subject, so other turns do not pay for them. Every script is checked in
 * test/robloxRecipes.test.cjs against the same Luau preflight the chat uses and compiled as Lua
 * syntax where possible.
 */

export type RobloxRecipeScript = {
  /** The exact script type and place, shown above the fence. */
  label: string;
  /** The side the code runs on, for the preflight. */
  context: "Server" | "Client" | "Edit";
  code: string;
};

export type RobloxRecipe = {
  id: string;
  title: string;
  summary: string;
  /** Matched against the newest user message (or the last two). */
  triggers: RegExp;
  /** One or more complete scripts. Alternative versions are labelled as such. */
  scripts: RobloxRecipeScript[];
  notes: string;
};

export const ROBLOX_RECIPES: RobloxRecipe[] = [
  {
    id: "datastore-currency",
    title: "Saved currency and a leaderstats board",
    summary: "A server-owned coin value that loads, saves and survives a rejoin.",
    triggers: /\b(save|saving|saved|datastore|data store|leaderboard|leaderstats|currency|coins?|cash|gems?|persistent|progress)\b/i,
    scripts: [{
      label: "Server Script in ServerScriptService",
      context: "Server",
      code: `-- Publish this place first. Enable Studio Access to API Services in Game Settings -> Security.
-- An unpublished local place cannot use DataStore, even with API Services on.
local Players = game:GetService("Players")
local DataStoreService = game:GetService("DataStoreService")
local store = DataStoreService:GetDataStore("PlayerData_v1")

local function load(player)
    local ok, result = pcall(function()
        return store:GetAsync("player_" .. player.UserId)
    end)
    if not ok then
        warn("Load failed for " .. player.Name .. ": " .. tostring(result))
        return { coins = 0 }
    end
    if type(result) ~= "table" then return { coins = 0 } end
    return { coins = math.max(0, tonumber(result.coins) or 0) }
end

local function save(player, data)
    local ok, err = pcall(function()
        store:SetAsync("player_" .. player.UserId, data)
    end)
    if not ok then warn("Save failed for " .. player.Name .. ": " .. tostring(err)) end
end

local function onPlayerAdded(player)
    if player:FindFirstChild("leaderstats") then return end
    local data = load(player)
    local stats = Instance.new("Folder")
    stats.Name = "leaderstats"
    stats.Parent = player
    local coins = Instance.new("IntValue")
    coins.Name = "Coins"
    coins.Value = data.coins
    coins.Parent = stats
end

local function savePlayer(player)
    local stats = player:FindFirstChild("leaderstats")
    local coins = stats and stats:FindFirstChild("Coins")
    if coins then save(player, { coins = coins.Value }) end
end

Players.PlayerAdded:Connect(onPlayerAdded)
Players.PlayerRemoving:Connect(savePlayer)
for _, player in Players:GetPlayers() do onPlayerAdded(player) end

game:BindToClose(function()
    for _, player in Players:GetPlayers() do savePlayer(player) end
end)`,
    }],
    notes: "DataStore needs a published place: File -> Publish to Roblox, then enable Studio Access to API Services in Game Settings -> Security. An unpublished local place fails before the pcall runs. The server owns Coins. A client never sends an amount. Use UpdateAsync instead of SetAsync if two servers can write the same key.",
  },
  {
    id: "touch-currency",
    title: "A touched coin that grants currency",
    summary: "The server identifies the player from the character and grants 10 Coins with a debounce.",
    triggers: /\b(coin|coins|touch|touched|collect|pickup|reward)\b/i,
    scripts: [{
      label: "Server Script in ServerScriptService",
      context: "Server",
      code: `-- Server Script in ServerScriptService. The server identifies the player and grants.
local Players = game:GetService("Players")
local coin = workspace:WaitForChild("Coin")
coin.Anchored = true

local GRANT = 10
local WAIT_SECONDS = 1
local cooldown = {}

local function ensureCoins(player)
    local stats = player:FindFirstChild("leaderstats")
    if not stats then
        stats = Instance.new("Folder")
        stats.Name = "leaderstats"
        stats.Parent = player
    end
    local coins = stats:FindFirstChild("Coins")
    if not coins then
        coins = Instance.new("IntValue")
        coins.Name = "Coins"
        coins.Parent = stats
    end
    return coins
end

coin.Touched:Connect(function(hit)
    local character = hit.Parent
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    if not humanoid then return end
    local player = Players:GetPlayerFromCharacter(character)
    if not player then return end
    local now = os.clock()
    local last = cooldown[player]
    if last and now - last < WAIT_SECONDS then return end
    cooldown[player] = now
    local coins = ensureCoins(player)
    coins.Value = coins.Value + GRANT
end)

Players.PlayerRemoving:Connect(function(player)
    cooldown[player] = nil
end)`,
    }],
    notes: "A client must not change Coins. The debounce is per player and per server. Pair this with the DataStore recipe so the total survives a rejoin.",
  },
  {
    id: "server-authority",
    title: "Server-authoritative RemoteEvent",
    summary: "A validated purchase handled on the server, with no Players.LocalPlayer in server code.",
    triggers: /\b(remote|remotes|exploit|secure|purchase|buy|sell|trade|price|server.?authority)\b/i,
    scripts: [{
      label: "Server Script in ServerScriptService",
      context: "Server",
      code: `-- Server Script in ServerScriptService. The server never reads Players.LocalPlayer.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remotes = ReplicatedStorage:FindFirstChild("Remotes")
if not remotes then
    remotes = Instance.new("Folder")
    remotes.Name = "Remotes"
    remotes.Parent = ReplicatedStorage
end
local buy = remotes:FindFirstChild("BuyItem")
if not buy then
    buy = Instance.new("RemoteEvent")
    buy.Name = "BuyItem"
    buy.Parent = remotes
end

local PRICES = { Sword = 50, Shield = 75 }

local function ensureInventory(player)
    local inventory = player:FindFirstChild("Inventory")
    if not inventory then
        inventory = Instance.new("Folder")
        inventory.Name = "Inventory"
        inventory.Parent = player
    end
    return inventory
end

buy.OnServerEvent:Connect(function(player, itemName)
    if type(itemName) ~= "string" then return end
    local price = PRICES[itemName]
    if not price then return end
    local inventory = ensureInventory(player)
    if inventory:FindFirstChild(itemName) then return end
    local stats = player:FindFirstChild("leaderstats")
    local coins = stats and stats:FindFirstChild("Coins")
    if not coins or coins.Value < price then return end
    coins.Value = coins.Value - price
    local owned = Instance.new("BoolValue")
    owned.Name = itemName
    owned.Parent = inventory
    buy:FireClient(player, itemName, true)
end)`,
    }],
    notes: "The player comes from OnServerEvent, not Players.LocalPlayer. Validate type, price and ownership before changing state. This records ownership as a BoolValue under Inventory; replace it with the real Tool or item grant and keep the same check before charging. The LocalScript half is the client that calls buy:FireServer(itemName).",
  },
  {
    id: "combat-hit",
    title: "Server-authoritative melee hit",
    summary: "The client asks to attack; the server checks cooldown, range and the real target, then applies damage.",
    triggers: /\b(combat|attack|attacks|melee|sword|punch|hit|damage|fight|kill|weapon)\b/i,
    scripts: [
      {
        label: "Server Script in ServerScriptService",
        context: "Server",
        code: `-- Server Script in ServerScriptService. The server owns the hit and the damage.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remotes = ReplicatedStorage:FindFirstChild("Remotes")
if not remotes then
    remotes = Instance.new("Folder")
    remotes.Name = "Remotes"
    remotes.Parent = ReplicatedStorage
end
local attack = remotes:FindFirstChild("Attack")
if not attack then
    attack = Instance.new("RemoteEvent")
    attack.Name = "Attack"
    attack.Parent = remotes
end

local COOLDOWN = 0.45
local RANGE = 7
local DAMAGE = 18
local lastAttack = {}

attack.OnServerEvent:Connect(function(player)
    local character = player.Character
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    local root = character and character:FindFirstChild("HumanoidRootPart")
    if not humanoid or not root or humanoid.Health <= 0 then return end

    local now = os.clock()
    local previous = lastAttack[player]
    if previous and now - previous < COOLDOWN then return end
    lastAttack[player] = now

    local params = RaycastParams.new()
    params.FilterType = Enum.RaycastFilterType.Exclude
    params.FilterDescendantsInstances = { character }
    local result = workspace:Raycast(root.Position, root.CFrame.LookVector * RANGE, params)
    local target = result and result.Instance and result.Instance.Parent
    local targetHumanoid = target and target:FindFirstChildOfClass("Humanoid")
    if not targetHumanoid or targetHumanoid == humanoid then return end
    targetHumanoid:TakeDamage(DAMAGE)
end)

Players.PlayerRemoving:Connect(function(player)
    lastAttack[player] = nil
end)`,
      },
      {
        label: "LocalScript in StarterPlayer.StarterPlayerScripts",
        context: "Client",
        code: `-- LocalScript in StarterPlayer.StarterPlayerScripts. The client only asks to attack.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ContextActionService = game:GetService("ContextActionService")

local player = Players.LocalPlayer
local remotes = ReplicatedStorage:WaitForChild("Remotes")
local attack = remotes:WaitForChild("Attack")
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

ContextActionService:BindAction("StudioForgeAttack", function(_, state)
    if state == Enum.UserInputState.Begin then onAttack() end
    return Enum.ContextActionResult.Sink
end, true, Enum.UserInputType.MouseButton1, Enum.KeyCode.ButtonR2, Enum.KeyCode.F)`,
      },
    ],
    notes: "The client never sends a target, range or damage; the server derives all three. Tune COOLDOWN, RANGE and DAMAGE for the game. This is a melee hit, not a projectile. Add a hit sound or effect only after the server confirms the damage.",
  },
  {
    id: "gui-button",
    title: "GUI button that works on mouse, touch and gamepad",
    summary: "A complete LocalScript button and the server half that actually grants the reward.",
    triggers: /\b(gui|hud|button|menu|shop|inventory|claim|click|screen|interface)\b/i,
    scripts: [
      {
        label: "LocalScript in StarterPlayer.StarterPlayerScripts",
        context: "Client",
        code: `-- LocalScript in StarterPlayer.StarterPlayerScripts
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")
local remotes = ReplicatedStorage:WaitForChild("Remotes")
local claim = remotes:WaitForChild("ClaimReward")

local gui = Instance.new("ScreenGui")
gui.Name = "ClaimGui"
gui.ResetOnSpawn = false
gui.Parent = playerGui

local button = Instance.new("TextButton")
button.Name = "ClaimButton"
button.Size = UDim2.fromOffset(220, 56)
button.Position = UDim2.new(0.5, 0, 1, -40)
button.AnchorPoint = Vector2.new(0.5, 1)
button.Text = "Claim"
button.TextSize = 20
button.Selectable = true
button.Parent = gui

local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 12)
corner.Parent = button

local busy = false
button.Activated:Connect(function()
    if busy then return end
    busy = true
    claim:FireServer()
    task.delay(1, function() busy = false end)
end)`,
      },
      {
        label: "Server Script in ServerScriptService",
        context: "Server",
        code: `-- Server Script in ServerScriptService. Create the remote and grant on the server.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local remotes = ReplicatedStorage:FindFirstChild("Remotes")
if not remotes then
    remotes = Instance.new("Folder")
    remotes.Name = "Remotes"
    remotes.Parent = ReplicatedStorage
end
local claim = remotes:FindFirstChild("ClaimReward")
if not claim then
    claim = Instance.new("RemoteEvent")
    claim.Name = "ClaimReward"
    claim.Parent = remotes
end

local lastClaim = {}

local function ensureCoins(player)
    local stats = player:FindFirstChild("leaderstats")
    if not stats then
        stats = Instance.new("Folder")
        stats.Name = "leaderstats"
        stats.Parent = player
    end
    local coins = stats:FindFirstChild("Coins")
    if not coins then
        coins = Instance.new("IntValue")
        coins.Name = "Coins"
        coins.Parent = stats
    end
    return coins
end

claim.OnServerEvent:Connect(function(player)
    local now = os.clock()
    local previous = lastClaim[player]
    if previous and now - previous < 5 then return end
    lastClaim[player] = now
    local coins = ensureCoins(player)
    coins.Value = coins.Value + 10
end)

Players.PlayerRemoving:Connect(function(player)
    lastClaim[player] = nil
end)`,
      },
    ],
    notes: "Create both scripts. The button does nothing without the server half; the server creates Remotes and grants 10 Coins, and creates leaderstats.Coins if another script has not. Never grant currency from the LocalScript. The ScreenGui must be parented to Players.LocalPlayer.PlayerGui at runtime, never to StarterPlayerScripts.",
  },
  {
    id: "part-motion",
    title: "A part that moves on a loop or on touch",
    summary: "Two complete Anchored TweenService versions. Copy one, not both.",
    triggers: /\b(move|moving|moves|spin|spinning|rotate|rotating|platform|elevator|conveyor|touch|touched|bounce)\b/i,
    scripts: [
      {
        label: "Loop version — Server Script in ServerScriptService (copy this one, or the touch version)",
        context: "Server",
        code: `-- Server Script in ServerScriptService. Loop version: copy this one OR the touch version.
local TweenService = game:GetService("TweenService")
local platform = workspace:WaitForChild("MovingPlatform")
local pointA = Vector3.new(0, 10, 0)
local pointB = Vector3.new(0, 10, 30)
local travel = 3

platform.Anchored = true

local function moveTo(target)
    local tween = TweenService:Create(platform, TweenInfo.new(travel, Enum.EasingStyle.Sine), { Position = target })
    tween:Play()
    return tween
end

task.spawn(function()
    while platform.Parent do
        moveTo(pointB).Completed:Wait()
        task.wait(0.5)
        moveTo(pointA).Completed:Wait()
        task.wait(0.5)
    end
end)`,
      },
      {
        label: "Touch version — Server Script in ServerScriptService (copy this instead of the loop)",
        context: "Server",
        code: `-- Server Script in ServerScriptService. Touch version: copy this INSTEAD of the loop version.
local TweenService = game:GetService("TweenService")
local platform = workspace:WaitForChild("MovingPlatform")
local pointA = Vector3.new(0, 10, 0)
local pointB = Vector3.new(0, 10, 30)
local travel = 3

platform.Anchored = true
local busy = false

local function moveTo(target)
    local tween = TweenService:Create(platform, TweenInfo.new(travel, Enum.EasingStyle.Sine), { Position = target })
    tween:Play()
    return tween
end

platform.Touched:Connect(function(hit)
    local humanoid = hit.Parent and hit.Parent:FindFirstChildOfClass("Humanoid")
    if not humanoid or busy then return end
    busy = true
    moveTo(pointB).Completed:Wait()
    task.wait(1)
    moveTo(pointA).Completed:Wait()
    busy = false
end)`,
      },
    ],
    notes: "Keep the part Anchored. Use TweenService for smooth motion, not a Position loop. Copy exactly one of the two versions; do not run both.",
  },
];

/** Plan mode must not receive copy-this-script guidance; it may only inspect and plan. */
export function robloxTurnGuidanceForMode(mode: string, userText: string): string {
  return mode === "Plan" ? "" : robloxTurnGuidance(userText);
}

/** The recipes that match a request, capped so a small context is not flooded. */
export function selectRobloxRecipes(userText: string, limit = 3): RobloxRecipe[] {
  if (typeof userText !== "string" || !userText.trim()) return [];
  return ROBLOX_RECIPES.filter((recipe) => recipe.triggers.test(userText)).slice(0, limit);
}

function renderScript(script: RobloxRecipeScript): string {
  return `**${script.label}**\n\`\`\`lua\n${script.code}\n\`\`\``;
}

/**
 * The system-prompt block. The header tells the model these are patterns to adapt, not a new
 * task. The Build contract points at this block, so a weak model reads the recipe first.
 */
export function robloxTurnGuidance(userText: string): string {
  const recipes = selectRobloxRecipes(userText);
  if (recipes.length === 0) return "";
  return `## Copyable Roblox recipes — start from the matching one
These are correct patterns, not placeholders. Copy each script exactly, then change only the names, paths and values the request names. If a recipe has more than one script, create each one. If it has two alternative versions, copy only one. Keep the server/client split and the exact API calls.
${recipes.map((recipe) => `### ${recipe.title}\n${recipe.summary}\n${recipe.scripts.map(renderScript).join("\n\n")}\n${recipe.notes}`).join("\n\n")}`;
}
