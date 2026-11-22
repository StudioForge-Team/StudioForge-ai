import { test } from "node:test";
import assert from "node:assert/strict";
import { UI_PLAYBOOK, UI_WORKFLOW, UI_EXAMPLE, looksLikeUiTask, uiForTurn, uiPromptBlock } from "../dist-electron/uiPlaybook.js";

test("UI requests are recognised from player-facing words", () => {
  for (const text of [
    "make the shop menu nicer",
    "the health bar overlaps the minimap",
    "add a settings panel with a mute button",
    "TextLabel clips on iPhone",
    "the UI looks tiny on 4K",
    "make it responsive for mobile",
  ]) {
    assert.equal(looksLikeUiTask([text]), true, text);
  }
});

test("gameplay and backend requests do not trigger the UI playbook", () => {
  for (const text of [
    "the sword deals too much damage",
    "DataStore saving fails on second join",
    "fix the frame rate in the city",
    "make the car drive faster",
    "",
  ]) {
    assert.equal(looksLikeUiTask([text]), false, text);
  }
});

test("a short follow-up stays in UI mode when an earlier turn was UI", () => {
  assert.equal(looksLikeUiTask(["make it darker"]), false);
  assert.equal(looksLikeUiTask(["redesign the inventory screen", "make it darker"]), true);
  assert.equal(looksLikeUiTask([null, 5, "add a popup"]), true);
});

test("the playbook follows the turn, not the whole chat", () => {
  // A UI turn gets it.
  assert.equal(uiForTurn(["redesign the inventory screen"]), true);
  // A short continuation of UI work keeps it.
  assert.equal(uiForTurn(["redesign the inventory screen", "make it darker"]), true);
  // An unrelated later request does not pay for it.
  assert.equal(uiForTurn(["redesign the inventory screen", "the sword deals too much damage"]), false);
  // A brand-new UI request in an old chat still gets it.
  assert.equal(uiForTurn(["fix datastore saving", "the health bar is too small"]), true);
});

test("the block is only built for UI turns", () => {
  assert.equal(uiPromptBlock(false), "");
  const block = uiPromptBlock(true);
  assert.ok(block.includes(UI_PLAYBOOK));
  assert.ok(block.includes(UI_WORKFLOW));
  assert.ok(block.includes(UI_EXAMPLE));
});

test("the playbook states the constraints a good Roblox interface needs", () => {
  for (const required of [
    "ScreenInsets",
    "DeviceSafeInsets",
    "AutomaticSize",
    "UIListLayout",
    "AutomaticCanvasSize",
    "UIScale",
    "TextTruncate",
    "AnchorPoint",
    "44x44",
    "4.5:1",
    "empty state",
  ]) {
    assert.ok(UI_PLAYBOOK.includes(required), required);
  }
});

test("the UI block stays inside a sane context budget", () => {
  // UI turns are common, so the guidance must not crowd out the scripts it is meant for.
  assert.ok(uiPromptBlock(true).length < 8000, `${uiPromptBlock(true).length} characters`);
});
