import { test } from "node:test";
import assert from "node:assert/strict";
import { EmptyReplyError, readChatCompletion, readChatStream, requireVisibleReply, streamWithCompletionFallback } from "../dist-electron/chatStream.js";

const encode = new TextEncoder();
const event = (data) => `data: ${JSON.stringify(data)}\n\n`;
function stream(text, size = 7) {
  const bytes = encode.encode(text);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}

test("a stream that stops sending data is cut off instead of hanging", { timeout: 5000 }, async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encode.encode(event({ choices: [{ delta: { content: "One chunk" } }] })));
      // Deliberately never close: this is the provider that accepts the request and then stalls.
    },
  });
  await assert.rejects(readChatStream(body, () => {}, undefined, 80), /stopped sending data/i);
});

test("keepalive-only streams are abandoned when no reply progress arrives", async () => {
  let timer;
  const body = new ReadableStream({
    start(controller) {
      timer = setInterval(() => {
        try { controller.enqueue(encode.encode(": keepalive\n\n")); } catch { /* closed */ }
      }, 10);
    },
    cancel() { clearInterval(timer); },
  });
  await assert.rejects(
    readChatStream(body, () => {}, undefined, 5_000, 60),
    /kept the stream open.*without sending a reply/i,
  );
});

test("slow but real reply progress keeps the stream alive", async () => {
  let index = 0;
  const body = new ReadableStream({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, 12));
      if (index < 3) {
        controller.enqueue(encode.encode(event({ choices: [{ delta: { content: `part${index}` } }] })));
      } else if (index === 3) {
        controller.enqueue(encode.encode(event({ choices: [{ delta: {}, finish_reason: "stop" }] })));
      } else {
        controller.close();
      }
      index++;
    },
  });
  const result = await readChatStream(body, () => {}, undefined, 5_000, 30);
  assert.equal(result.text, "part0part1part2");
});

test("a finished stream cannot be held open by keepalives", { timeout: 5000 }, async () => {
  let timer;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encode.encode(event({ choices: [{ delta: { content: "Done" }, finish_reason: "stop" }] })));
      timer = setInterval(() => {
        try { controller.enqueue(encode.encode(": keepalive\n\n")); } catch { /* closed */ }
      }, 10);
    },
    cancel() { clearInterval(timer); },
  });
  const result = await readChatStream(body, () => {}, undefined, 5_000, 5_000, 50);
  assert.equal(result.text, "Done");
});

test("streams split UTF-8 content, reasoning and usage", async () => {
  const events = [];
  const data = event({ choices: [{ delta: { content: "Hello 🌟", reasoning_content: "Considering" }, finish_reason: null }] }) +
    event({ choices: [{ delta: {}, finish_reason: "stop" }] }) + event({ choices: [], usage: { total_tokens: 10 } }) + "data: [DONE]\n\n";
  const result = await readChatStream(stream(data, 3), (payload) => events.push(payload));
  assert.equal(result.text, "Hello 🌟");
  assert.equal(result.reasoning, "Considering");
  assert.deepEqual(result.toolCalls, []);
  assert.deepEqual(events.map((e) => e.type), ["delta", "reasoning", "usage"]);
});

test("assembles tool call fragments and accepts a finish reason without DONE", async () => {
  const data = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "execute_", arguments: '{"code":' } }] } }] }) +
    event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "luau", arguments: '"return 1"}' } }] }, finish_reason: "tool_calls" }] });
  const result = await readChatStream(stream(data), () => {});
  assert.deepEqual(result.toolCalls, [{ id: "call_1", type: "function", function: { name: "execute_luau", arguments: '{"code":"return 1"}' } }]);
});

test("abrupt EOF cannot execute even a complete-looking tool call", async () => {
  const data = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "execute_luau", arguments: '{}' } }] } }] });
  await assert.rejects(readChatStream(stream(data), () => {}), /ended before completion.*no pending tools/);
});

test("length and filtering finishes cannot execute pending tool calls", async () => {
  for (const finish_reason of ["length", "content_filter"]) {
    const data = event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "execute_luau", arguments: '{}' } }] }, finish_reason }] }) + 'data: [DONE]\n\n';
    await assert.rejects(readChatStream(stream(data), () => {}), new RegExp(`finish reason ${finish_reason}`));
  }
});

