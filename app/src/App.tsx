import { startTransition, useCallback, useEffect, useRef, useState, type DragEvent as ReactDragEvent } from "react";
import { ModelMenu } from "./ModelMenu";
import { TrainingCard } from "./TrainingCard";
import { ModelDirectory, modelIpcMessage, type ModelSelectionSettings } from "./ModelDirectory";
import { prettyModel } from "./modelNames";
import { thinkingSummary, thinkingView } from "./thinking";
import { ultracodeTimeLabel } from "./chat/ultracodeModel";
import { CHAT_MODES, type ChatMode } from "../electron/modes";
import { isLocalProvider } from "./chat/modelQuality";
import { FORGE_CHAT_PROVIDER } from "./chat/forgeChatModel";
import { contextLabel } from "./chat/modelChoices";
import { SkillsPanel } from "./SkillsPanel";
import { SettingsPanel } from "./SettingsPanel";
import { UpdateBanner } from "./UpdateBanner";
import { TrainingMonitor } from "./TrainingMonitor";
import { FORGE_3D_NAME } from "../electron/modelBrand";
import { Turn, formatDuration, type TurnData, type Usage } from "./Turn";
import { Resizer } from "./Resizer";
import { Shortcuts } from "./Shortcuts";
import { StudioPanel, type StudioInfo, type StudioWindow } from "./StudioPanel";
import { shortcutText } from "./shortcutText";
import { CLASSIC_GOLD_THEME_ID, DEFAULT_THEME_ID, DONATION_LEADERBOARD_THEME_ID, THEMES, TRAINING_LEADERBOARD_THEME_ID, isThemeId, streakThemeIdsForDays, themeById, type ThemeId } from "./themes";
import { contributionUnlocksTheme, loadOwnedThemes, saveOwnedThemes } from "./themeOwnership";
import { Onboarding } from "./Onboarding";
import { ContributionPrompt } from "./ContributionPrompt";
import { AskCard, type AskQuestion } from "./AskCard";
import { PROVIDERS } from "./providers";
import { Icon } from "./icons";
import { MeshPreview } from "./MeshPreview";
import { SponsorPrompt } from "./Sponsor";
import { loadSponsorTotal, sponsorThemeIdsForTotal, topSponsorThemeForTotal } from "./sponsorAccess";
import { LEADERBOARD_CHANGED, awardForCategory, loadLeaderboardAwards, pendingAwardMonth, recordAwardMonth, saveLeaderboardAward, syncDonationStatus } from "./donationStats";
import { DonationsPanel } from "./DonationsPanel";
import { LeaderboardsPanel } from "./LeaderboardsPanel";
import { AccountPanel } from "./AccountPanel";
import { ForgeStreakBar, ForgeStreakDialog, StreakUnlockNotice } from "./ForgeStreak";
import { loadStreak, recordStreakVisit, type StreakState } from "./streak";
import { MeshBriefCard, type MeshBriefData } from "./MeshBriefCard";
import { SAVE_REQUEST, SAVE_SYNC, reportSave, type SaveStatus } from "./saveEvents";
import { mergeTombstones, type CloudChat, type CloudPayload, type CloudTombstone } from "../electron/saveData";
import { branchTitleFrom, chatTitleFromMessages, clampChatSearchCursor, EMPTY_CHAT_SEARCH, isAutoChatTitle, recoverStoredMessages, resolveChatSearchHit, searchChats, stepChatSearchCursor, transcriptText, withPendingText } from "./chat/chatTranscript";
import { ASSISTANT_NAME } from "./chat/assistantIdentity";
import { cloudChatToChat, planCloudAdoption } from "./chat/cloudChats";
import { composerDraftLabel, hasSendableMessage, outgoingContent } from "./chat/chatComposer";
import { chatImageProblem, isChatImageFile } from "./chat/chatImage";
import { useChatSession } from "./chat/useChatSession";
import { installTextUndo } from "./chat/textUndo";
import { useChatFind } from "./chat/useChatFind";
import { useCopyFeedback } from "./useCopyFeedback";
import { ChatHud } from "./chat/ChatHud";
import { FindBar } from "./chat/FindBar";
import { MissionDeck } from "./chat/MissionDeck";
import { UserBubble } from "./chat/UserBubble";
import { EditStrip } from "./chat/EditStrip";
import { ContextPopover } from "./chat/ContextPopover";
import type { MeshProfile } from "../electron/meshProfile";
import studioforgeIcon from "./assets/studioforge-icon.png";

type ModelDetail = "Balanced" | "Game-ready" | "Detailed";
type MeshEngine = "offline";
type MeshProgress = { progress: number; message: string };
type Mode = ChatMode;
const MODEL_CATEGORIES = ["Auto", "House", "Vehicle", "Tree", "Sword", "Robot", "Mushroom", "Crate", "Chair", "Prop"] as const;
type ModelCategory = (typeof MODEL_CATEGORIES)[number];
type Msg = { role: "user" | "assistant"; image?: { name: string; dataUrl: string } } & TurnData;
type Attachment = { name: string; dataUrl: string };

const MESH_VIEWS = ["front", "right", "back", "left"] as const;
type MeshView = (typeof MESH_VIEWS)[number];
type MeshReference = { id: string; name: string; dataUrl: string; view: MeshView };
type TextureQuality = "standard" | "high" | "ultra";
type TextureSettings = {
  resolution: number;
  quality: TextureQuality;
  materialDetail: number;
  roughness: number;
  realism: number;
  variation: number;
};
const DEFAULT_TEXTURE_SETTINGS: TextureSettings = {
  resolution: 1024,
  quality: "high",
  materialDetail: 0.72,
  roughness: 0,
  realism: 0.7,
  variation: 0.32,
};
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/**
 * Picks the texture pass for the subject instead of asking the user to tune it. Topology detail
 * decides map size and samples; the prompt's material words and the model style choose the
 * finish. An uploaded reference keeps its own surface, so the procedural finish stays calmer.
 */
function pickAutoTextureSettings({
  prompt,
  detail,
  style,
  hasReference,
  profile,
}: {
  prompt: string;
  detail: ModelDetail;
  style: "smooth" | "block";
  hasReference: boolean;
  profile?: MeshProfile | null;
}): TextureSettings {
  const words = prompt.toLowerCase();
  const glassy = /\b(glass|crystal|gem|jewel|window|porcelain|ceramic)\b/.test(words);
  const polished = /\b(metal|steel|iron|gold|silver|bronze|copper|chrome|titanium|aluminum|plastic|glossy|polished|neon|robot|mech|machine|armor|sword|blade|vehicle|car)\b/.test(words);
  const rough = /\b(wood|wooden|timber|stone|rock|brick|concrete|rust|rusty|corroded|weathered|sand|dirt|leather|cloth|fabric|wool|rope|cardboard)\b/.test(words);
  const organic = /\b(fur|furry|feather|feathered|scale|scaly|skin|dragon|wolf|fox|cat|dog|horse|bird|creature|monster|beast|reptile|leaf|leaves|tree|moss|grass)\b/.test(words);
  const patterned = /\b(fur|scale|wood|grain|weave|fabric|cloth|leather|rust|stone|brick|bark|feather|knit)\b/.test(words);
  const stylized = /\b(cartoon|cartoonish|stylized|toy|cute|chibi|low[- ]poly|blocky|pixel|retro)\b/.test(words);
  const realistic = /\b(realistic|photoreal|photorealistic|detailed|gritty)\b/.test(words);
  const lava = /\b(lava|magma|molten|fire|flame|ember)\b/.test(words);

  let resolution = detail === "Game-ready" ? 512 : detail === "Detailed" ? 2048 : 1024;
  // Auto follows the machine's real ceiling and costs. A Detailed build can use the 4K final
  // pass only when the CPU, RAM and free disk all allow it; a low-space laptop stays small even
  // if its CPU is fast. Manual controls bypass this and remain the user's choice.
  if (profile) {
    const ceiling = detail === "Detailed" ? 4096 : detail === "Balanced" ? 2048 : 512;
    resolution = Math.min(ceiling, profile.maxTextureResolution);
  }
  // Brick geometry is already chunky; a 2048 map mostly buys bake time, not visible blocks.
  if (style === "block") resolution = Math.min(resolution, 1024);
  const quality: TextureQuality = profile
    ? resolution >= 1024 ? "high" : "standard"
    : detail === "Game-ready" ? "standard" : "high";

  let materialDetail = detail === "Game-ready" ? 0.52 : detail === "Detailed" ? 0.88 : 0.72;
  if (style === "block") materialDetail -= 0.22;
  if (patterned) materialDetail += 0.07;
  if (glassy || polished) materialDetail -= 0.04;
  if (hasReference) materialDetail -= 0.04;

  let roughness = 0;
  if (glassy) roughness = -0.18;
  // A named material outranks the object word: a wooden sword is timber, not polished steel.
  else if (rough) roughness = 0.16;
  else if (polished) roughness = -0.14;
  if (lava) roughness = 0.2;
  if (stylized) roughness -= 0.04;
  if (hasReference) roughness *= 0.5;

  let realism = detail === "Detailed" ? 0.8 : detail === "Game-ready" ? 0.66 : 0.73;
  if (style === "block" || stylized) realism = 0.36;
  if (realistic) realism = 0.88;
  if (hasReference) realism = Math.max(realism, 0.76);
  if (lava) realism = 0.7;

  let variation = style === "block" ? 0.28 : 0.32;
  if (organic) variation += 0.12;
  if (rough) variation += 0.06;
  if (glassy || polished) variation -= 0.06;
  if (lava) variation += 0.16;
  if (hasReference) variation -= 0.08;

  return {
    resolution,
    quality,
    materialDetail: Math.round(Math.max(0.15, Math.min(1, materialDetail)) * 100) / 100,
    roughness: Math.round(Math.max(-0.3, Math.min(0.3, roughness)) * 100) / 100,
    realism: Math.round(clamp01(realism) * 100) / 100,
    variation: Math.round(Math.max(0.1, Math.min(0.7, variation)) * 100) / 100,
  };
}
/** The reference panel accepts the same formats as the StudioForge image picker. */
const MAX_MESH_REFERENCE_BYTES = 20 * 1024 * 1024;
const MESH_REFERENCE_TYPES = /^image\/(?:png|jpe?g|webp|gif)$/i;
const MESH_REFERENCE_EXTENSIONS = /\.(?:png|jpe?g|webp|gif)$/i;
/** Read a dropped or pasted image in the window; the main process validates it again. */
function readMeshReferenceFile(file: File): Promise<{ name: string; dataUrl: string }> {
  if ((!MESH_REFERENCE_TYPES.test(file.type) && !MESH_REFERENCE_EXTENSIONS.test(file.name)) || file.size < 1) {
    return Promise.reject(new Error(`${file.name || "That file"} is not a PNG, JPEG, WebP or GIF image.`));
  }
  if (file.size > MAX_MESH_REFERENCE_BYTES) {
    return Promise.reject(new Error(`${file.name || "That image"} is larger than 20 MB.`));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl.startsWith("data:image/")) {
        reject(new Error(`${file.name || "That image"} could not be read.`));
        return;
      }
      resolve({ name: file.name || "pasted image", dataUrl });
    };
    reader.onerror = () => reject(new Error(`${file.name || "That image"} could not be read.`));
    reader.readAsDataURL(file);
  });
}
/** Read a chat image after the caller has validated it. */
function readChatImage(file: File): Promise<{ name: string; dataUrl: string }> {
  return readMeshReferenceFile(file);
}

/** The first image in a paste, including browsers that expose it only as an item. */
function pastedImage(data: DataTransfer | null): File | null {
  if (!data) return null;
  const files = Array.from(data.files);
  if (files.length === 0) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files.find(isChatImageFile) ?? null;
}
const IMAGE_MODEL_NOTICE = "The selected model does not accept images. Choose a model with image input or remove the image.";
type Approval = { approvalId: string; tool: string; label: string; summary: string };
/** A message written while a reply was streaming. It is sent the moment that reply finishes. */
type QueuedMessage = { id: string; text: string; image?: Attachment; mode: Mode };
type Settings = ModelSelectionSettings & {
  baseUrl: string;
  thinking: string;
  allowAiMeshTool?: boolean;
  aiMeshToolAvailable?: boolean;
};

const sf = window.sf;

/** One owner for the Studio wording shared by the HUD pill, sidebar row, composer chip and empty chat. */
function studioStatus(info: StudioInfo) {
  const connected = info.status === "connected";
  const connecting = info.status === "connecting";
  const waiting = connecting && info.stage === "wait";
  const failed = info.status === "error";
  return {
    connected,
    connecting,
    failed,
    /** Dot tone for the sidebar row and empty-chat signal. */
    tone: connected ? "ok" : connecting ? "warn" : failed ? "err" : "",
    /** Sidebar row label, also used on the connecting empty-chat button. */
    sidebar: connected ? info.name ?? "Connected" : waiting ? "Waiting for Studio…" : connecting ? "Connecting…" : failed ? "Retry Studio connection" : "Connect Studio",
    /** HUD pill label while pairing; null when the pill keeps its normal linked or chat-only wording. */
    pill: waiting ? "Waiting for Studio" : connecting ? "Studio connecting" : null,
    /** Composer chip label while Studio is not linked. */
    chip: waiting ? "Waiting for Studio" : connecting ? "Studio connecting…" : failed ? "Studio connection" : "Connect Studio",
    /** Empty-chat signal label. */
    empty: connected ? `${info.name ?? "Roblox Studio"} linked` : waiting ? "Waiting for Studio to connect" : connecting ? "Connecting to Studio…" : "Studio not linked",
  };
}
const ALL_THEME_IDS: readonly ThemeId[] = THEMES.map((theme) => theme.id);

type Chat = { id: string; title: string; updatedAt: number; messages: Msg[] };
type ToolRun = NonNullable<TurnData["tools"]>[number];
const CHATS_KEY = "sf.chats.v1";
const DELETED_CHATS_KEY = "sf.deletedChats.v1";
const ACTIVE_CHAT_KEY = "sf.activeChat.v1";
const PINNED_CHATS_KEY = "sf.pinnedChats.v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Storage can be unavailable or full; a preference must never take the chat down with it. */
function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // A lost shell preference is harmless; the chat keeps its own storage guards.
  }
}

function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSession(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // A skipped onboarding card may return; the chat still works.
  }
}

/** Old transcripts are untrusted data: a bad or partial record must not break the whole chat list. */
function normalizeStoredTools(value: unknown): ToolRun[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tools: ToolRun[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const id = raw.id;
    const name = raw.name;
    const status = raw.status;
    if (typeof id !== "string" || typeof name !== "string") continue;
    if (status !== "running" && status !== "ok" && status !== "failed") continue;
    tools.push({
      id,
      name,
      status,
      label: typeof raw.label === "string" ? raw.label : undefined,
      detail: typeof raw.detail === "string" ? raw.detail.slice(0, 2_000) : undefined,
      image: typeof raw.image === "string" ? raw.image : undefined,
      imagePath: typeof raw.imagePath === "string" ? raw.imagePath : undefined,
      imageKind: typeof raw.imageKind === "string" ? raw.imageKind : undefined,
      audioPath: typeof raw.audioPath === "string" ? raw.audioPath : undefined,
      audioKind: typeof raw.audioKind === "string" ? raw.audioKind : undefined,
      audioDuration: typeof raw.audioDuration === "number" ? raw.audioDuration : undefined,
      startedAt: typeof raw.startedAt === "number" ? raw.startedAt : undefined,
      endedAt: typeof raw.endedAt === "number" ? raw.endedAt : undefined,
    });
  }
  return tools;
}

function normalizeStoredMessage(value: unknown): Msg | null {
  if (!isRecord(value)) return null;
  const role = value.role;
  if ((role !== "user" && role !== "assistant") || typeof value.content !== "string") return null;
  const image = isRecord(value.image)
    && typeof value.image.name === "string"
    && typeof value.image.dataUrl === "string"
    ? { name: value.image.name, dataUrl: value.image.dataUrl }
    : undefined;
  return {
    role,
    content: value.content,
    image,
    tools: normalizeStoredTools(value.tools),
    error: value.error === true,
    errorMessage: typeof value.errorMessage === "string" ? value.errorMessage : undefined,
    errorCode: typeof value.errorCode === "string" ? value.errorCode : undefined,
    errorRetrySeconds: typeof value.errorRetrySeconds === "number" && Number.isFinite(value.errorRetrySeconds)
      ? value.errorRetrySeconds
      : undefined,
    notice: typeof value.notice === "string" ? value.notice : undefined,
    stopped: value.stopped === true,
    reasoning: typeof value.reasoning === "string" ? value.reasoning : undefined,
    usage: isRecord(value.usage) ? value.usage as unknown as Usage : undefined,
    startedAt: typeof value.startedAt === "number" ? value.startedAt : undefined,
    endedAt: typeof value.endedAt === "number" ? value.endedAt : undefined,
  };
}

