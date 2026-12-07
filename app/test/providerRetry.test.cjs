const test = require("node:test");
const assert = require("node:assert/strict");
const {
  providerRetrySeconds,
  providerRetryDelayMs,
  formatProviderWait,
} = require("../dist-electron/providerRetry");

test("retry hints come from the header, JSON body or prose", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  assert.equal(providerRetrySeconds("", "45", now), 45);
  assert.equal(providerRetrySeconds("", "Mon, 07 Dec 2026 12:01:00 GMT", now), 60);
  assert.equal(providerRetrySeconds('{"retry_after":37730}', null, now), 37730);
  assert.equal(providerRetrySeconds("Please retry after 30 seconds.", null, now), 30);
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
});
