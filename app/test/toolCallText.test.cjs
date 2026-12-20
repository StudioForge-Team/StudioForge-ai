const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { appendToolSchemas, extractTextToolCalls, localToolInstructions, toLocalChatMessages, toolSchemaSection } = require("../dist-electron/toolCallText.js");
const { buildChatRequestBody } = require("../dist-electron/chatRequest.js");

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

test("tool schemas travel once with native tools and move into the prompt only for text fallback", () => {
  const tools = [{
    type: "function",
    function: {
      name: "get_studio_state",
      description: "Inspect the place",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    },
  }];
  const compact = localToolInstructions(tools, false);
  assert.match(compact, /studioforge_tool_calls/);
  assert.match(compact, /get_studio_state\(path\*:string\)/, "the compact list keeps tool names, required keys and types");
  assert.doesNotMatch(compact, /Available tools and schemas/);
  const full = localToolInstructions(tools);
  assert.match(full, /Available tools and schemas:[\s\S]*get_studio_state/);
  assert.ok(full.includes("\"parameters\"") && !compact.includes("\"parameters\""), "the JSON schema list is removed from the normal prompt");
  assert.ok(full.length > compact.length, "the full schema block is larger than the compact list");
  assert.match(toolSchemaSection(tools), /get_studio_state/);

  const base = [{ role: "system", content: "Base prompt." }, { role: "user", content: "Inspect." }];
  const fallback = appendToolSchemas(base, tools);
  assert.match(fallback[0].content, /Base prompt\.[\s\S]*Available tools and schemas:[\s\S]*get_studio_state/);
  assert.equal(fallback[1].content, "Inspect.");
  assert.equal(base[0].content, "Base prompt.", "the base prompt is not mutated");
  assert.equal(appendToolSchemas(base, []), base, "no tools means no schema block");

  // A provider that rejects optional fields gets a retry without tools; the schemas move into
  // the system message and the old tool history is flattened for plain chat messages.
  const convo = [
    { role: "system", content: compact },
    { role: "user", content: "Inspect the place." },
    { role: "assistant", content: "", tool_calls: [{ id: "call1", type: "function", function: { name: "get_studio_state", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "call1", content: "SpawnLocation found." },
  ];
  const first = JSON.parse(buildChatRequestBody({ model: "m", messages: convo, stream: true, toolDefs: tools }));
  assert.equal(first.tools.length, 1);
  assert.doesNotMatch(first.messages[0].content, /Available tools and schemas/);
  const retryMessages = appendToolSchemas(toLocalChatMessages(convo), tools);
  const retry = JSON.parse(buildChatRequestBody({ model: "m", messages: retryMessages, stream: true, includeReasoning: false }));
  assert.equal("tools" in retry, false);
  assert.match(retry.messages[0].content, /Available tools and schemas:[\s\S]*get_studio_state/);
  assert.match(JSON.stringify(retry.messages), /get_studio_state/);
  assert.equal(retry.messages[0].content.split("Available tools and schemas").length - 1, 1, "schemas appear once");

  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  assert.match(main, /localToolInstructions\(defs, false\)/, "native requests keep schemas out of the system prompt");
  assert.match(main, /appendToolSchemas\(toLocalChatMessages\((?:convo|requestConvo)\), toolDefs \?\? \[\]\)/, "text fallback puts schemas back");
});
