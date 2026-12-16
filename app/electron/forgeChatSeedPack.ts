/**
 * Extra built-in Forge chat patterns.
 *
 * These records widen the local reference index beyond the starter examples. They are written
 * as practical answers: the server/client split first, then a short example, then a test. They
 * contain no secrets and are not read from a user's game files.
 */
import type { ForgeChatKind, ForgeChatRecord } from "./forgeChatCorpus";

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function seed(
  kind: ForgeChatKind,
  title: string,
  text: string,
  tags: string[],
): ForgeChatRecord {
  const body = text.replace(/\r\n?/g, "\n").trim();
  return {
    id: `forge-pack-${stableHash(`${kind}\n${title}\n${body}`)}`,
    kind,
    title,
    text: body,
    source: "Forge AI built-in",
    tags: [...new Set(tags.map((tag) => tag.toLowerCase()).filter(Boolean))].slice(0, 24),
  };
}

export const FORGE_CHAT_SEED_PACK: ForgeChatRecord[] = [
  seed(
    "coding",
    "Kill brick with a server debounce",
    `A red block that hurts players is a kill brick. Put the damage on the server. Do not trust the local character's health or fire twice for one touch, and do not destroy the brick.

local part = script.Parent
local cooldown = {}
part.Touched:Connect(function(hit)
    local character = hit:FindFirstAncestorOfClass("Model")
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    local player = character and game.Players:GetPlayerFromCharacter(character)
    if not humanoid or not player or cooldown[player] then return end
    cooldown[player] = true
    humanoid:TakeDamage(25)
    task.delay(0.5, function() cooldown[player] = nil end)
end)

The brick stays in place and damages each player who touches it. Use a debounce per player. Test a fast double touch, a dead humanoid and a respawn.`,
    ["killbrick", "killzone", "red", "block", "hurt", "damage", "touched", "debounce", "server-authority"],
  ),
  seed(
    "coding",
    "Sprint stamina with server checks",
    `A stamina bar drains while the player runs. The client sends only a true or false sprint request; the server owns the stamina value.

-- ReplicatedStorage: create a RemoteEvent named Sprint.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local remote = ReplicatedStorage:WaitForChild("Sprint")
local stamina = {}
local SPRINT_SPEED = 28
local WALK_SPEED = 16

remote.OnServerEvent:Connect(function(player, wanted)
    if typeof(wanted) ~= "boolean" then return end
    stamina[player] = stamina[player] or 100
    local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
    if not humanoid or stamina[player] <= 0 then return end
    humanoid.WalkSpeed = wanted and SPRINT_SPEED or WALK_SPEED
end)

RunService.Heartbeat:Connect(function(dt)
    for player, value in stamina do
        local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
        if not humanoid then continue end
        local sprinting = humanoid.WalkSpeed == SPRINT_SPEED
        local nextValue = math.clamp(value + (sprinting and -20 or 12) * dt, 0, 100)
        stamina[player] = nextValue
        remote:FireClient(player, nextValue)
        if nextValue <= 0 and sprinting then humanoid.WalkSpeed = WALK_SPEED end
    end
end)

-- StarterPlayerScripts
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local remote = ReplicatedStorage:WaitForChild("Sprint")
local bar = script.Parent

remote.OnClientEvent:Connect(function(value)
    bar.Size = UDim2.fromScale(math.clamp(value / 100, 0, 1), 1)
end)

Do not use Humanoid.Health for stamina. Test holding sprint until empty, releasing it, and a respawn.`,
    ["sprint", "stamina", "drain", "running", "run", "bar", "movement", "remote", "server-authority"],
  ),
  seed(
    "coding",
    "Dash with a server cooldown",
    `Make a dash a server-owned action. The client sends a request; the server checks the cooldown, direction and distance before it moves the character.

local lastDash = {}
local COOLDOWN = 3

local function dash(player, direction)
    local now = workspace:GetServerTimeNow()
    if now - (lastDash[player] or 0) < COOLDOWN then return end
    local character = player.Character
    local root = character and character:FindFirstChild("HumanoidRootPart")
    if not root or typeof(direction) ~= "Vector3" then return end
    lastDash[player] = now
    local target = root.Position + direction.Unit * 12
    character:PivotTo(CFrame.new(target) * root.CFrame.Rotation)
end

Validate the direction length and raycast the path. Test two fast requests, a wall and a respawn.`,
    ["dash", "cooldown", "movement", "server-authority"],
  ),
  seed(
    "coding",
    "Keycard door with ProximityPrompt",
    `A keycard door must check the card on the server. The prompt only sends the interaction.

local prompt = doorPart:FindFirstChildOfClass("ProximityPrompt")
prompt.Triggered:Connect(function(player)
    local card = player.Backpack:FindFirstChild("Keycard") or player.Character:FindFirstChild("Keycard")
    if not card then return end
    doorPart.CanCollide = false
    doorPart.Transparency = 0.7
    task.delay(3, function()
        doorPart.CanCollide = true
        doorPart.Transparency = 0
    end)
end)

Check the tool name, a server-side keycard flag or a saved permission. Test a player with no card, two cards and a rejoin.`,
    ["door", "keycard", "proximityprompt", "security"],
  ),
  seed(
    "coding",
    "Moving platform with TweenService",
    `Anchor the platform and move it on the server with TweenService. This keeps the path the same for every player.

local TweenService = game:GetService("TweenService")
local platform = script.Parent
local start = platform.Position
local finish = start + Vector3.new(0, 12, 0)
local info = TweenInfo.new(2, Enum.EasingStyle.Sine, Enum.EasingDirection.InOut, -1, true)

TweenService:Create(platform, info, { Position = finish }):Play()

Keep riders attached. Test a player standing on the platform at both ends and a server restart.`,
    ["platform", "tween", "movement", "tweenservice"],
  ),
  seed(
    "coding",
    "Conveyor belt with AssemblyLinearVelocity",
    `A conveyor belt moves a character along a surface. A fixed belt that is anchored cannot move by itself: do not set AssemblyLinearVelocity on an anchored part and expect it to travel. Move the player while the character touches the belt.

local RunService = game:GetService("RunService")
local belt = script.Parent
local speed = 8
local onBelt = {}

belt.Touched:Connect(function(hit)
    local character = hit:FindFirstAncestorOfClass("Model")
    local player = character and game.Players:GetPlayerFromCharacter(character)
    if player then onBelt[player] = true end
end)
belt.TouchEnded:Connect(function(hit)
    local character = hit:FindFirstAncestorOfClass("Model")
    local player = character and game.Players:GetPlayerFromCharacter(character)
    if player then onBelt[player] = nil end
end)

RunService.Heartbeat:Connect(function()
    for player in onBelt do
        local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
        if humanoid then humanoid:Move(belt.CFrame.LookVector * speed, false) end
    end
end)

For a free, unanchored assembly, AssemblyLinearVelocity is an option. For a fixed belt, move the character. Test a crate, a player and a rejoin.`,
    ["conveyor", "velocity", "physics", "assemblylinearvelocity", "touched", "movement"],
  ),
  seed(
    "coding",
    "Trampoline with a capped launch",
    `Launch the character from the server and cap the vertical speed. Do not let a touch add unlimited force or leave a permanent jump power.

local part = script.Parent
local LAUNCH = 70
local cooldown = {}

part.Touched:Connect(function(hit)
    local character = hit:FindFirstAncestorOfClass("Model")
    local humanoid = character and character:FindFirstChildOfClass("Humanoid")
    local player = character and game.Players:GetPlayerFromCharacter(character)
    if not humanoid or not player or cooldown[player] then return end
    cooldown[player] = true
    local originalJumpPower = humanoid.JumpPower
    humanoid.JumpPower = LAUNCH
    humanoid.Jump = true
    task.delay(0.3, function()
        if humanoid.Parent then humanoid.JumpPower = originalJumpPower end
        cooldown[player] = nil
    end)
end)

Test repeated bounces on a pad, a low ceiling and a player with a custom jump power.`,
    ["trampoline", "bounce", "pad", "launch", "velocity", "touched"],
  ),
  seed(
    "coding",
    "Spinning coin with TweenService",
    `A decorative coin can spin in a loop. Use a client script for view-only motion; use the server if the spin affects gameplay. Keep the coin anchored.

local RunService = game:GetService("RunService")
local coin = script.Parent

RunService.Heartbeat:Connect(function(dt)
    coin.CFrame = coin.CFrame * CFrame.Angles(0, dt * 2, 0)
end)

A full 360-degree tween ends at the same orientation as its start, so a frame loop is clearer for a continuous spin. Stop the loop when the coin is removed. Test on a low-end phone.`,
    ["coin", "spin", "tween", "tweenservice", "runservice"],
  ),
  seed(
    "coding",
    "Coin pickup with leaderstats",
    `Create leaderstats on the server, then award a coin in a server script. A touch can fire more than once.

local Players = game:GetService("Players")
Players.PlayerAdded:Connect(function(player)
    local stats = Instance.new("Folder")
    stats.Name = "leaderstats"
    local coins = Instance.new("IntValue")
    coins.Name = "Coins"
    coins.Value = 0
    coins.Parent = stats
    stats.Parent = player
end)

local part = script.Parent
local cooldown = {}
part.Touched:Connect(function(hit)
    local character = hit:FindFirstAncestorOfClass("Model")
    local player = character and Players:GetPlayerFromCharacter(character)
    if not player or cooldown[player] then return end
    cooldown[player] = true
    player.leaderstats.Coins.Value += 1
    part:Destroy()
end)

Save the value later with DataStore. Test a double touch and a rejoin.`,
    ["coin", "leaderstats", "touched", "debounce", "pickup"],
  ),
  seed(
    "coding",
    "Health bar that follows the humanoid",
    `Draw the health bar on the client and read the humanoid's health. Do not let the client own the health value.

local bar = script.Parent
local player = game.Players.LocalPlayer
local function watch(character)
    local humanoid = character:WaitForChild("Humanoid")
    local function update()
        bar.Size = UDim2.fromScale(math.clamp(humanoid.Health / humanoid.MaxHealth, 0, 1), 1)
    end
    update()
    humanoid.HealthChanged:Connect(update)
end
watch(player.Character or player.CharacterAdded:Wait())
player.CharacterAdded:Connect(watch)

Use TweenService for a smooth fill. Disconnect the old connection when the character respawns. Test damage and a max-health change.`,
    ["healthbar", "healthchanged", "ui", "humanoid"],
  ),
  seed(
    "coding",
    "Inventory hotbar with server-owned tools",
    `Keep the inventory on the server and draw a hotbar on the client. A client click requests a slot; the server equips that tool. Store the player's items after a rejoin.

local function equip(player, slot)
    if typeof(slot) ~= "number" or slot < 1 or slot > 9 then return end
    local tool = player.Backpack:GetChildren()[slot]
    if tool and tool:IsA("Tool") then
        player.Character.Humanoid:EquipTool(tool)
    end
end

Do not trust a tool object sent by the client. Send the slot number, then look up the tool on the server. Save the item ids with the player's data and rebuild the hotbar on join. Test a full backpack, a rejoin and a tool already equipped.`,
    ["inventory", "hotbar", "tools", "ui", "items", "saving", "rejoin", "server-authority"],
  ),
  seed(
    "coding",
    "NPC dialogue with ProximityPrompt",
    `An NPC can talk through a ProximityPrompt and a server-side RemoteEvent. The server decides what dialogue is available.

local prompt = npc:FindFirstChildOfClass("ProximityPrompt")
prompt.Triggered:Connect(function(player)
    local remote = game.ReplicatedStorage:FindFirstChild("Dialogue")
    remote:FireClient(player, {
        speaker = npc.Name,
        text = "The west gate is locked. Find the blue keycard.",
    })
end)

The client only renders the text. Validate a prompt distance and cooldown on the server. Test two players and a prompt while the NPC is removed.`,
    ["npc", "dialogue", "proximityprompt", "remote"],
  ),
  seed(
    "coding",
    "Quest state on the server",
    `Store quest progress on the server, not in a client table. A player attribute is a quick local state; a DataStore is the durable save.

local function setStage(player, stage)
    if typeof(stage) ~= "number" or stage < 0 or stage > 3 then return end
    player:SetAttribute("QuestStage", stage)
end

player:GetAttributeChangedSignal("QuestStage"):Connect(function()
    local stage = player:GetAttribute("QuestStage")
    -- Update the quest marker on the server and save the stage.
end)

Save the stage with the rest of the player's data. Test a new player, a rejoin and a stage change during combat.`,
    ["quest", "attribute", "datastore", "server-authority"],
  ),
  seed(
    "coding",
    "Shop purchase with a server price check",
    `A shop must read the price from a server table. Never trust the price or the balance sent by the client.

local SHOP = {
    SpeedBoost = { price = 50 },
}

local function buy(player, itemId)
    if typeof(itemId) ~= "string" then return end
    local item = SHOP[itemId]
    if not item or player.leaderstats.Coins.Value < item.price then return end
    player.leaderstats.Coins.Value -= item.price
    -- Grant the item and save it in the same player record.
end

Validate the item id, the price and ownership. Test two fast clicks and a rejoin.`,
    ["shop", "price", "purchase", "remote", "server-authority"],
  ),
  seed(
    "coding",
    "Round timer owned by the server",
    `The server owns the round state and the countdown. The client only displays the remaining time.

local state = "Waiting"
local timeLeft = 0

local function startRound()
    if state ~= "Waiting" then return end
    state = "Playing"
    timeLeft = 120
    for seconds = timeLeft, 0, -1 do
        timeLeft = seconds
        task.wait(1)
    end
    state = "Results"
end

Use one loop and a single source of truth. Test a late join, a player leaving and a server restart.`,
    ["round", "timer", "countdown", "state", "server-authority"],
  ),
  seed(
    "coding",
    "Balance teams on the server",
    `Assign teams on the server so every client sees the same teams. Count the players, then move only as many as needed.

local Teams = game:GetService("Teams")
local Red = Teams.Red
local Blue = Teams.Blue

local function balance(player)
    if #Red:GetPlayers() <= #Blue:GetPlayers() then
        player.Team = Red
    else
        player.Team = Blue
    end
    player.Neutral = false
end

Run this on join and after a player leaves. Test an odd player count and a player who joins during the countdown.`,
    ["team", "balance", "players", "round"],
  ),
  seed(
    "coding",
    "Teleport a player with TeleportService",
    `Use TeleportService on the server. Wrap the call in pcall so a failed teleport can show a message.

local TeleportService = game:GetService("TeleportService")
local PLACE_ID = 123456789

local function send(player)
    local ok, err = pcall(function()
        TeleportService:Teleport(PLACE_ID, player)
    end)
    if not ok then
        warn("Teleport failed for " .. player.Name .. ": " .. tostring(err))
    end
end

Do not teleport from a client RemoteEvent without a server check. Test one player, two players and a full server.`,
    ["teleport", "teleportservice", "pcall", "server-authority"],
  ),
  seed(
    "coding",
    "Award a badge once",
    `Award a badge on the server and handle a failed request. Check ownership before you show a success message.

local BadgeService = game:GetService("BadgeService")
local BADGE_ID = 123456789

local function award(player)
    local owns = BadgeService:UserHasBadgeAsync(player.UserId, BADGE_ID)
    if owns then return end
    local ok, awarded = pcall(function()
        return BadgeService:AwardBadge(player.UserId, BADGE_ID)
    end)
    if not ok or not awarded then
        warn("Badge award failed")
    end
end

Test a player who already owns the badge and a network failure.`,
    ["badge", "awardbadge", "badgeservice", "pcall"],
  ),
  seed(
    "coding",
    "Play a sound on the correct side",
    `Use a Sound in a SoundService group for audio. A local sound plays only for one client; a server sound plays for everyone near it.

local SoundService = game:GetService("SoundService")
local sound = SoundService:FindFirstChild("Click")

sound:Play()

For a 3D sound, parent it to a BasePart or Attachment and set RollOffMode and RollOffMaxDistance. Test on a phone and with the volume at zero.`,
    ["sound", "soundservice", "audio", "music"],
  ),
  seed(
    "coding",
    "Music zone with a local sound",
    `Play zone music on the client. Use one local sound and a debounce so a player does not restart it every frame.

local player = game.Players.LocalPlayer
local sound = script.Parent.Sound
local inside = false

script.Parent.Touched:Connect(function(hit)
    if hit.Parent ~= player.Character then return end
    inside = true
    if not sound.IsPlaying then sound:Play() end
end)

script.Parent.TouchEnded:Connect(function(hit)
    if hit.Parent ~= player.Character then return end
    inside = false
    sound:Stop()
end)

A client script can hear the part only if the part is replicated. Test a fast enter and exit and a respawn.`,
    ["music", "zone", "touched", "audio", "client"],
  ),
  seed(
    "coding",
    "Camera shake on the client",
    `Camera motion belongs on the client. Keep the base camera CFrame and add a small offset each frame.

local RunService = game:GetService("RunService")
local camera = workspace.CurrentCamera
local strength = 0

RunService.RenderStepped:Connect(function(dt)
    if strength <= 0 then return end
    local offset = CFrame.Angles(math.rad(math.random(-2, 2)), math.rad(math.random(-2, 2)), 0)
    camera.CFrame = camera.CFrame * offset
    strength = math.max(0, strength - dt * 2)
end)

Return the camera to its normal state after a shake. Test with the default camera and a phone.`,
    ["camera", "shake", "renderstepped", "client"],
  ),
  seed(
    "coding",
    "Lock the camera to first person",
    `Set CameraMode on the client. The server does not need to own a view preference.

local player = game.Players.LocalPlayer
player.CameraMode = Enum.CameraMode.LockFirstPerson

If the game has a toggle, save the preference on the client or in the player's settings. Test a respawn, a cutscene and a mobile device before you keep the lock.`,
    ["camera", "firstperson", "client", "mobile"],
  ),
  seed(
    "coding",
    "Scale UI for phones",
    `Use a UIScale and an AspectRatioConstraint instead of one fixed pixel size. Set the scale from the viewport size.

local gui = script.Parent
local scale = gui:FindFirstChildOfClass("UIScale") or Instance.new("UIScale")
scale.Parent = gui

local function fit()
    local viewport = workspace.CurrentCamera.ViewportSize
    scale.Scale = math.clamp(viewport.X / 1280, 0.8, 1.4)
end
fit()
workspace.CurrentCamera:GetPropertyChangedSignal("ViewportSize"):Connect(fit)

Keep text at least 14 px and every button at least 44 px. Test a small phone, a tablet and a 4K screen.`,
    ["ui", "uiscale", "mobile", "scaling"],
  ),
  seed(
    "coding",
    "Connect a GUI button to the server",
    `A button belongs on the client, but the action belongs on the server. Send a small intent, then validate it on the server.

local button = script.Parent
local remote = game.ReplicatedStorage:FindFirstChild("Buy")

button.Activated:Connect(function()
    remote:FireServer("SpeedBoost")
end)

The server checks the item id, the price and the player's balance. Ignore a client-sent price. Test two fast clicks and a player with no coins.`,
    ["button", "gui", "remote", "ui", "server-authority"],
  ),
  seed(
    "coding",
    "Retry a DataStore save with pcall",
    `A DataStore call can fail. Retry a small number of times with a delay, and return an error instead of pretending the save worked.

local function update(id, transform)
    for attempt = 1, 3 do
        local ok, result = pcall(function()
            return store:UpdateAsync(id, transform)
        end)
        if ok then return result end
        task.wait(2 ^ attempt)
    end
    return nil
end

Do not retry forever. On failure, keep the player's data in memory and tell the player that the save is pending. Test with a forced failure.`,
    ["datastore", "retry", "pcall", "saving"],
  ),
  seed(
    "coding",
    "Stop a connection from leaking",
    `Keep every connection you create and disconnect it when the object goes away. A connection on a removed object can keep a script and its captured data alive.

local connections = {}
local function connect(signal, handler)
    local connection = signal:Connect(handler)
    table.insert(connections, connection)
    return connection
end

local function cleanup()
    for _, connection in connections do
        connection:Disconnect()
    end
    table.clear(connections)
end
script.Parent.Destroying:Connect(cleanup)

Test a screen that is opened and closed 20 times and watch memory in the MicroProfiler.`,
    ["connection", "disconnect", "memory", "cleanup"],
  ),
  seed(
    "coding",
    "Use task.wait instead of wait",
    `Use the task library in current Luau. It is the supported scheduler and does not have the old wait throttling.

task.wait(1)
task.spawn(function()
    print("Runs after the current frame")
end)
task.delay(2, function()
    print("Runs later")
end)

Do not use wait, spawn or delay in new code. Replace an old loop one step at a time and test the timing.`,
    ["task.wait", "scheduler", "luau", "deprecated"],
  ),
  seed(
    "coding",
    "Handle an error with pcall",
    `Wrap a call that can fail, then check the error. Do not hide the error and do not continue as if the call worked.

local ok, result = pcall(function()
    return DataStore:GetAsync("player_123")
end)
if not ok then
    warn("Save load failed: " .. tostring(result))
    return nil
end
return result

Return a clear value from the function. Test a good key, a missing key and a forced error.`,
    ["pcall", "error", "datastore", "debugging"],
  ),
  seed(
    "coding",
    "ModuleScript with one public table",
    `Return one table from a ModuleScript and keep its internal state local.

local Shop = {}
local items = {
    SpeedBoost = 50,
}

function Shop.getPrice(itemId: string): number?
    return items[itemId]
end

return Shop

Require the module once on the server and reuse it. Do not require a ModuleScript from both a client and the server if it holds server state. Test a missing item and a new item.`,
    ["module", "modulescript", "architecture"],
  ),
  seed(
    "coding",
    "Type Luau values with strict mode",
    `Turn on strict mode and type the values that cross a function boundary. Types catch a missing field before a live game does.

--!strict
type PlayerData = {
    coins: number,
    level: number,
}

local function addCoins(data: PlayerData, amount: number): PlayerData
    return {
        coins = data.coins + amount,
        level = data.level,
    }
end

Start with the server modules. Do not use any to silence a real missing-field error. Test with a deliberate wrong field.`,
    ["strict", "types", "luau", "typed-luau"],
  ),
  seed(
    "coding",
    "Raycast gun with a server hit check",
    `The server performs the raycast and applies damage. The client can show a muzzle flash, but it must not decide the hit.

local tool = script.Parent
local muzzle = tool:FindFirstChild("Muzzle") or tool:FindFirstChild("Handle")
local character = tool.Parent
local player = game.Players:GetPlayerFromCharacter(character)
if not muzzle or not player then return end

local params = RaycastParams.new()
params.FilterType = Enum.RaycastFilterType.Exclude
params.FilterDescendantsInstances = { character }

local ray = workspace:Raycast(muzzle.Position, muzzle.CFrame.LookVector * 200, params)
if not ray or not ray.Instance then return end
local model = ray.Instance:FindFirstAncestorOfClass("Model")
local humanoid = model and model:FindFirstChildOfClass("Humanoid")
if humanoid and humanoid.Parent ~= character then
    humanoid:TakeDamage(20)
end

Validate the shot rate, range and friendly fire. Test a wall, a moving target and two fast shots.`,
    ["gun", "raycast", "weapon", "combat", "server-authority"],
  ),
  seed(
    "coding",
    "Melee hitbox on the server",
    `Use a spatial query on the server for a melee hit. The client only sends the attack request.

local params = OverlapParams.new()
params.FilterDescendantsInstances = { character }
local parts = workspace:GetPartBoundsInBox(hitbox.CFrame, hitbox.Size, params)

for _, part in parts do
    local model = part:FindFirstAncestorOfClass("Model")
    local humanoid = model and model:FindFirstChildOfClass("Humanoid")
    if humanoid and humanoid.Parent ~= character then
        humanoid:TakeDamage(15)
    end
end

Cap the hit count and check the cooldown. Test a single target, two targets and a miss.`,
    ["melee", "hitbox", "weapon", "combat", "server-authority"],
  ),
  seed(
    "coding",
    "Ragdoll a character on death",
    `A simple ragdoll needs joints and a client that can simulate the body. Turn off the default death joint break first.

local humanoid = character:FindFirstChildOfClass("Humanoid")
humanoid.BreakJointsOnDeath = false

-- Create BallSocketConstraints between the body parts on the server or client.
-- The client can own the local ragdoll; the server still owns health and death.

Test a death on a slope, a respawn and two players. Do not trust a client ragdoll to change health.`,
    ["ragdoll", "physics", "death", "client"],
  ),
  seed(
    "coding",
    "Respawn after a humanoid dies",
    `Listen for Died on the server and let the player load again. Keep the respawn time short and clear.

local Players = game:GetService("Players")
Players.PlayerAdded:Connect(function(player)
    player.CharacterAdded:Connect(function(character)
        local humanoid = character:WaitForChild("Humanoid")
        humanoid.Died:Connect(function()
            task.wait(3)
            player:LoadCharacter()
        end)
    end)
end)

Do not stack a new respawn connection on every death. Test a reset, a kill brick and a player who leaves during the delay.`,
    ["died", "respawn", "humanoid", "death"],
  ),
  seed(
    "coding",
    "SpawnLocation for each team",
    `Set the SpawnLocation properties on the server. A neutral spawn is often safer for a lobby.

local spawn = script.Parent
spawn.Neutral = true
spawn.Duration = 0
spawn.AllowTeamChangeOnTouch = false

For a team spawn, set TeamColor and Neutral to false. Test a new player, a team switch and a spawn that is blocked by a part.`,
    ["spawn", "spawnlocation", "team", "lobby"],
  ),
  seed(
    "coding",
    "Apply a HumanoidDescription",
    `Load an avatar description on the server and apply it to the humanoid. Wrap the request because the web call can fail.

local Players = game:GetService("Players")
local userId = 1

local function apply(player)
    local ok, description = pcall(function()
        return Players:GetHumanoidDescriptionFromUserIdAsync(userId)
    end)
    if not ok or not description then return end
    local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
    if humanoid then humanoid:ApplyDescription(description) end
end

Test a new character, a respawn and an unavailable avatar. Do not apply a new description every frame.`,
    ["avatar", "humanoiddescription", "character", "players"],
  ),
  seed(
    "coding",
    "Use CollectionService tags",
    `A tag is a server-owned label that can find every matching instance. Add it once and listen for new instances.

local CollectionService = game:GetService("CollectionService")

for _, part in CollectionService:GetTagged("Hazard") do
    -- Connect the hazard behavior.
end

CollectionService:GetInstanceAddedSignal("Hazard"):Connect(function(part)
    -- Connect a newly added hazard.
end)

Keep the behavior in one module. Test a tagged part added at runtime, a removed part and a duplicate tag.`,
    ["collection service", "tags", "collectionservice", "architecture"],
  ),
  seed(
    "coding",
    "Use attributes for small state",
    `Attributes are small values attached to an instance. Use them for replicated state such as a stage or a team id; use a DataStore for a durable save.

player:SetAttribute("QuestStage", 2)
local stage = player:GetAttribute("QuestStage") or 0
player:GetAttributeChangedSignal("QuestStage"):Connect(function()
    -- Update the marker.
end)

Do not store a whole inventory in one attribute. Test a new player and a value change from the server.`,
    ["attributes", "attribute", "state", "server-authority"],
  ),
  seed(
    "coding",
    "Animate a UI frame with TweenService",
    `Create the tween once and reuse it. A UI tween belongs on the client.

local TweenService = game:GetService("TweenService")
local frame = script.Parent
local info = TweenInfo.new(0.25, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)
local open = TweenService:Create(frame, info, { Position = UDim2.fromScale(0.5, 0.5) })
open:Play()

Use AnchorPoint so the frame moves from its center. Cancel or complete the old tween before starting a new one. Test a fast open and close on a phone.`,
    ["tween", "ui", "tweenservice", "animation"],
  ),
  seed(
    "coding",
    "Use RunService on the correct side",
    `Use RenderStepped for camera and input on the client. Use Heartbeat for server simulation. Do only the work that must run every frame.

local RunService = game:GetService("RunService")

RunService.RenderStepped:Connect(function(dt)
    -- Camera and local visuals only.
end)

RunService.Heartbeat:Connect(function(dt)
    -- Server checks that need a steady tick.
end)

Do not loop over every part every frame. Test with a low frame rate, a phone and 50 players.`,
    ["runservice", "renderstepped", "heartbeat", "scheduling"],
  ),

  seed(
    "planning",
    "Plan a tower defense loop",
    `Tower defense plan:
1. Core loop: place a tower, earn cash from waves, upgrade, survive the next wave.
2. Server state: wave number, enemy health, cash, tower levels and the map path.
3. First milestone: one path, one enemy, one tower and one upgrade.
4. The server moves enemies and checks range; the client draws health and placement previews.
5. Test one full wave, a leak, a tower sale and a rejoin.

Do not add ten towers before one wave is fun. The path and the economy are the game.`,
    ["planning", "tower defense", "waves", "economy"],
  ),
  seed(
    "planning",
    "Plan a tycoon with droppers",
    `Tycoon plan:
1. Core loop: buy a dropper, collect cash, buy the next dropper, unlock the next area.
2. Server state: cash, owned droppers, conveyor speed, base version.
3. First milestone: one dropper, one conveyor, one purchase button and a save.
4. Keep purchases on the server. A client button sends an intent, not a price.
5. Test a fresh join, a purchase, a save and a rejoin.

Place the first purchase within one minute of play. A long empty base is not a tycoon.`,
    ["planning", "tycoon", "droppers", "economy", "saving"],
  ),
  seed(
    "planning",
    "Plan a horror game loop",
    `Horror plan:
1. Core loop: explore, find an objective, avoid the threat, escape or fail.
2. Server state: objective progress, threat position, player health and the exit state.
3. First milestone: one room, one objective, one threat and one exit.
4. Use sound, light and pacing before jump scares. Keep the path readable.
5. Test with headphones, on a phone and with two players.

Do not rely on a single jumpscare. A horror scene needs a clear goal and a fair threat.`,
    ["planning", "horror", "objective", "threat"],
  ),
  seed(
    "planning",
    "Plan a racing game",
    `Racing plan:
1. Core loop: choose a vehicle, race laps, hit checkpoints, finish and earn a reward.
2. Server state: checkpoint order, lap count, finish time and the race state.
3. First milestone: one track, one vehicle, three checkpoints and a timer.
4. Validate checkpoints in order; do not trust a client finish time.
5. Test a missed checkpoint, a shortcut, a disconnect and a photo finish.

Camera and handling matter more than a large car list. Build one track that is fun to repeat.`,
    ["planning", "racing", "checkpoint", "laps"],
  ),
  seed(
    "planning",
    "Plan a battle royale",
    `Battle royale plan:
1. Core loop: drop, loot, fight, survive the storm, reach the final circle.
2. Server state: alive players, storm phase, loot, health and the match state.
3. First milestone: one map, one weapon, one storm phase and a win screen.
4. The server owns damage and elimination; the client owns camera, UI and input.
5. Test a late join, a disconnect, a team of two and a zero-player end state.

Start with one small map. A large map with no fight flow is only a walking simulator.`,
    ["planning", "battle royale", "storm", "match"],
  ),
  seed(
    "planning",
    "Plan a farming game",
    `Farming plan:
1. Core loop: plant a seed, wait for growth, harvest, sell and buy a better seed.
2. Server state: plots, crop stage, inventory, cash and growth timestamps.
3. First milestone: one plot, one crop, one sell and one upgrade.
4. Use server time for growth. Do not let a client skip the wait.
5. Test a rejoin, a full inventory, a missed harvest and a server restart.

The first crop should finish in under a minute so the player sees the loop.`,
    ["planning", "farming", "crops", "growth", "economy"],
  ),
  seed(
    "planning",
    "Plan a pet simulator",
    `Pet simulator plan:
1. Core loop: hatch an egg, equip a pet, earn coins, fuse or buy a better egg.
2. Server state: inventory, equipped pet, egg odds, coins and save version.
3. First milestone: one egg, three pets, one equip slot and one coin source.
4. Roll egg odds on the server. Do not trust a client result.
5. Test a full inventory, a duplicate pet, a rejoin and a trade.

Do not add trading before inventory and saving are stable. A lost pet is a lost player.`,
    ["planning", "pet simulator", "eggs", "pets", "trading"],
  ),
  seed(
    "planning",
    "Plan a clicker game",
    `Clicker plan:
1. Core loop: click, earn points, buy an upgrade, unlock a faster source.
2. Server state: points, upgrade levels, rebirth count and the last save time.
3. First milestone: one click source, one upgrade and one rebirth gate.
4. Rate-limit clicks on the server; a client auto-clicker is not a game mechanic.
5. Test a fast click, an offline return, a rebirth and a rejoin.

Show the next upgrade on screen. A clicker with no visible next goal is a waiting screen.`,
    ["planning", "clicker", "upgrades", "rebirth", "economy"],
  ),
  seed(
    "planning",
    "Plan a roleplay game",
    `Roleplay plan:
1. Core loop: choose a job, complete a task, earn money and interact with other players.
2. Server state: job, money, inventory, ownership and moderation state.
3. First milestone: one job, one task, one shop and one safe zone.
4. Give players clear tools for interaction. Keep moderation and report tools in the first build.
5. Test a new player, a job switch, a trade and a player who leaves mid-task.

Do not build a huge map before one job loop works.`,
    ["planning", "roleplay", "jobs", "interaction"],
  ),
  seed(
    "planning",
    "Plan an RPG combat loop",
    `RPG plan:
1. Core loop: accept a quest, fight enemies, gain XP, upgrade, return for a reward.
2. Server state: stats, inventory, quest stage, enemy health and cooldowns.
3. First milestone: one enemy, one ability, one quest and one reward.
4. The server resolves damage. The client shows cooldowns and effects.
5. Test a miss, a critical hit, a death, a quest turn-in and a rejoin.

Keep the first combat ability simple. One reliable attack is better than five unfinished skills.`,
    ["planning", "rpg", "combat", "quests", "stats"],
  ),
  seed(
    "planning",
    "Plan a survival game",
    `Survival plan:
1. Core loop: gather, craft, build, survive the night and improve the base.
2. Server state: resources, inventory, hunger, base parts and day time.
3. First milestone: one resource, one recipe, one shelter and one night.
4. Use server time for hunger and daylight. Save the world state on the server.
5. Test a new player, a full inventory, a death, a rejoin and a server restart.

Do not add a huge crafting tree before one resource loop works.`,
    ["planning", "survival", "crafting", "resources", "base"],
  ),
  seed(
    "planning",
    "Plan a speedrun obby",
    `Speedrun obby plan:
1. Core loop: start the timer, clear sections, hit the finish and compare the time.
2. Server state: start time, checkpoint order and finish time.
3. First milestone: one start pad, three sections, three checkpoints and a finish.
4. Start the timer on the server; a client cannot be trusted with the record.
5. Test a missed checkpoint, a reset, a shortcut and a server lag spike.

Keep the route readable. A speedrun is fun when the fastest line is learnable, not invisible.`,
    ["planning", "speedrun", "obby", "timer", "checkpoint"],
  ),
  seed(
    "planning",
    "Plan a PvP duel",
    `PvP duel plan:
1. Core loop: queue, enter an arena, fight one opponent and return to the lobby.
2. Server state: queue, arena assignment, health, round result and rating.
3. First milestone: one arena, one weapon, one round and a rematch.
4. Resolve damage and elimination on the server. Reset both players after a round.
5. Test a disconnect, a draw, a late join and a rematch.

Keep the first arena small. A duel needs a clear start and a clean reset, not a large map.`,
    ["planning", "pvp", "duel", "arena", "rounds"],
  ),
  seed(
    "planning",
    "Plan a quest hub",
    `Quest hub plan:
1. Core loop: talk to an NPC, accept a quest, complete one objective, return and earn a reward.
2. Server state: available quests, active stage, rewards and completion.
3. First milestone: three NPCs, one quest each and one reward.
4. Keep quest state on the server and save the completed list.
5. Test a player who accepts two quests, a full inventory and a rejoin.

Make each quest teach one game system. Do not hide the objective in a long dialogue.`,
    ["planning", "quest", "npc", "hub", "rewards"],
  ),
  seed(
    "planning",
    "Plan an idle game",
    `Idle game plan:
1. Core loop: earn while offline, spend on upgrades, unlock a new layer and repeat.
2. Server state: production rate, upgrade levels, last seen time and caps.
3. First milestone: one generator, one upgrade and a short offline payout.
4. Use server time and cap the offline reward. Do not trust the client clock.
5. Test a one-minute return, a one-day return and a clock change.

Show the next milestone. An idle game with no next unlock is only a number.`,
    ["planning", "idle", "offline", "upgrades", "economy"],
  ),

  seed(
    "building",
    "Build readable terrain",
    `Terrain plan:
1. Block the play area with cliffs, water or walls so players cannot walk off the map.
2. Keep the main path at least 12 studs wide and use terrain color to show the route.
3. Add one landmark per area. A player should name the next place from far away.
4. Test streaming on a phone; keep the first area small and detailed, the distance simple.
5. Check collision on every ramp and cave mouth.

A large empty terrain is harder to read than a small clear one. Build the path before the decoration.`,
    ["building", "terrain", "map", "readability", "streaming"],
  ),
  seed(
    "building",
    "Lay out a UI screen",
    `UI layout plan:
1. Use a grid or list with one clear primary action.
2. Keep the action inside the safe area on a phone and at least 44 px tall.
3. Put the title, value and action in that order. Avoid five equal buttons.
4. Test at 720p, 1080p and a narrow phone. Check contrast with the background.
5. Use one content area that swaps pages; do not stack every screen at once.

A readable UI has one job per screen. Test the empty, loading and error states too.`,
    ["building", "ui", "layout", "mobile", "readability"],
  ),
  seed(
    "building",
    "Build a title screen",
    `Title screen plan:
1. Use a camera scene or a clean background, not a busy live game view.
2. Show the game name, one Play button and a small settings or credits action.
3. Preload the first area behind the screen and show a clear loading state.
4. Keep the Play button above the fold on a phone.
5. Test a new player, a rejoin and a slow load.

The title screen is the first promise. Make the Play action obvious and keep the path into the game short.`,
    ["building", "title", "screen", "loading", "ui"],
  ),
  seed(
    "building",
    "Build a lobby that explains the next step",
    `Lobby plan:
1. Put the spawn facing the main board or queue, not a wall.
2. Show the game mode, player count and the next action in one place.
3. Keep the lobby small enough to see the queue from the spawn.
4. Add clear signage for the shop, settings and team choice.
5. Test a new player, a full server and a player who joins during a countdown.

A lobby is a waiting room with a job: explain what happens next. Do not hide the queue behind a maze.`,
    ["building", "lobby", "spawn", "signage", "queue"],
  ),
  seed(
    "building",
    "Make signs readable at a distance",
    `Sign plan:
1. Use a short label, a high-contrast color and a simple icon.
2. Keep the text at least 1.5 studs tall for a sign seen from 30 studs.
3. Put the sign at eye height and face it toward the approach.
4. Use the same color for the same type of action.
5. Test on a phone and at the default field of view.

Do not use a paragraph on a surface sign. A player should understand the action in one look.`,
    ["building", "sign", "readability", "ui", "world"],
  ),
  seed(
    "building",
    "Add effects without killing performance",
    `Effects plan:
1. Start with one particle emitter and one sound per important action.
2. Cap the number of live effects and reuse a pool for repeated hits.
3. Turn off expensive effects at distance and on low-end devices.
4. Check the MicroProfiler with the effect on and off.
5. Test a busy scene with 50 players before you add another layer.

An effect should show an event, not hide it. If the scene is unreadable, remove effects before adding more.`,
    ["building", "effects", "particles", "performance", "vfx"],
  ),

  seed(
    "speech",
    "Explain a code change in three beats",
    `Voice example: "I moved the purchase check to the server. The client can still send a request, but it cannot choose the price. I tested two fast clicks and only one purchase went through."

Name what changed, why it matters and the test. Do not start with a long apology or a theory. Use short sentences and end with the next action.`,
    ["speech", "explanation", "code", "test", "voice"],
  ),
  seed(
    "speech",
    "Ask for a missing asset with options",
    `Voice example: "I can build the shop with a simple frame or with a card layout. The card layout looks better on a phone, but it takes longer. Which one do you want?"

Ask one question and offer two concrete options. Say what changes because of the answer. Do not ask a survey question when a default is safe.`,
    ["speech", "question", "asset", "design", "voice"],
  ),
  seed(
    "speech",
    "Report a verified fix",
    `Voice example: "The door now checks the keycard on the server. I tested a player with the card, a player without it and a rejoin. The no-card player stayed outside in all three checks."

Report only a check you ran. If you did not run it, say that and give the exact test. Do not call a build a test.`,
    ["speech", "verified", "test", "fix", "voice"],
  ),
  seed(
    "speech",
    "Admit uncertainty without guessing",
    `Voice example: "I am not sure which DataStore limit your game hit. I can add a retry and a clear error, but I need the exact error text to choose the next fix."

Name the unknown, say what you can do now and ask for the smallest missing fact. Do not invent an API, a limit or a test result.`,
    ["speech", "uncertainty", "unknown", "debugging", "voice"],
  ),
  seed(
    "speech",
    "Report a bug with a reproduction",
    `Voice example: "The shop closes when I press Buy twice. Steps: open the shop, click Buy, click Buy again. Expected: the button stays disabled. Actual: the whole frame closes."

Give the steps, expected result and actual result. Add the error text or a clip if you have it. Do not say "it is broken" without a reproduction.`,
    ["speech", "bug", "reproduce", "report", "voice"],
  ),
];
