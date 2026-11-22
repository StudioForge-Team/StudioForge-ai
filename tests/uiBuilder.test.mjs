import { test } from "node:test";
import assert from "node:assert/strict";
import { UI_KINDS, buildUiCode } from "../dist-electron/uiBuilder.js";

test("builds a real StarterGui with a LocalScript instead of a code snippet", () => {
  const built = buildUiCode({
    kind: "shop",
    title: "Void Market",
    subtitle: "Spend coins on upgrades",
    accent: "#ff8844",
    items: [
      { label: "Starter Pack", detail: "A reliable first upgrade", value: "250" },
      { label: "Speed Boost", detail: "Move faster for ten minutes", value: "500" },
    ],
    actions: ["Close"],
  });
  assert.equal(built.kind, "shop");
  assert.equal(built.itemCount, 2);
  assert.equal(built.actionCount, 1);
  assert.match(built.code, /Instance\.new\("ScreenGui"\)/);
  assert.match(built.code, /screen\.Parent = StarterGui/);
  assert.match(built.code, /Instance\.new\("LocalScript"\)/);
  assert.match(built.code, /StudioForgeBehaviour/);
  assert.match(built.code, /Void Market/);
  assert.match(built.code, /Starter Pack/);
  assert.match(built.code, /NextSelectionDown/);
  assert.match(built.code, /UISizeConstraint/);
  assert.match(built.code, /CoreUISafeInsets/);
  assert.doesNotMatch(built.code, /__CONFIG__|__SCRIPT__/);
});

test("every supported kind produces a complete screen", () => {
  for (const kind of UI_KINDS) {
    const built = buildUiCode({ kind, title: `Test ${kind}` });
    assert.equal(built.kind, kind);
    assert.match(built.code, /ScreenGui/);
    assert.match(built.code, /StarterGui/);
    assert.ok(built.itemCount >= 0);
  }
});

test("settings default to working toggles and sliders", () => {
  const built = buildUiCode({ kind: "settings", title: "Settings" });
  assert.match(built.code, /SFControl/);
  assert.match(built.code, /"toggle"/);
  assert.match(built.code, /"slider"/);
  assert.match(built.code, /Sensitivity/);
  assert.match(built.code, /InputChanged/);
});

test("dialogue gets a speaker, body and choices", () => {
  const built = buildUiCode({
    kind: "dialog",
    title: "Elder Mira",
    message: "The bridge is out. Take the mountain path.",
    actions: ["Accept quest", "Leave"],
  });
  assert.match(built.code, /SpeakerPill/);
  assert.match(built.code, /The bridge is out/);
  assert.match(built.code, /Accept quest/);
  assert.match(built.code, /SFChoice/);
});

test("unsafe text is escaped into a Lua string, not injected as code", () => {
  const built = buildUiCode({
    kind: "panel",
    title: 'Bad " ]]\n end os.exit() --',
    message: "line one\nline two \"quoted\" \\ slash",
  });
  assert.match(built.code, /end os\.exit/);
  assert.doesNotMatch(built.code, /Bad " \]\]\n end os\.exit/);
  assert.match(built.code, /\\n/);
  assert.match(built.code, /\\"/);
});

test("unknown kinds fall back to a panel and invalid colours use the default", () => {
  const built = buildUiCode({ kind: "not-a-kind", title: "Fallback", accent: "not-a-colour" });
  assert.equal(built.kind, "panel");
  assert.match(built.code, /kind = "panel"/);
  assert.match(built.code, /91, 140, 255/);
});

test("a blank title is rejected instead of producing an unnamed screen", () => {
  assert.throws(() => buildUiCode({ kind: "hud", title: "   " }), /needs a title/i);
});