test("length and max-token finishes with no tool calls are usable partial replies", async () => {
  for (const finish_reason of ["length", "max_tokens"]) {
    const data = event({ choices: [{ delta: { content: "A partial but useful answer" }, finish_reason }] }) + 'data: [DONE]\n\n';
    const result = await readChatStream(stream(data), () => {});
    assert.equal(result.text, "A partial but useful answer");
    assert.equal(result.truncated, true);
    assert.deepEqual(result.toolCalls, []);
  }
});

test("a length completion with no tool calls is a usable partial reply", () => {
  for (const finish_reason of ["length", "max_tokens"]) {
    const payload = { choices: [{ finish_reason, message: { content: "A partial answer" } }] };
    const result = readChatCompletion(payload, () => {});
    assert.equal(result.text, "A partial answer");
    assert.equal(result.truncated, true);
    assert.deepEqual(result.toolCalls, []);
  }
});

test("embedded provider errors and malformed events are reported", async () => {
  await assert.rejects(readChatStream(stream(event({ error: { message: "quota exhausted" } })), () => {}), /quota exhausted/);
  await assert.rejects(readChatStream(stream('data: {bad json}\n\n'), () => {}), /invalid streaming data/);
});

test("think tags are routed to reasoning even when split across chunks", async () => {
  const chunks = ["<thi", "nk>plan the part", "</th", "ink>Adding the part now.", " Done <b>bold</b>"];
  const data = chunks.map((content) => event({ choices: [{ delta: { content } }] })).join("") +
    event({ choices: [{ delta: {}, finish_reason: "stop" }] });
  const events = [];
  const result = await readChatStream(stream(data, 2), (payload) => events.push(payload));
  assert.equal(result.reasoning, "plan the part");
  assert.equal(result.text, "Adding the part now. Done <b>bold</b>");
  assert.equal(events.filter((e) => e.type === "reasoning").map((e) => e.text).join(""), "plan the part");
});

test("gpt-oss channel markers keep analysis out of the reply", async () => {
  const data = event({ choices: [{ delta: { content: "<|channel|>analysis<|message|>need the part" } }] }) +
    event({ choices: [{ delta: { content: "<|end|><|start|>assistant<|channel|>final<|message|>Here is the part." }, finish_reason: "stop" }] });
  const result = await readChatStream(stream(data, 4), () => {});
  assert.equal(result.reasoning, "need the part");
  assert.match(result.text, /Here is the part\./);
  assert.doesNotMatch(result.text, /need the part|<\|channel\|>|<\|end\|>/);
});

test("reasoning without visible output is not a final answer", () => {
  assert.throws(
    () => requireVisibleReply({ text: "", reasoning: "I will inspect and then build the game.", toolCalls: [] }),
    EmptyReplyError,
  );
  assert.throws(() => requireVisibleReply({ text: "   ", reasoning: "", toolCalls: [] }), EmptyReplyError);
  assert.equal(requireVisibleReply({ text: "Here is the answer.", reasoning: "plan", toolCalls: [] }).text, "Here is the answer.");
  const call = { id: "call_1", type: "function", function: { name: "get_studio_state", arguments: "{}" } };
  assert.equal(requireVisibleReply({ text: "", reasoning: "plan", toolCalls: [call] }).toolCalls.length, 1);
});

test("a tool-call finish with no call is rejected as recoverable", async () => {
  const data = event({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) + "data: [DONE]\n\n";
  await assert.rejects(readChatStream(stream(data), () => {}), /incomplete tool call/i);
});

test("a non-streaming tool-call finish with no call is rejected as recoverable", () => {
  assert.throws(
    () => readChatCompletion({ choices: [{ message: { content: "" }, finish_reason: "tool_calls" }] }, () => {}),
    /incomplete tool call/i,
  );
});

test("a nameless native tool call is rejected as recoverable, never executed", async () => {
  const data = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "", arguments: "{}" } }] }, finish_reason: "tool_calls" }] });
  await assert.rejects(
    readChatStream(stream(data), () => {}),
    (err) => err.name === "IncompleteToolCallError" && /incomplete tool call/i.test(err.message),
  );
});

test("a nameless non-streaming tool call is rejected as recoverable, never executed", async () => {
  const payload = { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ id: "call_1", function: { name: "", arguments: "{}" } }] } }] };
  assert.throws(
    () => readChatCompletion(payload, () => {}),
    (err) => err.name === "IncompleteToolCallError" && /incomplete tool call/i.test(err.message),
  );
});

