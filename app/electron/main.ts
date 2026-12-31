import "./ipcGuard";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, shell } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { RENDERER_INDEX } from "./ipcSender";
import { RobloxBridge, openStudio, studioInstalled, studioLaunchFromEnv, studioRunning, type PairingState } from "./roblox";
import { registerMeshIpc } from "./meshIpc";
import { registerTrainIpc } from "./trainIpc";
import { setOwnFieldDirectory } from "./ownTrainer";
import { setMaterialModelCheckpoint } from "./materialModel";
import { loadInstalledModel, startModelImportWatcher } from "./modelStore";
import { startTrainedDataSync } from "./trainedData";
import { contributionStatus, finishContribution, nudgeContribution, nudgeForgeChatContribution, registerContribution, saveContribution, startFocusTraining, startForgeStudentTraining, stopContribution, trainingResourceSettings, type ContributionSettings } from "./contribute";
import { growMoreScenes, registerTrainingData, trainingDataFolder, trainingDataStatus, triggerTrainingImport } from "./trainingData";
import { contributionLeaderboard, donationLeaderboard, writeDonationStatus } from "./leaderboard";
import { cleanDisplayName, checkDisplayName } from "./nameModeration";
import { isOwnerAccount } from "./ownerAccess";
import { saveAccountProfile } from "./accountProfile";
import { savedAvatar, savedDisplayName } from "./profile";
import { migrateLegacyDownloads } from "./storageMigration";
import { registerUninstallIpc } from "./uninstall";
import { registerForgeIpc } from "./forgeData";
import { registerForgeChatIpc, forgeChatTrainingStatus, flushForgeChatLearning, getForgeChatTeacherMode, rememberForgeChatTurn, setForgeChatTeacherRunner, setForgeChatUpdatedListener, setForgeStudentTrainerRunner } from "./forgeChatTraining";
import { forgeChatMinAnswerChars, requestForgeChatLocalTeacherLesson, requestForgeChatTeacherLesson } from "./forgeChatTeacher";
import { forgeChatConversationContext, forgeChatLessonQuestion } from "./forgeChatCorpus";
import { buildForgePromptBlocks } from "./forgeChatPrompt";
import { handleForgeChatMemoryCommand, isForgeChatLocalQuestion, rememberForgeChatWordAnswer } from "./forgeChatMemory";
import { canLearnChatReply, forgeChatReplyRepairPrompt, reviewForgeChatReply, shouldRepairChatReply } from "./forgeChatReply";
import { currentAccount, registerSupabaseSaveIpc } from "./supabaseSave";
import { seedBundledTrainerAssets, pruneBundledAddonDuplicates } from "./bundledAssets";
import { cleanupStorage } from "./storageCleanup";
import { checkForUpdatesNow, initUpdates, installDownloadedUpdate, updateLog, updateStatus } from "./updates";
import { monitorFolders, trainerMonitorRuns, trainerMonitorState } from "./trainerMonitor";
import { AI_MESH_EDIT_TOOL_DEF, AI_MESH_EDIT_TOOL_NAME, AI_MESH_TOOL_DEF, AI_MESH_TOOL_NAME, aiMeshEditResultText, aiMeshToolAvailable, aiMeshToolResultText, runAiMeshEditTool, runAiMeshTool } from "./meshTool";
import { AI_IMAGE_TOOL_DEF, AI_IMAGE_TOOL_NAME, aiImageResultText, runAiImageTool } from "./imageTool";
import { AI_RIG_TOOL_DEF, AI_RIG_TOOL_NAME, aiRigToolResultText, runAiRigTool } from "./rigTool";
import { AI_INSERT_TOOL_DEF, AI_INSERT_TOOL_NAME, insertModelResultText, runInsertModelTool } from "./insertModelTool";
import { AI_SOUND_TOOL_DEF, AI_SOUND_TOOL_NAME, aiSoundResultText, runAiSoundTool } from "./soundTool";
import { AI_UI_TOOL_DEF, AI_UI_TOOL_NAME, prepareUiBuild } from "./uiTool";
import { buildGeneratedMeshGlb } from "./meshGeneratorLocal";
import { buildModelGenerationCode, buildModelPreview, type ModelGenerationOptions } from "./modelGenerator";
import { STUDIO_SKILLS, loadSkill, type SkillName } from "./skills";
import { isExternalUrl, isTrustedRendererUrl } from "./pathSafety";
import { isCoreKeylessProvider, requireChatBaseUrl } from "./keylessProviders";
import { ASSISTANT_NAME } from "./assistantIdentity";
import {
  configuredFreeKeyProviderIds,
  FREE_KEY_PROVIDERS,
  freeKeyFor,
  isFreeKeyProvider,
  keyedModelContext,
} from "./freeKeyProviders";
import { AIHORDE_MODELS, listableModels, mapModels, modelAcceptsImages, OVH_MODELS, publishedContextWindow, rawModelList, type RawModel, type ReasoningCapability } from "./modelList";
import { CHAT_VOICE, CODING_VOICE, FORGE_CHAT_NAME, FORGE_CHAT_PROVIDER, FORGE_CHAT_REPLY_RESERVE_TOKENS, FORGE_CHAT_SAMPLING, FORGE_CHAT_VOICE, FORGE_LOADING_NOTICE, FORGE_THINKING_NOTICE, FORGE_TRANSPORT, FORGE_WAITING_NOTICE, forgeBusyError, forgeSearchHandshakeQuery, forgeWebLessonText, invalidCompletionMessage, isForgeProvider, isForgeUnseenReply, isInterruptedReplyError, LOGIC_VOICE, rejectedRequestMessage, replyTimeoutMessage, resolveForgeChatSettings, resolveForgeEngineReply, startStallMessage, startWaitingNotice, withForgeThinking } from "./forgeChat";
import { formatWebAnswer, searchWeb, wantsAutoWebSearch, wantsDirectWebSearch, webSearchQuery } from "./webSearch";
import { resolveThinkingLevel } from "./thinkingPolicy";
import { applyUltracodeSave, normalizeUltracodeMinutes, normalizeUltracodeSettings, ultracodeActive, ultracodeDeadline, ultracodeDirective, ultracodePhase, ultracodeReachedStatus, ultracodeStoppedNote, ultracodeWrapStatus, ultracodeWrapWindow } from "./ultracode";
import { ensureLocalForgeEngine, ensureLocalTeacherEngine, localForgeEngineAvailable, readLocalForgeEngineKey, releaseLocalTeacherEngine, stopLocalForgeEngine, stopLocalTeacherEngine } from "./localForgeEngine";
import { buildChatRequestBody } from "./chatRequest";
import { CHAT_DEFAULTS_REVISION, freeDefaults, migrateChatProfile } from "./freeDefault";
import { normalizeReasoning } from "./modelReasoning";
import {
  ASK_USER_TOOL_DEF,
  WEB_SEARCH_TOOL_DEF,
  ROBLOX_RULES,
  STUDIO_SYSTEM_PROMPT,
  STUDIO_TOOLSET,
  WRITE_TOOLS,
  changesPlace,
  MAX_TOOL_CHARS,
  clampToolOutput,
  describeToolOutcome,
  labelForTool,
  isCacheableRead,
  normalizeQuestionOptions,
  requiresApproval,
  studioToolDefs,
  SEQUENTIAL_TOOLS,
  writeTarget,
  summarizeTool,
} from "./studioTools";
import { appendToolSchemas, expandEnvelopeCalls, extractTextToolCalls, localToolInstructions, normalizeToolName, parseToolArguments, toLocalChatMessages } from "./toolCallText";
import { repairToolName, textToolAliases } from "./toolCallRepair";
import { prepareStudioRequest, reviewRepairDecision } from "./studioRequest";
import { readChatStream, streamWithCompletionFallback, EmptyReplyError, requireVisibleReply, IncompleteToolCallError, StreamStallError } from "./chatStream";
import { advanceRound, continuationPrompt, emptyLoopState, exhaustedMessage, LOOP_LIMITS, looksLikeGameRequest, looksLikeStepsReply, looksLikeStudioBuildRequest, missingWorkPrompt, optsOutOfStudioBuild, WriteRecoveryGuard, WriteRecoveryRegistry } from "./toolLoopGuard";
import { estimateJsonTokens, estimateTokens, fitBudgetTokens, fitConversation, isContextOverflow, shrinkConversation } from "./contextWindow";
import {
  BUSY_OR_UNAVAILABLE,
  FREE_MODEL_CHOICE,
  ProviderBusyError,
  chatErrorEvent,
  formatProviderWait,
  providerBusyMessage,
  providerRetrySeconds,
} from "./providerRetry";
import { RELAY_PROVIDER_ID, fetchRelayModels, relayHeaders, resolveRelayUrl, testRelayModel } from "./relayProvider";
import { keylessFallbackAfter } from "./keylessFallback";
import { markModelBusy, modelKey, quietFallbackFor } from "./busyFallback";
import { isConnectionFailure } from "./errorCause";
import { StudioSnapshotCache } from "./studioSnapshot";
import { isPlainRead, leadingReadBatch } from "./readBatch";
import { buildGuidance, planModeGuidance, toolAllowedInMode } from "./chatMode";
import { normalizeChatMode } from "./modes";
import { installAppMenu } from "./appMenu";
import { uiForTurn, uiPromptBlock } from "./uiPlaybook";
import { TRAINING_PACKS, autoTrainingBlock, autoTrainingPacks, enabledTrainingPacks, findTrainingPack, trainingIndexLines } from "./training";
import { ROBLOX_GAME_FACTS } from "./robloxGameFacts";
import { DEVICE_MATRIX, devicePassPackBody, wantsDevicePass } from "./devicePass";
import { appendCaptureMessage, captureNote, saveCaptures, type Capture } from "./captures";
/** A user-written skill, stored locally. Its body is sent to the model only when it asks for it. */
type CustomSkill = { id: string; name: string; description: string; body: string; enabled: boolean };

const MAX_SKILL_BODY = 20000;
/** Kept short because every skill's description is sent in the skill list on each request. */
const MAX_SKILL_DESCRIPTION = 160;

/** An empty argument string is only valid when the tool's own schema requires nothing. */
function allowsEmptyArguments(name: string, defs: Array<Record<string, unknown>> | undefined): boolean {
  const def = defs?.find((d) => (d.function as Record<string, unknown> | undefined)?.name === name);
  const parameters = (def?.function as Record<string, unknown> | undefined)?.parameters as Record<string, unknown> | undefined;
  const required = parameters?.required;
  return !Array.isArray(required) || required.length === 0;
}

function allSkills(): Array<{ name: string; summary: string; custom: boolean }> {
  const custom = (readSettings().customSkills ?? []).filter((c) => c.enabled);
  return [
    ...STUDIO_SKILLS.map((k) => ({ name: k.name, summary: k.summary, custom: false })),
    ...custom.map((c) => ({ name: c.name, summary: c.description, custom: true })),
    // App-owned packs work without Studio, so they are callable through the same load_skill tool.
    ...enabledTrainingPacks(readSettings().disabledPacks).map((p) => ({ name: p.name, summary: p.summary, custom: false })),
  ];
}

function loadToolDef() {
  return {
    type: "function",
    function: {
      name: "load_skill",
      description:
        "Load one skill's full instructions. Call this only when the current request needs a listed capability. A skill is reference material: after it loads, apply it to the user's request immediately instead of summarising it. Never pass a Studio tool name such as get_studio_state or execute_luau here; call Studio tools directly.",
      parameters: {
        type: "object",
        properties: { name: { type: "string", enum: allSkills().map((k) => k.name) } },
        required: ["name"],
      },
    },
  };
}

/** Text from a plain user message or the text parts of an image message. */
function messageText(content: string | Array<Record<string, unknown>>): string {
  if (typeof content === "string") return content;
  return content
    .map((part) => part?.type === "text" && typeof part.text === "string" ? part.text : "")
    .filter(Boolean)
    .join("\n");
}

/** Keep the user's actual ask in front of a long skill body so the skill cannot replace it. */
function skillRequestAnchor(latestUserText: string): string {
  const clean = latestUserText.trim();
  if (!clean) return "\n\nApply this skill to the user's current request now. Do not restate the skill or load it again.";
  const clipped = clean.length > 1_600 ? `${clean.slice(0, 1_600)}…` : clean;
  return `\n\n## Current request\n${clipped}\n\nApply the skill above to this request now. Do not restate the skill, do not treat its examples as a new task, and do not load it again.`;
}

function skillIndexPrompt(studioConnected = false, allowQuestions = true): string {
  const s = readSettings();
  const custom = (s.customSkills ?? []).filter((c) => c.enabled);
  // Compact by design: this paragraph is paid on every single request, so it lists names and tags only.
  const studio = studioConnected
    ? `Studio skills (load_skill) — load one only when it matches: ${STUDIO_SKILLS.map((k) => `${k.name} (${k.short})`).join(", ")}. These are instruction packs, not Studio tools; call Studio tools such as get_studio_state directly.`
    : "Studio skills are unavailable until Studio connects.";
  const mine = custom.length > 0 ? `\nYour skills: ${custom.map((c) => `${c.name} (${c.description})`).join(", ")}.` : "";
  const packs = trainingIndexLines(s.disabledPacks);
  const packBlock = packs
    ? `\nTraining (offline; a matching request gets it automatically, or load_skill by name): ${packs}.`
    : "";
  const offPacks = (s.disabledPacks ?? []).filter((name) => findTrainingPack(name));
  const offLine = offPacks.length > 0 ? `\nOff in Skills, do not load or rely on: ${offPacks.join(", ")}.` : "";
  return `You are ${ASSISTANT_NAME}, the coding assistant for a Roblox game open in Roblox Studio. Never name or describe the underlying model or provider.\n${studio}${mine}${packBlock}${offLine}\n\nSkill use: load the single most specific skill once, then apply it to the user's current request immediately. Do not load a skill just to inspect it, do not load several for one task, and do not repeat a skill already loaded in this turn. If a Reference block already appears above for this request, it is loaded; use it instead of loading the same pack again. A skill or Reference block is guidance; its examples and procedures do not replace the user's actual request.\n\n${allowQuestions ? "You can call ask_user to ask one focused question with optional choices when you genuinely need a decision or information you cannot find with a tool. Ask instead of ending your reply with a question. Do not ask about choices you can make safely." : "Questions to the user are off in Ultracode: never ask the user a question and never wait for an answer. Choose the most reasonable default and keep going."} Prefer native function calls; if native calls are unavailable, use the JSON envelope in the Tool protocol below. Text such as \`ask_user(...)\` or \`execute_luau{...}\` is not a tool call and does not run.\n\n${ROBLOX_RULES}\n\n${ROBLOX_GAME_FACTS}\n\n${studioConnected ? STUDIO_SYSTEM_PROMPT : "Roblox Studio is not connected, so you cannot read or change the place yet. Say so plainly if asked to."}`;
}

// Windows groups taskbar buttons, notifications and the startup list by the process's
// AppUserModelId. It has to match electron-builder's appId and the installed shortcut, or the
// shell falls back to Electron's own identity ("electron.app.*") on surfaces the user can see.
if (process.platform === "win32") app.setAppUserModelId("com.studioforge.ai");
let uninstallRequested = false;

// A test or portable run can keep its settings and keys in its own folder, away from the real profile.
if (process.env.SF_USER_DATA) app.setPath("userData", path.resolve(process.env.SF_USER_DATA));

// One install owns the local server, Studio bridge and trainer. A second launch should focus the
// existing window instead of starting competing background processes.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on("second-instance", (_event, argv) => {
    const command = parseAdminCommand(argv);
    if (command) {
      deliverAdminCommand(command);
      return;
    }
    const [existing] = BrowserWindow.getAllWindows();
    if (!existing) return;
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
  });
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  const command = parseAdminCommand([url]);
  if (command) deliverAdminCommand(command);
});

// Old builds left visible folders in Downloads. Move them once, before any watcher starts.
migrateLegacyDownloads();

/** Cached context is tied to the selected Studio window and bridge connection. */
const placeSnapshot = new StudioSnapshotCache();

// Tests and diagnostics can point the bridge at another MCP server without touching Roblox's launcher.
const bridge = new RobloxBridge(studioLaunchFromEnv());
const controllers = new Map<string, AbortController>();
/** Uncertain writes survive turn changes while the app is running, keyed by Studio instance. */
const writeRecoveries = new WriteRecoveryRegistry();

/**
 * Auto-pairing. The app reaches for Studio as soon as it starts and keeps reaching while it is open,
 * so the flow is: open StudioForge, open Studio, and the two find each other. Pressing Disconnect
 * stops it deliberately; pressing Connect starts it again.
 */
const AUTO_CONNECT_MS = 15_000;
/** A connect attempt that has not finished in this long is treated as a dead end and retried. */
const AUTO_ATTEMPT_LIMIT_MS = 45_000;
/**
 * Failures the user can fix, so the app keeps trying: Studio closed, its MCP server off, the bridge
 * not answering. Anything else (no Studio on the machine, wrong platform) waits for a manual retry.
 */
const AUTO_RETRY_CODES = new Set(["studio-closed", "mcp-disabled", "verify", "reconnect", "no-launcher", "bridge"]);
let autoConnect = true;
let autoTimer: NodeJS.Timeout | null = null;
let autoAttemptAt = 0;

function clearAutoTimer() {
  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = null;
}

function scheduleAutoConnect() {
  if (!autoConnect || autoTimer) return;
  autoTimer = setTimeout(() => {
    autoTimer = null;
    void autoConnectNow();
  }, AUTO_CONNECT_MS);
}

async function autoConnectNow() {
  if (!autoConnect) return;
  const state = bridge.getState();
  if (state.status === "connected") return;
  // A start that is still working keeps the bridge; only an attempt that went quiet is replaced.
  const quiet = state.status === "connecting" && autoAttemptAt > 0 && Date.now() - autoAttemptAt > AUTO_ATTEMPT_LIMIT_MS;
  if (state.status === "connecting" && !quiet) return;
  autoAttemptAt = Date.now();
  const next = await bridge.connect();
  const code = "code" in next ? next.code : undefined;
  if (next.status !== "connected" && AUTO_RETRY_CODES.has(code ?? "")) scheduleAutoConnect();
}

/**
 * Keeps auto-pairing after every state change: silently while Studio is simply not open yet, and with
 * a fresh attempt when a connecting attempt goes quiet. While the bridge waits for Studio to attach
 * it polls by itself, so no timer is needed.
 */
function watchAutoConnect(s: PairingState) {
  if (!autoConnect) return;
  if (s.status === "connected") return clearAutoTimer();
  if (s.status === "connecting") {
    if (s.stage === "wait") return;
    if (autoAttemptAt && Date.now() - autoAttemptAt > AUTO_ATTEMPT_LIMIT_MS) {
      autoAttemptAt = 0;
      scheduleAutoConnect();
    }
    return;
  }
  const code = "code" in s ? s.code : undefined;
  if (s.status === "idle" || AUTO_RETRY_CODES.has(code ?? "")) scheduleAutoConnect();
}
/** Writes and code execution wait here until the user answers in the window. */
const approvals = new Map<string, { requestId: string; resolve: (approved: boolean) => void }>();
/** Questions the AI asked mid-task; the loop waits here for the user's answer. */
const questions = new Map<string, { requestId: string; resolve: (answer: string) => void }>();
const dataFile = () => path.join(app.getPath("userData"), "settings.json");

/** The shared relay is opt-in: both its URL and public app token must be present. */
const RELAY_URL = process.env.STUDIOFORGE_RELAY_URL?.trim() && process.env.STUDIOFORGE_RELAY_TOKEN?.trim()
  ? resolveRelayUrl(process.env.STUDIOFORGE_RELAY_URL)
  : resolveRelayUrl("");

/** A provider is offered when it needs no key, has a key, or is the configured relay. */
function isFreeProvider(providerId: unknown): boolean {
  return isForgeProvider(providerId)
    || isCoreKeylessProvider(providerId)
    || (typeof providerId === "string" && freeKeyFor(providerId) !== null)
    || (providerId === RELAY_PROVIDER_ID && Boolean(RELAY_URL));
}
/** The free remote endpoints the app can send another model's chat request to. Forge V1.0 uses its local engine. */
const PROVIDER_URLS: Record<string, string> = {
  aihorde: "https://oai.aihorde.net/v1",
  pollinations: "https://text.pollinations.ai/openai",
  llm7: "https://api.llm7.io/v1",
  kilo: "https://ai-gateway.kilo.ai/api/v1",
  ovh: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
  blockrun: "https://blockrun.ai/api/v1",
  ...(RELAY_URL ? { [RELAY_PROVIDER_ID]: RELAY_URL } : {}),
};
function cleanBaseUrl(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
}
function fixedProviderUrl(providerId: unknown): string | null {
  if (typeof providerId !== "string") return null;
  // Forge V1.0 is a virtual app profile; it always resolves to the local engine on this PC.
  if (isForgeProvider(providerId)) return FORGE_TRANSPORT.baseUrl;
  if (Object.prototype.hasOwnProperty.call(PROVIDER_URLS, providerId)) return PROVIDER_URLS[providerId];
  const keyed = FREE_KEY_PROVIDERS.find((provider) => provider.id === providerId);
  return keyed && freeKeyFor(providerId) ? keyed.baseUrl : null;
}
type Stored = {
  baseUrl: string;
  model: string;
  /** The provider's own display name for the selected model, shown instead of parsing its id. */
  modelName?: string;
  providerId?: string;
  thinking?: string;
  /** Forge V1.0 at Ultra: keep working toward a deadline the user chose (Ultracode). */
  ultracode?: boolean;
  /** The custom Ultracode time in minutes (1..480). */
  ultracodeMinutes?: number;
  /** The selected model's published reasoning capability, saved with the selection. */
  modelReasoning?: ReasoningCapability;
  /** The provider's answer on whether the selected model accepts image input. */
  modelVision?: boolean;
  /** The selected model's published input window in tokens, used to compact long chats. */
  modelContext?: number;
  /** Revision of the fresh-install chat default already applied to this settings file. */
  chatDefaultsRevision?: number;
  /** True once after an old default selection moved, until the next chat explains the change. */
  chatDefaultNotice?: boolean;
  customSkills?: CustomSkill[];
  /** Training packs the user switched off. They are not listed, attached or loadable. */
  disabledPacks?: string[];
  /** Off by default: the AI applies Studio edits directly. On: every write waits for approval. */
  askBeforeEdits?: boolean;
  /** Off by default: chat may run the installed local 3D model when this is switched on. */
  allowAiMeshTool?: boolean;
  /** On by default: occasional in-app tips, such as the contribution prompt. */
  showTips?: boolean;
  /** Local admin switches, set by studioforge-admin:// links in the popup control page. */
  showSignInPrompt?: boolean;
  showContributionPrompt?: boolean;
  showUpdatePopup?: boolean;
  /** Opt-in public name for the training list and leaderboard. Empty means Anonymous. */
  displayName?: string;
  /** Which free 3D engine the generator uses. Absent means the on-PC model. */
  meshEngine?: "local";
  /** True once the reader picks an engine, so an older saved choice does not hide the new one. */
  meshEnginePicked?: boolean;
};

