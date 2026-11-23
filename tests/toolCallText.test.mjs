import { test } from "node:test";
import assert from "node:assert/strict";
import { expandEnvelopeCalls, extractTextToolCalls, localToolInstructions, normalizeToolName, parseToolArguments, toLocalChatMessages } from "../dist-electron/toolCallText.js";

const names = new Set(["execute_luau", "script_read", "ask_user"]);

test("empty arguments are accepted only for tools that take none", () => {
  assert.equal(parseToolArguments("").ok, false);
  assert.equal(parseToolArguments("  \n").ok, false);
  assert.deepEqual(parseToolArguments("", true), { ok: true, args: {} });
  assert.deepEqual(parseToolArguments("  \n", true), { ok: true, args: {} });
});

test("tool arguments must be a complete JSON object", () => {
  assert.deepEqual(parseToolArguments('{}'), { ok: true, args: {} });
  assert.deepEqual(parseToolArguments('{"code":"return 1","datamodel_type":"Edit"}'), {
    ok: true, args: { code: "return 1", datamodel_type: "Edit" },
  });
  assert.deepEqual(parseToolArguments('```json\n{"code":"return 1"}\n```'), { ok: true, args: { code: "return 1" } });
  for (const input of ["", '{"code":', 'null', '[]', '42', '"text"', 'true']) {
    const result = parseToolArguments(input);
    assert.equal(result.ok, false, `${input} must be rejected`);
    assert.match(result.error, /not run/);
  }
});

test("normalizes only exact advertised names and known provider wrappers", () => {
  assert.equal(normalizeToolName("execute_luau", names), "execute_luau");
  assert.equal(normalizeToolName("functions.execute_luau", names), "execute_luau");
  assert.equal(normalizeToolName("execute_luau<|channel|>analysis", names), "execute_luau");
  assert.equal(normalizeToolName("functions.execute_luau<|channel|>analysis", names), "execute_luau");
  assert.equal(normalizeToolName("execute_luau_typo", names), null);
  assert.equal(normalizeToolName("other.execute_luau", names), null);
  assert.equal(normalizeToolName("functions.other.execute_luau", names), null);
});

test("recovers name immediately followed by JSON", () => {
  const text = 'execute_luau{"code":"local p = Instance.new(\\"Part\\")\\np.Parent = workspace","datamodel_type":"Edit"}';
  const { calls, cleaned } = extractTextToolCalls(text, names);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "execute_luau");
  const args = JSON.parse(calls[0].arguments);
  assert.match(args.code, /Instance\.new/);
  assert.equal(args.datamodel_type, "Edit");
  assert.equal(cleaned, "");
});

test("recovers parenthesis form and keeps surrounding prose", () => {
  const text = 'Adding a part now.\n\nexecute_luau({"code":"return 1 + 1","datamodel_type":"Edit"})';
  const { calls, cleaned } = extractTextToolCalls(text, names);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].arguments).code, "return 1 + 1");
  assert.equal(cleaned, "Adding a part now.");
});

test("recovers a fenced JSON wrapper", () => {
  const text = '```json\n{"name":"execute_luau","arguments":{"code":"print(\\"hi\\")","datamodel_type":"Edit"}}\n```';
  const { calls } = extractTextToolCalls(text, names);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "execute_luau");
  assert.equal(JSON.parse(calls[0].arguments).code, 'print("hi")');
});

test("recovers an OpenAI-shaped function object with string arguments", () => {
  const text = '{"type":"function","function":{"name":"script_read","arguments":"{\\"target_file\\":\\"game.ServerScriptService.GameServer\\"}"}}';
  const { calls } = extractTextToolCalls(text, names);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "script_read");
  assert.equal(JSON.parse(calls[0].arguments).target_file, "game.ServerScriptService.GameServer");
});

test("recovers only a known functions namespace and rejects unrelated prefixes", () => {
  const text = '{"tool_calls":[{"function":{"name":"functions.execute_luau","arguments":{"code":"return 2"}}}]}';
  const { calls } = extractTextToolCalls(text, names);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "execute_luau");
  const unrelated = '{"name":"other.execute_luau","arguments":{"code":"return 2"}}';
  assert.equal(extractTextToolCalls(unrelated, names).calls.length, 0);
});

test("recovers the channel form that providers reject as an unparseable header", () => {
  const text = 'Adding the part.<|channel|>commentary to=functions.execute_luau<|constrain|>json<|message|>{"code":"return 4","datamodel_type":"Edit"}<|call|>';
  const { calls, cleaned } = extractTextToolCalls(text, names);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "execute_luau");
  assert.equal(JSON.parse(calls[0].arguments).code, "return 4");
  assert.equal(cleaned, "Adding the part.commentary");
});

