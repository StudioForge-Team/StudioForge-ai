import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, safeStorage, shell } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LOCAL_AI_BASE_URL, LOCAL_MODELS, LocalAI } from "./localAI";
import { RobloxBridge, openStudio, type PairingState } from "./roblox";
import { registerMeshIpc } from "./meshIpc";
import { registerTrainIpc } from "./trainIpc";
import { setOwnFieldDirectory } from "./ownTrainer";
import { setMaterialModelCheckpoint } from "./materialModel";
import { loadInstalledModel, startModelImportWatcher } from "./modelStore";
import { startTrainedDataSync } from "./trainedData";
import { contributionStatus, finishContribution, nudgeContribution, registerContribution, saveContribution, startFocusTraining, stopContribution, type ContributionSettings } from "./contribute";
import { growMoreScenes, registerTrainingData, trainingDataFolder, trainingDataStatus, triggerTrainingImport } from "./trainingData";
import { contributionLeaderboard, donationLeaderboard, writeDonationStatus } from "./leaderboard";
import { cleanDisplayName, checkDisplayName } from "./nameModeration";
import { isOwnerAccount } from "./ownerAccess";
import { saveAccountProfile } from "./accountProfile";
import { savedAvatar, savedDisplayName } from "./profile";
import { migrateLegacyDownloads } from "./storageMigration";
import { registerUninstallIpc } from "./uninstall";
import { currentAccount, registerSupabaseSaveIpc } from "./supabaseSave";
import { seedBundledTrainerAssets, pruneBundledAddonDuplicates } from "./bundledAssets";
import { checkForUpdatesNow, initUpdates, installDownloadedUpdate, updateLog, updateStatus } from "./updates";
import { monitorFolders, trainerMonitorRuns, trainerMonitorState } from "./trainerMonitor";
import { AI_MESH_TOOL_DEF, AI_MESH_TOOL_NAME, aiMeshToolAvailable, aiMeshToolResultText, runAiMeshTool } from "./meshTool";
import { AI_IMAGE_TOOL_DEF, AI_IMAGE_TOOL_NAME, aiImageResultText, runAiImageTool } from "./imageTool";
import { AI_RIG_TOOL_DEF, AI_RIG_TOOL_NAME, aiRigToolResultText, runAiRigTool } from "./rigTool";
import { AI_INSERT_TOOL_DEF, AI_INSERT_TOOL_NAME, insertModelResultText, runInsertModelTool } from "./insertModelTool";
import { AI_SOUND_TOOL_DEF, AI_SOUND_TOOL_NAME, aiSoundResultText, runAiSoundTool } from "./soundTool";
import { AI_UI_TOOL_DEF, AI_UI_TOOL_NAME, prepareUiBuild } from "./uiTool";
import { buildGeneratedMeshGlb } from "./meshGeneratorLocal";
import { buildModelGenerationCode, buildModelPreview, type ModelGenerationOptions } from "./modelGenerator";
import { STUDIO_SKILLS, loadSkill, type SkillName } from "./skills";
import { isExternalUrl, isTrustedRendererUrl } from "./pathSafety";
import { listableModels, mapModels, modelAcceptsImages, rawModelList, type RawModel, type ReasoningCapability } from "./modelList";
import { effortToSend } from "./reasoning";
import { applyKnownReasoning, knownReasoningFor, normalizeReasoning } from "./knownReasoning";
import {
  ASK_USER_TOOL_DEF,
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
  normalizeStudioArgs,
  requiresApproval,
  studioToolDefs,
  SEQUENTIAL_TOOLS,
  writeTarget,
  summarizeTool,
} from "./studioTools";
import { expandEnvelopeCalls, extractTextToolCalls, localToolInstructions, normalizeToolName, parseToolArguments, toLocalChatMessages } from "./toolCallText";
import { readChatStream, streamWithCompletionFallback, EmptyReplyError, requireVisibleReply, IncompleteToolCallError, StreamStallError } from "./chatStream";
import { advanceRound, continuationPrompt, emptyLoopState, exhaustedMessage, LOOP_LIMITS, looksLikeStudioBuildRequest, missingWorkPrompt, WriteRecoveryGuard, WriteRecoveryRegistry } from "./toolLoopGuard";
import { isContextOverflow, trimOldest } from "./contextWindow";
import { providerRetryDelayMs } from "./providerRetry";
import { providerFallbackFor, providerFallbackTargets, type FallbackTarget } from "./keylessFallback";
import { StudioSnapshotCache } from "./studioSnapshot";
import { isPlainRead, leadingReadBatch } from "./readBatch";
import { normalizeChatMode, planModeGuidance, toolAllowedInMode } from "./chatMode";
import { uiForTurn, uiPromptBlock } from "./uiPlaybook";
import { TRAINING_PACKS, autoTrainingBlock, autoTrainingPacks, enabledTrainingPacks, findTrainingPack, trainingIndexLines } from "./training";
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

function skillIndexPrompt(studioConnected = false): string {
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
  return `You are StudioForge AI, helping with a Roblox game open in Roblox Studio.\n${studio}${mine}${packBlock}${offLine}\n\nSkill use: load the single most specific skill once, then apply it to the user's current request immediately. Do not load a skill just to inspect it, do not load several for one task, and do not repeat a skill already loaded in this turn. If a Reference block already appears above for this request, it is loaded; use it instead of loading the same pack again. A skill or Reference block is guidance; its examples and procedures do not replace the user's actual request.\n\nYou can call ask_user to ask one focused question with optional choices when you genuinely need a decision or information you cannot find with a tool. Ask instead of ending your reply with a question. Do not ask about choices you can make safely. Prefer native function calls; if native calls are unavailable, use the JSON envelope in the Tool protocol below. Text such as \`ask_user(...)\` or \`execute_luau{...}\` is not a tool call and does not run.\n\n${ROBLOX_RULES}\n\n${studioConnected ? STUDIO_SYSTEM_PROMPT : "Roblox Studio is not connected, so you cannot read or change the place yet. Say so plainly if asked to."}`;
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
const bridge = new RobloxBridge(
  process.env.SF_MCP_COMMAND
    ? { command: process.env.SF_MCP_COMMAND, args: (process.env.SF_MCP_ARGS ?? "").split(" ").filter(Boolean) }
    : undefined,
);
const controllers = new Map<string, AbortController>();
/**
 * The built-in Local AI add-on owns its downloads and server process. Progress goes to every
 * window so the Settings card keeps moving even if the panel is reopened mid-install.
 */
const localAI = new LocalAI({ root: path.join(app.getPath("userData"), "addons", "local-ai") });
localAI.onProgress = (progress) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("localai:progress", progress);
  }
};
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
  if (state.status === "connected" || state.status === "connecting") return;
  autoAttemptAt = Date.now();
  const next = await bridge.connect();
  const code = "code" in next ? next.code : undefined;
  if (next.status !== "connected" && AUTO_RETRY_CODES.has(code ?? "")) scheduleAutoConnect();
}

/**
 * Keeps auto-pairing after every state change: silently while Studio is simply not open yet, and with
 * a fresh attempt when a connecting attempt goes quiet.
 */
