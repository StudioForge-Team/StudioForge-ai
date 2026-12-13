const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  FORGE_TRANSPORT,
  forgeEngineDecision,
  forgeBusyError,
  forgeReplyModelMismatch,
  forgeServedModelMatches,
  resolveForgeEngineReply,
} = require("../dist-electron/forgeChat.js");
const { keylessFallbackAfter, providerFallbackTargets } = require("../dist-electron/keylessFallback.js");
const { chatErrorEvent, ProviderBusyError } = require("../dist-electron/providerRetry.js");
const { FORGE_CHAT_ENGINE_NAME, FORGE_CHAT_MODEL } = require("../dist-chat/forgeChatModel.js");

test("Forge AI has one declared engine and rejects a different reported model", () => {
  assert.equal(FORGE_CHAT_MODEL, "forge-ai-v1.0");
  assert.equal(FORGE_TRANSPORT.model, "qwen2.5-coder-1.5b-instruct");
  assert.equal(FORGE_CHAT_ENGINE_NAME, FORGE_TRANSPORT.modelName);
  assert.equal(forgeServedModelMatches("qwen2.5-coder-1.5b-instruct"), true);
  assert.equal(forgeServedModelMatches("qwen2.5-coder-1.5b-instruct-q4_k_m"), true);
  assert.equal(forgeServedModelMatches("stepfun/step-5-preview"), false);
  assert.equal(forgeServedModelMatches(""), false);
  assert.equal(forgeReplyModelMismatch("stepfun/step-5-preview"), true);
  assert.equal(forgeReplyModelMismatch("qwen2.5-coder-1.5b-instruct"), false);
  assert.equal(forgeReplyModelMismatch(undefined), true);
});

test("Forge retries a named wrong engine once and accepts an unnamed route", async () => {
  assert.equal(forgeEngineDecision(undefined, false), "accept");
  assert.equal(forgeEngineDecision("", false), "accept");
  assert.equal(forgeEngineDecision("qwen2.5-coder-1.5b-instruct", false), "accept");
  assert.equal(forgeEngineDecision("stepfun/step-5-preview", false), "retry");
  assert.equal(forgeEngineDecision("stepfun/step-5-preview", true), "fallback");

  const first = { model: "stepfun/step-5-preview" };
  let beforeRetry = 0;
  let fallback = 0;
  const recovered = await resolveForgeEngineReply(
    first,
    async () => ({ model: "qwen2.5-coder-1.5b-instruct" }),
    () => { beforeRetry += 1; },
    () => { fallback += 1; },
  );
  assert.equal(recovered.model, "qwen2.5-coder-1.5b-instruct");
  assert.equal(beforeRetry, 1);
  assert.equal(fallback, 0);

  let fallbackModel = "";
  const substitute = await resolveForgeEngineReply(
    first,
    async () => ({ model: "stepfun/step-5-preview" }),
    () => undefined,
    (model) => { fallback += 1; fallbackModel = model ?? ""; },
  );
  assert.equal(substitute.model, "stepfun/step-5-preview");
  assert.equal(fallback, 1);
  assert.equal(fallbackModel, "stepfun/step-5-preview");
});

test("Forge AI never switches to a keyless fallback model", () => {
  assert.deepEqual(providerFallbackTargets("forge"), []);
  assert.equal(keylessFallbackAfter("forge", new Error("fetch failed")), null);
  assert.equal(keylessFallbackAfter("forge", new Error("network timeout")), null);
});

test("a Forge busy error keeps the normal 30s busy card", () => {
  const noWait = new ProviderBusyError("Forge AI V1.0 is busy or unavailable.");
  const busy = forgeBusyError(noWait);
  const event = chatErrorEvent(busy, busy.message);
  assert.equal(event.code, "busy");
  assert.equal(event.retrySeconds, 30);

  const withWait = new ProviderBusyError("Forge AI V1.0 is busy or unavailable.", 47);
  assert.equal(forgeBusyError(withWait), withWait);
  assert.equal(chatErrorEvent(withWait, withWait.message).retrySeconds, 47);
});

test("the chat loop rejects a wrong Forge reply and clears the whole stream", () => {
  const root = path.join(__dirname, "..");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");
  const app = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  assert.match(main, /resolveForgeEngineReply\(/);
  assert.match(main, /retrying once/);
  assert.match(main, /may be weaker/);
  assert.doesNotMatch(main, /Forge AI's free route is busy\. This reply uses/);
  assert.doesNotMatch(main, /retryForgeBusyOnce\(|retrying automatically/);
  assert.match(main, /send\(\{ type: "discard" \}\)/);
  assert.match(app, /e\.type === "discard"/);
  assert.match(app, /pendingStream\.current = \{ text: "", reasoning: "" \}/);
  assert.match(app, /content: "", reasoning: ""/);
});
