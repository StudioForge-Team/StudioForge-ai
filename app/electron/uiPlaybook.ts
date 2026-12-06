import { devicePassHint } from "./devicePass";

/**
 * Roblox UI guidance injected into the system prompt for interface work.
 * It is prompt knowledge, not generated code: the model applies it to the open place.
 */

/** What a strong Roblox interface is made of. Sent only on UI turns to protect the context budget. */
export const UI_PLAYBOOK = `Roblox UI playbook — apply this rather than improvising
Tokens first. One ModuleScript holds colors, spacing, radius, fonts and the type scale (e.g. ReplicatedStorage/UI/Theme). Screens read from it; never scatter Color3.fromRGB or magic offsets through scripts. A usable dark palette: bg #0E1116, surface #151A21, raised #1B222C, border #232A33, text #E6EAF0, muted #98A2B3, accent #5B8CFF, danger #F0616B, success #3FBF7F. Spacing 4/8/12/16/24/32, radius 6/10/14, type 12/14/16/20/28.

Structure
- ScreenGui: ResetOnSpawn = false for a persistent HUD, ZIndexBehavior = Sibling, DisplayOrder by layer (HUD 10, menus 20, modals 40).
- One full-size Root frame (Size UDim2.fromScale(1, 1)), then sections inside it. Position children with UIListLayout + UIPadding, not hand-placed offsets.
- Size structure with scale; use offsets only for hairlines, icons and minimum widths. A frame pinned by offsets breaks on a 360px phone and looks tiny on 4K.
- AnchorPoint is the pivot: centre with (0.5, 0.5) at Position (0.5, 0, 0.5, 0); a bottom bar uses (0, 1) at (0, 0, 1, 0).
- Cards: Frame (BackgroundColor3 surface, BorderSizePixel 0) + UICorner radius 10 + UIStroke 1px border. Do not add drop shadows unless the project already has them.
- Dense lists: UIListLayout with SortOrder = LayoutOrder and Padding = UDim.new(0, 8). Grids: UIGridLayout with an offset CellSize and AutomaticSize on the parent.
- Scrolling content: ScrollingFrame with AutomaticCanvasSize = Y, CanvasSize (0, 0) and a UIListLayout inside. A list taller than its frame that cannot scroll is a defect, not a style choice.

Text
- One font family, already used by the project. Body 14, secondary 12 muted, heading 20, title 28.
- TextWrapped for prose. TextTruncate = AtEnd only for single-line labels in tight rows (names, counts) — never truncate a value the player needs, such as a price or a timer.
- Avoid TextScaled for body copy; sizes jump between devices. TextScaled + UITextSizeConstraint is fine for one short headline.
- AutomaticSize = Y on labels holding variable text, so nothing clips.
- Body text needs at least 4.5:1 contrast against its surface. Muted is for hints, not for values.
- When a script must fit a frame to text, read TextLabel.TextBounds instead of guessing.

Devices and safe areas
- ScreenGui.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets (or TopbarSafeInsets to sit under the topbar) keeps content clear of notches; IgnoreGuiInset = true only for a full-bleed background.
- Check 360x640, 390x844, 768x1024, 1366x768 and 1920x1080, portrait and landscape when the game allows both.
- Compact (under ~600 wide): one column, stacked sections, icon-only tabs, touch targets at least 44x44. Wide: two columns, 280–320 wide sidebar.
- Everything interactive must work with touch, mouse and gamepad: use TextButton/ImageButton (not Frame + Activated), keep Selectable/NextSelectionUp/Down/Left/Right wired for gamepad, and turn AutoButtonColor off only when you draw your own hover/press states.

States and motion
- Every list needs empty, loading and error states. Every networked button needs a busy state that blocks a second submit.
- Tween with TweenService: 0.15–0.25s, Quint or Quart, EasingDirection.Out. Pop in with UIScale 0.96 → 1 instead of animating Size. Use CanvasGroup.GroupTransparency sparingly; each CanvasGroup renders its children to a texture.
- Put hover/press/disabled feedback in one helper so every button behaves the same.

Cost
- Hundreds of visible frames cost frame time: pool list rows, destroy hidden pages, prefer ImageLabel over stacked gradients, and keep layout math out of RenderStepped.
- Update the labels that changed instead of rebuilding the screen on every data change.

Check before calling a UI finished
Overlap, clipping, unexplained truncation, content under a notch or the topbar, unscaled on 4K, uneven padding between cards, misaligned baselines, tiny touch targets, hover-only affordances, an unscrollable list, a missing empty state, a busy button that can be double-submitted.`;

