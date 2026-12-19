-- A deliberately small Roblox API double for the recipe runtime harness.
-- It is not Roblox and it is not shipped. It covers only the services and methods the recipes
-- use, so a recipe that loads but fails at runtime (nil parent, missing event, bad value) fails
-- here before it can reach Studio.

local __test = {
    clock = 0,
    damage = 0,
    waitCalls = 0,
    tasks = {},
    delays = {},
    closeCallbacks = {},
    actions = {},
    store = {},
    raycastTarget = nil,
    players = {},
    LocalPlayer = nil,
}

local Event = {}
Event.__index = Event
function Event.new()
    return setmetatable({ handlers = {} }, Event)
end
function Event:Connect(fn)
    assert(type(fn) == "function", "Event:Connect needs a function")
    table.insert(self.handlers, fn)
    return {
        Connected = true,
        Disconnect = function() end,
    }
end
function Event:Once(fn)
    local connection
    connection = self:Connect(function(...)
        connection.Disconnect()
        fn(...)
    end)
    return connection
end
function Event:Wait()
    if #self.handlers > 0 then
        self:Fire()
    end
end
function Event:Fire(...)
    for _, fn in ipairs(self.handlers) do
        fn(...)
    end
end

local Vector3 = {}
Vector3.__index = Vector3
function Vector3.new(x, y, z)
    return setmetatable({ X = x or 0, Y = y or 0, Z = z or 0 }, Vector3)
end
Vector3.__add = function(a, b)
    return Vector3.new(a.X + b.X, a.Y + b.Y, a.Z + b.Z)
end
Vector3.__sub = function(a, b)
    return Vector3.new(a.X - b.X, a.Y - b.Y, a.Z - b.Z)
end
Vector3.__mul = function(a, b)
    if type(b) == "number" then
        return Vector3.new(a.X * b, a.Y * b, a.Z * b)
    end
    return Vector3.new(a.X * b.X, a.Y * b.Y, a.Z * b.Z)
end

local CFrame = {}
CFrame.__index = CFrame
function CFrame.new(x, y, z)
    if type(x) == "table" and x.X ~= nil then
        return setmetatable({ Position = x, LookVector = Vector3.new(0, 0, -1) }, CFrame)
    end
    return setmetatable({
        Position = Vector3.new(x or 0, y or 0, z or 0),
        LookVector = Vector3.new(0, 0, -1),
    }, CFrame)
end
CFrame.__mul = function(a, b)
    if type(a) == "table" and type(b) == "table" and a.Position and b.Position then
        return CFrame.new(a.Position + b.Position)
    end
    return a
end

local BrickColor = {}
BrickColor.__index = BrickColor
function BrickColor.new(name)
    return setmetatable({ Name = name or "" }, BrickColor)
end

local Vector2 = {}
Vector2.__index = Vector2
function Vector2.new(x, y)
    return setmetatable({ X = x or 0, Y = y or 0 }, Vector2)
end

local UDim = {}
UDim.__index = UDim
function UDim.new(scale, offset)
    return setmetatable({ Scale = scale or 0, Offset = offset or 0 }, UDim)
end

local UDim2 = {}
UDim2.__index = UDim2
function UDim2.new(xs, xo, ys, yo)
    return setmetatable({
        X = UDim.new(xs, xo),
        Y = UDim.new(ys, yo),
    }, UDim2)
end
function UDim2.fromOffset(x, y)
    return UDim2.new(0, x or 0, 0, y or 0)
end
function UDim2.fromScale(x, y)
    return UDim2.new(x or 0, 0, y or 0, 0)
end

local Color3 = {}
Color3.__index = Color3
function Color3.new(r, g, b)
    return setmetatable({ R = r or 0, G = g or 0, B = b or 0 }, Color3)
end
function Color3.fromRGB(r, g, b)
    return Color3.new((r or 0) / 255, (g or 0) / 255, (b or 0) / 255)
end
function Color3.fromHSV(h, s, v)
    return Color3.new(h or 0, s or 0, v or 0)
end

local TweenInfo = {}
TweenInfo.__index = TweenInfo
function TweenInfo.new(time, style, direction, repeatCount, reverses, delayTime)
    return {
        Time = time or 1,
        EasingStyle = style,
        EasingDirection = direction,
        RepeatCount = repeatCount or 0,
        Reverses = reverses or false,
        DelayTime = delayTime or 0,
    }
