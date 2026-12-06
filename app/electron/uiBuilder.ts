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
export const UI_STYLES = ["clean", "bold"] as const;
export type UiStyle = (typeof UI_STYLES)[number];

export type UiItem = {
  label: string;
  detail: string;
  value: string;
  control: UiControl;
  icon?: string;
  rarity?: string;
  progress?: number;
  tab?: string;
  disabled?: boolean;
  disabledReason?: string;
};

export type UiBuildOptions = {
  kind?: unknown;
  title?: unknown;
  subtitle?: unknown;
  message?: unknown;
  accent?: unknown;
  theme?: unknown;
  style?: unknown;
  tabs?: unknown;
  disabledActions?: unknown;
  items?: unknown;
  actions?: unknown;
};

export type UiBuildResult = {
  code: string;
  kind: UiKind;
  screenName: string;
  itemCount: number;
  actionCount: number;
  tabCount: number;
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

function cleanStyle(value: unknown): UiStyle {
  return typeof value === "string" && value.trim().toLowerCase() === "bold" ? "bold" : "clean";
}

/** Category labels shown above a modal body. Empty means no tab bar. */
function cleanTabs(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  const tabs: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const text = entry.trim().replace(/\s+/g, " ").slice(0, 20);
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    tabs.push(text);
    if (tabs.length >= 5) break;
  }
  return tabs.length >= 2 ? tabs : [];
}

function cleanAccent(value: unknown): [number, number, number] {
  if (typeof value !== "string") return [91, 140, 255];
  const match = value.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!match) return [91, 140, 255];
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function accentInk(rgb: [number, number, number]): [number, number, number] {
  const luminance = (value: [number, number, number]) => {
    const channel = (part: number) => {
      const value = part / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(value[0]) + 0.7152 * channel(value[1]) + 0.0722 * channel(value[2]);
  };
  const contrast = (a: [number, number, number], b: [number, number, number]) => {
    const first = luminance(a);
    const second = luminance(b);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
  };
  const light: [number, number, number] = [255, 255, 255];
  const dark: [number, number, number] = [18, 22, 30];
  return contrast(light, rgb) >= contrast(dark, rgb) ? light : dark;
}

function cleanItems(kind: UiKind, value: unknown): UiItem[] {
  if (!Array.isArray(value)) return DEFAULT_ITEMS[kind].map((item) => ({ ...item }));
  const raw = value;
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
    const icon = cleanString(item.icon ?? item.glyph, 2);
    const rarity = cleanString(item.rarity, 12).toLowerCase();
    const progressValue = typeof item.progress === "number" && Number.isFinite(item.progress)
      ? item.progress
      : typeof item.progress === "string"
        ? Number.parseFloat(item.progress)
        : Number.NaN;
    const progress = Number.isFinite(progressValue) ? Math.max(0, Math.min(100, Math.round(progressValue))) : undefined;
    const tab = cleanString(item.tab ?? item.category, 20);
    const disabledReason = cleanString(item.disabledReason ?? item.reason, 24);
    const disabled = item.disabled === true || disabledReason.length > 0;
    return [{
      label,
      detail: cleanString(item.detail ?? item.description, 120),
      value: cleanString(item.value ?? item.price, 24),
      control: kind === "settings" && control === "none" ? "toggle" : control,
      ...(icon ? { icon } : {}),
      ...(rarity ? { rarity } : {}),
      ...(progress !== undefined ? { progress } : {}),
      ...(tab ? { tab } : {}),
      ...(disabled ? { disabled: true } : {}),
      ...(disabledReason ? { disabledReason } : {}),
    }];
  });
  return items;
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

/** Dialogue choices that are visible but not currently available. */
function cleanDisabledActions(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  const disabled: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const label = entry.trim().replace(/\s+/g, " ").slice(0, 40);
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    disabled.push(label);
    if (disabled.length >= 4) break;
  }
  return disabled;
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
local INK_LIGHT = ON_ACCENT.R > 0.5
local PRIMARY_HOVER = INK_LIGHT and ACCENT:Lerp(Color3.new(0, 0, 0), 0.12) or ACCENT:Lerp(Color3.new(1, 1, 1), 0.12)
local BOLD = CONFIG.style == "bold"
local RADIUS = BOLD and 14 or 10
local IS_LIGHT = CONFIG.theme == "light"
local THEME = {
    bg = IS_LIGHT and Color3.fromRGB(242, 245, 249) or Color3.fromRGB(14, 17, 22),
    surface = IS_LIGHT and Color3.fromRGB(255, 255, 255) or Color3.fromRGB(21, 26, 33),
    raised = IS_LIGHT and Color3.fromRGB(248, 250, 253) or Color3.fromRGB(27, 34, 44),
    hover = IS_LIGHT and Color3.fromRGB(237, 242, 248) or Color3.fromRGB(35, 44, 57),
    border = IS_LIGHT and Color3.fromRGB(220, 226, 234) or Color3.fromRGB(44, 52, 64),
    text = IS_LIGHT and Color3.fromRGB(30, 37, 48) or Color3.fromRGB(230, 234, 240),
    muted = IS_LIGHT and Color3.fromRGB(93, 106, 125) or Color3.fromRGB(152, 162, 179),
    disabledFill = IS_LIGHT and Color3.fromRGB(233, 237, 243) or Color3.fromRGB(41, 49, 60),
    disabledBorder = IS_LIGHT and Color3.fromRGB(183, 193, 206) or Color3.fromRGB(88, 102, 120),
    disabledInk = IS_LIGHT and Color3.fromRGB(78, 90, 106) or Color3.fromRGB(201, 210, 222),
    disabledGlyph = IS_LIGHT and Color3.fromRGB(88, 100, 116) or Color3.fromRGB(178, 188, 202),
    danger = Color3.fromRGB(240, 97, 107),
    success = Color3.fromRGB(63, 191, 127),
}
local ACCENT_SOFT = ACCENT:Lerp(THEME.surface, 0.82)
local ACCENT_TEXT = IS_LIGHT and ACCENT:Lerp(Color3.new(0, 0, 0), 0.38) or ACCENT
local RARITY_ORDER = { "legendary", "epic", "rare", "uncommon", "common" }
local RARITY = {
    legendary = Color3.fromRGB(244, 186, 92),
    epic = Color3.fromRGB(176, 122, 255),
    rare = Color3.fromRGB(86, 156, 255),
    uncommon = Color3.fromRGB(82, 196, 132),
}
local function rarityInk(color)
    return IS_LIGHT and color:Lerp(Color3.new(0, 0, 0), 0.42) or color
