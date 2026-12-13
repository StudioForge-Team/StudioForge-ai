const test = require("node:test");
const assert = require("node:assert/strict");

const { CHAT_MODES, normalizeChatMode } = require("../dist-electron/modes.js");
const { buildGuidance, planModeGuidance, toolAllowedInMode } = require("../dist-electron/chatMode.js");
const { highestEffort, startingThinking } = require("../dist-electron/reasoning.js");

test("Build is the normal write mode and carries the stronger work contract", () => {
  assert.equal(normalizeChatMode("Supercharge"), "Build", "an old mode name falls back to Build");
  assert.equal(normalizeChatMode("Plan"), "Plan");
  assert.equal(normalizeChatMode("nonsense"), "Build");
  assert.equal(toolAllowedInMode("execute_luau", "Build"), true);
  assert.equal(toolAllowedInMode("execute_luau", "Plan"), false);
  assert.equal(planModeGuidance("Build"), "");
  assert.match(buildGuidance("Build"), /plan/i);
  assert.match(buildGuidance("Build"), /verify/i);
  assert.match(buildGuidance("Build"), /never repeat/i);
  assert.match(buildGuidance("Build"), /\[StudioForge review\]/i);
  assert.equal(buildGuidance("Plan"), "");
});

test("the strongest published effort is chosen in the shared order, not the last listed", () => {
  assert.equal(highestEffort({ supported: true, efforts: ["medium", "low"] }), "medium");
  assert.equal(highestEffort({ supported: true, efforts: ["low", "high", "medium"] }), "high");
  assert.equal(highestEffort({ supported: true, efforts: ["low", "medium"], maxIsMapped: true }), "medium");
  assert.equal(highestEffort({ supported: true, efforts: ["low", "max"], maxIsMapped: true }), "low");
  assert.equal(highestEffort({ supported: true }), undefined);
  assert.equal(highestEffort(undefined), undefined);
});

test("a model starts at its strongest level instead of a weaker fixed default", () => {
  assert.equal(startingThinking({ supported: true, efforts: ["low", "high"] }), "high");
  assert.equal(startingThinking({ supported: true, efforts: ["none", "medium", "high"] }), "high");
  assert.equal(startingThinking({ supported: true }), "auto");
  assert.equal(startingThinking({ supported: false }), "off");
  assert.equal(startingThinking(undefined), "off");
});

test("the mode names have one shared owner", () => {
  assert.deepEqual(CHAT_MODES.map((mode) => mode.id), ["Build", "Plan"]);
  assert.deepEqual(CHAT_MODES.map((mode) => mode.label), ["Build", "Plan"]);
});
