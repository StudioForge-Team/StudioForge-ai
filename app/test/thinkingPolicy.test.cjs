const test = require("node:test");
const assert = require("node:assert/strict");

const { resolveThinkingLevel } = require("../dist-electron/thinkingPolicy.js");

test("an empty thinking setting starts at the model's strongest published level", () => {
  const resolved = resolveThinkingLevel({
    modelReasoning: { supported: true, efforts: ["none", "medium", "high"] },
  });
  assert.equal(resolved.thinking, "high");
  assert.equal(resolved.changed, true);
});

test("a saved lower level is kept when the model still publishes it", () => {
  const resolved = resolveThinkingLevel({
    thinking: "medium",
    modelReasoning: { supported: true, efforts: ["none", "medium", "high"] },
  });
  assert.equal(resolved.thinking, "medium");
  assert.equal(resolved.changed, false);
});

test("an unknown level is replaced by the strongest published level", () => {
  const resolved = resolveThinkingLevel({
    thinking: "turbo",
    modelReasoning: { supported: true, efforts: ["none", "medium", "high"] },
  });
  assert.equal(resolved.thinking, "high");
  assert.equal(resolved.changed, true);
});

test("every Forge AI level is kept, including one the provider does not publish", () => {
  for (const thinking of ["auto", "none", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    assert.deepEqual(
      resolveThinkingLevel({
        thinking,
        modelReasoning: { supported: true, efforts: ["none", "medium", "high"] },
      }),
      { thinking, changed: false },
      `${thinking} stays selected`,
    );
  }
});

test("a no-level model keeps an explicit level, uses automatic when empty, and an unsupported model keeps its value", () => {
  assert.deepEqual(
    resolveThinkingLevel({ thinking: "medium", modelReasoning: { supported: true } }),
    { thinking: "medium", changed: false },
  );
  assert.deepEqual(
    resolveThinkingLevel({ modelReasoning: { supported: true } }),
    { thinking: "auto", changed: true },
  );
  assert.deepEqual(
    resolveThinkingLevel({ thinking: "medium", modelReasoning: { supported: false } }),
    { thinking: "medium", changed: false },
  );
});
