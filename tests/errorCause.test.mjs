import { test } from "node:test";
import assert from "node:assert/strict";
import { explainError } from "../dist-electron/errorCause.js";

test("a stalled model stream is attributed to the provider", () => {
  const c = explainError("The model kept the stream open for 120 seconds without sending a reply or a tool call; no pending tools were run.");
  assert.equal(c.source, "provider");
  assert.match(c.cause, /stopped making progress/);
  assert.match(c.next, /Nothing was run in Studio for that step/);
});

test("a provider stream failure is attributed to the provider, with nothing run in Studio", () => {
  const c = explainError("The model stream failed: list index out of range No pending tools were run.");
  assert.equal(c.source, "provider");
  assert.match(c.next, /Nothing was run in Studio/);
});

test("a tool call the provider could not parse is named as such, not as a generic stream failure", () => {
  const c = explainError('The model stream failed: unexpected tokens remaining in message header: Some("to=functions.search_game_tree") No pending tools were run.');
  assert.equal(c.cause, "The model wrote a tool call in a format the provider could not parse");
  assert.equal(c.source, "provider");
});

test("a provider parser crash is attributed to the provider", () => {
  const c = explainError("The model stream failed: list index out of range No pending tools were run.");
  assert.equal(c.cause, "The provider's server failed while parsing the model's reply");
});

test("a reasoning-only reply is attributed to the provider", () => {
  const c = explainError("The model returned only hidden reasoning and no visible answer or tool call; nothing was run in Studio.");
  assert.equal(c.source, "provider");
  assert.match(c.cause, /hidden reasoning/);
  assert.match(c.next, /no Studio action/i);
});

test("a nameless tool call is attributed to the model, not Studio", () => {
  const c = explainError("The model returned an incomplete tool call; no pending tools were run.");
  assert.equal(c.source, "provider");
  assert.match(c.cause, /Studio tool request/);
  assert.match(c.next, /That tool call was not executed/);
});

test("malformed tool arguments are attributed to the model's tool call, not Studio", () => {
  const c = explainError("Tool arguments are not valid JSON. Send a complete JSON object and retry; the tool was not run.");
  assert.equal(c.source, "provider");
  assert.match(c.cause, /Studio tool request/);
});

test("connection failures are attributed to the network", () => {
  assert.equal(explainError("Can't reach api.example.com. Check your connection, VPN or proxy, then try again.").source, "network");
  assert.equal(explainError("The API at api.example.com did not respond within 120 seconds.").source, "network");
});

test("a provider that never starts its reply is named, not left as unknown", () => {
  const c = explainError("The model did not start responding within 60 seconds. The provider may be queued, busy, or offline. Try again or switch models.");
  assert.equal(c.source, "provider");
  assert.match(c.cause, /never started the reply/);
  assert.match(c.next, /queued, busy, or offline/);
  assert.doesNotMatch(c.cause, /did not recognise/);
});

test("a Studio window change is attributed to Studio", () => {
  assert.equal(
    explainError("Studio connection or selected window changed while working on Place1.").source,
    "studio",
  );
});

test("an unrecognised message is never guessed at", () => {
  const c = explainError("Something entirely new happened");
  assert.equal(c.source, "unknown");
  assert.equal(c.cause, "The request failed for a reason the app did not recognise");
});