function watchAutoConnect(s: PairingState) {
  if (!autoConnect) return;
  if (s.status === "connected") return clearAutoTimer();
  if (s.status === "connecting") {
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

/** The only providers shipped now: keyless gateways, free API-key tiers and models on this PC. */
const FREE_PROVIDERS = new Set(["pollinations", "llm7", "groq", "gemini", "nvidia", "ollama", "lmstudio", "localai"]);
/** The free API-key providers whose encrypted key may be stored on this PC. */
const FREE_KEY_PROVIDERS = new Set(["groq", "gemini", "nvidia"]);
/** Fixed endpoints, so a saved free key is never sent to an address supplied by the renderer. */
const FREE_KEY_URLS: Record<string, string> = {
  groq: "https://api.groq.com/openai/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  nvidia: "https://integrate.api.nvidia.com/v1",
};
/** The only endpoints the app will ever send a saved key or chat request to. */
const PROVIDER_URLS: Record<string, string> = {
  pollinations: "https://text.pollinations.ai/openai",
  llm7: "https://api.llm7.io/v1",
  ...FREE_KEY_URLS,
  ollama: "http://127.0.0.1:11434/v1",
  lmstudio: "http://127.0.0.1:1234/v1",
  localai: LOCAL_AI_BASE_URL,
};
function cleanBaseUrl(value: unknown): string {
  return typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
}
function fixedProviderUrl(providerId: unknown): string | null {
  return typeof providerId === "string" && Object.prototype.hasOwnProperty.call(PROVIDER_URLS, providerId)
    ? PROVIDER_URLS[providerId]
    : null;
}
const FREE_DEFAULT = {
  providerId: "pollinations",
  baseUrl: "https://text.pollinations.ai/openai",
  model: "openai-fast",
  modelName: "openai-fast",
  thinking: "medium",
} as const;
function freeDefaults(): Pick<Stored, "providerId" | "baseUrl" | "model" | "modelName" | "thinking"> {
  return { ...FREE_DEFAULT };
}

type Stored = {
  baseUrl: string;
  model: string;
  /** The provider's own display name for the selected model, shown instead of parsing its id. */
  modelName?: string;
  providerId?: string;
  thinking?: string;
  /** The selected model's published reasoning capability, saved with the selection. */
  modelReasoning?: ReasoningCapability;
  /** The provider's answer on whether the selected model accepts image input. */
  modelVision?: boolean;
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
  apiKeyEnc?: string;
  /** Which free 3D engine the generator uses. Absent means the on-PC model. */
  meshEngine?: "local";
  /** True once the reader picks an engine, so an older saved choice does not hide the new one. */
  meshEnginePicked?: boolean;
  /** Encrypted key per provider id, so switching provider keeps each key. Kept for older saves. */
  keys?: Record<string, string>;
  /** Several named keys per provider. `active` is the one used for requests. */
  keyList?: Record<string, { active: string; items: KeyItem[] }>;
};

/** One saved API key. */
type KeyItem = { id: string; label: string; enc: string; baseUrl?: string };

/** Moves keys saved by older versions into per-provider keyList entries, once. */
function migrateKeys(s: Stored): boolean {
  let changed = false;
  const lists: NonNullable<Stored["keyList"]> = s.keyList ?? {};
  const add = (providerId: string, enc: string) => {
    const list = (lists[providerId] ??= { active: "", items: [] });
    if (list.items.some((i) => i.enc === enc)) return;
    const id = crypto.randomUUID();
    list.items.push({ id, label: `Key ${list.items.length + 1}`, enc });
    if (!list.active) list.active = id;
    changed = true;
  };
  // Older builds stored one key per provider, then a single key for the whole app.
  for (const [providerId, enc] of Object.entries(s.keys ?? {})) if (enc) add(providerId, enc);
  if (s.apiKeyEnc) {
    // The first builds saved one key with no provider; they were pointed at Freebuff by default.
    const providerId = s.providerId ?? "freebuff";
    add(providerId, s.apiKeyEnc);
    s.providerId = providerId;
  }
  // Older custom keys did not record their address. The saved one is the best available answer.
  if (s.providerId === "custom" && s.baseUrl) {
    for (const item of lists.custom?.items ?? []) {
      if (!item.baseUrl) {
        item.baseUrl = s.baseUrl;
        changed = true;
      }
    }
  }
  if (s.keys) {
    delete s.keys;
    changed = true;
  }
  if (s.apiKeyEnc) {
    delete s.apiKeyEnc;
    changed = true;
  }
  if (changed) s.keyList = lists;
  return changed;
}

function readSettings(): Stored {
  let s: Stored;
  try {
    s = { ...freeDefaults(), ...JSON.parse(fs.readFileSync(dataFile(), "utf8")) };
  } catch {
    s = freeDefaults();
  }
  // Remove obsolete partner configuration while preserving keys and all other settings.
  const legacy = s as Stored & Record<string, unknown>;
  let changed = migrateKeys(s);
  for (const key of ["partnerOff", "partnerProviderId", "partnerModel", "partnerModelName", "partnerReasoning", "partnerThinking"]) {
    if (key in legacy) { delete legacy[key]; changed = true; }
  }
  // Older installs could point at a paid provider. Move them to the free default instead of
  // leaving a dead key-based selection behind.
  if (!s.providerId || !FREE_PROVIDERS.has(s.providerId)) {
    Object.assign(s, freeDefaults());
    // A paid model's capabilities do not describe the free model we just selected.
    delete s.modelReasoning;
    delete s.modelVision;
    changed = true;
  } else if (!s.model && s.providerId === "pollinations") {
    Object.assign(s, { model: "openai-fast", modelName: "openai-fast" });
    delete s.modelReasoning;
    delete s.modelVision;
    changed = true;
  } else if (!s.model && s.providerId === "llm7") {
    Object.assign(s, { model: "gpt-oss:20b", modelName: "gpt-oss:20b" });
    delete s.modelReasoning;
    delete s.modelVision;
    changed = true;
  }
  // A free API key is only ever sent to that provider's fixed endpoint.
  if (s.providerId && FREE_KEY_PROVIDERS.has(s.providerId) && s.baseUrl !== FREE_KEY_URLS[s.providerId]) {
    s.baseUrl = FREE_KEY_URLS[s.providerId];
    changed = true;
  }
  // A saved provider can only talk to the endpoint the app ships for it. This also repairs an
  // older settings file or a renderer that tries to point a provider at another host.
  const fixedUrl = fixedProviderUrl(s.providerId);
  if (fixedUrl && cleanBaseUrl(s.baseUrl) !== fixedUrl) {
    s.baseUrl = fixedUrl;
    changed = true;
  }
  // Keep only encrypted keys for the free API-key providers, and drop keys imported from the
  // removed key-gifting feature.
  if (s.keyList) {
    const kept: NonNullable<Stored["keyList"]> = {};
    for (const [providerId, list] of Object.entries(s.keyList)) {
      if (!FREE_KEY_PROVIDERS.has(providerId)) continue;
      const keyUrl = fixedProviderUrl(providerId);
      const items = list.items
        .filter((item) => !Object.prototype.hasOwnProperty.call(item, "shared"))
        .map((item) => (keyUrl ? { ...item, baseUrl: keyUrl } : item));
      if (items.length === 0) continue;
      kept[providerId] = {
        active: items.some((item) => item.id === list.active) ? list.active : items[0].id,
        items,
      };
    }
    if (JSON.stringify(kept) !== JSON.stringify(s.keyList)) {
      if (Object.keys(kept).length > 0) s.keyList = kept;
      else delete s.keyList;
      changed = true;
    }
  }
  if (s.apiKeyEnc || s.keys || "sharesOut" in legacy) {
    delete s.apiKeyEnc;
    delete s.keys;
    delete legacy.sharesOut;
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

function decryptKey(enc: string | undefined): string | null {
  if (!enc || !safeStorage.isEncryptionAvailable()) return null;
  return safeStorage.decryptString(Buffer.from(enc, "base64"));
}

function keyedProviders(s: Stored): string[] {
  return Object.entries(s.keyList ?? {})
    .filter(([, list]) => list.items.length > 0)
    .map(([id]) => id);
}

/** The key entry in use for a provider. Never falls back to another provider's key. */
function activeKeyItem(s: Stored, providerId?: string): KeyItem | undefined {
  const id = providerId ?? s.providerId;
  const list = id ? s.keyList?.[id] : undefined;
  return list ? list.items.find((i) => i.id === list.active) ?? list.items[0] : undefined;
}

/** The key for one provider. */
function getApiKey(providerId?: string): string | null {
  const s = readSettings();
  const item = activeKeyItem(s, providerId);
  return item ? decryptKey(item.enc) : null;
}

/** Providers that answer with no key at all, so the app must never demand one for them. */
const KEYLESS_PROVIDERS = new Set(["pollinations", "llm7", "ollama", "lmstudio", "localai"]);
const isKeylessProvider = (id?: string) => !!id && KEYLESS_PROVIDERS.has(id);
/** A keyless gateway can still require a non-empty bearer value. These are public placeholders, not secrets. */
const KEYLESS_TOKENS: Record<string, string> = { llm7: "unused" };
const keylessToken = (id?: string) => (id ? KEYLESS_TOKENS[id] ?? null : null);

function encryptKey(key: string): string {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage is unavailable on this computer, so the key was not saved.");
  return safeStorage.encryptString(key.trim()).toString("base64");
}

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
  const rendererIndex = path.join(__dirname, "..", "dist-renderer", "index.html");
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
function refreshKnownReasoning(): void {
  const s = readSettings();
  // Documented levels win over a saved list; either way the ladder is widened where that is truthful.
  const base = knownReasoningFor(s.providerId ?? "", s.model) ?? s.modelReasoning;
  if (!base) return;
  const normalized = normalizeReasoning(s.providerId ?? "", [
    { id: s.model, streaming: true, toolCalls: true, free: false, reasoning: base },
  ])[0].reasoning;
  if (!normalized || JSON.stringify(normalized) === JSON.stringify(s.modelReasoning ?? null)) return;
  s.modelReasoning = normalized;
  const efforts = normalized.efforts;
  if (!efforts?.length) s.thinking = "auto";
  else if (!efforts.some((l) => l.toLowerCase() === (s.thinking ?? "").toLowerCase())) {
    const fallback = normalized.defaultEffort?.toLowerCase();
    s.thinking = fallback && efforts.some((l) => l.toLowerCase() === fallback) ? fallback : efforts.includes("medium") ? "medium" : efforts[0];
  }
  try {
    writeSettings(s);
  } catch {
    // A read-only data folder still works for this session.
  }
}

ipcMain.handle("settings:get", () => {
  refreshKnownReasoning();
  const s = readSettings();
  const owner = isOwnerAccount(currentAccount()?.email);
  return {
    baseUrl: s.baseUrl,
    model: s.model,
    modelName: s.modelName ?? "",
    providerId: s.providerId ?? "pollinations",
    thinking: s.thinking ?? "medium",
    modelReasoning: s.modelReasoning,
    modelVision: s.modelVision,
    // Computed here so the window and the chat loop can never disagree about image input.
    imageInput: modelAcceptsImages(s.model, s.modelVision),
    hasKey: isKeylessProvider(s.providerId) || Boolean(activeKeyItem(s)),
    keyedProviders: keyedProviders(s),
    keyCounts: Object.fromEntries(Object.entries(s.keyList ?? {}).map(([id, list]) => [id, list.items.length])),
    localAIInstalled: localAI.supported && localAI.isInstalled(),
    askBeforeEdits: s.askBeforeEdits === true,
    allowAiMeshTool: s.allowAiMeshTool === true,
    showTips: s.showTips !== false,
    showSignInPrompt: s.showSignInPrompt !== false,
    showContributionPrompt: s.showContributionPrompt !== false,
    showUpdatePopup: s.showUpdatePopup !== false,
    displayName: cleanDisplayName(s.displayName, { allowProductName: owner }),
    aiMeshToolAvailable: aiMeshToolAvailable(),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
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

/** Save a free API key (encrypted). Keys never go back to the renderer. */
ipcMain.handle("settings:saveKey", (_e, input: { providerId: string; baseUrl: string; apiKey: string; label?: string }) => {
  const providerId = String(input.providerId ?? "");
  if (!FREE_KEY_PROVIDERS.has(providerId)) {
    return { ok: false, message: "Only the free API-key providers can save a key." };
  }
  const apiKey = String(input.apiKey ?? "").trim();
  if (!apiKey) return { ok: false, message: "Paste the free API key first." };
  if (apiKey.length > 512) return { ok: false, message: "That key is too long to be an API key." };
  try {
    const s = readSettings();
    const enc = encryptKey(apiKey);
    const list = s.keyList?.[providerId] ?? { active: "", items: [] };
    const id = crypto.randomUUID();
    const label = (input.label ?? "").trim() || `Free key ${list.items.length + 1}`;
    // The endpoint is fixed by the app, so the key cannot be sent to an arbitrary host.
    const nextUrl = FREE_KEY_URLS[providerId];
    const previousUrl = s.baseUrl;
    list.items = [...list.items, { id, label, enc, baseUrl: nextUrl }];
    list.active = id;
    s.keyList = { ...(s.keyList ?? {}), [providerId]: list };
    // A model id from another provider is meaningless at this endpoint.
    if (s.providerId !== providerId || previousUrl !== nextUrl) {
      s.model = "";
      s.modelName = undefined;
      s.modelReasoning = undefined;
    }
    s.providerId = providerId;
    s.baseUrl = nextUrl;
    writeSettings(s);
    return { ok: true, keyId: id };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "The key could not be saved." };
  }
});

/** List a provider's keys by label only. The key values are never returned. */
ipcMain.handle("settings:listKeys", (_e, providerId: string) => {
  const list = readSettings().keyList?.[providerId];
  if (!list) return { active: "", items: [] };
  // The address is metadata, not a secret, so the menu can show it.
  return {
    active: list.active,
    items: list.items.map((i) => ({
      id: i.id,
      label: i.label,
      baseUrl: i.baseUrl,
    })),
  };
});

/** Remaining free-model requests for the key in use. Only OpenRouter publishes this, so other providers report none. */
ipcMain.handle("usage:get", async (_e, providerId: string) => {
  if (providerId !== "openrouter") return { supported: false, message: "This provider does not report remaining usage." };
  const key = getApiKey(providerId);
  if (!key) return { supported: false, message: "Save a key to see usage." };
  try {
    const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) return { supported: true, message: `Could not read usage (HTTP ${res.status}).` };
    const j = (await res.json()) as { data?: { free_model_daily_requests?: { used: number; limit: number; remaining: number } } };
    const f = j.data?.free_model_daily_requests;
    if (!f) return { supported: false, message: "Usage was not reported for this key." };
    return { supported: true, message: "Free-model requests today", used: f.used, limit: f.limit, remaining: f.remaining };
  } catch (err) {
    return { supported: true, message: `Could not reach OpenRouter: ${err instanceof Error ? err.message : String(err)}` };
  }
});

/** Choose which saved key a provider uses. */
ipcMain.handle("settings:setActiveKey", (_e, input: { providerId: string; keyId: string }) => {
  if (!FREE_KEY_PROVIDERS.has(input.providerId)) return { ok: false, message: "That provider has no saved free key." };
  const baseUrl = fixedProviderUrl(input.providerId);
  if (!baseUrl) return { ok: false, message: "That provider has no saved free key." };
  const s = readSettings();
  const list = s.keyList?.[input.providerId];
  const item = list?.items.find((i) => i.id === input.keyId);
  if (!list || !item) return { ok: false, message: "That key no longer exists." };
  const previousUrl = s.baseUrl;
  list.active = input.keyId;
  s.providerId = input.providerId;
  s.baseUrl = baseUrl;
  // A different endpoint means the saved model id belongs to another provider.
  if (baseUrl !== previousUrl) {
    s.model = "";
    s.modelName = undefined;
    s.modelReasoning = undefined;
  }
  writeSettings(s);
  return { ok: true, message: "Switched key." };
});

/** Remove one saved key. If it was active, the next remaining key becomes active. */
ipcMain.handle("settings:removeKey", (_e, input: { providerId: string; keyId: string }) => {
  if (!FREE_KEY_PROVIDERS.has(input.providerId)) return { ok: true };
  const s = readSettings();
  const list = s.keyList?.[input.providerId];
  if (!list) return { ok: true };
  list.items = list.items.filter((i) => i.id !== input.keyId);
  if (list.active === input.keyId) list.active = list.items[0]?.id ?? "";
  s.keyList = { ...(s.keyList ?? {}), [input.providerId]: list };
  // With no key left, the saved model cannot be used; the app asks for a provider again.
  if (list.items.length === 0 && s.providerId === input.providerId) {
    s.model = "";
    s.modelName = undefined;
    s.modelReasoning = undefined;
  }
  writeSettings(s);
  return { ok: true };
});

/** Switch the active provider and model without touching other saved keys. */
ipcMain.handle(
  "settings:select",
  (_e, input: { providerId: string; baseUrl: string; model: string; name?: string; reasoning?: ReasoningCapability; vision?: boolean }) => {
    const providerId = typeof input?.providerId === "string" ? input.providerId : "";
    const baseUrl = fixedProviderUrl(providerId);
    if (!baseUrl) return { ok: false, message: "Choose a supported provider." };
    if (cleanBaseUrl(input?.baseUrl) !== baseUrl) {
      return { ok: false, message: "That provider address is not allowed." };
    }
    const model = typeof input?.model === "string" ? input.model.trim() : "";
    if (!model) return { ok: false, message: "Choose a model first." };
    const s = readSettings();
    const sameSelection = s.providerId === providerId && s.model === model;
    s.providerId = providerId;
    s.baseUrl = baseUrl;
    s.model = model;
    // Kept with the selection so the composer shows the provider's own model name.
    s.modelName = typeof input.name === "string" ? input.name.trim().slice(0, 200) || undefined : undefined;
    s.modelReasoning = input.reasoning;
    s.modelVision = input.vision === true;
    // The saved level may not exist on the new model; prefer its published default.
    const levels = input.reasoning?.efforts;
    if (providerId === "nvidia" && model === "stepfun-ai/step-5-preview" && !sameSelection) {
      // Start new Step 5 selections in its documented fastest effort; the user can still choose more depth.
      s.thinking = "low";
    } else if (levels?.length) {
      const current = (s.thinking ?? "").toLowerCase();
      if (!levels.some((l) => l.toLowerCase() === current)) {
        const fallback = input.reasoning?.defaultEffort?.toLowerCase();
        s.thinking = fallback && levels.some((l) => l.toLowerCase() === fallback) ? fallback : levels.includes("medium") ? "medium" : levels[0];
      }
    } else if (input.reasoning?.supported) {
      // The model reasons automatically and exposes no levels, so the saved choice is not sent.
      s.thinking = "auto";
    } else if (!input.reasoning && s.thinking && !["low", "medium", "high"].includes(s.thinking)) {
      // The unverified fallback only knows these three, so a level from another model would not fit.
      s.thinking = "medium";
    }
    writeSettings(s);
    return { ok: true };
  },
);

ipcMain.handle("settings:save", (_e, input: { baseUrl: string; model: string; apiKey?: string; thinking?: string }) => {
  const s = readSettings();
  const baseUrl = fixedProviderUrl(s.providerId);
  if (!baseUrl || cleanBaseUrl(input?.baseUrl) !== baseUrl) {
    return { ok: false, message: "That provider address is not allowed." };
  }
  s.baseUrl = baseUrl;
  s.model = typeof input?.model === "string" ? input.model.trim() : s.model;
  if (input.thinking && /^[a-z]{2,16}$/.test(input.thinking)) s.thinking = input.thinking;
  if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    if (input.apiKey.length > 512) return { ok: false, message: "That key is too long to be an API key." };
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage is unavailable on this computer, so the API key was not saved.");
    s.apiKeyEnc = safeStorage.encryptString(input.apiKey.trim()).toString("base64");
  }
  writeSettings(s);
  return { ok: true };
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

ipcMain.handle("studio:connect", () => {
  autoConnect = true;
  clearAutoTimer();
  return bridge.connect();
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
if (seededTrainerAssets.copied.length) {
  console.log(`seeded bundled trainer assets: ${seededTrainerAssets.copied.join(", ")}`);
}

/* ---- Optional: a small, user-sized training contribution from this PC. ---- */
registerContribution();
registerUninstallIpc({
  prepare: async () => {
    stopContribution();
    await localAI.stop();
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
      allowAiMeshTool: s.allowAiMeshTool === true,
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

/** The screen sizes a full device pass covers, so the panel can list them without guessing. */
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
const ANY_KEY_ON_MODELS = ["https://openrouter.ai/api/v1", "https://integrate.api.nvidia.com/v1"];
const PROVIDER_TIMEOUT_MS = 20_000;
/** A non-streaming recovery request must not become another indefinite wait. */
const COMPLETION_FALLBACK_TIMEOUT_MS = 120_000;
/** NVIDIA's hosted chat defaults to a 1,500-token completion; ask for room for a full Studio answer. */
const NVIDIA_MAX_OUTPUT_TOKENS = 8192;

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

/** Local model servers are reached on these addresses; naming them turns a refused port into an instruction. */
const LOCAL_SERVER_NAMES: Record<string, string> = {
  "127.0.0.1:11434": "Ollama",
  "localhost:11434": "Ollama",
  "127.0.0.1:1234": "LM Studio",
  "localhost:1234": "LM Studio",
};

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
    const local = LOCAL_SERVER_NAMES[host];
    // Nothing is wrong with the network here: the local app simply is not running yet.
    if (local) return `${local} is not answering at ${host}. Start ${local}, load a model, then press Refresh.`;
    return `${host} refused the connection. Check the address, or whether a firewall is blocking it.`;
  }
  if (/ECONNRESET|EPIPE/i.test(msg)) return `The connection to ${host} was reset. Try again.`;
  if (/CERT|SSL|TLS/i.test(msg)) return `The secure connection to ${host} failed. Something on this network may be inspecting traffic.`;
  return `Can't reach ${host}. Check your connection, VPN or proxy, then try again.`;
}

/** Check a key against the provider's model list, without saving it. Returns only models that stream. */
ipcMain.handle("provider:validate", async (_e, input: { baseUrl: string; apiKey: string }) => {
  const baseUrl = cleanBaseUrl(input?.baseUrl);
  const key = typeof input?.apiKey === "string" ? input.apiKey.trim() : "";
  if (!Object.values(PROVIDER_URLS).includes(baseUrl)) {
    return { ok: false, code: "url", message: "That provider address is not allowed." };
  }
  if (!key || key.length > 4096) return { ok: false, code: "auth", message: "Paste the API key first." };
  try {
    // Most providers reject a bad key on /models, so the key is checked there with auth.
    const res = await fetch(`${baseUrl}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
    if (res.status === 401 || res.status === 403) return { ok: false, code: "auth", message: "The key was rejected. Check that it was copied completely, then try again." };
    if (res.status === 402) return { ok: false, code: "credit", message: "This key's account has no credit left. Nothing was charged." };
    if (res.status === 429) return { ok: false, code: "rate", message: "Rate limit reached. Wait a moment, then try again." };
    if (res.status === 404 || res.status === 405) {
      return { ok: false, code: "url", message: "This address has no model list. Check that the base URL is the provider's API root, usually ending in /v1." };
    }
    if (!res.ok) return { ok: false, code: "server", message: `The provider returned HTTP ${res.status}. Try again, or check the provider's status page.` };
    const j = (await res.json()) as { data?: RawModel[] };
    const models = normalizeReasoning("", mapModels(j.data ?? []));
    if (models.length === 0) return { ok: false, code: "empty", message: "The key works, but the provider lists no models for it." };
    // Some gateways (e.g. OpenRouter) answer /models for any key, so for those the key must also pass
    // a one-token chat test. Elsewhere /models already rejects bad keys, and the chat test is only advisory.
    const needsChatTest = ANY_KEY_ON_MODELS.includes(baseUrl);
    if (needsChatTest) {
      const probeModel = (models.find((m) => m.streaming) ?? models[0]).id;
      const probe = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: probeModel, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1 }),
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      // Only an auth or billing answer decides the key. A 404 or 400 means the probe model isn't served
      // for chat on this account, not that the key is bad, so the key is still saved.
      if (probe.status === 401 || probe.status === 403) return { ok: false, code: "auth", message: "The key was rejected by the chat endpoint." };
      if (probe.status === 402) return { ok: false, code: "credit", message: "This key's account has no credit left. Nothing was charged." };
      if (probe.status === 429) return { ok: false, code: "rate", message: "Rate limit reached. Wait a moment, then try again." };
    }
    return { ok: true, code: "ok", message: "Key accepted.", models };
  } catch (err) {
    return { ok: false, code: "network", message: reachError(baseUrl, err) };
  }
});

/** List models for a provider using its saved key. Keys stay in the main process. */
ipcMain.handle("provider:models", async (_e, input: { baseUrl: string; providerId: string }) => {
  const providerId = typeof input?.providerId === "string" ? input.providerId : "";
  const baseUrl = fixedProviderUrl(providerId);
  if (!baseUrl) return { ok: false, code: "url", message: "Choose a supported provider." };
  const key = getApiKey(providerId) ?? keylessToken(providerId);
  if (!key && !isKeylessProvider(providerId)) return { ok: false, code: "auth", message: "Add a free API key for this provider first." };
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, code: "auth", message: "The saved key was rejected. Replace it." };
    if (res.status === 404) return { ok: false, code: "url", message: "This address has no model list (HTTP 404). Check the base URL." };
    if (res.status === 429) return { ok: false, code: "rate", message: "Rate limit reached while loading models. Wait a moment, then retry." };
    if (!res.ok) return { ok: false, code: "server", message: `The provider returned HTTP ${res.status}.` };
    const j = await res.json();
    // Accept both the OpenAI { data } envelope and a bare catalog array. LLM7 publishes paid
    // and free models together, so its keyless view is narrowed to the free turbo chat tier.
    const listed = listableModels(providerId, rawModelList(j));
    // Every model reachable through a keyless path or a free-key tier is free on that path.
    const freePath = isKeylessProvider(providerId) || FREE_KEY_PROVIDERS.has(providerId);
    const models = mapModels(listed).map((m) => (freePath ? { ...m, free: true } : m));
    // Some providers publish a human name; others only ship an id and the app formats it.
    // Some providers publish no capabilities; documented levels are added for exact model ids.
    return {
      ok: true,
      code: "ok",
      message: "Loaded",
      models: normalizeReasoning(providerId, applyKnownReasoning(providerId, models)),
    };
  } catch (err) {
    return { ok: false, code: "network", message: reachError(baseUrl, err) };
  }
});

/** Test a provider model with a tiny request. Defaults to the saved provider, but the menu can test one it is configuring. */
ipcMain.handle("provider:test", async (_e, input?: { providerId?: string; baseUrl?: string; model?: string }) => {
  const s = readSettings();
  const providerId = typeof input?.providerId === "string" ? input.providerId : s.providerId ?? "pollinations";
  const baseUrl = fixedProviderUrl(providerId);
  if (!baseUrl) return { ok: false, code: "url", message: "Choose a supported provider." };
  const model = typeof input?.model === "string" ? input.model.trim() : (s.model ?? "").trim();
  const key = getApiKey(providerId) ?? keylessToken(providerId);
  if (!key && !isKeylessProvider(providerId)) return { ok: false, message: "Add a free API key for this provider first." };
  if (!baseUrl) return { ok: false, message: "This provider needs a base URL first." };
  if (!model) return { ok: false, message: "Choose a model first." };
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 5 }),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (res.status === 401 || res.status === 403) return { ok: false, code: "auth", message: "The free API key was rejected (invalid or without access)." };
    if (res.status === 402) return { ok: false, code: "credit", message: "This account has no credit for this model." };
    if (res.status === 429) return { ok: false, code: "rate", message: "Rate limit or quota reached. Try again later." };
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
            ? `The provider is having trouble (HTTP ${res.status}). Try again shortly.`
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
          text: `[The user's attached image is saved at ${file}. When the request is to build this object as a 3D model, pass that path as referenceImage to generate_3d_model.]`,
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
  let key: string | null = null;
  let keyLocked = false;
  try {
    key = getApiKey();
  } catch {
    // safeStorage can refuse after an OS account change or a copied profile. The turn must still answer.
    keyLocked = true;
  }
  let s = readSettings();
  // Some keyless gateways still require any bearer value; this is a public placeholder, not a secret.
  if (!key) key = keylessToken(s.providerId);
  const send = (payload: object) => {
    e.sender.send("chat:event", { requestId, ...payload });
  };
  // Missing setup should not be a dead end when an independent keyless route can answer. Images
  // are excluded because the keyless fallback is text-only; silently dropping an image would be wrong.
  const switchToKeyless = (prefix: string): boolean => {
    const target = providerFallbackFor(s.providerId);
    if (!target || conversationHasImages(messages)) return false;
    const previous = s.modelName || s.model || s.providerId || "the selected model";
    s = {
      ...s,
      providerId: target.providerId,
      baseUrl: target.baseUrl,
      model: target.model,
      modelName: target.modelName,
      modelReasoning: undefined,
      modelVision: undefined,
    };
    key = keylessToken(target.providerId) ?? "";
    send({ type: "status", message: `${prefix} Continuing on ${target.modelName} without a key instead of ${previous}.` });
    return true;
  };
  if (!key && !isKeylessProvider(s.providerId)) {
    if (!switchToKeyless(keyLocked
      ? "The saved free API key could not be unlocked on this PC."
      : "The selected provider has no free API key.")) {
      return send({
        type: "error",
        message: keyLocked
          ? "The saved free API key could not be unlocked on this PC. Re-enter it in Models."
          : "Add a free API key from the model menu first.",
      });
    }
  }
  // A keyless provider must be called with no Authorization header at all.
  if (!key) key = "";
  if (!s.model) {
    if (!switchToKeyless("No model is selected.")) {
      return send({ type: "error", message: "Choose a model from the model menu first." });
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
  const aiMeshToolOn = !planMode && s.allowAiMeshTool === true;
  const allDefs = [
    loadToolDef(),
    ASK_USER_TOOL_DEF,
    AI_IMAGE_TOOL_DEF,
    AI_SOUND_TOOL_DEF,
    ...(studioTarget ? [AI_UI_TOOL_DEF] : []),
    ...(studioTarget ? [AI_RIG_TOOL_DEF] : []),
    ...(studioTarget ? [AI_INSERT_TOOL_DEF] : []),
    ...(aiMeshToolOn ? [AI_MESH_TOOL_DEF] : []),
    ...offeredTools,
  ];
  // Plan mode is enforced here, not just described to the model: write and generation tools
  // are never advertised or callable, even if the model invents an exact tool name.
  const defs = allDefs.filter((def) => toolAllowedInMode(def.function.name, requestedMode));
  const available = new Set(defs.map((def) => def.function.name));
  // A model can mistake a Studio tool for a skill and wrap it in load_skill. Recognize the
  // offered tool names so that harmless mix-up can be routed to the real tool instead.
  const studioToolNames = new Set(offeredTools.map((def) => def.function.name));
  // load_skill and ask_user are always offered, so text-only calls to them are recoverable too.
  const toolNames = new Set([...available, "load_skill", "ask_user"]);
  // The model is told what it is and that the earlier turns are its own work, not a stranger's.
  const identity = `You are ${s.modelName || s.model}. Earlier messages in this conversation are yours; an assistant turn may include a [Studio steps this turn] record of what you did and how it ended. The latest user message is the request to carry out; skill and training text is guidance for it, not a replacement. Every reply must contain a tool call or visible text; hidden reasoning alone is not a reply. Say a Studio change is done only when a tool call in this turn made it, and never end a build request by describing work you have not done.`;
  const stepFiveGuidance = !planMode && s.providerId === "nvidia" && s.model === "stepfun-ai/step-5-preview"
    ? `\n\nStep 5 guidance (selected reasoning effort: ${s.thinking ?? "low"}): Take the shortest complete path to the requested result. Batch independent read-only inspections, then make the needed change directly instead of narrating a long plan. Keep the reply concise, and verify the affected Studio objects or scripts before claiming success; distinguish readback from a playtest. Do not stop after hidden reasoning: either call the needed tool now or write the visible answer.`
    : "";
  // Max depth is an app-level mode on models without a published level above high.
  const depth =
    s.thinking === "max"
      ? "\n\nMaximum depth: plan before editing, verify every change with a tool, and review your own work for regressions before you report. Take as many steps as the task needs."
      : "";
  // Tell the model about the real truncation and context-overflow behavior.
  const contextPolicy =
    "\n\nContext policy: use focused reads, reuse unchanged results, and re-inspect after changes. Very large tool outputs can be marked as truncated; request focused sections if needed. Earlier conversation may be trimmed if a provider reports context overflow.";
  const open = await placeSnapshot.get(bridge, studioTarget);  // Only the window captured at turn start can provide context.
  const recentUser = messages
    .filter((m) => m.role === "user")
    .slice(-2)
    .map((m) => messageText(m.content));
  const uiGuidance = uiPromptBlock(uiForTurn(recentUser));
  // A device pass outranks the other packs: its request naturally mentions phones and tablets, so
  // the responsive pack would otherwise match first and the procedure would never arrive.
  const deviceTurn = wantsDevicePass(recentUser[recentUser.length - 1], recentUser.slice(0, -1));
  // A matching subject gets its deep pack now instead of spending a tool round to ask for it.
  const autoPacks = deviceTurn ? [] : autoTrainingPacks(recentUser[recentUser.length - 1] ?? "", s.disabledPacks);
  const trainingGuidance = deviceTurn ? "" : autoTrainingBlock(recentUser[recentUser.length - 1] ?? "", s.disabledPacks);
  // These bodies are already in the system prompt; loading one again would only duplicate it.
  const preloadedSkills = new Set<string>(deviceTurn ? ["sf-device-pass"] : autoPacks.map((pack) => pack.name));
  const deviceGuidance = deviceTurn ? `## Reference: full device pass (built-in training)\n${devicePassPackBody()}` : "";
  const aiMeshGuidance = !planMode && aiMeshToolOn
    ? "\n\n3D model tool: generate_3d_model builds ONE real model on this PC with StudioForge's own modeler, saves the .glb in Downloads/StudioForge AI, and reports its path and statistics. It recognises the subject, blocks out the parts a Roblox modeller would, bakes its materials and surface maps, and finishes with nothing installed — no add-on, no GPU, no download. It also accepts referenceImage (an absolute local image path, usually from generate_image or a file the user names) and referenceViews with front/right/back/left labels; that runs the same image-to-mesh pipeline as the app, tracing the silhouette, carving a depth hull from the labelled views and baking the image's colours. Use style “block” only when the user asks for a chunky brick/Stud look, and leave texture on unless they ask for a plain model. Before calling it, think through what the object should look like: inspect the place when Studio is connected, match its scale and art direction, and write a prompt that names the silhouette, parts in order, per-part colours and materials, style, pose and how it will be used. It builds ONE object per call, so describe that object completely. A scene, a level or several objects need a call per object, or primitives. A simple prop can also be built live from Part shapes and WedgePart instead, which needs no import; a character that has to animate uses rig_3d_model. It does not insert the mesh itself: insert_3d_model imports the saved .glb into the open place as one real MeshPart, with no upload and no 3D Importer."
    : "";
  const rigGuidance = !planMode && studioTarget
    ? "\n\nRigging tool: rig_3d_model builds a whole character or creature with the built-in offline Roblox sculptor, splits it into segmented MeshParts at real joint pivots, adds Motor6D joints, keeps per-part materials, and inserts it into Workspace.GeneratedRigs. A humanoid gets an R6-style Humanoid + Animator; a quadruped gets an AnimationController + Animator. It also adds a client-side StudioForgePreview script with a procedural idle/walk cycle; this is live Motor6D motion, not an uploaded animation asset. It needs no Local 3D add-on and saves a .glb reference plus the exact .luau builder in Downloads/StudioForge AI/Rigs. Use it when the user asks to rig a model, add bones or a skeleton, or make a character/creature animatable. It is segmented, not one smooth-skinned MeshPart; do not claim otherwise. The root starts anchored, so unanchor it before physics use. Static props, weapons and accessories are not riggable this way. Verify the preview in a playtest before claiming it animates."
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
  let convo: Array<Record<string, unknown>> = [
    { role: "system", content: `${skillIndexPrompt(Boolean(studioTarget))}${localToolInstructions(defs)}${open ? `\n\n[Studio now] ${open}` : ""}${uiGuidance ? `\n\n${uiGuidance}` : ""}${trainingGuidance ? `\n\n${trainingGuidance}` : ""}${deviceGuidance ? `\n\n${deviceGuidance}` : ""}${aiMeshGuidance}${rigGuidance}${insertGuidance}${imageGuidance}${soundGuidance}${uiBuildGuidance}${planModeGuidance(requestedMode)}\n\n${identity}${depth}${contextPolicy}${stepFiveGuidance}` },
    ...messages,
  ];
  const seen = new Map<string, { content: string; stamp: number }>();
  // A skill body is large. Loading the same one twice in a turn only adds latency and noise.
  const loadedSkills = new Set<string>(preloadedSkills);
  // A refused edit is protected for the rest of the turn: even with auto-apply, the same target asks again.
  const declinedWrites = new Set<string>();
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
  // A cut-off reply after a Studio write is unfinished work, not an unfinished sentence.
  let wroteThisTurn = false;
  // A build request that ends with prose and no write gets one push to actually do it.
  let workNudges = 0;
  const MAX_WORK_NUDGES = 1;
  const MAX_REPLY_CONTINUATIONS = 4;
  controller.signal.addEventListener("abort", () => {
    if (currentWrite) writeRecovery.recordFailure(currentWrite.name, currentWrite.summary, currentWrite.args);
  }, { once: true });
  try {
    for (let round = 0; round < LOOP_LIMITS.rounds; round++) {
      if (controller.signal.aborted) throw new Error("Stopped by the user.");
      if (studioTarget) bridge.assertTarget(studioTarget);
      const before = loop.progress;
      const result = await streamRoundWithRetry(s, key, convo, controller.signal, send, toolNames, defs);
      if (studioTarget) bridge.assertTarget(studioTarget);
      const unknownToolNames = new Map<string, string>();
      let calls = expandEnvelopeCalls(result.toolCalls).map((c, i) => {
        const id = c.id || `call_${round}_${i}`;
        const requestedName = c.function.name;
        const name = normalizeToolName(requestedName, toolNames);
        if (!name) unknownToolNames.set(id, requestedName);
        return { ...c, id, function: { ...c.function, name: name ?? requestedName } };
      });
      let assistantText: string | null = result.text || null;
      if (calls.length === 0 && !result.truncated && result.text.trim() && !result.suppressToolCalls) {
        // Some models print a tool call as text instead of sending one through the API.
        // Recover it so the turn still does the work instead of ending with raw JSON on screen.
        const repaired = extractTextToolCalls(result.text, toolNames);
        if (repaired.calls.length > 0) {
          send({ type: "retract" });
          assistantText = null;
          calls = repaired.calls.map((c, i) => ({
            id: `text_${round}_${i}`,
            type: "function" as const,
            function: { name: c.name, arguments: c.arguments },
          }));
        }
      }
      if (calls.length === 0) {
        // Defensive: a provider may report a completed round with no visible content. Never end
        // the turn silently after the reasoning pane was the only thing that updated.
        if (!result.text.trim()) {
          send({ type: "retract" });
          send({
            type: "error",
            message: result.reasoning.trim()
              ? "The model returned only hidden reasoning and no visible answer or tool call; nothing was run in Studio. Retry, or switch to a model that answers directly."
              : "The model returned no visible answer or tool call; nothing was run in Studio. Retry, or switch models.",
          });
          return;
        }
        if (result.truncated && continuations < MAX_REPLY_CONTINUATIONS && result.text.trim()) {
          convo.push({ role: "assistant", content: result.text });
          convo.push({ role: "user", content: continuationPrompt(wroteThisTurn) });
          continuations++;
          send({ type: "status", message: "The free model reached its output limit — continuing automatically…" });
          continue;
        }
        if (result.truncated) {
          // Keep this non-fatal: the partial answer is useful and the reader can ask for more.
          send({ type: "delta", text: "\n\n_(Reply cut off by the model's output limit.)_" });
        }
        if (writeRecovery.needsFreshInspection()) {
          // The model ended its reply while a write was still unverified. Try the bounded
          // recovery read now so a successful write is not reported as an unfinished turn.
          const verified = await inspectPendingWrite("before finishing the reply");
          if (!verified) {
            send({ type: "retract" });
            send({ type: "delta", text: "A Studio write may have changed the place, but I have not verified its result yet. I can't claim the change is complete until I inspect it." });
          }
        }
        if (studioTarget && !planMode && !wroteThisTurn && workNudges < MAX_WORK_NUDGES && looksLikeStudioBuildRequest(recentUser[recentUser.length - 1] ?? "")) {
          // The user asked for a change, the turn is about to end, and nothing was written.
          // Describing the feature now is how a build turns into a paragraph that does not exist.
          workNudges++;
          convo.push({ role: "assistant", content: result.text });
          convo.push({ role: "user", content: missingWorkPrompt() });
          send({ type: "retract" });
          send({ type: "status", message: "No Studio change was made yet — doing the work instead of describing it…" });
          continue;
        }
        return send({ type: "done" });
      }
      const assistantMessage: Record<string, unknown> = { role: "assistant", content: assistantText, tool_calls: calls };
      // NVIDIA's hosted Step 5 rejects or degrades tool replay unless the assistant's
      // reasoning text is sent back with its tool calls.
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
            const args = normalizeStudioArgs(call.function.name, parsed.args);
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
        let args = normalizeStudioArgs(name, parsed.args);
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
            args = normalizeStudioArgs(name, args);
            call.function.arguments = JSON.stringify(args);
          }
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
        if (name === AI_MESH_TOOL_NAME) {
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
              content: `The local 3D build failed before producing a GLB: ${message} Tell the user what failed and offer a retry; do not claim a model was created.`,
            });
          }
          continue;
        }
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
            content = pre.content;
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
            content = clampToolOutput(out);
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
          }
          loop.progress++;
          loop.failedCalls = 0;
          const detail = builtUi
            ? `${builtUi.screenName} · ${builtUi.kind} · ${builtUi.itemCount} items · inserted into StarterGui`
            : builtInsert
              ? `${builtInsert.triangles.toLocaleString()} triangles · ${builtInsert.name} · imported into Workspace.GeneratedMeshes`
              : builtRig
              ? `${builtRig.kind} rig · ${builtRig.parts} parts · ${builtRig.joints} joints · ${builtRig.path}`
              : describeToolOutcome(summary, `${outLen.toLocaleString()} characters returned${content.length < outLen ? " (trimmed)" : ""}`);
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
    if (controller.signal.aborted) send({ type: "stopped" });
    else if (/fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network|TimeoutError/i.test(errorText(err))) {
      send({ type: "error", message: reachError(s.baseUrl, err) });
    } else {
      send({ type: "error", message: err instanceof Error ? err.message : String(err) });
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

/** The effort to send: only a level the provider published, never an invented one. */
function effortFor(s: Stored): string | undefined {
  return effortToSend(s.modelReasoning, s.thinking);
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

/** A hosted provider that never sends headers is switched rather than presented as a user error. */
class ProviderStartStall extends Error {
  constructor(timeoutMs: number) {
    super(`The provider did not start responding within ${Math.round(timeoutMs / 1000)} seconds. Choose another model and try again.`);
    this.name = "ProviderStartStall";
  }
}

const PROVIDER_FALLBACK_AFTER_MS = 20_000;
/**
 * A shared keyless tier can queue a request before it sends headers. Twenty seconds cut off a
 * real Pollinations request that only started after 34 seconds, so keyless routes get more
 * patience before the app spends the turn on a fallback.
 */
const KEYLESS_START_DEADLINE_MS = 60_000;
/** Every request must begin within a bounded window, even when no fallback route exists. */
const PROVIDER_START_DEADLINE_MS = 30_000;
/** A local runtime may need to load model weights, but it still cannot wait forever. */
const LOCAL_START_DEADLINE_MS = 120_000;
/** A fallback route is already the second choice; its quota can be measured in hours. */
const FALLBACK_RETRY_WAIT_MS = 5_000;

function conversationHasImages(convo: Array<Record<string, unknown>>): boolean {
  return convo.some(
    (message) =>
      Array.isArray(message.content) &&
      message.content.some((part) => {
        if (!part || typeof part !== "object") return false;
        const type = (part as { type?: unknown }).type;
        return type === "image_url" || type === "image";
      }),
  );
}

/** Continue the same round on the independent free path, keeping the user's saved provider intact. */
async function runProviderFallback(
  s: Stored,
  target: FallbackTarget,
  convo: Array<Record<string, unknown>>,
  signal: AbortSignal,
  send: (payload: object) => void,
  allowedTools: Set<string> | undefined,
  toolDefs: Array<Record<string, unknown>> | undefined,
  reason: string,
  tried = new Set<string>(),
) {
  const fromName = s.modelName || s.model;
  tried.add(target.providerId);
  send({ type: "status", message: reason });
  const fallbackConvo = convo.map((message, index) => {
    if (index !== 0 || message.role !== "system" || typeof message.content !== "string") return message;
    return { ...message, content: message.content.replace(`You are ${fromName}.`, `You are ${target.modelName}.`) };
  });
  const fallbackSettings: Stored = {
    ...s,
    providerId: target.providerId,
    baseUrl: target.baseUrl,
    model: target.model,
    modelName: target.modelName,
    modelReasoning: undefined,
    modelVision: undefined,
  };
  const callFallback = (nativeTools: Array<Record<string, unknown>> | undefined, conversation = fallbackConvo) =>
    streamRound(
      fallbackSettings,
      keylessToken(target.providerId) ?? "",
      conversation,
      signal,
      send,
      allowedTools,
      nativeTools,
      1,
    );
  try {
    try {
      return requireVisibleReply(await callFallback(toolDefs));
    } catch (err) {
      if (signal.aborted || !(err instanceof IncompleteToolCallError)) throw err;
      // Keyless gateways can emit the same nameless native call. Re-ask with the app-owned
      // JSON envelope instead of treating the fallback provider as unusable.
      send({
        type: "status",
        message: `${target.modelName} sent an unreadable native tool call — retrying with the plain JSON tool format…`,
      });
      send({ type: "retract" });
      return requireVisibleReply(await callFallback([], [
        ...fallbackConvo,
        {
          role: "user",
          content: "This retry does not provide native tools. Reply with only the local JSON envelope from the system instructions, using an exact listed tool name and complete JSON arguments, or answer normally.",
        },
      ]));
    }
  } catch (err) {
    if (signal.aborted) throw err;
    // One keyless route can be down while the other is healthy. Try every independent route
    // once, then report the real failure instead of leaving the turn with no answer.
    const alternative = providerFallbackTargets(s.providerId).find((candidate) => !tried.has(candidate.providerId));
    if (alternative) {
      send({ type: "retract" });
      return runProviderFallback(
        s,
        alternative,
        convo,
        signal,
        send,
        allowedTools,
        toolDefs,
        `${target.modelName} failed too — trying ${alternative.modelName} (no key) for this reply.`,
        tried,
      );
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`${fromName} could not answer, and the fallback ${target.modelName} failed too: ${detail}`);
  }
}

/**
 * Wait for response headers. Hosted providers with an independent fallback get a short 20-second
 * watchdog so a queued provider becomes a model switch; every other request still has a hard start
 * deadline. Stop cancels the wait immediately.
 */
async function fetchChat(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  send: (payload: object) => void,
  startupMs?: number,
): Promise<Response> {
  const stall = startupMs ? new AbortController() : null;
  const stallTimer = stall ? setTimeout(() => stall.abort(), startupMs) : undefined;
  const notice = setTimeout(() => {
    if (!signal.aborted) {
      send({ type: "status", message: "Waiting for the provider to start replying… Press Stop to cancel." });
    }
  }, 12_000);
  try {
    return await fetch(url, {
      ...init,
      signal: stall ? AbortSignal.any([signal, stall.signal]) : signal,
    });
  } catch (err) {
    if (stall?.signal.aborted && !signal.aborted) throw new ProviderStartStall(startupMs!);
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
  fallbackDepth = 0,
) : Promise<{
  text: string;
  reasoning: string;
  toolCalls: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  /** The reply hit the provider's output limit and may be continued. */
  truncated?: boolean;
}> {
  {
    const baseUrl = fixedProviderUrl(s.providerId);
    if (!baseUrl) throw new Error("The selected provider is not supported.");
    const url = `${baseUrl}/chat/completions`;
    const localProvider = s.providerId === "ollama" || s.providerId === "lmstudio" || s.providerId === "localai";
    // A paid hosted provider with a safe alternate path gets a shorter start watchdog so a queued
    // provider becomes a model switch. Keyless routes keep the longer deadline above because
    // their shared queue can start after 20 seconds. Images are excluded from that fallback
    // because the keyless route is text-only, but they still get the ordinary deadline below.
    const fallbackTarget = fallbackDepth === 0 && !conversationHasImages(convo)
      ? providerFallbackFor(s.providerId)
      : null;
    const keylessProvider = isKeylessProvider(s.providerId);
    const startupMs = localProvider
      ? LOCAL_START_DEADLINE_MS
      : keylessProvider
        ? KEYLESS_START_DEADLINE_MS
        : fallbackTarget
          ? PROVIDER_FALLBACK_AFTER_MS
          : PROVIDER_START_DEADLINE_MS;
    // Once the stream starts, readChatStream still guards a connection that goes silent mid-reply.
    const idleMs = localProvider ? 120_000 : keylessProvider ? 45_000 : 90_000;
    // A model can also keep a stream alive with comments while producing no real reply. That is
    // different from a silent connection and needs its own, longer deadline.
    const progressMs = localProvider ? 180_000 : 120_000;
    // Optional fields are dropped on retry: some compatible servers reject parameters they do not implement.
    type Optional = { options: boolean; reasoning: boolean; stream: boolean; tools: boolean };
    // NVIDIA's gateway defaults to 1,500 output tokens. Ask for more, but drop the request if a
    // model on the shared endpoint does not accept that ceiling.
    let outputLimit = s.providerId === "nvidia";
    const body = (o: Optional) =>
      JSON.stringify({
        model: s.model,
        messages: o.tools ? convo : toLocalChatMessages(convo),
        stream: o.stream,
        // NVIDIA's hosted gateway can fail its stream while emitting terminal usage. Its
        // non-streaming path still returns usage, so the request does not need this hint.
        ...(o.options && o.stream && s.providerId !== "nvidia" ? { stream_options: { include_usage: true } } : {}),
        ...(o.reasoning && effortFor(s) ? { reasoning_effort: effortFor(s) } : {}),
        ...(outputLimit ? { max_tokens: NVIDIA_MAX_OUTPUT_TOKENS } : {}),
        ...(o.tools && toolDefs?.length ? { tools: toolDefs, tool_choice: "auto" } : {}),
      });
    const post = (o: Optional, requestSignal: AbortSignal = signal) =>
      fetchChat(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
          body: body(o),
        },
        requestSignal,
        send,
        startupMs,
      );

    const rejected = (r: Response) => r.status === 400 || r.status === 413 || r.status === 422;
    // Remember whether this server accepted stream_options/reasoning_effort. A later rate-limit
    // retry must not put back fields the server has already rejected.
    let optionalFields = true;
    let nativeTools = Boolean(toolDefs?.length);
    let res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools });
    if (rejected(res)) {
      let detail = await res.text().catch(() => "");
      if (isContextOverflow(detail)) {
        // A long conversation is the one cause that dropping tools cannot fix: shorten the history first,
        // otherwise the user loses Studio access for a reason that had nothing to do with tools.
        for (let i = 0; i < 3 && !res.ok; i++) {
          if (!trimOldest(convo)) break;
          res = await post({ options: true, reasoning: true, stream: true, tools: nativeTools });
          if (res.ok) break;
          detail = await res.text().catch(() => "");
          if (!isContextOverflow(detail)) break;
        }
        if (!res.ok) throw new Error(httpMessage(res.status, detail));
      } else {
        // Drop optional controls for compatible servers that reject reasoning or stream_options.
        console.warn(`[chat] provider rejected optional request settings (HTTP ${res.status}): ${detail.slice(0, 300)}`);
        optionalFields = false;
        nativeTools = false;
        res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools });
        if (rejected(res) && outputLimit) {
          // Some models on the shared NVIDIA endpoint may have a lower ceiling; retry with the
          // provider default rather than failing the turn.
          outputLimit = false;
          res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools });
        }
        if (rejected(res)) {
          const again = await res.text().catch(() => "");
          throw new Error(`The provider rejected the chat request (HTTP ${res.status}). ${again.slice(0, 300)}`);
        }
      }
    }
    if (!res.ok || !res.body) {
      let detail = await res.text().catch(() => "");
      // A paid provider's rate limit is temporary, so an independent keyless route is the
      // fastest answer. A keyless provider has no healthy independent route when LLM7 is out of
      // quota, so wait out its short shared-capacity cooldown on the same model first.
      if (res.status === 429 && fallbackTarget && !keylessProvider) {
        return runProviderFallback(
          s,
          fallbackTarget,
          convo,
          signal,
          send,
          allowedTools,
          toolDefs,
          `${s.modelName || s.model} is rate-limited — using ${fallbackTarget.modelName} (no key) for this reply.`,
        );
      }
      // A keyless 429 often has no Retry-After header; a short pause is still better than
      // switching to a second free route that may be out of quota. The wait is bounded and can
      // be cancelled with Stop.
      const retryHint = providerRetryDelayMs(detail, res.headers.get("retry-after"));
      const waitMs = retryHint ?? (res.status === 429 && keylessProvider ? FALLBACK_RETRY_WAIT_MS : null);
      if (waitMs !== null) {
        // A fallback route is already the second choice; never spend a full minute on its quota.
        const boundedWait = fallbackDepth > 0 ? Math.min(waitMs, FALLBACK_RETRY_WAIT_MS) : waitMs;
        const seconds = Math.max(1, Math.round(boundedWait / 1000));
        console.warn(`[chat] provider asked for ${seconds}s before retrying; waiting once.`);
        send({
          type: "status",
          message: res.status === 429 && keylessProvider
            ? `Free capacity is busy — retrying ${s.modelName || s.model} in ${seconds}s before switching.`
            : res.status === 429
              ? `The provider is rate-limited — retrying in ${seconds}s.`
              : `The free tier is cooling down — retrying in ${seconds}s.`,
        });
        await abortable(new Promise<void>((resolve) => setTimeout(resolve, boundedWait)), signal);
        res = await post({ options: optionalFields, reasoning: optionalFields, stream: true, tools: nativeTools });
        if (!res.ok || !res.body) {
          detail = await res.text().catch(() => "");
          if (res.status === 429 && fallbackTarget) {
            return runProviderFallback(
              s,
              fallbackTarget,
              convo,
              signal,
              send,
              allowedTools,
              toolDefs,
              `${s.modelName || s.model} is still rate-limited — using ${fallbackTarget.modelName} (no key) for this reply.`,
            );
          }
          throw new Error(httpMessage(res.status, detail));
        }
      } else {
        throw new Error(httpMessage(res.status, detail));
      }
    }
    const result = await streamWithCompletionFallback(
      () => readChatStream(res.body!, send, allowedTools, idleMs, progressMs),
      async (streamError) => {
        const message = streamError instanceof Error ? streamError.message : String(streamError);
        // A gateway/model bug can surface only in its streaming parser. Retry the exact same prompt
        // once as an ordinary completion so tool recovery can still use its returned arguments.
        console.warn(`[chat] streaming parser rejected the reply; retrying non-streaming: ${message}`);
        send({ type: "status", message: "The model's stream failed — retrying this step as a normal request…" });
        const fallbackAbort = new AbortController();
        const timer = setTimeout(() => fallbackAbort.abort(), COMPLETION_FALLBACK_TIMEOUT_MS);
        try {
          const fallback = await post(
            { options: false, reasoning: false, stream: false, tools: nativeTools },
            AbortSignal.any([signal, fallbackAbort.signal]),
          );
          if (!fallback.ok) {
            const detail = await fallback.text().catch(() => "");
            throw new Error(httpMessage(fallback.status, detail));
          }
          try {
            return await fallback.json();
          } catch {
            if (fallbackAbort.signal.aborted && !signal.aborted) {
              throw new StreamStallError("The provider did not finish its non-streaming reply in time; no pending tools were run. Retry or switch models.");
            }
            throw new Error("The provider returned invalid completion data after a streaming failure.");
          }
        } catch (err) {
          if (fallbackAbort.signal.aborted && !signal.aborted && !(err instanceof StreamStallError)) {
            throw new StreamStallError("The provider did not finish its non-streaming reply in time; no pending tools were run. Retry or switch models.");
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
  /** Local fallback answers are plain text only; never mine them for tool calls. */
  suppressToolCalls?: boolean;
};

/**
 * The built-in Local AI add-on is the final answer path when every remote route is unavailable.
 * It is deliberately tool-free: a failed remote turn must not turn into a surprise Studio edit.
 */
async function runLocalFallback(
  s: Stored,
  convo: Array<Record<string, unknown>>,
  signal: AbortSignal,
  send: (payload: object) => void,
): Promise<StreamedRound | null> {
  if (conversationHasImages(convo)) return null;
  const status = localAI.status();
  if (!status.running || !status.alias || !status.modelName) return null;
  // Re-asking the same local server that just failed only repeats the failure.
  if (s.providerId === "localai" || s.providerId === "custom" || s.baseUrl === status.baseUrl) return null;
  const fromName = s.modelName || s.model || "the selected model";
  const localName = status.modelName;
  const localConvo = convo
    .map((message, index) => {
      if (index !== 0 || message.role !== "system" || typeof message.content !== "string") return message;
      return { ...message, content: message.content.replace(`You are ${fromName}.`, `You are ${localName}.`) };
    })
    .concat({
      role: "user",
      content: "Remote models are unavailable. Studio tools are unavailable in this fallback, so answer in plain text only. Do not call a tool and do not print a tool-call JSON envelope.",
    });
  send({ type: "status", message: `Remote models are unavailable — answering on the local ${localName} without Studio tools…` });
  try {
    const result = await streamRound(
      {
        ...s,
        providerId: "localai",
        baseUrl: status.baseUrl,
        model: status.alias,
        modelName: localName,
        modelReasoning: undefined,
        modelVision: undefined,
      },
      "",
      localConvo,
      signal,
      send,
      new Set(),
      [],
      1,
    );
    if (!result.text.trim()) throw new Error("The local model returned no visible answer.");
    return { ...result, toolCalls: [], truncated: false, suppressToolCalls: true };
  } catch (err) {
    if (!signal.aborted) send({ type: "retract" });
    throw err;
  }
}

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
 * A last cool-down ask after every provider and keyless route failed. No tool has run for this
 * round yet, so repeating the round cannot duplicate a Studio action.
 */
async function streamRoundWithRetry(
  s: Stored,
  key: string,
  convo: Array<Record<string, unknown>>,
  signal: AbortSignal,
  send: (payload: object) => void,
  allowedTools: Set<string>,
  toolDefs: Array<Record<string, unknown>>,
): Promise<StreamedRound> {
  try {
    return await streamRoundWithRetryOnce(s, key, convo, signal, send, allowedTools, toolDefs);
  } catch (err) {
    if (signal.aborted) throw err;
    // A provider that never started has no partial reply to replace. Retrying the same dead
    // endpoint (or the local fallback) only makes the user wait longer for the same failure.
    if (err instanceof ProviderStartStall) throw err;
    // A failed stream may already have painted part of an answer. Clear it before the local
    // fallback so the user never sees two replies spliced together.
    send({ type: "retract" });
    try {
      const local = await runLocalFallback(s, convo, signal, send);
      if (local) return local;
    } catch (localErr) {
      if (signal.aborted) throw localErr;
      // The local attempt already retracted its partial text; continue with the remote retry.
    }
    const online = await waitForNetwork(signal, send);
    if (signal.aborted) throw err;
    if (!online) throw err;
    send({ type: "status", message: "The provider connection was interrupted — reconnecting once for this step…" });
    send({ type: "retract" });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500);
      signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
    if (signal.aborted) throw err;
    return streamRoundWithRetryOnce(s, key, convo, signal, send, allowedTools, toolDefs);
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
      const result = await streamRound(s, key, attemptConvo, signal, send, allowedTools, nativeToolsEnabled ? toolDefs : []);
      return requireVisibleReply(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof ProviderStartStall) {
        const fallback = !conversationHasImages(convo) ? providerFallbackFor(s.providerId) : null;
        if (fallback) {
          return runProviderFallback(
            s,
            fallback,
            convo,
            signal,
            send,
            allowedTools,
            toolDefs,
            `${s.modelName || s.model} did not start within 20 seconds — using ${fallback.modelName} (no key) for this reply.`,
          );
        }
        throw err;
      }
      if (err instanceof StreamStallError) {
        if (signal.aborted) throw err;
        // No tool call was completed in this round, so replacing the round is safe.
        const fallback = !conversationHasImages(convo) ? providerFallbackFor(s.providerId) : null;
        if (fallback) {
          send({ type: "retract" });
          return runProviderFallback(
            s,
            fallback,
            convo,
            signal,
            send,
            allowedTools,
            toolDefs,
            `${s.modelName || s.model} stopped producing a reply — using ${fallback.modelName} (no key) for this reply.`,
          );
        }
        throw err;
      }
      if (err instanceof EmptyReplyError) {
        if (signal.aborted) throw err;
        if (attempt < 1) {
          nativeToolsEnabled = true;
          attemptConvo = [...convo, { role: "user", content: EMPTY_REPLY_CORRECTION }];
          send({
            type: "status",
            message: `${s.modelName || s.model} only produced hidden reasoning — asking for the visible answer…`,
          });
          send({ type: "retract" });
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 800);
            signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          if (signal.aborted) throw err;
          continue;
        }
        const fallback = !conversationHasImages(convo) ? providerFallbackFor(s.providerId) : null;
        if (fallback) {
          send({ type: "retract" });
          return runProviderFallback(
            s,
            fallback,
            attemptConvo,
            signal,
            send,
            allowedTools,
            toolDefs,
            `${s.modelName || s.model} only produced hidden reasoning — using ${fallback.modelName} (no key) for this reply.`,
          );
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
        const fallback = !conversationHasImages(convo) ? providerFallbackFor(s.providerId) : null;
        if (fallback) {
          send({ type: "retract" });
          return runProviderFallback(
            s,
            fallback,
            convo,
            signal,
            send,
            allowedTools,
            toolDefs,
            `${s.modelName || s.model} could not format its tool call — using ${fallback.modelName} (no key) for this reply.`,
          );
        }
        throw err;
      }
      if (signal.aborted) throw err;
      const fallback = !conversationHasImages(convo) ? providerFallbackFor(s.providerId) : null;
      // Auth failures, hard provider errors and an exhausted retry budget all get one independent
      // route. Tool calls already executed in earlier rounds are never replayed.
      if (fallback && (attempt >= 2 || !RETRYABLE_STREAM_ERROR.test(message))) {
        send({ type: "retract" });
        return runProviderFallback(
          s,
          fallback,
          convo,
          signal,
          send,
          allowedTools,
          toolDefs,
          `${s.modelName || s.model} could not complete this reply — using ${fallback.modelName} (no key) for this round.`,
        );
      }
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

function httpMessage(status: number, detail: string): string {
  if (status === 401 || status === 403) return "The free API key was rejected. Replace it in Models.";
  if (status === 402) {
    const wait = providerRetryDelayMs(detail, null);
    if (wait !== null) return `This provider's free tier allows one reply every ${Math.round(wait / 1000)} seconds. Send again in a moment.`;
    return "Your account has no credit for this model. Nothing was charged.";
  }
  if (status === 413) return "The request was too large for this model. Start a new chat, or pick a model with a larger context window.";
  if (status === 429) {
    const wait = providerRetryDelayMs(detail, null);
    return wait === null
      ? "Rate limit or quota reached. Wait a moment or switch model."
      : `Rate limit or quota reached. Try again in about ${Math.round(wait / 1000)} seconds, or switch model.`;
  }
  if (status >= 500) return "The provider had a server error. Try again or switch to a fallback model.";
  if (status === 404 || status === 410) return `This model is not available on this account any more. Choose another model. ${detail.slice(0, 160)}`.trim();
  if (status === 400) return `The provider rejected this request (HTTP 400). ${detail.slice(0, 180)}`.trim();
  return `Request failed (HTTP ${status}). ${detail.slice(0, 200)}`;
}

/** Point the app at the installed local model without touching any saved provider key. */
function selectLocalAI(model: { alias: string; name: string }): void {
  const s = readSettings();
  s.providerId = "localai";
  s.baseUrl = LOCAL_AI_BASE_URL;
  s.model = model.alias;
  s.modelName = model.name;
  s.modelReasoning = undefined;
  s.modelVision = false;
  s.thinking = "medium";
  writeSettings(s);
}

/** The Settings add-on card reads this, and so does the Models list to decide whether to show it. */
ipcMain.handle("localai:status", () => ({
  ...localAI.status(),
  models: LOCAL_MODELS.map((m) => ({ id: m.id, name: m.name, summary: m.summary, bytes: m.bytes, note: m.note })),
}));

/** Downloading is the long step; progress arrives on localai:progress while this call waits. */
ipcMain.handle("localai:install", async (event, input: { model?: unknown }) => {
  const model = LOCAL_MODELS.find((m) => m.id === input?.model);
  if (!model) return { ok: false, message: "Choose a local model to install." };
  try {
    const result = await localAI.install(model.id);
    selectLocalAI(result.model);
    return { ok: true, message: `${result.model.name} is installed and running.`, status: localAI.status() };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), status: localAI.status() };
  }
});

ipcMain.handle("localai:cancel", () => localAI.cancel());

ipcMain.handle("localai:start", async () => {
  try {
    await localAI.start();
    return { ok: true, message: "Local AI is running.", status: localAI.status() };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), status: localAI.status() };
  }
});

ipcMain.handle("localai:stop", async () => {
  await localAI.stop();
  return { ok: true, message: "Local AI stopped.", status: localAI.status() };
});

/** Start the model and make it the selected provider in one step. */
ipcMain.handle("localai:use", async () => {
  const model = LOCAL_MODELS.find((m) => m.id === localAI.status().modelId);
  if (!model) return { ok: false, message: "Install the Local AI add-on first.", status: localAI.status() };
  try {
    await localAI.start();
    selectLocalAI({ alias: model.alias, name: model.name });
    return { ok: true, message: `${model.name} is ready. Chat now runs on this PC.`, status: localAI.status() };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), status: localAI.status() };
  }
});

/** Removing the add-on must also stop the app pointing at a model that no longer exists. */
ipcMain.handle("localai:remove", async () => {
  await localAI.remove();
  const s = readSettings();
  if (s.providerId === "localai") {
    s.providerId = "pollinations";
    s.baseUrl = "https://text.pollinations.ai/openai";
    s.model = "";
    s.modelName = undefined;
    s.modelReasoning = undefined;
    s.modelVision = undefined;
    writeSettings(s);
  }
  return { ok: true, message: "Local AI removed. Its files were deleted from this PC.", status: localAI.status() };
});

ipcMain.handle("localai:reveal", async () => {
  const error = await shell.openPath(localAI.directory);
  return { ok: !error, message: error || undefined };
});

app.whenReady().then(() => {
  refreshKnownReasoning();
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
  void pruneBundledAddonDuplicates(app.getPath("userData")).then((freed) => {
    const bytes = freed.sdxsBytes + freed.matteBytes;
    if (bytes > 0) console.log(`removed ${(bytes / 1024 ** 2).toFixed(0)} MB of duplicated add-on files`);
  });
  // Studio is reached for straight away, so pairing needs no button press in the common case.
  void autoConnectNow();
  // An installed local model is started in the background; chat still works online until it is ready.
  void localAI.autoStart();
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
      // macOS apps stay in the Dock after their last window closes. Release the Studio bridge
      // and the local server, then reopen and reconnect when the user clicks the Dock icon.
      void localAI.stop();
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
  if (uninstallRequested) {
    // The uninstaller is about to remove the app and selected data. Do not spend the quit on a
    // final training pass that could recreate trainer files while they are being deleted.
    stopContribution();
    void localAI.stop().finally(() => app.quit());
    return;
  }
  void finishContribution().finally(() => {
    // Stop only this app's server process, never whichever program happens to hold the port.
    void localAI.stop();
    app.quit();
  });
});
