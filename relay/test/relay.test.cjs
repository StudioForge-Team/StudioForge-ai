const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { loadConfig, startRelay } = require("../dist/server");

const OWNER_KEY = "dummy-owner-key-never-leaves-the-relay";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function stubUpstream() {
  const state = { auth: [], models: [], calls: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      state.calls += 1;
      state.auth.push(req.headers.authorization);
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        /* the test below asserts the model; malformed input is still a failure */
      }
      state.models.push(body.model);
      if (body.stream) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n');
        setTimeout(() => {
          res.write('data: {"choices":[{"delta":{"content":"lo"}}]}\n\n');
          res.end("data: [DONE]\n\n");
        }, 10);
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        id: "stub-1",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: "OK from stub" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      }));
    });
  });
  const port = await listen(server);
  return { server, state, baseUrl: `http://127.0.0.1:${port}/v1` };
}

async function withRelay(extraEnv, fn) {
  const upstream = await stubUpstream();
  const loaded = loadConfig({
    RELAY_UPSTREAM_URL: upstream.baseUrl,
    RELAY_UPSTREAM_KEY: OWNER_KEY,
    RELAY_MODELS: "stub/good-model,stub/second-model",
    RELAY_RPM: "50",
    RELAY_TPM: "50000",
    ...extraEnv,
  });
  assert.equal(loaded.error, undefined, loaded.error);
  const relay = await startRelay(loaded.config, 0, "127.0.0.1");
  try {
    return await fn({ relay, upstream });
  } finally {
    await close(relay.server);
    await close(upstream.server);
  }
}

test("the model list is served from env config without a key", async () => {
  await withRelay({}, async ({ relay }) => {
    const res = await fetch(`http://127.0.0.1:${relay.port}/v1/models`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.data.map((m) => m.id), ["stub/good-model", "stub/second-model"]);
    assert.equal(body.data[0].pricing.request, "0");
    assert.equal(JSON.stringify(body).includes(OWNER_KEY), false);
  });
});

test("non-streaming chat uses the owner key upstream and never echoes it", async () => {
  await withRelay({}, async ({ relay, upstream }) => {
    const res = await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // A client key is not part of this relay's protocol. It must not reach the upstream.
        Authorization: "Bearer user-supplied-placeholder",
      },
      body: JSON.stringify({
        model: "stub/good-model",
        messages: [{ role: "user", content: "Hello" }],
        max_tokens: 8,
      }),
    });
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.match(text, /OK from stub/);
    assert.equal(text.includes(OWNER_KEY), false);
    assert.equal(text.includes("user-supplied-placeholder"), false);
    assert.equal(upstream.state.auth.at(-1), `Bearer ${OWNER_KEY}`);
    assert.equal(upstream.state.models.at(-1), "stub/good-model");
  });
});

test("streaming chat passes SSE through and keeps the owner key private", async () => {
  await withRelay({}, async ({ relay }) => {
    const res = await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "stub/good-model",
        messages: [{ role: "user", content: "Say hello" }],
        stream: true,
        max_tokens: 8,
      }),
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/event-stream/);
    const text = await res.text();
    assert.match(text, /Hel/);
    assert.match(text, /lo/);
    assert.match(text, /\[DONE\]/);
    assert.equal(text.includes(OWNER_KEY), false);
  });
});

test("the per-IP request limit returns a clear 429 with retry-after", async () => {
  await withRelay({ RELAY_RPM: "1", RELAY_TPM: "50000" }, async ({ relay }) => {
    const one = await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "stub/good-model", messages: [{ role: "user", content: "one" }], max_tokens: 4 }),
    });
    assert.equal(one.status, 200);
    const two = await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "stub/good-model", messages: [{ role: "user", content: "two" }], max_tokens: 4 }),
    });
    assert.equal(two.status, 429);
    const retry = Number(two.headers.get("retry-after"));
    assert.ok(retry >= 1 && retry <= 60, `retry-after was ${retry}`);
    const body = await two.json();
    assert.equal(body.error.type, "rate_limit_error");
    assert.equal(body.error.code, "request_rate_limited");
    assert.equal(body.error.retry_after, retry);
    assert.match(body.error.message, /Try again in/i);
  });
});