function readSettings(): Stored {
  let saved: Partial<Stored> = {};
  let hasSaved = false;
  let s: Stored;
  try {
    const parsed = JSON.parse(fs.readFileSync(dataFile(), "utf8")) as unknown;
    saved = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Partial<Stored> : {};
    hasSaved = true;
    s = { ...freeDefaults(), ...saved };
  } catch {
    s = freeDefaults();
  }
  // Remove obsolete partner/key configuration while preserving every other setting.
  const legacy = s as Stored & Record<string, unknown>;
  let changed = false;
  for (const key of ["partnerOff", "partnerProviderId", "partnerModel", "partnerModelName", "partnerReasoning", "partnerThinking", "apiKeyEnc", "keys", "keyList", "sharesOut"]) {
    if (key in legacy) { delete legacy[key]; changed = true; }
  }
  const savedRevision = Number(saved.chatDefaultsRevision ?? 0);
  // Ollama and LM Studio chat runtimes stay retired. A saved selection on one of them, on a Forge
  // profile from before the local-engine revision, or on the prior automatic Kilo default moves
  // once to Forge V1.0, which now runs only on the local engine on this PC. The one-time notice
  // explains that Forge V1.0 chat text stays on this PC.
  const chatMigration = migrateChatProfile(s, savedRevision);
  s = chatMigration.settings;
  if (chatMigration.changed) changed = true;
  // Ultracode only stays on while Forge V1.0 is at Ultra; the custom time stays inside 1..480.
  const ultracodeSettings = normalizeUltracodeSettings(s);
  s = ultracodeSettings.settings;
  if (ultracodeSettings.changed) changed = true;
  // Older installs could point at a paid or key-required provider. Move them to the free default
  // instead of leaving a dead key-based selection behind.
  if (!s.providerId || !isFreeProvider(s.providerId)) {
    // The free default carries its own published reasoning capability, window and image support.
    Object.assign(s, freeDefaults());
    changed = true;
  } else if (!s.model && s.providerId === "llm7") {
    Object.assign(s, { model: "gpt-oss:20b", modelName: "gpt-oss:20b" });
    delete s.modelReasoning;
    delete s.modelVision;
    delete s.modelContext;
    changed = true;
  } else if (!s.model && s.providerId === "pollinations") {
    Object.assign(s, { model: "openai-fast", modelName: "openai-fast" });
    delete s.modelReasoning;
    delete s.modelVision;
    delete s.modelContext;
    changed = true;
  }
  // Keep the revision marker current so an old settings file is not migrated again.
  if (hasSaved && savedRevision < CHAT_DEFAULTS_REVISION) {
    s.chatDefaultsRevision = CHAT_DEFAULTS_REVISION;
    changed = true;
  }
  // A saved provider can only talk to the endpoint the app ships for it. This also repairs an
  // older settings file or a renderer that tries to point a provider at another host.
  const fixedUrl = fixedProviderUrl(s.providerId);
  if (fixedUrl && cleanBaseUrl(s.baseUrl) !== fixedUrl) {
    s.baseUrl = fixedUrl;
    changed = true;
  }
  // A saved selection made before windows were recorded still gets its published window, so a
  // long chat compacts itself without the reader having to pick the model again.
  const knownContext = isForgeProvider(s.providerId)
    ? FORGE_TRANSPORT.contextWindow
    : publishedContextWindow(s.providerId ?? "kilo", s.model)
      ?? keyedModelContext(s.providerId ?? "", s.model);
  if (!s.modelContext && knownContext) {
    s.modelContext = knownContext;
    changed = true;
  }
  if ((s.meshEngine as string) === "cloud") {
    s.meshEngine = "local";
    s.meshEnginePicked = true;
    changed = true;
  }
  // Persist the migrated shape so a removed key cannot come back through a legacy field.
  if (changed) {
    try {
      writeSettings(s);
    } catch {
      // A read-only data folder still works for this session.
    }
  }
  return s;
}

function writeSettings(s: Stored) {
  fs.mkdirSync(path.dirname(dataFile()), { recursive: true });
  fs.writeFileSync(dataFile(), JSON.stringify(s, null, 2));
}

/** A keyless gateway can still require a non-empty bearer value. These are public placeholders, not secrets. */
const KEYLESS_TOKENS: Record<string, string> = { llm7: "unused", aihorde: "0000000000" };
const keylessToken = (id?: string) => (id ? KEYLESS_TOKENS[id] ?? null : null);

/** Only ordinary web and mail links may leave the app. Never hand a file: or custom protocol to the OS. */
function openExternalUrl(url: string): void {
  if (isExternalUrl(url)) void shell.openExternal(url);
}

/* ---- Local popup controls: studioforge-admin:// links from the Downloads page. ---- */
const ADMIN_PROTOCOL = "studioforge-admin";
type AdminPopup = "signin" | "contribution" | "update";
type AdminCommand =
  | { action: "show"; popup: AdminPopup }
  | { action: "set"; popup: AdminPopup; enabled: boolean };

let pendingAdminCommand: AdminCommand | null = null;

function parseAdminCommand(argv: readonly string[]): AdminCommand | null {
  const raw = argv.find((arg) => arg.startsWith(`${ADMIN_PROTOCOL}://`));
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const popup = url.searchParams.get("popup");
    if (popup !== "signin" && popup !== "contribution" && popup !== "update") return null;
    if (url.hostname === "show") return { action: "show", popup };
    if (url.hostname === "set") {
      const enabled = url.searchParams.get("enabled");
      if (enabled !== "0" && enabled !== "1") return null;
      return { action: "set", popup, enabled: enabled === "1" };
    }
    return null;
  } catch {
    return null;
  }
}

function deliverAdminCommand(command: AdminCommand): void {
  if (!app.isReady()) {
    pendingAdminCommand = command;
    return;
  }
  const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
  if (!win) {
    pendingAdminCommand = command;
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (win.webContents.isLoadingMainFrame()) {
    pendingAdminCommand = command;
    return;
  }
  win.webContents.send("admin:command", command);
}

const initialAdminCommand = parseAdminCommand(process.argv);
if (initialAdminCommand) pendingAdminCommand = initialAdminCommand;

if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(ADMIN_PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient(ADMIN_PROTOCOL);
}

function createWindow() {
  // Same page the IPC guard trusts: navigation and app actions share one sender rule.
  const rendererIndex = RENDERER_INDEX;
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 820,
    minHeight: 560,
    backgroundColor: "#0b0d12",
    title: "StudioForge AI",
    icon: path.join(__dirname, "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      experimentalFeatures: false,
      safeDialogs: true,
    },
  });
  // The menu bar is a window chrome feature on Windows/Linux. macOS keeps its application
  // menu in the global menu bar, which must not be hidden with the window.
  if (process.platform !== "darwin") win.setMenuBarVisibility(false);
  // The preload bridge belongs to this page only. A navigation or redirect anywhere else would
  // keep the bridge alive on untrusted content, so only the renderer (or the dev server) may
  // load in the main frame; ordinary links go to the user's browser instead.
  const allowAppNavigation = (event: Electron.Event, url: string) => {
    if (isTrustedRendererUrl(url, rendererIndex, process.env.VITE_DEV_URL)) return;
    event.preventDefault();
    openExternalUrl(url);
  };
  win.webContents.on("will-navigate", allowAppNavigation);
  win.webContents.on("will-redirect", allowAppNavigation);
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  // The app needs clipboard read/write (paste buttons and copy fallbacks) and nothing else.
  const allowedPermissions = new Set(["clipboard-read", "clipboard-sanitized-write"]);
  win.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(allowedPermissions.has(permission));
  });
  win.webContents.session.setPermissionCheckHandler((_contents, permission) =>
    allowedPermissions.has(permission),
  );
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: "deny" };
  });
  win.webContents.once("did-finish-load", () => {
    if (!pendingAdminCommand) return;
    const command = pendingAdminCommand;
    pendingAdminCommand = null;
    win.webContents.send("admin:command", command);
  });
  if (process.env.VITE_DEV_URL) void win.loadURL(process.env.VITE_DEV_URL);
  else void win.loadFile(rendererIndex);
}

/**
 * Capability records change as hosted endpoints change. Bring the saved record up to date
 * before the window reads it, so the composer never starts on levels a host no longer honours.
 */
function refreshReasoningLevels(): void {
  const s = readSettings();
  // The ladder is widened where that is truthful.
  const base = s.modelReasoning;
  if (!base) return;
  const normalized = normalizeReasoning([
    { id: s.model, streaming: true, toolCalls: true, free: false, reasoning: base },
  ])[0].reasoning;
  if (!normalized) return;
  const resolved = resolveThinkingLevel({ thinking: s.thinking, modelReasoning: normalized });
  const changed = JSON.stringify(normalized) !== JSON.stringify(s.modelReasoning ?? null)
    || resolved.changed;
  s.modelReasoning = normalized;
  s.thinking = resolved.thinking;
  if (!changed) return;
  try {
    writeSettings(s);
  } catch {
    // A read-only data folder still works for this session.
  }
}

ipcMain.handle("settings:get", () => {
  refreshReasoningLevels();
  const s = readSettings();
  const owner = isOwnerAccount(currentAccount()?.email);
  return {
    baseUrl: s.baseUrl,
    model: s.model,
    modelName: s.modelName ?? "",
    providerId: s.providerId ?? "kilo",
    thinking: s.thinking ?? "medium",
    ultracode: s.ultracode === true,
    ultracodeMinutes: normalizeUltracodeMinutes(s.ultracodeMinutes),
    modelReasoning: s.modelReasoning,
    modelVision: s.modelVision,
    // A saved selection made before windows were recorded still gets its known window.
    modelContext: s.modelContext ?? (isForgeProvider(s.providerId)
      ? FORGE_TRANSPORT.contextWindow
      : publishedContextWindow(s.providerId ?? "kilo", s.model)
        ?? keyedModelContext(s.providerId ?? "", s.model)),
    // Computed here so the window and the chat loop can never disagree about image input.
    imageInput: modelAcceptsImages(s.model, s.modelVision),
    relayAvailable: Boolean(RELAY_URL),
    keyedProviders: configuredFreeKeyProviderIds(),
    askBeforeEdits: s.askBeforeEdits === true,
    allowAiMeshTool: s.allowAiMeshTool !== false,
    showTips: s.showTips !== false,
    showSignInPrompt: s.showSignInPrompt !== false,
    showContributionPrompt: s.showContributionPrompt !== false,
    showUpdatePopup: s.showUpdatePopup !== false,
    displayName: cleanDisplayName(s.displayName, { allowProductName: owner }),
    aiMeshToolAvailable: aiMeshToolAvailable(),
  };
});

/** The user chooses whether Studio writes pause for approval. Default: apply directly. */
ipcMain.handle("settings:setGuard", (_e, input: { askBeforeEdits: boolean }) => {
  const s = readSettings();
  s.askBeforeEdits = input.askBeforeEdits === true;
  writeSettings(s);
  return { ok: true, askBeforeEdits: s.askBeforeEdits };
});

/** The local 3D generator is a heavy, opt-in tool; the chat loop checks this flag too. */
ipcMain.handle("settings:setAiMeshTool", (_e, input: { allowAiMeshTool: boolean }) => {
  const s = readSettings();
  s.allowAiMeshTool = input.allowAiMeshTool === true;
  writeSettings(s);
  return { ok: true, allowAiMeshTool: s.allowAiMeshTool };
});

/** The public name is saved locally and only written into shared training files. */
ipcMain.handle("settings:setDisplayName", (_e, input: { displayName?: unknown }) => {
  const s = readSettings();
  const owner = isOwnerAccount(currentAccount()?.email);
  const check = checkDisplayName(input?.displayName, { allowProductName: owner });
  if (!check.ok) return { ok: false, displayName: cleanDisplayName(s.displayName, { allowProductName: owner }), message: check.message };
  if (check.name) s.displayName = check.name;
  else delete s.displayName;
  writeSettings(s);
  return { ok: true, displayName: check.name };
});

/** In-app tips are opt-out; the contribution popup checks this before it is even scheduled. */
ipcMain.handle("settings:setTips", (_e, input: { showTips: boolean }) => {
  const s = readSettings();
  s.showTips = input.showTips !== false;
  writeSettings(s);
  return { ok: true, showTips: s.showTips };
});

/** Local admin switches used by the popup control page in Downloads. */
ipcMain.handle("settings:setPopup", (_e, input: { name?: unknown; enabled?: unknown }) => {
  const name = String(input?.name ?? "");
  if (name !== "signin" && name !== "contribution" && name !== "update") {
    return { ok: false, message: "Unknown popup." };
  }
  const enabled = input?.enabled !== false;
  const s = readSettings();
  if (name === "signin") s.showSignInPrompt = enabled;
  else if (name === "contribution") s.showContributionPrompt = enabled;
  else s.showUpdatePopup = enabled;
  writeSettings(s);
  return { ok: true, name, enabled };
});

/** Switch the active keyless provider and model. */
ipcMain.handle(
  "settings:select",
  (_e, input: { providerId: string; baseUrl: string; model: string; name?: string; reasoning?: ReasoningCapability; vision?: boolean; context?: number }) => {
    const providerId = typeof input?.providerId === "string" ? input.providerId : "";
    const baseUrl = fixedProviderUrl(providerId);
    if (!baseUrl) return { ok: false, message: "Choose a supported provider." };
    // The shared relay's preset has no address of its own; the main process supplies the fixed
    // relay URL. Other providers still have to match their shipped endpoint exactly.
    const submittedUrl = cleanBaseUrl(input?.baseUrl);
    if (submittedUrl && submittedUrl !== baseUrl) {
      return { ok: false, message: "That provider address is not allowed." };
    }
    const model = typeof input?.model === "string" ? input.model.trim() : "";
    if (!model) return { ok: false, message: "Choose a model first." };
    const s = readSettings();
    s.providerId = providerId;
    s.baseUrl = baseUrl;
    s.model = model;
    // Kept with the selection so the composer shows the provider's own model name.
    s.modelName = typeof input.name === "string" ? input.name.trim().slice(0, 200) || undefined : undefined;
    s.modelReasoning = input.reasoning;
    s.modelVision = input.vision === true;
    // Only a window the catalogue published is kept; a guessed value is never recorded.
    const context = Number(input.context);
    if (Number.isFinite(context) && context >= 4_096 && context <= 10_000_000) s.modelContext = Math.floor(context);
    else delete s.modelContext;
    // One policy decides whether the saved level still fits; a missing or invalid level starts
    // at the strongest level the new model publishes. A deliberate lower choice is kept.
    s.thinking = resolveThinkingLevel({ thinking: s.thinking, modelReasoning: input.reasoning }).thinking;
    // Ultracode belongs to Forge V1.0 at Ultra; any other selection switches it off.
    if (s.ultracode && !ultracodeActive({ providerId: s.providerId, thinking: s.thinking, ultracode: s.ultracode })) s.ultracode = false;
    // A deliberate pick replaces the old default, so the one-time migration notice is no longer
    // useful and must not describe a model the reader just moved away from.
    delete s.chatDefaultNotice;
    writeSettings(s);
    return { ok: true };
  },
);

ipcMain.handle("settings:save", (_e, input: { baseUrl: string; model: string; thinking?: string; ultracode?: boolean; ultracodeMinutes?: number }) => {
  const s = readSettings();
  const baseUrl = fixedProviderUrl(s.providerId);
  if (!baseUrl || cleanBaseUrl(input?.baseUrl) !== baseUrl) {
    return { ok: false, message: "That provider address is not allowed." };
  }
  s.baseUrl = baseUrl;
  s.model = typeof input?.model === "string" ? input.model.trim() : s.model;
  // Ultracode is saved on Forge V1.0 at Ultra only; leaving Ultra switches it off.
  const saved = applyUltracodeSave(s, input ?? {});
  writeSettings(saved.settings);
  return { ok: true, ultracode: saved.settings.ultracode === true, ultracodeMinutes: normalizeUltracodeMinutes(saved.settings.ultracodeMinutes) };
});

/** Custom skills: list all (for Settings), save one (create or edit), or delete one. */
ipcMain.handle("skills:list", () => {
  const off = new Set(readSettings().disabledPacks ?? []);
  return {
    studio: STUDIO_SKILLS.map((k) => ({ name: k.name, summary: k.summary, short: k.short })),
    training: TRAINING_PACKS.map((p) => ({ name: p.name, summary: p.summary, short: p.short, enabled: !off.has(p.name), chars: p.body.length })),
    custom: readSettings().customSkills ?? [],
    limits: { bodyMax: MAX_SKILL_BODY, descriptionMax: MAX_SKILL_DESCRIPTION },
  };
});

/** Training packs are bundled with the app, so their text is read locally and never from Studio. */
ipcMain.handle("skills:readTraining", (_e, name: string) => {
  const pack = findTrainingPack(name);
  if (!pack) return { ok: false, message: "Unknown training pack." };
  return { ok: true, text: pack.body };
});

/** Turning a pack off removes it from the prompt, the auto-attach match and load_skill. */
ipcMain.handle("skills:setTraining", (_e, input: { name: string; enabled: boolean }) => {
  if (!findTrainingPack(input.name)) return { ok: false, message: "Unknown training pack." };
  const s = readSettings();
  const off = new Set(s.disabledPacks ?? []);
  if (input.enabled) off.delete(input.name);
  else off.add(input.name);
  s.disabledPacks = [...off];
  writeSettings(s);
  return { ok: true, message: input.enabled ? "Training pack on." : "Training pack off." };
});

ipcMain.handle("skills:save", (_e, input: { id?: string; name: string; description: string; body: string; enabled: boolean }) => {
  const name = input.name.trim();
  const description = input.description.trim();
  const body = input.body.trim();
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(name)) return { ok: false, message: "Name must be 2–40 lowercase letters, digits or hyphens, starting with a letter." };
  if (STUDIO_SKILLS.some((k) => k.name === name) || findTrainingPack(name))
    return { ok: false, message: "That name is reserved by a built-in skill or training pack." };
  if (!description) return { ok: false, message: "Add a short description so the AI knows when to use it." };
  if (description.length > MAX_SKILL_DESCRIPTION)
    return { ok: false, message: `The description must be ${MAX_SKILL_DESCRIPTION} characters or fewer.` };
  if (!body) return { ok: false, message: "The skill needs instructions." };
  if (body.length > MAX_SKILL_BODY) return { ok: false, message: `Instructions must be ${MAX_SKILL_BODY.toLocaleString()} characters or fewer.` };
  const s = readSettings();
  const list = s.customSkills ?? [];
  if (list.some((c) => c.name === name && c.id !== input.id)) return { ok: false, message: "A custom skill with that name already exists." };
  const id = input.id ?? crypto.randomUUID();
  const next: CustomSkill = { id, name, description, body, enabled: input.enabled };
  s.customSkills = input.id ? list.map((c) => (c.id === id ? next : c)) : [...list, next];
  writeSettings(s);
  return { ok: true, message: input.id ? "Skill updated." : "Skill added.", skill: next };
});

/** Generated sounds are opened or served only from the app's own Sounds folder. */
function soundFile(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("No sound file was given.");
  const root = path.join(app.getPath("downloads"), "StudioForge AI", "Sounds");
  // Resolve links before checking them, so a link in the Sounds folder cannot reach another file.
  let resolved: string;
  try {
    resolved = fs.realpathSync(path.resolve(value));
  } catch {
    throw new Error("That sound file no longer exists.");
  }
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw new Error("That file is not a generated StudioForge sound.");
  }
  const relative = path.relative(realRoot, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || path.extname(resolved).toLowerCase() !== ".wav") {
    throw new Error("That file is not a generated StudioForge sound.");
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error("That sound file no longer exists.");
  return resolved;
}