end
local ACTION_GLYPHS = {
    play = "▶", start = "▶", ["continue"] = "→",
    settings = "⚙", options = "⚙",
    shop = "◈", store = "◈", buy = "◈",
    inventory = "◆", gear = "◆",
    credits = "★", ["season pass"] = "✦",
    close = "✕", back = "←", cancel = "✕", leave = "✕",
    done = "✓", equip = "✓", select = "✓",
    claim = "★", ["claim daily"] = "★", rewards = "★",
    dash = "»", sprint = "»", jump = "↑",
    attack = "⚔", strike = "⚔", blast = "✦", shoot = "✦",
    shield = "◆", block = "◆", heal = "✚", potion = "✚",
    ultimate = "★", super = "★", grenade = "◈", bomb = "◈",
}
local RANK_MEDALS = {
    Color3.fromRGB(244, 200, 106),
    Color3.fromRGB(201, 210, 222),
    Color3.fromRGB(208, 139, 91),
}
local function rarityOf(detail)
    local text = string.lower(tostring(detail or ""))
    for _, name in ipairs(RARITY_ORDER) do
        if string.find(text, "%f[%a]" .. name .. "%f[%A]") then return RARITY[name] end
    end
    return nil
end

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
local function focusRing(parent, radius)
    local ring = make("Frame", {
        Name = "Focus",
        Size = UDim2.fromScale(1, 1),
        BackgroundTransparency = 1,
        BorderSizePixel = 0,
        ZIndex = 20,
    }, parent)
    corner(ring, radius or 10)
    stroke(ring, ACCENT, 0).Thickness = 2
    return ring
end
local function itemGlyph(item)
    if item.icon and item.icon ~= "" then return item.icon end
    return string.upper(string.sub(item.label, 1, 1))
end
local function label(parent, name, content, textSize, color, bold, order)
    return make("TextLabel", {
        Name = name,
        BackgroundTransparency = 1,
        BorderSizePixel = 0,
        Text = content,
        TextSize = textSize,
        TextColor3 = color,
        Font = bold and (textSize >= 24 and Enum.Font.GothamBlack or Enum.Font.GothamBold) or Enum.Font.Gotham,
        TextXAlignment = Enum.TextXAlignment.Left,
        TextYAlignment = Enum.TextYAlignment.Center,
        TextWrapped = false,
        RichText = false,
        Size = UDim2.fromScale(1, 1),
        LayoutOrder = order or 0,
    }, parent)
end
local function textButton(parent, name, content, primary, order, iconKey)
    local base = primary and ACCENT or THEME.raised
    local hover = primary and PRIMARY_HOVER or THEME.hover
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
    corner(button, RADIUS)
    local outline = stroke(button, primary and ACCENT:Lerp(Color3.new(1, 1, 1), BOLD and 0.32 or 0.2) or THEME.border, primary and (BOLD and 0.12 or 0.4) or 0.25)
    if primary and BOLD then outline.Thickness = 2 end
    make("UIScale", { Scale = 1 }, button)
    button.SelectionImageObject = focusRing(button, RADIUS)
    local glyph = iconKey and ACTION_GLYPHS[string.lower(tostring(iconKey))]
    if glyph then
        local mark = label(button, "Glyph", glyph, 13, primary and ON_ACCENT or THEME.muted, true)
        mark.AnchorPoint = Vector2.new(0, 0.5)
        mark.Position = UDim2.new(0, 12, 0.5, 0)
        mark.Size = UDim2.fromOffset(18, 18)
        mark.TextXAlignment = Enum.TextXAlignment.Center
    end
    return button
end
local function markDisabled(button, text)
    local fill = THEME.disabledFill
    button.Selectable = false
    button.Active = false
    button.AutoButtonColor = false
    button.BackgroundColor3 = fill
    button.BackgroundTransparency = 0
    button.TextColor3 = THEME.disabledInk
    if text then button.Text = text end
    button:SetAttribute("SFDisabled", true)
    button:SetAttribute("SFDisabledFill", fill)
    button:SetAttribute("SFDisabledBorder", THEME.disabledBorder)
    button:SetAttribute("SFDisabledInk", THEME.disabledInk)
    button:SetAttribute("SFDisabledGlyph", THEME.disabledGlyph)
    button:SetAttribute("SFBaseColor", fill)
    button:SetAttribute("SFHoverColor", fill)
    local outline = button:FindFirstChildOfClass("UIStroke")
    if not outline then outline = stroke(button, THEME.disabledBorder, 0.2) end
    outline.Color = THEME.disabledBorder
    outline.Transparency = 0.15
    local ring = button:FindFirstChild("Focus")
    if ring then ring:Destroy() end
    button.SelectionImageObject = nil
    local glyph = button:FindFirstChild("Glyph")
    if glyph and glyph:IsA("TextLabel") then glyph.TextColor3 = THEME.disabledGlyph end
    local knob = button:FindFirstChild("Knob")
    if knob then knob.BackgroundColor3 = THEME.disabledGlyph end
    return button
end
local function markSliderDisabled(slider, valueLabel, reason)
    slider.Selectable = false
    slider.Active = false
    slider:SetAttribute("SFDisabled", true)
    slider:SetAttribute("SFDisabledFill", THEME.disabledFill)
    slider:SetAttribute("SFDisabledBorder", THEME.disabledBorder)
    slider:SetAttribute("SFDisabledInk", THEME.disabledInk)
    slider:SetAttribute("SFDisabledGlyph", THEME.disabledGlyph)
    local ring = slider:FindFirstChild("Focus")
    if ring then ring:Destroy() end
    slider.SelectionImageObject = nil
    local track = slider:FindFirstChild("Track")
    if track then
        track.BackgroundColor3 = THEME.disabledFill
        local fill = track:FindFirstChild("Fill")
        if fill then fill.BackgroundColor3 = THEME.disabledBorder end
        local outline = track:FindFirstChildOfClass("UIStroke")
        if not outline then outline = stroke(track, THEME.disabledBorder, 0.2) end
        outline.Color = THEME.disabledBorder
    end
    local knob = slider:FindFirstChild("Knob")
    if knob then knob.BackgroundColor3 = THEME.disabledInk end
    if valueLabel then
        valueLabel.Text = reason ~= "" and reason or "Unavailable"
        valueLabel.TextColor3 = THEME.disabledInk
        valueLabel.TextTruncate = Enum.TextTruncate.AtEnd
    end
    return slider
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
    local glyphColor = IS_LIGHT and color:Lerp(Color3.new(0, 0, 0), 0.35) or color:Lerp(Color3.new(1, 1, 1), 0.32)
    local mark = label(box, "Glyph", glyph, math.floor(size * 0.36), glyphColor, true)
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
    local empty = make("Frame", {
        Name = "EmptyState",
        Size = UDim2.new(1, 0, 0, 120),
        BackgroundTransparency = 1,
        LayoutOrder = 1,
    }, body)
    local mark = iconBox(empty, "✦", 44, ACCENT)
    mark.AnchorPoint = Vector2.new(0.5, 0)
    mark.Position = UDim2.new(0.5, 0, 0, 12)
    local copy = label(empty, "Empty", content, 13, THEME.muted, false)
    copy.AnchorPoint = Vector2.new(0.5, 0)
    copy.Position = UDim2.new(0.5, 0, 0, 68)
    copy.Size = UDim2.new(1, 0, 0, 40)
    copy.TextWrapped = true
    copy.TextXAlignment = Enum.TextXAlignment.Center
    return empty