test("request limits are isolated per client IP behind a trusted proxy", async () => {
  await withRelay({ RELAY_RPM: "1", RELAY_TPM: "50000", RELAY_TRUST_PROXY: "1" }, async ({ relay }) => {
    const call = (ip, text) => fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
      body: JSON.stringify({ model: "stub/good-model", messages: [{ role: "user", content: text }], max_tokens: 4 }),
    });
    assert.equal((await call("203.0.113.7", "one")).status, 200);
    assert.equal((await call("203.0.113.7", "two")).status, 429);
    assert.equal((await call("203.0.113.8", "three")).status, 200, "a different IP has its own bucket");
  });
});

test("the token budget also returns 429 rather than forwarding the request", async () => {
  await withRelay({ RELAY_RPM: "50", RELAY_TPM: "1" }, async ({ relay, upstream }) => {
    const res = await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "stub/good-model", messages: [{ role: "user", content: "this is too large for one token" }], max_tokens: 20 }),
    });
    assert.equal(res.status, 429);
    const body = await res.json();
    assert.equal(body.error.code, "token_rate_limited");
    assert.ok(Number(body.error.retry_after) >= 1);
    assert.equal(upstream.state.calls, 0, "a rejected request must not spend upstream quota");
  });
});

test("missing and unreachable owner configuration fail without leaking a key", async () => {
  const missing = loadConfig({
    RELAY_UPSTREAM_URL: "https://api.groq.com/openai/v1",
    RELAY_MODELS: "openai/gpt-oss-120b",
  });
  assert.match(missing.error || "", /RELAY_UPSTREAM_KEY/);
  assert.equal(JSON.stringify(missing).includes(OWNER_KEY), false);

  const loaded = loadConfig({
    RELAY_UPSTREAM_URL: "http://127.0.0.1:1/v1",
    RELAY_UPSTREAM_KEY: OWNER_KEY,
    RELAY_MODELS: "dead/model",
  });
  assert.equal(loaded.error, undefined);
  const relay = await startRelay(loaded.config, 0, "127.0.0.1");
  try {
    const res = await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "dead/model", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(res.status, 502);
    const text = await res.text();
    assert.match(text, /upstream_unreachable/);
    assert.equal(text.includes(OWNER_KEY), false);
  } finally {
    await close(relay.server);
  }
});

test("several upstreams can be configured at once with unique relay model ids", async () => {
  const first = await stubUpstream();
  const second = await stubUpstream();
  const loaded = loadConfig({
    RELAY_UPSTREAMS: JSON.stringify([
      {
        name: "first",
        baseUrl: first.baseUrl,
        apiKeyEnv: "FIRST_OWNER_KEY",
        models: [{ id: "shared/first-model", model: "first/model" }],
      },
      {
        name: "second",
        baseUrl: second.baseUrl,
        apiKeyEnv: "SECOND_OWNER_KEY",
        models: [{ id: "shared/second-model", model: "second/model" }],
      },
    ]),
    FIRST_OWNER_KEY: OWNER_KEY,
    SECOND_OWNER_KEY: `${OWNER_KEY}-two`,
    RELAY_RPM: "50",
    RELAY_TPM: "50000",
  });
  assert.equal(loaded.error, undefined, loaded.error);
  const relay = await startRelay(loaded.config, 0, "127.0.0.1");
  try {
    const models = await (await fetch(`http://127.0.0.1:${relay.port}/v1/models`)).json();
    assert.deepEqual(models.data.map((m) => m.id), ["shared/first-model", "shared/second-model"]);
    const res = await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "shared/second-model", messages: [{ role: "user", content: "route me" }] }),
    });
    assert.equal(res.status, 200);
    assert.equal(second.state.models.at(-1), "second/model");
    assert.equal(first.state.models.length, 0);
  } finally {
    await close(relay.server);
    await close(first.server);
    await close(second.server);
  }
});