ipcMain.handle("sound:open", async (_event, file: unknown) => {
  try {
    const error = await shell.openPath(soundFile(file));
    return { ok: !error, message: error || undefined };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("sound:reveal", (_event, file: unknown) => {
  try {
    shell.showItemInFolder(soundFile(file));
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("sound:read", (_event, file: unknown) => {
  try {
    const resolved = soundFile(file);
    const bytes = fs.readFileSync(resolved);
    if (bytes.length > 24 * 1024 * 1024) return { ok: false, message: "That sound is too large to preview here." };
    return { ok: true, dataUrl: `data:audio/wav;base64,${bytes.toString("base64")}` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

/** Generated images are opened, revealed or previewed only from the app's own Images folder. */
function generatedImageFile(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("No image file was given.");
  const root = path.join(app.getPath("downloads"), "StudioForge AI", "Images");
  // Resolve links before checking them, so a link in the Images folder cannot reach another file.
  let resolved: string;
  try {
    resolved = fs.realpathSync(path.resolve(value));
  } catch {
    throw new Error("That image file no longer exists.");
  }
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    throw new Error("That file is not a generated StudioForge image.");
  }
  const relative = path.relative(realRoot, resolved);
  const extension = path.extname(resolved).toLowerCase();
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || ![".png", ".jpg", ".jpeg", ".webp"].includes(extension)) {
    throw new Error("That file is not a generated StudioForge image.");
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) throw new Error("That image file no longer exists.");
  return resolved;
}

ipcMain.handle("image:open", async (_event, file: unknown) => {
  try {
    const error = await shell.openPath(generatedImageFile(file));
    return { ok: !error, message: error || undefined };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("image:reveal", (_event, file: unknown) => {
  try {
    shell.showItemInFolder(generatedImageFile(file));
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

/** The transcript stores only the path; this rebuilds a small preview when the chat is reopened. */
ipcMain.handle("image:preview", (_event, file: unknown) => {
  try {
    const image = nativeImage.createFromPath(generatedImageFile(file));
    if (image.isEmpty()) return { ok: false, message: "That image could not be opened." };
    const { width, height } = image.getSize();
    const scale = Math.min(1, 480 / Math.max(width, height));
    const preview = scale < 1
      ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: "best" })
      : image;
    return { ok: true, dataUrl: preview.toDataURL() };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

/** Copy through Electron so it works even when the page's clipboard permission is refused. */
ipcMain.handle("clipboard:write", async (_e, text: string) => {
  clipboard.writeText(String(text));
  // Read back: the page needs to know whether the copy actually happened.
  return (await clipboard.readText()) === String(text);
});

/** Read a built-in skill's real instructions from Studio, so the panel can show what the AI gets. */
ipcMain.handle("skills:readStudio", async (_e, name: string) => {
  if (!STUDIO_SKILLS.some((k) => k.name === name)) return { ok: false, message: "That is not a built-in Studio skill." };
  if (bridge.getState().status !== "connected") {
    return { ok: false, message: "Connect Roblox Studio to read its built-in skill instructions." };
  }
  try {
    return { ok: true, text: await loadSkill(bridge, name as SkillName) };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
});

ipcMain.handle("skills:delete", (_e, id: string) => {
  const s = readSettings();
  s.customSkills = (s.customSkills ?? []).filter((c) => c.id !== id);
  writeSettings(s);
  return { ok: true };
});

/** Pick one image file and return it as a data URL for display and (later) model input. */
ipcMain.handle("files:pickImage", async () => {
  const res = await dialog.showOpenDialog({
    title: "Attach an image",
    properties: ["openFile"],
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const file = res.filePaths[0];
  const bytes = fs.readFileSync(file);
  if (bytes.length > 20 * 1024 * 1024) throw new Error("Images must be 20 MB or smaller.");
  const ext = path.extname(file).slice(1).toLowerCase();
  const mime = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  return { name: path.basename(file), dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
});

/** One Connect request at a time: two quick clicks must not open Studio twice or restart the bridge. */
let studioConnect: Promise<PairingState> | null = null;
ipcMain.handle("studio:connect", () => {
  autoConnect = true;
  clearAutoTimer();
  if (studioConnect) return studioConnect;
  studioConnect = (async () => {
    const state = bridge.getState();
    if (state.status === "connected") return state;
    if (state.status === "connecting" && state.stage !== "wait") return state;
    // Pressing Connect is a clear request to pair: if Studio is installed but closed, open it and
    // let the running bridge wait for it. Silent auto-pairing never opens Studio on its own.
    let openedStudio = false;
    try {
      if (!(await studioRunning()) && studioInstalled()) {
        openedStudio = openStudio().ok;
      }
    } catch {
      /* keep pairing even if the Studio check fails */
    }
    return bridge.connect({ openingStudio: openedStudio });
  })().finally(() => {
    studioConnect = null;
  });
  return studioConnect;
});
ipcMain.handle("studio:disconnect", () => {
  // A deliberate disconnect is honoured: auto-pairing stops until Connect is pressed again.
  autoConnect = false;
  clearAutoTimer();
  return bridge.disconnect();
});
ipcMain.handle("studio:state", () => bridge.getState());

/* ---- The parts modeler: editable Roblox Parts built locally and inserted into Studio. ---- */
ipcMain.handle("model:preview", async (_event, raw: unknown) => {
  try {
    const input = raw as ModelGenerationOptions;
    const preview = buildModelPreview(input);
    const built = buildGeneratedMeshGlb(
      {
        parts: preview.parts.map((item) => ({
          name: item.name,
          shape: item.shape,
          size: item.size,
          pos: item.position,
          color: item.color,
          mat: item.material,
        })),
      },
      input.detail,
    );
    return {
      ok: true,
      category: preview.category,
      partCount: preview.partCount,
      preview: built.glb.toString("base64"),
      triangles: built.triangles,
      bytes: built.glb.length,
      warnings: built.warnings,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("model:build", async (_event, raw: unknown) => {
  try {
    const input = raw as ModelGenerationOptions;
    const built = buildModelGenerationCode(input);
    if (bridge.getState().status !== "connected") {
      return { ok: false, message: "Connect Roblox Studio to build the parts, or keep the preview and connect later." };
    }
    const text = await bridge.callStudioTool("execute_luau", { code: built.code, datamodel_type: "Edit" });
    return {
      ok: true,
      message: text.trim() || `Created ${built.partCount} editable parts in Workspace.GeneratedModels.`,
      category: built.category,
      partCount: built.partCount,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
});

/* ---- The 3D generator: the online free sculptor or the on-PC model. ---- */
// An imported model lives in userData and wins over the bundled placeholder.
loadInstalledModel();
// A model exported by another PC lands in Downloads: install it without asking.
startModelImportWatcher((status) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send("model:changed", status);
});

/* ---- Installer-bundled training seed. Existing user files always win. ---- */
const seededTrainerAssets = seedBundledTrainerAssets();

/* ---- Optional: a small, user-sized training contribution from this PC. ---- */
// Forge chat auto-training refines each finished chat with the teacher the user picked: the free
// online routes (Best keyless AI) or the on-PC engine under the Trainer's CPU/GPU limits (Local AI).
setForgeChatTeacherRunner(async (input, context) => {
  if (context.mode === "local") {
    await ensureLocalTeacherEngine(trainingResourceSettings());
    try {
      return await requestForgeChatLocalTeacherLesson(input, { signal: context.signal });
    } finally {
      releaseLocalTeacherEngine();
    }
  }
  return requestForgeChatTeacherLesson(input, { signal: context.signal });
});
registerContribution();
setForgeChatUpdatedListener(() => nudgeForgeChatContribution());
setForgeStudentTrainerRunner(startForgeStudentTraining);
registerForgeIpc();
registerForgeChatIpc();
registerUninstallIpc({
  prepare: async () => {
    stopContribution();
  },
  quitting: () => {
    uninstallRequested = true;
  },
});
// Keep the loss curve moving even while the Training tab is closed. This is the same cheap,
// no-WMI run scan the tab uses; the persisted history is what makes the graph useful later.
const trainingHistoryTimer = setInterval(() => {
  if (!contributionStatus().enabled) return;
  try {
    trainerMonitorRuns();
  } catch {
    // A missing status file or a locked history write must never affect training.
  }
}, 15_000);
trainingHistoryTimer.unref?.();
ipcMain.handle("contribute:status", () => contributionStatus());
ipcMain.handle("contribute:save", (_event, input: Partial<ContributionSettings>) =>
  saveContribution(input ?? {}));
ipcMain.handle("contribute:focus", (_event, prompt: string) => startFocusTraining(String(prompt ?? "")));
ipcMain.handle("contribute:stop", () => {
  stopContribution();
  return contributionStatus();
});

/* ---- App updates: packaged builds with an update feed, plus the local proof build. ---- */
ipcMain.handle("updates:status", () => updateStatus());
ipcMain.handle("updates:check", () => checkForUpdatesNow());
ipcMain.handle("updates:install", () => installDownloadedUpdate());
ipcMain.handle("updates:log", () => updateLog());

/* ---- Training data: dropped scene packs merge into the trainer automatically. ---- */
registerTrainingData((status) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send("training:dataImported", status);
  // The corpus changed, so a contribution pass runs next instead of waiting out the interval.
  nudgeContribution();
});
ipcMain.handle("account:profile", () => {
  const account = currentAccount();
  if (!account) return { ok: false, signedIn: false, email: "", name: "", avatar: "" };
  return {
    ok: true,
    signedIn: true,
    email: account.email,
    name: savedDisplayName(),
    avatar: savedAvatar(),
  };
});

ipcMain.handle("account:saveProfile", async (_event, input: { name?: unknown; avatar?: unknown }) => {
  const account = currentAccount();
  if (!account) {
    return { ok: false, signedIn: false, email: "", name: "", avatar: "", message: "Sign in first." };
  }
  const result = await saveAccountProfile(account.email, input ?? {});
  if (!result.ok) {
    return { ok: false, signedIn: true, email: account.email, name: savedDisplayName(), avatar: savedAvatar(), message: result.message };
  }
  return {
    ok: true,
    signedIn: true,
    email: account.email,
    name: result.profile.name,
    avatar: result.profile.avatar,
  };
});

ipcMain.handle("leaderboard:get", () => contributionLeaderboard());
ipcMain.handle("leaderboard:donations", () => donationLeaderboard());
ipcMain.handle("leaderboard:saveDonation", (_event, status: { total: number; months: Record<string, number> }) => writeDonationStatus(status));
ipcMain.handle("training:status", () => trainingDataStatus());
ipcMain.handle("training:import", () => triggerTrainingImport());
ipcMain.handle("training:grow", (_event, count?: number) =>
  growMoreScenes(Number(count) || 1_000, (status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("training:dataImported", status);
    // More scenes should be learned now, not after the ordinary wait between passes.
    nudgeContribution();
  }));
ipcMain.handle("training:reveal", async () => {
  const result = await shell.openPath(trainingDataFolder());
  return { ok: !result, path: trainingDataFolder(), message: result };
});

/* ---- Training monitor, built into the app: reads this PC's trainer files directly. ---- */
ipcMain.handle("monitor:state", () => trainerMonitorState());
ipcMain.handle("monitor:runs", () => trainerMonitorRuns());
ipcMain.handle("monitor:reveal", async (_event, which: unknown) => {
  const folders = monitorFolders();
  const target = which === "trainer" ? folders.trainer : folders.contribute;
  try {
    fs.mkdirSync(target, { recursive: true });
  } catch {
    // Opening a missing folder still gives Explorer a useful message.
  }
  const error = await shell.openPath(target);
  return { ok: !error, path: target, message: error };
});

setOwnFieldDirectory(app.getPath("userData"));
// Texture training writes a checkpoint into the profile. Point both this process and the mesh
// utility worker at it; the bundled checkpoint remains the fallback until one exists.
const materialCheckpoint = path.join(app.getPath("userData"), "material-model.json");
setMaterialModelCheckpoint(materialCheckpoint);
process.env.SF_MATERIAL_MODEL = materialCheckpoint;
registerTrainIpc({ getWindow: () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null });

/* ---- Save your progress: an encrypted blob in the user's own Supabase account. ---- */
registerSupabaseSaveIpc({
  getSettings: () => {
    const s = readSettings();
    return {
      askBeforeEdits: s.askBeforeEdits === true,
      allowAiMeshTool: s.allowAiMeshTool !== false,
      showTips: s.showTips !== false,
      displayName: cleanDisplayName(s.displayName, { allowProductName: isOwnerAccount(currentAccount()?.email) }),
    };
  },
  getSkills: () => (readSettings().customSkills ?? []).map((c) => ({ ...c })),
  applySettings: (remote, skills) => {
    const s = readSettings();
    if (remote) {
      if (typeof remote.askBeforeEdits === "boolean") s.askBeforeEdits = remote.askBeforeEdits;
      if (typeof remote.allowAiMeshTool === "boolean") s.allowAiMeshTool = remote.allowAiMeshTool;
      if (typeof remote.showTips === "boolean") s.showTips = remote.showTips;
      const displayName = cleanDisplayName(remote.displayName, {
        allowProductName: isOwnerAccount(currentAccount()?.email),
      });
      if (displayName) s.displayName = displayName;
    }
    if (skills?.length) {
      // Apply the same limits as the Skills editor; a cloud save cannot smuggle in a broken skill.
      const next = new Map((s.customSkills ?? []).map((c) => [c.name, c] as const));
      for (const skill of skills) {
        if (!/^[a-z][a-z0-9-]{1,39}$/.test(skill.name)) continue;
        if (STUDIO_SKILLS.some((k) => k.name === skill.name) || findTrainingPack(skill.name)) continue;
        if (!skill.description || skill.description.length > MAX_SKILL_DESCRIPTION) continue;
        if (!skill.body || skill.body.length > MAX_SKILL_BODY) continue;
        next.set(skill.name, {
          id: next.get(skill.name)?.id ?? crypto.randomUUID(),
          name: skill.name,
          description: skill.description,
          body: skill.body,
          enabled: skill.enabled !== false,
        });
      }
      s.customSkills = [...next.values()].slice(0, 80);
    }
    writeSettings(s);
    return { ok: true, message: "Preferences and custom skills restored from your save." };
  },
});

registerMeshIpc({
  get: () => {
    const s = readSettings();
    return { engine: "local" as const };
  },
  setEngine: (engine) => {
    const s = readSettings();
    s.meshEngine = engine;
    s.meshEnginePicked = true;
    writeSettings(s);
  },
}, {
  connected: () => bridge.getState().status === "connected",
  runLuau: (code) => bridge.callStudioTool("execute_luau", { code, datamodel_type: "Edit" }),
});

/** What the chat model can actually do right now, so the panel does not have to guess. */
ipcMain.handle("studio:tools", async () => {
  if (bridge.getState().status !== "connected") return { tools: [], total: 0 };
  try {
    const all = await bridge.listTools();
    const offered = new Set(STUDIO_TOOLSET as readonly string[]);
    return {
      tools: all.filter((t) => offered.has(t.name)).map((t) => ({ name: t.name, description: t.description ?? "" })),
      total: all.length,
    };
  } catch {
    return { tools: [], total: 0 };
  }
});
ipcMain.handle("studio:setActive", (_e, id: string) => bridge.setActive(id));

/** The screen sizes a full device pass covers, so a caller can list them without guessing. */
ipcMain.handle("studio:devices", () =>
  DEVICE_MATRIX.map((d) => ({ id: d.id, label: d.label, form: d.form, width: d.width, height: d.height, core: d.core })),
);
ipcMain.handle("studio:diagnose", () => bridge.diagnose());
ipcMain.handle("studio:openStudio", () => openStudio());
ipcMain.handle("studio:refresh", () => bridge.refresh());
bridge.onChange((s) => {
  placeSnapshot.invalidate();
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("studio:state-changed", s);
  watchAutoConnect(s);
});

/** Gateways that return 200 on /models even for an invalid key, so the key must be tested with a real request. */
const PROVIDER_TIMEOUT_MS = 20_000;
/** A non-streaming recovery request must not become another indefinite wait. */
const COMPLETION_FALLBACK_TIMEOUT_MS = 120_000;

/** Base URLs are checked before any key is sent, so a typo fails with a clear message. */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/** Flatten an error and its cause chain: fetch() hides the real code (ENOTFOUND, ECONNREFUSED) in cause. */
function errorText(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (!(current instanceof Error)) break;
    parts.push(current.message, current.name);
    const code = (current as NodeJS.ErrnoException).code;
    if (code) parts.push(code);
    current = (current as { cause?: unknown }).cause;
  }
  return parts.join(" ");
}

/** Turn a network failure into a sentence that says what to check. */
function reachError(baseUrl: string, err: unknown): string {
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host;
  } catch {
    /* keep the raw URL */
  }
  const msg = errorText(err) || String(err);
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return `The API at ${host} did not respond within ${PROVIDER_TIMEOUT_MS / 1000} seconds. Check your connection, then try again.`;
  }
  if (/bad port/i.test(msg)) return `${host} uses a port that requests are not allowed to use. Try a different port.`;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return `Can't reach ${host}. Check your internet connection, VPN or proxy, then try again.`;
  if (/ECONNREFUSED/i.test(msg)) {
    return `${host} refused the connection. Check the address, or whether a firewall is blocking it.`;
  }
  if (/ECONNRESET|EPIPE/i.test(msg)) return `The connection to ${host} was reset. Try again.`;
  if (/CERT|SSL|TLS/i.test(msg)) return `The secure connection to ${host} failed. Something on this network may be inspecting traffic.`;
  return `Can't reach ${host}. Check your connection, VPN or proxy, then try again.`;
}

/** List models for a free provider. */
ipcMain.handle("provider:models", async (_e, input: { baseUrl: string; providerId: string }) => {
  const providerId = typeof input?.providerId === "string" ? input.providerId : "";
  const baseUrl = fixedProviderUrl(providerId);
  if (!baseUrl) return { ok: false, code: "url", message: "Choose a supported provider." };
  // LLM7 accepts a non-secret public bearer value; every other keyless route sends none.
  const key = keylessToken(providerId);
  const keyed = FREE_KEY_PROVIDERS.find((provider) => provider.id === providerId);
  if (keyed) {
    // The curated list is static, so no request spends the key or its free quota.
    if (!freeKeyFor(providerId)) {
      return {
        ok: false,
        code: "auth",
        message: `This build has no ${keyed.name} key.`,
      };
    }
    const models = mapModels(keyed.models).map((model) => ({ ...model, free: true }));
    return { ok: true, code: "ok", message: "Loaded", models: normalizeReasoning(models) };
  }
  if (providerId === RELAY_PROVIDER_ID) {
    const relay = await fetchRelayModels(baseUrl);
    if (!relay.ok) return { ok: false, code: relay.code, message: relay.message, retrySeconds: relay.retrySeconds };
    const listed = listableModels(providerId, rawModelList(relay.payload));
    const models = mapModels(listed).map((m) => ({ ...m, free: true }));
    return {
      ok: true,
      code: "ok",
      message: "Loaded",
      models: normalizeReasoning(models),
    };
  }
  if (providerId === "ovh") {
    // OVH's anonymous model list shares the same 2-requests-a-minute limit as chat. The top-tier
    // models are fixed, so show them without spending a request on the catalogue.
    const models = mapModels(OVH_MODELS).map((m) => ({ ...m, free: true }));
    return { ok: true, code: "ok", message: "Loaded", models: normalizeReasoning(models) };
  }
  if (providerId === "aihorde") {
    // Horde's model list describes volunteer workers, not a stable serving catalogue. The
    // strongest tool-capable models are fixed, so opening the picker does not spend a queue slot.
    const models = mapModels(AIHORDE_MODELS).map((m) => ({ ...m, free: true }));
    return { ok: true, code: "ok", message: "Loaded", models: normalizeReasoning(models) };
  }
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, code: "auth", message: "This free provider rejected the request. Pick another free provider." };
    if (res.status === 404) return { ok: false, code: "url", message: "This address has no model list (HTTP 404). Check the base URL." };
    if (res.status === 429) return { ok: false, code: "rate", message: "Rate limit reached while loading models. Wait a moment, then retry." };
    if (!res.ok) return { ok: false, code: "server", message: `The provider returned HTTP ${res.status}.` };
    const j = await res.json();
    // Accept both the OpenAI { data } envelope and a bare catalog array. LLM7 publishes paid
    // and free models together, so its keyless view is narrowed to the free turbo chat tier.
    const listed = listableModels(providerId, rawModelList(j));
    // Every model in this build is reached through a keyless path, so it is free on that path.
    const models = mapModels(listed).map((m) => ({ ...m, free: true }));
    // Some providers publish a human name; others only ship an id and the app formats it.
    // Some providers publish no capabilities; documented levels are added for exact model ids.
    return {
      ok: true,
      code: "ok",
      message: "Loaded",
      models: normalizeReasoning(models),
    };
  } catch (err) {
    return { ok: false, code: "network", message: reachError(baseUrl, err) };
  }
});

/** Test a provider model with a tiny request. Defaults to the saved provider, but the menu can test one it is configuring. */
ipcMain.handle("provider:test", async (_e, input?: { providerId?: string; baseUrl?: string; model?: string }) => {
  const s = readSettings();
  const providerId = typeof input?.providerId === "string" ? input.providerId : s.providerId ?? "kilo";
  if (isForgeProvider(providerId)) {
    // Forge V1.0 runs only on StudioForge's own model on this PC, so test that engine directly.
    try {
      await ensureLocalForgeEngine();
    } catch (err) {
      return { ok: false, code: "local", message: err instanceof Error ? err.message : String(err) };
    }
  }
  const baseUrl = fixedProviderUrl(providerId);
  if (!baseUrl) return { ok: false, code: "url", message: "Choose a supported provider." };
  let safeBaseUrl: string;
  try {
    safeBaseUrl = requireChatBaseUrl(providerId, baseUrl, { relayUrl: RELAY_URL, forgeLocalUrl: FORGE_TRANSPORT.baseUrl });
  } catch (err) {
    return { ok: false, code: "url", message: err instanceof Error ? err.message : String(err) };
  }
  const model = isForgeProvider(providerId)
    ? FORGE_TRANSPORT.model
    : typeof input?.model === "string" ? input.model.trim() : (s.model ?? "").trim();
  const key = isForgeProvider(providerId)
    ? readLocalForgeEngineKey()
    : freeKeyFor(providerId) ?? keylessToken(providerId);
  if (!baseUrl) return { ok: false, message: "This provider needs a base URL first." };
  if (!model) return { ok: false, message: "Choose a model first." };
  if (isFreeKeyProvider(providerId) && !key) {
    return { ok: false, code: "auth", message: "This build has no free route for this provider." };
  }
  if (providerId === RELAY_PROVIDER_ID) return testRelayModel(safeBaseUrl, model);
  try {
    const res = await fetch(`${safeBaseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with OK." }],
        // AI Horde rejects tiny ceilings; the probe only needs a visible word.
        max_tokens: providerId === "aihorde" ? 20 : 5,
      }),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        code: "auth",
        message: isFreeKeyProvider(providerId)
          ? "The app's free route was rejected. Pick another free model, or try again later."
          : "This free provider rejected the request. Pick another free provider.",
      };
    }
    if (res.status === 402) {
      const detail = await res.text().catch(() => "");
      const retrySeconds = providerRetrySeconds(detail, res.headers.get("retry-after")) ?? undefined;
      return {
        ok: false,
        code: "credit",
        retrySeconds,
        message: retrySeconds
          ? `This model is ${BUSY_OR_UNAVAILABLE}. Try again in ${formatProviderWait(retrySeconds)}, or choose ${FREE_MODEL_CHOICE}.`
          : `This model is ${BUSY_OR_UNAVAILABLE}. Choose ${FREE_MODEL_CHOICE}.`,
      };
    }
    if (res.status === 429) {
      const detail = await res.text().catch(() => "");
      const retrySeconds = providerRetrySeconds(detail, res.headers.get("retry-after")) ?? undefined;
      return {
        ok: false,
        code: "rate",
        retrySeconds,
        message: retrySeconds
          ? `This model is busy. Try again in ${formatProviderWait(retrySeconds)}, or choose ${FREE_MODEL_CHOICE}.`
          : `This model is ${BUSY_OR_UNAVAILABLE}. Try again later, or choose ${FREE_MODEL_CHOICE}.`,
      };
    }
    if (res.status === 404 || res.status === 410) {
      return { ok: false, code: "model", message: `This provider no longer serves “${model}” for chat (HTTP ${res.status}). Pick a different model.` };
    }
    if (res.status === 400) {
      // Some catalogs list embedding or image models next to chat models.
      const body = await res.text();
      const detail = /model/i.test(body) ? " The model may not support chat completions." : "";
      return { ok: false, code: "request", message: `The provider rejected the request (HTTP 400).${detail}` };
    }
    if (!res.ok) {
      return {
        ok: false,
        code: "server",
        message:
          res.status >= 500
            ? `The provider is ${BUSY_OR_UNAVAILABLE} (HTTP ${res.status}). Try again shortly, or choose ${FREE_MODEL_CHOICE}.`
            : `The provider rejected the test request (HTTP ${res.status}). Check the model and account, then try again.`,
      };
    }
    return { ok: true, code: "ok", message: "Connected. The model answered." };
  } catch (err) {
    return { ok: false, code: "network", message: reachError(baseUrl, err) };
  }
});

/**
 * A chat attachment arrives as a data URL, but the 3D tool can only trace a real file. Stash each
 * attached image on disk once and tell the model where it is, so "make this" can pass the path as
 * generate_3d_model's referenceImage. The image part stays in place for vision.
 */
function persistChatImages(messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>): void {
  const directory = path.join(app.getPath("userData"), "chat-images");
  for (const message of messages) {
    if (message.role !== "user" || !Array.isArray(message.content)) continue;
    for (const part of [...message.content]) {
      if (!part || typeof part !== "object") continue;
      const record = part as { type?: unknown; image_url?: { url?: unknown } };
      if (record.type !== "image_url" && record.type !== "image") continue;
      const url = typeof record.image_url?.url === "string" ? record.image_url.url : "";
      const match = /^data:image\/(png|jpe?g|webp|gif);base64,([a-z0-9+/=\s]+)$/i.exec(url);
      if (!match) continue;
      const extension = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
      const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
      if (bytes.length < 64 || bytes.length > 20 * 1024 * 1024) continue;
      const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
      const file = path.join(directory, `${digest}.${extension}`);
      try {
        fs.mkdirSync(directory, { recursive: true });
        if (!fs.existsSync(file)) fs.writeFileSync(file, bytes);
      } catch {
        continue;
      }
      const alreadyNoted = message.content.some((entry) =>
        entry && typeof entry === "object"
        && (entry as { type?: unknown }).type === "text"
        && String((entry as { text?: unknown }).text ?? "").includes(file));
      if (!alreadyNoted) {
        message.content.push({
          type: "text",
          text: `[The user's attached image is saved at ${file}. When the request is to build this object as a 3D model, pass this exact local path as referenceImage to generate_3d_model. Never replace it with a web link or an example path.]`,
        });
      }
    }
  }
}

/** Streams a chat completion back to the renderer as chat:chunk events. */
ipcMain.handle("chat:send", async (e, messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>, requestId: string, mode?: string) => {
  persistChatImages(messages);
  const requestedMode = normalizeChatMode(mode);
  const planMode = requestedMode === "Plan";
  let s = readSettings();
  // Forge V1.0 is resolved to its local engine route below; keep its app profile flag for its lessons.
  const forgeProfile = isForgeProvider(s.providerId);
  // A keyed free option uses the owner's key; some keyless gateways still require any bearer value.
  let key = freeKeyFor(s.providerId ?? "") ?? keylessToken(s.providerId) ?? "";
  const send = (payload: object) => {
    e.sender.send("chat:event", { requestId, ...payload });
  };
  if (s.chatDefaultNotice) {
    send({
      type: "notice",
      message: "Forge V1.0 now runs only on StudioForge's own model trained on this PC. Qwen2.5 Coder 1.5B is only the teacher used for training; it never answers Forge chat. Forge V1.0 can edit scripts with multi_edit and search the internet with web_search. Forge chat and its lessons stay on this PC unless you pick another model or switch the chat teacher to Best keyless AI. Ollama and LM Studio chat stay removed.",
    });
    s.chatDefaultNotice = false;
    try {
      writeSettings(s);
    } catch {
      // A read-only data folder still shows the notice in this session.
    }
  }
  // Forge V1.0 owns the visible model id and voice. Every reply runs on StudioForge's own
  // model on this PC; the own-model server stays an implementation detail and never
  // becomes the picker name. Qwen is only the training teacher on port 11436.
  if (isForgeProvider(s.providerId)) {
    s = resolveForgeChatSettings(s);
    key = "";
  }
  if (!s.model) {
    return send({ type: "error", code: "model", message: "Choose a model from the model menu first." });
  }
  if (isForgeProvider(s.providerId)) {
    // The renderer's work strip names our own model while its local engine starts on this PC.
    send({ type: "status", message: FORGE_LOADING_NOTICE });
    try {
      await ensureLocalForgeEngine();
    } catch (err) {
      return send({ type: "error", code: "local", message: err instanceof Error ? err.message : String(err) });
    }
  }
  const controller = new AbortController();
  controllers.set(requestId, controller);
  // Bind this whole turn to its original connection and Studio window.
  const studioTarget = bridge.captureTarget();
  // Studio tools are offered only while Studio is connected, so the model never promises actions it cannot take.
  let studioTools: Awaited<ReturnType<typeof bridge.listTools>> = [];
  if (studioTarget) {
    try {
      // A hung bridge must not leave the composer waiting forever before the first token.
      studioTools = await Promise.race([
        bridge.listTools(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Studio took too long to list its tools.")), 5000)),
      ]);
    } catch {
      studioTools = [];
    }
  }
  const offeredTools = studioToolDefs(studioTools);
  // Blocky and Smooth build locally with nothing installed, so the setting alone enables the tool.
  // On by default: the bundled local modeler needs no download or GPU. A saved false still wins.
  const aiMeshToolOn = !planMode && s.allowAiMeshTool !== false;
  const allDefs = [
    loadToolDef(),
    ASK_USER_TOOL_DEF,
    WEB_SEARCH_TOOL_DEF,
    AI_IMAGE_TOOL_DEF,
    AI_SOUND_TOOL_DEF,
    ...(studioTarget ? [AI_UI_TOOL_DEF] : []),
    ...(studioTarget ? [AI_RIG_TOOL_DEF] : []),
    ...(studioTarget ? [AI_INSERT_TOOL_DEF] : []),
    ...(aiMeshToolOn ? [AI_MESH_TOOL_DEF, AI_MESH_EDIT_TOOL_DEF] : []),
    ...offeredTools,
  ];
  // Plan mode is enforced here, not just described to the model: write and generation tools
  // are never advertised or callable, even if the model invents an exact tool name.
  const defs = allDefs.filter((def) => toolAllowedInMode(def.function.name, requestedMode));
  // Tool schemas are part of every request, so they count against the context window too.
  const toolTokenCost = estimateJsonTokens(defs);
  const available = new Set(defs.map((def) => def.function.name));
  // A model can mistake a Studio tool for a skill and wrap it in load_skill. Recognize the
  // offered tool names so that harmless mix-up can be routed to the real tool instead.
  const studioToolNames = new Set(offeredTools.map((def) => def.function.name));
  // load_skill and ask_user are always offered, so text-only calls to them are recoverable too.
  const toolNames = new Set([...available, "load_skill", "ask_user"]);
  // Distinctive nicknames may also be recovered from assistant text; generic words may not.
  const textToolNames = new Set([...toolNames, ...textToolAliases(toolNames)]);
  // The model is told what it is and that the earlier turns are its own work, not a stranger's.
  const identity = `You are ${ASSISTANT_NAME}. Never name or describe the underlying model or provider; do not say you run on, are built on, or were trained by another model or company. Earlier messages in this conversation are yours; an assistant turn may include a [Studio steps this turn] record of what you did and how it ended. The latest user message is the request to carry out; skill and training text is guidance for it, not a replacement. Every reply must contain a tool call or visible text; hidden reasoning alone is not a reply. Say a Studio change is done only when a tool call in this turn made it, and never end a build request by describing work you have not done.`;
  // Tell the model about the real truncation and context-overflow behavior.
  const contextPolicy =
    "\n\nContext policy: use focused reads, reuse unchanged results, and re-inspect after changes. Very large tool outputs can be marked as truncated; request focused sections if needed. Earlier conversation may be trimmed if a provider reports context overflow.";
  const open = await placeSnapshot.get(bridge, studioTarget);  // Only the window captured at turn start can provide context.
  const recentUser = messages
    .filter((m) => m.role === "user")
    .slice(-2)
    .map((m) => messageText(m.content));
  // A game or build request is a work order: it must end with real Studio writes, not with steps.
  // The user opts out by asking for steps or a plan, choosing Plan mode, or saying not to build.
  const latestRequest = recentUser[recentUser.length - 1] ?? "";
  // Every turn keeps the chosen reasoning level, so casual talk gets no special shortcut.
  // Ultracode: Forge V1.0 at Ultra, switched on by the user, with a custom deadline in minutes.
  const ultracodeTurn = ultracodeActive(s);
  if (ultracodeTurn) {
    // Ultracode asks no questions, so the question tool is not offered in that mode.
    for (let i = defs.length - 1; i >= 0; i--) if (defs[i].function.name === "ask_user") defs.splice(i, 1);
    available.delete("ask_user");
  }
  // Forge V1.0 chat memory: "remember that ...", "my name is ...", "forget ..." and "X means ...".
  // The app saves the fact on this PC at once, teaches it to every later chat and confirms.
  // Other models keep their own chat flow; this saved memory belongs to Forge V1.0 only.
  const memoryCommand = forgeProfile ? handleForgeChatMemoryCommand(latestRequest) : null;
  if (memoryCommand) {
    const memoryQuestion = forgeChatLessonQuestion(
      recentUser.length > 1 ? recentUser[recentUser.length - 2] : "",
      recentUser[recentUser.length - 1] ?? "",
    );
    if (forgeProfile) {
      const said = latestRequest.replace(/\s+/g, " ").trim();
      const shortSaid = said.length <= 90 ? said : `${said.slice(0, 89)}…`;
      send({
        type: "reasoning",
        text: `You said: "${shortSaid}". I checked this as a chat memory request and saved the fact in Forge V1.0's chat memory on this PC, so I can recall it in later chats.`,
      });
    }
    send({ type: "status", message: memoryCommand.status });
    setImmediate(() => {
      try { rememberForgeChatTurn(memoryQuestion, memoryCommand.reply); } catch { /* learning must not break the reply */ }
    });
    send({ type: "delta", text: memoryCommand.reply });
    send({ type: "done" });
    controllers.delete(requestId);
    return;
  }
  // Forge V1.0 web search runs in the app through StudioForge Search: its own local index,
  // page reader, ranking and cited answer synthesis, plus live keyless web sources.
  // No Forge chat text goes to a remote LLM; only the search phrase leaves this PC.
  // Memory recall questions and word lookups go to Forge V1.0 first: its saved chat memory,
  // teacher word lessons and wordbook answer locally, and an unknown word replies with the
  // seamless lookup line that the auto-search branch below turns into a real StudioForge Search.
  // A search mixed with a Studio change goes through the tool loop so the model can search and
  // then call multi_edit or another Studio tool in the same turn.
  const searchWithStudioAction = /\b(?:and|then)\s+(?:also\s+)?(?:edit|update|change|modify|patch|create|make|build|write|add|insert)\b[^.!?\n]{0,60}\b(?:script|localscript|modulescript|place|studio|game|part|gui|ui|model)\b/i.test(latestRequest);
  if (forgeProfile && wantsDirectWebSearch(latestRequest) && !isForgeChatLocalQuestion(latestRequest) && !searchWithStudioAction) {
    try {
      const query = webSearchQuery(latestRequest) || latestRequest;
      if (query.trim().length < 2) {
        send({ type: "done" });
        return;
      }
      const toolId = `web_search_${Date.now()}`;
      send({
        type: "tool",
        id: toolId,
        name: "web_search",
        label: "StudioForge Search",
        status: "loading",
        detail: `${query} · deep search: index + live web`,
        at: Date.now(),
      });
      send({ type: "status", message: `StudioForge Search: looking up "${query}"…` });
      const found = await searchWeb(latestRequest, {
        signal: controller.signal,
        timeoutMs: 12_000,
        cacheDir: app.getPath("userData"),
      });
      if (controller.signal.aborted) {
        send({ type: "stopped" });
        return;
      }
      send({
        type: "tool",
        id: toolId,
        name: "web_search",
        label: "StudioForge Search",
        status: found.results.length ? "loaded" : "failed",
        detail: found.results.length
          ? `${found.results.length} source${found.results.length === 1 ? "" : "s"} · ${found.pagesRead} page${found.pagesRead === 1 ? "" : "s"} read`
          : "No clear results found",
        at: Date.now(),
      });
      const webAnswer = formatWebAnswer(found);
      send({ type: "delta", text: webAnswer });
      if (webAnswer.trim().length >= 40) {
        const turnQuestion = forgeChatLessonQuestion(
          recentUser.length > 1 ? recentUser[recentUser.length - 2] : "",
          recentUser[recentUser.length - 1] ?? "",
        );
        const learnedText = forgeWebLessonText(webAnswer) || webAnswer;
        try { rememberForgeChatWordAnswer(latestRequest, learnedText); } catch { /* memory must not break the reply */ }
        setImmediate(() => {
          try { rememberForgeChatTurn(turnQuestion, learnedText); } catch { /* learning must not break the reply */ }
        });
      }
      send({ type: "done" });
    } finally {
      controllers.delete(requestId);
    }
    return;
  }
  // Max depth is an app-level mode on models without a published level above high. It follows
  // the chosen thinking level for the turn.
  const depth =
    s.thinking === "max"
      ? "\n\nMaximum depth: plan before editing, verify every change with a tool, and review your own work for regressions before you report. Take as many steps as the task needs."
      : "";
  let studioBuildRequest = Boolean(studioTarget) && !planMode && looksLikeStudioBuildRequest(latestRequest);
  let gameBuildRequest = studioBuildRequest && looksLikeGameRequest(latestRequest);
  let workNudgeLimit = studioBuildRequest ? (gameBuildRequest ? 3 : 2) : 0;
  const uiGuidance = uiPromptBlock(uiForTurn(recentUser));
  // A device pass outranks the other packs: its request naturally mentions phones and tablets, so
  // the responsive pack would otherwise match first and the procedure would never arrive.
  const deviceTurn = wantsDevicePass(recentUser[recentUser.length - 1], recentUser.slice(0, -1));
  // A matching subject gets its deep pack now instead of spending a tool round to ask for it.
  const autoPacks = deviceTurn ? [] : autoTrainingPacks(recentUser[recentUser.length - 1] ?? "", s.disabledPacks);
  const trainingGuidance = deviceTurn ? "" : autoTrainingBlock(recentUser[recentUser.length - 1] ?? "", s.disabledPacks);
  // Every chat model speaks with the shared Forge conversation voice, coding standards, logic
  // rules and Forge answer rules, so replies keep the same natural talk and code quality.
  // Forge V1.0 runs on the local engine on this PC; other chat models use free remote routes.
  const chatVoice = `\n\n${CHAT_VOICE}\n\n${CODING_VOICE}\n\n${LOGIC_VOICE}\n\n${FORGE_CHAT_VOICE}`;
  // Every reply check gets the earlier turns, so a short follow-up keeps its coding subject.
  const forgeConversationContext = forgeChatConversationContext(messages, latestRequest);
  // These bodies are already in the system prompt; loading one again would only duplicate it.
  const preloadedSkills = new Set<string>(deviceTurn ? ["sf-device-pass"] : autoPacks.map((pack) => pack.name));
  const deviceGuidance = deviceTurn ? `## Reference: full device pass (built-in training)\n${devicePassPackBody()}` : "";
  const aiMeshGuidance = !planMode && aiMeshToolOn
    ? "\n\n3D model tool: generate_3d_model builds ONE real model on this PC with StudioForge's own modeler, saves the .glb in Downloads/StudioForge AI, and reports its path and statistics. It recognises the subject, blocks out the parts a Roblox modeller would, bakes its materials and surface maps, and finishes with nothing installed — no add-on, no GPU, no download. It also accepts referenceImage (an absolute local image path, usually from generate_image or a file the user names) and referenceViews with front/right/back/left labels; that runs the same image-to-mesh pipeline as the app, tracing the silhouette, carving a depth hull from the labelled views and baking the image's colours. Pass referenceImage or referenceViews only as exact local file paths from the user's attachment note or generate_image; never invent a path or pass a web link, which is ignored. If no local image exists, omit them and build from a complete prompt. If a build fails on a missing reference, retry once without it before asking the user. Use style “block” only when the user asks for a chunky brick/Stud look, and leave texture on unless they ask for a plain model. Before calling it, think through what the object should look like: inspect the place when Studio is connected, match its scale and art direction, and write a prompt that names the silhouette, parts in order, per-part colours and materials, style, pose and how it will be used. It builds ONE object per call, so describe that object completely. A scene, a level or several objects need a call per object, or primitives. A simple prop can also be built live from Part shapes and WedgePart instead, which needs no import; a character that has to animate uses rig_3d_model. It does not insert the mesh itself: insert_3d_model imports the saved .glb into the open place as one real MeshPart, with no upload and no 3D Importer."
    : "";
  const meshEditGuidance = !planMode && aiMeshToolOn
    ? "\n\nMesh edit tool: edit_3d_model changes an existing saved .glb with words instead of rebuilding it. It edits the whole model — size (\"30% taller\", \"bigger\", \"slimmer\"), colour (\"red\", \"gold\", \"darker\"), rotation (\"turn it around\", \"lay it down\"), mirror, smoothing and grounding — and writes a new <name>-edited.glb next to the original, leaving the original unchanged. Use it whenever the user asks to change a model you built or any saved .glb (bigger, taller, thinner, red, smoother, turned around, flipped, and so on); do not call generate_3d_model again for a change to an existing model. It cannot edit one part (wings, head) or add or remove parts: for those, rebuild with generate_3d_model using a new complete prompt, say plainly that it is a new build, and never claim the old model was edited. After an edit, call insert_3d_model with the edited path when the user wants it in the place."
    : "";
  const rigGuidance = !planMode && studioTarget
    ? "\n\nRigging tool: rig_3d_model builds a whole character or creature with the built-in offline Roblox sculptor, splits it into segmented MeshParts at real joint pivots, adds Motor6D joints, keeps per-part materials, and inserts it into Workspace.GeneratedRigs. A humanoid gets an R6-style Humanoid + Animator; a quadruped gets an AnimationController + Animator. It also adds a client-side RigPreview script with a procedural idle/walk cycle; this is live Motor6D motion, not an uploaded animation asset. It needs no Local 3D add-on and saves a .glb reference plus the exact .luau builder in Downloads/StudioForge AI/Rigs. Use it when the user asks to rig a model, add bones or a skeleton, or make a character/creature animatable. It is segmented, not one smooth-skinned MeshPart; do not claim otherwise. The root starts anchored, so unanchor it before physics use. Static props, weapons and accessories are not riggable this way. Verify the preview in a playtest before claiming it animates."
    : "";
  const imageGuidance = planMode
    ? ""
    : "\n\nImage asset tool: generate_image paints a new 2D asset (decal, seamless texture, game icon or UI background) with StudioForge's own free image painter and saves a real PNG in Downloads/StudioForge AI/Images. If that free service is rate-limited or unavailable, it paints a deterministic offline texture or emblem instead and says so. It never calls Roblox's AI or Studio's AI material/mesh tools. Decals and icons are cut out to a real alpha PNG by default; pass transparent:true for any other kind, or transparent:false to keep the painted backdrop. It does not upload: say plainly that the PNG must be uploaded once in Creator Dashboard → Development Items (or Studio's Asset Manager) before a Decal/ImageLabel can reference its asset id. Use it for image art, icons, decals, textures and UI backgrounds instead of asking Roblox's AI.";
  const soundGuidance = planMode
    ? ""
    : "\n\nLocal sound tool: generate_sound is available even when Studio is disconnected. It synthesizes an original 48 kHz 16-bit stereo WAV on this PC from a layered DSP engine and saves it in Downloads/StudioForge AI/Sounds. Use it for UI sounds, impacts, weapons, magic, ambience loops, creature vocals and short instrumental loops. It cannot make speech or singing, and it does not upload to Roblox: say plainly that the WAV must be uploaded once in Creator Dashboard → Development Items → Audio (or Studio's Asset Manager) before a Sound can reference the returned asset id.";
  const uiBuildGuidance = !planMode && studioTarget
    ? "\n\nUI tool: build_ui creates and inserts a complete, responsive ScreenGui into StarterGui, with a real title-screen menu, icon-led headers, clean or bold art direction, category tabs, item icons and rarity, equipped states, progress meters, top-three medals and gamepad focus rings with selection restore. Use it for HUDs, menus, shops, inventories, settings, dialogue, leaderboards and panels instead of hand-writing raw layout code. Supply kind, title, style, tabs, message, items and actions; the app owns the theme, touch targets, safe insets, scrolling, states, toggles and sliders. Use tabs for a shop or inventory with real categories and assign each item to one; use bold only when the game's vibe is playful and big-budget. Replace every sample label with the player's real content, and give the screen one honest primary action; a leftover demo name is not a finished screen. It is a Studio write and follows the approval setting. Demo values are local; wire real purchases, rewards and state to server-authoritative systems before claiming they work."
    : "";
  const insertGuidance = !planMode && studioTarget
    ? "\n\nMesh import tool: insert_3d_model takes a saved .glb path and rebuilds it inside the open place as one real MeshPart in Workspace.GeneratedMeshes, from the model's own triangles and colours. Nothing is uploaded and no asset id or 3D Importer is involved. Use it after generate_3d_model, or for any .glb the user points at; it needs Edit mode. Before placing it, inspect the place (get_studio_state, inspect_instance or screen_capture) and decide the model's size, base point and facing direction from the surrounding ground, walkways, spawn and nearby props. Pass size, position [x, y, z] (bottom-centre, not centre) and rotation so it lands in a clear, reachable, intentional spot. Do not rely on the default grid when the user wants it in their game; use it only for a quick preview. Then verify the model exists and is clear of walls and other objects. It is a Studio write and follows the approval setting."
    : "";
  const systemCoreHead = `${skillIndexPrompt(Boolean(studioTarget), !ultracodeTurn)}${localToolInstructions(defs, false)}${open ? `\n\n[Studio now] ${open}` : ""}${uiGuidance ? `\n\n${uiGuidance}` : ""}${trainingGuidance ? `\n\n${trainingGuidance}` : ""}${deviceGuidance ? `\n\n${deviceGuidance}` : ""}${aiMeshGuidance}${meshEditGuidance}${rigGuidance}${insertGuidance}${imageGuidance}${soundGuidance}${uiBuildGuidance}${planModeGuidance(requestedMode)}${buildGuidance(requestedMode)}`;
  const systemTail = `\n\n${identity}${chatVoice}${depth}${contextPolicy}`;
  // Forge V1.0 recalls its local lessons and older-chat memory; other models keep the core prompt.
  const { systemHead, memoryGuidance } = buildForgePromptBlocks({
    forge: forgeProfile,
    latestRequest,
    conversationContext: forgeConversationContext,
    messages,
    systemCoreHead,
    systemTail,
    modelContext: s.modelContext,
    extraTokens: toolTokenCost,
    reserveTokens: forgeProfile ? FORGE_CHAT_REPLY_RESERVE_TOKENS : undefined,
  });
  let convo: Array<Record<string, unknown>> = [
    { role: "system", content: `${systemHead}${memoryGuidance}${systemTail}` },
    ...messages,
  ];
  const seen = new Map<string, { content: string; stamp: number }>();
  // A skill body is large. Loading the same one twice in a turn only adds latency and noise.
  const loadedSkills = new Set<string>(preloadedSkills);
  // A refused edit is protected for the rest of the turn: even with auto-apply, the same target asks again.
  const declinedWrites = new Set<string>();
  // Review findings are enforced, not advisory. Each target gets two repair attempts in a turn.
  const reviewRepairAttempts = new Map<string, number>();
  // A high ceiling lets long Studio jobs finish; the guards end the loop as soon as it stops learning.
  const loop = emptyLoopState();
  const writeRecovery = studioTarget ? writeRecoveries.forStudio(studioTarget.id) : new WriteRecoveryGuard();
  // A protocol cancellation cannot guarantee Studio stopped a write already executing.
  let currentWrite: { name: string; summary: string; args: Record<string, unknown> } | null = null;
  const READ_RETRY_TOOLS = new Set(["get_studio_state", "get_console_output", "search_game_tree", "inspect_instance", "script_search", "script_grep", "script_read"]);
  const RETRYABLE_READ_ERROR = /Studio is not connected|No Studio instance selected|not connected|connection closed|client is closed|timed out|timeout|ECONN|ECONNRESET|socket|temporar|busy|try again|MCP/i;
  /** Reads are safe to repeat; writes are never retried blindly. */
  async function readStudioWithRetry(name: string, args: Record<string, unknown>, signal: AbortSignal, target?: typeof studioTarget): Promise<string> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await abortable(bridge.callStudioTool(name, args, signal, target ?? undefined), signal);
      } catch (err) {
        last = err;
        const message = err instanceof Error ? err.message : String(err);
        if (signal.aborted || attempt >= 2 || !RETRYABLE_READ_ERROR.test(message)) throw err;
        await abortable(new Promise<void>((resolve) => setTimeout(resolve, 250 * (attempt + 1))), signal);
      }
    }
    throw last;
  }
  /** Run the guard's bounded read-only verification, if a write still needs one. */
  async function inspectPendingWrite(reason: string): Promise<boolean> {
    if (!writeRecovery.needsFreshInspection()) return true;
    if (controller.signal.aborted) return false;
    const plan = writeRecovery.recoveryInspection();
    if (!plan) return false;
    send({ type: "status", message: `Verifying the previous Studio write ${reason}…` });
    try {
      const text = await readStudioWithRetry(plan.name, plan.args, controller.signal, studioTarget);
      writeRecovery.recordInspection(plan.name, plan.args, text.length <= MAX_TOOL_CHARS);
    } catch {
      return false;
    }
    return !writeRecovery.needsFreshInspection();
  }

  /** Verify a prior write automatically instead of showing a failure the model must unwind manually. */
  async function recoverPendingWrite(name: string, placeWriting: boolean): Promise<string | null> {
    const warning = writeRecovery.messageFor(name, placeWriting);
    if (!warning) return null;
    if (!(await inspectPendingWrite(`before ${name}`))) return warning;
    send({ type: "status", message: "Previous Studio write verified — continuing." });
    return writeRecovery.messageFor(name, placeWriting);
  }
  // Free models often stop at a small output ceiling. Continue a finished text reply instead
  // of turning that normal stop into an error; keep the automatic passes bounded.
  let continuations = 0;
  // Every model's code answer gets one hidden correction pass when the Luau check finds a defect.
  let replyRepairRounds = 0;
  // A reply that still has a code defect is shown but is not stored as a local lesson.
  let replyCheckOk = true;
  // A cut-off reply after a Studio write is unfinished work, not an unfinished sentence.
  let wroteThisTurn = false;
  let generatedAssetThisTurn = false;
  let declinedThisTurn = false;
  // True only after a place-changing Studio call succeeded. Nudges and learning use this, not the
  // attempt flag, so a failed write or a read-only call cannot end a build request with steps.
  let changedThisTurn = false;
  // A build request that ends with prose and no write gets pushed back to do the work.
  let workNudges = 0;
  let substitutionNoted = false;
  // A long chat is compacted before the request when the model publishes a window.
  let contextCompacted = false;
  const MAX_REPLY_CONTINUATIONS = 4;
  // Ultracode deadline: work rounds run until this moment, then the turn stops at a clean point.
  const ultracodeStartedAt = Date.now();
  const ultracodeMinutes = ultracodeTurn ? normalizeUltracodeMinutes(s.ultracodeMinutes) : 0;
  const ultracodeTotalMs = ultracodeMinutes * 60_000;
  const ultracodeDeadlineAt = ultracodeTurn ? ultracodeDeadline(ultracodeStartedAt, ultracodeMinutes) : 0;
  const ultracodeWrapMs = ultracodeTurn ? ultracodeWrapWindow(ultracodeTotalMs) : 0;
  let ultracodeWrapNoted = false;
  controller.signal.addEventListener("abort", () => {
    if (currentWrite) writeRecovery.recordFailure(currentWrite.name, currentWrite.summary, currentWrite.args);
  }, { once: true });
  try {
    for (let round = 0; round < LOOP_LIMITS.rounds; round++) {
      if (controller.signal.aborted) throw new Error("Stopped by the user.");
      if (studioTarget) bridge.assertTarget(studioTarget);
      // Ultracode: near the deadline the turn wraps up; at the deadline it stops starting new
      // work and keeps only the final round, so the turn ends at a clean stopping point.
      let ultracodeLastRound = false;
      let roundExtra = "";
      if (ultracodeTurn) {
        const now = Date.now();
        const phase = ultracodePhase(ultracodeDeadlineAt, now, ultracodeWrapMs);
        roundExtra = ultracodeDirective(ultracodeDeadlineAt, now, ultracodeWrapMs);
        if (phase === "wrap" && !ultracodeWrapNoted) {
          ultracodeWrapNoted = true;
          send({ type: "status", message: ultracodeWrapStatus(ultracodeDeadlineAt, now) });
        } else if (phase === "reached") {
          ultracodeLastRound = true;
          send({ type: "status", message: ultracodeReachedStatus(ultracodeMinutes) });
        }
      }
      // Clear old tool output and older back-and-forth before the provider can reject the size.
      // This keeps every user request and only drops them when the window is truly full.
      const forgeTurn = isForgeProvider(s.providerId);
      const beforeTokens = estimateTokens(convo);
      // Forge V1.0 holds back the same 4,608-token reply reserve that its request fit uses, so
      // the first trim never takes more lessons or older chat than the 16K window needs.
      const fitOptions = { extraTokens: toolTokenCost, ...(forgeTurn ? { reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS } : {}) };
      if (fitConversation(convo, s.modelContext, fitOptions) && !contextCompacted) {
        contextCompacted = true;
        send({
          type: "status",
          message: `Compacted older chat from about ${beforeTokens.toLocaleString()} to ${estimateTokens(convo).toLocaleString()} tokens to fit this model's window.`,
        });
      }
      const before = loop.progress;
      let result: StreamedRound;
      try {
        result = await streamRoundWithRetry(s, key, convo, controller.signal, send, toolNames, defs, roundExtra);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof ProviderBusyError && !controller.signal.aborted) {
          // Forge V1.0 stays local: never switch it to a quiet remote route. Its busy error goes
          // straight to the composer as Busy with the engine's wait.
          if (isForgeProvider(s.providerId)) throw forgeBusyError(err);
          // A quoted hour-long quota must not hold the turn open. Remember the route, then try a
          // quieter free route for the rest of this reply.
          markModelBusy(s.providerId ?? "kilo", s.model, err.retrySeconds);
          const tried = new Set([modelKey(s.providerId ?? "kilo", s.model)]);
          let answered: StreamedRound | null = null;
          let lastBusy: unknown = err;
          for (let attempt = 0; attempt < 2 && !answered; attempt += 1) {
            // Choose relative to the route that just failed, not the one the reader first picked.
            const fromProvider = s.providerId ?? "kilo";
            const fallback = quietFallbackFor(fromProvider, s.model, tried);
            if (!fallback) break;
            tried.add(modelKey(fromProvider, s.model));
            tried.add(modelKey(fallback.providerId, fallback.model));
            const previous = s.modelName || s.model;
            send({
              type: "notice",
              message: `${previous} is busy. Trying ${fallback.modelName} (free, usually quieter) for this reply.`,
            });
            s = {
              ...s,
              providerId: fallback.providerId,
              baseUrl: fallback.baseUrl,
              model: fallback.model,
              modelName: fallback.modelName,
              modelReasoning: undefined,
              modelVision: undefined,
              modelContext: fallback.contextWindow,
            };
            key = freeKeyFor(fallback.providerId) ?? keylessToken(fallback.providerId) ?? "";
            // The quiet route may have a smaller window than the busy one; fit before trying it.
            fitConversation(convo, fallback.contextWindow, { extraTokens: toolTokenCost });
            try {
              answered = await streamRoundWithRetry(s, key, convo, controller.signal, send, toolNames, defs, roundExtra);
            } catch (nextErr) {
              if (!(nextErr instanceof ProviderBusyError)) throw nextErr;
              markModelBusy(fallback.providerId, fallback.model, nextErr.retrySeconds);
              lastBusy = nextErr;
            }
          }
          if (!answered) throw lastBusy;
          result = answered;
        } else if (isContextOverflow(message) && !controller.signal.aborted) {
          // A provider can reject the stream itself, before a normal HTTP retry is possible.
          // Prefer the window-aware compaction: it keeps user requests and recent work, while
          // the level cuts below are the fallback for a host whose real limit is smaller.
          let recovered: StreamedRound | null = null;
          // A known window is best. Without one, the rejected size is the only clue: fit the same
          // conversation into half, then a quarter, of what the provider just refused.
          const fitWindow = s.modelContext ?? Math.max(8_192, estimateTokens(convo) + toolTokenCost + 4_096);
          for (const fraction of [0.55, 0.25]) {
            if (recovered) break;
            const target = Math.max(2_048, Math.floor(estimateTokens(convo) * fraction));
            if (!fitConversation(convo, fitWindow, { targetTokens: target, extraTokens: toolTokenCost })) continue;
            send({ type: "status", message: "Compacting older chat to fit this model's context window…" });
            send({ type: "retract" });
            try {
              recovered = await streamRoundWithRetry(s, key, convo, controller.signal, send, toolNames, defs, roundExtra);
            } catch (retryErr) {
              const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr);
              if (!isContextOverflow(retryMessage)) throw retryErr;
            }
          }
          for (let level = 0; level < 4 && !recovered; level++) {
            if (!shrinkConversation(convo, level)) continue;
            send({ type: "status", message: "Shortening older chat context to fit this model…" });
            send({ type: "retract" });
            try {
              recovered = await streamRoundWithRetry(s, key, convo, controller.signal, send, toolNames, defs, roundExtra);
            } catch (retryErr) {
              const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr);
              if (!isContextOverflow(retryMessage)) throw retryErr;
            }
          }
          if (!recovered) throw err;
          result = recovered;
        } else {
          // A remote route can fall back to the keyless pair. If the chosen route is unreachable,
          // keep the turn alive on another free route and say so. A busy 429, rejected model or
          // local runtime never falls back: only a transport-level failure on the first round does.
          const fallback = round === 0 && !controller.signal.aborted ? keylessFallbackAfter(s.providerId, err) : null;
          if (!fallback) throw err;
          const previous = s.modelName || s.model;
          send({
            type: "notice",
            message: `${previous} could not be reached — answering on ${fallback.modelName} (no key) for this reply instead.`,
          });
          s = {
            ...s,
            providerId: fallback.providerId,
            baseUrl: fallback.baseUrl,
            model: fallback.model,
            modelName: fallback.modelName,
            modelReasoning: undefined,
            modelVision: undefined,
            modelContext: publishedContextWindow(fallback.providerId, fallback.model),
          };
                      key = freeKeyFor(fallback.providerId) ?? keylessToken(fallback.providerId) ?? "";
            result = await streamRoundWithRetry(s, key, convo, controller.signal, send, toolNames, defs, roundExtra);
        }
      }
      // Forge V1.0 owns the reply. A missing engine name is accepted because it is not proof of a
      // substitution. A different named engine gets one retry; after that it must not appear as
      // Forge V1.0, because it has different behavior and weights.
      if (forgeTurn && isForgeProvider(s.providerId)) {
        result = await resolveForgeEngineReply(
          result,
          () => streamRoundWithRetry(s, key, convo, controller.signal, send, toolNames, defs, roundExtra),
          async () => {
            send({ type: "discard" });
            send({ type: "status", message: "Forge V1.0's local engine changed models — retrying once…" });
            await abortable(new Promise<void>((resolve) => setTimeout(resolve, 600)), controller.signal);
            if (controller.signal.aborted) throw new Error("Stopped by the user.");
          },
          () => send({
            type: "notice",
            message: "Forge V1.0's local engine did not confirm its declared model. This reply may be weaker; retry if you need the full engine.",
          }),
        );
      }
      // BlockRun borrows free capacity: when the selected model is busy it can answer with a
      // different free model. Never let that swap pass silently, because the substitute may be
      // weaker than the row the user chose. The notice stays on the turn as its history.
      if (s.providerId === "blockrun" && result.model && result.model !== s.model && !substitutionNoted) {
        substitutionNoted = true;
        send({
          type: "notice",
          message: `BlockRun was busy and answered with ${result.model}, not ${s.modelName || s.model}. Retry if you need the selected model.`,
        });
      }
      if (studioTarget) bridge.assertTarget(studioTarget);
      const unknownToolNames = new Map<string, string>();
      let calls = expandEnvelopeCalls(result.toolCalls).map((c, i) => {
        const id = c.id || `call_${round}_${i}`;
        const requestedName = c.function.name;
        const name = normalizeToolName(requestedName, toolNames) ?? repairToolName(requestedName, toolNames);
        if (!name) unknownToolNames.set(id, requestedName);
        return { ...c, id, function: { ...c.function, name: name ?? requestedName } };
      });
      let assistantText: string | null = result.text || null;
      if (calls.length === 0 && !result.truncated && result.text.trim()) {
        // Some models print a tool call as text instead of sending one through the API.
        // Recover it so the turn still does the work instead of ending with raw JSON on screen.
        const repaired = extractTextToolCalls(result.text, textToolNames);
        if (repaired.calls.length > 0) {
          send({ type: "retract" });
          assistantText = null;
          calls = repaired.calls.map((c, i) => ({
            id: `text_${round}_${i}`,
            type: "function" as const,
            function: { name: repairToolName(c.name, toolNames) ?? c.name, arguments: c.arguments },
          }));
        } else if (repaired.cleaned !== result.text.trim()) {
          // Remove orphaned tool-protocol tags even when no call could be recovered.
          send({ type: "retract" });
          if (repaired.cleaned) send({ type: "delta", text: repaired.cleaned });
          assistantText = repaired.cleaned || null;
        }
      }
      if (ultracodeLastRound) {
        // The Ultracode deadline is final: no new work starts, tool calls are ignored, and the turn ends here.
        if (!result.text.trim() || !assistantText) { send({ type: "retract" }); send({ type: "delta", text: ultracodeStoppedNote(ultracodeMinutes) }); }
        send({ type: "done" });
        return;
      }
      if (calls.length === 0) {
        // Defensive: a provider may report a completed round with no visible content. Never end
        // the turn silently after the reasoning pane was the only thing that updated.
        if (!result.text.trim()) {
          send({ type: "retract" });
          send({
            type: "error",
            message: forgeTurn
              ? result.reasoning.trim()
                ? "Forge V1.0's local engine returned only hidden thinking and no visible answer. Nothing was run in Studio. Press Retry to ask again."
                : "Forge V1.0's local engine returned an empty reply on this PC. Nothing was run in Studio. Press Retry to ask again."
              : result.reasoning.trim()
                ? "The model returned only hidden reasoning and no visible answer or tool call; nothing was run in Studio. Retry, or switch to a model that answers directly."
                : "The model returned no visible answer or tool call; nothing was run in Studio. Retry, or switch models.",
          });
          return;
        }
        if (result.truncated && !ultracodeLastRound && continuations < MAX_REPLY_CONTINUATIONS && result.text.trim()) {
          convo.push({ role: "assistant", content: result.text });
          convo.push({ role: "user", content: continuationPrompt(wroteThisTurn) });
          continuations++;
          send({
            type: "status",
            message: forgeTurn
              ? "Forge V1.0 reached its output limit — continuing automatically…"
              : "The free model reached its output limit — continuing automatically…",
          });
          continue;
        }
        if (result.truncated) {
          // Keep this non-fatal: the partial answer is useful and the reader can ask for more.
          send({ type: "delta", text: "\n\n_(Reply cut off by the model's output limit.)_" });
        }
        // Forge V1.0 auto-learning: when its reply is the built-in "no local knowledge" line and
        // the request is a real factual lookup, run StudioForge Search at once, put the cited
        // answer in place of that line, and save it as a chat lesson. A greeting, a question
        // about Forge itself or a build request is never replaced by a web result.
        const searchHandshake = forgeSearchHandshakeQuery(result.text);
        if (forgeTurn && isForgeUnseenReply(result.text) && (wantsAutoWebSearch(latestRequest) || searchHandshake) && !isForgeChatLocalQuestion(latestRequest)) {
          const searchRequest = searchHandshake || latestRequest;
          const query = (webSearchQuery(searchRequest) || searchRequest).trim();
          if (query.length >= 2) {
            send({ type: "retract" });
            const toolId = `web_search_${Date.now()}`;
            send({
              type: "tool",
              id: toolId,
              name: "web_search",
              label: "StudioForge Search",
              status: "loading",
              detail: `${query} · deep search: index + live web`,
              at: Date.now(),
            });
            send({ type: "status", message: `StudioForge Search: looking up "${query}" and saving what it finds…` });
            let found: Awaited<ReturnType<typeof searchWeb>> | null = null;
            try {
              found = await searchWeb(searchRequest, {
                signal: controller.signal,
                timeoutMs: 12_000,
                cacheDir: app.getPath("userData"),
              });
            } catch {
              // A failed lookup is reported below as "no clear source"; it never becomes a fake answer.
              found = null;
            }
            if (controller.signal.aborted) {
              send({ type: "stopped" });
              return;
            }
            const results = found?.results ?? [];
            const webAnswer = found && results.length ? formatWebAnswer(found).trim() : "";
            const lessonText = webAnswer ? forgeWebLessonText(webAnswer) : "";
            // A word lookup also becomes a chat memory fact, so another wording answers at once.
            if (lessonText.length >= 40) {
              try { rememberForgeChatWordAnswer(latestRequest, lessonText); } catch { /* memory must not break the reply */ }
            }
            // Save only a real, cleaned answer, and say "saved" only when the lesson was stored.
            let saved = false;
            if (lessonText.length >= 40) {
              const turnQuestion = forgeChatLessonQuestion(
                recentUser.length > 1 ? recentUser[recentUser.length - 2] : "",
                recentUser[recentUser.length - 1] ?? "",
              );
              try {
                saved = rememberForgeChatTurn(turnQuestion, lessonText) !== null;
              } catch {
                // Learning must not break the reply; the cited answer is still shown.
                saved = false;
              }
            }
            send({
              type: "tool",
              id: toolId,
              name: "web_search",
              label: "StudioForge Search",
              status: results.length ? "loaded" : "failed",
              detail: found && results.length
                ? `${results.length} source${results.length === 1 ? "" : "s"} · ${found.pagesRead} page${found.pagesRead === 1 ? "" : "s"} read${saved ? " · saved as a lesson" : ""}`
                : "No clear results found",
              at: Date.now(),
            });
            if (webAnswer.length >= 40) {
              send({ type: "delta", text: webAnswer });
            } else {
              send({
                type: "delta",
                text: `StudioForge Search found no clear source to cite for "${query}", so I will not guess. Try different words, or tell me what you know about it and I will learn it from our chat.`,
              });
            }
            send({ type: "done" });
            return;
          }
        }
        let writeWarningShown = false;
        if (writeRecovery.needsFreshInspection()) {
          // The model ended its reply while a write was still unverified. Try the bounded
          // recovery read now so a successful write is not reported as an unfinished turn.
          const verified = await inspectPendingWrite("before finishing the reply");
          if (!verified) {
            send({ type: "retract" });
            send({ type: "delta", text: "A Studio write may have changed the place, but I have not verified its result yet. I can't claim the change is complete until I inspect it." });
            writeWarningShown = true;
          }
        }
        if (studioBuildRequest && !changedThisTurn && !generatedAssetThisTurn && !declinedThisTurn && loop.failedCalls === 0 && workNudges < workNudgeLimit && !ultracodeLastRound) {
          // The user asked for a game or a change, the turn is about to end, and nothing was written.
          // Describing steps now is how a build turns into a paragraph that does not exist.
          workNudges++;
          convo.push({ role: "assistant", content: result.text });
          convo.push({ role: "user", content: missingWorkPrompt(gameBuildRequest) + (ultracodeTurn ? " Ultracode is on: do not ask the user any question; choose the best default and build it now." : "") });
          send({ type: "retract" });
          send({
            type: "status",
            message: gameBuildRequest
              ? "No game was built yet — building it in Studio instead of writing steps…"
              : "No Studio change was made yet — doing the work instead of describing it…",
          });
          continue;
        }
        // A nudged build turn with no successful place change is a failed build, even when the
        // reply does not look like a list. Never store it as a lesson for Forge V1.0.
        const failedBuildTurn = studioBuildRequest && !changedThisTurn && !generatedAssetThisTurn && workNudges > 0;
        if (failedBuildTurn && looksLikeStepsReply(result.text)) {
          // The model ignored every push and still answered with a list. Say plainly that nothing ran.
          send({ type: "delta", text: "\n\nNothing was changed in Studio: the reply above lists steps instead of building. Retry or switch models, or say \"plan only\" if you want steps." });
        }
        // Any model's finished answer gets a fast local check before the turn ends. Safe repairs
        // are applied at once; a code error, a missing code example or an unfinished answer gets
        // one clear correction request when the turn did not already write to Studio.
        if (!failedBuildTurn && !writeWarningShown && !result.truncated && assistantText) {
          const replyCheck = reviewForgeChatReply(assistantText, {
            request: latestRequest,
            context: forgeConversationContext,
            codeExpected: !wroteThisTurn && !changedThisTurn && !generatedAssetThisTurn && !declinedThisTurn && loop.failedCalls === 0,
          });
          if (!ultracodeLastRound && shouldRepairChatReply(replyCheck, replyRepairRounds)) {
            replyRepairRounds += 1;
            convo.push({ role: "assistant", content: assistantText });
            convo.push({ role: "user", content: forgeChatReplyRepairPrompt(replyCheck) });
            send({ type: "retract" });
            send({ type: "status", message: "The code check found an issue — asking for one improved answer…" });
            continue;
          }
          replyCheckOk = canLearnChatReply(replyCheck);
          if (replyCheck.text !== assistantText) {
            const repaired = replyCheck.text;
            send({ type: "retract" });
            send({ type: "delta", text: repaired });
            assistantText = repaired;
            const notes = [...new Set(replyCheck.fixes)].slice(0, 3).join("; ");
            send({ type: "status", message: notes ? `Luau check fixed: ${notes}` : "Luau check fixed the code." });
          }
        }
        // Any finished reply is practice for Forge V1.0, whichever model wrote it. A short
        // follow-up is stored with the request before it so the lesson keeps its subject.
        const turnQuestion = forgeChatLessonQuestion(
          recentUser.length > 1 ? recentUser[recentUser.length - 2] : "",
          recentUser[recentUser.length - 1] ?? "",
        );
        const lessonMinChars = forgeChatMinAnswerChars(turnQuestion);
        if (assistantText && assistantText.trim().length >= lessonMinChars && !failedBuildTurn && !writeWarningShown && replyCheckOk) {
          const learned = assistantText;
          setImmediate(() => {
            try { rememberForgeChatTurn(turnQuestion, learned); } catch { /* learning must not break the reply */ }
          });
        }
        return send({ type: "done" });
      }
      const assistantMessage: Record<string, unknown> = { role: "assistant", content: assistantText, tool_calls: calls };
      // Some providers reject or degrade tool replay unless the assistant's reasoning text is
      // sent back with its tool calls.
      if (s.modelReasoning?.preserveReasoning && result.reasoning) assistantMessage.reasoning_content = result.reasoning;
      convo.push(assistantMessage);
      // Speed: the leading read-only calls of a round are independent, so fetch them together.
      const prefetched = new Map<string, { content?: string; chars?: number; stamp?: number | null; error?: string }>();
      const readBatch = writeRecovery.needsFreshInspection() ? [] : leadingReadBatch(calls, (name) => isPlainRead(name, available, WRITE_TOOLS) && isCacheableRead(name) && !SEQUENTIAL_TOOLS.has(name));
      if (readBatch.length > 1) {
        const started = new Set<string>();
        await Promise.all(
          readBatch.map(async (call) => {
            const parsed = parseToolArguments(call.function.arguments, allowsEmptyArguments(call.function.name, defs));
            if (!parsed.ok) return;
            const args = prepareStudioRequest(call.function.name, parsed.args, toolNames).args;
            const cacheKey = `${call.function.name}:${JSON.stringify(args)}`;
            // The same read twice in one batch is one Studio call, not two.
            const cached = seen.get(cacheKey);
            if ((cached && writeRecovery.isReadCurrent(cached.stamp)) || started.has(cacheKey)) return;
            started.add(cacheKey);
            const stamp = writeRecovery.readStamp();
            try {
              const out = READ_RETRY_TOOLS.has(call.function.name)
                ? await readStudioWithRetry(call.function.name, args, controller.signal, studioTarget)
                : await abortable(bridge.callStudioTool(call.function.name, args, controller.signal, studioTarget ?? undefined), controller.signal);
              const content = clampToolOutput(out);
              prefetched.set(call.id, { content, chars: out.length, stamp });
            } catch (err) {
              prefetched.set(call.id, { error: err instanceof Error ? err.message : String(err) });
            }
          }),
        );
      }
      // Image messages must follow every tool response in this round, not interrupt them.
      const roundCaptures: Capture[] = [];
      for (const call of calls) {
        if (controller.signal.aborted) throw new Error("Stopped by the user.");
        if (studioTarget) bridge.assertTarget(studioTarget);
        let name = call.function.name;
        const id = call.id;
        const parsed = parseToolArguments(call.function.arguments, allowsEmptyArguments(name, defs));
        if (!parsed.ok) {
          loop.failedCalls++;
          loop.lastFailure = parsed.error;
          send({ type: "tool", id, name: name || "unknown_tool", label: labelForTool(name), status: "failed", detail: parsed.error, at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: parsed.error });
          continue;
        }
        // The harness calls this same function against a fake Studio, so a repair bug here is a
        // repair bug the proof catches.
        let studioRequest = prepareStudioRequest(name, parsed.args, toolNames);
        let args = studioRequest.args;
        if (studioRequest.name !== name) {
          name = studioRequest.name;
          call.function.name = name;
        }
        if (studioRequest.changed) call.function.arguments = JSON.stringify(args);
        // Some free models put a Studio tool inside load_skill (for example
        // load_skill({name:"get_studio_state"})). That is a routing mistake, not an unknown
        // skill. Run the named Studio tool directly and keep the history consistent.
        if (name === "load_skill") {
          const requested = String(args.name ?? "");
          if (studioToolNames.has(requested) && available.has(requested)) {
            const nested = args.arguments;
            args = nested && typeof nested === "object" && !Array.isArray(nested)
              ? nested as Record<string, unknown>
              : {};
            name = requested;
            call.function.name = requested;
            const inner = prepareStudioRequest(name, args, toolNames);
            args = inner.args;
            studioRequest = inner;
            if (inner.changed) call.function.arguments = JSON.stringify(args);
          }
        }
        if (name === "web_search") {
          const query = String(args.query ?? "").trim().slice(0, 300);
          if (!query) {
            send({ type: "tool", id, name, label: "StudioForge Search", status: "failed", detail: "web_search needs a search phrase.", at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: "web_search needs a non-empty query string. Call it again with the search phrase or answer without it." });
            continue;
          }
          const searchLabel = "StudioForge Search";
          send({ type: "tool", id, name, label: searchLabel, status: "loading", detail: `${query} · deep search: index + live web`, at: Date.now() });
          send({ type: "status", message: `StudioForge Search: looking up "${query}"…` });
          let content: string;
          try {
            const found = await searchWeb(query, {
              signal: controller.signal,
              timeoutMs: 12_000,
              cacheDir: app.getPath("userData"),
            });
            if (controller.signal.aborted) throw new Error("Stopped by the user.");
            loop.progress++;
            const answer = formatWebAnswer(found);
            content = `${answer}\n\nSearch details: ${found.results.length} source${found.results.length === 1 ? "" : "s"}, ${found.pagesRead} page${found.pagesRead === 1 ? "" : "s"} read. Use this summary in your reply and keep its numbered source links; do not invent facts beyond it.`;
            send({
              type: "tool",
              id,
              name,
              label: searchLabel,
              status: "loaded",
              detail: found.results.length
                ? `${found.results.length} source${found.results.length === 1 ? "" : "s"} · ${found.pagesRead} page${found.pagesRead === 1 ? "" : "s"} read`
                : "No clear results found",
              at: Date.now(),
            });
          } catch (err) {
            if (controller.signal.aborted) throw err;
            const reason = err instanceof Error ? err.message : String(err);
            content = `StudioForge Search could not reach the internet: ${reason}. Tell the user the lookup failed and answer from what you know without inventing current facts.`;
            send({ type: "tool", id, name, label: searchLabel, status: "failed", detail: reason, at: Date.now() });
          }
          convo.push({ role: "tool", tool_call_id: id, content: clampToolOutput(content) });
          continue;
        }
        if (name === "load_skill") {
          const skillName = String(args.name ?? "");
          // Every run gets its own id so repeats of the same skill stay separate in the UI.
          const custom = (s.customSkills ?? []).find((c) => c.enabled && c.name === skillName);
          const pack = findTrainingPack(skillName);
          const packOff = !!pack && (s.disabledPacks ?? []).includes(pack.name);
          const label = custom
            ? "Your skill"
            : pack
              ? `Training: ${pack.summary}`
              : STUDIO_SKILLS.find((k) => k.name === skillName)?.summary ?? "Studio skill";
          send({ type: "tool", id, name: skillName || "unknown_skill", label, status: "loading", at: Date.now() });
          let content: string;
          try {
            if (loadedSkills.has(skillName)) {
              content = `## Skill: ${skillName}\nThis skill is already loaded earlier in this turn. Use those instructions now; do not load it again.${skillRequestAnchor(recentUser[recentUser.length - 1] ?? "")}`;
              send({ type: "tool", id, name: skillName, label, status: "loaded", detail: "Already loaded; using the earlier copy", at: Date.now() });
            } else {
              if (custom) content = custom.body;
              else if (pack && !packOff) content = pack.body;
              else if (pack) throw new Error(`${pack.name} is switched off in Skills. Continue without it or ask the user to turn it on.`);
              else if (STUDIO_SKILLS.some((k) => k.name === skillName)) content = await loadSkill(bridge, skillName as SkillName, controller.signal, studioTarget ?? undefined);
              else throw new Error(skillName ? `Unknown skill ${skillName}` : "The model asked for a skill without naming one.");
              loadedSkills.add(skillName);
              const instructionChars = content.length;
              content = `## Skill: ${skillName}\n${content}${skillRequestAnchor(recentUser[recentUser.length - 1] ?? "")}`;
              loop.progress++;
              send({
                type: "tool",
                id,
                name: skillName,
                label,
                status: "loaded",
                detail: `${instructionChars.toLocaleString()} characters of instructions`,
                at: Date.now(),
              });
            }
          } catch (err) {
            if (studioTarget) bridge.assertTarget(studioTarget);
            content = `Could not load ${skillName}: ${err instanceof Error ? err.message : String(err)}`;
            send({ type: "tool", id, name: skillName || "unknown_skill", label, status: "failed", detail: err instanceof Error ? err.message : String(err), at: Date.now() });
          }
          convo.push({ role: "tool", tool_call_id: id, content });
          continue;
        }
        if (name === "ask_user") {
          if (ultracodeTurn) {
            // Ultracode never waits on the user: the model must decide and continue on its own.
            send({ type: "tool", id, name, label: "Asking you a question", status: "failed", detail: "Ultracode is on — questions are off, so it decides itself.", at: Date.now() });
            convo.push({
              role: "tool",
              tool_call_id: id,
              content: "Ultracode is on: questions to the user are off. Choose the most reasonable option yourself, say what you chose, and continue the work.",
            });
            continue;
          }
          const question = String(args.question ?? "").trim().slice(0, 800);
          const options = normalizeQuestionOptions(args.options);
          if (!question) {
            send({ type: "tool", id, name, label: "Asking you a question", status: "failed", detail: "The model asked nothing.", at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: "ask_user needs a non-empty question. Ask again or continue without it." });
            continue;
          }
          const questionId = `${requestId}:${id}`;
          send({ type: "tool", id, name, label: "Asking you a question", status: "loading", detail: question, at: Date.now() });
          send({ type: "question", id, questionId, question, options, at: Date.now() });
          const answer = await askUser(questionId, requestId);
          const answered = answer.trim();
          if (answered && optsOutOfStudioBuild(answered)) {
            // The user changed the order mid-turn ("just give me steps", "no"): stop pushing to build.
            studioBuildRequest = false;
            gameBuildRequest = false;
            workNudgeLimit = 0;
          }
          if (answered) loop.progress++;
          send({
            type: "tool",
            id,
            name,
            label: "Asking you a question",
            status: answered ? "loaded" : "failed",
            detail: answered ? `You answered: ${answered}` : "You dismissed the question.",
            at: Date.now(),
          });
          convo.push({
            role: "tool",
            tool_call_id: id,
            content: answered ? `The user answered: ${answered}` : "The user dismissed the question without answering.",
          });
          continue;
        }
        if (!available.has(name)) {
          const requestedName = unknownToolNames.get(id);
          const exactNames = [...toolNames].join(", ");
          const detail = requestedName
            ? `The model requested “${requestedName}”, which does not exactly match an advertised tool. No tool was run. Use one of these exact tool names: ${exactNames}.`
            : `That tool is not available in this session. No tool was run. Use only these exact tool names: ${exactNames}.`;
          send({ type: "tool", id, name: "unknown_tool", label: "Unknown tool", status: "failed", detail, at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: detail });
          continue;
        }
        if (name === AI_IMAGE_TOOL_NAME) {
          const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
          const label = labelForTool(AI_IMAGE_TOOL_NAME);
          // Asset-only turns produce a file, not a Studio write: never push them to build in Studio.
          generatedAssetThisTurn = true;
          send({ type: "tool", id, name, label, status: "loading", detail: `Painting an image asset: ${prompt.slice(0, 120) || "(no prompt)"}`, at: Date.now() });
          try {
            if (!prompt) throw new Error("Describe the image asset you want to generate.");
            const generated = await runAiImageTool(
              { prompt: args.prompt, kind: args.kind, size: args.size, transparent: args.transparent },
              {
                directory: path.join(app.getPath("downloads"), "StudioForge AI", "Images"),
                signal: controller.signal,
              },
            );
            if (controller.signal.aborted) throw new Error("Stopped by the user.");
            loop.progress++;
            // A small preview makes the generated asset visible in the transcript without
            // putting the full-size PNG (or its bytes) into the model context.
            let preview: string | undefined;
            try {
              const image = nativeImage.createFromPath(generated.path);
              if (!image.isEmpty()) {
                const natural = image.getSize();
                preview = image.resize({ width: Math.min(512, natural.width), quality: "best" }).toDataURL();
              }
            } catch {
              // The saved PNG and its path are still the authoritative result.
            }
            send({
              type: "tool",
              id,
              name,
              label,
              status: "loaded",
              detail: `${generated.kind} · ${generated.width}×${generated.height} · ${(generated.bytes / 1024).toFixed(0)} KB · ${generated.path}`,
              ...(preview ? { image: preview } : {}),
              imagePath: generated.path,
              imageKind: generated.kind,
              at: Date.now(),
            });
            convo.push({ role: "tool", tool_call_id: id, content: aiImageResultText(prompt, generated) });
          } catch (error) {
            if (controller.signal.aborted) throw error;
            const message = error instanceof Error ? error.message : String(error);
            loop.failedCalls++;
            loop.lastFailure = message;
            send({ type: "tool", id, name, label, status: "failed", detail: message, at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: `The image generator failed: ${message}` });
          }
          continue;
        }
        if (name === AI_SOUND_TOOL_NAME) {
          const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
          const label = labelForTool(AI_SOUND_TOOL_NAME);
          generatedAssetThisTurn = true;
          send({ type: "tool", id, name, label, status: "loading", detail: `Designing on this PC: ${prompt.slice(0, 120) || "(no prompt)"}`, at: Date.now() });
          try {
            if (!prompt) throw new Error("Describe the sound you want to create.");
            const generated = await runAiSoundTool(
              { prompt: args.prompt, kind: args.kind, style: args.style, duration: args.duration, loop: args.loop },
              { signal: controller.signal },
            );
            if (controller.signal.aborted) throw new Error("Stopped by the user.");
            loop.progress++;
            const kind = generated.design.kind;
            send({
              type: "tool",
              id,
              name,
              label,
              status: "loaded",
              detail: `${kind} · ${generated.design.duration.toFixed(2)}s · ${(generated.bytes / 1024).toFixed(0)} KB · ${generated.path}`,
              audioPath: generated.path,
              audioKind: kind,
              audioDuration: generated.design.duration,
              at: Date.now(),
            });
            convo.push({ role: "tool", tool_call_id: id, content: aiSoundResultText(prompt, generated) });
          } catch (error) {
            if (controller.signal.aborted) throw error;
            const message = error instanceof Error ? error.message : String(error);
            loop.failedCalls++;
            loop.lastFailure = message;
            send({ type: "tool", id, name, label, status: "failed", detail: message, at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: `The local sound designer failed: ${message}` });
          }
          continue;
        }
        if (name === AI_MESH_EDIT_TOOL_NAME) {
          generatedAssetThisTurn = true;
          const change = typeof args.change === "string" ? args.change.trim() : "";
          const targetPath = typeof args.path === "string" ? args.path.trim() : "";
          if (!aiMeshToolOn) {
            const message = "The local 3D tool is switched off. Ask the user to enable it in Settings → AI tools.";
            send({ type: "tool", id, name, label: "Editing a 3D model", status: "failed", detail: message, at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: message });
            continue;
          }
          const label = "Editing a 3D model";
          send({ type: "tool", id, name, label, status: "loading", detail: `Editing on this PC: ${change.slice(0, 120) || "mesh"}`, at: Date.now() });
          try {
            const edited = await runAiMeshEditTool({ path: targetPath, change });
            if (controller.signal.aborted) throw new Error("Stopped by the user.");
            loop.progress++;
            send({
              type: "tool",
              id,
              name,
              label,
              status: "loaded",
              detail: `${edited.applied.join(", ")} · ${edited.path}`,
              at: Date.now(),
            });
            convo.push({ role: "tool", tool_call_id: id, content: aiMeshEditResultText(edited, change, Boolean(studioTarget)) });
          } catch (error) {
            if (controller.signal.aborted) throw error;
            const message = error instanceof Error ? error.message : String(error);
            loop.failedCalls++;
            loop.lastFailure = message;
            send({ type: "tool", id, name, label, status: "failed", detail: message, at: Date.now() });
            convo.push({
              role: "tool",
              tool_call_id: id,
              content: `The mesh edit failed and the model was not changed: ${message} Use the exact .glb path that generate_3d_model or edit_3d_model reported, and only whole-model changes (size, colour, rotation, mirror, smoothing). To add or remove parts, call ${AI_MESH_TOOL_NAME} to build a new model instead. Do not claim that the model changed.`,
            });
          }
          continue;
        }
        if (name === AI_MESH_TOOL_NAME) {
          generatedAssetThisTurn = true;
          const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
          const referenceLabel = typeof args.referenceImage === "string" && args.referenceImage.trim()
            ? path.basename(args.referenceImage)
            : Array.isArray(args.referenceViews) && args.referenceViews.length
              ? `${args.referenceViews.length} reference view${args.referenceViews.length === 1 ? "" : "s"}`
              : "";
          if (!aiMeshToolOn) {
            const message = "The local 3D tool is switched off. Ask the user to enable it in Settings → AI tools.";
            send({ type: "tool", id, name, label: "Generating a 3D model", status: "failed", detail: message, at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: message });
            continue;
          }
          const label = "Generating a 3D model";
          send({ type: "tool", id, name, label, status: "loading", detail: `Building on this PC: ${prompt.slice(0, 120) || referenceLabel || "new model"}`, at: Date.now() });
          try {
            const generated = await runAiMeshTool({
              prompt: args.prompt,
              detail: args.detail,
              style: args.style,
              texture: args.texture,
              referenceImage: args.referenceImage,
              referenceViews: args.referenceViews,
            }, {
              signal: controller.signal,
              onProgress: (progress) => {
                if (controller.signal.aborted) return;
                send({ type: "tool", id, name, label, status: "loading", detail: `${progress.message} (${Math.round(progress.progress)}%)`, at: Date.now() });
              },
            });
            if (controller.signal.aborted) throw new Error("Stopped by the user.");
            loop.progress++;
            send({
              type: "tool",
              id,
              name,
              label,
              status: "loaded",
              detail: `${generated.triangles.toLocaleString()} triangles · ${(generated.bytes / 1_048_576).toFixed(2)} MB · ${generated.path}`,
              at: Date.now(),
            });
            convo.push({ role: "tool", tool_call_id: id, content: aiMeshToolResultText(prompt, generated, Boolean(studioTarget)) });
          } catch (error) {
            if (controller.signal.aborted) throw error;
            const message = error instanceof Error ? error.message : String(error);
            loop.failedCalls++;
            loop.lastFailure = message;
            send({ type: "tool", id, name, label, status: "failed", detail: message, at: Date.now() });
            convo.push({
              role: "tool",
              tool_call_id: id,
              content: `The local 3D build failed before producing a GLB: ${message} If a reference image or web link caused it, call ${AI_MESH_TOOL_NAME} once more with referenceImage and referenceViews left out and a complete prompt. Do not repeat the same invalid reference and do not ask the user for another image when a prompt-based build can work; do not claim a model was created.`,
            });
          }
          continue;
        }
        // Deterministic Luau preflight. A weak model must not spend rounds on a bracket it can
        // never see, or on a deprecated call Studio only reports as a runtime failure.
        const preflightFixes = studioRequest.preflightFixes.length;
        if (studioRequest.errors.length > 0) {
          const message = `StudioForge preflight/review refused this write, so nothing was sent to Studio:\n- ${studioRequest.errors.slice(0, 3).join("\n- ")}\nFix the listed line, then call ${name} again with the corrected code.`;
          loop.failedCalls++;
          loop.lastFailure = message;
          send({ type: "tool", id, name, label: labelForTool(name), status: "failed", detail: message, at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: message });
          continue;
        }
        const reviewTarget = writeTarget(name, args);
        const reviewDecision = reviewRepairDecision(
          studioRequest.reviewWarnings,
          reviewRepairAttempts.get(reviewTarget) ?? 0,
        );
        if (reviewDecision) {
          reviewRepairAttempts.set(reviewTarget, (reviewRepairAttempts.get(reviewTarget) ?? 0) + 1);
          const message = reviewDecision.message;
          loop.failedCalls++;
          loop.lastFailure = message;
          send({ type: "tool", id, name, label: labelForTool(name), status: "failed", detail: message, at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: message });
          continue;
        }
        reviewRepairAttempts.delete(reviewTarget);
        const argNote = studioRequest.modelNote;
        const label = labelForTool(name);
        const summary = summarizeTool(name, args);
        // Validate UI content before it counts as a write; bad arguments must not look like a
        // partially-applied Studio change.
        let builtUi: ReturnType<typeof prepareUiBuild> | undefined;
        let builtRig: ReturnType<typeof runAiRigTool> | undefined;
        let builtInsert: Awaited<ReturnType<typeof runInsertModelTool>> | undefined;
        if (name === AI_UI_TOOL_NAME) {
          try {
            builtUi = prepareUiBuild(args);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            loop.failedCalls++;
            loop.lastFailure = message;
            send({ type: "tool", id, name, label, status: "failed", detail: describeToolOutcome(summary, message), at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: `The UI was not changed: ${message}` });
            continue;
          }
        }
        // Read the .glb and build the exact Luau before approval, so a bad path or an unreadable
        // model is a normal tool error rather than a Studio write that may have partially applied.
        if (name === AI_INSERT_TOOL_NAME) {
          try {
            builtInsert = await runInsertModelTool({ path: args.path, name: args.name, size: args.size });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            loop.failedCalls++;
            loop.lastFailure = message;
            send({ type: "tool", id, name, label, status: "failed", detail: describeToolOutcome(summary, message), at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: `Nothing was imported: ${message}` });
            continue;
          }
        }
        const placeWriting = changesPlace(name, args);
        const recoveryWarning = await recoverPendingWrite(name, placeWriting);
        if (recoveryWarning) {
          loop.failedCalls++;
          loop.lastFailure = recoveryWarning;
          send({ type: "tool", id, name, label, status: "failed", detail: describeToolOutcome(summary, recoveryWarning), at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: recoveryWarning });
          continue;
        }
        // Read-only repeats waste context and time, so the earlier answer is reused instead of calling Studio twice.
        const cacheKey = `${name}:${JSON.stringify(args)}`;
        const earlier = seen.get(cacheKey);
        // A prefetched result is this call's own answer, not a reuse of an earlier one.
        if (earlier !== undefined && isCacheableRead(name) && !prefetched.has(id) && !writeRecovery.needsFreshInspection() && writeRecovery.isReadCurrent(earlier.stamp)) {
          send({ type: "tool", id, name, label, status: "loaded", detail: describeToolOutcome(summary, "reused the result from earlier in this turn"), at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: `Same arguments as an earlier call; its result was reused.\n\n${earlier.content}` });
          continue;
        }
        const target = writeTarget(name, args);
        const wasDeclined = WRITE_TOOLS.has(name) && declinedWrites.has(target);
        const approvalSummary = wasDeclined ? `${summary} (you declined this same change earlier)` : summary;
        if (requiresApproval(name, s.askBeforeEdits) || wasDeclined) {
          const approvalId = `${requestId}:${id}`;
          send({ type: "approval", id, approvalId, tool: name, label, summary: approvalSummary, args, at: Date.now() });
          send({ type: "tool", id, name, label, status: "loading", detail: `${approvalSummary} — waiting for your approval`, at: Date.now() });
          const approved = await askApproval(approvalId, requestId);
          if (!approved) {
            declinedThisTurn = true;
            if (WRITE_TOOLS.has(name)) declinedWrites.add(target);
            send({ type: "tool", id, name, label, status: "failed", detail: describeToolOutcome(summary, "you declined this change"), at: Date.now() });
            convo.push({ role: "tool", tool_call_id: id, content: `The user declined: ${summary}. Do not retry it unless they ask.` });
            continue;
          }
          declinedWrites.delete(target);
        }
        if (controller.signal.aborted) throw new Error("Stopped by the user.");
        if (studioTarget) bridge.assertTarget(studioTarget);
        // Recheck after an approval wait: another turn may have started a write meanwhile.
        const pendingWarning = await recoverPendingWrite(name, placeWriting);
        if (pendingWarning) {
          loop.failedCalls++;
          loop.lastFailure = pendingWarning;
          send({ type: "tool", id, name, label, status: "failed", detail: describeToolOutcome(summary, pendingWarning), at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: pendingWarning });
          continue;
        }
        // Saved-place writes and play-state/input changes invalidate project reads, including on
        // failure: a Studio command may have partially applied before returning an error.
        if (placeWriting || (SEQUENTIAL_TOOLS.has(name) && name !== "screen_capture" && name !== "get_console_output" && name !== "get_studio_state")) {
          seen.clear();
          placeSnapshot.invalidate();
          if (!placeWriting) writeRecovery.invalidateReads();
        }
        send({ type: "tool", id, name, label, status: "loading", detail: summary, at: Date.now() });
        const shots: Capture[] = [];
        // Set only once the Studio bridge call is about to start, so local validation errors do
        // not leave a false "write may have applied" warning.
        let studioCallStarted = false;
        try {
          let callName = name;
          let callArgs: Record<string, unknown> = args;
          if (builtUi) {
            callName = "execute_luau";
            callArgs = { code: builtUi.code, datamodel_type: "Edit" };
          }
          if (builtInsert) {
            callName = "execute_luau";
            callArgs = { code: builtInsert.code, datamodel_type: "Edit" };
          }
          const pre = prefetched.get(id);
          if (pre?.error) throw new Error(pre.error);
          let content: string;
          let outLen: number;
          let readStamp: number | null = null;
          const placeRead = !WRITE_TOOLS.has(name);
          if (pre && typeof pre.content === "string" && writeRecovery.isReadCurrent(pre.stamp ?? null) && !writeRecovery.needsFreshInspection()) {
            content = pre.content + argNote;
            outLen = pre.chars ?? content.length;
            readStamp = pre.stamp ?? null;
          } else {
            const writing = placeWriting;
            if (writing && !writeRecovery.beginWrite()) throw new Error("Another Studio write is still in progress.");
            if (writing) {
              currentWrite = { name, summary, args };
              wroteThisTurn = true;
            }
            if (placeRead) readStamp = writeRecovery.readStamp();
            let rich: Awaited<ReturnType<typeof bridge.callStudioToolRich>>;
            try {
              // Build the local rig only after approval. Its Luau is the actual Studio write.
              if (name === AI_RIG_TOOL_NAME) {
                builtRig = runAiRigTool({ prompt: args.prompt, kind: args.kind, detail: args.detail });
                callName = "execute_luau";
                callArgs = { code: builtRig.code, datamodel_type: "Edit" };
              }
              // Keep awaiting writes after Stop: cancellation does not prove Studio stopped executing.
              studioCallStarted = true;
              const work = !writing && READ_RETRY_TOOLS.has(callName)
                ? readStudioWithRetry(callName, callArgs, controller.signal, studioTarget).then((text) => ({ text, images: [] }))
                : bridge.callStudioToolRich(callName, callArgs, writing ? undefined : controller.signal, studioTarget ?? undefined);
              rich = writing ? await work : await abortable(work, controller.signal);
            } finally {
              if (writing) {
                currentWrite = null;
                writeRecovery.endWrite();
              }
            }
            if (controller.signal.aborted) throw new Error("Stopped by the user.");
            const out = rich.text;
            // screen_capture answers with pixels: keep them for the transcript and for a vision model.
            if (rich.images.length > 0) shots.push(...saveCaptures(rich.images, path.join(app.getPath("temp"), "studioforge-captures")));
            content = clampToolOutput(out) + argNote;
            outLen = out.length;
          }
          const readCurrent = placeRead && writeRecovery.isReadCurrent(readStamp);
          if (placeRead && !readCurrent) {
            throw new Error("Studio changed while this read was in progress. Its result was discarded; retry the read after the write finishes.");
          }
          if (isCacheableRead(name) && !writeRecovery.needsFreshInspection() && readStamp !== null) seen.set(cacheKey, { content, stamp: readStamp });
          if (readCurrent) writeRecovery.recordInspection(name, args, outLen <= MAX_TOOL_CHARS);
          if (placeWriting) {
            writeRecovery.recordSuccess(name, summary, args);
            changedThisTurn = true;
          }
          loop.progress++;
          loop.failedCalls = 0;
          const detail = builtUi
            ? `${builtUi.screenName} · ${builtUi.kind} · ${builtUi.itemCount} items · inserted into StarterGui`
            : builtInsert
              ? `${builtInsert.triangles.toLocaleString()} triangles · ${builtInsert.name} · imported into Workspace.GeneratedMeshes`
              : builtRig
              ? `${builtRig.kind} rig · ${builtRig.parts} parts · ${builtRig.joints} joints · ${builtRig.path}`
              : describeToolOutcome(summary, `${outLen.toLocaleString()} characters returned${outLen > MAX_TOOL_CHARS ? " (trimmed)" : ""}${preflightFixes > 0 ? ` · preflight fixed ${preflightFixes} issue${preflightFixes === 1 ? "" : "s"}` : ""}${studioRequest.reviewWarnings.length > 0 ? ` · review flagged ${studioRequest.reviewWarnings.length} intent issue${studioRequest.reviewWarnings.length === 1 ? "" : "s"}` : ""}`);
          send({ type: "tool", id, name, label, status: "loaded", detail, at: Date.now() });
          const rigResult = builtRig ? `\n\n${aiRigToolResultText(String(args.prompt ?? ""), builtRig)}` : "";
          const insertResult = builtInsert ? `\n\n${insertModelResultText(builtInsert)}` : "";
          convo.push({
            role: "tool",
            tool_call_id: id,
            content: shots.length > 0 ? `${content}\n\n${captureNote(shots, visionReady(s))}` : `${content}${rigResult}${insertResult}`,
          });
          if (shots.length > 0) {
            send({
              type: "tool",
              id: `${id}:capture`,
              name,
              label: shots.length === 1 ? "Viewport capture" : `${shots.length} viewport captures`,
              status: "loaded",
              detail: `${shots[0].path} · ${Math.round(shots[0].bytes / 1024)} KB`,
              image: shots[0].dataUrl,
              at: Date.now(),
            });
            roundCaptures.push(...shots);
          }
        } catch (err) {
          // Record uncertainty before checking connection identity: a disconnect or Stop may
          // happen after Studio started a write, even though its response never arrived.
          if (placeWriting && studioCallStarted) writeRecovery.recordFailure(name, summary, args);
          // A window switch must stop the turn, not become a recoverable tool error; a reconnect
          // that still reports the same window is allowed to continue.
          if (studioTarget) bridge.assertTarget(studioTarget);
          const msg = err instanceof Error ? err.message : String(err);
          const rigNote = builtRig
            ? ` The rig files were saved before Studio failed: ${builtRig.path} and ${builtRig.scriptPath}.`
            : "";
          loop.failedCalls++;
          loop.lastFailure = `${msg}${rigNote}`;
          send({ type: "tool", id, name, label, status: "failed", detail: describeToolOutcome(summary, `${msg}${rigNote}`), at: Date.now() });
          convo.push({ role: "tool", tool_call_id: id, content: `The tool failed: ${msg}${rigNote}` });
        }
      }
      if (studioTarget) bridge.assertTarget(studioTarget);
      appendCaptureMessage(convo, roundCaptures, visionReady(s));
      const guard = advanceRound(loop, before);
      if (guard) {
        send({ type: "delta", text: `\n\n${guard.message}` });
        if (guard.action === "stop") break;
        // The model has to see the correction, so it rides on the tool result it just received.
        appendCorrection(convo, guard.message);
      }
      if (round === LOOP_LIMITS.rounds - 1) {
        send({ type: "delta", text: `\n\n${exhaustedMessage()}` });
        if (writeRecovery.needsFreshInspection()) {
          send({ type: "delta", text: "\n\nA Studio write remains unverified. I can't confirm that the change appeared in the place." });
        }
      }
    }
    send({ type: "done" });
  } catch (err) {
    if (controller.signal.aborted) {
      send({ type: "stopped" });
    } else {
      let message = err instanceof Error ? err.message : String(err);
      if (isForgeProvider(s.providerId)) {
        // Forge V1.0 runs on this PC: its failure text names its own local engine, never a provider
        // and never the network. A plain Retry action is always safe here.
        if (err instanceof ProviderStartStall || err instanceof ProviderBusyError) {
          // Keep the Forge-worded stall or busy wait already carried by these errors.
        } else if (err instanceof EmptyReplyError || /only hidden reasoning|no visible answer or tool call/i.test(message)) {
          message = "Forge V1.0's local engine returned no visible answer on this PC. Nothing was run in Studio. Press Retry to ask again.";
        } else if (isConnectionFailure(errorText(err)) && !/^Forge V1\.0/.test(message)) {
          message = "Forge V1.0's local engine did not answer on this PC. Nothing was run in Studio. Press Retry to start it again.";
        } else if (err instanceof StreamStallError || /^The model stopped sending data|^The model stream failed|stream ended before completion|invalid streaming data|^The model stopped (?:before finishing|with finish reason)|^The model returned (?:no completion choices|invalid streaming data)|^The model request failed/i.test(message)) {
          message = "Forge V1.0's local engine stopped answering on this PC; no pending tools were run. Press Retry to ask again.";
        }
      } else if (isConnectionFailure(errorText(err))) {
        message = reachError(s.baseUrl, err);
      }
      // A busy provider keeps its retry wait so the renderer can show Busy · 47s instead of a
      // generic failure. Every other error stays a message-only event.
      send(chatErrorEvent(err, message));
    }
  } finally {
    for (const pending of approvals.values()) if (pending.requestId === requestId) pending.resolve(false);
    for (const pending of questions.values()) if (pending.requestId === requestId) pending.resolve("");
    controllers.delete(requestId);
  }
});

/** Resolves false on refusal, stop, or a five-minute timeout so an unattended job cannot hang forever. */
function askApproval(approvalId: string, requestId: string): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (approved: boolean) => {
      clearTimeout(timer);
      approvals.delete(approvalId);
      resolve(approved);
    };
    const timer = setTimeout(() => done(false), 5 * 60_000);
    approvals.set(approvalId, { requestId, resolve: done });
  });
}

/** Resolves "" when the user dismisses it, presses Stop, or does not answer within ten minutes. */
function askUser(questionId: string, requestId: string): Promise<string> {
  return new Promise((resolve) => {
    const done = (answer: string) => {
      clearTimeout(timer);
      questions.delete(questionId);
      resolve(answer);
    };
    const timer = setTimeout(() => done(""), 10 * 60_000);
    questions.set(questionId, { requestId, resolve: done });
  });
}

/** A long Studio call is abandoned as soon as the user presses Stop. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error("Stopped by the user."));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", stop);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", stop);
        reject(err);
      },
    );
  });
}

/** Keeps a valid message order while telling the model, mid-loop, that its last rounds went nowhere. */
function appendCorrection(convo: Array<Record<string, unknown>>, message: string) {
  const last = convo[convo.length - 1];
  if (last?.role === "tool" && typeof last.content === "string") {
    last.content = `${last.content}\n\n[Course correction] ${message}`;
    return;
  }
  convo.push({ role: "user", content: `[Course correction] ${message}` });
}

/** Images go only to a model whose image support is known or is that model family's documented behaviour. */
function visionReady(s: Stored): boolean {
  return modelAcceptsImages(s.model, s.modelVision);
}

/** A model that never sends headers is reported so the user can retry or choose another model. */
class ProviderStartStall extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderStartStall";
  }
}

/**
 * A shared keyless tier can queue a request before it sends headers. Twenty seconds cut off a
 * real keyless request that only started after 34 seconds, so keyless routes get more patience.
 */
const KEYLESS_START_DEADLINE_MS = 60_000;
/** The local model can take longer to load and answer the first token on a CPU. */
const LOCAL_START_DEADLINE_MS = 120_000;
/** A busy model gets one short same-model retry before the user is asked to choose another. */
const BUSY_RETRY_WAIT_MS = 5_000;

/** A clear, actionable message for a model that is currently unusable. */
function busyMessage(s: Stored, retrySeconds?: number): string {
  if (isForgeProvider(s.providerId)) {
    return retrySeconds
      ? `Forge V1.0's local engine is busy. Try again in ${formatProviderWait(retrySeconds)}.`
      : "Forge V1.0's local engine is busy. Try again in a moment.";
  }
  const name = s.providerId === RELAY_PROVIDER_ID ? "The shared relay" : s.modelName || s.model || "This model";
  return providerBusyMessage(name, retrySeconds);
}

/**
 * Wait for response headers with a hard start deadline; a queued or dead model is reported so the
 * user can choose another model. Stop cancels the wait immediately. The 12-second notice comes
 * from the selected model: a remote provider gets the generic line, Forge V1.0 gets its own line
 * because it runs on this PC and never names a provider.
 */
async function fetchChat(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  send: (payload: object) => void,
  startupMs: number | undefined,
  startNotice: string,
  stallMessage: string,
): Promise<Response> {
  const stall = startupMs ? new AbortController() : null;
  const stallTimer = stall ? setTimeout(() => stall.abort(), startupMs) : undefined;
  const notice = setTimeout(() => {
    if (!signal.aborted) {
      send({ type: "status", message: startNotice });
    }
  }, 12_000);
  try {
    return await fetch(url, {
      ...init,
      signal: stall ? AbortSignal.any([signal, stall.signal]) : signal,
    });
  } catch (err) {
    if (stall?.signal.aborted && !signal.aborted) throw new ProviderStartStall(stallMessage);
    throw err;
  } finally {
    clearTimeout(notice);
    if (stallTimer) clearTimeout(stallTimer);
  }
}

/** One streamed round. Returns the text and any tool calls the model made. */
async function streamRound(
  s: Stored,
  key: string,
  convo: Array<Record<string, unknown>>,
  signal: AbortSignal,
  send: (payload: object) => void,
  allowedTools?: Set<string>,
  toolDefs?: Array<Record<string, unknown>>,
  systemExtra = "",
) : Promise<{
  text: string;
  reasoning: string;
  toolCalls: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  /** The reply hit the provider's output limit and may be continued. */
  truncated?: boolean;
  /** The model the provider says actually served the reply. */
  model?: string;
}> {
  {
    const forgeTurn = isForgeProvider(s.providerId);
    // Forge V1.0 runs on this PC: the work strip names our own model while its answer is prepared.
    if (forgeTurn) send({ type: "status", message: FORGE_THINKING_NOTICE });
    const forgeThinking = forgeTurn ? s.thinking : undefined;
    if (forgeTurn) {
      // Forge V1.0 owns the model id and behavior. Its local engine is an implementation detail
      // and must not become the model name in the picker, settings or a reply.
      s = {
        ...s,
        providerId: FORGE_TRANSPORT.providerId,
        baseUrl: FORGE_TRANSPORT.baseUrl,
        model: FORGE_TRANSPORT.model,
        modelName: FORGE_CHAT_NAME,
        modelReasoning: FORGE_TRANSPORT.reasoning,
        modelContext: FORGE_TRANSPORT.contextWindow,
      };
      key = "";
    }
    const baseUrl = fixedProviderUrl(s.providerId);
    if (!baseUrl) throw new Error("The selected provider is not supported.");
    // Forge V1.0 may reach only its local engine on this PC; every other provider must pass the
    // remote-only gate. A stale setting or fallback cannot turn Forge V1.0 into a remote route.
    const url = `${requireChatBaseUrl(s.providerId, baseUrl, { relayUrl: RELAY_URL, forgeLocalUrl: FORGE_TRANSPORT.baseUrl })}/chat/completions`;
    // The schemas travel beside the messages, so the fit budget must leave room for them.
    const toolTokenCost = estimateJsonTokens(toolDefs ?? []);
    // Forge's level is part of its own prompt; the local engine has no native effort ladder.
    let requestConvo = forgeTurn ? withForgeThinking(convo, forgeThinking, systemExtra) : convo;
    if (forgeTurn) {
      // Forge keeps the full 5M chat locally. The local engine accepts 16K per request, so compact
      // a copy for this request and keep the original messages intact for the next round.
      try {
        requestConvo = structuredClone(requestConvo);
      } catch {
        requestConvo = JSON.parse(JSON.stringify(requestConvo)) as Array<Record<string, unknown>>;
      }
      fitConversation(requestConvo, FORGE_TRANSPORT.contextWindow, { extraTokens: toolTokenCost, reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS });
    }
    // Keyless routes keep the longer deadline because their shared queue can start after 20 seconds;
    // the local model gets more time for CPU prompt processing and its first token.
    const startupMs = forgeTurn ? LOCAL_START_DEADLINE_MS : KEYLESS_START_DEADLINE_MS;
    // Once the stream starts, readChatStream still guards a connection that goes silent mid-reply.
    const idleMs = forgeTurn ? 120_000 : 45_000;
    // A model can also keep a stream alive with comments while producing no real reply. That is
    // different from a silent connection and needs its own, longer deadline.
    const progressMs = forgeTurn ? 180_000 : 120_000;
    // Optional fields are dropped on retry: some compatible servers reject parameters they do not implement.
    type Optional = { options: boolean; reasoning: boolean; stream: boolean; tools: boolean; sampling: boolean };
    // One shared body builder: the payload test inspects this same reasoning_effort field.
    const body = (o: Optional) =>
      buildChatRequestBody({
        model: s.model,
        messages: o.tools
          ? requestConvo
          : appendToolSchemas(toLocalChatMessages(requestConvo), toolDefs ?? []),
        stream: o.stream,
        includeUsage: o.options,
        includeReasoning: o.reasoning,
        reasoning: s.modelReasoning,
        thinking: s.thinking,
        toolDefs: o.tools ? toolDefs : undefined,
        sampling: o.sampling && forgeTurn ? FORGE_CHAT_SAMPLING : undefined,
      });
    // Forge's engine requires the per-user key file; remote routes use their own relay or free key.
    const requestKey = forgeTurn ? readLocalForgeEngineKey() : key;
    const post = (o: Optional, requestSignal: AbortSignal = signal) =>
      fetchChat(
        url,
        {
          method: "POST",
          headers: s.providerId === RELAY_PROVIDER_ID
            ? relayHeaders(o.stream)
            : { "Content-Type": "application/json", ...(requestKey ? { Authorization: `Bearer ${requestKey}` } : {}) },
          body: body(o),
        },
        requestSignal,
        send,
        startupMs,
        // Forge V1.0 runs on this PC: its turn never shows the remote-provider wait text.
        forgeTurn ? FORGE_WAITING_NOTICE : startWaitingNotice(s.providerId),
        forgeTurn ? startStallMessage(FORGE_CHAT_PROVIDER, startupMs) : startStallMessage(s.providerId, startupMs),
      );

    const rejected = (r: Response) => r.status === 400 || r.status === 413 || r.status === 422;
    // Remember whether this server accepted stream_options/reasoning_effort. A later rate-limit
    // retry must not put back fields the server has already rejected.
    let optionalFields = true;
    let nativeTools = Boolean(toolDefs?.length);
    let samplingFields = forgeTurn;
    let res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools, sampling: samplingFields });
    if (rejected(res)) {
      let detail = await res.text().catch(() => "");
      if (isContextOverflow(detail)) {
        // A long conversation is the one cause that dropping tools cannot fix. First use the
        // published window to compact old tool output, keeping user requests and recent work.
        {
          // Use the published window when there is one; otherwise fit to the size just rejected.
          const fitWindow = s.modelContext ?? Math.max(8_192, estimateTokens(convo) + toolTokenCost + 4_096);
          // Forge sends a fitted clone (`requestConvo`). Rebuild that clone after every compaction
          // so the retry sends the smaller conversation, not the stale oversized copy.
          const refreshForgeRequest = (targetTokens?: number) => {
            if (!forgeTurn) return;
            let copy: Array<Record<string, unknown>>;
            try {
              copy = structuredClone(convo);
            } catch {
              copy = JSON.parse(JSON.stringify(convo)) as Array<Record<string, unknown>>;
            }
            requestConvo = withForgeThinking(copy, forgeThinking, systemExtra);
            fitConversation(requestConvo, fitWindow, {
              extraTokens: toolTokenCost,
              reserveTokens: FORGE_CHAT_REPLY_RESERVE_TOKENS,
              ...(targetTokens ? { targetTokens } : {}),
            });
          };
          for (const fraction of [0.55, 0.25]) {
            if (res.ok) break;
            const target = Math.max(2_048, Math.floor(estimateTokens(convo) * fraction));
            if (!fitConversation(convo, fitWindow, { targetTokens: target, extraTokens: toolTokenCost })) continue;
            refreshForgeRequest(target);
            send({ type: "status", message: "Compacting older chat to fit this model's context window…" });
            res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools, sampling: samplingFields });
            if (!res.ok) detail = await res.text().catch(() => "");
          }
          // Then fall back to the fixed stages for a host whose real limit is smaller than published.
          for (let level = 0; level < 4 && !res.ok; level++) {
            if (!shrinkConversation(convo, level)) continue;
            refreshForgeRequest();
            send({ type: "status", message: "Shortening older chat context to fit this model…" });
            res = await post({ options: true, reasoning: true, stream: true, tools: nativeTools, sampling: samplingFields });
            if (res.ok) break;
            detail = await res.text().catch(() => "");
            if (!isContextOverflow(detail)) break;
          }
        }
        if (!res.ok) throw new Error(httpMessage(res.status, detail, s.providerId));
      } else {
        // Drop optional controls for compatible servers that reject reasoning or stream_options.
        console.warn(`[chat] provider rejected optional request settings (HTTP ${res.status}): ${detail.slice(0, 300)}`);
        optionalFields = false;
        nativeTools = false;
        samplingFields = false;
        res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools, sampling: samplingFields });
        if (rejected(res)) {
          const again = await res.text().catch(() => "");
          throw new Error(rejectedRequestMessage(s.providerId, res.status, again.slice(0, 300)));
        }
      }
    }
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => "");
      if (res.status === 429) {
        const retrySeconds = providerRetrySeconds(detail, res.headers.get("retry-after"));
        // A short cooldown gets one same-model retry. A quota measured in hours does not hold
        // the turn open: report it and let the user choose another model.
        // Only a true short cooldown is worth waiting for. A minute or an hour would freeze the
        // turn; the chat loop switches to a quiet free route instead.
        const waitMs = retrySeconds === null
          ? BUSY_RETRY_WAIT_MS
          : retrySeconds <= 10
            ? (retrySeconds + 1) * 1000
            : null;
        if (waitMs !== null) {
          const seconds = Math.max(1, Math.round(waitMs / 1000));
          console.warn(`[chat] model busy; retrying the same model in ${seconds}s.`);
          send({
            type: "status",
            message: `${s.modelName || s.model} is busy — retrying this model in ${seconds}s. Choose another model if it stays busy.`,
          });
          await abortable(new Promise<void>((resolve) => setTimeout(resolve, waitMs)), signal);
          res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools, sampling: samplingFields });
          if (!res.ok || !res.body) {
            const retryDetail = await res.text().catch(() => "");
            if (res.status === 429) {
              const nextSeconds = providerRetrySeconds(retryDetail, res.headers.get("retry-after")) ?? retrySeconds ?? undefined;
              markModelBusy(s.providerId ?? "kilo", s.model, nextSeconds);
              throw new ProviderBusyError(busyMessage(s, nextSeconds), nextSeconds);
            }
            if (res.status === 402 || res.status === 502 || res.status === 503 || res.status === 504) {
              markModelBusy(s.providerId ?? "kilo", s.model);
              throw new ProviderBusyError(httpMessage(res.status, retryDetail, s.providerId));
            }
            throw new Error(httpMessage(res.status, retryDetail, s.providerId));
          }
        } else {
          markModelBusy(s.providerId ?? "kilo", s.model, retrySeconds ?? undefined);
          throw new ProviderBusyError(busyMessage(s, retrySeconds ?? undefined), retrySeconds ?? undefined);
        }
      } else if (res.status === 402 || res.status === 502 || res.status === 503 || res.status === 504) {
        // No free capacity or an overloaded gateway: another free route can still answer.
        markModelBusy(s.providerId ?? "kilo", s.model);
        throw new ProviderBusyError(httpMessage(res.status, detail, s.providerId));
      } else {
        throw new Error(httpMessage(res.status, detail, s.providerId));
      }
    }
    const result = await streamWithCompletionFallback(
      () => readChatStream(res.body!, send, allowedTools, idleMs, progressMs),
      async (streamError) => {
        const message = streamError instanceof Error ? streamError.message : String(streamError);
        // A gateway/model bug can surface only in its streaming parser. Retry the exact same prompt
        // once as an ordinary completion so tool recovery can still use its returned arguments.
        console.warn(`[chat] streaming parser rejected the reply; retrying non-streaming: ${message}`);
        send({
          type: "status",
          message: forgeTurn
            ? "Forge V1.0's local engine had a stream problem — retrying this step as a normal request…"
            : "The model's stream failed — retrying this step as a normal request…",
        });
        const fallbackAbort = new AbortController();
        const timer = setTimeout(() => fallbackAbort.abort(), COMPLETION_FALLBACK_TIMEOUT_MS);
        try {
          const fallback = await post(
            { options: false, reasoning: false, stream: false, tools: nativeTools, sampling: samplingFields },
            AbortSignal.any([signal, fallbackAbort.signal]),
          );
          if (!fallback.ok) {
            const detail = await fallback.text().catch(() => "");
            throw new Error(httpMessage(fallback.status, detail, s.providerId));
          }
          try {
            return await fallback.json();
          } catch {
            if (fallbackAbort.signal.aborted && !signal.aborted) {
              throw new StreamStallError(replyTimeoutMessage(s.providerId));
            }
            throw new Error(invalidCompletionMessage(s.providerId));
          }
        } catch (err) {
          if (fallbackAbort.signal.aborted && !signal.aborted && !(err instanceof StreamStallError)) {
            throw new StreamStallError(replyTimeoutMessage(s.providerId));
          }
          throw err;
        } finally {
          clearTimeout(timer);
        }
      },
      send,
      allowedTools,
    );
    return requireVisibleReply(result);
  }
}