end
local function addProgress(parent, item, x, rightGutter, y, color)
    if item.progress == nil then return end
    local track = make("Frame", {
        Name = "Progress",
        Position = UDim2.fromOffset(x, y),
        Size = UDim2.new(1, -x - rightGutter, 0, 4),
        BackgroundColor3 = THEME.border,
        BorderSizePixel = 0,
    }, parent)
    corner(track, 2)
    local target = math.clamp(item.progress / 100, 0, 1)
    local fill = make("Frame", {
        Name = "Fill",
        Size = UDim2.fromScale(target, 1),
        BackgroundColor3 = color or ACCENT,
        BorderSizePixel = 0,
    }, track)
    fill:SetAttribute("SFBarTarget", target)
    corner(fill, 2)
end
local function addRow(parent, order)
    local row = make("Frame", {
        Name = "Row" .. tostring(order),
        Size = UDim2.new(1, 0, 0, 88),
        BackgroundColor3 = THEME.raised,
        BorderSizePixel = 0,
        LayoutOrder = order,
    }, parent)
    corner(row, BOLD and 14 or 12)
    stroke(row, THEME.border, 0.3)
    if BOLD then
        row.BackgroundColor3 = Color3.new(1, 1, 1)
        make("UIGradient", { Color = ColorSequence.new(THEME.raised, THEME.surface), Rotation = 90 }, row)
    end
    row:SetAttribute("SFItemRow", true)
    make("UIScale", { Scale = 1 }, row)
    return row
end

