const test = require("node:test");
const assert = require("node:assert/strict");

const { estimateTokens, fitBudgetTokens, fitConversation, isContextOverflow, shrinkConversation } = require("../dist-electron/contextWindow.js");
const { explainError } = require("../dist-electron/errorCause.js");

const system = { role: "system", content: "You are StudioForge." };

test("provider context rejections are recognized, but rate limits are not", () => {
  assert.equal(isContextOverflow("This model's maximum context length is 8192 tokens."), true);
  assert.equal(isContextOverflow("The conversation is too long for this model"), true);
  assert.equal(isContextOverflow("request was too large for this model"), true);
  assert.equal(isContextOverflow("HTTP 413 PAYLOAD_TOO_LARGE: Prompt too long for the free Classic API: 16,000 characters max (about 4,000 tokens), counting messages and tools."), true, "the old Pollinations 413 is recognized too");
  assert.equal(isContextOverflow("API rate limit exceeded"), false);
});

test("a short conversation is left alone", () => {
  const convo = [system, { role: "user", content: "Say hello." }];
  assert.equal(shrinkConversation(convo, 0), false);
  assert.equal(shrinkConversation(convo, 3), false);
  assert.equal(convo.length, 2);
});

test("old turns are dropped while the newest request and system stay", () => {
  const convo = [system];
  for (let i = 0; i < 24; i += 1) {
    convo.push({ role: i % 2 === 0 ? "user" : "assistant", content: `old turn ${i}` });
  }
  convo.push({ role: "user", content: "The newest request." });

  assert.equal(shrinkConversation(convo, 0), true);
  assert.equal(convo.length, 4, "the system prompt, prior exchange and newest request remain");
  assert.equal(convo[0].role, "system");
  assert.equal(convo[convo.length - 1].content, "The newest request.");
  assert.match(convo[0].content, /\[Context note\]/);
  assert.equal((convo[0].content.match(/\[Context note\]/g) ?? []).length, 1);
});

test("oversized text and inline images are shortened", () => {
  const convo = [
    system,
    {
      role: "user",
      content: [
        { type: "text", text: "x".repeat(40_000) },
        { type: "image_url", image_url: { url: `data:image/png;base64,${"a".repeat(70_000)}` } },
      ],
    },
  ];
  assert.equal(shrinkConversation(convo, 0), true);
  const parts = convo[1].content;
  assert.ok(Array.isArray(parts));
  assert.equal(parts.some((part) => part && part.type === "image_url"), false, "the oversized image is omitted");
  assert.ok(parts[0].text.length < 25_000, "the text is cut to the first budget");
});

