const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { FREE_DEFAULT } = require("../dist-electron/freeDefault.js");

test("Forge AI chat trains from finished chats only and has no Settings card", () => {
  const root = path.join(__dirname, "..");
  const settings = fs.readFileSync(path.join(root, "src", "SettingsPanel.tsx"), "utf8");
  const training = fs.readFileSync(path.join(root, "electron", "forgeChatTraining.ts"), "utf8");
  const corpus = fs.readFileSync(path.join(root, "electron", "forgeChatCorpus.ts"), "utf8");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");

  assert.doesNotMatch(settings, /ForgeChatCard|Forge AI chat/);
  assert.doesNotMatch(training, /startForgeChatAutoImport|importForgeChatFiles|autoImportForgeChatTraining|downloadsDir\(\)/);
  assert.doesNotMatch(corpus, /readForgeChatFile|cleanForgeChatSource/);
  assert.doesNotMatch(main, /startForgeChatAutoImport/);
});

test("the Trainer card shows the compact chat storage size and the harness mock includes it", () => {
  const root = path.join(__dirname, "..");
  const monitor = fs.readFileSync(path.join(root, "src", "TrainingMonitor.tsx"), "utf8");
  const harness = fs.readFileSync(path.join(root, "src", "harness.tsx"), "utf8");
  assert.match(monitor, /Compact local chat storage/);
  assert.match(monitor, /chat\?\.storageBytes/);
  assert.match(harness, /storageBytes:/);
});

test("the Trainer card has no uncopylocked games control and preload does not expose one", () => {
  const root = path.join(__dirname, "..");
  const monitor = fs.readFileSync(path.join(root, "src", "TrainingMonitor.tsx"), "utf8");
  const preload = fs.readFileSync(path.join(root, "electron", "preload.ts"), "utf8");
  const harness = fs.readFileSync(path.join(root, "src", "harness.tsx"), "utf8");
  assert.doesNotMatch(monitor, /Add uncopylocked games|uncopylocked|pickChat|gameReferences/);
  assert.doesNotMatch(preload, /forge:pickChat|pickChat:/);
  assert.doesNotMatch(harness, /pickChat:/);
});

test("the fresh-install model is Forge V1.0 on the local engine on this PC", () => {
  assert.equal(FREE_DEFAULT.providerId, "forge");
  assert.equal(FREE_DEFAULT.model, "forge-ai-v1.0");
  assert.equal(FREE_DEFAULT.modelName, "Forge V1.0");
  assert.equal(FREE_DEFAULT.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(FREE_DEFAULT.modelContext, 16_384);
  assert.equal(FREE_DEFAULT.modelVision, false);
  assert.equal(FREE_DEFAULT.thinking, "max");
});