/** The order of work for a UI request, written against the Studio tools this app exposes. */
export const UI_WORKFLOW = `How to do Roblox UI work
1. Inspect before designing: search_game_tree for the ScreenGui/PlayerGui involved, inspect the frames that already exist, and read the script that builds them. Grep for a theme/tokens module. Preserve interactions that work and the project's existing look unless the user asks for a redesign.
2. Name the concrete defect or goal ("price label clips at 360px", "no empty state for an empty inventory"), then change the smallest set of properties or instances that fixes it.
3. Reuse the project's tokens. If none exist and you touch more than one screen, create the Theme ModuleScript once and read from it.
4. Build in the Edit datamodel with execute_luau: configure properties and constraints, then set Parent last. Change scripts with multi_edit, never a whole-file rewrite.
5. Verify with a device pass, not a glance: read the result back with inspect_instance/search_game_tree, then load_skill sf-device-pass and run it — set each emulated device through StudioDeviceSimulatorService, run the layout audit in the client, screen_capture the viewport and look at the capture, fix, then re-audit that size before moving to the next. Read get_console_output for UI errors as well. One screen size is not verification. Report the profiles you actually measured and captured and say plainly which device or capture you could not get.`;

/** The non-negotiables for a screen this app generates or edits. */
export const UI_QUALITY = `Quality bar for a finished screen
- Every label, price, score, item and action comes from the user's request or the game. A leftover sample such as "Starter Pack", "Nova" or a generic "Continue" is a placeholder, not a result.
- One primary action per screen. Secondary actions are quieter, and every label says exactly what happens; never write "OK" for a purchase or a destructive choice.
- A visible action that is genuinely unavailable uses the disabled variant with its own fill, border, text ink and glyph ink; it stays readable, keeps its 44x44 target, and is removed from gamepad focus. Never fake it with a dimmed, unreadable copy.
- Pick one art direction and keep it: clean for product-like or RPG interfaces, bold for playful, big-budget front-ends. Category tabs use 2–5 short labels, one unmistakable active state, and only the active page visible; keep the bar in the same place across related screens.
- Icons are recognition aids, not decoration: use a glyph only when it reads instantly, keep one icon language, and never let one collide with a price, badge or progress meter.
- Generated screens run through a headless layout matrix at 360x640, 1280x720 and 1920x1080; never call one visually verified when you have only read its code, and fix the first overlap, clip, unreadable value or double-submit you can prove.`;