test("a tool result never loses its assistant call", () => {
  const convo = [
    system,
    { role: "user", content: "Inspect the map." },
    { role: "assistant", content: "", tool_calls: [{ id: "one", type: "function", function: { name: "read", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "one", content: "y".repeat(50_000) },
  ];
  for (let level = 0; level < 4; level += 1) shrinkConversation(convo, level);
  const toolAt = convo.findIndex((message) => message.role === "tool");
  assert.ok(toolAt === -1 || convo[toolAt - 1]?.role === "assistant", "a retained tool result has its call");
  assert.ok(convo.some((message) => message.role === "user"), "the request is retained");
});

test("the context error now describes the newest message, not the conversation", () => {
  const cause = explainError("The newest message is too large for this model, even after older chat was shortened.");
  assert.equal(cause.cause, "The newest message is too large for this model");
  assert.equal(cause.source, "app");
  assert.match(cause.next, /shortens older chat automatically/i);
  assert.equal(/conversation is too long/i.test(cause.cause), false);
});

test("a 1M window leaves a long but fitting chat untouched", () => {
  // A fresh system turn: earlier tests reuse and shorten the shared fixture.
  const freshSystem = { role: "system", content: "You are StudioForge." };
  const convo = [freshSystem];
  for (let i = 0; i < 40; i += 1) {
    convo.push({ role: "user", content: `Step ${i}: ` + "u".repeat(4_000) });
    convo.push({ role: "assistant", content: "a".repeat(4_000) });
  }
  assert.ok(estimateTokens(convo) > 80_000, "the fixture is a real long chat");
  assert.equal(fitConversation(convo, 1_048_576), false);
  assert.equal(convo.length, 81);
  assert.equal(convo[0].content, "You are StudioForge.");
});

test("a full window clears old tool output and keeps every user request", () => {
  const convo = [system];
  for (let i = 0; i < 24; i += 1) {
    convo.push({ role: "user", content: `Request ${i}: build the cave.` });
    convo.push({ role: "assistant", content: "", tool_calls: [{ id: `call-${i}`, type: "function", function: { name: "read", arguments: "{}" } }] });
    convo.push({ role: "tool", tool_call_id: `call-${i}`, content: `RESULT ${i} ` + "z".repeat(30_000) });
  }
  assert.ok(estimateTokens(convo) > 128_000, "the fixture overflows a 128K model");
  assert.equal(fitConversation(convo, 128_000), true);
  assert.ok(estimateTokens(convo) <= 128_000 - 8_192, "the retry fits the usable budget");
  const asked = convo.filter((message) => message.role === "user").map((message) => String(message.content)).join("\n");
  for (let i = 0; i < 24; i += 1) assert.match(asked, new RegExp(`Request ${i}:`), `request ${i} survives`);
  convo.forEach((message, index) => {
    if (message.role === "tool") assert.equal(convo[index - 1]?.role, "assistant", "a retained tool result keeps its call");
  });
  assert.match(convo[0].content, /\[Context note\]/);
  assert.match(convo[0].content, /\[Earlier work\]/, "the recap keeps what the dropped turns did");
});

test("a tiny window keeps a short record of dropped early requests", () => {
  const convo = [system];
  for (let i = 0; i < 10; i += 1) {
    convo.push({ role: "user", content: `Goal ${i}: keep the lava cave safe.` });
    convo.push({ role: "assistant", content: "Working on it." });
    convo.push({ role: "tool", tool_call_id: `t-${i}`, content: "q".repeat(20_000) });
  }
  assert.equal(fitConversation(convo, 8_192), true);
  assert.match(convo[0].content, /\[Earlier requests\]/);
  assert.match(convo[0].content, /Goal 0:/, "the first goal is remembered after its turns are gone");
  assert.ok(estimateTokens(convo) <= 8_192, "the request fits the tiny window");
});

test("an unknown window is never guessed, and a forced target still fits", () => {
  const convo = [system, { role: "user", content: "x".repeat(40_000) }];
  assert.equal(fitConversation(convo, undefined), false);
  assert.equal(fitConversation(convo, 0), false);
  assert.equal(fitConversation(convo, 1_024), false);
  assert.equal(fitConversation(convo, 1_048_576, { targetTokens: 5_000 }), true);
  assert.ok(String(convo[1].content).length < 40_000, "the newest message is shortened only as a last resort");
});

test("the end of an old tool result survives, so the last error is not lost", () => {
  const freshSystem = { role: "system", content: "You are StudioForge." };
  const convo = [freshSystem];
  for (let i = 0; i < 8; i += 1) {
    convo.push({ role: "user", content: `Tail request ${i}` });
    convo.push({ role: "assistant", content: "", tool_calls: [{ id: `tail-${i}`, type: "function", function: { name: "read", arguments: "{}" } }] });
    convo.push({ role: "tool", tool_call_id: `tail-${i}`, content: `START ${i} ` + "x".repeat(40_000) + `\nERROR: assertion ${i} failed` });
  }
  assert.ok(estimateTokens(convo) > 86_400);
  assert.equal(fitConversation(convo, 96_000), true);
  const stubs = convo.filter((message) => message.role === "tool" && String(message.content).includes("the middle was removed"));
  assert.ok(stubs.length > 0, "at least one old result is compacted");
  assert.ok(stubs.some((message) => /ERROR: assertion/.test(String(message.content))), "the tail keeps the failure line");
});

test("a repeated old tool result is removed while the newer copy stays whole", () => {
  const freshSystem = { role: "system", content: "You are StudioForge." };
  const duplicate = "DUPLICATE " + "d".repeat(20_000);
  const convo = [freshSystem];
  for (let i = 0; i < 8; i += 1) {
    convo.push({ role: "user", content: `Repeat request ${i}` });
    convo.push({ role: "assistant", content: "", tool_calls: [{ id: `dup-${i}`, type: "function", function: { name: "read", arguments: "{}" } }] });
    convo.push({ role: "tool", tool_call_id: `dup-${i}`, content: i === 4 || i === 5 ? duplicate : `unique ${i} ` + "u".repeat(20_000) });
  }
  assert.ok(estimateTokens(convo) > 24_000);
  assert.equal(fitConversation(convo, 32_000), true);
  const texts = convo.filter((message) => message.role === "tool").map((message) => String(message.content));
  assert.ok(texts.some((text) => text.includes("Same tool result as the later call")), "the older duplicate is marked");
  assert.ok(texts.some((text) => text === duplicate), "the newer duplicate is untouched");
});

test("old screenshots are dropped before the chat has to lose any text", () => {
  const freshSystem = { role: "system", content: "You are StudioForge." };
  const convo = [freshSystem];
  for (let i = 0; i < 8; i += 1) {
    convo.push({
      role: "user",
      content: [
        { type: "text", text: `Picture ${i}` },
        { type: "image_url", image_url: { url: "data:image/png;base64," + String(i).repeat(20_000) } },
      ],
    });
  }
  assert.equal(fitConversation(convo, 16_384), true);
  const images = convo.reduce((count, message) => count + (Array.isArray(message.content)
    ? message.content.filter((part) => part && part.type === "image_url").length
    : 0), 0);
  assert.equal(images, 4, "only the newest four pictures stay");
  assert.match(convo[0].content, /\[Context note\]/);
});

test("a dropped tool call keeps its target and an error from the end of its result", () => {
  const freshSystem = { role: "system", content: "You are StudioForge." };
  const convo = [freshSystem];
  for (let i = 0; i < 10; i += 1) {
    convo.push({ role: "user", content: `Work request ${i}` });
    convo.push({
      role: "assistant",
      content: "",
      tool_calls: [{
        id: `work-${i}`,
        type: "function",
        function: { name: "multi_edit", arguments: JSON.stringify({ path: `ServerScriptService.Script${i}`, className: "Script" }) },
      }],
    });
    const ending = i === 3 ? "\nERROR: line 42 is broken" : `\nSaved Script${i}.`;
    convo.push({ role: "tool", tool_call_id: `work-${i}`, content: `write result ${i} ` + "y".repeat(30_000) + ending });
  }
  assert.equal(fitConversation(convo, 65_536), true);
  const note = String(convo[0].content);
  assert.match(note, /\[Earlier work\]/);
  assert.match(note, /multi_edit/, "the dropped call keeps its name");
  assert.match(note, /ServerScriptService\.Script3/, "the dropped call keeps its target");
  assert.match(note, /line 42/, "an error at the end of a 30K result is remembered");
});

test("the reply reserve grows to a tenth of the window", () => {
  const freshSystem = { role: "system", content: "You are StudioForge." };
  const convo = [freshSystem, { role: "user", content: "x".repeat(413_000) }];
  const before = estimateTokens(convo);
  assert.ok(before > 118_000 && before < 120_500, `the fixture is just under the old reserve (${before})`);
  assert.equal(fitConversation(convo, 131_072), true);
  assert.ok(estimateTokens(convo) <= 117_965, "the request leaves a tenth of the window for the reply");
});

test("a local engine overflow message is recognized, and a custom reply reserve really fits", () => {
  assert.equal(isContextOverflow("the request exceeds the available context size, try increasing it"), true);
  const convo = [
    { role: "system", content: "Rules: " + "r".repeat(30_000) },
    { role: "user", content: "Here is my long script:\n" + "x".repeat(60_000) },
  ];
  const budget = fitBudgetTokens(16_384, { reserveTokens: 4_608, extraTokens: 1_300 });
  assert.equal(budget, 10_476);
  assert.equal(fitConversation(convo, 16_384, { reserveTokens: 4_608, extraTokens: 1_300 }), true);
  assert.ok(estimateTokens(convo) <= budget, `fitted request stays in the message budget (${estimateTokens(convo)} <= ${budget})`);
});

test("the old Pollinations 413 is described as a small provider cap, not a long chat", () => {
  const raw = "HTTP 413 PAYLOAD_TOO_LARGE: Prompt too long for the free Classic API: 16,000 characters max (about 4,000 tokens), counting messages and tools.";
  const cause = explainError(raw);
  assert.match(cause.cause, /small request limit/i);
  assert.equal(/newest message|conversation is too long/i.test(cause.cause), false);
  assert.equal(cause.source, "provider");
  assert.match(cause.next, /larger context window/i);
});