end

local RaycastParams = {}
RaycastParams.__index = RaycastParams
function RaycastParams.new()
    return setmetatable({
        FilterType = nil,
        FilterDescendantsInstances = {},
        IgnoreWater = false,
        CollisionGroup = "Default",
    }, RaycastParams)
end

local Enum = {
    UserInputState = { Begin = "Begin", Change = "Change", End = "End" },
    ContextActionResult = { Sink = "Sink", Pass = "Pass" },
    RaycastFilterType = { Exclude = "Exclude", Include = "Include" },
    EasingStyle = { Sine = "Sine", Linear = "Linear", Quad = "Quad" },
    EasingDirection = { In = "In", Out = "Out", InOut = "InOut" },
    UserInputType = { MouseButton1 = "MouseButton1", Touch = "Touch" },
    KeyCode = { ButtonR2 = "ButtonR2", F = "F" },
    Font = { GothamBold = "GothamBold", Gotham = "Gotham" },
    Material = { SmoothPlastic = "SmoothPlastic", Slate = "Slate", Metal = "Metal" },
    TextXAlignment = { Left = "Left", Center = "Center", Right = "Right" },
}

local services = {}

local InstanceMT = {}
local InstanceMethods = {}
local KNOWN_EVENTS = {
    Touched = true,
    TouchEnded = true,
    Activated = true,
    MouseButton1Click = true,
    MouseButton1Down = true,
    MouseButton1Up = true,
    PlayerAdded = true,
    PlayerRemoving = true,
    CharacterAdded = true,
    CharacterRemoving = true,
    OnServerEvent = true,
    OnClientEvent = true,
    Completed = true,
    Changed = true,
    ChildAdded = true,
    ChildRemoved = true,
    AncestryChanged = true,
}

local function setParent(object, parent)
    if object._parent then
        local siblings = object._parent._children
        for index, child in ipairs(siblings) do
            if child == object then
                table.remove(siblings, index)
                break
            end
        end
    end
    object._parent = parent
    if parent then
        table.insert(parent._children, object)
    end
end

local function newInstance(className, parent)
    local object = setmetatable({
        ClassName = className,
        Name = className,
        _children = {},
        _events = {},
        _parent = nil,
    }, InstanceMT)
    if className == "IntValue" or className == "NumberValue" then
        rawset(object, "Value", 0)
    elseif className == "BoolValue" then
        rawset(object, "Value", false)
    elseif className == "StringValue" then
        rawset(object, "Value", "")
    elseif className == "Part" or className == "MeshPart" then
        rawset(object, "Anchored", false)
        rawset(object, "Size", Vector3.new(1, 1, 1))
    elseif className == "Humanoid" then
        rawset(object, "Health", 100)
        rawset(object, "MaxHealth", 100)
    end
    if parent then
        object.Parent = parent
    end
    return object
end

function InstanceMethods:FindFirstChild(name, recursive)
    if type(name) ~= "string" then return nil end
    for _, child in ipairs(self._children) do
        if child.Name == name then return child end
    end
    if recursive then
        for _, child in ipairs(self._children) do
            local found = child:FindFirstChild(name, true)
            if found then return found end
        end
    end
    return nil
end

function InstanceMethods:FindFirstChildOfClass(className)
    for _, child in ipairs(self._children) do
        if child.ClassName == className then return child end
    end
    return nil
end

function InstanceMethods:WaitForChild(name)
    local child = self:FindFirstChild(name)
    if not child then
        error("WaitForChild timed out: " .. tostring(name))
    end
    return child
end

function InstanceMethods:GetChildren()
    local out = {}
    for _, child in ipairs(self._children) do table.insert(out, child) end
    return out
end

function InstanceMethods:GetDescendants()
    local out = {}
    for _, child in ipairs(self._children) do
        table.insert(out, child)
        for _, descendant in ipairs(child:GetDescendants()) do
            table.insert(out, descendant)
        end
    end
    return out
end

function InstanceMethods:IsA(className)
    if self.ClassName == className then return true end
    if className == "BasePart" and (self.ClassName == "Part" or self.ClassName == "MeshPart") then return true end
    if className == "GuiObject" and (self.ClassName == "TextButton" or self.ClassName == "ImageButton") then return true end
    return false