test("ignores tools that are not available and ordinary mentions", () => {
  assert.equal(extractTextToolCalls('execute_luau{"code":"x"}', new Set(["script_read"])).calls.length, 0);
  assert.equal(extractTextToolCalls("I used execute_luau earlier to move the part.", names).calls.length, 0);
  assert.equal(extractTextToolCalls("", names).calls.length, 0);
});

test("does not duplicate the same call found by both scanners", () => {
  const text = 'execute_luau{"code":"return 3"}';
  const { calls } = extractTextToolCalls(text, names);
  assert.equal(calls.length, 1);
});

test("local envelope recovers multiple tool calls without provider syntax", () => {
  const text = '{"studioforge_tool_calls":[{"name":"script_read","arguments":{"target_file":"game.ServerScriptService.Main"}},{"name":"execute_luau","arguments":{"code":"return 5","datamodel_type":"Edit"}}]}';
  const { calls, cleaned } = extractTextToolCalls(text, names);
  assert.deepEqual(calls.map((call) => call.name), ["script_read", "execute_luau"]);
  assert.equal(JSON.parse(calls[0].arguments).target_file, "game.ServerScriptService.Main");
  assert.equal(JSON.parse(calls[1].arguments).code, "return 5");
  assert.equal(cleaned, "");
});

test("a tool named after the envelope key is unwrapped into its real calls", () => {
  const raw = [{
    id: "call_env",
    type: "function",
    function: {
      name: "studioforge_tool_calls",
      arguments: JSON.stringify({
        studioforge_tool_calls: [
          { name: "script_read", arguments: { target_file: "game.ServerScriptService.Main" } },
          { name: "execute_luau", arguments: { code: "return 6", datamodel_type: "Edit" } },
        ],
      }),
    },
  }];
  const calls = expandEnvelopeCalls(raw);
  assert.deepEqual(calls.map((call) => call.function.name), ["script_read", "execute_luau"]);
  assert.equal(JSON.parse(calls[0].function.arguments).target_file, "game.ServerScriptService.Main");
  assert.equal(JSON.parse(calls[1].function.arguments).code, "return 6");
  assert.notEqual(calls[0].id, calls[1].id);
});

test("a normal unknown tool is not hidden by envelope unwrapping", () => {
  const raw = [{ id: "call_x", type: "function", function: { name: "not_a_tool", arguments: "{}" } }];
  assert.deepEqual(expandEnvelopeCalls(raw), raw);
});

test("local tool instructions include exact schemas and plain JSON format", () => {
  const instruction = localToolInstructions([{
    type: "function",
    function: { name: "script_read", description: "Read a script", parameters: { type: "object", properties: { target_file: { type: "string" } }, required: ["target_file"] } },
  }]);
  assert.match(instruction, /studioforge_tool_calls/);
  assert.match(instruction, /exact_tool_name/);
  assert.match(instruction, /script_read/);
  assert.match(instruction, /target_file/);
  assert.match(instruction, /prefer the native function-calling interface/);
  assert.match(instruction, /Never stop immediately after a tool call/);
  assert.match(instruction, /envelope, not a tool name/);
});

test("Step 5 reasoning is kept with plain tool results for the next request", () => {
  const history = [
    { role: "assistant", content: null, reasoning_content: "Use the low-effort plan", tool_calls: [{ id: "call_1", type: "function", function: { name: "script_read", arguments: '{"target_file":"game.ServerScriptService.Main"}' } }] },
    { role: "tool", tool_call_id: "call_1", content: "print('hello')" },
  ];
  const messages = toLocalChatMessages(history);
  assert.match(messages[0].content, /studioforge_tool_calls/);
  assert.equal(messages[0].reasoning_content, "Use the low-effort plan");
  assert.match(messages[1].content, /Local tool result: script_read/);
  assert.equal("tool_calls" in messages[0], false);
});

test("conversation history is converted to plain messages without native tool fields", () => {
  const history = [
    { role: "user", content: "Read this script." },
    { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "script_read", arguments: '{"target_file":"game.ServerScriptService.Main"}' } }] },
    { role: "tool", tool_call_id: "call_1", content: "print('hello')" },
  ];
  const messages = toLocalChatMessages(history);
  assert.equal(messages[1].role, "assistant");
  assert.equal("tool_calls" in messages[1], false);
  assert.match(messages[1].content, /studioforge_tool_calls/);
  assert.equal(messages[2].role, "user");
  assert.match(messages[2].content, /Local tool result: script_read/);
  assert.match(messages[2].content, /print\('hello'\)/);
  assert.match(messages[2].content, /Continue the user's original request/);
  assert.match(messages[2].content, /Do not stop after this tool result/);
  assert.equal("tool_call_id" in messages[2], false);
});
