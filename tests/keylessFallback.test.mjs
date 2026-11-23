import { test } from "node:test";
import assert from "node:assert/strict";
import { providerFallbackFor, providerFallbackTargets } from "../dist-electron/keylessFallback.js";

test("LLM7 and Pollinations can cover each other", () => {
  assert.equal(providerFallbackFor("llm7")?.providerId, "pollinations");
  assert.equal(providerFallbackFor("llm7")?.model, "openai-fast");
  assert.equal(providerFallbackFor("pollinations")?.providerId, "llm7");
  assert.equal(providerFallbackFor("pollinations")?.model, "gpt-oss:20b");
});

test("a hosted provider can continue on the keyless path", () => {
  assert.equal(providerFallbackFor("nvidia")?.providerId, "pollinations");
  assert.equal(providerFallbackFor("openai")?.providerId, "pollinations");
  assert.equal(providerFallbackFor("freebuff")?.providerId, "pollinations");
  assert.deepEqual(
    providerFallbackTargets("nvidia").map((t) => t.providerId),
    ["pollinations", "llm7"],
    "a hosted provider has both independent keyless routes",
  );
  assert.deepEqual(providerFallbackTargets("llm7").map((t) => t.providerId), ["pollinations"]);
  assert.deepEqual(providerFallbackTargets("pollinations").map((t) => t.providerId), ["llm7"]);
  assert.deepEqual(providerFallbackTargets("ollama"), []);
});

test("local and custom providers never fall back to a remote service", () => {
  for (const id of ["ollama", "lmstudio", "localai", "custom", undefined]) {
    assert.equal(providerFallbackFor(id), null);
  }
});
