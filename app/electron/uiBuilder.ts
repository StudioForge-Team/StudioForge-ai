/**
 * High-quality Roblox ScreenGui builder.
 *
 * The model chooses a screen kind and content; this module owns the visual system, responsive
 * constraints, interaction states and the Luau that creates actual instances in StarterGui.
 * It deliberately does not ask the model to hand-write a wall of UI code.
 */

export const UI_KINDS = ["hud", "menu", "shop", "inventory", "settings", "dialog", "leaderboard", "panel"] as const;
export type UiKind = (typeof UI_KINDS)[number];
export type UiControl = "none" | "toggle" | "slider" | "button";
export type UiTheme = "dark" | "light";

export type UiItem = {
  label: string;
  detail: string;
  value: string;
  control: UiControl;
};

export type UiBuildOptions = {
  kind?: unknown;
  title?: unknown;
  subtitle?: unknown;
  message?: unknown;
  accent?: unknown;
  theme?: unknown;
  items?: unknown;
  actions?: unknown;
};

export type UiBuildResult = {
  code: string;
  kind: UiKind;
  screenName: string;
  itemCount: number;
  actionCount: number;
};

const UI_KIND_LABELS: Record<UiKind, string> = {
  hud: "HUD",
  menu: "Menu",
  shop: "Shop",
  inventory: "Inventory",
  settings: "Settings",
  dialog: "Dialogue",
  leaderboard: "Leaderboard",
  panel: "Panel",
};

const DEFAULT_SUBTITLE: Record<UiKind, string> = {
  hud: "Field status",
  menu: "Choose your next move",
  shop: "Spend coins on upgrades",
  inventory: "Your gear at a glance",
  settings: "Tune your experience",
  dialog: "",
  leaderboard: "Top players this season",
  panel: "A polished starting point",
};

const DEFAULT_ACTIONS: Record<UiKind, string[]> = {
  hud: ["Dash", "Strike", "Heal", "Ultimate"],
  menu: ["Play", "Settings", "Credits"],
  shop: [],
  inventory: [],
  settings: ["Done"],
  dialog: ["Accept quest", "Ask about the bridge", "Leave"],
  leaderboard: ["Close"],
  panel: ["Continue"],
};

const DEFAULT_ITEMS: Record<UiKind, UiItem[]> = {
  hud: [
    { label: "Health", detail: "", value: "100%", control: "none" },
    { label: "Stamina", detail: "", value: "82%", control: "none" },
    { label: "Experience", detail: "", value: "64%", control: "none" },
  ],
  menu: [],
  shop: [
    { label: "Starter Pack", detail: "A reliable first upgrade", value: "250", control: "none" },
    { label: "Speed Boost", detail: "Move 15% faster for 10 minutes", value: "500", control: "none" },
    { label: "Crate Key", detail: "Unlocks one cosmetic crate", value: "150", control: "none" },
  ],
  inventory: [
    { label: "Iron Sword", detail: "Common · +12 damage", value: "Equipped", control: "none" },
    { label: "Oak Shield", detail: "Common · Blocks 8 damage", value: "Ready", control: "none" },
    { label: "Health Potion", detail: "Restores 50 health", value: "x3", control: "none" },
  ],
  settings: [
    { label: "Music", detail: "Background soundtrack", value: "On", control: "toggle" },
    { label: "Sound effects", detail: "Combat and UI feedback", value: "On", control: "toggle" },
    { label: "Sensitivity", detail: "Camera response", value: "65%", control: "slider" },
  ],
  dialog: [],
  leaderboard: [
    { label: "Nova", detail: "Level 42", value: "12,480", control: "none" },
    { label: "Rook", detail: "Level 39", value: "10,920", control: "none" },
    { label: "Mika", detail: "Level 37", value: "9,640", control: "none" },
  ],
  panel: [],
};

const DEFAULT_MESSAGE: Record<UiKind, string> = {
  hud: "",
  menu: "A calm, readable start screen with actions that work with mouse, touch and gamepad.",
  shop: "",
  inventory: "",
  settings: "",
  dialog: "The old bridge collapsed in the storm. I can guide you around it, but the mountain path is not safe.",
  leaderboard: "",
  panel: "Use this starting point for a focused interface, then connect its actions to your game.",
};

function cleanString(value: unknown, max: number, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  const text = value.trim().replace(/\s+/g, " ").slice(0, max);
  return text || fallback;
}

function cleanKind(value: unknown): UiKind {
  return typeof value === "string" && (UI_KINDS as readonly string[]).includes(value) ? (value as UiKind) : "panel";
}

function cleanTheme(value: unknown): UiTheme {
  return value === "light" ? "light" : "dark";
}

function cleanAccent(value: unknown): [number, number, number] {
  if (typeof value !== "string") return [91, 140, 255];
  const match = value.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!match) return [91, 140, 255];
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function accentInk(rgb: [number, number, number]): [number, number, number] {
  const luminance = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  return luminance > 0.62 ? [18, 22, 30] : [255, 255, 255];
}

function cleanItems(kind: UiKind, value: unknown): UiItem[] {
  const raw = Array.isArray(value) ? value : [];
  const items = raw.slice(0, 12).flatMap((entry): UiItem[] => {
    if (typeof entry === "string") {
      const label = cleanString(entry, 60);
      return label ? [{ label, detail: "", value: "", control: "none" }] : [];
    }
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    const label = cleanString(item.label ?? item.name ?? item.title, 60);
    if (!label) return [];
    const control: UiControl =
      item.control === "toggle" || item.control === "slider" || item.control === "button" ? item.control : "none";
    return [{
      label,
      detail: cleanString(item.detail ?? item.description, 120),
      value: cleanString(item.value ?? item.price, 24),
      control: kind === "settings" && control === "none" ? "toggle" : control,
    }];
  });
  return items.length > 0 ? items : DEFAULT_ITEMS[kind].map((item) => ({ ...item }));
}

function cleanActions(kind: UiKind, value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [];
  const actions = raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 4);
  return actions.length > 0 ? actions : DEFAULT_ACTIONS[kind].slice(0, 4);
}

function luaString(value: string): string {
  return `"${value.replace(/[\\"\u0000-\u001f\u007f]/g, (character) => {
    if (character === "\\") return "\\\\";
    if (character === '"') return '\\"';
    if (character === "\n") return "\\n";
    if (character === "\r") return "\\r";
    if (character === "\t") return "\\t";
    return `\\${character.charCodeAt(0).toString().padStart(3, "0")}`;
  })}"`;
}

