const test = require("node:test");
const assert = require("node:assert/strict");
const {
  cleanRelayUrl,
  resolveRelayUrl,
  relayModelsUrl,
  relayChatUrl,
  relayHeaders,
  fetchRelayModels,
  testRelayModel,
  relayChatRequest,
  isRelayUnreachable,
  relayFallbackEligible,
  RELAY_KEYLESS_FALLBACK,
} = require("../dist-electron/relayProvider");

test("relay URLs are env-first, built-in second, and reject unsafe values", () => {
  assert.equal(resolveRelayUrl("http://127.0.0.1:8787/", ""), "http://127.0.0.1:8787");
  assert.equal(resolveRelayUrl("", "https://relay.example.com/v1"), "https://relay.example.com/v1");
  assert.equal(resolveRelayUrl("", ""), null);
  assert.equal(cleanRelayUrl("ftp://relay.example.com"), null);
  assert.equal(cleanRelayUrl("https://user:secret@relay.example.com"), null);
  assert.equal(cleanRelayUrl("not a url"), null);
});

test("every relay request shape is keyless", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, headers: init?.headers || {}, body: init?.body });
    return new Response(JSON.stringify({
      object: "list",
      data: [{ id: "shared/good-model" }],
      choices: [{ message: { role: "assistant", content: "OK" } }],
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const models = await fetchRelayModels("http://127.0.0.1:8787", fetcher);
  assert.equal(models.ok, true);
  assert.equal(calls[0].url, "http://127.0.0.1:8787/models");
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.equal(calls[0].headers["x-studioforge-relay"], undefined, "the empty test build has no app token");

  const tested = await testRelayModel("http://127.0.0.1:8787", "shared/good-model", fetcher);
  assert.equal(tested.ok, true);
  assert.equal(calls[1].url, "http://127.0.0.1:8787/chat/completions");
  assert.equal(calls[1].headers.Authorization, undefined);
  assert.equal(JSON.parse(calls[1].body).model, "shared/good-model");

  const chat = await relayChatRequest(
    "http://127.0.0.1:8787",
    { model: "shared/good-model", messages: [{ role: "user", content: "hi" }], stream: true },
    fetcher,
  );
  assert.equal(chat.status, 200);
  assert.equal(calls[2].headers.Authorization, undefined);
  assert.match(calls[2].headers.Accept, /text\/event-stream/);
  assert.equal(JSON.parse(calls[2].body).stream, true);
  assert.equal(relayModelsUrl("http://relay/v1/"), "http://relay/v1/models");
  assert.equal(relayChatUrl("http://relay/v1/"), "http://relay/v1/chat/completions");
  assert.equal(relayHeaders(false).Authorization, undefined);
  assert.equal(relayHeaders(false)["x-studioforge-relay"], undefined);
});

test("relay 429s become the existing busy state with retry seconds", async () => {
  const fetcher = async () => new Response(
    JSON.stringify({ error: { message: "busy", retry_after: 7 } }),
    { status: 429, headers: { "Content-Type": "application/json", "retry-after": "9" } },
  );
  const tested = await testRelayModel("http://127.0.0.1:8787", "shared/good-model", fetcher);
  assert.equal(tested.ok, false);
  assert.equal(tested.code, "rate");
  assert.equal(tested.retrySeconds, 9);
  assert.match(tested.message, /Try again in 9 seconds/);
  const models = await fetchRelayModels("http://127.0.0.1:8787", fetcher);
  assert.equal(models.ok, false);
  assert.equal(models.code, "rate");
});

test("only relay transport failures qualify for the keyless fallback", () => {
  assert.equal(isRelayUnreachable(new Error("fetch failed: ECONNREFUSED")), true);
  assert.equal(isRelayUnreachable(new Error("ProviderStartStall: did not start responding")), true);
  assert.equal(relayFallbackEligible("relay", new Error("fetch failed")), true);
  assert.equal(relayFallbackEligible("relay", new Error("This model is busy. Try again in 11 hours.")), false);
  assert.equal(relayFallbackEligible("kilo", new Error("fetch failed")), false);
  assert.equal(RELAY_KEYLESS_FALLBACK.providerId, "pollinations");
  assert.equal(RELAY_KEYLESS_FALLBACK.model, "openai-fast");
});
