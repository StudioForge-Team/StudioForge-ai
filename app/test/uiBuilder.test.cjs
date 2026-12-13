const test = require("node:test");
const assert = require("node:assert/strict");

const { buildUiCode } = require("../dist-electron/uiBuilder");

test("a menu is a real title screen with a scrim, hero mark and primary action", () => {
  const result = buildUiCode({
    kind: "menu",
    title: "Skyfall",
    subtitle: "Pick a mode",
    message: "Jump into a run.",
    actions: ["Play", "Settings", "Credits"],
  });

  assert.equal(result.kind, "menu");
  assert.equal(result.screenName, "Skyfall");
  assert.match(result.code, /localScript.Name = "UIBehaviour"/, "the UI child script should use a neutral name");
  assert.doesNotMatch(result.code, /StudioForgeBehaviour/);
  assert.match(result.code, /local function buildMenu\(screen\)/, "the menu layout is missing");
  assert.match(result.code, /elseif CONFIG\.kind == "menu" then\s+buildMenu\(screen\)/, "menu is not dispatched");
  assert.match(result.code, /Name = "Backdrop"/, "a menu needs a backdrop");
  assert.match(result.code, /NumberSequenceKeypoint\.new\(0, 0\.2\)/, "the backdrop gradient is missing");
  assert.match(result.code, /closeWords\[string\.lower\(action\)\]/, "menu actions are not marked as closable");
  assert.doesNotMatch(result.code, /__CONFIG__|__SCRIPT__/, "a template placeholder leaked into the generated code");
});

test("interaction polish is wired: focus rings, selection restore, busy actions and gamepad sliders", () => {
  const { code } = buildUiCode({ kind: "settings", title: "Options" });

  assert.match(code, /SelectionImageObject = focusRing/, "buttons have no gamepad focus ring");
  assert.match(code, /GuiService\.SelectedObject = initial/, "the primary action is not selected on open");
  assert.match(code, /pcall\(function\(\) GuiService\.SelectedObject = previousSelection end\)/, "selection is not restored on close");
  assert.match(code, /SFBusy/, "buttons can double-submit");
  assert.match(code, /Enum\.KeyCode\.DPadLeft/, "a gamepad cannot adjust a slider");
  assert.match(code, /Enum\.KeyCode\.DPadRight/, "a gamepad cannot adjust a slider");
  assert.match(code, /UserInputService\.GamepadEnabled/, "selection is stolen from touch and mouse players");
});

test("settings supply working toggles and sliders instead of static rows", () => {
  const { code } = buildUiCode({
    kind: "settings",
    title: "Options",
    items: [
      { label: "Music", detail: "Soundtrack", value: "On", control: "toggle" },
      { label: "Sensitivity", detail: "Camera", value: "65%", control: "slider" },
    ],
  });

  assert.match(code, /control = "toggle"/, "the toggle control is missing from the config");
  assert.match(code, /control = "slider"/, "the slider control is missing from the config");
  assert.match(code, /Name = "Toggle"/, "the toggle instance is missing");
  assert.match(code, /Name = "Slider"/, "the slider instance is missing");
  assert.match(code, /Name = "Knob"/, "controls have no knob");
});

test("unavailable actions use a real disabled variant and leave the focus graph", () => {
  const { code } = buildUiCode({
    kind: "shop",
    title: "Armory",
    items: [{ label: "Blade", detail: "Epic", value: "900", disabled: true, disabledReason: "Not enough" }],
    actions: ["Claim", "Close"],
    disabledActions: ["Claim"],
  });

  assert.match(code, /disabled = true/, "the item's disabled state did not reach the config");
  assert.match(code, /disabledReason = "Not enough"/, "the disabled reason did not reach the config");
  assert.match(code, /disabledActions = \{"Claim"\}/, "the disabled action did not reach the config");
  assert.match(code, /local function markDisabled/, "there is no disabled variant helper");
  assert.match(code, /button.Selectable = false/, "disabled controls remain selectable");
  assert.ok(code.includes('child.Selectable = visible and not child:GetAttribute(\\"SFDisabled\\")'), "tab switching makes disabled controls focusable");
  assert.ok(code.includes('object:GetAttribute(\\"SFDisabled\\") or object:GetAttribute(\\"SFBusy\\")'), "disabled actions can still fire");
  assert.match(code, /SFDisabledGlyph/, "the disabled variant has no glyph ink");
});