end

function InstanceMethods:Destroy()
    self.Parent = nil
end

function InstanceMethods:GetService(name)
    local existing = services[name]
    if existing then return existing end
    local service = newInstance(name)
    services[name] = service
    return service
end

function InstanceMethods:BindToClose(fn)
    table.insert(__test.closeCallbacks, fn)
end

function InstanceMethods:Raycast(origin, direction, params)
    if __test.raycastTarget then
        return { Instance = __test.raycastTarget, Position = origin, Normal = Vector3.new(0, 1, 0) }
    end
    return nil
end

function InstanceMethods:TakeDamage(amount)
    local damage = tonumber(amount) or 0
    self.Health = math.max(0, (self.Health or 100) - damage)
    __test.damage = __test.damage + damage
end

function InstanceMethods:SetAttribute(name, value)
    if type(self._attributes) ~= "table" then rawset(self, "_attributes", {}) end
    self._attributes[name] = value
end

function InstanceMethods:GetAttribute(name)
    if type(self._attributes) ~= "table" then return nil end
    return self._attributes[name]
end

function InstanceMethods:PivotTo(cframe)
    rawset(self, "_pivot", cframe)
    local root = self:FindFirstChild("HumanoidRootPart")
    if root and cframe then
        root.Position = cframe.Position or Vector3.new(0, 0, 0)
        root.CFrame = cframe
    end
end

function InstanceMethods:GetPlayers()
    local out = {}
    for _, player in ipairs(Players:GetPlayers()) do
        if player.Team == self then table.insert(out, player) end
    end
    return out
end

InstanceMT.__index = function(self, key)
    if key == "Parent" then return self._parent end
    if key == "Children" then return self._children end
    if key == "Position" then return rawget(self, "_position") or Vector3.new(0, 0, 0) end
    if key == "CFrame" then
        local cframe = rawget(self, "_cframe")
        if cframe ~= nil then return cframe end
        return CFrame.new(rawget(self, "_position") or Vector3.new(0, 0, 0))
    end
    local event = self._events[key]
    if event then return event end
    if KNOWN_EVENTS[key] then
        event = Event.new()
        self._events[key] = event
        return event
    end
    return InstanceMethods[key]
end

InstanceMT.__newindex = function(self, key, value)
    if key == "Parent" then
        setParent(self, value)
    elseif key == "Position" then
        rawset(self, "_position", value)
        rawset(self, "_cframe", CFrame.new(value))
    elseif key == "CFrame" then
        rawset(self, "_cframe", value)
        if type(value) == "table" and value.Position then rawset(self, "_position", value.Position) end
    else
        rawset(self, key, value)
    end
end

local function newRemoteEvent()
    local remote = newInstance("RemoteEvent")
    remote.OnServerEvent = Event.new()
    remote.OnClientEvent = Event.new()
    remote.FireServer = function(_, ...)
        if __test.LocalPlayer then
            remote.OnServerEvent:Fire(__test.LocalPlayer, ...)
        end
    end
    remote.FireClient = function(_, _, ...)
        remote.OnClientEvent:Fire(...)
    end
    remote.FireAllClients = function(_, ...)
        remote.OnClientEvent:Fire(...)
    end
    return remote
end

local function newRemoteFunction()
    local remote = newInstance("RemoteFunction")
    remote.OnServerInvoke = nil
    remote.OnClientInvoke = nil
    remote.InvokeServer = function(_, ...)
        if type(remote.OnServerInvoke) ~= "function" then
            error("OnServerInvoke is not set")
        end
        return remote.OnServerInvoke(__test.LocalPlayer, ...)
    end
    return remote
end

local function newCharacter(player)
    local character = newInstance("Model")
    character.Name = player.Name
    local humanoid = newInstance("Humanoid", character)
    humanoid.Name = "Humanoid"
    local root = newInstance("Part", character)
    root.Name = "HumanoidRootPart"
    root.Position = Vector3.new(0, 0, 0)
    root.CFrame = CFrame.new(0, 0, 0)
    player.Character = character
    return character
end

