const test = require("node:test");
const assert = require("node:assert/strict");
const {
  keylessFallbackAfter,
  providerFallbackFor,
  providerFallbackTargets,
} = require("../dist-electron/keylessFallback");

test("remote keyless providers cover each other without touching local runtimes", () => {
  assert.equal(providerFallbackFor("pollinations").providerId, "llm7");
  assert.equal(providerFallbackFor("llm7").providerId, "pollinations");
  assert.equal(providerFallbackFor("relay").providerId, "pollinations");
  assert.deepEqual(providerFallbackTargets("ollama"), []);
  assert.deepEqual(providerFallbackTargets("lmstudio"), []);
  assert.deepEqual(providerFallbackTargets("localai"), []);
  assert.deepEqual(providerFallbackTargets(undefined), []);
});

test("only a transport failure before the first round earns a fallback", () => {
  assert.equal(keylessFallbackAfter("pollinations", new Error("fetch failed: ECONNREFUSED")).providerId, "llm7");
  assert.equal(keylessFallbackAfter("relay", new Error("ProviderStartStall: did not start responding")).providerId, "pollinations");
  assert.equal(keylessFallbackAfter("pollinations", new Error("This model is busy. Try again in 47 seconds.")), null);
  assert.equal(keylessFallbackAfter("pollinations", new Error("HTTP 429 rate limit")), null);
  assert.equal(keylessFallbackAfter("lmstudio", new Error("fetch failed")), null);
  assert.equal(keylessFallbackAfter(undefined, new Error("fetch failed")), null);
});