function luaValue(value: unknown): string {
  if (value === null || value === undefined) return "nil";
  if (typeof value === "string") return luaString(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("UI data contains an invalid number.");
    return String(value);
  }
  if (Array.isArray(value)) return `{${value.map(luaValue).join(", ")}}`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .map(([key, entry]) => `${key} = ${luaValue(entry)}`)
      .join(", ")}}`;
  }
  throw new Error("UI data contains an unsupported value.");
}

function safeScreenName(kind: UiKind, title: string): string {
  const cleaned = title.replace(/[^A-Za-z0-9 ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 32);
  return `StudioForge_${cleaned || UI_KIND_LABELS[kind]}`;
}

const LUA_TEMPLATE = String.raw`-- StudioForge high-quality UI builder. This creates real instances in StarterGui.
-- Demo values are local; replace them and wire actions to your own server-authoritative systems.
local StarterGui = game:GetService("StarterGui")
local Selection = game:GetService("Selection")
local TweenService = game:GetService("TweenService")
local CONFIG = __CONFIG__

local function rgb(color)
    return Color3.fromRGB(color[1], color[2], color[3])
end
local ACCENT = rgb(CONFIG.accent)
local ON_ACCENT = rgb(CONFIG.onAccent)
local IS_LIGHT = CONFIG.theme == "light"
local THEME = {
    bg = IS_LIGHT and Color3.fromRGB(242, 245, 249) or Color3.fromRGB(14, 17, 22),
    surface = IS_LIGHT and Color3.fromRGB(255, 255, 255) or Color3.fromRGB(21, 26, 33),
    raised = IS_LIGHT and Color3.fromRGB(248, 250, 253) or Color3.fromRGB(27, 34, 44),
    hover = IS_LIGHT and Color3.fromRGB(237, 242, 248) or Color3.fromRGB(35, 44, 57),
    border = IS_LIGHT and Color3.fromRGB(220, 226, 234) or Color3.fromRGB(44, 52, 64),
    text = IS_LIGHT and Color3.fromRGB(30, 37, 48) or Color3.fromRGB(230, 234, 240),
    muted = IS_LIGHT and Color3.fromRGB(100, 112, 130) or Color3.fromRGB(152, 162, 179),
    danger = Color3.fromRGB(240, 97, 107),
    success = Color3.fromRGB(63, 191, 127),
}
local ACCENT_SOFT = ACCENT:Lerp(THEME.surface, 0.82)

local function make(className, properties, parent)
    local object = Instance.new(className)
    for key, value in pairs(properties or {}) do
        object[key] = value
    end
    object.Parent = parent
    return object
end
local function corner(parent, radius)
    return make("UICorner", { CornerRadius = UDim.new(0, radius) }, parent)
end
local function stroke(parent, color, transparency)
    return make("UIStroke", {
        Color = color or THEME.border,
        Thickness = 1,
        Transparency = transparency or 0.2,
        ApplyStrokeMode = Enum.ApplyStrokeMode.Border,
    }, parent)
end
local function padding(parent, all)
    return make("UIPadding", {
        PaddingTop = UDim.new(0, all),
        PaddingBottom = UDim.new(0, all),
        PaddingLeft = UDim.new(0, all),
        PaddingRight = UDim.new(0, all),
    }, parent)
end
local function label(parent, name, content, textSize, color, bold, order)
    return make("TextLabel", {
        Name = name,
        BackgroundTransparency = 1,
        BorderSizePixel = 0,
        Text = content,
        TextSize = textSize,
        TextColor3 = color,
        Font = bold and Enum.Font.GothamBold or Enum.Font.Gotham,
        TextXAlignment = Enum.TextXAlignment.Left,
        TextYAlignment = Enum.TextYAlignment.Center,
        TextWrapped = false,
        RichText = false,
        Size = UDim2.fromScale(1, 1),
        LayoutOrder = order or 0,
    }, parent)
end
local function textButton(parent, name, content, primary, order)
    local base = primary and ACCENT or THEME.raised
    local hover = primary and ACCENT:Lerp(Color3.new(1, 1, 1), 0.12) or THEME.hover
    local button = make("TextButton", {
        Name = name,
        Text = content,
        TextSize = 14,
        TextColor3 = primary and ON_ACCENT or THEME.text,
        Font = Enum.Font.GothamBold,
        BackgroundColor3 = base,
        BorderSizePixel = 0,
        AutoButtonColor = false,
        Selectable = true,
        TextWrapped = false,
        TextTruncate = Enum.TextTruncate.AtEnd,
        Size = UDim2.fromOffset(120, 44),
        LayoutOrder = order or 0,
    }, parent)
    button:SetAttribute("SFBaseColor", base)
    button:SetAttribute("SFHoverColor", hover)
    corner(button, 10)
    stroke(button, primary and ACCENT:Lerp(Color3.new(1, 1, 1), 0.2) or THEME.border, primary and 0.4 or 0.25)
    make("UIScale", { Scale = 1 }, button)
    return button
end
local function iconBox(parent, glyph, size, color)
    local box = make("Frame", {
        Name = "Icon",
        Size = UDim2.fromOffset(size, size),
        BackgroundColor3 = color or ACCENT,
        BackgroundTransparency = 0.84,
        BorderSizePixel = 0,
    }, parent)
    corner(box, math.floor(size * 0.3))
    local mark = label(box, "Glyph", glyph, math.floor(size * 0.36), ACCENT, true)
    mark.TextXAlignment = Enum.TextXAlignment.Center
    return box
end
local function uniqueName(base)
    local name = base
    local index = 2
    while StarterGui:FindFirstChild(name) do
        name = base .. "_" .. tostring(index)
        index += 1
    end
    return name
end
local function parsePercent(value)
    local number = tonumber(string.match(tostring(value or ""), "(%d+%.?%d*)"))
    if not number then return 0.72 end
    if number > 1 then number = number / 100 end
    return math.clamp(number, 0, 1)
