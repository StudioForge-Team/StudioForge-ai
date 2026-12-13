const test = require("node:test");
const assert = require("node:assert/strict");

const { CORE_KEYLESS_PROVIDERS, isCoreKeylessProvider } = require("../dist-electron/keylessProviders");

test("the startup allowlist keeps every shipped keyless provider, including Forge AI, AI Horde, Pollinations and BlockRun", () => {
  for (const providerId of ["forge", "aihorde", "pollinations", "llm7", "kilo", "ovh", "blockrun", "ollama", "lmstudio"]) {
    assert.ok(CORE_KEYLESS_PROVIDERS.includes(providerId), `${providerId} must survive startup validation`);
    assert.equal(isCoreKeylessProvider(providerId), true);
  }
  for (const providerId of ["groq", "nvidia", "gemini", "relay", "unknown"]) {
    assert.equal(isCoreKeylessProvider(providerId), false, `${providerId} is not a core keyless provider`);
  }
});
