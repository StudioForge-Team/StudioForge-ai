import { startingThinking } from "./reasoning";
import type { ReasoningCapability } from "./modelList";
import {
  FORGE_CHAT_MODEL,
  FORGE_CHAT_NAME,
  FORGE_CHAT_PROVIDER,
  FORGE_CHAT_REASONING,
  FORGE_CHAT_REQUEST_CONTEXT,
  FORGE_TRANSPORT,
} from "./forgeChat";

/**
 * Forge V1.0 is the fresh-install model. It is StudioForge's own model profile, and chat runs it
 * on StudioForge's own student model trained from scratch on this PC (a local Python server).
 * Qwen2.5 Coder 1.5B is only the training teacher, never the chat model. No chat request for
 * Forge V1.0 goes to a free remote route. Other models the user picks can still use free remote
 * routes.
 */
export const CHAT_DEFAULTS_REVISION = 5;

export type FreeDefault = {
  providerId: string;
  baseUrl: string;
  model: string;
  modelName: string;
  thinking: string;
  modelReasoning: ReasoningCapability;
  modelContext: number;
  modelVision: boolean;
  /** Saved with the settings so the old default engine moves once, never again. */
  chatDefaultsRevision: number;
};

export const FREE_DEFAULT: FreeDefault = {
  providerId: FORGE_CHAT_PROVIDER,
  baseUrl: FORGE_TRANSPORT.baseUrl,
  model: FORGE_CHAT_MODEL,
  modelName: FORGE_CHAT_NAME,
  thinking: startingThinking(FORGE_CHAT_REASONING),
  modelReasoning: {
    ...FORGE_CHAT_REASONING,
    efforts: [...(FORGE_CHAT_REASONING.efforts ?? [])],
  },
  modelContext: FORGE_CHAT_REQUEST_CONTEXT,
  modelVision: false,
  chatDefaultsRevision: CHAT_DEFAULTS_REVISION,
};

/** A fresh copy for readSettings; never hands the stored settings the constant's arrays. */
export function freeDefaults(): FreeDefault {
  return {
    ...FREE_DEFAULT,
    modelReasoning: {
      ...FREE_DEFAULT.modelReasoning,
      efforts: [...(FREE_DEFAULT.modelReasoning.efforts ?? [])],
    },
  };
}

/**
 * Retired local chat runtimes that chat no longer uses. A saved selection on one of these moves
 * to Forge V1.0 on the local engine of this app with a one-time notice.
 */
const RETIRED_LOCAL_CHAT_PROVIDERS = new Set(["ollama", "lmstudio"]);

export function isRetiredLocalChatProvider(providerId: unknown): boolean {
  return typeof providerId === "string" && RETIRED_LOCAL_CHAT_PROVIDERS.has(providerId.trim().toLowerCase());
}

/**
 * True when a saved selection must move to the current Forge V1.0 local profile: a retired local
 * runtime (Ollama or LM Studio), a Forge selection saved before the local-engine revision, or the
 * retired Forge label on another provider. A Forge selection saved at the current revision is kept.
 */
export function isRetiredChatSelection(providerId: unknown, modelName: unknown, revision: unknown = 0): boolean {
  if (isRetiredLocalChatProvider(providerId)) return true;
  const rev = Number(revision);
  if (providerId === FORGE_CHAT_PROVIDER && (!Number.isFinite(rev) || rev < CHAT_DEFAULTS_REVISION)) return true;
  return providerId !== FORGE_CHAT_PROVIDER
    && typeof modelName === "string"
    && modelName.trim() === FORGE_CHAT_NAME;
}

export type SavedChatSelection = {
  providerId?: unknown;
  model?: unknown;
  modelName?: unknown;
  chatDefaultsRevision?: unknown;
};

/**
 * True when a revision-3 file holds the old automatic Kilo/Nemotron default that an earlier build
 * wrote for every retired local selection. It moves once more to Forge V1.0, which now runs on the
 * local engine on this PC, so the app profile stays the fresh-install default after an upgrade.
 */
export function isPriorRemoteDefaultSelection(selection: SavedChatSelection, revision: unknown = selection.chatDefaultsRevision): boolean {
  return Number(revision ?? 0) === 3
    && selection.providerId === "kilo"
    && selection.model === "nvidia/nemotron-3.5-super-vl:free"
    && (selection.modelName === "Nemotron 3.5 Super VL" || !selection.modelName);
}

export function shouldMigrateChatSelection(selection: SavedChatSelection, savedRevision?: unknown): boolean {
  const revision = savedRevision === undefined ? selection.chatDefaultsRevision : savedRevision;
  return isRetiredChatSelection(selection.providerId, selection.modelName, revision)
    || isPriorRemoteDefaultSelection(selection, revision);
}

export type ChatProfileSettings = {
  providerId?: string;
  baseUrl?: string;
  model?: string;
  modelName?: string;
  thinking?: string;
  modelReasoning?: ReasoningCapability;
  modelContext?: number;
  modelVision?: boolean;
  chatDefaultsRevision?: number;
  chatDefaultNotice?: boolean;
};

const FORGE_THINKING_LEVELS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "auto"]);

/**
 * The one chat-profile migration and repair step used by readSettings. It moves retired local
 * rows and the prior automatic Kilo default to Forge V1.0 on the local engine, and keeps the
 * Forge V1.0 id, name, local engine route, 16K request window, no image input and full thinking
 * ladder aligned. A saved Forge thinking level is kept.
 */
export function migrateChatProfile<T extends ChatProfileSettings>(
  settings: T,
  savedRevision: unknown,
): { settings: T; changed: boolean } {
  let changed = false;
  const s = settings as ChatProfileSettings;
  const previousThinking = typeof s.thinking === "string" ? s.thinking.trim().toLowerCase() : "";
  const wasForge = s.providerId === FORGE_CHAT_PROVIDER;
  if (shouldMigrateChatSelection(s, savedRevision)) {
    Object.assign(s, freeDefaults());
    if (wasForge && FORGE_THINKING_LEVELS.has(previousThinking)) s.thinking = previousThinking;
    s.chatDefaultNotice = true;
    changed = true;
  }
  if (s.providerId === FORGE_CHAT_PROVIDER) {
    const defaults = freeDefaults();
    if (s.baseUrl !== defaults.baseUrl) { s.baseUrl = defaults.baseUrl; changed = true; }
    if (s.model !== defaults.model) { s.model = defaults.model; changed = true; }
    if (s.modelName !== defaults.modelName) { s.modelName = defaults.modelName; changed = true; }
    if (s.modelContext !== defaults.modelContext) { s.modelContext = defaults.modelContext; changed = true; }
    if (s.modelVision !== false) { s.modelVision = false; changed = true; }
    if (JSON.stringify(s.modelReasoning) !== JSON.stringify(defaults.modelReasoning)) {
      s.modelReasoning = defaults.modelReasoning;
      changed = true;
    }
  }
  return { settings, changed };
}