/** Stream failures where the model produced a malformed reply. No Studio action has run for this round yet, so a fresh request is safe. */
const RETRYABLE_STREAM_ERROR = /unexpected tokens remaining in message header|to=functions\.|list index out of range|The model stream failed|stream ended before completion|invalid streaming data|invalid tool call|incomplete tool call/i;

type StreamedRound = {
  text: string;
  reasoning: string;
  toolCalls: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  /** The reply hit the provider's output limit and may be continued. */
  truncated?: boolean;
  /** The model the provider says actually served the reply. */
  model?: string;
};

/** An offline machine should wait for its connection instead of failing the turn immediately. */
async function waitForNetwork(signal: AbortSignal, send: (payload: object) => void): Promise<boolean> {
  let online = true;
  try {
    online = net.isOnline();
  } catch {
    return true;
  }
  if (online) return true;
  send({ type: "status", message: "This PC is offline — waiting up to 60 seconds for the connection to return…" });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1000);
      signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    if (signal.aborted) return false;
    try {
      if (net.isOnline()) {
        send({ type: "status", message: "Connection restored — retrying the step…" });
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * One reconnect after a genuinely interrupted connection. A busy, rejected or dead model is never
 * retried across providers, so the user can choose another model instead of waiting on a dead route.
 */
async function streamRoundWithRetry(
  s: Stored,
  key: string,
  convo: Array<Record<string, unknown>>,
  signal: AbortSignal,
  send: (payload: object) => void,
  allowedTools: Set<string>,
  toolDefs: Array<Record<string, unknown>>,
  systemExtra = "",
): Promise<StreamedRound> {
  try {
    return await streamRoundWithRetryOnce(s, key, convo, signal, send, allowedTools, toolDefs, systemExtra);
  } catch (err) {
    if (signal.aborted) throw err;
    // A busy model or a provider that never started has no partial reply to replace. Retrying
    // the same dead endpoint only makes the user wait longer; let the reader choose another model.
    if (err instanceof ProviderStartStall || err instanceof ProviderBusyError) throw err;
    const message = err instanceof Error ? err.message : String(err);
    // fetch() reports a stopped local engine as "terminated" and keeps the real socket reason
    // ("other side closed") in its cause chain, so test the whole chain, not only the message.
    if (!isInterruptedReplyError(`${message} ${errorText(err)}`)) throw err;
    // A failed stream may already have painted part of an answer. Clear it before reconnecting.
    send({ type: "retract" });
    // The local engine needs no internet, so a Forge V1.0 retry never waits for the network.
    const forgeRetry = isForgeProvider(s.providerId);
    const online = forgeRetry ? true : await waitForNetwork(signal, send);
    if (signal.aborted) throw err;
    if (!online) throw err;
    if (forgeRetry) {
      // The engine can stop between replies (a crash or a closed port). Start it again before
      // the one retry. If it cannot start (port taken, checkpoint missing), that real error is
      // thrown here and shown to the user instead of a generic dropped connection.
      await ensureLocalForgeEngine();
    }
    send({
      type: "status",
      message: forgeRetry
        ? "Forge V1.0's local engine connection was interrupted — reconnecting once for this step…"
        : "The provider connection was interrupted — reconnecting once for this step…",
    });
    send({ type: "retract" });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, forgeRetry ? 500 : 1500);
      signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    if (signal.aborted) throw err;
    return streamRoundWithRetryOnce(s, key, convo, signal, send, allowedTools, toolDefs, systemExtra);
  }
}

/** Retries a malformed streamed reply a couple of times instead of ending the whole turn on the first bad response. */
async function streamRoundWithRetryOnce(
  s: Stored,
  key: string,
  convo: Array<Record<string, unknown>>,
  signal: AbortSignal,
  send: (payload: object) => void,
  allowedTools: Set<string>,
  toolDefs: Array<Record<string, unknown>>,
  systemExtra = "",
): Promise<StreamedRound> {
  // The app owns tool parsing. A malformed native/header response gets one plain correction; native
  // calls are still preferred, with the local JSON envelope as the fallback for incompatible models.
  const CORRECTION = "Your last response used an invalid tool-call format. Do not print a tool call as text, and do not use Harmony/channel/header syntax or to=functions.* text. If a function is needed, call the provided function natively when available; otherwise reply with exactly the local JSON envelope from the system instructions and include complete JSON arguments. Otherwise answer normally.";
  const INCOMPLETE_TOOL_CORRECTION = "Your last response contained a native tool call without a readable function name, so nothing ran. This retry does not provide native tools. Reply with only the local JSON envelope from the system instructions, using an exact listed tool name and complete JSON arguments, or answer normally.";
  const EMPTY_REPLY_CORRECTION = "Your last response contained only hidden reasoning and no visible answer or tool call, so the user saw nothing happen. Do not restate or continue the plan. In this reply, either call the needed tools now, or write the visible answer to the user. Every reply must end with a tool call or visible text.";
  let attemptConvo = convo;
  let nativeToolsEnabled = true;
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await streamRound(s, key, attemptConvo, signal, send, allowedTools, nativeToolsEnabled ? toolDefs : [], systemExtra);
      return requireVisibleReply(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ProviderBusyError || err instanceof ProviderStartStall) throw err;
      if (err instanceof StreamStallError) throw err;
      if (err instanceof EmptyReplyError) {
        if (signal.aborted) throw err;
        if (attempt < 1) {
          nativeToolsEnabled = true;
          // Forge V1.0's local engine ignores the correction prompt and would treat it as the new
          // question, so a Forge turn simply asks the same question again.
          const forgeEmpty = isForgeProvider(s.providerId);
          attemptConvo = forgeEmpty ? convo : [...convo, { role: "user", content: EMPTY_REPLY_CORRECTION }];
          send({
            type: "status",
            message: forgeEmpty
              ? "Forge V1.0's local engine returned no visible answer — asking once more…"
              : `${s.modelName || s.model} only produced hidden reasoning — asking for the visible answer…`,
          });
          send({ type: "retract" });
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 800);
            signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          if (signal.aborted) throw err;
          continue;
        }
        throw err;
      }
      if (err instanceof IncompleteToolCallError) {
        if (signal.aborted) throw err;
        if (attempt < 2) {
          nativeToolsEnabled = false;
          attemptConvo = [...convo, { role: "user", content: INCOMPLETE_TOOL_CORRECTION }];
          send({
            type: "status",
            message: `${s.modelName || s.model} sent an unreadable native tool call — retrying with the plain JSON tool format…`,
          });
          send({ type: "retract" });
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 800 * (attempt + 1));
            signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          if (signal.aborted) throw err;
          continue;
        }
        throw err;
      }
      if (signal.aborted) throw err;
      // A Forge V1.0 stream that breaks off is a local engine problem: correction text in the chat
      // cannot fix a stopped socket, so let the outer reconnect restart the engine and try once.
      if (isForgeProvider(s.providerId) && /The model stream failed|stream ended before completion|invalid streaming data/i.test(message)) throw err;
      if (attempt >= 2 || !RETRYABLE_STREAM_ERROR.test(message)) throw err;
      send({
        type: "status",
        message: `${s.modelName || s.model} sent an incomplete reply — retrying (attempt ${attempt + 2} of 3)…`,
      });
      // Preserve the provider's named tool in the correction while explicitly requiring local routing.
      const rejected = /to=(?:functions\.)?([a-z_][a-z0-9_]*)/i.exec(message)?.[1];
      attemptConvo = [...convo, { role: "user", content: rejected ? `${CORRECTION} The rejected tool name was ${rejected}; represent it as the name field in the local JSON envelope.` : CORRECTION }];
      // Partial text from the failed attempt must not stay on screen next to the retry.
      send({ type: "retract" });
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 800 * (attempt + 1));
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      if (signal.aborted) throw err;
    }
  }
}

