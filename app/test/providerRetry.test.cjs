const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ProviderBusyError,
  chatErrorEvent,
  providerBusyMessage,
  providerRetrySeconds,
  providerRetryDelayMs,
  formatProviderWait,
  formatProviderWaitShort,
} = require("../dist-electron/providerRetry");
const { errorTitle, explainError } = require("../dist-electron/errorCause");

test("retry hints come from the header, JSON body or prose", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  assert.equal(providerRetrySeconds("", "45", now), 45);
  assert.equal(providerRetrySeconds("", "Mon, 07 Dec 2026 12:01:00 GMT", now), 60);
  assert.equal(providerRetrySeconds('{"retry_after":37730}', null, now), 37730);
  assert.equal(providerRetrySeconds("Please retry after 30 seconds.", null, now), 30);
  assert.equal(providerRetrySeconds("The shared relay is busy. Try again in 47 seconds.", null, now), 47);
  assert.equal(providerRetrySeconds("The shared relay is busy. Try again in 2 minutes.", null, now), 120);
  assert.equal(providerRetrySeconds("no hint here", null, now), null);
});

test("the request wait is capped even when the quota is measured in hours", () => {
  assert.equal(providerRetryDelayMs('{"retry_after":37730}', null), 60_000);
  assert.equal(providerRetryDelayMs("", "45"), 46_000);
  assert.equal(providerRetryDelayMs("", "0"), null);
});

test("wait labels stay readable at every scale", () => {
  assert.equal(formatProviderWait(1), "1 second");
  assert.equal(formatProviderWait(45), "45 seconds");
  assert.equal(formatProviderWait(60), "1 minute");
  assert.equal(formatProviderWait(90), "2 minutes");
  assert.equal(formatProviderWait(3600), "1 hour");
  assert.equal(formatProviderWait(37_730), "11 hours");
  assert.equal(formatProviderWait(90_000), "2 days");
  assert.equal(formatProviderWaitShort(47), "47s");
  assert.equal(formatProviderWaitShort(90), "2m");
  assert.equal(formatProviderWaitShort(37_730), "11h");
});

test("a busy error keeps its retry wait through the chat event and error card", () => {
  const busy = new ProviderBusyError(providerBusyMessage("The shared relay", 47), 47);
  const event = chatErrorEvent(busy, busy.message);
  assert.equal(event.type, "error");
  assert.equal(event.code, "busy");
  assert.equal(event.retrySeconds, 47);
  assert.match(event.message, /Try again in 47 seconds/);

  const cause = explainError(event.message, event.retrySeconds);
  assert.equal(cause.source, "provider");
  assert.equal(cause.retrySeconds, 47);
  assert.match(cause.cause, /shared relay is busy/i);
  assert.match(cause.next, /47 seconds/);
  assert.equal(errorTitle(cause, event.code), "Busy · 47s");
});

test("a busy free provider never tells the user to add a key", () => {
  const cause = explainError(
    "HTTP 429: This model is busy. Retry shortly, or add your own provider key to use your own limits: https://example.invalid/byok",
    55,
  );
  assert.equal(cause.source, "provider");
  assert.equal(cause.retrySeconds, 55);
  assert.equal(/\bkey\b|billing|subscription|add funds|pay-as-you-go/i.test(cause.next), false);
  assert.equal(/add your own provider key/i.test(cause.cause), false);
  assert.equal(/\bReady\b|Out of order/i.test(cause.next), false, "the advice names only the current picker states");
});

test("an ordinary error stays a message-only failure", () => {
  const event = chatErrorEvent(new Error("HTTP 500"), "HTTP 500");
  assert.deepEqual(event, { type: "error", message: "HTTP 500" });
  const cause = explainError(event.message);
  assert.equal(cause.retrySeconds, undefined);
  assert.equal(errorTitle(cause, event.code), "Request failed");
});
