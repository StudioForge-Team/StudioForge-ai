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

test("a level the model does not publish moves to the strongest published level, while published levels and mapped Max stay", () => {
  const reasoning = { supported: true, efforts: ["none", "high"] };
  assert.deepEqual(resolveThinkingLevel({ thinking: "none", modelReasoning: reasoning }), { thinking: "none", changed: false });
  assert.deepEqual(resolveThinkingLevel({ thinking: "high", modelReasoning: reasoning }), { thinking: "high", changed: false });
  assert.deepEqual(resolveThinkingLevel({ thinking: "max", modelReasoning: reasoning }), { thinking: "max", changed: false });
  for (const thinking of ["auto", "minimal", "low", "medium", "xhigh"]) {
    assert.deepEqual(
      resolveThinkingLevel({ thinking, modelReasoning: reasoning }),
      { thinking: "high", changed: true },
      `${thinking} moves to High so the control and request agree`,
    );
  }
  const normalized = { supported: true, efforts: ["none", "high", "max"], maxIsMapped: true };
  assert.deepEqual(resolveThinkingLevel({ thinking: "max", modelReasoning: normalized }), { thinking: "max", changed: false });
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