ipcMain.handle("chat:stop", (_e, requestId: string) => {
  // Stopping also declines any change or question that is still waiting for an answer.
  for (const pending of approvals.values()) if (pending.requestId === requestId) pending.resolve(false);
  for (const pending of questions.values()) if (pending.requestId === requestId) pending.resolve("");
  controllers.get(requestId)?.abort();
});

/** The renderer answers a mid-task question here; the waiting tool call continues from it. */
ipcMain.handle("chat:answer", (_e, questionId: string, answer: string) => {
  questions.get(questionId)?.resolve(String(answer ?? "").slice(0, 4000));
  return { ok: true };
});

/** The renderer answers an approval card here; the waiting tool call continues from that answer. */
ipcMain.handle("chat:approve", (_e, approvalId: string, approved: boolean) => {
  approvals.get(approvalId)?.resolve(Boolean(approved));
  return { ok: true };
});

function httpMessage(status: number, detail: string, providerId?: string): string {
  if (isForgeProvider(providerId)) {
    // Forge V1.0 has no remote provider: a failed local request names its own engine on this PC.
    if (status === 429) return "Forge V1.0's local engine is busy. Try again in a moment.";
    if (status >= 500) return "Forge V1.0's local engine hit an error on this PC. Try again.";
    return `Forge V1.0's local engine rejected the request (HTTP ${status}). ${detail.slice(0, 180)}`.trim();
  }
  if (status === 401 || status === 403) {
    return isFreeKeyProvider(providerId)
      ? "The app's free route was rejected. Pick another free model, or try again later."
      : "The free provider rejected the request. Pick another free model or provider.";
  }
  if (status === 402) {
    const seconds = providerRetrySeconds(detail, null);
    return seconds === null
      ? `This model is ${BUSY_OR_UNAVAILABLE}. Choose ${FREE_MODEL_CHOICE}.`
      : `This model is ${BUSY_OR_UNAVAILABLE}. Try again in ${formatProviderWait(seconds)}, or choose ${FREE_MODEL_CHOICE}.`;
  }
  if (isContextOverflow(detail) || status === 413) {
    return "The newest message is too large for this model, even after older chat was shortened. Shorten the newest message, or choose a model with a larger context window.";
  }
  if (status === 429) {
    const seconds = providerRetrySeconds(detail, null);
    return seconds === null
      ? `This model is ${BUSY_OR_UNAVAILABLE}. Try again in a moment, or choose ${FREE_MODEL_CHOICE}.`
      : `This model is busy. Try again in ${formatProviderWait(seconds)}, or choose ${FREE_MODEL_CHOICE}.`;
  }
  if (status >= 500) return `The provider is ${BUSY_OR_UNAVAILABLE}. Try again shortly, or choose ${FREE_MODEL_CHOICE}.`;
  if (status === 404 || status === 410) return `This model is not available on this account any more. Choose another model. ${detail.slice(0, 160)}`.trim();
  if (status === 400) return `The provider rejected this request (HTTP 400). ${detail.slice(0, 180)}`.trim();
  return `Request failed (HTTP ${status}). ${detail.slice(0, 200)}`;
}