test("stream tool names normalize only exact advertised names", async () => {
  const advertised = new Set(["multi_edit"]);
  const valid = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_9", function: { name: "functions.multi_edit<|channel|>", arguments: '{}' } }] }, finish_reason: "tool_calls" }] });
  const result = await readChatStream(stream(valid), () => {}, advertised);
  assert.equal(result.toolCalls[0].function.name, "multi_edit");

  const unknown = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_10", function: { name: "other.multi_edit", arguments: '{}' } }] }, finish_reason: "tool_calls" }] });
  const rejected = await readChatStream(stream(unknown), () => {}, advertised);
  assert.equal(rejected.toolCalls[0].function.name, "other.multi_edit");
});

test("completion fallback normalizes known wrappers but leaves unknown names untouched", () => {
  const payload = { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [
    { id: "known", function: { name: "functions.search_game_tree", arguments: '{}' } },
    { id: "unknown", function: { name: "other.search_game_tree", arguments: '{}' } },
  ] } }] };
  const result = readChatCompletion(payload, () => {}, new Set(["search_game_tree"]));
  assert.deepEqual(result.toolCalls.map((call) => call.function.name), ["search_game_tree", "other.search_game_tree"]);
});

test("text that only looks like a partial tag is kept as reply text", async () => {
  const data = event({ choices: [{ delta: { content: "a <thi" } }] }) + event({ choices: [{ delta: { content: "s is fine" }, finish_reason: "stop" }] });
  const result = await readChatStream(stream(data), () => {});
  assert.equal(result.text, "a <this is fine");
  assert.equal(result.reasoning, "");
});

test("list-index streaming failure retries as a non-streaming completion and preserves tool calls", async () => {
  const events = [];
  let fallbackCalls = 0;
  const result = await streamWithCompletionFallback(
    () => readChatStream(stream(event({ error: { message: "list index out of range" } })), (payload) => events.push(payload)),
    async () => {
      fallbackCalls++;
      return {
        choices: [{
          finish_reason: "tool_calls",
          message: {
            content: null,
            tool_calls: [{ id: "call_local", type: "function", function: { name: "search_game_tree", arguments: '{"path":"game.Workspace"}' } }],
          },
        }],
        usage: { total_tokens: 12 },
      };
    },
    (payload) => events.push(payload),
  );
  assert.equal(fallbackCalls, 1);
  assert.deepEqual(result.toolCalls, [{ id: "call_local", type: "function", function: { name: "search_game_tree", arguments: '{"path":"game.Workspace"}' } }]);
  assert.deepEqual(events.map((payload) => payload.type), ["retract", "usage"]);
});

test("terminal-usage streaming failures retry as a non-streaming completion", async () => {
  const events = [];
  let fallbackCalls = 0;
  const result = await streamWithCompletionFallback(
    () => readChatStream(stream(event({ error: { message: "Chat Completions provider returned invalid or omitted terminal usage" } })), (payload) => events.push(payload)),
    async () => {
      fallbackCalls++;
      return { choices: [{ finish_reason: "stop", message: { content: "Recovered without usage metadata" } }] };
    },
    (payload) => events.push(payload),
  );
  assert.equal(result.text, "Recovered without usage metadata");
  assert.equal(fallbackCalls, 1);
  assert.deepEqual(events.map((payload) => payload.type), ["retract", "delta"]);
});

test("unrelated streaming failures do not use completion fallback", async () => {
  let fallbackCalls = 0;
  await assert.rejects(streamWithCompletionFallback(
    async () => { throw new Error("provider unavailable"); },
    async () => { fallbackCalls++; return {}; },
    () => {},
  ), /provider unavailable/);
  assert.equal(fallbackCalls, 0);
});

test("completion fallback rejects missing choices rather than silently ending", async () => {
  const events = [];
  await assert.rejects(streamWithCompletionFallback(
    async () => { throw new Error("list index out of range"); },
    async () => ({ choices: [] }),
    (payload) => events.push(payload),
  ), /no completion choices/);
  assert.deepEqual(events, [{ type: "retract" }]);
});

test("final un-terminated DONE line and repeated ids are handled", async () => {
  const data = event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'script_read', arguments: '{}' } }] } }] }) +
    event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1' }] }, finish_reason: 'tool_calls' }] }) + 'data: [DONE]';
  const result = await readChatStream(stream(data), () => {});
  assert.equal(result.toolCalls[0].id, 'call_1');
});