test("shop, inventory and leaderboard get their richer states", () => {
  const shop = buildUiCode({
    kind: "shop",
    title: "Crates",
    items: [{ label: "Starter Pack", detail: "A reliable first upgrade", value: "250" }],
  }).code;
  assert.match(shop, /label\(row, "Price"/, "shop rows do not show a dedicated price");
  assert.match(shop, /"◈ " \.\. item\.value/, "the shop price has no currency mark");
  assert.match(shop, /textButton\(row, "Action", "Buy"/, "shop rows have no buy button");

  const inventory = buildUiCode({
    kind: "inventory",
    title: "Gear",
    items: [{ label: "Iron Sword", detail: "Rare · +12 damage", value: "Equipped" }],
  }).code;
  assert.match(inventory, /local function rarityOf\(detail\)/, "inventory rarity parsing is missing");
  assert.match(inventory, /Name = "EquippedBadge"/, "equipped items have no badge");
  assert.match(inventory, /outline\.Color = ACCENT/, "equipped items have no accent border");

  const board = buildUiCode({
    kind: "leaderboard",
    title: "Top players",
    items: [{ label: "Nova", detail: "Level 42", value: "12,480" }],
  }).code;
  assert.match(board, /local RANK_MEDALS/, "leaderboard medals are missing");
  assert.match(board, /local medal = RANK_MEDALS\[order\]/, "ranks do not use medal colours");
});

test("content is capped, escaped and never leaves a template token", () => {
  const result = buildUiCode({
    kind: "panel",
    title: 'He said "hi"',
    message: "Line one\nLine two",
    items: Array.from({ length: 20 }, (_, index) => ({ label: `Item ${index}` })),
    actions: ["One", "Two", "Three", "Four", "Five", "Six"],
  });

  assert.equal(result.itemCount, 12, "the item cap changed");
  assert.equal(result.actionCount, 4, "the action cap changed");
  assert.match(result.code, /\\"hi\\"/, "quotes in content were not escaped");
  assert.match(result.code, /Line one Line two/, "message whitespace was not normalised");
  assert.doesNotMatch(result.code, /Item 19/, "items beyond the cap leaked into the screen");
  assert.doesNotMatch(result.code, /__CONFIG__|__SCRIPT__/, "a template placeholder leaked into the generated code");
});

test("bold art direction and category tabs give screens a game-front-end structure", () => {
  const result = buildUiCode({
    kind: "shop",
    title: "Armory",
    style: "bold",
    tabs: ["Featured", "Weapons", "weapons", "Cosmetics"],
    items: [
      { label: "Blade", detail: "Epic", value: "500", icon: "⚔", rarity: "epic", progress: 72, tab: "weapons" },
      { label: "Hat", detail: "Rare", value: "120", tab: "Cosmetics" },
      { label: "Starter", detail: "Common", value: "0" },
    ],
  });

  assert.equal(result.tabCount, 3, "duplicate tab labels should collapse");
  assert.match(result.code, /style = "bold"/, "the bold style did not reach the screen config");
  assert.match(result.code, /local BOLD = CONFIG\.style == "bold"/, "the screen does not react to its style");
  assert.match(result.code, /Name = "TabBar"/, "a tabbed screen has no category bar");
  assert.match(result.code, /applyTab\(CONFIG\.tabs\[1\]\)/, "the first category is not applied on open");
  assert.match(result.code, /icon = "⚔"/, "item icons did not reach the config");
  assert.match(result.code, /rarity = "epic"/, "explicit rarity did not reach the config");
  assert.match(result.code, /progress = 72/, "item progress did not reach the config");
  assert.match(result.code, /tab = "Weapons"/, "item tabs are not matched case-insensitively");
  assert.match(result.code, /tab = "Cosmetics"/, "item tabs are not preserved");
  assert.match(result.code, /tab = "Featured"/, "untagged items do not fall back to the first tab");
  assert.match(result.code, /addProgress\(row, item, 64, 104, 74\)/, "shop progress meters are missing");
  assert.match(result.code, /itemGlyph\(item\)/, "items do not use their icon glyph");
  assert.match(result.code, /Name = "PanelShadow"/, "the modal has no depth under it");
  assert.match(result.code, /fill:SetAttribute\("SFBarTarget", target\)/, "progress meters do not animate");
});

test("tab labels are bounded and title screens stay single-composition", () => {
  const capped = buildUiCode({
    kind: "panel",
    title: "Codex",
    tabs: ["A", "a", "B", "C", "D", "E", "F"],
  });
  assert.equal(capped.tabCount, 5, "the tab cap or dedupe changed");

  const menu = buildUiCode({ kind: "menu", title: "Skyfall", tabs: ["Modes", "Options"] });
  assert.equal(menu.tabCount, 0, "a title screen should not grow a category bar");
  const dialog = buildUiCode({ kind: "dialog", title: "Guide", message: "Hello", tabs: ["More"] });
  assert.equal(dialog.tabCount, 0, "a dialogue should not grow a category bar");
});

test("a blank title is rejected before anything is inserted", () => {
  assert.throws(() => buildUiCode({ kind: "panel", title: "   " }), /title/i);
});