end
local function addToast(root, kind)
    local toast = make("Frame", {
        Name = "Toast",
        Size = UDim2.fromOffset(300, 44),
        AnchorPoint = Vector2.new(0.5, 0),
        Position = kind == "hud" and UDim2.new(0.5, 0, 0, 210) or UDim2.new(0.5, 0, 0, 16),
        BackgroundColor3 = THEME.surface,
        BackgroundTransparency = 1,
        BorderSizePixel = 0,
        Visible = false,
        ZIndex = 50,
    }, root)
    corner(toast, 12)
    stroke(toast, ACCENT, 0.45)
    make("UIScale", { Scale = 1 }, toast)
    local message = label(toast, "Message", "", 13, THEME.text, true)
    message.TextXAlignment = Enum.TextXAlignment.Center
    message.TextTruncate = Enum.TextTruncate.AtEnd
    message.TextTransparency = 1
    return toast
end
local function addClose(parent)
    local close = textButton(parent, "Close", "×", false, 99)
    close.Size = UDim2.fromOffset(44, 44)
    close.AnchorPoint = Vector2.new(1, 0)
    close.Position = UDim2.new(1, 0, 0, 0)
    close.TextSize = 20
    close:SetAttribute("SFClose", true)
    return close
end
local function addEmptyState(body, content)
    local empty = label(body, "Empty", content, 13, THEME.muted, false, 1)
    empty.Size = UDim2.new(1, 0, 0, 60)
    empty.TextWrapped = true
    empty.TextXAlignment = Enum.TextXAlignment.Center
    return empty
end
local function addRow(parent, order)
    local row = make("Frame", {
        Name = "Row" .. tostring(order),
        Size = UDim2.new(1, 0, 0, 76),
        BackgroundColor3 = THEME.raised,
        BorderSizePixel = 0,
        LayoutOrder = order,
    }, parent)
    corner(row, 12)
    stroke(row, THEME.border, 0.3)
    return row
end