/** Reference idioms for the model. Shape only: names and tokens come from the project. */
export const UI_EXAMPLE = `Reference shape (idioms, not a file to paste over the project's own UI):
\`\`\`lua
local Theme = require(ReplicatedStorage.UI.Theme)

-- Card: rounded, bordered, padded, height follows its contents.
local function card(parent, order)
	local frame = Instance.new("Frame")
	frame.BackgroundColor3 = Theme.Color.surface
	frame.BorderSizePixel = 0
	frame.Size = UDim2.new(1, 0, 0, 0)
	frame.AutomaticSize = Enum.AutomaticSize.Y
	frame.LayoutOrder = order

	local pad = Instance.new("UIPadding")
	pad.PaddingTop = UDim.new(0, Theme.Space.lg)
	pad.PaddingBottom = UDim.new(0, Theme.Space.lg)
	pad.PaddingLeft = UDim.new(0, Theme.Space.lg)
	pad.PaddingRight = UDim.new(0, Theme.Space.lg)
	pad.Parent = frame

	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, Theme.Radius.md)
	corner.Parent = frame

	local stroke = Instance.new("UIStroke")
	stroke.Color = Theme.Color.border
	stroke.Thickness = 1
	stroke.Parent = frame

	local list = Instance.new("UIListLayout")
	list.SortOrder = Enum.SortOrder.LayoutOrder
	list.Padding = UDim.new(0, Theme.Space.sm)
	list.Parent = frame

	local title = Instance.new("TextLabel")
	title.BackgroundTransparency = 1
	title.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	title.TextSize = 16
	title.TextColor3 = Theme.Color.text
	title.TextXAlignment = Enum.TextXAlignment.Left
	title.Text = "Title"
	title.Size = UDim2.new(1, 0, 0, 0)
	title.AutomaticSize = Enum.AutomaticSize.Y
	title.TextWrapped = true
	title.Parent = frame

	frame.Parent = parent
	return frame
end
\`\`\`

A phone/desktop breakpoint is a property change, not a second screen:
\`\`\`lua
local camera = workspace.CurrentCamera
local function applyLayout()
	local compact = camera.ViewportSize.X < 600
	sidebar.Visible = not compact
	content.Position = UDim2.fromOffset(compact and 0 or 320, 0)
	content.Size = UDim2.new(1, compact and 0 or -320, 1, 0)
end
camera:GetPropertyChangedSignal("ViewportSize"):Connect(applyLayout)
applyLayout()
\`\`\``;

/** Words that mean the request is about the interface rather than game logic. */
const UI_TERMS =
  /\b(ui|gui|hud|screengui|textlabel|textbutton|textbox|imagelabel|imagebutton|scrollingframe|canvasgroup|uiscale|uilistlayout|uigridlayout|uipadding|uicorner|uistroke|uigradient|uipagelayout|automatic ?size|anchor ?point|viewport|topbar|safe ?area)\b/i;

/** Design words that only make sense for a screen, so they count too. */
const DESIGN_TERMS =
  /\b(layout|menu|popup|modal|overlay|button|panel|card|sidebar|navbar|dialog|toast|badge|hud|shop|inventory|health ?bar|leaderboard|mobile|phone|tablet|portrait|landscape|responsive|notch|touch|typography|padding|spacing|alignment|align|dark mode|light mode|accessib\w*|tooltip|dropdown|tabs?)\b/i;

/**
 * True when the request is about building or fixing an interface.
 * Scans the recent user turns so a follow-up such as "make it darker" stays in UI mode.
 */
export function looksLikeUiTask(texts: Array<string | null | undefined>): boolean {
  for (const text of texts) {
    if (typeof text !== "string" || !text.trim()) continue;
    if (UI_TERMS.test(text) || DESIGN_TERMS.test(text)) return true;
  }
  return false;
}

/** A short instruction that continues the previous request instead of naming a new subject. */
const CONTINUATION = /^(make|also|now|and|then|change|tweak|fix|add|remove|move|rename|it|this|that|same|more|less|a bit|can you|instead)\b/i;

/**
 * Decides whether this turn needs the UI playbook. Only the newest message counts, except for a
 * short continuation ("make it darker"), which inherits UI mode from the turn before it.
 * This keeps an unrelated later request from paying for the playbook.
 */
export function uiForTurn(userTexts: Array<string | null | undefined>): boolean {
  const latest = userTexts[userTexts.length - 1];
  if (typeof latest !== "string") return false;
  if (looksLikeUiTask([latest])) return true;
  const isContinuation = latest.trim().length <= 60 && CONTINUATION.test(latest.trim());
  return isContinuation && looksLikeUiTask(userTexts.slice(-2, -1));
}

/** The system-prompt block for a UI turn. Empty for anything else, so other tasks stay cheap. */
export function uiPromptBlock(isUiTask: boolean): string {
  if (!isUiTask) return "";
  return `${UI_PLAYBOOK}\n\n${UI_WORKFLOW}\n\n${UI_QUALITY}\n\n${UI_EXAMPLE}\n\n${devicePassHint()}`;
}