local function newPlayer(name, userId)
    local player = newInstance("Player")
    player.Name = name
    player.UserId = userId
    player.Character = nil
    local playerGui = newInstance("PlayerGui", player)
    playerGui.Name = "PlayerGui"
    player.PlayerGui = playerGui
    function player:LoadCharacter()
        local character = newCharacter(self)
        local event = self._events and self._events.CharacterAdded
        if event then event:Fire(character) end
        return character
    end
    table.insert(__test.players, player)
    return player
end

local function getLeaderstats(player, create)
    local stats = player:FindFirstChild("leaderstats")
    if not stats and create then
        stats = newInstance("Folder", player)
        stats.Name = "leaderstats"
    end
    return stats
end

local function getCoins(player, create)
    local stats = getLeaderstats(player, create)
    if not stats then return nil end
    local coins = stats:FindFirstChild("Coins")
    if not coins and create then
        coins = newInstance("IntValue", stats)
        coins.Name = "Coins"
    end
    return coins
end

local Players = newInstance("Players")
Players.PlayerAdded = Event.new()
Players.PlayerRemoving = Event.new()
Players.CharacterAdded = Event.new()
function Players:GetPlayers()
    local out = {}
    for _, player in ipairs(__test.players) do table.insert(out, player) end
    return out
end
function Players:GetPlayerFromCharacter(character)
    for _, player in ipairs(__test.players) do
        if player.Character == character then return player end
    end
    return nil
end
Players.LocalPlayer = nil
services.Players = Players

local workspace = newInstance("Workspace")
workspace.Name = "Workspace"
services.Workspace = workspace
workspace = services.Workspace

local ReplicatedStorage = newInstance("ReplicatedStorage")
ReplicatedStorage.Name = "ReplicatedStorage"
services.ReplicatedStorage = ReplicatedStorage

local ServerScriptService = newInstance("ServerScriptService")
services.ServerScriptService = ServerScriptService

local StarterPlayer = newInstance("StarterPlayer")
services.StarterPlayer = StarterPlayer
local StarterPlayerScripts = newInstance("StarterPlayerScripts", StarterPlayer)
StarterPlayerScripts.Name = "StarterPlayerScripts"
services.StarterPlayerScripts = StarterPlayerScripts

local StarterGui = newInstance("StarterGui")
services.StarterGui = StarterGui

local StarterPack = newInstance("StarterPack")
services.StarterPack = StarterPack

local ContextActionService = newInstance("ContextActionService")
function ContextActionService:BindAction(name, fn, touch, ...)
    __test.actions[name] = fn
end
function ContextActionService:UnbindAction(name)
    __test.actions[name] = nil
end
services.ContextActionService = ContextActionService

local DataStoreService = newInstance("DataStoreService")
local stores = {}
function DataStoreService:GetDataStore(name)
    if stores[name] then return stores[name] end
    local store = {}
    function store:GetAsync(key, _)
        return __test.store[name .. "/" .. tostring(key)]
    end
    function store:SetAsync(key, value)
        __test.store[name .. "/" .. tostring(key)] = value
        return true
    end
    function store:UpdateAsync(key, transform)
        local storeKey = name .. "/" .. tostring(key)
        local nextValue = transform(__test.store[storeKey])
        __test.store[storeKey] = nextValue
        return nextValue
    end
    function store:RemoveAsync(key)
        __test.store[name .. "/" .. tostring(key)] = nil
        return true
    end
    stores[name] = store
    return store
end
services.DataStoreService = DataStoreService

local TweenService = newInstance("TweenService")
function TweenService:Create(instance, info, properties)
    local tween = { Completed = Event.new() }
    function tween:Play()
        for key, value in pairs(properties or {}) do instance[key] = value end
        tween.Completed:Fire()
    end
    function tween:Cancel() end
    function tween:Pause() end
    return tween
end
services.TweenService = TweenService

local RunService = newInstance("RunService")
services.RunService = RunService
local HttpService = newInstance("HttpService")
function HttpService:JSONEncode(value)
    if type(value) == "table" then
        local parts = {}
        for key, entry in pairs(value) do table.insert(parts, tostring(key) .. "=" .. tostring(entry)) end
        return table.concat(parts, ",")
    end
    return tostring(value)
end
services.HttpService = HttpService