local function buildShopRow(parent, item, order)
    local row = addRow(parent, order)
    iconBox(row, string.upper(string.sub(item.label, 1, 1)), 40, ACCENT).Position = UDim2.fromOffset(12, 18)
    local title = label(row, "Title", item.label, 15, THEME.text, true, order)
    title.Position = UDim2.fromOffset(64, 11)
    title.Size = UDim2.new(1, -64 - 88, 0, 20)
    local detailText = item.value ~= "" and (item.value .. " · " .. item.detail) or item.detail
    local detail = label(row, "Detail", detailText, 12, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(64, 32)
    detail.Size = UDim2.new(1, -64 - 88, 0, 28)
    detail.TextWrapped = true
    detail.TextTruncate = Enum.TextTruncate.AtEnd
    local action = textButton(row, "Action", "Buy", false, order)
    action.Size = UDim2.fromOffset(76, 32)
    action.AnchorPoint = Vector2.new(1, 0.5)
    action.Position = UDim2.new(1, -12, 0.5, 0)
    action.TextSize = 12
    action:SetAttribute("SFAction", "Buy")
    action:SetAttribute("SFItem", item.label)
    return row
end

local function buildInventoryCard(parent, item, order)
    local card = make("Frame", {
        Name = "Item" .. tostring(order),
        Size = UDim2.fromOffset(112, 148),
        BackgroundColor3 = THEME.raised,
        BorderSizePixel = 0,
        LayoutOrder = order,
    }, parent)
    corner(card, 12)
    stroke(card, THEME.border, 0.3)
    iconBox(card, string.upper(string.sub(item.label, 1, 1)), 44, ACCENT).Position = UDim2.fromOffset(12, 12)
    local title = label(card, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(12, 66)
    title.Size = UDim2.new(1, -24, 0, 20)
    title.TextTruncate = Enum.TextTruncate.AtEnd
    local detail = label(card, "Detail", item.detail, 11, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(12, 86)
    detail.Size = UDim2.new(1, -24, 0, 18)
    detail.TextTruncate = Enum.TextTruncate.AtEnd
    local value = label(card, "Value", item.value, 11, ACCENT, true, order)
    value.Position = UDim2.fromOffset(12, 100)
    value.Size = UDim2.new(1, -24, 0, 16)
    value.TextTruncate = Enum.TextTruncate.AtEnd
    local action = textButton(card, "Action", "Select", false, order)
    action.Size = UDim2.new(1, -24, 0, 28)
    action.Position = UDim2.fromOffset(12, 118)
    action.TextSize = 11
    action:SetAttribute("SFAction", "Select")
    action:SetAttribute("SFItem", item.label)
    return card
end

local function buildSettingsRow(parent, item, order)
    local row = addRow(parent, order)
    row.Size = UDim2.new(1, 0, 0, 66)
    local title = label(row, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(0, 9)
    title.Size = UDim2.new(1, -132, 0, 20)
    local detail = label(row, "Detail", item.detail, 12, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(0, 31)
    detail.Size = UDim2.new(1, -132, 0, 20)
    detail.TextTruncate = Enum.TextTruncate.AtEnd
    local control = item.control
    if control == "toggle" then
        local on = string.lower(tostring(item.value or "on")) ~= "off"
        local value = label(row, "Value", on and "On" or "Off", 12, on and ACCENT or THEME.muted, true, order)
        value.AnchorPoint = Vector2.new(1, 0)
        value.Position = UDim2.new(1, -12, 0, 4)
        value.Size = UDim2.fromOffset(52, 16)
        value.TextXAlignment = Enum.TextXAlignment.Right
        local toggle = make("TextButton", {
            Name = "Toggle",
            Text = "",
            Size = UDim2.fromOffset(48, 28),
            AnchorPoint = Vector2.new(1, 0.5),
            Position = UDim2.new(1, -12, 0.5, 0),
            BackgroundColor3 = on and ACCENT or THEME.border,
            BorderSizePixel = 0,
            AutoButtonColor = false,
            Selectable = true,
        }, row)
        toggle:SetAttribute("SFControl", "toggle")
        toggle:SetAttribute("SFOn", on)
        toggle:SetAttribute("SFItem", item.label)
        corner(toggle, 14)
        make("Frame", {
            Name = "Knob",
            Size = UDim2.fromOffset(20, 20),
            Position = on and UDim2.new(1, -24, 0.5, 0) or UDim2.new(0, 4, 0.5, 0),
            AnchorPoint = Vector2.new(0, 0.5),
            BackgroundColor3 = Color3.new(1, 1, 1),
            BorderSizePixel = 0,
        }, toggle)
        corner(toggle:FindFirstChild("Knob"), 10)
    elseif control == "slider" then
        local raw = tonumber(string.match(tostring(item.value or "65"), "(%d+%.?%d*)")) or 65
        local value = math.clamp(raw > 1 and raw / 100 or raw, 0, 1)
        local slider = make("TextButton", {
            Name = "Slider",
            Text = "",
            Size = UDim2.fromOffset(116, 44),
            AnchorPoint = Vector2.new(1, 0.5),
            Position = UDim2.new(1, -12, 0.5, 0),
            BackgroundTransparency = 1,
            BorderSizePixel = 0,
            AutoButtonColor = false,
            Selectable = true,
        }, row)
        slider:SetAttribute("SFControl", "slider")
        slider:SetAttribute("SFValue", value)
        slider:SetAttribute("SFItem", item.label)
        local track = make("Frame", {
            Name = "Track",
            Size = UDim2.new(1, 0, 0, 8),
            Position = UDim2.new(0, 0, 0.5, 0),
            AnchorPoint = Vector2.new(0, 0.5),
            BackgroundColor3 = THEME.border,
            BorderSizePixel = 0,
        }, slider)
        corner(track, 4)
        local fill = make("Frame", {
            Name = "Fill",
            Size = UDim2.fromScale(value, 1),
            BackgroundColor3 = ACCENT,
            BorderSizePixel = 0,
        }, track)
        corner(fill, 4)
        local knob = make("Frame", {
            Name = "Knob",
            Size = UDim2.fromOffset(18, 18),
            Position = UDim2.new(value, 0, 0.5, 0),
            AnchorPoint = Vector2.new(0.5, 0.5),
            BackgroundColor3 = ON_ACCENT,
            BorderSizePixel = 0,
        }, track)
        corner(knob, 9)
        local percent = label(row, "Value", tostring(math.floor(value * 100)) .. "%", 12, THEME.muted, true, order)
        percent.AnchorPoint = Vector2.new(1, 0)
        percent.Position = UDim2.new(1, -12, 0, 4)
        percent.Size = UDim2.fromOffset(46, 16)
        percent.TextXAlignment = Enum.TextXAlignment.Right
    else
        local value = label(row, "Value", item.value, 12, ACCENT, true, order)
        value.AnchorPoint = Vector2.new(1, 0.5)
        value.Position = UDim2.new(1, -12, 0.5, 0)
        value.Size = UDim2.fromOffset(100, 20)
        value.TextXAlignment = Enum.TextXAlignment.Right
    end
    return row
end

local function buildLeaderboardRow(parent, item, order)
    local row = addRow(parent, order)
    row.Size = UDim2.new(1, 0, 0, 58)
    local rank = make("Frame", {
        Name = "Rank",
        Size = UDim2.fromOffset(30, 30),
        AnchorPoint = Vector2.new(0, 0.5),
        Position = UDim2.new(0, 12, 0.5, 0),
        BackgroundColor3 = order == 1 and ACCENT or THEME.border,
        BorderSizePixel = 0,
    }, row)
    corner(rank, 15)
    local rankText = label(rank, "RankText", tostring(order), 12, order == 1 and ON_ACCENT or THEME.text, true)
    rankText.TextXAlignment = Enum.TextXAlignment.Center
    local title = label(row, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(54, 9)
    title.Size = UDim2.new(1, -54 - 118, 0, 18)
    local detail = label(row, "Detail", item.detail, 11, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(54, 28)
    detail.Size = UDim2.new(1, -54 - 118, 0, 18)
    local value = label(row, "Value", item.value, 14, ACCENT, true, order)
    value.AnchorPoint = Vector2.new(1, 0.5)
    value.Position = UDim2.new(1, -12, 0.5, 0)
    value.Size = UDim2.fromOffset(104, 20)
    value.TextXAlignment = Enum.TextXAlignment.Right
    return row
end

local function buildInfoRow(parent, item, order)
    local row = addRow(parent, order)
    row.Size = UDim2.new(1, 0, 0, 58)
    local title = label(row, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(12, 10)
    title.Size = UDim2.new(1, -24 - 100, 0, 18)
    local detail = label(row, "Detail", item.detail, 11, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(12, 29)
    detail.Size = UDim2.new(1, -24 - 100, 0, 18)
    local value = label(row, "Value", item.value, 13, ACCENT, true, order)
    value.AnchorPoint = Vector2.new(1, 0.5)
    value.Position = UDim2.new(1, -12, 0.5, 0)
    value.Size = UDim2.fromOffset(94, 20)
    value.TextXAlignment = Enum.TextXAlignment.Right
    return row
end

local function buildModal(screen, kind)
    local root = make("Frame", {
        Name = "Root",
        Size = UDim2.fromScale(1, 1),
        BackgroundTransparency = 1,
    }, screen)
    local scrim = make("Frame", {
        Name = "Scrim",
        Size = UDim2.fromScale(1, 1),
        BackgroundColor3 = THEME.bg,
        BackgroundTransparency = 0.42,
        BorderSizePixel = 0,
        Active = true,
    }, root)
    local panel = make("Frame", {
        Name = "Panel",
        AnchorPoint = Vector2.new(0.5, 0.5),
        Position = UDim2.fromScale(0.5, 0.5),
        Size = UDim2.fromScale(0.92, 0.86),
        BackgroundColor3 = THEME.surface,
        BorderSizePixel = 0,
        Active = true,
    }, root)
    make("UISizeConstraint", {
        MinSize = Vector2.new(280, 260),
        MaxSize = Vector2.new(640, 760),
    }, panel)
    corner(panel, 16)
    stroke(panel, THEME.border, 0.25)
    make("UIScale", { Scale = 0.96 }, panel)
    padding(panel, 22)
    local accentLine = make("Frame", {
        Name = "Accent",
        Size = UDim2.new(1, 0, 0, 2),
        BackgroundColor3 = ACCENT,
        BorderSizePixel = 0,
        BackgroundTransparency = 0.1,
    }, panel)
    local header = make("Frame", {
        Name = "Header",
        Position = UDim2.fromOffset(0, 6),
        Size = UDim2.new(1, 0, 0, 54),
        BackgroundTransparency = 1,
    }, panel)
    local title = label(header, "Title", CONFIG.title, 22, THEME.text, true)
    title.Size = UDim2.new(1, -52, 0, 30)
    local subtitle = label(header, "Subtitle", CONFIG.subtitle, 12, THEME.muted, false)
    subtitle.Position = UDim2.fromOffset(0, 29)
    subtitle.Size = UDim2.new(1, -52, 0, 18)
    subtitle.TextTruncate = Enum.TextTruncate.AtEnd
    addClose(header)
    local actions = CONFIG.actions
    local footerHeight = #actions > 0 and 52 or 0
    local body = make("ScrollingFrame", {
        Name = "Body",
        Position = UDim2.new(0, 0, 0, 62),
        Size = UDim2.new(1, 0, 1, -62 - footerHeight),
        BackgroundTransparency = 1,
        BorderSizePixel = 0,
        CanvasSize = UDim2.new(0, 0, 0, 0),
        AutomaticCanvasSize = Enum.AutomaticSize.Y,
        ScrollingDirection = Enum.ScrollingDirection.Y,
        ScrollingEnabled = true,
        ScrollBarThickness = 3,
        ScrollBarImageColor3 = ACCENT,
        ScrollBarImageTransparency = 0.25,
        ClipsDescendants = true,
    }, panel)
    make("UIPadding", { PaddingRight = UDim.new(0, 6) }, body)
    if kind == "inventory" then
        make("UIGridLayout", {
            CellSize = UDim2.fromOffset(112, 148),
            CellPadding = UDim2.fromOffset(8, 8),
            SortOrder = Enum.SortOrder.LayoutOrder,
            HorizontalAlignment = Enum.HorizontalAlignment.Left,
        }, body)
    else
        make("UIListLayout", {
            Padding = UDim.new(0, 10),
            SortOrder = Enum.SortOrder.LayoutOrder,
            HorizontalAlignment = Enum.HorizontalAlignment.Left,
        }, body)
    end
    if kind == "settings" or kind == "leaderboard" or kind == "shop" or kind == "inventory" then
        for index, item in ipairs(CONFIG.items) do
            if kind == "shop" then
                buildShopRow(body, item, index)
            elseif kind == "inventory" then
                buildInventoryCard(body, item, index)
            elseif kind == "settings" then
                buildSettingsRow(body, item, index)
            else
                buildLeaderboardRow(body, item, index)
            end
        end
        if #CONFIG.items == 0 then addEmptyState(body, "Nothing here yet.") end
    elseif #CONFIG.items > 0 then
        for index, item in ipairs(CONFIG.items) do buildInfoRow(body, item, index) end
    elseif CONFIG.message ~= "" then
        local copy = label(body, "Message", CONFIG.message, 14, THEME.muted, false, 1)
        copy.Size = UDim2.new(1, 0, 0, 0)
        copy.AutomaticSize = Enum.AutomaticSize.Y
        copy.TextWrapped = true
        copy.TextYAlignment = Enum.TextYAlignment.Top
    end
    if footerHeight > 0 then
        local footer = make("Frame", {
            Name = "Footer",
            AnchorPoint = Vector2.new(0, 1),
            Position = UDim2.new(0, 1, 0, 0),
            Size = UDim2.new(1, 0, 0, 44),
            BackgroundTransparency = 1,
        }, panel)
        make("UIListLayout", {
            FillDirection = Enum.FillDirection.Horizontal,
            HorizontalAlignment = Enum.HorizontalAlignment.Right,
            VerticalAlignment = Enum.VerticalAlignment.Center,
            Padding = UDim.new(0, 8),
            SortOrder = Enum.SortOrder.LayoutOrder,
        }, footer)
        for index, action in ipairs(actions) do
            local button = textButton(footer, "Action" .. tostring(index), action, index == 1, index)
            button.Size = UDim2.fromOffset(120, 44)
            button:SetAttribute("SFAction", action)
            if string.lower(action) == "close" or string.lower(action) == "done" or string.lower(action) == "cancel" or string.lower(action) == "leave" or string.lower(action) == "back" then
                button:SetAttribute("SFClose", true)
            end
        end
    end
    return root
end

local function buildHud(screen)
    local root = make("Frame", {
        Name = "Root",
        Size = UDim2.fromScale(1, 1),
        BackgroundTransparency = 1,
    }, screen)
    local stats = make("Frame", {
        Name = "Stats",
        Position = UDim2.fromOffset(12, 12),
        Size = UDim2.fromOffset(200, 0),
        AutomaticSize = Enum.AutomaticSize.Y,
        BackgroundColor3 = THEME.surface,
        BackgroundTransparency = 0.06,
        BorderSizePixel = 0,
    }, root)
    corner(stats, 14)
    stroke(stats, THEME.border, 0.3)
    padding(stats, 14)
    make("UIListLayout", { Padding = UDim.new(0, 9), SortOrder = Enum.SortOrder.LayoutOrder }, stats)
    local name = label(stats, "Name", CONFIG.title, 15, THEME.text, true, 1)
    name.Size = UDim2.new(1, 0, 0, 20)
    local sub = label(stats, "SubTitle", CONFIG.subtitle, 11, THEME.muted, false, 2)
    sub.Size = UDim2.new(1, 0, 0, 16)
    for index, item in ipairs(CONFIG.items) do
        local row = make("Frame", {
            Name = "Stat" .. tostring(index),
            Size = UDim2.new(1, 0, 0, 30),
            BackgroundTransparency = 1,
            LayoutOrder = 10 + index,
        }, stats)
        local statName = label(row, "Label", item.label, 11, THEME.muted, true)
        statName.Size = UDim2.new(1, -46, 0, 12)
        local value = label(row, "Value", item.value, 11, THEME.text, true)
        value.Size = UDim2.new(0, 42, 0, 12)
        value.Position = UDim2.new(1, -42, 0, 0)
        value.TextXAlignment = Enum.TextXAlignment.Right
        local bar = make("Frame", {
            Name = "Bar",
            Position = UDim2.fromOffset(0, 16),
            Size = UDim2.new(1, 0, 0, 5),
            BackgroundColor3 = THEME.border,
            BorderSizePixel = 0,
        }, row)
        corner(bar, 3)
        local fill = make("Frame", {
            Name = "Fill",
            Size = UDim2.fromScale(parsePercent(item.value), 1),
            BackgroundColor3 = index == 1 and THEME.success or ACCENT,
            BorderSizePixel = 0,
        }, bar)
        fill:SetAttribute("SFBarTarget", parsePercent(item.value))
        corner(fill, 3)
    end
    local currency = make("Frame", {
        Name = "Currency",
        AnchorPoint = Vector2.new(1, 0),
        Position = UDim2.new(1, -12, 0, 12),
        Size = UDim2.fromOffset(120, 42),
        BackgroundColor3 = THEME.surface,
        BackgroundTransparency = 0.06,
        BorderSizePixel = 0,
    }, root)
    corner(currency, 12)
    stroke(currency, ACCENT, 0.45)
    local coinIcon = label(currency, "Coin", "◈", 18, ACCENT, true)
    coinIcon.Position = UDim2.fromOffset(12, 10)
    coinIcon.Size = UDim2.fromOffset(24, 22)
    local coin = label(currency, "Amount", "1,250", 14, THEME.text, true)
    coin.Position = UDim2.fromOffset(38, 10)
    coin.Size = UDim2.new(1, -48, 0, 22)
    local gemIcon = label(currency, "Gem", "✦", 11, THEME.muted, true)
    gemIcon.Position = UDim2.fromOffset(76, 6)
    gemIcon.Size = UDim2.fromOffset(16, 12)
    local gem = label(currency, "GemAmount", "48", 11, THEME.muted, true)
    gem.Position = UDim2.fromOffset(92, 6)
    gem.Size = UDim2.new(1, -100, 0, 12)
    local objective = make("Frame", {
        Name = "Objective",
        AnchorPoint = Vector2.new(0, 1),
        Position = UDim2.new(0, 12, 1, -88),
        Size = UDim2.fromOffset(240, 54),
        AutomaticSize = Enum.AutomaticSize.Y,
        BackgroundColor3 = THEME.surface,
        BackgroundTransparency = 0.12,
        BorderSizePixel = 0,
    }, root)
    corner(objective, 12)
    stroke(objective, THEME.border, 0.35)
    padding(objective, 12)
    local objectiveTitle = label(objective, "ObjectiveTitle", "OBJECTIVE", 9, ACCENT, true)
    objectiveTitle.Size = UDim2.new(1, 0, 0, 12)
    local objectiveText = label(objective, "ObjectiveText", CONFIG.message ~= "" and CONFIG.message or CONFIG.subtitle, 12, THEME.text, false)
    objectiveText.Position = UDim2.fromOffset(0, 15)
    objectiveText.Size = UDim2.new(1, 0, 0, 0)
    objectiveText.AutomaticSize = Enum.AutomaticSize.Y
    objectiveText.TextWrapped = true
    local hotbar = make("Frame", {
        Name = "Hotbar",
        AnchorPoint = Vector2.new(0.5, 1),
        Position = UDim2.new(0.5, 0, 1, -12),
        Size = UDim2.fromOffset(292, 56),
        BackgroundTransparency = 1,
    }, root)
    make("UIListLayout", {
        FillDirection = Enum.FillDirection.Horizontal,
        HorizontalAlignment = Enum.HorizontalAlignment.Center,
        VerticalAlignment = Enum.VerticalAlignment.Center,
        Padding = UDim.new(0, 8),
        SortOrder = Enum.SortOrder.LayoutOrder,
    }, hotbar)
    for index, action in ipairs(CONFIG.actions) do
        local slot = make("TextButton", {
            Name = "Ability" .. tostring(index),
            Text = tostring(index),
            TextSize = 10,
            TextColor3 = ON_ACCENT,
            Font = Enum.Font.GothamBold,
            BackgroundColor3 = ACCENT,
            BackgroundTransparency = 0.08,
            BorderSizePixel = 0,
            AutoButtonColor = false,
            Selectable = true,
            Size = UDim2.fromOffset(64, 56),
            LayoutOrder = index,
        }, hotbar)
        corner(slot, 12)
        stroke(slot, ACCENT:Lerp(Color3.new(1, 1, 1), 0.25), 0.35)
        make("UIScale", { Scale = 1 }, slot)
        local glyph = label(slot, "Glyph", string.upper(string.sub(action, 1, 1)), 19, ON_ACCENT, true)
        glyph.TextXAlignment = Enum.TextXAlignment.Center
        glyph.Position = UDim2.fromOffset(0, 6)
        glyph.Size = UDim2.new(1, 0, 0, 24)
        local name = label(slot, "AbilityName", action, 9, ON_ACCENT, true)
        name.TextXAlignment = Enum.TextXAlignment.Center
        name.Position = UDim2.fromOffset(0, 34)
        name.Size = UDim2.new(1, 0, 0, 14)
        name.TextTruncate = Enum.TextTruncate.AtEnd
        slot:SetAttribute("SFAction", action)
    end
    addToast(root, "hud")
    return root
end

local function buildDialog(screen)
    local root = make("Frame", {
        Name = "Root",
        Size = UDim2.fromScale(1, 1),
        BackgroundTransparency = 1,
    }, screen)
    local panel = make("Frame", {
        Name = "Panel",
        AnchorPoint = Vector2.new(0.5, 1),
        Position = UDim2.new(0.5, 0, 1, -16),
        Size = UDim2.new(1, -32, 0, 0),
        AutomaticSize = Enum.AutomaticSize.Y,
        BackgroundColor3 = THEME.surface,
        BorderSizePixel = 0,
        Active = true,
    }, root)
    make("UISizeConstraint", { MaxSize = Vector2.new(760, 620), MinSize = Vector2.new(280, 180) }, panel)
    corner(panel, 16)
    stroke(panel, THEME.border, 0.25)
    make("UIScale", { Scale = 0.96 }, panel)
    padding(panel, 22)
    make("UIListLayout", { Padding = UDim.new(0, 12), SortOrder = Enum.SortOrder.LayoutOrder }, panel)
    local speakerRow = make("Frame", {
        Name = "SpeakerRow",
        Size = UDim2.new(1, 0, 0, 44),
        BackgroundTransparency = 1,
        LayoutOrder = 1,
    }, panel)
    local speaker = make("Frame", {
        Name = "SpeakerPill",
        Size = UDim2.fromOffset(math.clamp(#CONFIG.title * 8 + 38, 104, 300), 30),
        BackgroundColor3 = ACCENT_SOFT,
        BorderSizePixel = 0,
    }, speakerRow)
    corner(speaker, 15)
    make("UIPadding", { PaddingLeft = UDim.new(0, 12), PaddingRight = UDim.new(0, 12) }, speaker)
    local speakerText = label(speaker, "Speaker", CONFIG.title, 13, ACCENT, true)
    speakerText.Size = UDim2.new(1, 0, 1, 0)
    speakerText.TextTruncate = Enum.TextTruncate.AtEnd
    speakerText.TextXAlignment = Enum.TextXAlignment.Left
    addClose(speakerRow)
    local body = label(panel, "Body", CONFIG.message, 15, THEME.text, false, 2)
    body.Size = UDim2.new(1, 0, 0, 0)
    body.AutomaticSize = Enum.AutomaticSize.Y
    body.TextWrapped = true
    body.TextYAlignment = Enum.TextYAlignment.Top
    body.TextSize = 15
    local actions = make("Frame", {
        Name = "Choices",
        Size = UDim2.new(1, 0, 0, 0),
        AutomaticSize = Enum.AutomaticSize.Y,
        BackgroundTransparency = 1,
        LayoutOrder = 3,
    }, panel)
    make("UIListLayout", { Padding = UDim.new(0, 8), SortOrder = Enum.SortOrder.LayoutOrder }, actions)
    for index, action in ipairs(CONFIG.actions) do
        local choice = textButton(actions, "Choice" .. tostring(index), action, index == 1, index)
        choice.Size = UDim2.new(1, 0, 0, 42)
        choice:SetAttribute("SFAction", action)
        choice:SetAttribute("SFChoice", true)
        if string.lower(action) == "leave" or string.lower(action) == "close" or string.lower(action) == "cancel" or string.lower(action) == "back" then
            choice:SetAttribute("SFClose", true)
        end
    end
    addToast(root, "dialog")
    return root
end

local screen = Instance.new("ScreenGui")
screen.Name = uniqueName(CONFIG.screenName)
screen.ResetOnSpawn = false
screen.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
screen.DisplayOrder = CONFIG.kind == "hud" and 10 or 20
screen.IgnoreGuiInset = false
pcall(function()
    screen.ScreenInsets = Enum.ScreenInsets.CoreUISafeInsets
end)
screen:SetAttribute("StudioForge", true)
screen:SetAttribute("SFKind", CONFIG.kind)
screen:SetAttribute("SFTheme", CONFIG.theme)
screen:SetAttribute("SFAccent", ACCENT)
screen:SetAttribute("SFMuted", THEME.muted)
screen:SetAttribute("SFBorder", THEME.border)
screen:SetAttribute("SFDemo", true)

if CONFIG.kind == "hud" then
    buildHud(screen)
elseif CONFIG.kind == "dialog" then
    buildDialog(screen)
else
    buildModal(screen, CONFIG.kind)
end

local localScript = Instance.new("LocalScript")
localScript.Name = "StudioForgeBehaviour"
localScript.Source = __SCRIPT__
localScript.Parent = screen
screen.Parent = StarterGui
pcall(function()
    Selection:Set({ screen })
end)
return string.format(
    "Created %s in StarterGui as a %s with %d items and %d actions. Press Play to inspect it; demo data is local.",
    screen.Name,
    CONFIG.kind,
    #CONFIG.items,
    #CONFIG.actions
)
`;

const LUA_RUNTIME = String.raw`local Players = game:GetService("Players")
local TweenService = game:GetService("TweenService")
local UserInputService = game:GetService("UserInputService")
local gui = script.Parent
local root = gui:WaitForChild("Root")
local panel = root:FindFirstChild("Panel")
local accent = gui:GetAttribute("SFAccent") or Color3.fromRGB(91, 140, 255)
local muted = gui:GetAttribute("SFMuted") or Color3.fromRGB(152, 162, 179)
local border = gui:GetAttribute("SFBorder") or Color3.fromRGB(44, 52, 64)
local toast = root:FindFirstChild("Toast")
local toastLabel = toast and toast:FindFirstChild("Message")
local toastToken = 0
local closing = false

local function tween(object, properties, duration)
    local play = TweenService:Create(object, TweenInfo.new(duration or 0.16, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), properties)
    play:Play()
    return play
end

local function showToast(message)
    if not toast or not toastLabel then return end
    toastToken += 1
    local mine = toastToken
    toast.Visible = true
    toast.BackgroundTransparency = 0.05
    toastLabel.TextTransparency = 0
    toastLabel.Text = tostring(message)
    local scale = toast:FindFirstChildOfClass("UIScale")
    if scale then
        scale.Scale = 0.96
        tween(scale, { Scale = 1 }, 0.14)
    end
    task.delay(2.2, function()
        if mine ~= toastToken then return end
        local fade = TweenService:Create(toast, TweenInfo.new(0.18), { BackgroundTransparency = 1 })
        fade:Play()
        tween(toastLabel, { TextTransparency = 1 }, 0.18)
        fade.Completed:Wait()
        if mine == toastToken then toast.Visible = false end
    end)
end

local function close()
    if closing then return end
    closing = true
    if panel then
        local scale = panel:FindFirstChildOfClass("UIScale")
        if scale then tween(scale, { Scale = 0.96 }, 0.16) end
        task.delay(0.16, function()
            gui.Enabled = false
            closing = false
        end)
    else
        gui.Enabled = false
        closing = false
    end
end

local scrim = root:FindFirstChild("Scrim")
if scrim then
    scrim.InputBegan:Connect(function(input)
        if input.UserInputType == Enum.UserInputType.MouseButton1 or input.UserInputType == Enum.UserInputType.Touch then
            close()
        end
    end)
end
local closeButton = root:FindFirstChild("Close", true)
if closeButton and closeButton:IsA("GuiButton") then
    closeButton.Activated:Connect(close)
end

local buttons = {}
for _, object in ipairs(root:GetDescendants()) do
    if object:IsA("GuiButton") then
        table.insert(buttons, object)
        local base = object:GetAttribute("SFBaseColor")
        if typeof(base) ~= "Color3" then
            base = object.BackgroundColor3
            object:SetAttribute("SFBaseColor", base)
        end
        local hover = object:GetAttribute("SFHoverColor") or base
        local scale = object:FindFirstChildOfClass("UIScale")
        if not scale then
            scale = Instance.new("UIScale")
            scale.Parent = object
        end
        object.MouseEnter:Connect(function()
            tween(object, { BackgroundColor3 = hover }, 0.12)
            tween(scale, { Scale = 1.025 }, 0.12)
        end)
        object.MouseLeave:Connect(function()
            tween(object, { BackgroundColor3 = base }, 0.14)
            tween(scale, { Scale = 1 }, 0.14)
        end)
        object.MouseButton1Down:Connect(function()
            tween(scale, { Scale = 0.975 }, 0.08)
        end)
        object.MouseButton1Up:Connect(function()
            tween(scale, { Scale = 1.025 }, 0.1)
        end)
    end
end

for index, object in ipairs(buttons) do
    pcall(function()
        object.NextSelectionDown = buttons[index + 1] or buttons[1]
        object.NextSelectionUp = buttons[index - 1] or buttons[#buttons]
        object.NextSelectionLeft = buttons[index - 1] or buttons[#buttons]
        object.NextSelectionRight = buttons[index + 1] or buttons[1]
    end)
end

for _, object in ipairs(buttons) do
    local control = object:GetAttribute("SFControl")
    if control == "toggle" then
        local on = object:GetAttribute("SFOn") == true
        local knob = object:FindFirstChild("Knob")
        local row = object.Parent
        local value = row and row:FindFirstChild("Value")
        local function paint()
            object.BackgroundColor3 = on and accent or border
            if knob then
                knob.Position = on and UDim2.new(1, -24, 0.5, 0) or UDim2.new(0, 4, 0.5, 0)
            end
            if value then
                value.Text = on and "On" or "Off"
                value.TextColor3 = on and accent or muted
            end
        end
        paint()
        object.Activated:Connect(function()
            on = not on
            object:SetAttribute("SFOn", on)
            paint()
            local name = object:GetAttribute("SFItem") or "Setting"
            showToast(name .. ": " .. (on and "On" or "Off"))
            print("[StudioForge UI] toggle", name, on)
        end)
    elseif control == "slider" then
        local fill = object:FindFirstChild("Fill", true)
        local knob = object:FindFirstChild("Knob", true)
        local row = object.Parent
        local value = row and row:FindFirstChild("Value")
        local dragging = false
        local function setValue(x)
            local relative = math.clamp((x - object.AbsolutePosition.X) / math.max(1, object.AbsoluteSize.X), 0, 1)
            object:SetAttribute("SFValue", relative)
            if fill then fill.Size = UDim2.fromScale(relative, 1) end
            if knob then knob.Position = UDim2.new(relative, 0, 0.5, 0) end
            if value then value.Text = tostring(math.floor(relative * 100)) .. "%" end
            print("[StudioForge UI] slider", object:GetAttribute("SFItem"), math.floor(relative * 100))
        end
        object.InputBegan:Connect(function(input)
            if input.UserInputType == Enum.UserInputType.MouseButton1 or input.UserInputType == Enum.UserInputType.Touch then
                dragging = true
                setValue(input.Position.X)
            end
        end)
        UserInputService.InputChanged:Connect(function(input)
            if not dragging then return end
            if input.UserInputType == Enum.UserInputType.MouseMovement or input.UserInputType == Enum.UserInputType.Touch then
                setValue(input.UserInputType == Enum.UserInputType.MouseMovement and UserInputService:GetMouseLocation().X or input.Position.X)
            end
        end)
        object.InputEnded:Connect(function(input)
            if input.UserInputType == Enum.UserInputType.MouseButton1 or input.UserInputType == Enum.UserInputType.Touch then
                dragging = false
            end
        end)
    end
    local action = object:GetAttribute("SFAction")
    if action then
        object.Activated:Connect(function()
            local item = object:GetAttribute("SFItem")
            showToast(item and (action .. " · " .. item) or action)
            print("[StudioForge UI] action", action, item)
            if object:GetAttribute("SFClose") or object:GetAttribute("SFChoice") then
                task.delay(0.15, close)
            end
        end)
    end
end

local footer = panel and panel:FindFirstChild("Footer")
if footer then
    local function layoutFooter()
        local actionButtons = {}
        for _, child in ipairs(footer:GetChildren()) do
            if child:IsA("GuiButton") then table.insert(actionButtons, child) end
        end
        if #actionButtons == 0 then return end
        local available = math.max(1, footer.AbsoluteSize.X - (#actionButtons - 1) * 8)
        local width = math.clamp(available / #actionButtons, 48, 160)
        for _, child in ipairs(actionButtons) do
            child.Size = UDim2.fromOffset(width, 44)
        end
    end
    footer:GetPropertyChangedSignal("AbsoluteSize"):Connect(layoutFooter)
    task.defer(layoutFooter)
end

for _, fill in ipairs(root:GetDescendants()) do
    local target = fill:GetAttribute("SFBarTarget")
    if target then
        local final = UDim2.fromScale(target, 1)
        fill.Size = UDim2.fromScale(0, 1)
        tween(fill, { Size = final }, 0.55)
    end
end

if panel then
    local scale = panel:FindFirstChildOfClass("UIScale")
    if scale then
        scale.Scale = 0.96
        tween(scale, { Scale = 1 }, 0.22)
    end
end
print("[StudioForge UI] ready", gui.Name)`;

export function buildUiCode(options: UiBuildOptions): UiBuildResult {
  const kind = cleanKind(options.kind);
  const title = cleanString(options.title, 64, UI_KIND_LABELS[kind]);
  if (typeof options.title === "string" && !options.title.trim()) throw new Error("The UI needs a title.");
  const subtitle = typeof options.subtitle === "string" ? cleanString(options.subtitle, 140, "") : DEFAULT_SUBTITLE[kind];
  const message = typeof options.message === "string" ? cleanString(options.message, 600, "") : DEFAULT_MESSAGE[kind];
  const theme = cleanTheme(options.theme);
  const accent = cleanAccent(options.accent);
  const onAccent = accentInk(accent);
  const items = cleanItems(kind, options.items);
  const actions = cleanActions(kind, options.actions);
  const screenName = safeScreenName(kind, title);

  const config = {
    kind,
    title,
    subtitle,
    message,
    theme,
    accent,
    onAccent,
    items,
    actions,
    screenName,
  };
  const configText = luaValue(config);
  const code = LUA_TEMPLATE
    .replace("__CONFIG__", () => configText)
    .replace("__SCRIPT__", () => luaString(LUA_RUNTIME));
  return {
    code,
    kind,
    screenName,
    itemCount: items.length,
    actionCount: actions.length,
  };
}
