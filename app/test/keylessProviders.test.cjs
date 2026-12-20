const test = require("node:test");
const assert = require("node:assert/strict");

const {
  CORE_KEYLESS_PROVIDERS,
  isCoreKeylessProvider,
  isLocalChatEndpoint,
  isLocalChatProvider,
  requireChatBaseUrl,
  requireRemoteChatBaseUrl,
} = require("../dist-electron/keylessProviders");

test("the startup allowlist keeps every shipped remote keyless provider and drops retired local runtimes", () => {
  for (const providerId of ["aihorde", "pollinations", "llm7", "kilo", "ovh", "blockrun"]) {
    assert.ok(CORE_KEYLESS_PROVIDERS.includes(providerId), `${providerId} must survive startup validation`);
    assert.equal(isCoreKeylessProvider(providerId), true);
  }
  for (const providerId of ["forge", "ollama", "lmstudio", "groq", "nvidia", "gemini", "relay", "unknown"]) {
    assert.equal(isCoreKeylessProvider(providerId), false, `${providerId} is not a core keyless chat provider`);
  }
});

test("the remote gate refuses retired local runtimes and local network addresses", () => {
  for (const providerId of ["ollama", "lmstudio", "custom"]) {
    assert.equal(isLocalChatProvider(providerId), true);
    assert.throws(
      () => requireRemoteChatBaseUrl(providerId, "https://example.com/v1"),
      /Ollama and LM Studio chat are removed\. Forge V1\.0 uses the local engine/i,
      `${providerId} must never become a remote chat route`,
    );
  }
  assert.equal(isLocalChatProvider("forge"), false, "Forge V1.0 is the app profile, not a retired local runtime");
  assert.equal(isLocalChatProvider("kilo"), false);
  for (const endpoint of [
    "http://localhost:11434/v1",
    "http://127.0.0.1:1234/v1",
    "http://[::1]:11434/v1",
    "http://0.0.0.0:11436/v1",
    "http://192.168.1.20:11434/v1",
    "http://10.0.0.8:11434/v1",
    "http://172.16.4.2:11434/v1",
    "http://169.254.1.2:11434/v1",
    "http://ollama.local:11434/v1",
    "http://model.localhost:11434/v1",
    "https://localhost./v1",
    "https://[::ffff:127.0.0.1]/v1",
    "https://[fe80::1]/v1",
    "https://[fc00::1]/v1",
    "https://[fd12:3456::1]/v1",
    "https://ollama/v1",
    "file:///C:/models/qwen.gguf",
  ]) {
    assert.equal(isLocalChatEndpoint(endpoint), true, `${endpoint} must be treated as local`);
    assert.throws(
      () => requireRemoteChatBaseUrl("kilo", endpoint),
      /local network address|secure remote HTTPS/i,
      `${endpoint} must never receive a chat request`,
    );
  }
  assert.equal(isLocalChatEndpoint("https://ai-gateway.kilo.ai/api/v1"), false);
  assert.equal(requireRemoteChatBaseUrl("kilo", "https://ai-gateway.kilo.ai/api/v1/"), "https://ai-gateway.kilo.ai/api/v1");
  assert.throws(() => requireRemoteChatBaseUrl("kilo", "http://example.com/v1"), /secure remote HTTPS/i);
  assert.equal(isLocalChatEndpoint("https://[2606:4700::1]/v1"), false, "a public IPv6 host stays remote");
  const relay = { relayUrl: "http://127.0.0.1:8787/v1" };
  assert.equal(
    requireRemoteChatBaseUrl("relay", relay.relayUrl, relay),
    relay.relayUrl,
    "the owner-run shared relay keeps its configured local development address",
  );
  assert.equal(
    requireRemoteChatBaseUrl("zai", relay.relayUrl, relay),
    relay.relayUrl,
    "a keyed provider routed through the configured owner relay is allowed",
  );
  assert.throws(() => requireRemoteChatBaseUrl("relay", relay.relayUrl), /local network address/i);
  assert.throws(
    () => requireRemoteChatBaseUrl("zai", relay.relayUrl, { relayUrl: "http://127.0.0.1:9999/v1" }),
    /local network address/i,
    "only the configured relay address is exempt",
  );
});

test("Forge V1.0 may reach only its configured local engine URL and never a remote route", () => {
  const local = "http://127.0.0.1:11435/v1";
  assert.equal(requireChatBaseUrl("forge", local, { forgeLocalUrl: local }), local);
  assert.equal(requireChatBaseUrl("forge", `${local}/`, { forgeLocalUrl: local }), local);
  for (const wrong of [
    "https://ai-gateway.kilo.ai/api/v1",
    "http://127.0.0.1:11434/v1",
    "http://127.0.0.1:11436/v1",
    "http://localhost:11435/v1",
    "https://127.0.0.1:11435/v1",
    "http://192.168.1.5:11435/v1",
  ]) {
    assert.throws(
      () => requireChatBaseUrl("forge", wrong, { forgeLocalUrl: local }),
      /Forge V1\.0 runs only on the local engine on this PC/i,
      `Forge V1.0 must refuse ${wrong}`,
    );
  }
  assert.throws(
    () => requireChatBaseUrl("forge", local),
    /Forge V1\.0 runs only on the local engine on this PC/i,
    "with no configured local engine URL, Forge has no route",
  );
  assert.throws(
    () => requireChatBaseUrl("forge", "https://127.0.0.1:11435/v1", { forgeLocalUrl: "https://127.0.0.1:11435/v1" }),
    /Forge V1\.0 runs only on the local engine on this PC/i,
    "the Forge local engine uses plain HTTP loopback only",
  );
  assert.equal(
    requireChatBaseUrl("kilo", "https://ai-gateway.kilo.ai/api/v1", { forgeLocalUrl: local }),
    "https://ai-gateway.kilo.ai/api/v1",
    "remote providers keep the remote-only gate",
  );
  assert.throws(
    () => requireChatBaseUrl("kilo", local, { forgeLocalUrl: local }),
    /local network address/i,
    "another provider cannot borrow Forge's local engine",
  );
  assert.throws(
    () => requireChatBaseUrl("ollama", "http://127.0.0.1:11435/v1", { forgeLocalUrl: local }),
    /Ollama and LM Studio chat are removed/i,
    "a retired local runtime cannot borrow the Forge engine either",
  );
  assert.equal(
    requireChatBaseUrl("relay", "http://127.0.0.1:8787/v1", { relayUrl: "http://127.0.0.1:8787/v1", forgeLocalUrl: local }),
    "http://127.0.0.1:8787/v1",
    "the owner relay exemption still works through the chat gate",
  );
});
