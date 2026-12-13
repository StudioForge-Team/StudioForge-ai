const assert = require("node:assert/strict");
const test = require("node:test");

const { extractTextToolCalls } = require("../dist-electron/toolCallText.js");

test("an XML-style printed tool call is recovered and removed from the reply", () => {
  const text = [
    "Let me inspect the spawn location.",
    '<invoke name="inspect_instance">',
    '<parameter name="path">Workspace.SpawnLocation</parameter>',
    "</invoke>",
    "</function>",
    "Then I will answer.",
  ].join("\n");
  const result = extractTextToolCalls(text, new Set(["inspect_instance"]));
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].name, "inspect_instance");
  assert.deepEqual(JSON.parse(result.calls[0].arguments), { path: "Workspace.SpawnLocation" });
  assert.equal(result.cleaned.includes("<invoke"), false);
  assert.equal(result.cleaned.includes("</function>"), false);
  assert.match(result.cleaned, /Let me inspect/);
  assert.match(result.cleaned, /Then I will answer/);
});

test("a fenced JSON tool call from the local model is recovered", () => {
  const text = '```json\n{"name":"get_studio_state","arguments":{}}\n```';
  const result = extractTextToolCalls(text, new Set(["get_studio_state"]));
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].name, "get_studio_state");
  assert.deepEqual(JSON.parse(result.calls[0].arguments), {});
  assert.equal(result.cleaned.includes("get_studio_state"), false);
});

test("orphaned protocol tags are removed even when no call is valid", () => {
  const result = extractTextToolCalls(
    "The tool output is gone.\n</function>\n</tool_call>",
    new Set(["inspect_instance"]),
  );
  assert.equal(result.calls.length, 0);
  assert.equal(result.cleaned, "The tool output is gone.");
});
