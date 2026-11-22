import { test } from "node:test";
import assert from "node:assert/strict";
import { isContextOverflow, trimOldest } from "../dist-electron/contextWindow.js";

const system = { role: "system", content: "You are StudioForge AI." };
const user = (t) => ({ role: "user", content: t });
const assistant = (t) => ({ role: "assistant", content: t });
const call = { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "script_read", arguments: "{}" } }] };
const result = { role: "tool", tool_call_id: "c1", content: "print('hi')" };

test("provider context rejections are recognised", () => {
  for (const detail of [
    "This model's maximum context length is 4096 tokens",
    '{"error":{"code":"context_length_exceeded"}}',
    "too many tokens in request",
    "The prompt is too long for this model",
    "Please reduce the length of the messages",
  ])
    assert.equal(isContextOverflow(detail), true, detail);
});

test("a rejection about anything else is not treated as a context overflow", () => {
  for (const detail of ["Invalid value for temperature", "tools is not supported", "unknown field messages"])
    assert.equal(isContextOverflow(detail), false, detail);
});

test("trimming keeps the system prompt and the newest turns", () => {
  const convo = [system, user("one"), assistant("a1"), user("two"), assistant("a2"), user("three")];
  assert.equal(trimOldest(convo, 3), true);
  assert.deepEqual(
    convo.map((m) => m.content),
    ["You are StudioForge AI.\n\n[Context note] Older messages were trimmed to fit this model's context window. Ask again for anything you still need.", "two", "a2", "three"],
  );
});

test("a tool result is never left without its call", () => {
  const convo = [system, user("one"), call, result, user("two"), assistant("a2")];
  assert.equal(trimOldest(convo, 3), true);
  // The cut lands on the tool result, which is dropped with the call it belongs to.
  assert.deepEqual(
    convo.map((m) => m.role),
    ["system", "user", "assistant"],
  );
});

test("the trim note is added once, not on every retry", () => {
  const convo = [system, user("one"), assistant("a1"), user("two"), assistant("a2"), user("three"), assistant("a3")];
  trimOldest(convo, 2);
  trimOldest(convo, 2);
  assert.equal(convo[0].content.match(/\[Context note\]/g).length, 1);
});

test("nothing to drop reports false instead of emptying the history", () => {
  const convo = [system, user("only")];
  assert.equal(trimOldest(convo, 6), false);
  assert.equal(convo.length, 2);
  const bare = [user("a"), assistant("b")];
  assert.equal(trimOldest(bare, 6), false);
  assert.equal(bare.length, 2);
});