function loadChats(): Chat[] {
  try {
    const raw: unknown = JSON.parse(readStorage(CHATS_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const chats: Chat[] = [];
    const ids = new Set<string>();
    for (const value of raw) {
      if (!isRecord(value)) continue;
      const id = value.id;
      if (typeof id !== "string" || ids.has(id) || !Array.isArray(value.messages)) continue;
      const messages = value.messages
        .map(normalizeStoredMessage)
        .filter((m): m is Msg => m !== null);
      if (messages.length === 0) continue;
      ids.add(id);
      chats.push({
        id,
        title: typeof value.title === "string" && value.title.trim() ? value.title.trim().slice(0, 120) : "Chat",
        updatedAt: typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : Date.now(),
        messages: recoverStoredMessages(messages),
      });
    }
    return chats.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

/** Durable deletion records, kept separately so a cloud pull cannot bring a chat back. */
function loadTombstones(): CloudTombstone[] {
  try {
    const raw: unknown = JSON.parse(readStorage(DELETED_CHATS_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const tombstones: CloudTombstone[] = [];
    for (const value of raw) {
      if (!isRecord(value) || typeof value.id !== "string" || typeof value.deletedAt !== "number") continue;
      if (!value.id || !Number.isFinite(value.deletedAt) || value.deletedAt <= 0) continue;
      tombstones.push({ id: value.id.slice(0, 120), deletedAt: Math.round(value.deletedAt) });
    }
    return mergeTombstones([], tombstones);
  } catch {
    return [];
  }
}

function persistTombstones(tombstones: CloudTombstone[]): CloudTombstone[] {
  const next = mergeTombstones([], tombstones);
  writeStorage(DELETED_CHATS_KEY, next.length > 0 ? JSON.stringify(next) : null);
  return next;
}

function tombstoneSignature(tombstones: readonly CloudTombstone[]): string {
  return tombstones.map((entry) => `${entry.id}:${entry.deletedAt}`).join("|");
}

const initialTombstones = loadTombstones();
const initialDeletedIds = new Set(initialTombstones.map((entry) => entry.id));
const initialChats = loadChats().filter((chat) => !initialDeletedIds.has(chat.id));

function loadPinnedChats(): string[] {
  try {
    const raw: unknown = JSON.parse(readStorage(PINNED_CHATS_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const value of raw) {
      if (typeof value !== "string") continue;
      const id = value.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= 500) break;
    }
    return ids;
  } catch {
    return [];
  }
}

const initialPinnedChats = loadPinnedChats().filter((id) => initialChats.some((chat) => chat.id === id));

function loadActiveChat(chats: Chat[]): string | null {
  const id = readStorage(ACTIVE_CHAT_KEY);
  return id && chats.some((chat) => chat.id === id) ? id : chats[0]?.id ?? null;
}

const initialActiveChat = loadActiveChat(initialChats);

/**
 * What an earlier turn actually did, appended to its answer.
 * Without it the model sees its own conclusions but not the scripts it read or the edits it made.
 */
function withSteps(m: Msg): string {
  const done = m.role === "assistant" ? (m.tools ?? []).filter((t) => t.status !== "running").slice(-12) : [];
  const steps = done
    .map((t) => `- ${t.label ?? t.name}${t.detail ? `: ${t.detail.slice(0, 160)}` : ""}${t.status === "failed" ? " (failed or outcome unknown)" : ""}`)
    .join("\n");
  const failure = m.errorMessage ?? (m.error ? m.content : "");
  const status = m.role === "assistant" && (m.error || m.stopped)
    ? `\n\n[Turn interrupted${failure ? `: ${failure}` : ""}. Some commands may still have been running; inspect the result before repeating.]`
    : "";
  const response = m.error && !m.errorMessage ? "" : m.content;
  return `${response}${done.length ? `\n\n[Steps this turn]\n${steps}` : ""}${status}`;
}

/** The exact messages sent to the model: visible text plus each turn's step record, plus any image. */
function outgoing(messages: Msg[]) {
  return messages.map((m) => {
    const text = withSteps(m);
    if (m.role === "user" && m.image?.dataUrl) {
      return { role: m.role, content: outgoingContent(text, m.image.dataUrl) };
    }
    return { role: m.role, content: text };
  });
}

/** Rough size of the next request. Code needs about 3.5 characters per token and images cost more. */
function contextTokens(messages: Msg[]): number {
  return Math.ceil(messages.reduce((n, m) => n + (withSteps(m).length + 8) / 3.5 + (m.image?.dataUrl ? 1_500 : 0), 0));
}

function tokenCount(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function prettyBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Saved chats keep the attachment's name, never its base64 payload, which would blow the storage quota. */
function forStorage(messages: Msg[]): Msg[] {
  return messages.map((m) => {
    const tools = m.tools?.slice(-40).map((t) => {
      const stored: ToolRun = { ...t, detail: t.detail?.slice(0, 600) };
      // A viewport capture is a base64 image. Keeping it in localStorage can exceed the quota
      // after only a few tool calls; the detail still carries its file path. A generated asset's
      // path is kept, so the chat reloads its preview from the saved PNG instead of storing bytes.
      delete stored.image;
      return stored;
    });
    return {
      ...m,
      errorMessage: m.errorMessage?.slice(0, 2_000),
      image: m.image ? { name: m.image.name, dataUrl: "" } : undefined,
      tools,
    };
  });
}

function shrinkChat(chat: Chat): Chat {
  return {
    ...chat,
    messages: chat.messages.slice(-40).map((m) => ({
      ...m,
      content: m.content.slice(0, 4_000),
      reasoning: m.reasoning?.slice(0, 2_000),
      errorMessage: m.errorMessage?.slice(0, 800),
      image: m.image ? { name: m.image.name, dataUrl: "" } : undefined,
      tools: m.tools?.slice(-20).map((t) => {
        const stored: ToolRun = { ...t, detail: t.detail?.slice(0, 300) };
        delete stored.image;
        return stored;
      }),
    })),
  };
}

/**
 * localStorage is small and its quota is shared with the rest of the app. A full quota must
 * never throw inside a React state updater: keep the newest transcript, then shed old history.
 */
function persistChats(chats: Chat[]): Chat[] {
  let next = [...chats];
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      localStorage.setItem(CHATS_KEY, JSON.stringify(next));
      return next;
    } catch {
      // Reduce the newest chat, then drop older chats, and try once more.
    }
    next = next.map((chat, index) => index === 0 ? shrinkChat(chat) : chat);
    if (next.length > 1) next = next.slice(0, Math.max(1, Math.floor(next.length / 2)));
    if (attempt >= 3) next = next.slice(0, 1).map((chat) => ({ ...chat, messages: chat.messages.slice(-20) }));
  }
  return next;
}

/** A cloud transcript has no attachment bytes, only the attachment's name. */
function chatFromCloud(chat: CloudChat): Chat {
  return cloudChatToChat(chat);
}

/** Newest transcript wins per chat id; the union keeps every conversation from both PCs. */
function mergeCloudChats(local: Chat[], remote: CloudChat[]): Chat[] {
  const merged = new Map<string, Chat>();
  for (const chat of [...remote.map(chatFromCloud), ...local]) {
    const current = merged.get(chat.id);
    if (!current || chat.updatedAt >= current.updatedAt) merged.set(chat.id, chat);
  }
  return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Short relative time for the chat list. */
function timeAgo(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 604_800) return `${Math.floor(s / 86_400)}d`;
  return new Date(ts).toLocaleDateString();
}
type ShellPrefs = {
  sidebarW: number;
  showSidebar: boolean;
  theme: "dark" | "light";
  themeId: ThemeId;
};
const SHELL_KEY = "sf.shell.v1";

function loadShell(): ShellPrefs {
  const base: ShellPrefs = { sidebarW: 240, showSidebar: true, theme: "dark", themeId: DEFAULT_THEME_ID };
  try {
    const stored = JSON.parse(readStorage(SHELL_KEY) ?? "{}") as Partial<ShellPrefs>;
    const prefersLight = window.matchMedia?.("(prefers-color-scheme: light)").matches ?? false;
    return {
      ...base,
      ...stored,
      theme: stored.theme === "light" || stored.theme === "dark" ? stored.theme : prefersLight ? "light" : "dark",
      themeId: isThemeId(stored.themeId) ? stored.themeId : DEFAULT_THEME_ID,
    };
  } catch {
    return base;
  }
}
// Models whose image input has been verified against the provider. Empty until verified.

export function App() {
  // Standard Ctrl+Z/Y for every plain text field. The composer keeps its own per-chat history.
  useEffect(() => installTextUndo(), []);
  const [mode, setMode] = useState<Mode>("Build");
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  // Stop pauses the queue instead of firing the next message at a user who asked for quiet.
  const [queuePaused, setQueuePaused] = useState(false);
  // Text that arrived but has not been drawn yet; Stop uses this to show every received word.
  const flushPendingText = useRef<() => void>(() => {});
  // Stream text received but not painted into state yet. Persistence merges it into the last
  // assistant turn, so a chat switch cannot drop the final words of a streaming reply.
  const pendingStream = useRef({ text: "", reasoning: "" });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>(() => initialChats.find((c) => c.id === initialActiveChat)?.messages ?? []);
  const session = useChatSession(initialActiveChat ?? "__new__");
  const {
    input,
    pendingImage,
    editAt,
    editAcknowledged,
    missionRestore,
    editBackup,
    setInput,
    undoInput,
    redoInput,
    setPendingImage,
    acknowledgeEdit,
    startEdit: startSessionEdit,
    cancelEdit: cancelSessionEdit,
    clearEdit,
    rememberDraft,
    switchDraft,
    loadMission,
    restoreKeptDraft,
    pushRestore,
    clearRestore,
    finishSend,
    forgetDraft,
  } = session;
  const chatCopy = useCopyFeedback(() => transcriptText(messages));
  const [composerNotice, setComposerNotice] = useState("");
  const [chatDragActive, setChatDragActive] = useState(false);
  const threadRef = useRef<HTMLDivElement>(null);
  const {
    open: findOpen,
    query: findQuery,
    position: findPosition,
    matches: findMatches,
    current: findCurrent,
    inputRef: findInputRef,
    openFind,
    closeFind,
    changeQuery: changeFindQuery,
    step: stepFind,
  } = useChatFind(messages, threadRef);
  const findCurrentIndex = findCurrent?.index;
  const findMatchFor = (index: number) => findMatches.find((match) => match.index === index);
  const [streaming, setStreaming] = useState(false);
  const [workNote, setWorkNote] = useState("");
  // Writes and code execution pause here until the user answers in the window.
  const [approvals, setApprovals] = useState<Approval[]>([]);
  // Questions the AI asked mid-task; answering resumes the paused tool call.
  const [questions, setQuestions] = useState<AskQuestion[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  // Image input follows the provider's answer for the selected model, computed in the main process.
  const imageInput = settings?.imageInput === true;
  // An image can outlive a switch to a model without image input; block the send with a reason.
  const imageBlocked = !!pendingImage && !imageInput;
  useEffect(() => {
    if (!imageBlocked) return;
    setComposerNotice(IMAGE_MODEL_NOTICE);
  }, [imageBlocked, settings?.model]);
  const [view, setView] = useState<"chat" | "models" | "skills" | "generator" | "training" | "donations" | "leaderboards" | "account" | "settings">("chat");
  const [accountStatus, setAccountStatus] = useState<SaveStatus | null>(null);
  const [awardTick, setAwardTick] = useState(0);
  const [signInSignal, setSignInSignal] = useState(0);
  const [contributionSignal, setContributionSignal] = useState(0);
  const [updateSignal, setUpdateSignal] = useState(0);

  // The Downloads popup page sends studioforge-admin:// links; the main process forwards them here.
  useEffect(() => {
    return window.sf.admin.onCommand((command) => {
      if (command.action === "show") {
        if (command.popup === "signin") {
          setView("account");
          setSignInSignal((value) => value + 1);
        } else if (command.popup === "contribution") {
          setView("chat");
          setContributionSignal((value) => value + 1);
        } else {
          setUpdateSignal((value) => value + 1);
        }
        return;
      }
      void window.sf.settings.setPopup({ name: command.popup, enabled: command.enabled })
        .then((result) => {
          if (!result.ok) return;
          window.dispatchEvent(new CustomEvent("sf:popup-flags", {
            detail: { name: command.popup, enabled: command.enabled },
          }));
        })
        .catch(() => undefined);
    });
  }, []);
  const [modelDescription, setModelDescription] = useState("");
  const [meshReferences, setMeshReferences] = useState<MeshReference[]>([]);
  // A normal image is a single reference. Multi-view is deliberately opt-in: opening the
  // generator must not move an uploaded Back image into the Front slot or show four empty views.
  const [meshMultiView, setMeshMultiView] = useState(false);
  const [meshDragActive, setMeshDragActive] = useState(false);
  // Texture is on unless the user deliberately turned it off. Keep that choice across launches;
  // a transient session-only switch would silently turn textures back on after a restart.
  const [meshTexture, setMeshTexture] = useState(() => {
    try {
      return localStorage.getItem("studioforge.mesh.texture") !== "off";
    } catch {
      return true;
    }
  });
  const toggleMeshTexture = () => {
    setMeshTexture((value) => {
      const next = !value;
      try {
        localStorage.setItem("studioforge.mesh.texture", next ? "on" : "off");
      } catch {
        // A locked-down renderer can refuse storage; the switch still works for this session.
      }
      return next;
    });
  };
  // A reference is the user's own material. Turning it into a build without the texture pass
  // was the fastest way to get a grey mesh, so accepting an image restores texturing explicitly.
  const enableMeshTexture = () => {
    setMeshTexture(true);
    try {
      localStorage.setItem("studioforge.mesh.texture", "on");
    } catch {
      // The texture is still on for this session.
    }
  };
  // Texture controls are stored per machine: resolution affects bake time enough that a user
  // who chose 1024 on a laptop should not silently be handed 2048 on the next launch.
  const [textureSettings, setTextureSettings] = useState<TextureSettings>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("studioforge.mesh.textureSettings") ?? "null");
      return {
        resolution: [512, 1024, 2048, 4096].includes(saved?.resolution) ? saved.resolution : DEFAULT_TEXTURE_SETTINGS.resolution,
        quality: saved?.quality === "standard" || saved?.quality === "high" || saved?.quality === "ultra" ? saved.quality : DEFAULT_TEXTURE_SETTINGS.quality,
        materialDetail: typeof saved?.materialDetail === "number" ? saved.materialDetail : DEFAULT_TEXTURE_SETTINGS.materialDetail,
        roughness: typeof saved?.roughness === "number" ? saved.roughness : DEFAULT_TEXTURE_SETTINGS.roughness,
        realism: typeof saved?.realism === "number" ? saved.realism : DEFAULT_TEXTURE_SETTINGS.realism,
        variation: typeof saved?.variation === "number" ? saved.variation : DEFAULT_TEXTURE_SETTINGS.variation,
      };
    } catch {
      return { ...DEFAULT_TEXTURE_SETTINGS };
    }
  });
  // Auto is the default: the prompt and the chosen build detail decide the texture pass. A manual
  // choice is remembered separately, so returning to Auto never loses a custom setup.
  const [textureAuto, setTextureAuto] = useState(() => {
    try {
      return localStorage.getItem("studioforge.mesh.textureAuto") !== "off";
    } catch {
      return true;
    }
  });
  const [pickingMeshReference, setPickingMeshReference] = useState(false);
  const visibleMeshViews: MeshView[] = meshMultiView ? [...MESH_VIEWS] : ["front"];
  // In single-view mode the extra images stay available when the switch is turned back on, but
  // they are not sent to the builder. The first front image is the single-image authority.
  const activeMeshReferences = meshMultiView
    ? meshReferences
    : meshReferences.filter((ref) => ref.view === "front");
  const meshReference = activeMeshReferences.find((ref) => ref.view === "front") ?? activeMeshReferences[0] ?? null;
  const meshReferenceSignature = `${meshMultiView ? "multi" : "single"}:${activeMeshReferences.map((ref) => `${ref.id}:${ref.view}`).join(",")}`;
  // Balanced is the fallback until the main process reports this machine's profile. Auto is
  // the default so a fast PC is not held to a laptop's detail and a nearly full disk is not
  // handed a 4K bake that would fail at the final write.
  const [modelDetail, setModelDetail] = useState<ModelDetail>("Balanced");
  const [modelDetailAuto, setModelDetailAuto] = useState(true);
  const [meshProfile, setMeshProfile] = useState<MeshProfile | null>(null);
  useEffect(() => {
    let alive = true;
    // Re-read when the generator opens: free disk space can change during a session.
    const request = sf.mesh.capabilities?.();
    if (request) {
      void request
        .then((profile) => {
          if (alive) setMeshProfile(profile);
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [view]);
  const effectiveModelDetail: ModelDetail = modelDetailAuto && meshProfile
    ? meshProfile.detail
    : modelDetail;
  const [meshStyle, setMeshStyle] = useState<"smooth" | "block">("smooth");
  // The generator always runs the StudioForge model trained on this PC. There is no downloaded
  // model catalogue: the prompt and the locally trained model decide every build.
  const meshEngine: MeshEngine = "offline";
  const [trainedInfo, setTrainedInfo] = useState<{ installed: boolean; steps: number; source: string; summary: string } | null>(null);
  const [generatorError, setGeneratorError] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const [shell, setShell] = useState<ShellPrefs>(loadShell);
  const [ownedThemes, setOwnedThemes] = useState<ThemeId[]>(loadOwnedThemes);
  const [streak, setStreak] = useState<StreakState>(loadStreak);
  const [showStreak, setShowStreak] = useState(false);
  const [streakUnlocks, setStreakUnlocks] = useState<ThemeId[]>([]);
  const ownedThemesRef = useRef(ownedThemes);
  // Owner access is an overlay, never written into the normal ownership record or cloud save,
  // so signing out immediately restores the account's real unlocks.
  const effectiveOwnedThemes = accountStatus?.owner === true ? ALL_THEME_IDS : ownedThemes;
  const [showShortcuts, setShowShortcuts] = useState(false);
  const { sidebarW, showSidebar, theme, themeId } = shell;
  const patchShell = (patch: Partial<ShellPrefs>) => setShell((s) => ({ ...s, ...patch }));
  const toggleTheme = () => patchShell({ theme: theme === "dark" ? "light" : "dark" });
  const setTheme = (nextThemeId: ThemeId) => {
    if (!effectiveOwnedThemes.includes(nextThemeId)) return;
    patchShell({ themeId: nextThemeId });
  };
  // Redeemable presets claim once and apply immediately. Aurora additionally needs an account,
  // which the gallery only offers while signed in.
  const redeemTheme = (nextThemeId: ThemeId) => {
    const source = themeById(nextThemeId).acquisition.source;
    if (source !== "redeemable" && source !== "account") return;
    setOwnedThemes((current) => current.includes(nextThemeId) ? current : [...current, nextThemeId]);
    patchShell({ themeId: nextThemeId });
  };
  const setThemeAppearance = (appearance: "dark" | "light") => patchShell({ theme: appearance });
  /** A verified sponsor code adds every tier it covers and selects the highest new preset. */
  const unlockSponsorThemes = (total: number) => {
    const ids = sponsorThemeIdsForTotal(total);
    if (ids.length === 0) return;
    setOwnedThemes((current) => [...new Set([...current, ...ids])]);
    const top = topSponsorThemeForTotal(total);
    if (top) setTheme(top);
  };

  // Each leaderboard has one monthly preset. The boards are read once, after a month closes, and
  // the top three then unlock that board's preset for good; holding a top-three rank mid-month
  // earns nothing yet. The check runs at sign-in, on focus, on a donation or profile change, and
  // every fifteen minutes, so a close while the app stays open is picked up promptly.
  const awardCheck = useRef(false);
  const accountSignedIn = accountStatus?.signedIn === true;
  const accountEmail = accountStatus?.email ?? "";
  const refreshAccount = () => {
    sf.save.status().then(setAccountStatus).catch(() => undefined);
  };
  useEffect(() => {
    const tick = () => {
      setAwardTick((value) => value + 1);
      void refreshAccount();
    };
    tick();
    window.addEventListener("focus", tick);
    window.addEventListener(LEADERBOARD_CHANGED, tick);
    // Also catches a month closing while the app stays open.
    const timer = window.setInterval(tick, 15 * 60_000);
    return () => {
      window.removeEventListener("focus", tick);
      window.removeEventListener(LEADERBOARD_CHANGED, tick);
      window.clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    // Awards already recorded stay owned even after signing out or losing local storage.
    const awards = loadLeaderboardAwards().filter((award) => isThemeId(award.themeId));
    if (awards.length > 0) {
      setOwnedThemes((current) => {
        const missing = awards.map((award) => award.themeId).filter((id) => !current.includes(id));
        return missing.length > 0 ? [...current, ...missing] : current;
      });
    }
    if (!accountSignedIn || awardCheck.current) return;
    awardCheck.current = true;
    void (async () => {
      try {
        // Only the first check after a month ends can award. A PC that has never recorded a month
        // starts the clock here instead, so a rank held today is never read as a finished month.
        const close = pendingAwardMonth();
        if (!close) return;
        if (close.baseline) {
          recordAwardMonth(close.month);
          return;
        }
        // Donations made before this build have a saved total but no status file yet. Wait for the
        // file so the boards below are never read before the profile name is in it.
        const savedTotal = loadSponsorTotal();
        if (savedTotal > 0) await syncDonationStatus(savedTotal);
        const [donations, contributions] = await Promise.all([
          sf.leaderboard.donations(),
          sf.leaderboard.get(),
        ]);
        const donationRank = [...donations.entries]
          .sort((a, b) => b.total - a.total)
          .findIndex((entry) => entry.me);
        const trainingRank = [...contributions.entries]
          .sort((a, b) => b.steps - a.steps)
          .findIndex((entry) => entry.me);
        const earned: ThemeId[] = [];
        if (donationRank >= 0 && donationRank < 3 && !awardForCategory("donations")) {
          saveLeaderboardAward({ category: "donations", themeId: DONATION_LEADERBOARD_THEME_ID, at: Date.now() });
          earned.push(DONATION_LEADERBOARD_THEME_ID);
        }
        if (trainingRank >= 0 && trainingRank < 3 && !awardForCategory("training")) {
          saveLeaderboardAward({ category: "training", themeId: TRAINING_LEADERBOARD_THEME_ID, at: Date.now() });
          earned.push(TRAINING_LEADERBOARD_THEME_ID);
        }
        // Record the close only after both boards were read, so a board that could not be reached
        // leaves the month open for the next check instead of costing the award.
        recordAwardMonth(close.month);
        if (earned.length > 0) {
          setOwnedThemes((current) => [...new Set([...current, ...earned])]);
          setShell((current) => ({ ...current, themeId: earned[0] }));
        }
      } catch {
        // An unreachable board leaves the month open; the next check retries it.
      } finally {
        awardCheck.current = false;
      }
    })();
  }, [accountSignedIn, accountEmail, awardTick]);

  // A visit is recorded on launch, on focus after an overnight pause, and once a minute while the
  // app stays open. Crossing a milestone adds its preset permanently, the same way an earned
  // leaderboard preset does. The streak itself stays local to this PC.
  useEffect(() => {
    const sync = () => {
      const update = recordStreakVisit();
      setStreak((current) => (
        current.current === update.state.current
        && current.best === update.state.best
        && current.lastDay === update.state.lastDay
          ? current
          : update.state
      ));
      const earned = streakThemeIdsForDays(update.state.current);
      if (earned.length === 0) return;
      const missing = earned.filter((id) => !ownedThemesRef.current.includes(id));
      if (missing.length === 0) return;
      setOwnedThemes((current) => [...new Set([...current, ...missing])]);
      setStreakUnlocks((shown) => [...new Set([...shown, ...missing])]);
    };
    sync();
    const onFocus = () => sync();
    const onVisibility = () => { if (document.visibilityState === "visible") sync(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(sync, 60_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
    };
  }, []);

  // Remember panel sizes, visibility and theme between launches.
  useEffect(() => {
    writeStorage(SHELL_KEY, JSON.stringify(shell));
  }, [shell]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.themeId = themeId;
    document.documentElement.dataset.themeFamily = themeById(themeId).family;
  }, [theme, themeId]);

  // Local ownership is additive: included presets always stay owned, and an earned preset is
  // written once so turning training off later cannot take it away again.
  useEffect(() => {
    ownedThemesRef.current = ownedThemes;
    saveOwnedThemes(ownedThemes);
  }, [ownedThemes]);

  useEffect(() => {
    // Wait for the account status before judging a preset: the owner overlay arrives with it.
    if (!accountStatus || effectiveOwnedThemes.includes(themeId)) return;
    setShell((current) => ({ ...current, themeId: DEFAULT_THEME_ID }));
  }, [accountStatus, effectiveOwnedThemes, themeId]);

  useEffect(() => {
    let live = true;
    const check = async () => {
      if (ownedThemesRef.current.includes(CLASSIC_GOLD_THEME_ID)) return;
      try {
        const status = await sf.contribute.status();
        if (!live || !contributionUnlocksTheme(status)) return;
        setOwnedThemes((current) => current.includes(CLASSIC_GOLD_THEME_ID) ? current : [...current, CLASSIC_GOLD_THEME_ID]);
      } catch {
        // Training status is optional; the gallery simply stays locked when it cannot be read.
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 30_000);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // The generator runs the weights installed on this PC. Poll while it is open so a fresh
  // trainer export is shown as soon as the main process adopts it, not on the next launch.
  useEffect(() => {
    if (view !== "generator") return;
    let live = true;
    		const refreshTrained = () => {
      void sf.trained.status().then((status) => {
        if (!live) return;
        setTrainedInfo({ installed: status.installed, steps: status.steps, source: status.source, summary: status.summary });
      }).catch(() => { if (live) setTrainedInfo(null); });
    };
    refreshTrained();
    const timer = window.setInterval(refreshTrained, 5_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [view]);

  // Window width decides whether the chat sidebar fits. The saved preference is kept, so
  // widening the window brings the sidebar back instead of forgetting the layout.
  const [winW, setWinW] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [studioInfo, setStudioInfo] = useState<StudioInfo>({ status: "idle" });
  const [studioWindows, setStudioWindows] = useState<StudioWindow[]>([]);
  const [studioActiveId, setStudioActiveId] = useState<string | null>(null);
  const [showStudio, setShowStudio] = useState(false);
  const studioOk = studioInfo.status === "connected";
  const openStudioPanel = useCallback(() => setShowStudio(true), []);
  const [skipOnboarding, setSkipOnboarding] = useState(() => readSession("sf.skipOnboarding") === "1");
  const reqId = useRef<string | null>(null);
  const [chats, setChats] = useState<Chat[]>(initialChats);
  const [activeChat, setActiveChat] = useState<string | null>(initialActiveChat);
  const [pinnedChats, setPinnedChats] = useState<string[]>(initialPinnedChats);
  // Every finished pair becomes a local lesson for Forge V1.0, whichever model wrote the reply.
  // The settled chat list also carries cloud chats and chats from another PC, not only the
  // conversation on screen. A turn key and a short wait stop a streaming reply from sending the
  // same turn again; the main process also skips a lesson it already has.
  const learnedTurnsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const turns: Array<{ user: string; assistant: string }> = [];
      const keys: string[] = [];
      // Oldest first. Every completed turn is sent; the teacher has no fixed lesson limit.
      for (const chat of [...chats].sort((a, b) => a.updatedAt - b.updatedAt)) {
        for (let index = 0; index < chat.messages.length - 1; index += 1) {
          const question = chat.messages[index];
          const answer = chat.messages[index + 1];
          if (
            question.role === "user"
            && answer.role === "assistant"
            // A reply still streaming has no end time. Old paused saves are still learned once
            // no request is open, so a legacy chat without an end time is not lost.
            && (answer.endedAt !== undefined || reqId.current === null)
            && answer.error !== true
            && answer.stopped !== true
            && answer.content.trim()
          ) {
            // The key covers the chat and both texts. A new turn or an edited answer is sent once;
            // old turns are not copied through the bridge again while the teacher grows.
            const key = `${chat.id}\u0000${index}\u0000${question.content}\u0000${answer.content}`;
            if (!learnedTurnsRef.current.has(key)) {
              turns.push({ user: question.content, assistant: answer.content });
              keys.push(key);
            }
          }
        }
      }
      if (turns.length > 0) {
        for (const key of keys) learnedTurnsRef.current.add(key);
        void window.sf.forge.learnChats(turns).catch(() => {
          for (const key of keys) learnedTurnsRef.current.delete(key);
        });
      }
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [chats]);
  // The shell and the save dialog need the latest list without re-subscribing on every token.
  const chatsRef = useRef(chats);
  const pinnedRef = useRef(pinnedChats);
  const activeChatRef = useRef(activeChat);
  const editAtRef = useRef(editAt);
  const deletedChatsRef = useRef<CloudTombstone[]>(initialTombstones);
  const shellRef = useRef(shell);
  const cloudReady = useRef(false);
  const cloudShellDone = useRef(false);
  const lastPullAt = useRef(0);
  useEffect(() => { chatsRef.current = chats; }, [chats]);
  useEffect(() => { pinnedRef.current = pinnedChats; }, [pinnedChats]);
  useEffect(() => { activeChatRef.current = activeChat; }, [activeChat]);
  useEffect(() => { editAtRef.current = editAt; }, [editAt]);
  useEffect(() => { shellRef.current = shell; }, [shell]);
  useEffect(() => {
    // During an edit the backup is the real draft; a loaded mission keeps both its prompt and the
    // draft it replaced in the same snapshot, so neither has to shadow the other.
    if (editAt !== null) return;
    rememberDraft();
    // rememberDraft is a stable dispatch wrapper; including it would re-save on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, pendingImage, editAt, missionRestore]);
  useEffect(() => {
    writeStorage(ACTIVE_CHAT_KEY, activeChat);
    // A validation note belongs to the chat where it was raised, not the next one.
    setComposerNotice("");
  }, [activeChat]);
  // Drives the live "Working for …" timer while a reply streams.
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!streaming) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [streaming]);

  // Grow the composer with its content, up to a readable height. Re-run on resize: the
  // placeholder wraps differently at other widths and would otherwise leave a scrollbar.
  useEffect(() => {
    const fit = () => {
      const el = taRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [input]);

  /** Pins are small, so publish them synchronously; the cloud sync sends the same ordered list. */
  const publishPins = (next: string[]) => {
    const clean = [...new Set(next)];
    pinnedRef.current = clean;
    setPinnedChats(clean);
    writeStorage(PINNED_CHATS_KEY, clean.length > 0 ? JSON.stringify(clean) : null);
  };

  const togglePin = (id: string) => {
    const current = pinnedRef.current;
    publishPins(current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  };

  /**
   * Write the open conversation immediately. The debounce below is good while typing, but a chat
   * switch or a new chat would otherwise cancel the pending write and lose a just-sent message.
   */
  const persistActiveChat = () => {
    if (!activeChat || messages.length === 0) return;
    // Text still in the stream buffer has not reached React state. Merge it before saving so a
    // chat switch or a quick New chat cannot drop the last words of a streaming reply.
    const source = withPendingText(messages, pendingStream.current);
    const stored = forStorage(source);
    const existing = chatsRef.current.find((chat) => chat.id === activeChat);
    // A title the user typed in is not an auto-title; keep it when the next message arrives.
    const derived = chatTitleFromMessages(source, "New chat");
    const title = existing && !isAutoChatTitle(existing.title, existing.messages) ? existing.title : derived;
    const last = source[source.length - 1];
    const updatedAt = last.endedAt ?? last.startedAt ?? Date.now();
    setChats((prev) => {
      const next = [
        { id: activeChat, title, updatedAt, messages: stored },
        ...prev.filter((c) => c.id !== activeChat),
      ].sort((a, b) => b.updatedAt - a.updatedAt);
      return persistChats(next);
    });
  };

  // Persist shortly after the conversation settles: streaming would otherwise rewrite storage on every token.
  useEffect(() => {
    if (!activeChat || messages.length === 0) return;
    const t = window.setTimeout(persistActiveChat, 300);
    return () => window.clearTimeout(t);
    // The current closure already carries this render's messages and active chat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, activeChat]);

  /** Apply the decrypted cloud save: merge transcripts, and only adopt preferences on a new PC. */
  const applyCloudPayload = (payload: CloudPayload) => {
    // Deletions are applied before the transcript merge, so a stale cloud row can never win.
    const nextTombstones = mergeTombstones(deletedChatsRef.current, payload.deletedChats ?? []);
    if (tombstoneSignature(nextTombstones) !== tombstoneSignature(deletedChatsRef.current)) {
      deletedChatsRef.current = persistTombstones(nextTombstones);
    }
    const deletedIds = new Set(deletedChatsRef.current.map((entry) => entry.id));
    const localChats = chatsRef.current;
    // Check a fresh PC before the merge replaces the list; a first cloud pull may bring chats.
    const freshPc = localChats.length === 0;
    const local = localChats.filter((chat) => !deletedIds.has(chat.id));
    const remote = payload.chats.filter((chat) => !deletedIds.has(chat.id));
    const merged = mergeCloudChats(local, remote);
    const liveIds = new Set(merged.map((chat) => chat.id));
    const nextPins = (payload.pinnedChats ?? pinnedRef.current).filter((id) => liveIds.has(id));
    if (nextPins.length !== pinnedRef.current.length || nextPins.some((id, index) => id !== pinnedRef.current[index])) {
      publishPins(nextPins);
    }
    const signature = (list: Chat[]) => list.map((chat) => `${chat.id}:${chat.updatedAt}`).join("|");
    if (signature(merged) !== signature(chatsRef.current)) {
      // Keep the ref current for the push that follows a sign-in sync; React updates it only after a render.
      chatsRef.current = merged;
      setChats(merged);
      persistChats(merged);
      const plan = planCloudAdoption({
        localChats,
        mergedChats: merged,
        currentActive: activeChatRef.current,
        requestRunning: !!reqId.current,
        editing: editAtRef.current !== null,
      });

      if (plan.activeDeleted) {
        // The open conversation was deleted on another PC. Invalidate its request before a late
        // event can land in the replacement thread, and clear every sign that it is still working.
        const requestId = reqId.current;
        reqId.current = null;
        flushPendingText.current();
        pendingStream.current = { text: "", reasoning: "" };
        if (requestId) void sf.chat.stop(requestId).catch(() => {});
        setStreaming(false);
        setApprovals([]);
        setQuestions([]);
        setWorkNote("");
        setQueue([]);
        setQueuePaused(false);
      }

      if (plan.switchConversation) {
        // The draft belongs to the chat it was typed in; a cloud switch must not drop it.
        if (!plan.activeDeleted) rememberDraft();
        clearEdit();
        closeFind();
        switchDraft(plan.nextActive ?? "__new__");
      }
      activeChatRef.current = plan.nextActive;
      setActiveChat(plan.nextActive);
      // Loading the thread here is what makes a fresh PC show the cloud transcript. A running
      // turn keeps its live messages instead of being replaced by a persisted copy.
      if (plan.adoptMessages) {
        const nextMessages = plan.nextActive
          ? merged.find((chat) => chat.id === plan.nextActive)?.messages ?? []
          : [];
        setMessages(nextMessages);
      }
    }
    // A PC with no local history is a fresh install: adopt the saved shell and the settings subset once.
    if (freshPc && !cloudShellDone.current) {
      cloudShellDone.current = true;
      const saved = payload.shell;
      if (saved) {
        patchShell({
          ...(saved.themeId && isThemeId(saved.themeId) ? { themeId: saved.themeId } : {}),
          ...(saved.theme === "dark" || saved.theme === "light" ? { theme: saved.theme } : {}),
          ...(typeof saved.showSidebar === "boolean" ? { showSidebar: saved.showSidebar } : {}),
          ...(typeof saved.sidebarW === "number" ? { sidebarW: saved.sidebarW } : {}),
        });
      }
      if (payload.themes) setOwnedThemes(payload.themes.filter(isThemeId));
      void sf.save.restoreSettings();
    }
  };

  const pushNow = async () => {
    if (!cloudReady.current) return;
    try {
      const result = await sf.save.push({
        chats: chatsRef.current,
        themes: ownedThemesRef.current,
        shell: shellRef.current,
        deletedChats: deletedChatsRef.current,
        pinnedChats: pinnedRef.current,
      });
      if (result.ok && result.payload) applyCloudPayload(result.payload);
      reportSave({
        ok: result.ok,
        message: result.message,
        savedAt: result.savedAt ?? null,
        merged: result.merged,
      });
    } catch (error) {
      reportSave({ ok: false, message: error instanceof Error ? error.message : "The save could not be uploaded." });
    }
  };

  const syncNow = async (pushAfter: boolean) => {
    try {
      const status = await sf.save.status();
      if (!status.signedIn) return;
      cloudReady.current = true;
      lastPullAt.current = Date.now();
      const pulled = await sf.save.pull(chatsRef.current.map((chat) => ({ id: chat.id, updatedAt: chat.updatedAt })));
      if (pulled.ok && pulled.payload) applyCloudPayload(pulled.payload);
      if (pushAfter) {
        // Let the renderer and settings restore settle so this PC does not push stale shell defaults.
        await new Promise((resolve) => setTimeout(resolve, 250));
        await pushNow();
      }
    } catch (error) {
      // A failed sync leaves the local save untouched; the next focus retries.
      reportSave({
        ok: false,
        message: error instanceof Error ? error.message : "The save could not be reached.",
      });
    }
  };

  // Pull once at launch. The account card and the save dialog drive later sign-ins.
  useEffect(() => {
    void syncNow(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onFocus = () => {
      if (!cloudReady.current || Date.now() - lastPullAt.current < 90_000) return;
      void syncNow(false);
    };
    const onRequest = () => {
      if (cloudReady.current) void pushNow();
      else void syncNow(true);
    };
    const onSync = () => void syncNow(true);
    window.addEventListener("focus", onFocus);
    window.addEventListener(SAVE_REQUEST, onRequest);
    window.addEventListener(SAVE_SYNC, onSync);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(SAVE_REQUEST, onRequest);
      window.removeEventListener(SAVE_SYNC, onSync);
    };
    // Ref-based handlers deliberately do not re-subscribe as chats change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Chats, theme and layout changes are uploaded a few seconds after they settle, never mid-token.
  useEffect(() => {
    if (streaming) return;
    const timer = window.setTimeout(() => { void pushNow(); }, 7000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chats, shell, ownedThemes, streaming, pinnedChats]);
  const composerRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [chatQuery, setChatQuery] = useState("");
  const [chatSearchCursor, setChatSearchCursor] = useState(0);
  const chatSearchRef = useRef<HTMLInputElement>(null);
  const chatRowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [renamingChat, setRenamingChat] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renameCancelled = useRef(false);
  const branchAction = useRef<(index: number) => void>(() => {});
  // Stable for the memoized transcript: the latest branch implementation is reached through a ref.
  const branchAt = useRef((index: number) => branchAction.current(index)).current;

  // Escape closes find even after focus leaves the find bar for the transcript or a tool step.
  useEffect(() => {
    if (!findOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      closeFind();
      taRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [findOpen, closeFind]);

  const reload = () => sf.settings.get()
    .then((v) => {
      const next = v as Settings;
      setSettings(next);
      setComposerNotice("");
      setSettingsError(null);
    })
    .catch((err: unknown) => {
      setSettingsError(modelIpcMessage(err, "The active model could not be loaded."));
      throw err;
    });

  useEffect(() => {
    void reload().catch(() => undefined);
    const apply = (raw: unknown) => {
      const s = raw as {
        status: string;
        stage?: string;
        step?: string;
        message?: string;
        hint?: string;
        instances?: StudioWindow[];
        activeId?: string | null;
      };
      const list = Array.isArray(s.instances) ? s.instances : [];
      const active = list.find((i) => i.id === s.activeId) ?? list[0];
      setStudioWindows(list);
      setStudioActiveId(s.activeId ?? active?.id ?? null);
      setStudioInfo({
        status: s.status,
        stage: s.stage,
        step: s.step,
        message: s.message,
        hint: s.hint,
        count: list.length,
        name: active?.name,
      });
    };
    void sf.studio.state().then(apply);
    return sf.studio.onState(apply);
  }, []);

  useEffect(() => {
    // Tokens arrive hundreds of times a second. Appending each one re-renders the whole thread, which
    // is what makes a reply stutter and the scroll jump, so text is collected and applied once per
    // animation frame instead.
    // Tokens arrive in bursts that are sometimes far larger than a person can read, so received
    // text waits in a buffer and is revealed at a steady pace. The pace grows with the backlog:
    // a large burst drains in a fraction of a second, a trickle still types smoothly, and the
    // caret never freezes with a whole paragraph queued behind it.
    let textBuffer = "";
    let thoughtBuffer = "";
    let frame: number | null = null;
    const paint = (everything: boolean) => {
      frame = null;
      const budget = everything ? textBuffer.length : Math.min(150, Math.max(6, Math.ceil(textBuffer.length / 20)));
      const text = textBuffer.slice(0, budget);
      textBuffer = textBuffer.slice(budget);
      const thought = thoughtBuffer;
      thoughtBuffer = "";
      if (text || thought) {
        setMessages((all) => {
          const copy = [...all];
          const last = copy[copy.length - 1];
          if (!last || last.role !== "assistant") return all;
          copy[copy.length - 1] = {
            ...last,
            content: text ? last.content + text : last.content,
            reasoning: thought ? (last.reasoning ?? "") + thought : last.reasoning,
          };
          return copy;
        });
      }
      // What is still buffered has not been applied to state; persistence may have to merge it.
      pendingStream.current = { text: textBuffer, reasoning: thoughtBuffer };
      // Whatever is still queued gets its own frame, so the text keeps moving without new tokens.
      if (textBuffer) schedule();
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(() => paint(false));
    };
    // Anything that is not text (a tool, an approval, the end) must land after the text before it.
    const flushNow = () => {
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        paint(true);
      }
    };
    flushPendingText.current = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      paint(true);
    };
    const off = sf.chat.onEvent((raw) => {
      const e = raw as {
        requestId: string;
        type: string;
        text?: string;
        message?: string;
        code?: string;
        retrySeconds?: number;
        id?: string;
        name?: string;
        label?: string;
        status?: string;
        detail?: string;
        at?: number;
        usage?: Usage;
        approvalId?: string;
        tool?: string;
        summary?: string;
        questionId?: string;
        question?: string;
        options?: string[];
        /** A viewport capture or generated asset the tool returned. */
        image?: string;
        /** Where a generated image asset was saved, so the chat can show it again later. */
        imagePath?: string;
        imageKind?: string;
        /** A generated WAV the step log can preview locally. */
        audioPath?: string;
        audioKind?: string;
        audioDuration?: number;
      };
      if (e.requestId !== reqId.current) return;
      // A replaced reply (retract or discard) clears its queued answer text first, so the old
      // text never flashes on screen before the replacement.
      if (e.type !== "delta" && e.type !== "reasoning" && e.type !== "retract" && e.type !== "discard") flushNow();
      const patchLast = (patch: (m: Msg) => Msg) =>
        setMessages((all) => {
          const copy = [...all];
          const last = copy[copy.length - 1];
          // A late event from a stopped turn must not invent an assistant message in a new chat.
          if (!last || last.role !== "assistant") return all;
          copy[copy.length - 1] = { ...patch(last), role: "assistant" };
          return copy;
        });
      if (e.type === "delta" && e.text) {
        textBuffer += e.text;
        pendingStream.current.text += e.text;
        schedule();
      } else if (e.type === "retract") {
        // The model wrote a tool call as text; it is being run for real, so drop the raw copy.
        // Drop queued answer text too, so a replaced reply never flashes on screen.
        textBuffer = "";
        pendingStream.current.text = "";
        patchLast((m) => ({ ...m, content: "" }));
      } else if (e.type === "discard") {
        // A rejected model's whole stream must go: visible text, buffered text and hidden reasoning.
        textBuffer = "";
        thoughtBuffer = "";
        pendingStream.current = { text: "", reasoning: "" };
        patchLast((m) => ({ ...m, content: "", reasoning: "" }));
      } else if (e.type === "reasoning" && e.text) {
        thoughtBuffer += e.text;
        pendingStream.current.reasoning += e.text;
        schedule();
      } else if (e.type === "status" && e.message) {
        setWorkNote(e.message);
      } else if (e.type === "tool" && e.name) {
        setWorkNote("");
        const name = e.name;
        const status: "running" | "ok" | "failed" = e.status === "loaded" ? "ok" : e.status === "failed" ? "failed" : "running";
        const at = e.at ?? Date.now();
        patchLast((m) => {
          const tools = m.tools ?? [];
          // Runs are keyed by the model's call id: the same skill can be loaded more than once.
          const id = e.id ?? `${name}-${tools.length}`;
          const known = tools.some((t) => t.id === id);
          return {
            ...m,
            tools: known
              ? tools.map((t) =>
                  t.id === id                      ? {
                        ...t,
                        status,
                        label: e.label ?? t.label,
                        detail: e.detail ?? t.detail,
                        image: e.image ?? t.image,
                        imagePath: e.imagePath ?? t.imagePath,
                        imageKind: e.imageKind ?? t.imageKind,
                        audioPath: e.audioPath ?? t.audioPath,
                        audioKind: e.audioKind ?? t.audioKind,
                        audioDuration: e.audioDuration ?? t.audioDuration,
                        startedAt: t.startedAt ?? (status === "running" ? at : undefined),
                        endedAt: status === "running" ? undefined : at,
                      }
                    : t,
                )
              : [
                  ...tools,
                  {
                    id,
                    name,
                    label: e.label,
                    status,
                    detail: e.detail,
                    image: e.image,
                    imagePath: e.imagePath,
                    imageKind: e.imageKind,
                    audioPath: e.audioPath,
                    audioKind: e.audioKind,
                    audioDuration: e.audioDuration,
                    startedAt: status === "running" ? at : undefined,
                    endedAt: status === "running" ? undefined : at,
                  },
                ],
          };
        });
      } else if (e.type === "approval" && e.approvalId) {
        const approvalId = e.approvalId;
        setApprovals((prev) =>
          prev.some((a) => a.approvalId === approvalId)
            ? prev
            : [...prev, { approvalId, tool: e.tool ?? "tool", label: e.label ?? "Needs approval", summary: e.summary ?? "" }],
        );
      } else if (e.type === "question" && e.questionId && e.question) {
        const q: AskQuestion = { questionId: e.questionId, question: e.question, options: e.options ?? [] };
        setQuestions((prev) => (prev.some((x) => x.questionId === q.questionId) ? prev : [...prev, q]));
      } else if (e.type === "usage" && e.usage) {
        const usage = e.usage;
        patchLast((m) => ({ ...m, usage }));
      } else if (e.type === "notice" && e.message) {
        // A fallback is part of the turn's history, not a transient status that disappears.
        setWorkNote(e.message);
        patchLast((m) => ({ ...m, notice: e.message }));
      } else if (e.type === "error") {
        reqId.current = null;
        patchLast((m) => ({
          ...m,
          errorMessage: e.message ?? "Request failed.",
          errorCode: e.code,
          errorRetrySeconds: typeof e.retrySeconds === "number" && Number.isFinite(e.retrySeconds)
            ? e.retrySeconds
            : undefined,
          error: true,
          endedAt: Date.now(),
          tools: m.tools?.map((t) => t.status === "running" ? { ...t, status: "failed", detail: "The request ended while this step was running; check Studio before retrying.", endedAt: Date.now() } : t),
        }));
        setQueuePaused(true);
        setApprovals([]);
        setQuestions([]);
        setStreaming(false);
        setWorkNote("");
        // Keep saved settings in step after a failed request.
        reload();
      } else if (e.type === "stopped") {
        reqId.current = null;
        patchLast((m) => ({ ...m, stopped: true, endedAt: Date.now(), tools: m.tools?.map((t) => t.status === "running" ? { ...t, status: "failed", detail: "Stopped; a command already running may still finish.", endedAt: Date.now() } : t) }));
        setApprovals([]);
        setQuestions([]);
        setStreaming(false);
        setWorkNote("");
        reload();
      } else if (e.type === "done") {
        reqId.current = null;
        patchLast((m) => ({
          ...m,
          endedAt: Date.now(),
          tools: m.tools?.map((t) => t.status === "running"
            ? { ...t, status: "failed", detail: "The turn ended before this step reported a result.", endedAt: Date.now() }
            : t),
        }));
        setApprovals([]);
        setQuestions([]);
        setStreaming(false);
        setWorkNote("");
        reload();
      }
    });
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      off();
    };
  }, []);

  // Follow new output only while the reader is at the bottom; scrolling up is respected.
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  useEffect(() => {
    const el = threadRef.current;
    if (!el || !stick.current) return;
    // An empty thread holds the welcome/onboarding card: keep its heading in view instead of the bottom.
    el.scrollTop = messages.length === 0 ? 0 : el.scrollHeight;
  }, [messages]);

  // The jump pill floats above the composer, whose height changes with edit strips, kept drafts,
  // queues and attachments. Publish that height instead of guessing a fixed offset.
  useEffect(() => {
    const el = composerRef.current;
    const chat = el?.closest(".chat") as HTMLElement | null;
    if (!el || !chat) return;
    const sync = () => chat.style.setProperty("--composer-h", `${Math.round(el.getBoundingClientRect().height)}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const jumpToLatest = () => {
    stick.current = true;
    setAtBottom(true);
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const onThreadScroll = () => {
    const el = threadRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    stick.current = near;
    setAtBottom(near);
  };

  /** Send a conversation to the model and append an empty assistant turn for it to fill. */
  const dispatch = async (history: Msg[], requestMode: Mode = mode) => {
    if (reqId.current) return;
    pendingStream.current = { text: "", reasoning: "" };
    setMessages([...history, { role: "assistant", content: "", startedAt: Date.now(), tools: [] }]);
    stick.current = true;
    setAtBottom(true);
    setStreaming(true);
    setWorkNote("");
    const id = crypto.randomUUID();
    reqId.current = id;
    try {
      await sf.chat.send(outgoing(history), id, requestMode);
    } catch (err) {
      // An IPC failure has no chat:event to end the turn; clear the spinner and show the reason.
      if (reqId.current !== id) return;
      reqId.current = null;
      const message = err instanceof Error ? err.message : String(err);
      setMessages((all) => {
        const copy = [...all];
        const last = copy[copy.length - 1];
        if (last?.role === "assistant") {
          copy[copy.length - 1] = { ...last, error: true, errorMessage: message, endedAt: Date.now() };
        }
        return copy;
      });
      setStreaming(false);
      setQueuePaused(true);
      setWorkNote("");
      reload();
    }
  };

  /** Put a starter brief in the composer, focused at the end, ready for the user's own edit. */
  const useMission = (prompt: string) => {
    loadMission(prompt);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(prompt.length, prompt.length);
    });
  };

  const restoreMissionDraft = () => {
    if (missionRestore.length === 0) return;
    restoreKeptDraft();
    requestAnimationFrame(() => taRef.current?.focus());
  };

  /** Load an earlier prompt into the composer. Sending it will replace everything after it. */
  const beginEdit = (index: number) => {
    const target = messages[index];
    // One edit at a time: replacing the backup with another prompt would lose the real draft.
    if (!target || target.role !== "user" || streaming || editAt !== null) return;
    // Old transcript images can be metadata-only; never arm an empty image source.
    startSessionEdit(index, target.content, target.image?.dataUrl ? target.image : null, streaming);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(target.content.length, target.content.length);
      el.closest(".composer")?.scrollIntoView({ block: "nearest" });
    });
  };

  const cancelEdit = () => {
    cancelSessionEdit();
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const copyChat = async () => {
    if (messages.length === 0) return;
    await chatCopy.copy();
  };

  const send = async (requestedText?: string) => {
    const text = (requestedText ?? input).trim();
    const image = requestedText === undefined ? pendingImage ?? undefined : undefined;
    // A picture without words is a complete message; an attachment must never become unsendable.
    if (!hasSendableMessage(text, image)) return;
    // A vision attachment must not go to a model that cannot read it.
    if (image && !imageInput) {
      setComposerNotice(IMAGE_MODEL_NOTICE);
      return;
    }
    // Editing never arms while a reply is streaming, but a stale click must not replace mid-request.
    if (editAt !== null && (streaming || reqId.current)) return;
    // A reply that already touched Studio cannot be silently rolled back in the transcript.
    if (editAt !== null && editHasLaterTools && !editAcknowledged) return;
    clearRestore();
    setComposerNotice("");
    // A message written while a reply streams waits its turn instead of being dropped.
    if (streaming || reqId.current) {
      setQueue((prev) => [...prev, { id: crypto.randomUUID(), text, image, mode }]);
      setQueuePaused(false);
      finishSend(undefined, requestedText !== undefined);
      return;
    }
    // An edit replaces everything after that prompt; the old transcript variant is not retained.
    if (editAt !== null) {
      const replacement = [...messages.slice(0, editAt), { role: "user" as const, content: text, image }];
      finishSend(undefined, requestedText !== undefined);
      await dispatch(replacement, mode);
      return;
    }
    const chatId = activeChat ?? crypto.randomUUID();
    if (!activeChat) setActiveChat(chatId);
    // The draft belonged to this send, not to the conversation's next visit.
    finishSend(chatId, requestedText !== undefined);
    setQueuePaused(false);
    // The image rides with a normal composer message, then that attachment is cleared.
    await dispatch([...messages, { role: "user", content: text, image }], mode);
  };

  // The queue drains as soon as the streaming turn ends, so a burst of instructions runs in order.
  const dispatchRef = useRef(dispatch);
  const draining = useRef(false);
  useEffect(() => {
    dispatchRef.current = dispatch;
  });
  useEffect(() => {
    if (streaming) {
      draining.current = false;
      return;
    }
    // An armed edit owns the composer and transcript; the queue waits until it is sent or cancelled.
    if (queuePaused || queue.length === 0 || draining.current || reqId.current || editAt !== null) return;
    const [next, ...rest] = queue;
    // A queued image must not go to a model that cannot read it.
    if (next.image && !imageInput) {
      setQueuePaused(true);
      setComposerNotice(IMAGE_MODEL_NOTICE);
      return;
    }
    draining.current = true;
    setQueue(rest);
    void dispatchRef.current([...messages, { role: "user", content: next.text, image: next.image }], next.mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, queue, queuePaused, messages, editAt, imageInput]);

  /** Continue an interrupted turn with its activity record; never replay possible edits blindly. */
  const retry = async () => {
    if (streaming) return;
    // A retry replaces the live turn; do not leave the composer armed with an old edit.
    if (editAt !== null) cancelEdit();
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return;
    if ((last.error || last.stopped) && (last.tools?.length ?? 0) > 0) {
      setQueuePaused(true);
      await dispatch([...messages, { role: "user", content: "Continue the previous request. Inspect the current Studio state and the recorded steps first; an interrupted operation may have partially applied. Do not repeat completed changes blindly." }], mode);
      return;
    }
    let lastUser = -1;
    messages.forEach((m, i) => {
      if (m.role === "user") lastUser = i;
    });
    if (lastUser >= 0) await dispatch(messages.slice(0, lastUser + 1), mode);
  };

  const stop = () => {
    if (!streaming && !reqId.current) return;
    // Invalidate the request before sending stop: a late delta from it must never land in the
    // next chat after the user switches conversations.
    const requestId = reqId.current;
    reqId.current = null;
    // Everything already received is shown before the turn is marked stopped.
    flushPendingText.current();
    if (requestId) void sf.chat.stop(requestId).catch(() => {});
    setMessages((all) => all.map((m, i) => i === all.length - 1 && m.role === "assistant" ? { ...m, stopped: true, endedAt: Date.now(), tools: m.tools?.map((t) => t.status === "running" ? { ...t, status: "failed", detail: "Stopped; a command already running may still finish.", endedAt: Date.now() } : t) } : m));
    setApprovals([]);
    setQuestions([]);
    setStreaming(false);
    setWorkNote("");
    // Stop means stop: the queued messages stay visible and wait for a deliberate send.
    setQueuePaused(true);
  };

  /** Answering unblocks the tool call that is waiting in the main process. */
  const answerApproval = async (a: Approval, approved: boolean) => {
    setApprovals((prev) => prev.filter((x) => x.approvalId !== a.approvalId));
    try {
      await sf.chat.approve(a.approvalId, approved);
    } catch {
      // Put the card back instead of leaving the tool waiting with no way to answer it.
      setApprovals((prev) => (prev.some((x) => x.approvalId === a.approvalId) ? prev : [...prev, a]));
    }
  };

  /** The answer becomes the tool result, so the model can continue the same task. */
  const answerQuestion = async (q: AskQuestion, answer: string) => {
    setQuestions((prev) => prev.filter((x) => x.questionId !== q.questionId));
    try {
      await sf.chat.answer(q.questionId, answer);
    } catch {
      setQuestions((prev) => (prev.some((x) => x.questionId === q.questionId) ? prev : [...prev, q]));
    }
  };

  const changeThinking = async (thinking: string) => {
    if (!settings) return;
    await sf.settings.save({ baseUrl: settings.baseUrl, model: settings.model, thinking });
    await reload();
  };

  /** Ultracode lives on Forge V1.0 at Ultra only; the main process switches it off elsewhere. */
  const changeUltracode = async (ultracode: boolean, ultracodeMinutes: number) => {
    if (!settings) return;
    await sf.settings.save({ baseUrl: settings.baseUrl, model: settings.model, ultracode, ultracodeMinutes });
    await reload();
  };

  const resetChat = (persistCurrent: boolean) => {
    if (persistCurrent) persistActiveChat();
    rememberDraft();
    stop();
    setApprovals([]);
    setQuestions([]);
    setMessages([]);
    setActiveChat(null);
    clearEdit();
    closeFind();
    switchDraft("__new__");
    // A queue belongs to the conversation it was written in.
    setQueue([]);
    setQueuePaused(false);
    setConfirmDelete(null);
    setRenamingChat(null);
    setChatQuery("");
    setChatSearchCursor(0);
    setComposerNotice("");
    setView("chat");
    requestAnimationFrame(() => taRef.current?.focus());
  };

  const newChat = () => resetChat(true);

  /** Fork a conversation at a completed reply; the original transcript stays untouched. */
  const branchChat = (index: number) => {
    if (streaming || reqId.current || editAt !== null) return;
    const source = withPendingText(messages, pendingStream.current);
    if (!source[index] || source[index].role !== "assistant") return;
    const current = activeChat && source.length > 0
      ? {
          id: activeChat,
          title: conversationTitle,
          updatedAt: source[source.length - 1].endedAt ?? source[source.length - 1].startedAt ?? Date.now(),
          messages: forStorage(source),
        }
      : null;
    const base = current
      ? [current, ...chatsRef.current.filter((chat) => chat.id !== current.id)]
      : chatsRef.current;
    const branchId = crypto.randomUUID();
    const branch: Chat = {
      id: branchId,
      title: branchTitleFrom(conversationTitle),
      updatedAt: Date.now(),
      messages: forStorage(source.slice(0, index + 1)),
    };
    const nextChats = persistChats([branch, ...base]);
    chatsRef.current = nextChats;
    setChats(nextChats);
    // Save the draft under the chat it was typed in; the branch starts with a clean composer.
    rememberDraft();
    setActiveChat(branchId);
    setMessages(source.slice(0, index + 1));
    clearEdit();
    closeFind();
    switchDraft(branchId);
    setQueue([]);
    setQueuePaused(false);
    setConfirmDelete(null);
    setRenamingChat(null);
    setChatQuery("");
    setChatSearchCursor(0);
    setView("chat");
    stick.current = true;
    setAtBottom(true);
    requestAnimationFrame(() => taRef.current?.focus());
  };
  branchAction.current = branchChat;

  /**
   * The local mesh modeler: the prompt builds a real indexed mesh with welded vertices and
   * authored quad/triangle topology. The same geometry is previewed here and inserted into
   * Studio as a MeshPart. Nothing claims to be in the place until Studio returns its own
   * confirmation from the Luau that created it.
   */
  type MeshResult = {
    id?: string;
    prompt: string;
    detail: ModelDetail;
    style?: "smooth" | "block";
    engine: "local" | "offline";
    model?: string;
    reference?: { title: string; extract: string; description?: string; url?: string; source: string };
    brief?: MeshBriefData;
    referenceId?: string;
    referenceIds?: string;
    referenceName?: string;
    textureRequested?: boolean;
    subject?: string;
    category?: string;
    insertAs?: "tool" | "accessory" | "model";
    palette?: string;
    materials?: Array<{ material: string; parts: number }>;
    notes?: string[];
    attachments?: string[];
    family: string;
    parts: number;
    painted?: boolean;
    textured?: boolean;
    textureQa?: { ok: boolean; triangles: number; uvTriangles: number; charts: number; maxStretch: number; overlapRatio?: number; views?: Array<{ name: string; triangles: number; uvArea: number }>; issues: string[] };
    visualQa?: { score: number; rounds: number; issues: Array<{ kind: string; view: string; severity: string; detail: string }>; fixed: string[] };
    textureDiagnostic?: string;
    texturePreview?: string;
    triangles: number;
    bytes: number;
    size: { x: number; y: number; z: number };
    quads?: number;
    vertices?: number;
    faces?: number;
    inserted: boolean;
    message?: string;
    savedPath?: string;
    outputPath?: string;
    scriptPath?: string;
  };
  const [generatingMesh, setGeneratingMesh] = useState(false);
  const [riggingMesh, setRiggingMesh] = useState(false);
  const [meshEditNote, setMeshEditNote] = useState("");
  const [editingMesh, setEditingMesh] = useState(false);
  const [meshStopping, setMeshStopping] = useState(false);
  const [meshCanceled, setMeshCanceled] = useState(false);
  const [insertingMesh, setInsertingMesh] = useState(false);
  const [meshProgress, setMeshProgress] = useState<MeshProgress | null>(null);
  const [meshExportFormat, setMeshExportFormat] = useState<"glb" | "obj" | "fbx">("glb");
  const [meshPreview, setMeshPreview] = useState<{ glb: string; buildKey: number; size?: { x: number; y: number; z: number } } | null>(null);
  const [meshResult, setMeshResult] = useState<MeshResult | null>(null);
  const [meshBlockedBrief, setMeshBlockedBrief] = useState<MeshBriefData | null>(null);
  const [meshApiBlocked, setMeshApiBlocked] = useState(false);
  const meshPrompt = modelDescription.trim() || (meshReference ? meshReference.name.replace(/\.[^.]+$/, "").trim() || "uploaded reference" : "");
  const autoTextureSettings = pickAutoTextureSettings({
    prompt: meshPrompt,
    detail: effectiveModelDetail,
    style: meshStyle,
    hasReference: activeMeshReferences.length > 0,
    profile: meshProfile,
  });
  const effectiveTextureSettings = textureAuto ? autoTextureSettings : textureSettings;
  const chooseTextureMode = (auto: boolean) => {
    // Entering manual starts from the values Auto just chose, so the sliders do not jump back to
    // a stale setup from an earlier session.
    if (!auto && textureAuto) setTextureSettings(autoTextureSettings);
    setTextureAuto(auto);
    try {
      localStorage.setItem("studioforge.mesh.textureAuto", auto ? "on" : "off");
    } catch {
      // The mode still applies for this session.
    }
  };
  const patchTextureSettings = (patch: Partial<TextureSettings>) => {
    setTextureAuto(false);
    try {
      localStorage.setItem("studioforge.mesh.textureAuto", "off");
    } catch {
      // The mode still applies for this session.
    }
    setTextureSettings((current) => {
      const next = { ...(textureAuto ? autoTextureSettings : current), ...patch };
      try {
        localStorage.setItem("studioforge.mesh.textureSettings", JSON.stringify(next));
      } catch {
        // The settings still apply for this session.
      }
      return next;
    });
  };
  const textureTierSamples = effectiveTextureSettings.quality === "standard" ? 1 : effectiveTextureSettings.quality === "high" ? 2 : 3;
  // The bake caps itself as the map grows: 4K uses one sample, 2K two, so a high sample count
  // cannot ask for a 12K intermediate and exhaust memory. The panel must show that real number,
  // not the tier's requested one.
  const textureSamples = Math.min(
    textureTierSamples,
    effectiveTextureSettings.resolution >= 4096 ? 1 : effectiveTextureSettings.resolution >= 2048 ? 2 : 3,
  );
  const textureRoughness = effectiveTextureSettings.roughness > 0.05
    ? `matte +${Math.round(effectiveTextureSettings.roughness * 100)}%`
    : effectiveTextureSettings.roughness < -0.05
      ? `polished ${Math.abs(Math.round(effectiveTextureSettings.roughness * 100))}%`
      : "balanced finish";
  const meshProgressTimer = useRef<number | null>(null);
  const pendingMeshProgress = useRef<MeshProgress | null>(null);
  // Progress arrives from a worker that can emit several updates in one burst. Repainting the
  // whole generator for each one competes with the build; keep only the latest and paint at a
  // readable rate. startTransition keeps typing, scrolling and dragging responsive.
  const publishMeshProgress = (next: MeshProgress) => {
    pendingMeshProgress.current = next;
    if (meshProgressTimer.current !== null) return;
    meshProgressTimer.current = window.setTimeout(() => {
      meshProgressTimer.current = null;
      const latest = pendingMeshProgress.current;
      pendingMeshProgress.current = null;
      if (latest) startTransition(() => setMeshProgress(latest));
    }, 90);
  };
  const clearMeshProgress = () => {
    if (meshProgressTimer.current !== null) {
      window.clearTimeout(meshProgressTimer.current);
      meshProgressTimer.current = null;
    }
    pendingMeshProgress.current = null;
    setMeshProgress(null);
  };
  useEffect(() => () => {
    if (meshProgressTimer.current !== null) window.clearTimeout(meshProgressTimer.current);
  }, []);
  const allVisibleSlotsFilled = visibleMeshViews.every((view) => meshReferences.some((ref) => ref.view === view));
  const addMeshReferenceImages = (images: Array<{ name: string; dataUrl: string }>, preferredView?: MeshView) => {
    if (!images.length) return;
    setMeshReferences((refs) => {
      let next = [...refs];
      // A slot click replaces that slot. A drop or paste fills the first free view.
      let target: MeshView | null = preferredView && visibleMeshViews.includes(preferredView) ? preferredView : null;
      for (const image of images) {
        if (!target) target = visibleMeshViews.find((view) => !next.some((ref) => ref.view === view)) ?? null;
        if (!target) break;
        const existing = next.find((ref) => ref.view === target);
        // A replacement gets a new id so a preview built from the old image is marked stale.
        const reference = { ...image, id: crypto.randomUUID(), view: target };
        next = existing
          ? next.map((ref) => ref.id === existing.id ? reference : ref)
          : [...next, reference];
        target = null;
      }
      // Keep the chosen labels exactly as they are. A Back-only upload must stay Back.
      return next;
    });
  };
  const addMeshReferenceFiles = async (files: File[], preferredView?: MeshView) => {
    if (generatingMesh || pickingMeshReference || !files.length) return;
    if (!preferredView && allVisibleSlotsFilled) {
      setGeneratorError("All view slots are filled. Click a view to replace its image.");
      return;
    }
    const images: Array<{ name: string; dataUrl: string }> = [];
    const failures: string[] = [];
    for (const file of files.slice(0, visibleMeshViews.length)) {
      try {
        images.push(await readMeshReferenceFile(file));
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (failures.length) setGeneratorError(failures.join(" "));
    if (!images.length) return;
    addMeshReferenceImages(images, preferredView);
    enableMeshTexture();
    if (!failures.length) setGeneratorError("");
  };
  const attachMeshReference = async (preferredView?: MeshView) => {
    if (generatingMesh || pickingMeshReference) return;
    if (!preferredView && allVisibleSlotsFilled) {
      setGeneratorError("All view slots are filled. Click a view to replace its image.");
      return;
    }
    setGeneratorError("");
    setPickingMeshReference(true);
    try {
      const picked = await sf.files.pickImage();
      if (picked) {
        addMeshReferenceImages([picked], preferredView);
        enableMeshTexture();
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setGeneratorError(message);
    } finally {
      setPickingMeshReference(false);
    }
  };
  const dropMeshReferences = (event: ReactDragEvent<HTMLElement>, preferredView?: MeshView) => {
    event.preventDefault();
    event.stopPropagation();
    setMeshDragActive(false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    void addMeshReferenceFiles(files, preferredView);
  };
  const dragMeshReferences = (event: ReactDragEvent<HTMLElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    setMeshDragActive(true);
  };
  const leaveMeshReferences = (event: ReactDragEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !event.currentTarget.contains(next)) setMeshDragActive(false);
  };
  const removeMeshReference = (id: string) => {
    // Removing one view must not silently promote another view into Front.
    setMeshReferences((refs) => refs.filter((ref) => ref.id !== id));
  };
  useEffect(() => {
    if (view !== "generator" || generatingMesh || pickingMeshReference) return;
    const onPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
        MESH_REFERENCE_TYPES.test(file.type) || MESH_REFERENCE_EXTENSIONS.test(file.name),
      );
      if (!files.length) return;
      event.preventDefault();
      void addMeshReferenceFiles(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [view, generatingMesh, pickingMeshReference, meshMultiView, allVisibleSlotsFilled]);

  const buildMesh = async () => {
    const description = meshPrompt;
    if ((!description && !meshReference) || generatingMesh) return;
    setGeneratorError("");
    setMeshCanceled(false);
    setMeshStopping(false);
    setMeshApiBlocked(false);
    setMeshPreview(null);
    setMeshResult(null);
    setMeshBlockedBrief(null);
    setMeshProgress({
      progress: 2,
      message: "Looking up what this is…",
    });
    setGeneratingMesh(true);
    const off = sf.mesh.onProgress((p) => publishMeshProgress({ progress: p.progress, message: p.message }));
    try {
      const built = await sf.mesh.build({
        prompt: description,
        detail: effectiveModelDetail,
        engine: meshEngine,
        style: meshStyle,
        referenceImage: meshReference ? { name: meshReference.name, dataUrl: meshReference.dataUrl } : undefined,
        referenceImages: activeMeshReferences.length
          ? activeMeshReferences.map((ref) => ({ name: ref.name, dataUrl: ref.dataUrl, view: ref.view }))
          : undefined,
        texture: meshTexture,
        textureSettings: meshTexture ? effectiveTextureSettings : undefined,
      });
      if (!built.ok) {
        if (built.canceled) {
          setMeshBlockedBrief(null);
          setGeneratorError("");
          setMeshCanceled(true);
          clearMeshProgress();
          return;
        }
        setMeshBlockedBrief(built.brief ?? null);
        throw new Error(built.message || "The mesh was not built.");
      }
      setMeshPreview(built.preview ? { glb: built.preview, buildKey: Date.now(), size: built.size } : null);
      setMeshResult({
        id: built.id,
        prompt: description,
        detail: effectiveModelDetail,
        style: meshStyle,
        engine: built.engine ?? "local",
        model: built.model,
        reference: built.reference ?? undefined,
        brief: built.brief ?? undefined,
        referenceId: meshReference?.id,
        referenceIds: meshReferenceSignature,
        referenceName: meshReference?.name,
        textureRequested: meshTexture,
        subject: built.subject,
        category: built.category,
        insertAs: built.insertAs ?? "model",
        palette: built.palette,
        materials: built.materials,
        // The main process reports the build's authored notes (including what the study applied)
        // as `warnings`; the old line read `notes`, which the handler never returns, so nothing
        // about the study or the materials ever reached the panel.
        notes: built.notes ?? built.warnings,
        attachments: built.attachments,
        family: built.family ?? "mesh",
        parts: built.parts ?? 0,
        painted: built.painted,
        textured: built.textured,
        textureQa: built.textureQa,
        visualQa: built.visualQa,
        textureDiagnostic: built.textureDiagnostic,
        texturePreview: built.texturePreview,
        triangles: built.triangles ?? 0,
        vertices: built.vertices,
        faces: built.faces,
        quads: built.quads,
        bytes: built.bytes ?? 0,
        size: built.size ?? { x: 0, y: 0, z: 0 },
        inserted: false,
        outputPath: built.path,
        scriptPath: built.scriptPath,
      });
    } catch (error) {
      setGeneratorError(error instanceof Error ? error.message : String(error));
    } finally {
      off();
      setGeneratingMesh(false);
      setMeshStopping(false);
      clearMeshProgress();
    }
  };

  /** Applies a word-based edit to the held model (size, colour, rotation, mirror, smoothing). */
  const editMesh = async () => {
    const change = meshEditNote.trim();
    if (!meshResult?.id || !change || generatingMesh || editingMesh) return;
    setGeneratorError("");
    setEditingMesh(true);
    try {
      const edited = await sf.mesh.edit({ id: meshResult.id, change });
      if (!edited.ok) throw new Error(edited.message || "The mesh was not changed.");
      if (edited.preview) setMeshPreview({ glb: edited.preview, buildKey: Date.now(), size: edited.size });
      setMeshResult((current) => current && {
        ...current,
        bytes: edited.bytes ?? current.bytes,
        triangles: edited.triangles ?? current.triangles,
        size: edited.size ?? current.size,
        inserted: false,
        savedPath: undefined,
        outputPath: undefined,
        scriptPath: undefined,
        notes: [edited.message ?? "Edited the mesh."],
      });
      setMeshEditNote("");
    } catch (error) {
      setGeneratorError(error instanceof Error ? error.message : String(error));
    } finally {
      setEditingMesh(false);
    }
  };

  /**
   * Rebuilds the held model with the same subject and materials but a rig-ready body plan. The
   * main process replaces the held GLB, so preview, insert and save keep pointing at this model.
   */
  const makeRig = async () => {
    if (!meshResult?.id || generatingMesh || riggingMesh) return;
    setGeneratorError("");
    setMeshApiBlocked(false);
    setRiggingMesh(true);
    setMeshProgress({ progress: 14, message: `Building a rig-ready body for ${meshResult.subject ?? "this model"}…` });
    try {
      const made = await sf.mesh.humanoid({ id: meshResult.id, texture: meshTexture, textureSettings: meshTexture ? effectiveTextureSettings : undefined });
      if (!made.ok) throw new Error(made.message || "The rig-ready body was not built.");
      if (!made.preview) throw new Error("The rig-ready body was built without a preview. Rebuild the mesh and try again.");
      setMeshPreview({ glb: made.preview, buildKey: Date.now(), size: made.size });
      setMeshResult((current) => current && {
        ...current,
        engine: made.engine ?? "offline",
        model: made.model,
        subject: made.subject ?? current.subject,
        family: made.family ?? "humanoid",
        category: made.category ?? "Character",
        insertAs: made.insertAs ?? "model",
        parts: made.parts ?? current.parts,
        triangles: made.triangles ?? current.triangles,
        vertices: made.vertices ?? current.vertices,
        quads: made.quads ?? current.quads,
        bytes: made.bytes ?? current.bytes,
        size: made.size ?? current.size,
        painted: false,
        textured: made.textured ?? false,
        textureRequested: meshTexture,
        brief: undefined,
        inserted: false,
        message: undefined,
        savedPath: undefined,
        outputPath: undefined,
        scriptPath: undefined,
        notes: made.notes ?? [],
      });
    } catch (error) {
      setGeneratorError(error instanceof Error ? error.message : String(error));
    } finally {
      setRiggingMesh(false);
      setMeshProgress(null);
    }
  };

  const stopMesh = async () => {
    if (!generatingMesh || meshStopping) return;
    setMeshStopping(true);
    setGeneratorError("");
    try {
      const stopped = await sf.mesh.cancel();
      if (!stopped.ok) {
        setMeshStopping(false);
        setGeneratorError(stopped.message || "The local build could not be stopped.");
      }
    } catch (error) {
      setMeshStopping(false);
      setGeneratorError(error instanceof Error ? error.message : String(error));
    }
  };

  const insertMesh = async () => {
    if (!meshResult?.id || insertingMesh) return;
    setGeneratorError("");
    setMeshApiBlocked(false);
    setInsertingMesh(true);
    setMeshProgress({ progress: 55, message: `Sending the welded quad payload to Studio and creating the Roblox ${meshResult.insertAs ?? "model"}…` });
    try {
      const inserted = await sf.mesh.insert({ id: meshResult.id });
      if (!inserted.ok) {
        setMeshApiBlocked(!!inserted.needsMeshApi);
        throw new Error(inserted.message || "Studio did not create the MeshPart.");
      }
      setMeshResult((current) => current && {
        ...current,
        inserted: true,
        message: inserted.message,
        subject: inserted.subject ?? current.subject,
        category: inserted.category ?? current.category,
        insertAs: inserted.insertAs ?? current.insertAs,
        triangles: inserted.triangles ?? current.triangles,
        quads: inserted.quads,
        vertices: inserted.vertices,
        faces: inserted.faces,
        size: inserted.size ?? current.size,
      });
    } catch (error) {
      setGeneratorError(error instanceof Error ? error.message : String(error));
    } finally {
      setInsertingMesh(false);
      setMeshProgress(null);
    }
  };

  const saveMesh = async () => {
    if (!meshResult?.id) return;
    setGeneratorError("");
    try {
      const saved = await sf.mesh.save(meshResult.id, meshExportFormat);
      if (saved.canceled) return;
      if (!saved.ok || !saved.path) throw new Error(saved.message || "The mesh file was not saved.");
      setMeshResult((current) => current && { ...current, savedPath: saved.path });
    } catch (error) {
      setGeneratorError(error instanceof Error ? error.message : String(error));
    }
  };

  const closeModelPicker = () => {
    setShowPicker(false);
    requestAnimationFrame(() => modelButtonRef.current?.focus());
  };

  /** Open the full-page model directory. */
  const openModels = () => {
    setShowPicker(false);
    setView("models");
  };

  const closeModels = () => {
    setView("chat");
    // After a successful pick the directory already refreshed App's settings. Only a failed
    // refresh needs one recovery read here, so closing never duplicates the normal flow.
    if (settingsError) void reload().catch(() => undefined);
    requestAnimationFrame(() => requestAnimationFrame(() => modelButtonRef.current?.focus()));
  };

  const clearChatSearch = () => {
    setChatQuery(EMPTY_CHAT_SEARCH.query);
    setChatSearchCursor(EMPTY_CHAT_SEARCH.cursor);
    requestAnimationFrame(() => chatSearchRef.current?.focus());
  };

  /** Make the sidebar search the focused quick switcher, revealing the sidebar if needed. */
  const focusChatSearch = () => {
    setView("chat");
    setShowShortcuts(false);
    setShowPicker(false);
    setConfirmDelete(null);
    setRenamingChat(null);
    if (!showSidebar) patchShell({ showSidebar: true });
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        chatSearchRef.current?.focus();
        chatSearchRef.current?.select();
      });
    });
  };

  const connectStudio = () => {
    void sf.studio.connect();
  };

  const openChat = (c: Chat) => {
    if (c.id === activeChatRef.current) {
      // Re-opening the active chat from search should only dismiss the filter, never reset a live turn.
      setChatQuery("");
      setChatSearchCursor(0);
      setConfirmDelete(null);
      setRenamingChat(null);
      setView("chat");
      return;
    }
    persistActiveChat();
    rememberDraft();
    stop();
    stick.current = true;
    setAtBottom(true);
    setActiveChat(c.id);
    setMessages(c.messages);
    clearEdit();
    closeFind();
    switchDraft(c.id);
    setQueue([]);
    setQueuePaused(false);
    setConfirmDelete(null);
    setRenamingChat(null);
    setChatQuery("");
    setChatSearchCursor(0);
    setComposerNotice("");
    setView("chat");
  };

  const startRename = (chat: Chat) => {
    renameCancelled.current = false;
    setConfirmDelete(null);
    setRenamingChat(chat.id);
    setRenameDraft(chat.title);
  };

  const commitRename = (id: string) => {
    if (renameCancelled.current) {
      renameCancelled.current = false;
      return;
    }
    const title = renameDraft.replace(/\s+/g, " ").trim().slice(0, 120);
    setRenamingChat((current) => (current === id ? null : current));
    const chat = chatsRef.current.find((item) => item.id === id);
    if (!title || !chat || chat.title === title) return;
    const nextChats = persistChats([
      { ...chat, title, updatedAt: Date.now() },
      ...chatsRef.current.filter((item) => item.id !== id),
    ].sort((a, b) => b.updatedAt - a.updatedAt));
    chatsRef.current = nextChats;
    setChats(nextChats);
  };

  const cancelRename = () => {
    renameCancelled.current = true;
    setRenamingChat(null);
  };

  const removeChat = (id: string) => {
    // The tombstone is the durable part of a delete: it removes the cloud row and survives the
    // next pull. Persist it before updating the list so a crash cannot resurrect the chat.
    deletedChatsRef.current = persistTombstones(
      mergeTombstones(deletedChatsRef.current, [{ id, deletedAt: Date.now() }]),
    );
    const nextChats = persistChats(chatsRef.current.filter((c) => c.id !== id));
    chatsRef.current = nextChats;
    setChats(nextChats);
    publishPins(pinnedRef.current.filter((pin) => pin !== id));
    forgetDraft(id);
    setConfirmDelete(null);
    // Deleting the open conversation stops its work and clears the thread, not just the row.
    // It must not be written back while resetting, which is why this path does not persist.
    if (activeChatRef.current === id) {
      resetChat(false);
      forgetDraft(id);
    }
    // Save the deletion immediately instead of waiting for the next autosave window.
    if (cloudReady.current) void pushNow();
    else void syncNow(true);
  };

  // Global shortcuts. Ctrl/Cmd combinations work while typing; single-key ones do not.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      const key = e.key.toLowerCase();
      // The Studio panel is a modal: it owns the keyboard (Escape closes it) while it is open.
      if (showStudio) return;
      if (mod && key === "k") {
        e.preventDefault();
        if (e.shiftKey) {
          if (settings) setShowPicker(true);
          else openModels();
        } else {
          focusChatSearch();
        }
        return;
      }
      if (mod && key === "f" && view === "chat" && messages.length > 0) {
        e.preventDefault();
        openFind();
        return;
      }
      if (mod && key === "n") {
        e.preventDefault();
        newChat();
        return;
      }
      if (mod && key === "b") {
        e.preventDefault();
        patchShell({ showSidebar: !showSidebar });
        return;
      }
      if (mod && e.shiftKey && key === "l") {
        e.preventDefault();
        toggleTheme();
        return;
      }
      if (!typing && e.key === "?") {
        e.preventDefault();
        setShowShortcuts(true);
        return;
      }
      if (e.key === "Escape" && !e.defaultPrevented) {
        if (showShortcuts) setShowShortcuts(false);
        else if (showPicker) closeModelPicker();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, showSidebar, showShortcuts, showPicker, showStudio, view, messages.length]);

  const modelLabel = settings?.model
    ? settings.modelName || prettyModel(settings.model)
    : "Choose a free model";
  const think = thinkingView(settings?.modelReasoning, settings?.thinking);
  const thinkingLabel = thinkingSummary(think);
  // The picker hides its thinking control for a local model, so the composer must not claim a level.
  const localModel = settings ? isLocalProvider(settings.providerId) : false;
  const showThinking = Boolean(settings?.model) && !localModel;
  // Forge V1.0 is StudioForge's own model on this PC. A live reply keeps its thinking and steps
  // open after it ends, so the reader always sees what it did. Saved turns stay folded.
  const forgeSelected = settings?.providerId === FORGE_CHAT_PROVIDER;
  // The composer names the active Ultracode time so the deadline is visible before sending.
  const ultracodeOn = forgeSelected && settings?.thinking === "ultra" && settings?.ultracode === true;

  /** Attach a pasted or dropped image, with a clear reason when it cannot be used. */
  const attachChatFile = async (file: File) => {
    if (!imageInput) {
      setComposerNotice("The selected model does not accept images. Choose a model with image input first.");
      return;
    }
    const problem = chatImageProblem(file);
    if (problem) {
      setComposerNotice(problem);
      return;
    }
    try {
      const image = await readChatImage(file);
      setPendingImage(image);
      setComposerNotice("");
      taRef.current?.focus();
    } catch (error) {
      setComposerNotice(error instanceof Error ? error.message : String(error));
    }
  };

  const attachImage = async () => {
    try {
      const picked = await sf.files.pickImage();
      if (picked) {
        setPendingImage(picked);
        setComposerNotice("");
        taRef.current?.focus();
      }
    } catch (error) {
      setComposerNotice(error instanceof Error ? error.message : String(error));
    }
  };

  // A compact status line above the composer keeps progress visible even when the reply is scrolled away.
  const liveTurn = streaming ? messages[messages.length - 1] : undefined;
  const liveTool = liveTurn?.tools?.find((t) => t.status === "running") ?? liveTurn?.tools?.[liveTurn.tools.length - 1];
  const liveElapsed = liveTurn?.startedAt ? (liveTurn.endedAt ?? now) - liveTurn.startedAt : 0;
  const liveSeconds = liveElapsed >= 1000 ? formatDuration(liveElapsed) : null;
  // A preview is only insertable while it still describes the current prompt and detail.
  const meshIsStale = !!meshResult && (meshResult.prompt !== meshPrompt || meshResult.detail !== effectiveModelDetail || meshResult.style !== meshStyle || meshResult.engine !== meshEngine || meshResult.referenceIds !== meshReferenceSignature || meshResult.textureRequested !== meshTexture);
  const robloxClass = meshResult?.insertAs === "tool" ? "Tool" : meshResult?.insertAs === "accessory" ? "Accessory" : "Model";
  const trainedSource = trainedInfo?.source?.includes("bundled") ? "bundled trainer" : "trained on this PC";
  const meshStuds = meshResult
    ? `${meshResult.size.x.toFixed(1)} × ${meshResult.size.y.toFixed(1)} × ${meshResult.size.z.toFixed(1)}`
    : "";

  // Leave the chat at least 380px before showing the sidebar too. The preference is
  // untouched, so the sidebar returns when the window is wide enough again.
  const CHAT_MIN = 380;
  const sidebarHasRoom = winW - 52 - sidebarW >= CHAT_MIN;
  const showSidebarNow = showSidebar && sidebarHasRoom;
  const pinnedIds = new Set(pinnedChats);
  const chatHits = searchChats(chats, chatQuery, pinnedChats);
  const visibleChats = chatHits.map((hit) => hit.chat);
  const chatHitById = new Map(chatHits.map((hit) => [hit.chat.id, hit]));
  const chatSearchActive = chatQuery.trim().length > 0;
  const highlightedChatIndex = clampChatSearchCursor(visibleChats.length, chatSearchCursor);
  const highlightedChatId = resolveChatSearchHit(visibleChats, chatSearchCursor).hit?.id;

  useEffect(() => {
    setChatSearchCursor(0);
  }, [chatQuery]);

  useEffect(() => {
    setChatSearchCursor((at) => clampChatSearchCursor(visibleChats.length, at));
  }, [visibleChats.length]);

  useEffect(() => {
    if (!chatSearchActive || !highlightedChatId) return;
    chatRowRefs.current[highlightedChatId]?.scrollIntoView({ block: "nearest" });
  }, [chatSearchActive, highlightedChatId]);

  const activeStoredChat = activeChat ? chats.find((chat) => chat.id === activeChat) : undefined;
  const conversationTitle = activeStoredChat && !isAutoChatTitle(activeStoredChat.title, activeStoredChat.messages)
    ? activeStoredChat.title
    : messages.length === 0
      ? "New conversation"
      : chatTitleFromMessages(messages, "New conversation");
  // The next request is the transcript plus the composer text, or the transcript up to an edited
  // prompt. Show that exact preview, so the estimate does not change meaning the moment it sends.
  const contextHasDraft = hasSendableMessage(input, pendingImage);
  const contextDraft: Msg = { role: "user", content: input.trim(), image: pendingImage ?? undefined };
  const contextPreview: Msg[] = contextHasDraft
    ? editAt !== null
      ? [...messages.slice(0, editAt), contextDraft]
      : [...messages, contextDraft]
    : messages;
  const contextSteps = contextPreview.reduce((n, m) => n + (m.tools?.length ?? 0), 0);
  const contextTokenEstimate = contextTokens(contextPreview);
  // The provider's published window, when it has one, so the meter says how full the request is.
  const contextWindowTokens = settings?.modelContext;
  const contextWindowLabel = contextLabel(contextWindowTokens).replace(" context", "");
  const studioView = studioStatus(studioInfo);
  const agentState = streaming
    ? { tone: "working", label: "Working" }
    : approvals.length > 0 || questions.length > 0
      ? { tone: "waiting", label: "Waiting on you" }
      : !settings?.model
        ? { tone: "needs", label: "No model" }
        : studioView.connected
          ? { tone: "linked", label: "Studio linked" }
          : studioView.pill
            ? { tone: "linking", label: studioView.pill }
            : { tone: "solo", label: "Chat only" };
  const editReplaceCount = editAt === null ? 0 : Math.max(0, messages.length - editAt - 1);
  const editedMessage = editAt === null ? undefined : messages[editAt];
  const editImageMissing = Boolean(editedMessage?.image && !editedMessage.image.dataUrl);
  const editHasLaterTools = editAt !== null && messages.slice(editAt + 1).some(
    (m) => m.role === "assistant" && (m.tools?.length ?? 0) > 0,
  );
  return (
    <div
      className="shell"
      style={
        {
          gridTemplateColumns: `52px ${showSidebarNow ? sidebarW : 0}px 1fr`,
          "--sidebar-w": `${sidebarW}px`,
        } as React.CSSProperties
      }
    >
      <nav className="rail" aria-label="Main">
        <div className="rail-logo" title="StudioForge AI"><img src={studioforgeIcon} alt="" /></div>
        <button className={`rail-btn ${view === "chat" ? "active" : ""}`} onClick={newChat} aria-label="New chat" title={`New chat (${shortcutText("Ctrl", "N")})`}><Icon name="plus" /></button>
        <span className="rail-gap" />
        <button className={`rail-btn ${view === "account" ? "active" : ""}`} onClick={() => setView("account")} aria-label="Account" title="Account"><Icon name="user" /></button>
        <button
          className={`rail-btn ${showSidebarNow ? "active" : ""}`}
          onClick={() => patchShell({ showSidebar: !showSidebar })}
          aria-label="Toggle sidebar"
          disabled={!sidebarHasRoom}
          title={sidebarHasRoom ? `Show or hide the sidebar (${shortcutText("Ctrl", "B")})` : "Widen the window to show the sidebar"}
        ><Icon name="panel-left" /></button>
        <button className={`rail-btn ${view === "settings" ? "active" : ""}`} onClick={() => setView("settings")} aria-label="Settings" title="Settings"><Icon name="settings" /></button>
        <button className="rail-btn" onClick={() => setShowShortcuts(true)} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)"><Icon name="keyboard" /></button>
      </nav>

      {showSidebarNow && <aside className="sidebar" aria-label="Sidebar">
        <button className="side-item primary new-chat" onClick={newChat}><Icon name="plus" size={15} />New chat</button>
        <div className="side-label"><Icon name="message" size={11} />Chats</div>
        {chats.length > 0 && (
          <div className="search-field chat-search-field">
            <Icon name="search" size={13} />
            <input
              ref={chatSearchRef}
              className="input chat-search"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={chatQuery}
              onChange={(e) => {
                setChatQuery(e.target.value);
                setChatSearchCursor(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  clearChatSearch();
                  return;
                }
                if (!chatSearchActive || visibleChats.length === 0) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  setChatSearchCursor((at) => stepChatSearchCursor(visibleChats.length, at, delta));
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  const target = resolveChatSearchHit(visibleChats, chatSearchCursor).hit;
                  if (target) openChat(target);
                }
              }}
              placeholder={`Search chats (${shortcutText("Ctrl", "K")})`}
              aria-label="Search and switch chats"
              aria-controls="chat-list"
              aria-activedescendant={chatSearchActive && highlightedChatId ? `chat-option-${highlightedChatId}` : undefined}
            />
            {chatQuery && (
              <button
                type="button"
                className="chat-search-clear"
                aria-label="Clear chat search"
                title="Clear search"
                onClick={clearChatSearch}
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
        )}
        {chats.length === 0 && <div className="muted small pad-x">No chats yet</div>}
        <div className="chat-list" id="chat-list">
          {visibleChats
            .map((c, chatIndex) => (
              <div
                key={c.id}
                ref={(node) => { chatRowRefs.current[c.id] = node; }}
                className={`chat-item ${activeChat === c.id ? "on" : ""} ${pinnedIds.has(c.id) ? "pinned" : ""} ${chatSearchActive && chatIndex === highlightedChatIndex ? "cursor" : ""} ${confirmDelete === c.id ? "confirming" : ""}`}
              >
                {confirmDelete === c.id ? (
                  <div className="chat-confirm" role="group" aria-label={`Delete ${c.title}`}>
                    <span className="truncate">Delete this chat?</span>
                    <button className="btn danger small-btn" onClick={() => removeChat(c.id)}><Icon name="trash" size={13} />Delete</button>
                    <button className="btn ghost small-btn" onClick={() => setConfirmDelete(null)}><Icon name="x" size={13} />Cancel</button>
                  </div>
                ) : renamingChat === c.id ? (
                  <form
                    className="chat-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      commitRename(c.id);
                    }}
                  >
                    <input
                      autoFocus
                      value={renameDraft}
                      maxLength={120}
                      aria-label={`Rename ${c.title}`}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onFocus={(event) => event.currentTarget.select()}
                      onBlur={() => commitRename(c.id)}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.preventDefault();
                        event.stopPropagation();
                        cancelRename();
                      }}
                    />
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      className={`chat-open ${chatHitById.get(c.id)?.snippet ? "has-snippet" : ""}`}
                      id={`chat-option-${c.id}`}
                      onClick={() => openChat(c)}
                      onDoubleClick={() => startRename(c)}
                      title={`${c.title} · double-click to rename`}
                    >
                      <span className="chat-open-title">{c.title}</span>
                      {chatHitById.get(c.id)?.snippet && (
                        <span className="chat-open-snippet">{chatHitById.get(c.id)?.snippet}</span>
                      )}
                    </button>
                    <button
                      className={`chat-pin ${pinnedIds.has(c.id) ? "on" : ""}`}
                      aria-label={pinnedIds.has(c.id) ? `Unpin chat ${c.title}` : `Pin chat ${c.title}`}
                      aria-pressed={pinnedIds.has(c.id)}
                      title={pinnedIds.has(c.id) ? "Unpin chat" : "Pin chat"}
                      onClick={() => togglePin(c.id)}
                    >
                      <Icon name="pin" size={12} />
                    </button>
                    <button
                      className="chat-edit"
                      aria-label={`Rename chat ${c.title}`}
                      title="Rename chat"
                      onClick={() => startRename(c)}
                    >
                      <Icon name="pencil" size={12} />
                    </button>
                    <span className="chat-time">{timeAgo(c.updatedAt)}</span>
                    <button
                      className="chat-del"
                      aria-label={`Delete chat ${c.title}`}
                      title="Delete chat"
                      onClick={() => setConfirmDelete(c.id)}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  </>
                )}
              </div>
            ))}
          {chats.length > 0 && visibleChats.length === 0 && (
            <div className="chat-search-empty">
              <span className="muted small">No chat matches “{chatQuery.trim()}”.</span>
              <button type="button" className="btn ghost small-btn" onClick={clearChatSearch}>Clear search</button>
            </div>
          )}
        </div>
        <div className="side-label"><Icon name="sliders" size={11} />Model</div>
        <div className="side-item static">
          <span className={`dot ${settings?.model ? "ok" : "warn"}`} />
          <span className="truncate">{settings?.model ? modelLabel : "Choose a free model"}</span>
        </div>
        <button className="side-item" onClick={() => { setGeneratorError(""); setView("generator"); }}><Icon name="cube" size={15} />3D Model Generator</button>
        <button className="side-item" onClick={() => setView("training")}><Icon name="activity" size={15} />Trainer</button>
        <button className="side-item" onClick={() => setView("skills")}><Icon name="sparkles" size={15} />Skills</button>
        <button className="side-item" onClick={() => setView("settings")}><Icon name="settings" size={15} />Settings</button>
        <div className="side-label"><Icon name="trophy" size={11} />Community</div>
        <button className="side-item" onClick={() => setView("account")}>
          <Icon name="user" size={15} />Account
          <span className="side-value">{accountSignedIn ? "Signed in" : "Sign in"}</span>
        </button>
        <button className="side-item" onClick={() => setView("leaderboards")}><Icon name="trophy" size={15} />Leaderboards</button>
        <button className="side-item" onClick={() => setView("donations")}>
          <Icon name="heart" size={15} />Donations
          {loadSponsorTotal() > 0 && <span className="side-value">${loadSponsorTotal().toLocaleString()}</span>}
        </button>
        <div className="side-label"><Icon name="plug" size={11} />Roblox Studio</div>
        <button
          type="button"
          className={`side-item side-studio${studioOk ? " on" : ""}`}
          onClick={openStudioPanel}
          aria-haspopup="dialog"
          title={studioOk ? `${studioInfo.name ?? "Connected"} · Roblox Studio connection` : studioInfo.message ?? "Roblox Studio connection"}
        >
          <span className={`dot ${studioView.tone}`} />
          <span className="truncate">{studioView.sidebar}</span>
        </button>
        {!studioOk && studioInfo.status === "error" && studioInfo.message && (
          <button type="button" className="side-studio-error muted small" onClick={openStudioPanel} title={studioInfo.hint ?? studioInfo.message}>
            {studioInfo.message}
          </button>
        )}
        <ForgeStreakBar streak={streak} onOpen={() => setShowStreak(true)} />
      </aside>}

      <main className="chat">
        {view === "models" && (
          <>
            <TrainingCard />
            <ModelMenu
              settings={settings}
              settingsError={settingsError}
              onRetry={reload}
              onClose={closeModels}
              onSelected={reload}
              onThinking={changeThinking}
              onUltracode={changeUltracode}
            />
          </>
        )}

        {view === "skills" && <SkillsPanel onClose={() => setView("chat")} />}

        {view === "training" && <TrainingMonitor />}

        {view === "donations" && (
          <DonationsPanel
            onUnlocked={unlockSponsorThemes}
            onOpenLeaderboards={() => setView("leaderboards")}
          />
        )}

        {view === "leaderboards" && (
          <LeaderboardsPanel
            ownedThemes={effectiveOwnedThemes}
            signedIn={accountSignedIn}
            onOpenDonations={() => setView("donations")}
            onOpenAccount={(startSignIn) => {
              setView("account");
              if (startSignIn) setSignInSignal((value) => value + 1);
            }}
          />
        )}

        {view === "account" && (
          <AccountPanel
            ownedThemes={effectiveOwnedThemes}
            signInSignal={signInSignal}
            onSignInOpened={() => setSignInSignal(0)}
            onChanged={() => { refreshAccount(); reload(); }}
            onOpenLeaderboards={() => setView("leaderboards")}
            onOpenDonations={() => setView("donations")}
          />
        )}

        {view === "settings" && (
          <SettingsPanel
            accountSignedIn={accountSignedIn}
            ownedThemes={effectiveOwnedThemes}
            onThemeRedeem={redeemTheme}
            onClose={() => {
              setView("chat");
              reload();
            }}
            onChanged={reload}
            theme={theme}
            themeId={themeId}
            onThemeChange={setTheme}
            onAppearanceChange={setThemeAppearance}
          />
        )}

        {view === "generator" && (
          <section className="model-generator" aria-labelledby="generator-title">
            <div className="generator-workspace">
              <header className="generator-header">
                <div>
                  <div className="generator-eyebrow">STUDIOFORGE LABS <span> / </span> 3D MODELER</div>
                  <h1 id="generator-title">Sculpt a Roblox mesh</h1>
                  <p className="muted">Forge 3D, built in. The prompt is read into a deliberate part plan — proportions, layered materials, a closed surface — then meshed and texture-baked on this PC. No download and no API key: the local shape and trained material models do the work; a subject outside the built-in knowledge still gets a planned object rather than a blob. Ask for any subject as a character, or press Rig after a build.</p>
                </div>
                <div className="generator-engine generator-engine-single" role="status" aria-label="Mesh engine: Forge 3D">
                  <span className="generator-engine-active">Forge 3D</span>
                  <span className="generator-engine-runtime">
                    {trainedInfo?.installed ? `${trainedInfo.steps.toLocaleString()} steps · ${trainedSource}` : "built in · trained models"}
                  </span>
                </div>
              </header>

              {meshPreview && !meshIsStale ? (
                <MeshPreview
                  glb={meshPreview.glb}
                  buildKey={meshPreview.buildKey}
                  size={meshPreview.size}
                />
              ) : (
                <div className="generator-preview-empty">
                  <span className="generator-preview-icon"><Icon name="cube" size={30} /></span>
                  <strong>{meshIsStale ? "Preview hidden" : meshResult ? "Your mesh is ready to save" : "Your mesh will appear here"}</strong>
                  <span>{meshIsStale ? "The settings changed since this build. Rebuild the mesh to preview it." : meshResult ? "Too large to preview here. Use Save a copy, then open the .glb in Studio." : "Describe a model to start."}</span>
                </div>
              )}

              <div className="generator-layout">
                <div className="generator-create-panel">
                  <div className="generator-panel-head">
                    <div><span className="generator-step">01</span><h2>Describe your mesh</h2></div>
                    <span className="generator-text-mode"><Icon name={meshReference ? "image" : "sparkles"} size={14} /> {meshReference ? "Image to mesh" : "Text to mesh"}</span>
                  </div>
                  <label className="generator-field">
                    <span className="sr-only">Mesh description</span>
                    <textarea
                      className="textarea generator-input"
                      value={modelDescription}
                      onChange={(event) => {
                        setModelDescription(event.target.value);
                        setGeneratorError("");
                        setMeshBlockedBrief(null);
                        // The viewport shows the last built model, not a live prompt render. Keeping
                        // it under a newly edited prompt made a door request look like the previous
                        // chair. Clear it so every visible model belongs to the current prompt.
                        setMeshPreview(null);
                        setMeshResult(null);
                      }}
                      placeholder="Describe a Roblox asset: a golden sword, a red dragon, or a pizza as a character…"
                      maxLength={800}
                      rows={7}
                      disabled={generatingMesh}
                      aria-label="Describe the 3D mesh to create"
                    />
                    <span className="generator-prompt-meta"><span>Include the silhouette, materials and defining features.</span><span>{modelDescription.length}/800</span></span>
                  </label>
                  <div className="generator-reference">
                    <div className="generator-reference-head">
                      <span><Icon name="image" size={13} /> Image <small>{meshMultiView ? "optional · up to 4 views" : "optional · single image"}</small></span>
                      <span>{meshMultiView && meshReferences.length ? `${meshReferences.length}/4 views · 20 MB max each` : "PNG, JPG, WebP or GIF · 20 MB max each"}</span>
                    </div>
                    {meshMultiView ? (
                      <>
                        <button
                          type="button"
                          className={`generator-dropzone ${meshDragActive ? "is-dragging" : ""}`}
                          onClick={() => void attachMeshReference()}
                          onDragOver={dragMeshReferences}
                          onDragEnter={dragMeshReferences}
                          onDragLeave={leaveMeshReferences}
                          onDrop={dropMeshReferences}
                          disabled={generatingMesh || pickingMeshReference}
                          aria-label="Add reference views by clicking, dropping or pasting"
                        >
                          <span className="generator-dropzone-icon"><Icon name="image" size={24} /></span>
                          <strong>{pickingMeshReference ? "Opening the image picker…" : "Click / Drag & Drop / Paste Image"}</strong>
                          <span>Supported formats: .png, .jpg, .jpeg, .webp, .gif</span>
                          <span>Max size: 20MB</span>
                        </button>
                        <div className="generator-reference-slots" data-single="false">
                          {MESH_VIEWS.map((view) => {
                            const ref = meshReferences.find((entry) => entry.view === view) ?? null;
                            const label = view.charAt(0).toUpperCase() + view.slice(1);
                            return ref ? (
                              <div
                                className="generator-reference-slot is-filled"
                                key={view}
                                onDragOver={dragMeshReferences}
                                onDragEnter={dragMeshReferences}
                                onDragLeave={leaveMeshReferences}
                                onDrop={(event) => dropMeshReferences(event, view)}
                              >
                                <button
                                  type="button"
                                  className="generator-reference-slot-pick"
                                  onClick={() => void attachMeshReference(view)}
                                  disabled={generatingMesh || pickingMeshReference}
                                  title={`Replace the ${label.toLowerCase()} view`}
                                >
                                  <img src={ref.dataUrl} alt={`${label} reference: ${ref.name}`} />
                                </button>
                                <div className="generator-reference-slot-meta">
                                  <span className="generator-reference-slot-label">{label}</span>
                                  <button
                                    type="button"
                                    className="generator-reference-slot-remove"
                                    onClick={() => removeMeshReference(ref.id)}
                                    disabled={generatingMesh}
                                    aria-label={`Remove the ${label.toLowerCase()} reference`}
                                    title="Remove this image"
                                  ><Icon name="x" size={11} /></button>
                                </div>
                              </div>
                            ) : (
                              <button
                                type="button"
                                className="generator-reference-slot-empty"
                                key={view}
                                onClick={() => void attachMeshReference(view)}
                                onDragOver={dragMeshReferences}
                                onDragEnter={dragMeshReferences}
                                onDragLeave={leaveMeshReferences}
                                onDrop={(event) => dropMeshReferences(event, view)}
                                disabled={generatingMesh || pickingMeshReference}
                                title={`Add the ${label.toLowerCase()} view`}
                              >
                                <span className="generator-reference-slot-plus"><Icon name="plus" size={16} /></span>
                                <span className="generator-reference-slot-label">{label}</span>
                                <small>Add view</small>
                              </button>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <div
                        className={`generator-reference-single ${meshDragActive ? "is-dragging" : ""}`}
                        onDragOver={dragMeshReferences}
                        onDragEnter={dragMeshReferences}
                        onDragLeave={leaveMeshReferences}
                        onDrop={(event) => dropMeshReferences(event, "front")}
                      >
                        {meshReference ? (
                          <>
                            <button
                              type="button"
                              className="generator-reference-single-pick"
                              onClick={() => void attachMeshReference("front")}
                              disabled={generatingMesh || pickingMeshReference}
                              title="Replace the reference image"
                            >
                              <img src={meshReference.dataUrl} alt={`Image reference: ${meshReference.name}`} />
                            </button>
                            <span className="generator-reference-single-copy">
                              <strong title={meshReference.name}>{meshReference.name}</strong>
                              <small>Click, drop or paste to replace · 20 MB max</small>
                            </span>
                            <button
                              type="button"
                              className="generator-reference-slot-remove"
                              onClick={() => removeMeshReference(meshReference.id)}
                              disabled={generatingMesh}
                              aria-label="Remove the reference image"
                              title="Remove this image"
                            ><Icon name="x" size={11} /></button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="generator-reference-single-add"
                            onClick={() => void attachMeshReference()}
                            disabled={generatingMesh || pickingMeshReference}
                          >
                            <span className="generator-reference-slot-plus"><Icon name="plus" size={16} /></span>
                            <span className="generator-reference-single-copy">
                              <strong>{pickingMeshReference ? "Opening the image picker…" : "Add a reference image"}</strong>
                              <small>Click, drag & drop or paste · PNG, JPG, WebP, GIF · 20 MB</small>
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                    <div className="generator-reference-foot">
                      <span className="generator-multiview-copy">
                        <strong>Multi-view</strong>
                        <small>
                          {meshMultiView
                            ? "Front, right, back and left carve the depth and paint each side."
                            : "Single image. Turn Multi-view on to add front, right, back and left views."}
                        </small>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={meshMultiView}
                        aria-label="Use multiple reference views"
                        className={`generator-multiview-switch ${meshMultiView ? "is-on" : ""}`}
                        onClick={() => setMeshMultiView((value) => !value)}
                        disabled={generatingMesh}
                      ><span /></button>
                    </div>
                  </div>
                  <div className="generator-examples">
                    <div className="generator-examples-head"><span>Need inspiration?</span><span>Try a prompt</span></div>
                    <div className="generator-example-list">
                      {[
                        "a golden sword with a ruby gem",
                        "a red dragon with horns and folded wings",
                        "a cozy wooden cottage with a red roof and lanterns",
                        "a stone golem with mossy shoulders",
                      ].map((example, index) => (
                        <button key={example} className="generator-example" disabled={generatingMesh} onClick={() => {
                          setModelDescription(example);
                          setGeneratorError("");
                          setMeshCanceled(false);
                          setMeshPreview(null);
                          setMeshResult(null);
                        }}>
                          <span className="generator-example-index">0{index + 1}</span><span>{example}</span><span aria-hidden="true">↗</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="generator-result-note">
                    <span className="generator-info-mark">i</span>
                    <span>Built and painted. Save the .glb, or insert it into the open place with no upload.</span>
                  </div>
                  <div className="generator-ai-note">
                    <span className="muted small">
                      {trainedInfo?.installed
                        ? `${FORGE_3D_NAME} · ${trainedInfo.steps.toLocaleString()} trained steps · local inference`
                        : `${FORGE_3D_NAME} · bundled local weights`}
                    </span>
                    <span className="generator-badge">StudioForge Model</span>
                  </div>
                  {meshProgress && (
                    <div className="generator-progress" role="status" aria-live="polite">
                      <div className="generator-progress-head">
                        <span>{meshProgress.message}</span>
                        <span>{Math.round(meshProgress.progress)}%</span>
                      </div>
                      <div className="generator-progress-track">
                        <span style={{ width: `${Math.max(4, Math.min(100, meshProgress.progress))}%` }} />
                      </div>
                    </div>
                  )}
                  {generatorError && <div className="generator-error" role="status">{generatorError}</div>}
                  {meshCanceled && (
                    <div className="generator-result-note" role="status">
                      <span className="generator-info-mark">i</span>
                      <span>Build stopped. Nothing was saved.</span>
                    </div>
                  )}
                  {meshApiBlocked && (
                    <div className="generator-result-note">
                      <span className="generator-info-mark">!</span>
                      <span>Studio's EditableMesh API is off. Enable <strong>Allow Mesh / Image APIs</strong> in Game Settings → Security, then retry. Or save the .glb and import it.</span>
                    </div>
                  )}
                  {meshResult && (
                    <div className={`generator-result ${meshResult.inserted ? "" : "generator-result-partial"}`}>
                      <div className="generator-result-head">
                        <Icon name="cube" size={16} />
                        <strong>{meshResult.inserted ? `Roblox ${robloxClass} created` : meshResult.engine === "offline" ? "Forge 3D ready" : "Roblox mesh ready"}</strong>
                      </div>
                      <div className="generator-result-path">
                        {meshResult.message ?? `${meshResult.subject ?? "Forge 3D"} · ${meshResult.triangles.toLocaleString()} triangles · ${Math.round(meshResult.bytes / 1024)} KB`}
                      </div>
                      <div className="generator-result-meta">
                        <span>{meshResult.subject ?? "Forge 3D"}</span>
                        <span>{meshResult.triangles.toLocaleString()} / 20k tris</span>
                        {meshResult.quads !== undefined && <span>{meshResult.quads.toLocaleString()} quads</span>}
                        {meshResult.vertices !== undefined && <span>{meshResult.vertices.toLocaleString()} verts</span>}
                        {meshResult.model && <span>{meshResult.model}</span>}
                        {meshResult.size.x > 0 && <span>{meshStuds} studs</span>}
                        {meshResult.materials?.[0] && <span>{meshResult.materials[0].material}</span>}
                      </div>
                      {meshResult.notes && meshResult.notes.length > 0 && (
                        <ul className="generator-result-notes">
                          {meshResult.notes.map((note, index) => <li key={index}>{note}</li>)}
                        </ul>
                      )}
                      {meshResult.inserted
                        ? <div className="generator-result-warning">Find it in {meshResult.insertAs === "tool" ? "StarterPack — equip it from the Backpack" : "Workspace.GeneratedMeshes"}. One MeshPart, welded topology{meshResult.attachments?.length ? `, ${meshResult.attachments.join(" + ")}` : ""}.</div>
                        : meshResult.engine === "offline"
                          ? <div className="generator-result-warning">{meshResult.painted ? "Built and painted from the reference" : "Built on this PC"}{meshResult.textured ? ", with base colour, normal, AO and metallic-roughness maps." : "."} Press “Insert {robloxClass} in Studio” to place it with no upload, or save the .glb.</div>
                          : <div className="generator-result-warning">Saved to your output folder. Press “Insert {robloxClass} in Studio”, or run the matching .luau script.</div>}
                      {meshResult.engine === "offline" && meshResult.textureRequested && !meshResult.textured && (
                        <div className="generator-result-warning">
                          Texture was requested, but the local surface bake did not produce maps. The GLB keeps its vertex colours; rebuild or check the texture runtime.
                        </div>
                      )}
                      {meshResult.insertAs === "accessory" && meshResult.triangles > 4_000 && (
                        <div className="generator-result-warning">
                          UGC accessories cap at 4,000 triangles. Use Game-ready or retopologize before publishing as UGC.
                        </div>
                      )}
                      {meshResult.referenceName && (
                        <div className="generator-result-warning">
                          Uploaded reference: <strong>{meshResult.referenceName}</strong> — used to shape this build's silhouette and colour.
                        </div>
                      )}
                      {meshResult.reference && (
                        <div className="generator-result-warning">
                          Reference: {meshResult.reference.title} ({meshResult.reference.source}) — {meshResult.reference.description || meshResult.reference.extract.slice(0, 180)}
                        </div>
                      )}
                      {meshResult.textureQa && (
                        <div className="generator-result-warning">
                          Texture QA: {meshResult.textureQa.ok ? "clean" : meshResult.textureQa.issues.join(", ")} · {meshResult.textureQa.uvTriangles.toLocaleString()} / {meshResult.textureQa.triangles.toLocaleString()} triangles · {meshResult.textureQa.charts} UV charts · worst stretch {meshResult.textureQa.maxStretch.toFixed(2)}×.
                          {meshResult.textureQa.overlapRatio !== undefined ? ` Overlap ${meshResult.textureQa.overlapRatio.toFixed(2)}×.` : ""}
                        </div>
                      )}
                      {meshResult.visualQa && (
                        <div className="generator-result-warning">
                          Visual review: {meshResult.visualQa.fixed.length
                            ? `${meshResult.visualQa.fixed.join("; ")}. Score ${Math.round(meshResult.visualQa.score * 100)}%${meshResult.visualQa.issues.length ? ` · ${meshResult.visualQa.issues.length} visible issue${meshResult.visualQa.issues.length === 1 ? "" : "s"} remain` : ""}.`
                            : `six rendered views clean${meshResult.visualQa.score >= 0.98 ? "" : ` (score ${Math.round(meshResult.visualQa.score * 100)}%)`}.`}
                        </div>
                      )}
                      {meshResult.textureDiagnostic && (
                        <div className="generator-result-diagnostic">
                          <span>UV diagnostic</span>
                          <img src={`data:image/png;base64,${meshResult.textureDiagnostic}`} alt="UV coverage diagnostic: charts coloured, collapsed UVs red" />
                        </div>
                      )}
                      {meshResult.texturePreview && (
                        <div className="generator-result-diagnostic">
                          <span>Baked albedo</span>
                          <img src={`data:image/png;base64,${meshResult.texturePreview}`} alt="Baked albedo embedded in the exported GLB" />
                        </div>
                      )}
                      {meshResult.savedPath && <div className="generator-result-path">Saved {meshResult.savedPath}</div>}
                      {meshResult.outputPath && (
                        <div className="generator-result-output">
                          <div className="generator-result-path" title={meshResult.outputPath}>Saved automatically · {meshResult.outputPath}</div>
                          <div className="generator-result-actions">
                            <button type="button" className="generator-reveal" onClick={() => void sf.mesh.reveal(meshResult.outputPath!)}><Icon name="folder" size={12} />Show output</button>
                            {meshResult.scriptPath && (
                              <button type="button" className="generator-reveal" onClick={() => void sf.mesh.reveal(meshResult.scriptPath!)}><Icon name="file" size={12} />Show Studio script</button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {meshResult?.brief && meshResult.id && meshResult.engine === "offline" && (
                    <MeshBriefCard brief={meshResult.brief} meshId={meshResult.id} />
                  )}
                  {meshBlockedBrief && <MeshBriefCard brief={meshBlockedBrief} />}
                  <div className="generator-actions">
                    <button className="btn primary generator-submit" onClick={() => void buildMesh()} disabled={(!meshPrompt && !meshReference) || generatingMesh}>
                      <Icon name={generatingMesh ? "loader" : "cube"} size={16} />
                      {generatingMesh
                        ? "Running the draft, revision and texture passes…"
                        : meshResult ? "Rebuild mesh" : meshReference ? "Build from image" : "Build mesh"}
                      <span aria-hidden="true">→</span>
                    </button>
                    {meshResult?.id && !generatingMesh && (
                      <div className="generator-edit-row">
                        <input
                          type="text"
                          className="generator-edit-input"
                          value={meshEditNote}
                          onChange={(event) => setMeshEditNote(event.target.value)}
                          onKeyDown={(event) => { if (event.key === "Enter") void editMesh(); }}
                          placeholder="Edit the mesh with words: taller, 30% bigger, red, smoother, mirror, turn around…"
                          maxLength={200}
                          disabled={editingMesh || insertingMesh || riggingMesh}
                          aria-label="Describe how to change the mesh"
                        />
                        <button
                          type="button"
                          className="btn generator-submit generator-edit-apply"
                          onClick={() => void editMesh()}
                          disabled={!meshEditNote.trim() || editingMesh || insertingMesh || riggingMesh}
                          title="Change the whole model in place: size, colour, rotation, mirror or smoothing"
                        >
                          <Icon name={editingMesh ? "loader" : "pencil"} size={16} />
                          {editingMesh ? "Editing mesh…" : "Edit mesh"}
                        </button>
                      </div>
                    )}
                    {meshResult && !meshResult.inserted && (meshResult.engine === "local" || meshResult.engine === "offline") && (
                      <button className="btn primary generator-submit" onClick={() => void insertMesh()} disabled={insertingMesh || meshIsStale}>
                        <Icon name={insertingMesh ? "loader" : "cube"} size={16} />
                        {insertingMesh ? `Creating ${robloxClass}…` : `Insert ${robloxClass} in Studio`}
                      </button>
                    )}
                    {meshResult?.id && (
                      <button
                        className="btn generator-submit generator-humanoid"
                        onClick={() => void makeRig()}
                        disabled={generatingMesh || insertingMesh || riggingMesh}
                        title={meshResult.family === "humanoid" ? "Rebuild this rig-ready body from the full anatomy recipe" : "Rebuild this subject as a rig-ready character"}
                      >
                        <Icon name={riggingMesh ? "loader" : "sparkles"} size={16} />
                        {riggingMesh ? "Building rig…" : meshResult.family === "humanoid" ? "Re-rig" : "Rig"}
                      </button>
                    )}
                    {meshResult?.id && (
                      <label className="generator-export-format" title="Save the baked UV mesh and its maps">
                        <span>Format</span>
                        <select value={meshExportFormat} onChange={(event) => setMeshExportFormat(event.target.value as "glb" | "obj" | "fbx")}>
                          <option value="glb">GLB · embedded maps</option>
                          <option value="obj">OBJ · sidecar textures</option>
                          <option value="fbx">FBX · sidecar textures</option>
                        </select>
                      </label>
                    )}
                    {meshResult?.id && (
                      <button className="btn generator-submit generator-save" onClick={() => void saveMesh()}>
                        <Icon name="download" size={16} /> Save {meshExportFormat.toUpperCase()}
                      </button>
                    )}
                  </div>
                  {meshIsStale && <div className="generator-result-note"><span className="generator-info-mark">i</span><span>The prompt, detail or engine changed since this preview. Rebuild the mesh before using it.</span></div>}
                </div>

                <aside className="generator-settings" aria-label="Mesh settings">
                  <div className="generator-panel-head"><div><span className="generator-step">02</span><h2>Mesh settings</h2></div></div>

                  <fieldset className="generator-setting-group">
                    <legend>Model style</legend>
                    <p className="generator-setting-hint">Smooth is the trained surface model; Brick is the block head, built from merged cubes.</p>
                    <div className="generator-option-list" role="radiogroup" aria-label="Model style">
                      {([
                        ["smooth", "Smooth", "Trained surface · the main model"],
                        ["block", "Brick", "Trained block head · Brick Maker look"],
                      ] as const).map(([style, label, hint]) => (
                        <button key={style} type="button" role="radio" aria-checked={meshStyle === style} className={`generator-option ${meshStyle === style ? "selected" : ""}`} disabled={generatingMesh} onClick={() => setMeshStyle(style)}>
                          <span className="generator-radio" aria-hidden="true" />
                          <span className="generator-option-copy"><strong>{label}</strong><small>{hint}</small></span>
                          {style === "smooth" && <span className="generator-recommended">DEFAULT</span>}
                        </button>
                      ))}
                    </div>
                  </fieldset>

                  <fieldset className="generator-setting-group">
                    <legend>Texture</legend>
                    <p className="generator-setting-hint">On by default. Bakes geometry-aware base colour, normal, AO and metallic-roughness maps with edge wear, cavity grime and micro-normal detail, so the mesh does not export as plain vertex colour. Auto matches map size to this PC's CPU, RAM and free disk; manual 4096 is a final-pass option and takes longer.</p>
                    <div className="generator-option-list">
                      <button type="button" role="switch" aria-checked={meshTexture} className={`generator-option ${meshTexture ? "selected" : ""}`} disabled={generatingMesh} onClick={toggleMeshTexture}>
                        <span className="generator-radio" aria-hidden="true" />
                        <span className="generator-option-copy"><strong>{meshTexture ? "Textured" : "Texture off"}</strong><small>{meshTexture ? "Geometry-aware PBR · click to turn off" : "Vertex colours only · click to turn back on"}</small></span>
                        <span className="generator-recommended">{meshTexture ? "ON" : "OFF"}</span>
                      </button>
                    </div>
                    <div className="generator-texture-controls" aria-label="Texture quality controls">
                      <div className="generator-texture-row">
                        <span>Settings</span>
                        <div className="generator-resolution" role="radiogroup" aria-label="Texture settings mode">
                          <button type="button" role="radio" aria-checked={textureAuto} className={textureAuto ? "selected" : ""} disabled={generatingMesh || !meshTexture} onClick={() => chooseTextureMode(true)}>Auto</button>
                          <button type="button" role="radio" aria-checked={!textureAuto} className={!textureAuto ? "selected" : ""} disabled={generatingMesh || !meshTexture} onClick={() => chooseTextureMode(false)}>Manual</button>
                        </div>
                      </div>
                      {textureAuto && meshTexture && (
                        <div className="generator-texture-auto" title="Chosen from this PC's performance, free disk, the prompt, model style, reference and topology detail.">
                          <strong>Auto-picked for this build</strong>
                          <span>{effectiveTextureSettings.resolution} px · {textureSamples}× sample{textureSamples === 1 ? "" : "s"} · {Math.round(effectiveTextureSettings.materialDetail * 100)}% material detail</span>
                          <small>{meshProfile ? meshProfile.summary : "Checking this PC's CPU, memory and free disk…"}</small>
                          <small>{textureRoughness} · {Math.round(effectiveTextureSettings.realism * 100)}% realism · {Math.round(effectiveTextureSettings.variation * 100)}% variation</small>
                        </div>
                      )}
                      {!textureAuto && (
                        <>
                          <div className="generator-texture-row">
                            <span>Resolution</span>
                            <div className="generator-resolution" role="radiogroup" aria-label="Texture resolution">
                              {[512, 1024, 2048, 4096].map((size) => (
                                <button
                                  key={size}
                                  type="button"
                                  role="radio"
                                  aria-checked={effectiveTextureSettings.resolution === size}
                                  className={effectiveTextureSettings.resolution === size ? "selected" : ""}
                                  disabled={generatingMesh || !meshTexture}
                                  onClick={() => patchTextureSettings({ resolution: size })}
                                >{size}</button>
                              ))}
                            </div>
                          </div>
                          <div className="generator-texture-row">
                            <span>Quality</span>
                            <div className="generator-resolution" role="radiogroup" aria-label="Texture quality">
                              {([["standard", "1×"], ["high", "2×"], ["ultra", "3×"]] as const).map(([quality, label]) => (
                                <button
                                  key={quality}
                                  type="button"
                                  role="radio"
                                  aria-checked={effectiveTextureSettings.quality === quality}
                                  className={effectiveTextureSettings.quality === quality ? "selected" : ""}
                                  disabled={generatingMesh || !meshTexture}
                                  onClick={() => patchTextureSettings({ quality })}
                                >{label}</button>
                              ))}
                            </div>
                          </div>
                          {([
                            ["materialDetail", "Material detail", 0.15, 1, 0.05],
                            ["roughness", "Surface roughness", -0.3, 0.3, 0.05],
                            ["realism", "Realism", 0, 1, 0.05],
                            ["variation", "Texture variation", 0, 1, 0.05],
                          ] as const).map(([key, label, min, max, step]) => (
                            <label key={key} className="generator-texture-range">
                              <span>{label}<b>{key === "roughness" ? `${effectiveTextureSettings[key] > 0 ? "+" : ""}${Math.round(effectiveTextureSettings[key] * 100)}%` : `${Math.round(effectiveTextureSettings[key] * 100)}%`}</b></span>
                              <input
                                type="range"
                                min={min}
                                max={max}
                                step={step}
                                value={effectiveTextureSettings[key]}
                                disabled={generatingMesh || !meshTexture}
                                onChange={(event) => patchTextureSettings({ [key]: Number(event.target.value) } as Partial<TextureSettings>)}
                              />
                            </label>
                          ))}
                        </>
                      )}
                    </div>
                  </fieldset>

                  <fieldset className="generator-setting-group">
                    <legend>Topology detail</legend>
                    <p className="generator-setting-hint">Auto matches detail to this PC's CPU and memory; free disk can lower the texture budget. Pick a size to override it.</p>
                    <div className="generator-option-list" role="radiogroup" aria-label="Mesh detail">
                      <button type="button" role="radio" aria-checked={modelDetailAuto} className={`generator-option ${modelDetailAuto ? "selected" : ""}`} disabled={generatingMesh} onClick={() => setModelDetailAuto(true)}>
                        <span className="generator-radio" aria-hidden="true" />
                        <span className="generator-option-copy">
                          <strong>Auto</strong>
                          <small>{meshProfile ? `${meshProfile.detail} · ${meshProfile.cores} cores · ${Math.round(meshProfile.memoryGb)} GB RAM` : "Checking this PC's performance…"}</small>
                        </span>
                        <span className="generator-recommended">AUTO</span>
                      </button>
                      {([
                        ["Game-ready", "Fastest build · lower detail"],
                        ["Balanced", "Default · 160³ scan · 20k triangle aware"],
                        ["Detailed", "Maximum surface detail · 192³ scan"],
                      ] as const).map(([detail, hint]) => (
                        <button key={detail} type="button" role="radio" aria-checked={!modelDetailAuto && modelDetail === detail} className={`generator-option ${!modelDetailAuto && modelDetail === detail ? "selected" : ""}`} disabled={generatingMesh} onClick={() => { setModelDetail(detail); setModelDetailAuto(false); }}>
                          <span className="generator-radio" aria-hidden="true" />
                          <span className="generator-option-copy"><strong>{detail}</strong><small>{hint}</small></span>
                          {detail === "Balanced" && <span className="generator-recommended">DEFAULT</span>}
                          {detail === "Game-ready" && <span className="generator-recommended">FASTEST</span>}
                        </button>
                      ))}
                    </div>
                  </fieldset>

                  <div className="generator-destination">
                    <div className="generator-destination-icon"><Icon name="cube" size={17} /></div>
                    <div>
                      <strong>Topology</strong>
                      <span>
                        {meshResult?.engine === "offline"
                            ? `${meshResult.parts.toLocaleString()} parts · ${meshResult.triangles.toLocaleString()} tris · ${meshResult.painted && meshResult.textured ? "painted + PBR maps" : meshResult.painted ? "painted" : meshResult.textured ? "textured + PBR maps" : "vertex-coloured"} GLB`
                            : meshResult
                              ? `${(meshResult.vertices ?? 0).toLocaleString()} welded verts · ${(meshResult.faces ?? meshResult.triangles).toLocaleString()} faces${meshResult.quads !== undefined ? ` · ${meshResult.quads.toLocaleString()} quads` : ""}`
                              : "Welded quads · baked vertex colours"}
                      </span>
                    </div>
                  </div>

                  <div className="generator-destination">
                    <div className="generator-destination-icon"><Icon name="panel-right" size={17} /></div>
                    <div><strong>Output</strong><span>{meshResult ? (meshResult.insertAs === "tool" ? "StarterPack · Tool" : meshResult.insertAs === "accessory" ? "Workspace.GeneratedMeshes · Accessory" : "Workspace.GeneratedMeshes · Model") : "Tool / Accessory / Model"}</span></div>
                  </div>

                  <div className="generator-settings-foot">
                    <span className="generator-info-mark">i</span>
                    <div>
                      <span>Everything stays on this PC: the parts, the block grid and the colours.</span>
                      <details className="ui-more">
                        <summary>Pipeline and limits</summary>
                        <div>
                          {"Prompt → trained model on this PC (surface and colours) + subject plan (parts and proportions) → connected blocks → one quad per merged face, with corner occlusion → a coloured GLB."}{" "}
                          Every face is painted from the part that owns it, so the model is coloured all the way around. Detail steps down automatically below Roblox's 20,000 triangle limit.
                        </div>
                      </details>
                    </div>
                  </div>
                </aside>
              </div>
              <footer className="generator-footer">
                <button className="generator-back" onClick={() => setView("chat")}><Icon name="arrow-left" size={13} />Back to chat</button>
                <span>{FORGE_3D_NAME} · this PC · local inference + painted reference · no upload</span>
              </footer>
            </div>
          </section>
        )}

        {view === "chat" && (
          <>
            <ChatHud
              title={conversationTitle}
              model={settings?.model ? modelLabel : "No model selected"}
              agentState={agentState}
              onAgentState={openStudioPanel}
              findOpen={findOpen}
              empty={messages.length === 0}
              pinned={!!activeChat && pinnedIds.has(activeChat)}
              copyState={chatCopy.state}
              onFind={() => (findOpen ? closeFind() : openFind())}
              onCopyChat={() => void copyChat()}
              onTogglePin={() => activeChat && togglePin(activeChat)}
              onNewChat={newChat}
            />

            {findOpen && (
              <FindBar
                inputRef={findInputRef}
                query={findQuery}
                position={findPosition}
                count={findMatches.length}
                onChange={changeFindQuery}
                onStep={stepFind}
                onClose={() => { closeFind(); taRef.current?.focus(); }}
              />
            )}

            <div className="thread" ref={threadRef} onScroll={onThreadScroll} role="region" aria-label="Conversation" aria-busy={streaming}>
              {messages.length === 0 && !skipOnboarding && !settings?.model && (
                <Onboarding
                  model={settings?.model ? settings.modelName || prettyModel(settings.model) : ""}
                  providerName={PROVIDERS.find((p) => p.id === settings?.providerId)?.name ?? "Free provider"}
                  studio={studioInfo}
                  onChooseModel={openModels}
                  onConnectStudio={connectStudio}
                  onSkip={() => {
                    setSkipOnboarding(true);
                    writeSession("sf.skipOnboarding", "1");
                  }}
                />
              )}

              {messages.length === 0 && (skipOnboarding || !!settings?.model) && (
                <div className="empty">
                  <div className={`empty-signal ${studioView.connected ? "linked" : studioView.connecting ? "linking" : "solo"}`} role="status">
                    <span className="empty-signal-dot" aria-hidden="true" />
                    <span>{studioView.empty}</span>
                    <span className="empty-signal-sep" aria-hidden="true" />
                    <span className="empty-signal-model">{settings?.model ? modelLabel : "Choose a model"}</span>
                  </div>
                  <div className="empty-mark" aria-hidden="true"><Icon name="sparkles" size={22} /></div>
                  <div className="empty-title">Send your agent into the game.</div>
                  <p className="empty-sub">
                    Describe the bug, screen or system you want. {ASSISTANT_NAME} reads the place, makes the change,
                    and checks its own work.
                  </p>
                  <MissionDeck onPick={useMission} />
                  <div className="empty-foot">
                    {!settings?.model && (
                      <button className="empty-connect" onClick={openModels}>
                        <Icon name="sliders" size={13} />Choose a model
                      </button>
                    )}
                    {!studioView.connected && (
                      <button
                        className="empty-connect"
                        onClick={studioView.connecting || studioView.failed ? openStudioPanel : connectStudio}
                        title={studioView.failed ? studioInfo.hint ?? studioInfo.message : undefined}
                      >
                        <Icon name={studioView.connecting ? "loader" : "plug"} size={13} />
                        {studioView.connecting ? studioView.sidebar : studioView.failed ? "Studio connection help" : "Connect Studio"}
                      </button>
                    )}
                    <span className="empty-trust">Free models · no billing · your place stays yours</span>
                  </div>
                </div>
              )}
              {messages.map((m, i) =>
                m.role === "user" ? (
                  <UserBubble
                    key={i}
                    index={i}
                    message={m}
                    onEdit={!streaming && editAt === null ? () => beginEdit(i) : undefined}
                    editing={editAt === i}
                    highlighted={findCurrentIndex === i}
                    findMatch={findMatchFor(i)}
                  />
                ) : (
                  <div key={i} className={`turn-row ${findMatchFor(i) ? "find-hit" : ""} ${findCurrentIndex === i ? "find-match" : ""}`} data-message-index={i} aria-current={findCurrentIndex === i ? "true" : undefined}>
                    <Turn
                      data={m}
                      streaming={streaming && i === messages.length - 1}
                      now={now}
                      // Only the latest reply can be retried without losing later conversation.
                      onRetry={!streaming && i === messages.length - 1 ? retry : undefined}
                      onSwitchModel={!streaming && i === messages.length - 1 ? openModels : undefined}
                      onConnectStudio={!streaming && i === messages.length - 1 ? openStudioPanel : undefined}
                      onBranch={!streaming && !reqId.current && editAt === null && approvals.length === 0 && questions.length === 0 ? branchAt : undefined}
                      messageIndex={i}
                      findMatch={findMatchFor(i)}
                      keepLiveWorkOpen={forgeSelected}
                    />
                  </div>
                ),
              )}
              <div ref={endRef} />
            </div>

            {!atBottom && !findOpen && messages.length > 0 && (
              <button type="button" className="jump-btn" onClick={jumpToLatest} aria-label="Jump to latest message">
                <Icon name="chevron-down" size={13} />Latest
              </button>
            )}

            {(approvals.length > 0 || questions.length > 0) && (
              <div className="approval-stack" aria-live="assertive">
                {questions.map((q) => (
                  <AskCard
                    key={q.questionId}
                    q={q}
                    onAnswer={(answer) => void answerQuestion(q, answer)}
                    onDismiss={() => void answerQuestion(q, "")}
                  />
                ))}
                {approvals.map((a) => (
                  <div className="approval-card" role="alert" key={a.approvalId}>
                    <div className="approval-head">
                      <span className="approval-title">Needs your approval</span>
                      <span className="chip warn">{a.label}</span>
                    </div>
                    <div className="approval-summary">{a.summary}</div>
                    <div className="approval-note">Nothing in Studio changes until you approve.</div>
                    <div className="approval-actions">
                      <button className="btn primary small-btn" onClick={() => void answerApproval(a, true)}>
                        <Icon name="check" size={14} />Approve
                      </button>
                      <button className="btn ghost small-btn" onClick={() => void answerApproval(a, false)}>
                        <Icon name="x" size={14} />Decline
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="composer-wrap">
              {streaming && (
                <div className="work-strip" role="status" aria-live="polite">
                  <span className="work-pulse" aria-hidden="true" />
                  <span className="work-time">{liveSeconds ? `Working for ${liveSeconds}` : "Working…"}</span>
                  {liveTool ? (
                    <span className="work-step truncate">
                      {liveTool.status === "running"
                        ? liveTool.detail ?? liveTool.label ?? liveTool.name
                        : liveTool.status === "failed"
                          ? `Failed: ${liveTool.detail ?? liveTool.label ?? liveTool.name}`
                          : `Used ${liveTool.label ?? liveTool.name}`}
                    </span>
                  ) : workNote && !liveTurn?.content && !liveTurn?.reasoning ? (
                    <span className="work-step truncate">{workNote}</span>
                  ) : null}
                </div>
              )}
              {queue.length > 0 && (
                <div className="queue-strip" aria-label="Queued messages">
                  <div className="queue-head">
                    <span className="queue-title">
                      {queue.length} queued{queuePaused ? " · paused" : ""}
                    </span>
                    <span className="muted small">
                      {queuePaused ? "Paused — send when you are ready" : "Sends when this reply finishes"}
                    </span>
                    <span className="grow" />
                    {queuePaused && (
                      <button
                        className="btn ghost small-btn"
                        onClick={() => setQueuePaused(false)}
                        disabled={editAt !== null}
                        title={editAt !== null ? "Finish or cancel your edit before sending the queue" : "Send the next queued message"}
                      ><Icon name="arrow-up" size={13} />Send next now</button>
                    )}
                    <button className="btn ghost small-btn" onClick={() => setQueue([])}><Icon name="x" size={13} />Clear</button>
                  </div>
                  <ol className="queue-list">
                    {queue.map((q, i) => (
                      <li key={q.id} className="queue-item">
                        <span className="queue-num" aria-hidden="true">{i + 1}</span>
                        {q.image && <span className="chip">image</span>}
                        {q.mode !== "Build" && (
                          <span className="chip">{CHAT_MODES.find((m) => m.id === q.mode)?.label.toLowerCase()}</span>
                        )}
                        <span className="truncate" title={q.text}>{q.text}</span>
                        <button
                          className="icon-btn queue-remove"
                          aria-label={`Remove queued message ${i + 1}`}
                          title="Remove from queue"
                          onClick={() => setQueue((prev) => prev.filter((x) => x.id !== q.id))}
                        >
                          ×
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {missionRestore.length > 0 && editAt === null && (
                <div className="mission-restore" role="group" aria-label="Kept drafts">
                  <Icon name="book" size={13} />
                  <span>
                    Prompt loaded. {missionRestore.length === 1
                      ? "Your unsent draft was kept."
                      : `${missionRestore.length} unsent drafts were kept.`}
                  </span>
                  <button type="button" className="mission-restore-btn" onClick={restoreMissionDraft}>
                    {missionRestore.length === 1 ? "Restore draft" : "Restore last"}
                  </button>
                  <button
                    type="button"
                    className="mission-restore-x"
                    onClick={() => clearRestore()}
                    aria-label={missionRestore.length === 1 ? "Discard kept draft" : "Discard kept drafts"}
                    title={missionRestore.length === 1 ? "Discard kept draft" : "Discard kept drafts"}
                  >
                    <Icon name="x" size={11} />
                  </button>
                </div>
              )}
              <div
                ref={composerRef}
                className={`composer ${editAt !== null ? "editing" : ""} ${chatDragActive ? "dragging" : ""}`}
                onDragOver={(event) => {
                  if (!Array.from(event.dataTransfer.types).includes("Files")) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                  setChatDragActive(true);
                }}
                onDragLeave={(event) => {
                  const next = event.relatedTarget;
                  if (!(next instanceof Node) || !event.currentTarget.contains(next)) setChatDragActive(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setChatDragActive(false);
                  const image = Array.from(event.dataTransfer.files).find(isChatImageFile);
                  if (image) void attachChatFile(image);
                  else setComposerNotice("Attach a PNG, JPG, WebP or GIF image.");
                }}
                onPaste={(event) => {
                  const image = pastedImage(event.clipboardData);
                  if (!image) return;
                  // Keep pasted text too when the clipboard carries both text and an image.
                  if (!event.clipboardData?.getData("text/plain")) event.preventDefault();
                  void attachChatFile(image);
                }}
              >
                {editAt !== null && (
                  <EditStrip
                    replaceCount={editReplaceCount}
                    imageMissing={editImageMissing}
                    hasLaterTools={editHasLaterTools}
                    acknowledged={editAcknowledged}
                    onAcknowledge={acknowledgeEdit}
                    onCancel={cancelEdit}
                  />
                )}
                {composerNotice && (
                  <div className="composer-note" role="status">
                    <span>{composerNotice}</span>
                    <button
                      type="button"
                      className="composer-note-x"
                      onClick={() => setComposerNotice("")}
                      aria-label="Dismiss image note"
                    >
                      ×
                    </button>
                  </div>
                )}
                <textarea
                  ref={taRef}
                  className="composer-input"
                  rows={2}
                  aria-label="Message"
                  placeholder={streaming
                    ? "Reply is streaming — Enter queues your next message"
                                          : mode === "Plan"
                        ? "Ask what to inspect and plan — no Studio changes will be made"
                        : "Ask about your game, or request a change…"}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    // Enter while an IME is composing belongs to the IME, not the composer.
                    if (e.nativeEvent.isComposing) return;
                    const key = e.key.toLowerCase();
                    // The composer is controlled, so the browser's undo stack is unreliable.
                    // Use the explicit history; only swallow the key when a step exists.
                    if ((e.ctrlKey || e.metaKey) && !e.altKey && key === "z") {
                      if ((!e.shiftKey ? undoInput() : redoInput())) e.preventDefault();
                      return;
                    }
                    if ((e.ctrlKey || e.metaKey) && !e.altKey && key === "y" && !e.shiftKey) {
                      if (redoInput()) e.preventDefault();
                      return;
                    }
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send();
                    } else if (e.key === "Escape" && streaming) {
                      e.preventDefault();
                      stop();
                    } else if (e.key === "Escape" && editAt !== null) {
                      e.preventDefault();
                      cancelEdit();
                    }
                  }}
                />
                {pendingImage && (
                  <div className="pill" style={{ alignSelf: "flex-start", display: "flex", gap: 8, alignItems: "center" }}>
                    <img src={pendingImage.dataUrl} alt="" style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 4 }} />
                    {pendingImage.name}
                    <button className="btn ghost" aria-label="Remove image" onClick={() => { setPendingImage(null); setComposerNotice(""); }}>×</button>
                  </div>
                )}
                <div className="composer-bar">
                  <div className="composer-tools">
                    <button
                      type="button"
                      className="plus-btn"
                    disabled={!imageInput}
                    title={imageInput ? "Attach or paste an image" : "The selected model does not accept images"}
                    aria-label="Attach or paste an image"
                    onClick={() => void attachImage()}
                  >
                    <Icon name="paperclip" size={17} />
                  </button>
                  <div className="seg" role="group" aria-label="Mode">
                    {CHAT_MODES.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={mode === m.id ? "on" : ""}
                        aria-pressed={mode === m.id}
                        title={m.title}
                        onClick={() => setMode(m.id)}
                      >
                        <Icon name={m.id === "Plan" ? "eye" : "wrench"} size={12} />
                        {m.label}
                      </button>
                    ))}
                  </div>
                    <div className="picker-wrap">
                      <button
                        ref={modelButtonRef}
                        type="button"
                        className="pill select"
                        onClick={() => (settings ? setShowPicker((v) => !v) : setView("models"))}
                        aria-haspopup="dialog"
                        aria-expanded={showPicker}
                        aria-label={settings?.model
                          ? `Choose model, currently ${modelLabel}${showThinking ? `, thinking level ${thinkingLabel}` : ""}${ultracodeOn ? `, Ultracode on for ${ultracodeTimeLabel(settings?.ultracodeMinutes ?? 30)}` : ""}`
                          : "Choose model"}
                      >
                        <span className="model-pill-name">{settings?.model ? modelLabel : "Choose a model"}</span>
                        {showThinking && (
                          <>
                            <span className="model-pill-divider" aria-hidden="true" />
                            <span className="model-pill-thinking">
                              <Icon name="sparkles" size={11} />
                              <span>{thinkingLabel}</span>
                            </span>
                          </>
                        )}
                        {ultracodeOn && (
                          <>
                            <span className="model-pill-divider" aria-hidden="true" />
                            <span className="model-pill-ultracode">
                              <Icon name="flame" size={11} />
                              <span>Ultracode · {ultracodeTimeLabel(settings?.ultracodeMinutes ?? 30)}</span>
                            </span>
                          </>
                        )}
                        <Icon name="chevron-down" size={12} />
                      </button>
                      {showPicker && settings && (
                        <ModelDirectory
                          providerId={settings.providerId}
                          model={settings.model}
                          modelName={settings.modelName}
                          reasoning={settings.modelReasoning}
                          thinking={settings.thinking}
                          ultracode={settings.ultracode}
                          ultracodeMinutes={settings.ultracodeMinutes}
                          vision={settings.imageInput}
                          contextWindow={settings.modelContext}
                          availability={{
                            relayAvailable: settings.relayAvailable,
                            keyedProviders: settings.keyedProviders,
                          }}
                          onClose={closeModelPicker}
                          onManage={() => openModels()}
                          onSelected={reload}
                          onThinking={changeThinking}
                          onUltracode={changeUltracode}
                        />
                      )}
                    </div>
                    {!studioView.connected && (
                      <button
                        type="button"
                        className={`pill studio-chip${studioView.connecting ? " busy" : studioView.failed ? " failed" : ""}`}
                        onClick={openStudioPanel}
                        aria-haspopup="dialog"
                        title={studioView.connecting ? studioInfo.step ?? "Connecting to Roblox Studio" : studioInfo.message ?? "Connect Roblox Studio so chat can read, check and change your place"}
                      >
                        <Icon name="plug" size={12} />
                        <span>{studioView.chip}</span>
                      </button>
                    )}
                  </div>

                  <div className="composer-run">
                  {messages.length > 0 && (
                    <ContextPopover
                      summary={contextWindowLabel
                        ? `context ≈${tokenCount(contextTokenEstimate)} of ${contextWindowLabel}`
                        : `context ≈${tokenCount(contextTokenEstimate)}`}
                      summaryTitle={`${contextPreview.length} message${contextPreview.length === 1 ? "" : "s"} are sent with your next request, about ${contextTokenEstimate.toLocaleString()} tokens${contextWindowLabel ? ` of this model's ${contextWindowLabel} token window` : ""}. Older tool results and turns are compacted automatically when the window fills.`}
                      summaryAria={`Show what this request includes: ${contextPreview.length} messages, ${contextSteps} step records, about ${contextTokenEstimate.toLocaleString()} tokens${contextWindowLabel ? ` of a ${contextWindowLabel} window` : ""}`}
                      messages={contextPreview.length}
                      steps={contextSteps}
                      tokens={contextTokenEstimate}
                      draftLabel={editAt !== null ? "Replaces earlier prompt" : composerDraftLabel(input, pendingImage)}
                      mode={mode}
                      studioOk={studioOk}
                    />
                  )}
                    <span className="grow" />
                    {streaming ? (
                      <>
                        {hasSendableMessage(input, pendingImage) && !imageBlocked && (
                          <button className="btn queue-send" onClick={() => void send()} aria-label="Queue message" title="Queue this message (Enter)">
                            <Icon name="clock" size={14} />Queue
                          </button>
                        )}
                        <button className="btn stop" onClick={stop} aria-label="Stop"><Icon name="stop" size={14} />Stop</button>
                      </>
                    ) : (
                      <button
                        className="btn primary send send-icon"
                        onClick={() => void send()}
                        disabled={!hasSendableMessage(input, pendingImage) || imageBlocked || (editAt !== null && editHasLaterTools && !editAcknowledged)}
                        aria-label={editAt !== null ? "Send edited message" : "Send"}
                        title={imageBlocked
                          ? "The selected model does not accept images"
                          : editAt !== null && editHasLaterTools && !editAcknowledged
                            ? "Confirm that Studio changes stay before replacing"
                            : editAt !== null ? "Send edited message (Enter)" : "Send (Enter)"}
                      ><Icon name="arrow-up" size={17} /></button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </main>

      {showSidebarNow && (
        <Resizer width={sidebarW} setWidth={(w) => patchShell({ sidebarW: w })} min={160} max={380} />
      )}

      <UpdateBanner previewSignal={updateSignal} />
      <ForgeStreakDialog
        open={showStreak}
        streak={streak}
        ownedThemes={ownedThemes}
        activeThemeId={themeId}
        onUseTheme={setTheme}
        onClose={() => setShowStreak(false)}
      />
      <StreakUnlockNotice
        themeIds={streakUnlocks}
        onUseTheme={(id) => { setTheme(id); setStreakUnlocks([]); }}
        onOpen={() => { setStreakUnlocks([]); setShowStreak(true); }}
        onDismiss={() => setStreakUnlocks([])}
      />
      <SponsorPrompt
        active={view === "chat"}
        blocked={streaming || Boolean(input.trim()) || showPicker || showShortcuts || showStudio}
      />
      {showShortcuts && <Shortcuts onClose={() => setShowShortcuts(false)} />}
      {showStudio && (
        <StudioPanel
          info={studioInfo}
          instances={studioWindows}
          activeId={studioActiveId}
          onConnect={connectStudio}
          onClose={() => setShowStudio(false)}
        />
      )}
      {view === "chat" && (skipOnboarding || Boolean(settings?.model)) && (
        <ContributionPrompt
          onOpenTraining={() => setView("training")}
          forceOpenSignal={contributionSignal}
          blocked={streaming || Boolean(input.trim()) || showPicker || showShortcuts || showStudio}
        />
      )}
    </div>
  );
}
