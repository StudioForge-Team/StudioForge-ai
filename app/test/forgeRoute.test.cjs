const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  FORGE_CHAT_BASE_URL,
  FORGE_CHAT_REPLY_RESERVE_TOKENS,
  FORGE_CHAT_SAMPLING,
  FORGE_TRANSPORT,
  forgeBusyError,
  forgeEngineDecision,
  forgeServedModelMatches,
  forgeThinkingDirective,
  isForgeProvider,
  resolveForgeChatSettings,
  resolveForgeEngineReply,
  withForgeThinking,
} = require("../dist-electron/forgeChat.js");
const { FREE_DEFAULT, freeDefaults } = require("../dist-electron/freeDefault.js");
const { keylessFallbackAfter, providerFallbackTargets } = require("../dist-electron/keylessFallback.js");
const { chatErrorEvent, ProviderBusyError } = require("../dist-electron/providerRetry.js");
const {
  FORGE_CHAT_CONTEXT,
  FORGE_CHAT_ENGINE_NAME,
  FORGE_CHAT_MODEL,
  FORGE_CHAT_NAME,
  FORGE_CHAT_REASONING,
  FORGE_CHAT_REQUEST_CONTEXT,
} = require("../dist-chat/forgeChatModel.js");
const { buildModelChoices, filterModelChoices, modelCursorFor } = require("../dist-chat/modelChoices.js");

