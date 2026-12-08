/**
 * The save payload and its privacy scrubbing.
 *
 * This module deliberately has no Electron imports: the renderer-facing sync layer needs it,
 * and the tests exercise it directly in plain Node. Everything that leaves this PC passes
 * through `sanitizePayload`, so a field added to a chat later is dropped here until it is
 * deliberately allowed through.
 *
 * There is no chat or message count cap: every conversation the user keeps is saved. The only
 * per-field limits are there to stop a single runaway value, not to trim history.
 */

export type CloudTool = {
  id: string;
  name: string;
  status: "running" | "ok" | "failed";
  label?: string;
  detail?: string;
  startedAt?: number;
  endedAt?: number;
};

export type CloudMessage = {
  role: "user" | "assistant";
  content: string;
  error?: boolean;
  errorMessage?: string;
  stopped?: boolean;
  reasoning?: string;
  imageName?: string;
  tools?: CloudTool[];
  startedAt?: number;
  endedAt?: number;
};

export type CloudChat = {
  id: string;
  title: string;
  updatedAt: number;
  messages: CloudMessage[];
};

export type CloudSettings = {
  askBeforeEdits?: boolean;
  allowAiMeshTool?: boolean;
  showTips?: boolean;
  displayName?: string;
};

export type CloudSkill = {
  id: string;
  name: string;
  description: string;
  body: string;
  enabled: boolean;
};

export type CloudShell = {
  themeId?: string;
  theme?: "dark" | "light";
  showSidebar?: boolean;
  showStudio?: boolean;
  sidebarW?: number;
  studioW?: number;
};

export type CloudTombstone = {
  id: string;
  deletedAt: number;
};

export type CloudPayload = {
  v: 1;
  savedAt: number;
  chats: CloudChat[];
  /** Chats the user deleted. Hoisting these above the merge stops a cloud pull resurrecting them. */
  deletedChats?: CloudTombstone[];
  /** Sidebar pins. Kept in the small state row so the chat table needs no new column. */
  pinnedChats?: string[];
  settings?: CloudSettings;
  skills?: CloudSkill[];
  themes?: string[];
  shell?: CloudShell;
};

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.slice(0, max) : undefined;
}