local game = newInstance("DataModel")
game.Name = "game"
function game:GetService(name)
    local service = services[name]
    if not service then
        service = newInstance(name)
        services[name] = service
    end
    return service
end
function game:GetServiceName()
    return "DataModel"
end

local task = {
    wait = function(seconds)
        __test.waitCalls = __test.waitCalls + 1
        return seconds or 0
    end,
    spawn = function(fn) table.insert(__test.tasks, fn) end,
    delay = function(_seconds, fn) table.insert(__test.delays, fn) end,
    defer = function(fn) table.insert(__test.delays, fn) end,
    cancel = function() end,
}

local function publish(name, value)
    getfenv(0)[name] = value
end

publish("os", {
    clock = function() return __test.clock end,
    time = function() return 0 end,
    date = function() return "" end,
})

local function makeCoin(name)
    local coin = newInstance("Part")
    coin.Name = name or "Coin"
    coin.Anchored = true
    coin.Parent = workspace
    return coin
end

local function makePlayer(name, userId)
    local player = newPlayer(name or "Tester", userId or 1)
    __test.LocalPlayer = player
    Players.LocalPlayer = player
    return player
end

local function joinPlayer(player)
    player.Character = player.Character or newCharacter(player)
    Players.PlayerAdded:Fire(player)
end

local function removePlayer(player)
    Players.PlayerRemoving:Fire(player)
    for index, entry in ipairs(__test.players) do
        if entry == player then table.remove(__test.players, index) break end
    end
end

function __test.makePlayer(name, userId)
    return makePlayer(name, userId)
end
function __test.makeCoin(name)
    return makeCoin(name)
end
function __test.join(player)
    joinPlayer(player)
end
function __test.remove(player)
    removePlayer(player)
end
function __test.makeCharacter(player)
    return newCharacter(player)
end
function __test.coins(player)
    local coins = getCoins(player, false)
    return coins and coins.Value or nil
end
function __test.setCoins(player, value)
    local coins = getCoins(player, true)
    coins.Value = value
    return coins
end
function __test.getCoins(player)
    local coins = getCoins(player, false)
    if not coins then error("leaderstats.Coins is missing") end
    return coins
end
function __test.getStore(name)
    return stores[name]
end
function __test.setRaycastTarget(instance)
    __test.raycastTarget = instance
end
function __test.fireClose()
    for _, fn in ipairs(__test.closeCallbacks) do fn() end
end
function __test.fireAction(name, state)
    local fn = __test.actions[name]
    if not fn then error("no bound ContextActionService action named " .. tostring(name)) end
    fn(name, state, nil)
end
function __test.runTasks()
    local pending = __test.tasks
    __test.tasks = {}
    for _, fn in ipairs(pending) do fn() end
end

local Instance = {}
function Instance.new(className, parent)
    if className == "RemoteEvent" then
        local remote = newRemoteEvent()
        if parent then remote.Parent = parent end
        return remote
    end
    if className == "RemoteFunction" then
        local remote = newRemoteFunction()
        if parent then remote.Parent = parent end
        return remote
    end
    return newInstance(className, parent)
end

-- Expose the same globals a Roblox Script sees. This is intentionally not a full Roblox API.
publish("game", game)
publish("workspace", workspace)
publish("Workspace", workspace)
publish("Instance", Instance)
publish("Vector3", Vector3)
publish("Vector2", Vector2)
publish("CFrame", CFrame)
publish("UDim", UDim)
publish("UDim2", UDim2)
publish("Color3", Color3)
publish("BrickColor", BrickColor)
publish("TweenInfo", TweenInfo)
publish("RaycastParams", RaycastParams)
publish("Enum", Enum)
publish("task", task)
publish("Players", Players)
publish("ReplicatedStorage", ReplicatedStorage)
publish("ServerScriptService", ServerScriptService)
publish("StarterPlayer", StarterPlayer)
publish("StarterPlayerScripts", StarterPlayerScripts)
publish("StarterGui", StarterGui)
publish("StarterPack", StarterPack)
publish("ContextActionService", ContextActionService)
publish("DataStoreService", DataStoreService)
publish("TweenService", TweenService)
publish("RunService", RunService)
publish("HttpService", HttpService)
publish("warn", function(...) end)
publish("print", function(...) end)
publish("__test", __test)