test("Forge V1.0 is our branded model on the local engine on this PC", () => {
  assert.equal(FORGE_CHAT_MODEL, "forge-ai-v1.0");
  assert.equal(FORGE_CHAT_NAME, "Forge V1.0");
  assert.equal(FORGE_CHAT_ENGINE_NAME, FORGE_TRANSPORT.modelName);
  assert.equal(FORGE_CHAT_ENGINE_NAME, "Qwen2.5 Coder 1.5B");
  assert.equal(FORGE_TRANSPORT.providerId, "forge");
  assert.equal(FORGE_TRANSPORT.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(FORGE_CHAT_BASE_URL, FORGE_TRANSPORT.baseUrl);
  assert.equal(FORGE_TRANSPORT.model, "qwen2.5-coder-1.5b-instruct");
  assert.equal(FORGE_TRANSPORT.contextWindow, 16_384);
  assert.equal(FORGE_CHAT_REQUEST_CONTEXT, 16_384);
  assert.equal(FORGE_CHAT_CONTEXT, 5_000_000);
  assert.equal(FORGE_CHAT_REPLY_RESERVE_TOKENS, 4_608);
  assert.deepEqual(FORGE_CHAT_SAMPLING, {
    temperature: 0.7,
    top_p: 0.8,
    top_k: 20,
    repeat_penalty: 1.05,
    max_tokens: 3_584,
  });
  assert.deepEqual(FORGE_CHAT_REASONING.efforts, ["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
  assert.equal(FORGE_CHAT_REASONING.source, "model");
  assert.equal(FORGE_TRANSPORT.reasoning.efforts, undefined, "the local engine has no native effort ladder");
  assert.equal(isForgeProvider("forge"), true);
  assert.equal(isForgeProvider("kilo"), false);
  assert.equal(FREE_DEFAULT.providerId, "forge");
  assert.equal(FREE_DEFAULT.model, "forge-ai-v1.0");
  assert.equal(FREE_DEFAULT.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(FREE_DEFAULT.modelContext, 16_384);
  assert.equal(FREE_DEFAULT.modelVision, false);
  assert.equal(freeDefaults().modelContext, FORGE_TRANSPORT.contextWindow);
});

test("a saved Forge V1.0 selection resolves to the local engine route and keeps its name", () => {
  const saved = {
    providerId: "forge",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "forge-ai-v1.0",
    modelName: "Forge V1.0",
    thinking: "high",
    modelReasoning: { supported: true, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"], defaultEffort: "high", source: "model" },
    modelContext: 1_000_000,
    modelVision: true,
  };
  const route = resolveForgeChatSettings(saved);
  assert.equal(route.providerId, "forge");
  assert.equal(route.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(route.model, "qwen2.5-coder-1.5b-instruct");
  assert.equal(route.modelName, "Forge V1.0", "the picker and notices keep the Forge V1.0 name");
  assert.equal(route.modelContext, 16_384);
  assert.equal(route.modelVision, false);
  assert.deepEqual(route.modelReasoning, saved.modelReasoning);
  assert.equal(route.thinking, "high");
  const other = { providerId: "kilo", model: "nvidia/nemotron-3.5-super-vl:free" };
  assert.equal(resolveForgeChatSettings(other), other, "other models pass through unchanged");
});

test("Forge AI has one declared engine and rejects a different reported model", () => {
  assert.equal(forgeServedModelMatches("qwen2.5-coder-1.5b-instruct"), true);
  assert.equal(forgeServedModelMatches("qwen2.5-coder-1.5b-instruct-q4_k_m"), true);
  assert.equal(forgeServedModelMatches("stepfun/step-5-preview"), false);
  assert.equal(forgeServedModelMatches(""), false);
  assert.equal(forgeEngineDecision(undefined, false), "accept");
  assert.equal(forgeEngineDecision("qwen2.5-coder-1.5b-instruct", false), "accept");
  assert.equal(forgeEngineDecision("stepfun/step-5-preview", false), "retry");
  assert.equal(forgeEngineDecision("stepfun/step-5-preview", true), "fallback");
});

test("Forge retries a named wrong engine once and mentions a substitute", async () => {
  let beforeRetry = 0;
  let fallback = 0;
  const recovered = await resolveForgeEngineReply(
    { model: "stepfun/step-5-preview" },
    async () => ({ model: "qwen2.5-coder-1.5b-instruct" }),
    () => { beforeRetry += 1; },
    () => { fallback += 1; },
  );
  assert.equal(recovered.model, "qwen2.5-coder-1.5b-instruct");
  assert.equal(beforeRetry, 1);
  assert.equal(fallback, 0);
  let fallbackModel = "";
  const substitute = await resolveForgeEngineReply(
    { model: "stepfun/step-5-preview" },
    async () => ({ model: "stepfun/step-5-preview" }),
    () => undefined,
    (model) => { fallback += 1; fallbackModel = model ?? ""; },
  );
  assert.equal(substitute.model, "stepfun/step-5-preview");
  assert.equal(fallback, 1);
  assert.equal(fallbackModel, "stepfun/step-5-preview");
});

test("Forge's chosen level changes its own instructions, not a provider field", () => {
  assert.equal(forgeThinkingDirective("auto"), "");
  assert.match(forgeThinkingDirective("max"), /maximum care/i);
  const messages = [
    { role: "system", content: "Base instructions." },
    { role: "user", content: "Build it." },
  ];
  const withMax = withForgeThinking(messages, "max");
  assert.match(withMax[0].content, /Forge V1\.0 reasoning level: max\./);
  assert.equal(withMax[1].content, "Build it.");
  assert.equal(messages[0].content, "Base instructions.", "the saved conversation is not changed");
  assert.equal(withForgeThinking(messages, "auto"), messages);
});

test("Forge V1.0 sampling fields reach the local request body without a reasoning_effort", () => {
  const { buildChatRequestBody } = require("../dist-electron/chatRequest.js");
  const body = JSON.parse(buildChatRequestBody({
    model: FORGE_TRANSPORT.model,
    messages: [{ role: "user", content: "hi" }],
    stream: true,
    sampling: FORGE_CHAT_SAMPLING,
    reasoning: { supported: true, source: "model" },
    thinking: "max",
  }));
  assert.equal(body.temperature, 0.7);
  assert.equal(body.top_p, 0.8);
  assert.equal(body.top_k, 20);
  assert.equal(body.repeat_penalty, 1.05);
  assert.equal(body.max_tokens, 3_584);
  assert.equal(Object.hasOwn(body, "reasoning_effort"), false, "Forge's local level stays in its prompt");
  const plain = JSON.parse(buildChatRequestBody({ model: "m", messages: [{ role: "user", content: "hi" }], stream: true }));
  assert.equal(Object.hasOwn(plain, "temperature"), false, "other models keep provider defaults");
  assert.equal(Object.hasOwn(plain, "max_tokens"), false);
});

test("a Forge busy error keeps the normal 30s busy card", () => {
  const noWait = new ProviderBusyError("Forge V1.0's local engine is busy.");
  const busy = forgeBusyError(noWait);
  const event = chatErrorEvent(busy, busy.message);
  assert.equal(event.code, "busy");
  assert.equal(event.retrySeconds, 30);
  const withWait = new ProviderBusyError("Forge V1.0's local engine is busy.", 47);
  assert.equal(forgeBusyError(withWait), withWait);
  assert.equal(chatErrorEvent(withWait, withWait.message).retrySeconds, 47);
});

test("the teacher prompt describes Forge V1.0 as StudioForge's assistant with local lesson memory", () => {
  const { buildForgeChatTeacherMessages } = require("../dist-electron/forgeChatTeacher.js");
  const messages = buildForgeChatTeacherMessages({
    user: "How do I save coins?",
    assistant: "Use a server Script with DataStoreService in pcall, and test a rejoin.",
  });
  assert.match(
    messages[0].content,
    /You are the teacher model for Forge V1\.0, StudioForge's Roblox coding assistant\./,
  );
  assert.match(messages[0].content, /local lesson memory/);
  assert.doesNotMatch(messages[0].content, /small local Roblox coding model/);
});

test("the Forge V1.0 picker row is branded local AI on this PC, never a free remote route", () => {
  const choices = buildModelChoices([], {}, { providerId: "forge", model: "forge-ai-v1.0" }, { brandForge: true });
  assert.equal(choices.length, 1);
  const row = choices[0];
  assert.equal(row.key, `forge${String.fromCharCode(0)}forge-ai-v1.0`);
  assert.equal(row.providerId, "forge");
  assert.equal(row.providerName, "Forge AI");
  assert.equal(row.providerLabel, "Forge AI");
  assert.equal(row.label, "Forge V1.0");
  assert.equal(row.tier, "powerful", "Forge V1.0 leads the Powerful section");
  assert.equal(row.model.free, true);
  assert.equal(row.model.vision, false);
  assert.equal(row.contextWindow, 16_384);
  assert.equal(row.facts.strengths, "local AI · 16K context · runs on this PC");
  assert.match(row.searchText, /local ai/);
  assert.match(row.searchText, /qwen2\.5 coder/);
  assert.doesNotMatch(row.searchText, /free remote ai|free keyless|may train on prompts/);
  assert.equal(filterModelChoices(choices, "local ai")[0]?.providerId, "forge");
  assert.equal(modelCursorFor(choices, { providerId: "forge", model: "forge-ai-v1.0" }), 0);
});

test("the chat loop runs Forge V1.0 only on the local engine and gates every route", () => {
  const root = path.join(__dirname, "..");
  const main = fs.readFileSync(path.join(root, "electron", "main.ts"), "utf8");
  const engine = fs.readFileSync(path.join(root, "electron", "localForgeEngine.ts"), "utf8");
  const app = fs.readFileSync(path.join(root, "src", "App.tsx"), "utf8");
  const preloadSrc = fs.readFileSync(path.join(root, "electron", "preload.ts"), "utf8");
  const guardSrc = fs.readFileSync(path.join(root, "electron", "ipcGuard.ts"), "utf8");
  const senderSrc = fs.readFileSync(path.join(root, "electron", "ipcSender.ts"), "utf8");
  assert.match(main, /^import "\.\/ipcGuard";/m, "the IPC sender guard loads before every handler module");
  assert.match(guardSrc, /installIpcSenderGuard\(\);\s*$/, "the guard installs itself on load");
  assert.match(guardSrc, /guardIpcHandle\(ipcMain\.handle\.bind\(ipcMain\) as IpcHandle, RENDERER_INDEX, devUrl\)/, "every ipcMain.handle call is wrapped");
  assert.match(senderSrc, /isTrustedRendererUrl\(event\?\.senderFrame\?\.url \?\? "", rendererIndex, devUrl\)/);
  assert.match(main, /const rendererIndex = RENDERER_INDEX;/, "navigation trust and IPC trust use one renderer path");
  assert.match(main, /if \(isForgeProvider\(s\.providerId\)\) \{\s+try \{\s+await ensureLocalForgeEngine\(\);\s+\} catch \(err\) \{\s+return send\(\{ type: "error", code: "local"/);
  assert.match(main, /if \(isForgeProvider\(providerId\)\) \{\s+\/\/ Forge V1\.0 runs only on the local engine on this PC[^\n]*\n\s+try \{\s+await ensureLocalForgeEngine\(\);/, "the provider test starts the local engine too");
  assert.match(main, /if \(isForgeProvider\(s\.providerId\)\) \{\s+s = resolveForgeChatSettings\(s\);/);
  assert.match(main, /reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS/);
  assert.doesNotMatch(main, /fetch\(`\$\{FORGE_TRANSPORT\.baseUrl\}/, "the Forge URL is only used through the gated route");
  assert.match(
    main,
    /requireChatBaseUrl\(s\.providerId, baseUrl, \{ relayUrl: RELAY_URL, forgeLocalUrl: FORGE_TRANSPORT\.baseUrl \}\)/,
    "every chat round passes the route gate",
  );
  assert.match(
    main,
    /requireChatBaseUrl\(providerId, baseUrl, \{ relayUrl: RELAY_URL, forgeLocalUrl: FORGE_TRANSPORT\.baseUrl \}\)/,
    "provider tests pass the same route gate",
  );
  assert.match(main, /sampling: o\.sampling && forgeTurn \? FORGE_CHAT_SAMPLING : undefined/);
  assert.match(main, /let requestConvo = forgeTurn \? withForgeThinking\(convo, forgeThinking\) : convo;/);
  assert.match(main, /reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS/);
  assert.match(main, /reserveTokens: forgeProfile \? FORGE_CHAT_REPLY_RESERVE_TOKENS : undefined/, "older-chat recall uses the Forge reply reserve");
  assert.match(
    main,
    /const fitOptions = \{ extraTokens: toolTokenCost, \.\.\.\(forgeTurn \? \{ reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS \} : \{\}\) \};/,
    "the loop pre-fit uses the Forge reply reserve too",
  );
  assert.match(main, /resolveForgeEngineReply\(/);
  assert.match(main, /if \(isForgeProvider\(s\.providerId\)\) throw forgeBusyError\(err\);/);
  assert.match(main, /const online = isForgeProvider\(s\.providerId\) \? true : await waitForNetwork\(signal, send\);/);
  assert.match(main, /void ensureLocalForgeEngine\(\)\.catch\(\(\) => undefined\);/);
  assert.match(main, /stopLocalForgeEngine\(\);/);
  assert.match(main, /FORGE_TRANSPORT\.contextWindow/);
  assert.doesNotMatch(main, /Forge V1\.0 runs on our free remote AI route/);
  assert.doesNotMatch(main, /if \(isForgeProvider\(providerId\)\) \{\s+return \{ ok: false, code: "route"/);
  assert.doesNotMatch(main, /providerId === "ollama"|providerId === "lmstudio"/);
  assert.match(engine, /LOCAL_FORGE_CHAT_PORT = 11435/);
  assert.match(engine, /LOCAL_FORGE_TEACHER_PORT = 11436/);
  assert.match(engine, /export async function ensureLocalForgeEngine/);
  assert.match(engine, /export function stopLocalForgeEngine/);
  assert.match(engine, /export async function ensureLocalTeacherEngine/);
  assert.match(engine, /LLAMA_API_KEY: key/, "both local engine ports get the per-user key by environment");
  assert.match(engine, /could not write its local engine key file/, "the engine refuses to start without its key");
  assert.match(engine, /randomBytes\(32\)/, "the engine key has 256 bits of randomness");
  assert.doesNotMatch(engine, /--api-key/, "the key never travels as a command-line argument");
  assert.match(main, /readLocalForgeEngineKey\(\)/, "Forge requests send the per-user engine key");
  assert.doesNotMatch(preloadSrc, /local-engine\.key|localForgeEngineKey/, "the engine key stays in the main process");
  // The discard event stays handled so an old buffered engine signal cannot paint text.
  assert.match(app, /e\.type === "discard"/);
  assert.match(app, /pendingStream\.current = \{ text: "", reasoning: "" \}/);
  assert.match(app, /content: "", reasoning: ""/);
});

test("Forge's virtual id never reaches a remote fallback; remote routes still cover each other", () => {
  assert.deepEqual(providerFallbackTargets("forge"), []);
  assert.equal(keylessFallbackAfter("forge", new Error("fetch failed")), null);
  assert.equal(keylessFallbackAfter("kilo", new Error("fetch failed")).providerId, "llm7");
  assert.equal(keylessFallbackAfter("ollama", new Error("fetch failed")), null);
});
