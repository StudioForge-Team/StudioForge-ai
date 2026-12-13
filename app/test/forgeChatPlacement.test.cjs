const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { FREE_DEFAULT } = require("../dist-electron/freeDefault.js");

test("Forge AI chat trains automatically and has no Settings card", () => {
  const root = path.join(__dirname, "..");
  const settings = fs.readFileSync(path.join(root, "src", "SettingsPanel.tsx"), "utf8");
  const training = fs.readFileSync(path.join(root, "electron", "forgeChatTraining.ts"), "utf8");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");

  assert.doesNotMatch(settings, /ForgeChatCard|Forge AI chat/);
  assert.match(training, /export function startForgeChatAutoImport/);
  assert.match(training, /downloadsDir\(\)/);
  assert.doesNotMatch(main, /startForgeChatAutoImport\(\)/);
});

test("the fresh-install model is Forge AI", () => {
  assert.equal(FREE_DEFAULT.providerId, "forge");
  assert.equal(FREE_DEFAULT.model, "forge-ai-v1.0");
  assert.equal(FREE_DEFAULT.modelContext, 16_384);
});