function time(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

function flag(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Replace the user's home directory and any other Windows/macOS home path with a portable marker.
 * Tool details are where absolute paths leak most often, so they are scrubbed on the way out.
 * A Windows-style `%USERPROFILE%` here would be misleading in a macOS build, so use `<home>`.
 */
export function redactLocalPaths(input: string, home?: string): string {
  let out = input;
  const trimmedHome = home?.replace(/[\\/]+$/, "");
  if (trimmedHome) {
    const variants = new Set([trimmedHome, trimmedHome.replace(/\\/g, "/"), trimmedHome.replace(/\//g, "\\")]);
    for (const variant of variants) {
      if (variant.length >= 4) out = out.split(variant).join("<home>");
    }
  }
  out = out.replace(/[A-Za-z]:\\Users\\[^\\\s"']+/g, "<home>");
  out = out.replace(/\/(?:Users|home)\/[^/\s"']+/g, "<home>");
  return out;
}

function sanitizeTool(raw: unknown, home?: string): CloudTool | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 120);
  const name = text(raw.name, 120);
  const status = raw.status;
  if (!id || !name) return null;
  if (status !== "running" && status !== "ok" && status !== "failed") return null;
  const detail = text(raw.detail, 600);
  return {
    id,
    name,
    status,
    label: text(raw.label, 120),
    detail: detail === undefined ? undefined : redactLocalPaths(detail, home),
    startedAt: time(raw.startedAt),
    endedAt: time(raw.endedAt),
  };
}

function sanitizeMessage(raw: unknown, home?: string): CloudMessage | null {
  if (!isRecord(raw)) return null;
  const role = raw.role;
  const content = text(raw.content, 100_000);
  if ((role !== "user" && role !== "assistant") || content === undefined) return null;
  const errorMessage = text(raw.errorMessage, 2_000);
  const tools = Array.isArray(raw.tools)
    ? raw.tools.map((tool) => sanitizeTool(tool, home)).filter((tool): tool is CloudTool => tool !== null).slice(-40)
    : undefined;
  // Attachment bytes never travel: they are large and can contain private images.
  const image = isRecord(raw.image) ? text(raw.image.name, 160) : undefined;
  return {
    role,
    content,
    error: raw.error === true ? true : undefined,
    errorMessage: errorMessage === undefined ? undefined : redactLocalPaths(errorMessage, home),
    stopped: raw.stopped === true ? true : undefined,
    reasoning: text(raw.reasoning, 20_000),
    imageName: image ? image.replace(/^.*[\\/]/, "").slice(0, 120) : undefined,
    tools,
    startedAt: time(raw.startedAt),
    endedAt: time(raw.endedAt),
  };
}

function sanitizeChat(raw: unknown, home?: string): CloudChat | null {
  if (!isRecord(raw)) return null;
  const id = text(raw.id, 120);
  if (!id || !Array.isArray(raw.messages)) return null;
  const messages = raw.messages
    .map((message) => sanitizeMessage(message, home))
    .filter((message): message is CloudMessage => message !== null);
  if (messages.length === 0) return null;
  const title = text(raw.title, 120)?.trim() || "Chat";
  return {
    id,
    title,
    updatedAt: time(raw.updatedAt) ?? Date.now(),
    messages,
  };
}

function sanitizeShell(raw: unknown): CloudShell | undefined {
  if (!isRecord(raw)) return undefined;
  const shell: CloudShell = {};
  const themeId = text(raw.themeId, 60);
  if (themeId) shell.themeId = themeId;
  if (raw.theme === "dark" || raw.theme === "light") shell.theme = raw.theme;
  const showSidebar = flag(raw.showSidebar);
  if (showSidebar !== undefined) shell.showSidebar = showSidebar;
  const showStudio = flag(raw.showStudio);
  if (showStudio !== undefined) shell.showStudio = showStudio;
  const sidebarW = time(raw.sidebarW);
  if (sidebarW !== undefined) shell.sidebarW = Math.min(400, Math.max(140, sidebarW));
  const studioW = time(raw.studioW);
  if (studioW !== undefined) shell.studioW = Math.min(560, Math.max(220, studioW));
  return Object.keys(shell).length > 0 ? shell : undefined;
}

function sanitizeThemes(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ids = [...new Set(raw.filter((value): value is string => typeof value === "string"))]
    .map((value) => value.slice(0, 60))
    .slice(0, 12);
  return ids.length > 0 ? ids : undefined;
}

const MAX_TOMBSTONES = 2_000;

/** Deletion records are tiny, but still pass through the same strict shape check as the chats. */
function sanitizeTombstones(raw: unknown): CloudTombstone[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const tombstones: CloudTombstone[] = [];
  for (const value of raw) {
    if (!isRecord(value)) continue;
    const id = text(value.id, 120);
    const deletedAt = time(value.deletedAt);
    if (!id || deletedAt === undefined || seen.has(id)) continue;
    seen.add(id);
    tombstones.push({ id, deletedAt });
  }
  return tombstones.length > 0 ? mergeTombstones([], tombstones) : undefined;
}

const MAX_PINNED_CHATS = 500;

/** Pin order is meaningful, but a repeated or malformed id is not. */
function sanitizePinnedChats(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of raw) {
    const id = text(value, 120)?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MAX_PINNED_CHATS) break;
  }
  return ids;
}

function sanitizeSettings(raw: unknown): CloudSettings | undefined {
  if (!isRecord(raw)) return undefined;
  const settings: CloudSettings = {};
  const askBeforeEdits = flag(raw.askBeforeEdits);
  if (askBeforeEdits !== undefined) settings.askBeforeEdits = askBeforeEdits;
  const allowAiMeshTool = flag(raw.allowAiMeshTool);
  if (allowAiMeshTool !== undefined) settings.allowAiMeshTool = allowAiMeshTool;
  const showTips = flag(raw.showTips);
  if (showTips !== undefined) settings.showTips = showTips;
  const displayName = text(raw.displayName, 40)?.trim();
  if (displayName) settings.displayName = displayName;
  return Object.keys(settings).length > 0 ? settings : undefined;
}

function sanitizeSkills(raw: unknown): CloudSkill[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const skills: CloudSkill[] = [];
  for (const value of raw) {
    if (!isRecord(value)) continue;
    const id = text(value.id, 80);
    const name = text(value.name, 40);
    const description = text(value.description, 240);
    const body = text(value.body, 40_000);
    if (!id || !name || !description || !body || seen.has(id)) continue;
    seen.add(id);
    skills.push({ id, name, description, body, enabled: value.enabled !== false });
    if (skills.length >= 40) break;
  }
  return skills.length > 0 ? skills : undefined;
}

/**
 * Build the exact save payload. The renderer supplies chats, theme ids and shell preferences;
 * the main process supplies settings and custom skills because those never leave it otherwise.
 */
export function sanitizePayload(
  raw: unknown,
  options: { settings?: unknown; skills?: unknown; home?: string; now?: number } = {},
): CloudPayload {
  const record = isRecord(raw) ? raw : {};
  const chats = Array.isArray(record.chats)
    ? record.chats.map((chat) => sanitizeChat(chat, options.home)).filter((chat): chat is CloudChat => chat !== null)
    : [];
  chats.sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    v: 1,
    savedAt: options.now ?? Date.now(),
    chats,
    settings: sanitizeSettings(options.settings),
    skills: sanitizeSkills(options.skills),
    themes: sanitizeThemes(record.themes),
    shell: sanitizeShell(record.shell),
    deletedChats: sanitizeTombstones(record.deletedChats),
    pinnedChats: sanitizePinnedChats(record.pinnedChats),
  };
}

/** Newest transcript wins per chat id; the union keeps every conversation from both PCs. */
export function mergeChats(local: readonly CloudChat[], remote: readonly CloudChat[]): CloudChat[] {
  const merged = new Map<string, CloudChat>();
  for (const chat of [...remote, ...local]) {
    const current = merged.get(chat.id);
    if (!current || chat.updatedAt >= current.updatedAt) merged.set(chat.id, chat);
  }
  return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Only what sync needs to decide what changed: ids and timestamps, never transcripts. */
export type ChatHead = { id: string; updatedAt: number };

/** Local chats the cloud has never seen, or that are newer here than there. */
export function changedChats(local: readonly CloudChat[], remote: readonly ChatHead[]): CloudChat[] {
  const saved = new Map(remote.map((chat) => [chat.id, chat.updatedAt]));
  return local.filter((chat) => {
    const before = saved.get(chat.id);
    return before === undefined || chat.updatedAt > before;
  });
}

/** Cloud chats this device has never seen, or that are newer there than here. */
export function staleChats(remote: readonly ChatHead[], local: readonly ChatHead[]): ChatHead[] {
  const mine = new Map(local.map((chat) => [chat.id, chat.updatedAt]));
  return remote.filter((chat) => {
    const known = mine.get(chat.id);
    return known === undefined || chat.updatedAt > known;
  });
}

/** One tombstone per id, newest deletion wins. The cap keeps the small state row bounded. */
export function mergeTombstones(
  local: readonly CloudTombstone[],
  remote: readonly CloudTombstone[],
): CloudTombstone[] {
  const merged = new Map<string, CloudTombstone>();
  for (const entry of [...local, ...remote]) {
    const current = merged.get(entry.id);
    if (!current || entry.deletedAt > current.deletedAt) merged.set(entry.id, entry);
  }
  return [...merged.values()].sort((a, b) => b.deletedAt - a.deletedAt).slice(0, MAX_TOMBSTONES);
}

/**
 * Fingerprint of the small preference row, excluding its save timestamp. The shell then knows
 * whether a push actually has to write settings at all.
 */
export function stateSignature(state: {
  settings?: unknown;
  skills?: unknown;
  themes?: unknown;
  shell?: unknown;
  deletedChats?: unknown;
  pinnedChats?: unknown;
}): string {
  return JSON.stringify([
    state.settings ?? null,
    state.skills ?? null,
    state.themes ?? null,
    state.shell ?? null,
    state.deletedChats ?? null,
    state.pinnedChats ?? null,
  ]);
}