local function buildShopRow(parent, item, order)
    local row = addRow(parent, order)
    iconBox(row, itemGlyph(item), 40, ACCENT).Position = UDim2.fromOffset(12, 24)
    local title = label(row, "Title", item.label, 15, THEME.text, true, order)
    title.Position = UDim2.fromOffset(64, 16)
    title.Size = UDim2.new(1, -64 - 104, 0, 20)
    title.TextTruncate = Enum.TextTruncate.AtEnd
    local detail = label(row, "Detail", item.detail, 12, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(64, 38)
    detail.Size = UDim2.new(1, -64 - 104, 0, 26)
    detail.TextTruncate = Enum.TextTruncate.AtEnd
    local price = label(row, "Price", item.value ~= "" and ("◈ " .. item.value) or "", 13, ACCENT_TEXT, true, order)
    price.AnchorPoint = Vector2.new(1, 0)
    price.Position = UDim2.new(1, -12, 0, 12)
    price.Size = UDim2.fromOffset(84, 18)
    price.TextXAlignment = Enum.TextXAlignment.Right
    local action = textButton(row, "Action", "Buy", false, order)
    action.Size = UDim2.fromOffset(84, 44)
    action.AnchorPoint = Vector2.new(1, 1)
    action.Position = UDim2.new(1, -12, 1, -8)
    action.TextSize = 12
    action:SetAttribute("SFAction", "Buy")
    action:SetAttribute("SFItem", item.label)
    if item.disabled then markDisabled(action, item.disabledReason ~= "" and item.disabledReason or "Unavailable") end
    addProgress(row, item, 64, 104, 74)
    if item.tab and item.tab ~= "" then row:SetAttribute("SFTab", item.tab) end
    return row
end

local function buildInventoryCard(parent, item, order)
    local card = make("Frame", {
        Name = "Item" .. tostring(order),
        Size = UDim2.fromOffset(112, 176),
        BackgroundColor3 = THEME.raised,
        BorderSizePixel = 0,
        LayoutOrder = order,
    }, parent)
    corner(card, BOLD and 14 or 12)
    if BOLD then
        card.BackgroundColor3 = Color3.new(1, 1, 1)
        make("UIGradient", { Color = ColorSequence.new(THEME.raised, THEME.surface), Rotation = 90 }, card)
    end
    card:SetAttribute("SFItemRow", true)
    make("UIScale", { Scale = 1 }, card)
    local rarity = RARITY[string.lower(tostring(item.rarity or ""))] or rarityOf(item.detail)
    local equipped = string.lower(item.value) == "equipped"
    local outline = stroke(card, rarity or THEME.border, rarity and 0.12 or 0.3)
    if rarity or equipped then outline.Thickness = 2 end
    if equipped then
        outline.Color = ACCENT
        local badge = make("Frame", {
            Name = "EquippedBadge",
            Size = UDim2.fromOffset(20, 20),
            AnchorPoint = Vector2.new(0.5, 0.5),
            Position = UDim2.new(1, -14, 0, 14),
            BackgroundColor3 = ACCENT,
            BorderSizePixel = 0,
            ZIndex = 5,
        }, card)
        corner(badge, 10)
        local check = label(badge, "Check", "✓", 12, ON_ACCENT, true)
        check.TextXAlignment = Enum.TextXAlignment.Center
        check.ZIndex = 6
    end
    iconBox(card, itemGlyph(item), 44, ACCENT).Position = UDim2.fromOffset(12, 12)
    local title = label(card, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(12, 64)
    title.Size = UDim2.new(1, -24, 0, 20)
    title.TextTruncate = Enum.TextTruncate.AtEnd
    local detail = label(card, "Detail", item.detail, 11, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(12, 84)
    detail.Size = UDim2.new(1, -24, 0, 18)
    detail.TextTruncate = Enum.TextTruncate.AtEnd
    local value = label(card, "Value", item.value, 11, equipped and ACCENT_TEXT or (rarity and rarityInk(rarity)) or ACCENT_TEXT, true, order)
    value.Position = UDim2.fromOffset(12, 106)
    value.Size = UDim2.new(1, -24, 0, 16)
    value.TextTruncate = Enum.TextTruncate.AtEnd
    local action = textButton(card, "Action", "Select", false, order)
    action.Size = UDim2.new(1, -24, 0, 44)
    action.Position = UDim2.fromOffset(12, 126)
    action.TextSize = 11
    action:SetAttribute("SFAction", "Select")
    action:SetAttribute("SFItem", item.label)
    if item.disabled then markDisabled(action, item.disabledReason ~= "" and item.disabledReason or "Unavailable") end
    if item.disabled then value.TextColor3 = THEME.disabledInk end
    if item.tab and item.tab ~= "" then card:SetAttribute("SFTab", item.tab) end
    return card
end

local function buildSettingsRow(parent, item, order)
    local row = addRow(parent, order)
    row.Size = UDim2.new(1, 0, 0, 66)
    local title = label(row, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(0, 9)
    title.Size = UDim2.new(1, -132, 0, 20)
    title.TextTruncate = Enum.TextTruncate.AtEnd
    local detail = label(row, "Detail", item.detail, 12, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(0, 31)
    detail.Size = UDim2.new(1, -132, 0, 20)
    detail.TextTruncate = Enum.TextTruncate.AtEnd
    if item.icon and item.icon ~= "" then
        iconBox(row, item.icon, 26, ACCENT).Position = UDim2.fromOffset(8, 20)
        title.Position = UDim2.fromOffset(42, 9)
        title.Size = UDim2.new(1, -42 - 132, 0, 20)
        detail.Position = UDim2.fromOffset(42, 31)
        detail.Size = UDim2.new(1, -42 - 132, 0, 20)
    end
    local control = item.control
    if control == "toggle" then
        local on = string.lower(tostring(item.value or "on")) ~= "off"
        local value = label(row, "Value", on and "On" or "Off", 12, on and ACCENT_TEXT or THEME.muted, true, order)
        value.AnchorPoint = Vector2.new(1, 0)
        value.Position = UDim2.new(1, -12, 0, 4)
        value.Size = UDim2.fromOffset(52, 16)
        value.TextXAlignment = Enum.TextXAlignment.Right
        local toggle = make("TextButton", {
            Name = "Toggle",
            Text = "",
            Size = UDim2.fromOffset(48, 44),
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
        corner(toggle, 22)
        toggle.SelectionImageObject = focusRing(toggle, 22)
        make("Frame", {
            Name = "Knob",
            Size = UDim2.fromOffset(22, 22),
            Position = on and UDim2.new(1, -26, 0.5, 0) or UDim2.new(0, 4, 0.5, 0),
            AnchorPoint = Vector2.new(0, 0.5),
            BackgroundColor3 = Color3.new(1, 1, 1),
            BorderSizePixel = 0,
        }, toggle)
        corner(toggle:FindFirstChild("Knob"), 11)
        value.AnchorPoint = Vector2.new(1, 0.5)
        value.Position = UDim2.new(1, -72, 0.5, 0)
        value.Size = UDim2.fromOffset(48, 16)
        value.TextXAlignment = Enum.TextXAlignment.Right
        value.TextTruncate = Enum.TextTruncate.AtEnd
        if item.disabled then
            markDisabled(toggle)
            value.Text = item.disabledReason ~= "" and item.disabledReason or "Unavailable"
            value.TextColor3 = THEME.disabledInk
        end
    elseif control == "slider" then
        row.Size = UDim2.new(1, 0, 0, 82)
        local raw = tonumber(string.match(tostring(item.value or "65"), "(%d+%.?%d*)")) or 65
        local value = math.clamp(raw > 1 and raw / 100 or raw, 0, 1)
        local slider = make("TextButton", {
            Name = "Slider",
            Text = "",
            Size = UDim2.fromOffset(116, 44),
            AnchorPoint = Vector2.new(1, 1),
            Position = UDim2.new(1, -12, 1, -4),
            BackgroundTransparency = 1,
            BorderSizePixel = 0,
            AutoButtonColor = false,
            Selectable = true,
        }, row)
        slider:SetAttribute("SFControl", "slider")
        slider.SelectionImageObject = focusRing(slider, 22)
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
            Position = UDim2.new(value, (0.5 - value) * 18, 0.5, 0),
            AnchorPoint = Vector2.new(0.5, 0.5),
            BackgroundColor3 = ON_ACCENT,
            BorderSizePixel = 0,
        }, slider)
        corner(knob, 9)
        local percent = label(row, "Value", tostring(math.floor(value * 100)) .. "%", 12, THEME.muted, true, order)
        percent.AnchorPoint = Vector2.new(1, 0)
        percent.Position = UDim2.new(1, -12, 0, 4)
        percent.Size = UDim2.fromOffset(46, 16)
        percent.TextXAlignment = Enum.TextXAlignment.Right
        percent.TextTruncate = Enum.TextTruncate.AtEnd
        if item.disabled then markSliderDisabled(slider, percent, item.disabledReason) end
    else
        local value = label(row, "Value", item.value, 12, ACCENT_TEXT, true, order)
        value.AnchorPoint = Vector2.new(1, 0.5)
        value.Position = UDim2.new(1, -12, 0.5, 0)
        value.Size = UDim2.fromOffset(100, 20)
        value.TextXAlignment = Enum.TextXAlignment.Right
    end
    if item.tab and item.tab ~= "" then row:SetAttribute("SFTab", item.tab) end
    return row
end

local function buildLeaderboardRow(parent, item, order)
    local row = addRow(parent, order)
    row.Size = UDim2.new(1, 0, 0, 58)
    local medal = RANK_MEDALS[order]
    local rank = make("Frame", {
        Name = "Rank",
        Size = UDim2.fromOffset(30, 30),
        AnchorPoint = Vector2.new(0, 0.5),
        Position = UDim2.new(0, 12, 0.5, 0),
        BackgroundColor3 = medal or THEME.border,
        BorderSizePixel = 0,
    }, row)
    corner(rank, 15)
    local rankText = label(rank, "RankText", tostring(order), 12, medal and Color3.fromRGB(24, 28, 36) or THEME.text, true)
    rankText.TextXAlignment = Enum.TextXAlignment.Center
    local title = label(row, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(54, 9)
    title.Size = UDim2.new(1, -54 - 118, 0, 18)
    local detail = label(row, "Detail", item.detail, 11, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(54, 28)
    detail.Size = UDim2.new(1, -54 - 118, 0, 18)
    local value = label(row, "Value", item.value, 14, ACCENT_TEXT, true, order)
    value.AnchorPoint = Vector2.new(1, 0.5)
    value.Position = UDim2.new(1, -12, 0.5, 0)
    value.Size = UDim2.fromOffset(104, 20)
    value.TextXAlignment = Enum.TextXAlignment.Right
    addProgress(row, item, 54, 118, 48)
    if item.tab and item.tab ~= "" then row:SetAttribute("SFTab", item.tab) end
    return row
end

local function buildInfoRow(parent, item, order)
    local row = addRow(parent, order)
    row.Size = UDim2.new(1, 0, 0, 58)
    iconBox(row, itemGlyph(item), 34, ACCENT).Position = UDim2.fromOffset(10, 12)
    local title = label(row, "Title", item.label, 14, THEME.text, true, order)
    title.Position = UDim2.fromOffset(52, 10)
    title.Size = UDim2.new(1, -52 - 114, 0, 18)
    local detail = label(row, "Detail", item.detail, 11, THEME.muted, false, order)
    detail.Position = UDim2.fromOffset(52, 29)
    detail.Size = UDim2.new(1, -52 - 114, 0, 18)
    local value = label(row, "Value", item.value, 13, ACCENT_TEXT, true, order)
    value.AnchorPoint = Vector2.new(1, 0.5)
    value.Position = UDim2.new(1, -12, 0.5, 0)
    value.Size = UDim2.fromOffset(94, 20)
    value.TextXAlignment = Enum.TextXAlignment.Right
    addProgress(row, item, 52, 100, 48)
    if item.tab and item.tab ~= "" then row:SetAttribute("SFTab", item.tab) end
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
    local shadow = make("Frame", {
        Name = "PanelShadow",
        AnchorPoint = Vector2.new(0.5, 0.5),
        Position = UDim2.fromScale(0.5, 0.5) + UDim2.fromOffset(0, 8),
        Size = UDim2.fromScale(0.93, 0.87),
        BackgroundColor3 = Color3.new(0, 0, 0),
        BackgroundTransparency = 0.8,
        BorderSizePixel = 0,
    }, root)
    make("UISizeConstraint", {
        MinSize = Vector2.new(280, 260),
        MaxSize = Vector2.new(640, 760),
    }, shadow)
    corner(shadow, BOLD and 20 or 16)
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
    corner(panel, BOLD and 20 or 16)
    if BOLD then
        panel.BackgroundColor3 = Color3.new(1, 1, 1)
        make("UIGradient", { Color = ColorSequence.new(THEME.surface, THEME.raised), Rotation = 90 }, panel)
    end
    stroke(panel, THEME.border, 0.25)
    make("UIScale", { Scale = 0.96 }, panel)
    padding(panel, 22)
    local accentLine = make("Frame", {
        Name = "Accent",
        Size = UDim2.new(1, 0, 0, BOLD and 4 or 3),
        BackgroundColor3 = ACCENT,
        BorderSizePixel = 0,
        BackgroundTransparency = 0.1,
    }, panel)
    make("UIGradient", {
        Color = ColorSequence.new(ACCENT, ACCENT:Lerp(Color3.new(1, 1, 1), 0.55)),
    }, accentLine)
    local header = make("Frame", {
        Name = "Header",
        Position = UDim2.fromOffset(0, 6),
        Size = UDim2.new(1, 0, 0, 62),
        BackgroundTransparency = 1,
    }, panel)
    local avatar = iconBox(header, string.upper(string.sub(CONFIG.title, 1, 1)), 36, ACCENT)
    avatar.Position = UDim2.fromOffset(0, 8)
    local title = label(header, "Title", CONFIG.title, 22, THEME.text, true)
    title.Position = UDim2.fromOffset(48, 3)
    title.Size = UDim2.new(1, -48 - 48, 0, 30)
    title.TextTruncate = Enum.TextTruncate.AtEnd
    local subtitle = label(header, "Subtitle", CONFIG.subtitle, 12, THEME.muted, false)
    subtitle.Position = UDim2.fromOffset(48, 33)
    subtitle.Size = UDim2.new(1, -48 - 48, 0, 18)
    subtitle.TextTruncate = Enum.TextTruncate.AtEnd
    addClose(header)
    local actions = CONFIG.actions
    local footerHeight = #actions > 0 and 52 or 0
    local tabsHeight = 0
    if #CONFIG.tabs > 0 then
        tabsHeight = 52
        local tabBar = make("Frame", {
            Name = "TabBar",
            Position = UDim2.fromOffset(0, 70),
            Size = UDim2.new(1, 0, 0, 44),
            BackgroundTransparency = 1,
        }, panel)
        make("UIListLayout", {
            FillDirection = Enum.FillDirection.Horizontal,
            HorizontalAlignment = Enum.HorizontalAlignment.Left,
            VerticalAlignment = Enum.VerticalAlignment.Center,
            Padding = UDim.new(0, 8),
            SortOrder = Enum.SortOrder.LayoutOrder,
        }, tabBar)
        for index, tab in ipairs(CONFIG.tabs) do
            local button = textButton(tabBar, "Tab" .. tostring(index), tab, index == 1, index)
            button.Size = UDim2.new(1 / #CONFIG.tabs, -8, 0, 44)
            button.TextSize = 12
            button.TextTruncate = Enum.TextTruncate.AtEnd
            button:SetAttribute("SFTab", tab)
            button:SetAttribute("SFTabRest", THEME.raised)
            button:SetAttribute("SFTabHover", THEME.raised:Lerp(ACCENT, 0.12))
        end
    end
    local bodyTop = 70 + tabsHeight
    local body = make("ScrollingFrame", {
        Name = "Body",
        Position = UDim2.new(0, 0, 0, bodyTop),
        Size = UDim2.new(1, 0, 1, -bodyTop - footerHeight),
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
    if kind == "inventory" and #CONFIG.items > 0 then
        make("UIGridLayout", {
            CellSize = UDim2.fromOffset(112, 176),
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
            Position = UDim2.new(0, 0, 1, 0),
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
            for _, gated in ipairs(CONFIG.disabledActions or {}) do
                if string.lower(gated) == string.lower(action) then
                    markDisabled(button, action)
                    break
                end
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
    if BOLD then
        stats.BackgroundColor3 = Color3.new(1, 1, 1)
        make("UIGradient", { Color = ColorSequence.new(THEME.surface, THEME.raised), Rotation = 90 }, stats)
    end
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
        statName.Size = UDim2.new(1, -46, 0, 16)
        local value = label(row, "Value", item.value, 11, THEME.text, true)
        value.Size = UDim2.new(0, 42, 0, 16)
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
        Size = UDim2.fromOffset(120, 52),
        BackgroundColor3 = THEME.surface,
        BackgroundTransparency = 0.06,
        BorderSizePixel = 0,
    }, root)
    corner(currency, 12)
    if BOLD then
        currency.BackgroundColor3 = Color3.new(1, 1, 1)
        make("UIGradient", { Color = ColorSequence.new(THEME.surface, THEME.raised), Rotation = 90 }, currency)
    end
    stroke(currency, ACCENT, 0.45)
    local coinIcon = label(currency, "Coin", "◈", 18, ACCENT_TEXT, true)
    coinIcon.Position = UDim2.fromOffset(12, 8)
    coinIcon.Size = UDim2.fromOffset(24, 22)
    local coin = label(currency, "Amount", "1,250", 14, THEME.text, true)
    coin.Position = UDim2.fromOffset(38, 8)
    coin.Size = UDim2.new(1, -48, 0, 22)
    local gemIcon = label(currency, "Gem", "✦", 11, THEME.muted, true)
    gemIcon.Position = UDim2.fromOffset(12, 31)
    gemIcon.Size = UDim2.fromOffset(16, 14)
    local gem = label(currency, "GemAmount", "48", 11, THEME.muted, true)
    gem.Position = UDim2.fromOffset(30, 31)
    gem.Size = UDim2.new(1, -40, 0, 14)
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
    local objectiveTitle = label(objective, "ObjectiveTitle", "OBJECTIVE", 9, ACCENT_TEXT, true)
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
            Text = "",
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
        slot.SelectionImageObject = focusRing(slot, 12)
        local hotbarGlyph = ACTION_GLYPHS[string.lower(action)] or string.upper(string.sub(action, 1, 1))
        local glyph = label(slot, "Glyph", hotbarGlyph, 19, ON_ACCENT, true)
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
    corner(panel, BOLD and 20 or 16)
    if BOLD then
        panel.BackgroundColor3 = Color3.new(1, 1, 1)
        make("UIGradient", { Color = ColorSequence.new(THEME.surface, THEME.raised), Rotation = 90 }, panel)
    end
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
    local avatar = iconBox(speakerRow, string.upper(string.sub(CONFIG.title, 1, 1)), 44, ACCENT)
    avatar.Position = UDim2.fromOffset(0, 0)
    local speaker = make("Frame", {
        Name = "SpeakerPill",
        Position = UDim2.fromOffset(56, 7),
        Size = UDim2.new(1, -112, 0, 30),
        BackgroundColor3 = ACCENT_SOFT,
        BorderSizePixel = 0,
    }, speakerRow)
    corner(speaker, 15)
    make("UIPadding", { PaddingLeft = UDim.new(0, 12), PaddingRight = UDim.new(0, 12) }, speaker)
    local speakerText = label(speaker, "Speaker", CONFIG.title, 13, THEME.text, true)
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
        local choice = textButton(actions, "Choice" .. tostring(index), action, index == 1, index, action)
        choice.Size = UDim2.new(1, 0, 0, 44)
        choice:SetAttribute("SFAction", action)
        choice:SetAttribute("SFChoice", true)
        if string.lower(action) == "leave" or string.lower(action) == "close" or string.lower(action) == "cancel" or string.lower(action) == "back" then
            choice:SetAttribute("SFClose", true)
        end
        for _, gated in ipairs(CONFIG.disabledActions or {}) do
            if string.lower(gated) == string.lower(action) then
                markDisabled(choice)
                break
            end
        end
    end
    addToast(root, "dialog")
    return root
end

local function buildMenu(screen)
    local root = make("Frame", {
        Name = "Root",
        Size = UDim2.fromScale(1, 1),
        BackgroundTransparency = 1,
    }, screen)
    local backdrop = make("Frame", {
        Name = "Backdrop",
        Size = UDim2.fromScale(1, 1),
        BackgroundColor3 = THEME.bg,
        BackgroundTransparency = 0.15,
        BorderSizePixel = 0,
        Active = true,
    }, root)
    make("UIGradient", {
        Color = ColorSequence.new(ACCENT:Lerp(THEME.bg, 0.55), THEME.bg),
        Rotation = 90,
        Transparency = NumberSequence.new({
            NumberSequenceKeypoint.new(0, 0.2),
            NumberSequenceKeypoint.new(1, 0.85),
        }),
    }, backdrop)
    local shadow = make("Frame", {
        Name = "PanelShadow",
        AnchorPoint = Vector2.new(0.5, 0.5),
        Position = UDim2.fromScale(0.5, 0.5) + UDim2.fromOffset(0, 8),
        Size = UDim2.new(0.93, 0, 0.87, 0),
        BackgroundColor3 = Color3.new(0, 0, 0),
        BackgroundTransparency = 0.8,
        BorderSizePixel = 0,
    }, root)
    make("UISizeConstraint", {
        MinSize = Vector2.new(280, 300),
        MaxSize = Vector2.new(460, 680),
    }, shadow)
    corner(shadow, BOLD and 22 or 18)
    local panel = make("Frame", {
        Name = "Panel",
        AnchorPoint = Vector2.new(0.5, 0.5),
        Position = UDim2.fromScale(0.5, 0.5),
        Size = UDim2.new(0.92, 0, 0.86, 0),
        BackgroundColor3 = THEME.surface,
        BorderSizePixel = 0,
        Active = true,
        ZIndex = 2,
    }, root)
    make("UISizeConstraint", {
        MinSize = Vector2.new(280, 300),
        MaxSize = Vector2.new(460, 680),
    }, panel)
    corner(panel, BOLD and 22 or 18)
    if BOLD then
        panel.BackgroundColor3 = Color3.new(1, 1, 1)
        make("UIGradient", { Color = ColorSequence.new(THEME.surface, THEME.raised), Rotation = 90 }, panel)
    end
    stroke(panel, THEME.border, 0.2)
    make("UIScale", { Scale = 0.96 }, panel)
    padding(panel, 24)
    local content = make("ScrollingFrame", {
        Name = "Content",
        Size = UDim2.fromScale(1, 1),
        BackgroundTransparency = 1,
        BorderSizePixel = 0,
        CanvasSize = UDim2.new(0, 0, 0, 0),
        AutomaticCanvasSize = Enum.AutomaticSize.Y,
        ScrollingDirection = Enum.ScrollingDirection.Y,
        ScrollingEnabled = true,
        ScrollBarThickness = 3,
        ScrollBarImageColor3 = ACCENT,
        ScrollBarImageTransparency = 0.35,
        ClipsDescendants = true,
    }, panel)
    make("UIPadding", { PaddingRight = UDim.new(0, 6) }, content)
    make("UIListLayout", {
        Padding = UDim.new(0, 10),
        SortOrder = Enum.SortOrder.LayoutOrder,
        HorizontalAlignment = Enum.HorizontalAlignment.Center,
    }, content)
    local accentLine = make("Frame", {
        Name = "Accent",
        Size = UDim2.new(1, 0, 0, BOLD and 4 or 3),
        BackgroundColor3 = ACCENT,
        BorderSizePixel = 0,
        LayoutOrder = 1,
    }, content)
    make("UIGradient", {
        Color = ColorSequence.new(ACCENT, ACCENT:Lerp(Color3.new(1, 1, 1), 0.55)),
    }, accentLine)
    local mark = iconBox(content, string.upper(string.sub(CONFIG.title, 1, 1)), 56, ACCENT)
    mark.LayoutOrder = 2
    local title = label(content, "Title", CONFIG.title, 30, THEME.text, true, 3)
    title.Size = UDim2.new(1, 0, 0, 0)
    title.AutomaticSize = Enum.AutomaticSize.Y
    title.TextWrapped = true
    title.TextXAlignment = Enum.TextXAlignment.Center
    local subtitle = label(content, "Subtitle", CONFIG.subtitle, 14, THEME.muted, false, 4)
    subtitle.Size = UDim2.new(1, 0, 0, 0)
    subtitle.AutomaticSize = Enum.AutomaticSize.Y
    subtitle.TextWrapped = true
    subtitle.TextXAlignment = Enum.TextXAlignment.Center
    if CONFIG.message ~= "" then
        local body = label(content, "Message", CONFIG.message, 13, THEME.muted, false, 5)
        body.Size = UDim2.new(1, 0, 0, 0)
        body.AutomaticSize = Enum.AutomaticSize.Y
        body.TextWrapped = true
        body.TextXAlignment = Enum.TextXAlignment.Center
        body.TextYAlignment = Enum.TextYAlignment.Top
    end
    if #CONFIG.items > 0 then
        local items = make("Frame", {
            Name = "Items",
            Size = UDim2.new(1, 0, 0, 0),
            AutomaticSize = Enum.AutomaticSize.Y,
            BackgroundTransparency = 1,
            LayoutOrder = 6,
        }, content)
        make("UIListLayout", { Padding = UDim.new(0, 6), SortOrder = Enum.SortOrder.LayoutOrder }, items)
        for index, item in ipairs(CONFIG.items) do
            local row = buildInfoRow(items, item, index)
            row.Size = UDim2.new(1, 0, 0, 52)
        end
    end
    local actions = make("Frame", {
        Name = "Actions",
        Size = UDim2.new(1, 0, 0, 0),
        AutomaticSize = Enum.AutomaticSize.Y,
        BackgroundTransparency = 1,
        LayoutOrder = 7,
    }, content)
    make("UIListLayout", { Padding = UDim.new(0, 8), SortOrder = Enum.SortOrder.LayoutOrder }, actions)
    local closeWords = { play = true, start = true, ["continue"] = true, enter = true, close = true, back = true, done = true, cancel = true, leave = true }
    for index, action in ipairs(CONFIG.actions) do
        local button = textButton(actions, "Action" .. tostring(index), action, index == 1, index, action)
        button.Size = UDim2.new(1, 0, 0, 48)
        button.TextSize = 15
        button:SetAttribute("SFAction", action)
        if closeWords[string.lower(action)] then button:SetAttribute("SFClose", true) end
    end
    addToast(root, "menu")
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
screen:SetAttribute("SFStyle", CONFIG.style)
screen:SetAttribute("SFAccent", ACCENT)
screen:SetAttribute("SFOnAccent", ON_ACCENT)
screen:SetAttribute("SFMuted", THEME.muted)
screen:SetAttribute("SFBorder", THEME.border)
screen:SetAttribute("SFDemo", true)

if CONFIG.kind == "hud" then
    buildHud(screen)
elseif CONFIG.kind == "dialog" then
    buildDialog(screen)
elseif CONFIG.kind == "menu" then
    buildMenu(screen)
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
local GuiService = game:GetService("GuiService")
local gui = script.Parent
local root = gui:WaitForChild("Root")
local panel = root:FindFirstChild("Panel")
local accent = gui:GetAttribute("SFAccent") or Color3.fromRGB(91, 140, 255)
local onAccent = gui:GetAttribute("SFOnAccent") or Color3.fromRGB(255, 255, 255)
local muted = gui:GetAttribute("SFMuted") or Color3.fromRGB(152, 162, 179)
local border = gui:GetAttribute("SFBorder") or Color3.fromRGB(44, 52, 64)
local bold = gui:GetAttribute("SFStyle") == "bold"
local toast = root:FindFirstChild("Toast")
local toastLabel = toast and toast:FindFirstChild("Message")
local toastToken = 0
local closing = false
local previousSelection = nil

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
            pcall(function() GuiService.SelectedObject = previousSelection end)
        end)
    else
        gui.Enabled = false
        closing = false
        pcall(function() GuiService.SelectedObject = previousSelection end)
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
        if not object:GetAttribute("SFDisabled") then
            object.MouseEnter:Connect(function()
                local target = object:GetAttribute("SFHoverColor") or hover
                tween(object, { BackgroundColor3 = target }, 0.12)
                tween(scale, { Scale = bold and 1.035 or 1.025 }, 0.12)
            end)
            object.MouseLeave:Connect(function()
                local target = object:GetAttribute("SFBaseColor") or base
                tween(object, { BackgroundColor3 = target }, 0.14)
                tween(scale, { Scale = 1 }, 0.14)
            end)
            object.MouseButton1Down:Connect(function()
                tween(scale, { Scale = 0.975 }, 0.08)
            end)
            object.MouseButton1Up:Connect(function()
                tween(scale, { Scale = bold and 1.035 or 1.025 }, 0.1)
            end)
        end
    end
end

local function wireSelection()
    local pool = {}
    for _, button in ipairs(buttons) do
        if button.Selectable and button.Visible then table.insert(pool, button) end
    end
    if #pool == 0 then return end
    for index, object in ipairs(pool) do
        pcall(function()
            object.NextSelectionDown = pool[index + 1] or pool[1]
            object.NextSelectionUp = pool[index - 1] or pool[#pool]
            object.NextSelectionLeft = pool[index - 1] or pool[#pool]
            object.NextSelectionRight = pool[index + 1] or pool[1]
        end)
    end
end
wireSelection()

local tabBar = panel and panel:FindFirstChild("TabBar")
local activeTab = 1
local tabButtons = {}
local function applyTab(tabLabel)
    if not tabBar then return end
    for _, tab in ipairs(tabButtons) do
        local on = tab:GetAttribute("SFTab") == tabLabel
        local rest = tab:GetAttribute("SFTabRest") or border
        local hoverColor = tab:GetAttribute("SFTabHover") or rest
        local color = on and accent or rest
        tab.BackgroundColor3 = color
        tab.TextColor3 = on and onAccent or muted
        tab:SetAttribute("SFBaseColor", color)
        tab:SetAttribute("SFHoverColor", on and accent or hoverColor)
    end
    for _, object in ipairs(root:GetDescendants()) do
        if object.Parent ~= tabBar and object:GetAttribute("SFTab") ~= nil then
            local visible = object:GetAttribute("SFTab") == tabLabel
            object.Visible = visible
            for _, child in ipairs(object:GetDescendants()) do
                if child:IsA("GuiButton") then child.Selectable = visible and not child:GetAttribute("SFDisabled") end
            end
            if visible then
                local scale = object:FindFirstChildOfClass("UIScale")
                if not scale then
                    scale = Instance.new("UIScale")
                    scale.Parent = object
                end
                scale.Scale = 0.97
                tween(scale, { Scale = 1 }, 0.16)
            end
        end
    end
    wireSelection()
    local selected = GuiService.SelectedObject
    if selected and selected:IsA("GuiButton") and not selected.Selectable then
        GuiService.SelectedObject = tabButtons[activeTab]
    end
end
if tabBar then
    for _, tab in ipairs(tabBar:GetChildren()) do
        if tab:IsA("GuiButton") then table.insert(tabButtons, tab) end
    end
    table.sort(tabButtons, function(a, b) return a.LayoutOrder < b.LayoutOrder end)
    for _, tab in ipairs(tabButtons) do
        tab.Activated:Connect(function()
            local tabLabel = tab:GetAttribute("SFTab")
            if tabLabel then
                activeTab = tab.LayoutOrder
                applyTab(tabLabel)
            end
        end)
    end
    applyTab(CONFIG.tabs[1])
    UserInputService.InputBegan:Connect(function(input, processed)
        if processed or #tabButtons < 2 or not gui.Enabled then return end
        local step = 0
        if input.KeyCode == Enum.KeyCode.Q or input.KeyCode == Enum.KeyCode.ButtonL1 then step = -1
        elseif input.KeyCode == Enum.KeyCode.E or input.KeyCode == Enum.KeyCode.ButtonR1 then step = 1 end
        if step == 0 then return end
        activeTab = ((activeTab - 1 + step) % #tabButtons) + 1
        applyTab(tabButtons[activeTab]:GetAttribute("SFTab"))
    end)
end

if not tabBar then
    local entrance = 0
    for _, object in ipairs(root:GetDescendants()) do
        if object:GetAttribute("SFItemRow") then
            local scale = object:FindFirstChildOfClass("UIScale")
            if scale then
                scale.Scale = 0.97
                local at = 0.06 + entrance
                task.delay(at, function()
                    if object.Parent then tween(scale, { Scale = 1 }, 0.2) end
                end)
                entrance += 0.035
            end
        end
    end
end

for _, object in ipairs(buttons) do
    local control = object:GetAttribute("SFControl")
    if object:GetAttribute("SFDisabled") then
        -- Disabled controls keep their authored palette and receive no input.
    elseif control == "toggle" then
        local on = object:GetAttribute("SFOn") == true
        local knob = object:FindFirstChild("Knob")
        local row = object.Parent
        local value = row and row:FindFirstChild("Value")
        local function paint()
            object.BackgroundColor3 = on and accent or border
            object:SetAttribute("SFBaseColor", object.BackgroundColor3)
            object:SetAttribute("SFHoverColor", on and accent or border)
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
        local function setRelative(relative)
            relative = math.clamp(relative, 0, 1)
            object:SetAttribute("SFValue", relative)
            if fill then fill.Size = UDim2.fromScale(relative, 1) end
            if knob then knob.Position = UDim2.new(relative, (0.5 - relative) * 18, 0.5, 0) end
            if value then value.Text = tostring(math.floor(relative * 100)) .. "%" end
            print("[StudioForge UI] slider", object:GetAttribute("SFItem"), math.floor(relative * 100))
        end
        local function setValue(x)
            setRelative((x - object.AbsolutePosition.X) / math.max(1, object.AbsoluteSize.X))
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
        -- A gamepad adjusts the slider with the D-pad while it is selected; A activates buttons.
        UserInputService.InputBegan:Connect(function(input, processed)
            if processed or GuiService.SelectedObject ~= object then return end
            local step = 0
            if input.KeyCode == Enum.KeyCode.DPadLeft then step = -0.05
            elseif input.KeyCode == Enum.KeyCode.DPadRight then step = 0.05 end
            if step ~= 0 then setRelative((object:GetAttribute("SFValue") or 0) + step) end
        end)
    end
    local action = object:GetAttribute("SFAction")
    if action then
        object.Activated:Connect(function()
            if object:GetAttribute("SFDisabled") or object:GetAttribute("SFBusy") then return end
            object:SetAttribute("SFBusy", true)
            task.delay(0.35, function()
                if object.Parent then object:SetAttribute("SFBusy", false) end
            end)
            local press = object:FindFirstChildOfClass("UIScale")
            if press then
                tween(press, { Scale = 0.97 }, 0.06)
                task.delay(0.08, function()
                    if object.Parent then tween(press, { Scale = 1 }, 0.12) end
                end)
            end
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

if gui:GetAttribute("SFKind") ~= "hud" and #buttons > 0 and UserInputService.GamepadEnabled then
    previousSelection = GuiService.SelectedObject
    local initial = nil
    for _, object in ipairs(buttons) do
        if object:GetAttribute("SFAction") and not object:GetAttribute("SFClose") and object.Selectable then
            initial = object
            break
        end
    end
    initial = initial or tabButtons[activeTab]
    if not initial then
        for _, object in ipairs(buttons) do
            if object.Selectable then initial = object; break end
        end
    end
    if initial then GuiService.SelectedObject = initial end
end

if panel then
    local scale = panel:FindFirstChildOfClass("UIScale")
    if scale then
        scale.Scale = 0.96
        tween(scale, { Scale = 1 }, bold and 0.26 or 0.22)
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
  const style = cleanStyle(options.style);
  const tabs = cleanTabs(options.tabs);
  const accent = cleanAccent(options.accent);
  const onAccent = accentInk(accent);
  const items = cleanItems(kind, options.items);
  const actions = cleanActions(kind, options.actions);
  const disabledActions = cleanDisabledActions(options.disabledActions);
  const screenName = safeScreenName(kind, title);
  // A title screen and a dialogue never use tabs; their content is a single focused composition.
  const useTabs = tabs.length > 0 && kind !== "menu" && kind !== "dialog" && kind !== "hud";
  const activeTabs = useTabs ? tabs : [];
  const tabbedItems = useTabs
    ? items.map((item) => {
        const match = item.tab ? tabs.find((label) => label.toLowerCase() === item.tab!.toLowerCase()) : undefined;
        return { ...item, tab: match ?? tabs[0] };
      })
    : items;

  const config = {
    kind,
    title,
    subtitle,
    message,
    theme,
    style,
    accent,
    onAccent,
    items: tabbedItems,
    actions,
    disabledActions,
    tabs: activeTabs,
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
    tabCount: activeTabs.length,
  };
}
