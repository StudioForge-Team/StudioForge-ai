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

test("Forge V1.0 is StudioForge's own student model on this PC, never Qwen", () => {
  assert.equal(FORGE_CHAT_MODEL, "forge-ai-v1.0");
  assert.equal(FORGE_CHAT_NAME, "Forge V1.0");
  assert.equal(FORGE_CHAT_ENGINE_NAME, FORGE_TRANSPORT.modelName);
  assert.equal(FORGE_CHAT_ENGINE_NAME, "StudioForge own model");
  assert.doesNotMatch(FORGE_CHAT_ENGINE_NAME, /qwen/i);
  assert.equal(FORGE_TRANSPORT.providerId, "forge");
  assert.equal(FORGE_TRANSPORT.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(FORGE_CHAT_BASE_URL, FORGE_TRANSPORT.baseUrl);
  assert.equal(FORGE_TRANSPORT.model, "forge-own-v1");
  assert.doesNotMatch(FORGE_TRANSPORT.model, /qwen/i);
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
  assert.deepEqual(FORGE_CHAT_REASONING.efforts, ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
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
    modelReasoning: { supported: true, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"], defaultEffort: "high", source: "model" },
    modelContext: 1_000_000,
    modelVision: true,
  };
  const route = resolveForgeChatSettings(saved);
  assert.equal(route.providerId, "forge");
  assert.equal(route.baseUrl, "http://127.0.0.1:11435/v1");
  assert.equal(route.model, "forge-own-v1");
  assert.doesNotMatch(route.model, /qwen/i, "Qwen is only the teacher, never the Forge chat model");
  assert.equal(route.modelName, "Forge V1.0", "the picker and notices keep the Forge V1.0 name");
  assert.equal(route.modelContext, 16_384);
  assert.equal(route.modelVision, false);
  assert.deepEqual(route.modelReasoning, saved.modelReasoning);
  assert.equal(route.thinking, "high");
  const other = { providerId: "kilo", model: "nvidia/nemotron-3.5-super-vl:free" };
  assert.equal(resolveForgeChatSettings(other), other, "other models pass through unchanged");
});

test("Forge AI has one declared engine and rejects a different reported model", () => {
  assert.equal(forgeServedModelMatches("forge-own-v1"), true);
  assert.equal(forgeServedModelMatches("forge-own-v1@1"), true);
  assert.equal(forgeServedModelMatches("qwen2.5-coder-1.5b-instruct"), false, "Qwen is the teacher, so it is never accepted as Forge chat");
  assert.equal(forgeServedModelMatches("stepfun/step-5-preview"), false);
  assert.equal(forgeServedModelMatches(""), false);
  assert.equal(forgeEngineDecision(undefined, false), "accept");
  assert.equal(forgeEngineDecision("forge-own-v1", false), "accept");
  assert.equal(forgeEngineDecision("qwen2.5-coder-1.5b-instruct", false), "retry", "Qwen answering Forge chat is a wrong engine");
  assert.equal(forgeEngineDecision("stepfun/step-5-preview", false), "retry");
  assert.equal(forgeEngineDecision("stepfun/step-5-preview", true), "fallback");
});

test("Forge retries a named wrong engine once and mentions a substitute", async () => {
  let beforeRetry = 0;
  let fallback = 0;
  const recovered = await resolveForgeEngineReply(
    { model: "stepfun/step-5-preview" },
    async () => ({ model: "forge-own-v1" }),
    () => { beforeRetry += 1; },
    () => { fallback += 1; },
  );
  assert.equal(recovered.model, "forge-own-v1");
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
  assert.match(forgeThinkingDirective("max"), /retry fixes/i);
  assert.match(forgeThinkingDirective("high"), /Think longer[\s\S]*run focused tests/i);
  assert.match(forgeThinkingDirective("medium"), /test/i);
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

test("Forge V1.0 never shows the remote-provider waiting notice", () => {
  const {
    PROVIDER_WAITING_NOTICE,
    FORGE_WAITING_NOTICE,
    FORGE_THINKING_NOTICE,
    FORGE_LOADING_NOTICE,
    startWaitingNotice,
    startStallMessage,
  } = require("../dist-electron/forgeChat.js");
  assert.equal(PROVIDER_WAITING_NOTICE, "Waiting for the provider to start replying… Press Stop to cancel.");
  assert.equal(startWaitingNotice("kilo"), PROVIDER_WAITING_NOTICE, "remote providers keep the generic waiting notice");
  assert.equal(startWaitingNotice("forge"), FORGE_WAITING_NOTICE);
  for (const line of [FORGE_WAITING_NOTICE, FORGE_THINKING_NOTICE, FORGE_LOADING_NOTICE]) {
    assert.doesNotMatch(line, /provider/i, "Forge V1.0 runs on this PC, so its notices never name a provider");
    assert.match(line, /^Forge V1\.0 /);
    assert.match(line, /this PC/);
  }
  assert.match(FORGE_WAITING_NOTICE, /Press Stop to cancel\.$/);
  assert.match(FORGE_THINKING_NOTICE, /Forge V1\.0 is thinking on this PC/);
  assert.match(FORGE_LOADING_NOTICE, /Forge V1\.0 is starting its own model on this PC/);
  assert.match(startStallMessage("forge", 120_000), /^Forge V1\.0 did not start replying within 120 seconds on this PC\./);
  assert.doesNotMatch(startStallMessage("forge", 120_000), /provider/i);
  assert.equal(
    startStallMessage("kilo", 120_000),
    "The provider did not start responding within 120 seconds. Choose another model and try again.",
  );
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  assert.doesNotMatch(main, /Waiting for the provider to start replying/, "the generic waiting notice lives only in the shared helper");
  assert.match(main, /send\(\{ type: "status", message: startNotice \}\)/, "the 12-second notice text comes from the selected model");
  assert.match(main, /startWaitingNotice\(s\.providerId\)/);
  assert.match(main, /startStallMessage\(s\.providerId, startupMs\)/);
  assert.match(main, /if \(forgeTurn\) send\(\{ type: "status", message: FORGE_THINKING_NOTICE \}\);/);
  assert.match(main, /Forge V1\.0's local engine rejected the request/, "a failed local Forge request names its own engine, not a provider");
  const { rejectedRequestMessage, replyTimeoutMessage, invalidCompletionMessage } = require("../dist-electron/forgeChat.js");
  assert.equal(rejectedRequestMessage("forge", 400, "bad"), "Forge V1.0's local engine rejected the request (HTTP 400). bad");
  assert.equal(rejectedRequestMessage("kilo", 400, "bad"), "The provider rejected the chat request (HTTP 400). bad");
  for (const line of [replyTimeoutMessage("forge"), invalidCompletionMessage("forge")]) {
    assert.doesNotMatch(line, /provider/i, "Forge V1.0 error text on the fallback paths never names a provider");
    assert.match(line, /^Forge V1\.0/);
  }
  assert.match(replyTimeoutMessage("kilo"), /^The provider did not finish its non-streaming reply in time/);
  assert.match(invalidCompletionMessage("kilo"), /^The provider returned invalid completion data/);
  assert.doesNotMatch(main, /`The provider rejected the chat request/, "the rejected-request text comes from the model-specific helper");
  assert.doesNotMatch(main, /"The provider did not finish its non-streaming reply/, "the timeout text comes from the model-specific helper");
  assert.doesNotMatch(main, /"The provider returned invalid completion data/, "the invalid-data text comes from the model-specific helper");
  const { explainError } = require("../dist-electron/errorCause.js");
  const stallCause = explainError(startStallMessage("forge", 120_000));
  assert.equal(stallCause.source, "app");
  assert.doesNotMatch(`${stallCause.cause} ${stallCause.next}`, /provider/i, "the Forge start-deadline card never names a provider");
  const busyCause = explainError("Forge V1.0's local engine is busy. Try again in 47 seconds.", 47);
  assert.equal(busyCause.retrySeconds, 47);
  assert.equal(busyCause.source, "app");
  assert.doesNotMatch(`${busyCause.cause} ${busyCause.next}`, /provider/i);
  const engineCause = explainError("Forge V1.0's local engine hit an error on this PC. Try again.");
  assert.equal(engineCause.source, "app");
  assert.doesNotMatch(`${engineCause.cause} ${engineCause.next}`, /provider/i);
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
  assert.match(row.searchText, /own model/);
  assert.doesNotMatch(row.searchText, /qwen/);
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
  assert.match(
    main,
    /if \(isForgeProvider\(s\.providerId\)\) \{\s+\/\/[^\n]*\n\s+send\(\{ type: "status", message: FORGE_LOADING_NOTICE \}\);\s+try \{\s+await ensureLocalForgeEngine\(\);\s+\} catch \(err\) \{\s+return send\(\{ type: "error", code: "local"/,
    "Forge V1.0 names its own local model while its engine starts",
  );
  assert.match(main, /if \(isForgeProvider\(providerId\)\) \{\s+\/\/ Forge V1\.0 runs only on StudioForge's own model on this PC[^\n]*\n\s+try \{\s+await ensureLocalForgeEngine\(\);/, "the provider test starts the own-model engine too");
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
  assert.match(main, /let requestConvo = forgeTurn \? withForgeThinking\(convo, forgeThinking, systemExtra\) : convo;/);
  assert.match(main, /reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS/);
  assert.match(main, /reserveTokens: forgeProfile \? FORGE_CHAT_REPLY_RESERVE_TOKENS : undefined/, "older-chat recall uses the Forge reply reserve");
  assert.match(
    main,
    /const fitOptions = \{ extraTokens: toolTokenCost, \.\.\.\(forgeTurn \? \{ reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS \} : \{\}\) \};/,
    "the loop pre-fit uses the Forge reply reserve too",
  );
  assert.match(main, /resolveForgeEngineReply\(/);
  assert.match(main, /if \(isForgeProvider\(s\.providerId\)\) throw forgeBusyError\(err\);/);
  assert.match(main, /const forgeRetry = isForgeProvider\(s\.providerId\);\s+const online = forgeRetry \? true : await waitForNetwork\(signal, send\);/);
  assert.match(main, /void ensureLocalForgeEngine\(\)\.catch\(\(\) => undefined\);/);
  assert.match(main, /stopLocalForgeEngine\(\);/);
  assert.match(main, /FORGE_TRANSPORT\.contextWindow/);
  assert.doesNotMatch(main, /Forge V1\.0 runs on our free remote AI route/);
  assert.doesNotMatch(main, /if \(isForgeProvider\(providerId\)\) \{\s+return \{ ok: false, code: "route"/);
  assert.doesNotMatch(main, /providerId === "ollama"|providerId === "lmstudio"/);
  assert.match(engine, /LOCAL_FORGE_CHAT_PORT = 11435/);
  assert.match(engine, /LOCAL_FORGE_TEACHER_PORT = 11436/);
  assert.match(engine, /LOCAL_FORGE_STUDENT_ALIAS = "forge-own-v1"/, "port 11435 serves StudioForge's own model");
  assert.match(engine, /forge_student_server\.py/, "chat runs the own student model server, not llama.cpp");
  assert.match(engine, /export async function ensureLocalForgeEngine/);
  assert.match(engine, /export function stopLocalForgeEngine/);
  assert.match(engine, /export async function ensureLocalTeacherEngine/);
  assert.match(engine, /STUDIOFORGE_ENGINE_KEY: key/, "the own-model server gets the per-user key by environment");
  assert.match(engine, /LLAMA_API_KEY: key/, "the Qwen teacher engine gets the per-user key by environment");
  assert.doesNotMatch(engine, /purpose: "chat"/, "chat no longer plans a llama.cpp Qwen engine");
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

test("Forge V1.0 auto-searches and learns an unseen question, and never shows provider wording", () => {
  const { isForgeUnseenReply } = require("../dist-electron/forgeChat.js");
  const { explainError } = require("../dist-electron/errorCause.js");
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  assert.equal(
    isForgeUnseenReply('I am built for Roblox and Luau help, simple logic problems, and questions about our chat, so I do not keep a local reference entry for "nah". Ask me to search the web for "nah" and StudioForge Search will look it up with source links.'),
    true,
  );
  assert.equal(
    isForgeUnseenReply('I do not have a local lesson or Roblox/Lua reference entry about "x" yet, so I cannot give you a reliable answer from my own knowledge.'),
    true,
  );
  for (const line of [
    'I do not have a local lesson or reference entry for widgets and gadgets yet, so I will not guess. Ask me to search the web for widgets and gadgets.',
    'I do not have a complete script for this request in my local lessons yet, so I will not guess at code. Tell me the exact behavior you want, or ask me to search the web for "widget".',
    'I do not have a local lesson that builds "a custom widget" yet, so I will not invent code that may not work.',
    'Looking up "zzzqx" in StudioForge Search.',
    'I am not sure about "who won the world cup in 2022" from what I know offline. If you want, ask me to search the web for "who won the world cup in 2022" and I will look it up with sources.',
    'I do not have a reliable answer about "parent mean" yet. Try saying it in another way, or ask me to search the web for "parent mean" and I will look it up with sources.',
    'I do not have a reliable script for "warp drive" yet, so I will not invent code that may not work. I understand the request as: how do I build a warp drive in Roblox?.',
    'I do not have a complete working script for this part yet. I understand the request as: make a zipper. Ask me to search the web for "zipper".',
  ]) {
    assert.equal(isForgeUnseenReply(line), true, `an unseen-knowledge fallback must trigger the automatic lookup: ${line}`);
  }
  assert.equal(
    isForgeUnseenReply('That one has no single best answer — it depends on what you want. Tell me your goal and I will give you a clear pick, or ask me to search the web for "best pizza topping".'),
    false,
    "a free-form opinion answer that offers a web search is a real answer, so it must not trigger a web search",
  );
  assert.equal(
    isForgeUnseenReply('"cat" is a noun that means feline mammal usually having thick soft fur.'),
    false,
    "a wordbook answer is a real answer, so it must not trigger a web search",
  );
  assert.equal(
    isForgeUnseenReply('"zzzqx" means hello.'),
    false,
    "a word taught in chat is a real answer, so it must not trigger a web search",
  );
  assert.equal(
    isForgeUnseenReply('I do not know the word "zzzqx" yet. StudioForge Search will look it up now and save what it finds as a lesson.'),
    false,
    "the old refusal line is gone from the engine, so the app must not search on it",
  );
  assert.equal(
    isForgeUnseenReply('I could not find a clear step-by-step calculation in "start with 20". Tell me the starting amount and each change in order, or ask me to search the web for it.'),
    false,
    "a logic question asks for the missing values instead of web searching",
  );
  assert.equal(isForgeUnseenReply("Place this server Script in ServerScriptService.\n```lua\nprint('ok')\n```"), false);
  assert.equal(isForgeUnseenReply("No worries at all! Just let me know if you need anything else."), false);
  const { forgeWebLessonText } = require("../dist-electron/forgeChat.js");
  const cleaned = forgeWebLessonText(
    'StudioForge Search results for "ocean":\n\nThe ocean is the body of salt water that covers about 70.8% of Earth. [1]\n\nKey points:\n- Oceanian zone noise\n\nSources:\n1. Ocean — Wikipedia: https://en.wikipedia.org/wiki/Ocean\n\nStudioForge Search used local index, Wikipedia. Open a source link to read more.',
  );
  assert.equal(
    cleaned,
    "The ocean is the body of salt water that covers about 70.8% of Earth. [1]\n\nSources:\n1. Ocean — Wikipedia: https://en.wikipedia.org/wiki/Ocean",
    "a saved web lesson keeps the cited lead and sources, without the search report wrapper or noisy bullets",
  );
  assert.equal(
    forgeWebLessonText('The ocean is the body of salt water that covers about 70.8% of Earth. [[1]](https://en.wikipedia.org/wiki/Ocean)'),
    'The ocean is the body of salt water that covers about 70.8% of Earth. [[1]](https://en.wikipedia.org/wiki/Ocean)',
    "a summarized web answer with inline source links is saved as it is",
  );
  // The Forge call site names Forge V1.0 itself, so the remote-provider wait text can never show.
  assert.match(main, /forgeTurn \? FORGE_WAITING_NOTICE : startWaitingNotice\(s\.providerId\)/);
  assert.match(main, /forgeTurn \? startStallMessage\(FORGE_CHAT_PROVIDER, startupMs\) : startStallMessage\(s\.providerId, startupMs\)/);
  // An unseen Forge reply runs StudioForge Search at once when the ask is a real lookup (not
  // small talk, a Forge question, a build order or a local question) and saves the cited answer.
  assert.match(
    main,
    /const searchHandshake = forgeSearchHandshakeQuery\(result\.text\);\s*if \(forgeTurn && isForgeUnseenReply\(result\.text\) && \(wantsAutoWebSearch\(latestRequest\) \|\| searchHandshake\) && !isForgeChatLocalQuestion\(latestRequest\)\)/,
    "an explicit search/weather handshake from Forge V1.0 runs StudioForge Search even when the request wording alone would not trigger auto search",
  );
  assert.match(main, /const searchRequest = searchHandshake \|\| latestRequest;/, "the handshake query is the search request, so 'weather in Paris' reaches the weather path");
  assert.match(main, /found = await searchWeb\(searchRequest, \{/, "StudioForge Search runs on the handshake query");
  const { isForgeSearchHandshake, forgeSearchHandshakeQuery } = require("../dist-electron/forgeChat.js");
  assert.equal(forgeSearchHandshakeQuery('Looking up "weather in Paris" in StudioForge Search.'), "weather in Paris");
  assert.equal(forgeSearchHandshakeQuery('Looking up "Roblox news" in StudioForge Search.'), "Roblox news");
  assert.equal(forgeSearchHandshakeQuery("I am not sure about x."), "");
  assert.equal(forgeSearchHandshakeQuery('Place code.\n```lua\nprint("Looking up \\"x\\" in StudioForge Search.")\n```'), "");
  assert.equal(isForgeSearchHandshake('Looking up "Roblox news" in StudioForge Search.'), true);
  assert.equal(isForgeSearchHandshake('Looking up "weather in Tokyo" in StudioForge Search.'), true);
  assert.equal(isForgeSearchHandshake('Looking up "weather in Paris" in StudioForge Search.\n\nExtra text'), false, "a handshake is the whole reply");
  assert.equal(isForgeSearchHandshake('I am not sure about "x" from what I know offline. Ask me to search the web for "x".'), false);
  assert.equal(isForgeSearchHandshake('Place this server Script.\n```lua\nprint("Looking up \\"x\\" in StudioForge Search.")\n```'), false, "a script reply is not a handshake");
  assert.match(main, /found = await searchWeb\(searchRequest, \{/);
  assert.match(main, /rememberForgeChatTurn\(turnQuestion, lessonText\) !== null/);
  assert.match(main, /saved as a lesson/);
  assert.match(main, /found no clear source to cite for "\$\{query\}", so I will not guess/);
  assert.match(main, /const learnedText = forgeWebLessonText\(webAnswer\) \|\| webAnswer;/);
  assert.match(main, /rememberForgeChatTurn\(turnQuestion, learnedText\)/);
  assert.match(main, /rememberForgeChatWordAnswer\(latestRequest, lessonText\)/);
  assert.match(main, /const memoryCommand = forgeProfile \? handleForgeChatMemoryCommand\(latestRequest\) : null;/);
  assert.match(main, /import \{ handleForgeChatMemoryCommand, isForgeChatLocalQuestion, rememberForgeChatWordAnswer \} from "\.\/forgeChatMemory"/);
  assert.match(main, /if \(forgeProfile && wantsDirectWebSearch\(latestRequest\) && !isForgeChatLocalQuestion\(latestRequest\)(?: && !searchWithStudioAction)?\)/, "memory, word and general knowledge questions reach Forge V1.0 before the direct web search branch");
  assert.match(main, /import \{ formatWebAnswer, searchWeb, wantsAutoWebSearch, wantsDirectWebSearch, webSearchQuery \} from "\.\/webSearch"/);
  assert.match(main, /StudioForge Search: looking up "\$\{query\}" and saving what it finds…/);
  assert.doesNotMatch(main, /has not learned/, "the automatic lookup never says Forge V1.0 has not learned the topic yet");
  assert.doesNotMatch(main, /I have not learned about/, "a failed lookup never shows the old not-learned refusal line");
  assert.doesNotMatch(main, /message: "The free model reached its output limit/, "the output-limit status has a Forge V1.0 form");
  assert.match(main, /forgeTurn\s*\n\s*\? "Forge V1\.0 reached its output limit — continuing automatically…"/);
  assert.match(main, /forgeTurn\s*\n\s*\? "Forge V1\.0's local engine had a stream problem — retrying this step as a normal request…"/);
  // Forge failures name Forge V1.0's own local engine and map to the app as the source.
  for (const line of [
    "Forge V1.0's local engine returned an empty reply on this PC. Nothing was run in Studio. Press Retry to ask again.",
    "Forge V1.0's local engine returned no visible answer on this PC. Nothing was run in Studio. Press Retry to ask again.",
    "Forge V1.0's local engine did not answer on this PC. Nothing was run in Studio. Press Retry to start it again.",
    "Forge V1.0's local engine stopped answering on this PC; no pending tools were run. Press Retry to ask again.",
  ]) {
    const cause = explainError(line);
    assert.equal(cause.source, "app", line);
    assert.doesNotMatch(`${cause.cause} ${cause.next}`, /provider|network/i, line);
  }
  const untrained = explainError("Forge V1.0's own model is not trained yet. Run Train-Student.cmd on this PC to train StudioForge's own model.");
  assert.equal(untrained.source, "app");
  assert.doesNotMatch(`${untrained.cause} ${untrained.next}`, /provider/i);
  const notStarted = explainError("Forge V1.0's own model did not start (port in use). Try again, or choose another model.");
  assert.equal(notStarted.source, "app");
  assert.match(notStarted.next, /Retry/);
  assert.match(main, /Forge V1\.0's local engine returned an empty reply on this PC/, "Forge empty-reply errors name Forge V1.0, not a generic model");
});

test("a dropped connection ('terminated') gets a clear cause and one reconnect", () => {
  const { explainError, isConnectionFailure, isDroppedConnection } = require("../dist-electron/errorCause.js");
  const { isInterruptedReplyError } = require("../dist-electron/forgeChat.js");
  const dropped = explainError("terminated");
  assert.equal(dropped.source, "network", "a socket drop is a connection problem, not an unknown error");
  assert.match(dropped.cause, /connection closed/i);
  assert.match(dropped.next, /Retry/);
  assert.equal(isInterruptedReplyError("terminated other side closed SocketError"), true);
  assert.equal(isInterruptedReplyError("fetch failed ECONNRESET"), true);
  assert.equal(isDroppedConnection("terminated TypeError other side closed SocketError UND_ERR_SOCKET"), true);
  const httpTerm = "The provider rejected this request (HTTP 400). Request terminated";
  assert.equal(isDroppedConnection(httpTerm), false, "an HTTP status means the server answered, not a dropped socket");
  assert.equal(isConnectionFailure(httpTerm), false);
  assert.equal(isInterruptedReplyError(httpTerm), false, "an HTTP 400 with the word terminated is not retried as a drop");
  assert.notEqual(explainError(httpTerm).cause, "The connection closed before the reply finished");
  assert.equal(isInterruptedReplyError("The provider rejected the chat request (HTTP 400). bad request"), false);
  const portBusy = explainError("Another program or an older StudioForge engine is using port 11435 without this app's key. Close it and retry.");
  assert.equal(portBusy.source, "app");
  assert.match(portBusy.cause, /Another program is using Forge V1\.0's local engine port/);
  const main = fs.readFileSync(path.join(__dirname, "..", "electron", "main.ts"), "utf8");
  assert.match(main, /isInterruptedReplyError\(`\$\{message\} \$\{errorText\(err\)\}`\)/, "the retry path tests the whole error cause chain");
  assert.match(main, /if \(forgeRetry\) \{[\s\S]{0,300}await ensureLocalForgeEngine\(\);/, "a Forge retry starts the local engine again first and lets a real start error out");
  assert.match(main, /isConnectionFailure\(errorText\(err\)\)/, "the error card text uses the shared connection-failure test");
});
