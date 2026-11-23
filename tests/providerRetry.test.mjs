import { test } from "node:test";
import assert from "node:assert/strict";
import { providerRetryDelayMs } from "../dist-electron/providerRetry.js";

test("LLM7's Retry-After header becomes a real wait", () => {
  assert.equal(providerRetryDelayMs('{"error":{"message":"Daily token quota exceeded."}}', "50"), 51_000);
});

test("a body retry_after is used when the header is absent", () => {
  const body = '{"error":{"message":"Daily token quota exceeded. Retry after 50 seconds.","retry_after":50}}';
  assert.equal(providerRetryDelayMs(body, null), 51_000);
});

test("an HTTP-date Retry-After is measured from now", () => {
  const now = Date.parse("2026-11-13T10:00:00Z");
  assert.equal(providerRetryDelayMs("", "Fri, 13 Nov 2026 10:00:12 GMT", now), 13_000);
});

test("the older free-tier message keeps its 30 second pause", () => {
  assert.equal(providerRetryDelayMs("FREE_LIMIT: one reply every 30 seconds", null), 31_000);
});

test("a long quota wait is capped instead of holding the turn for hours", () => {
  assert.equal(providerRetryDelayMs("", "3600"), 60_000);
});

test("an ordinary failure has no invented wait", () => {
  assert.equal(providerRetryDelayMs("The provider rejected the request.", null), null);
  assert.equal(providerRetryDelayMs("", "not-a-date"), null);
});
