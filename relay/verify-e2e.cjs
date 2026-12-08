const assert = require("node:assert/strict");
const http = require("node:http");
const { loadConfig, startRelay } = require("./dist/server");
const {
  fetchRelayModels,
  relayChatRequest,
  testRelayModel,
  relayFallbackEligible,
  RELAY_KEYLESS_FALLBACK,
  resolveRelayUrl,
} = require("../app/dist-electron/relayProvider");
const {
  ProviderBusyError,
  chatErrorEvent,
  formatProviderWaitShort,
  providerBusyMessage,
  providerRetrySeconds,
} = require("../app/dist-electron/providerRetry");
const { errorTitle, explainError } = require("../app/dist-electron/errorCause");

const OWNER_KEY = "dummy-owner-key-local-only";
const seen = { auth: [], models: [], calls: 0 };

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function stub() {
  return http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seen.calls += 1;
      seen.auth.push(req.headers.authorization);
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        /* asserted below */
      }
      seen.models.push(body.model);
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"shared "}}]}\n\n');
        setTimeout(() => {
          res.write('data: {"choices":[{"delta":{"content":"reply"}}]}\n\n');
          res.end("data: [DONE]\n\n");
        }, 10);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        id: "stub",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: "shared reply" }, finish_reason: "stop" }],
      }));
    });
  });
}

async function relayWith(env) {
  const previous = {};
  for (const key of Object.keys(env)) {
    previous[key] = process.env[key];
    process.env[key] = env[key];
  }
  const loaded = loadConfig();
  for (const key of Object.keys(env)) {
    if (previous[key] === undefined) delete process.env[key];
    else process.env[key] = previous[key];
  }
  if (!loaded.config) throw new Error(loaded.error);
  return startRelay(loaded.config, 0, "127.0.0.1");
}

async function main() {
  const upstream = stub();
  const upstreamPort = await listen(upstream);
  const upstreamBase = `http://127.0.0.1:${upstreamPort}/v1`;
  const env = {
    RELAY_UPSTREAM_URL: upstreamBase,
    RELAY_UPSTREAM_KEY: OWNER_KEY,
    RELAY_MODELS: "shared/good-model,shared/other-model",
    RELAY_RPM: "50",
    RELAY_TPM: "50000",
  };

  console.log("1. unset relay: no provider URL is invented");
  assert.equal(resolveRelayUrl(""), null);
  assert.equal(RELAY_KEYLESS_FALLBACK.providerId, "pollinations");
  console.log("   PASS unset relay leaves the existing keyless path in place");

  let relay = await relayWith(env);
  let nonStreamBody;
  const base = `http://127.0.0.1:${relay.port}`;
  try {
    console.log("2. app provider layer: model list with no client key");
    const models = await fetchRelayModels(base);
    assert.equal(models.ok, true);
    assert.deepEqual(models.payload.data.map((m) => m.id), ["shared/good-model", "shared/other-model"]);
    console.log("   PASS model list:", models.payload.data.map((m) => m.id).join(", "));

    console.log("3. app provider layer: non-streaming chat reply");
    const nonStream = await relayChatRequest(base, {
      model: "shared/good-model",
      messages: [{ role: "user", content: "Say hello" }],
    });
    assert.equal(nonStream.status, 200);
    nonStreamBody = await nonStream.json();
    assert.equal(nonStreamBody.choices[0].message.content, "shared reply");
    assert.equal(seen.auth.at(-1), `Bearer ${OWNER_KEY}`);
    assert.equal(seen.models.at(-1), "shared/good-model");
    console.log("   PASS reply:", nonStreamBody.choices[0].message.content);

    console.log("4. app provider layer: streaming chat reply");
    const stream = await relayChatRequest(base, {
      model: "shared/good-model",
      messages: [{ role: "user", content: "Stream hello" }],
      stream: true,
    });
    assert.equal(stream.status, 200);
    const streamText = await stream.text();
    assert.match(streamText, /shared /);
    assert.match(streamText, /reply/);
    assert.match(streamText, /\[DONE\]/);
    console.log("   PASS stream contained shared reply and [DONE]");

    console.log("5. app provider layer: a relay 429 becomes the busy/retry state");
    await close(relay.server);
    relay = await relayWith({ ...env, RELAY_RPM: "1" });
    const limitedBase = `http://127.0.0.1:${relay.port}`;
    const first = await testRelayModel(limitedBase, "shared/good-model");
    assert.equal(first.ok, true);
    const second = await testRelayModel(limitedBase, "shared/good-model");
    assert.equal(second.ok, false);
    assert.equal(second.code, "rate");
    assert.ok(Number(second.retrySeconds) >= 1);
    assert.match(second.message, /Try again in/i);

    // The chat path calls the same provider URL as a streaming request. Read its real 429
    // response, build the same busy error the main process throws, and pass it through the
    // shared event/renderer helpers that produce the Busy headline.
    const limitedChat = await relayChatRequest(limitedBase, {
      model: "shared/good-model",
      messages: [{ role: "user", content: "Stream a limited reply" }],
      stream: true,
    });
    assert.equal(limitedChat.status, 429);
    const limitedBody = await limitedChat.text();
    assert.match(limitedBody, /retry_after/);
    const limitedSeconds = providerRetrySeconds(limitedBody, limitedChat.headers.get("retry-after"));
    assert.ok(Number(limitedSeconds) >= 1);
    const busy = new ProviderBusyError(providerBusyMessage("The shared relay", limitedSeconds), limitedSeconds);
    const event = chatErrorEvent(busy, busy.message);
    assert.equal(event.code, "busy");
    assert.equal(event.retrySeconds, limitedSeconds);
    const cause = explainError(event.message, event.retrySeconds);
    assert.equal(cause.retrySeconds, limitedSeconds);
    assert.equal(errorTitle(cause, event.code), `Busy · ${formatProviderWaitShort(limitedSeconds)}`);
    console.log(`   PASS chat 429 retrySeconds=${second.retrySeconds}; event=${event.code}; headline=${errorTitle(cause, event.code)}`);
  } finally {
    await close(relay.server);
  }

  console.log("6. app provider layer: relay unreachable is a keyless fallback, not a key prompt");
  const unreachable = await fetchRelayModels("http://127.0.0.1:1");
  assert.equal(unreachable.ok, false);
  assert.equal(unreachable.code, "network");
  assert.equal(relayFallbackEligible("relay", new Error(unreachable.message)), true);
  assert.equal(relayFallbackEligible("relay", new Error("This model is busy or out of order. Try again in 11 hours.")), false);
  console.log("   PASS unreachable relay selects the existing keyless Pollinations fallback");

  assert.equal(seen.auth.every((value) => value === `Bearer ${OWNER_KEY}`), true);
  assert.equal(JSON.stringify(nonStreamBody).includes(OWNER_KEY), false);
  console.log("7. PASS no request sent or received the owner key; the stub only saw the owner key");
  await close(upstream);
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