app.whenReady().then(() => {
  // Warm Forge V1.0's local chat engine so the first reply does not wait for model load. The Local
  // AI teacher starts its own engine only when training needs it; other chat models use remote routes.
  void ensureLocalForgeEngine().catch(() => undefined);
  // If local engine files arrive while the Trainer is closed, notice within a few seconds and
  // retry waiting lessons instead of waiting for the longer retry timer.
  const localTeacherWatch = setInterval(() => {
    try {
      if (getForgeChatTeacherMode() === "local" && localForgeEngineAvailable()) forgeChatTrainingStatus();
    } catch {
      // The watcher must never stop the app.
    }
  }, 5_000);
  localTeacherWatch.unref?.();
  // The bar stays hidden on Windows and Linux, but the roles register the standard edit keys.
  installAppMenu(Menu, process.platform, app.name);
  refreshReasoningLevels();
  createWindow();

  // Pull the public trained weights after the window paints. The bundled model remains the
  // offline fallback; only the learned payloads are downloaded, never the training assets.
  startTrainedDataSync((status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("model:changed", status);
  });
  // Only packaged builds with an app-update.yml have a feed. The check is deliberately late so
  // the window paints first; failures are reported in Settings without blocking startup.
  initUpdates();
  // The installer now carries SDXS/u2netp. Remove the older per-user copies once the bundled
  // originals are verified, reclaiming ~900 MB without changing the models actually used.
  void pruneBundledAddonDuplicates(app.getPath("userData"));
  try {
    cleanupStorage();
  } catch { /* cleanup must not block start */ }
  // Studio is reached for straight away, so pairing needs no button press in the common case.
  void autoConnectNow();
  app.on("activate", () => {
    const [existing] = BrowserWindow.getAllWindows();
    if (existing) {
      // Clicking the Dock icon should bring a minimized window back, not just leave it behind.
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return;
    }
    createWindow();
    void autoConnectNow();
  });
});

let quitRequested = false;

app.on("window-all-closed", () => {
  // A stuck Studio bridge must not keep the whole Electron process (and the trainer) alive
  // after the window is gone. Give it two seconds, then release it.
  const disconnected = bridge.disconnect().catch(() => undefined);
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, 2_000));
  void Promise.race([disconnected, timeout]).finally(() => {
    if (process.platform === "darwin") {
      // macOS apps stay in the Dock after their last window closes. Release the Studio bridge,
      // then reopen and reconnect when the user clicks the Dock icon.
      return;
    }
    app.quit();
  });
});

app.on("before-quit", (event) => {
  if (quitRequested) return;
  // Let the active pass take its next step, run final validation and save its checkpoint. This
  // also cancels an in-flight start, so a pass cannot begin while the app is shutting down.
  event.preventDefault();
  quitRequested = true;
  flushForgeChatLearning();
  stopLocalForgeEngine();
  stopLocalTeacherEngine();
  if (uninstallRequested) {
    // The uninstaller is about to remove the app and selected data. Do not spend the quit on a
    // final training pass that could recreate trainer files while they are being deleted.
    stopContribution();
    app.quit();
    return;
  }
  void finishContribution().finally(() => {
    app.quit();
  });
});
