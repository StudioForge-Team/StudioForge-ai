/**
 * "Save your progress" backed by a StudioForge Supabase project.
 *
 * Sign-in is a short code emailed to the account or email + password. There is no separate save
 * passphrase: signing in to the account is enough to save and restore. The
 * database is protected by row-level security, so one account can only read its own rows. It is not
 * end-to-end encrypted: the project operator can read stored content, exactly like any hosted app.
 *
 * Storage is split into one small state row and one row per chat. Saves are incremental: sync
 * downloads a chat index (ids and timestamps) and full transcripts only for chats this device is
 * missing, while uploads send only chats that changed. Stored transcripts are Brotli-compressed,
 * losslessly, so the same full history takes far less database space. There is no 4 MB payload cap
 * and no chat/message count cap, so old conversations are never trimmed to make room. The only
 * limit left is the project's total storage quota.
 *
 * The session is encrypted with Electron safeStorage (DPAPI on Windows, Keychain on macOS) and never leaves the main
 * process. The renderer only receives the status and the sanitized payload.
 */
import { app, dialog, ipcMain, safeStorage } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isOwnerAccount } from "./ownerAccess";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "./supabaseConfig";
import { encodeMessages, expandMessages } from "./saveCompression";
import {
  changedChats,
  mergeTombstones,
  sanitizePayload,
  staleChats,
  stateSignature,
  type ChatHead,
  type CloudChat,
  type CloudPayload,
  type CloudSettings,
  type CloudSkill,
} from "./saveData";

const REQUEST_TIMEOUT = 30_000;
const MIN_PASSWORD = 8;
const CODE_MIN = 6;
const CODE_MAX = 10;
const CHAT_PAGE = 500;
const CHAT_BATCH = 40;
const CHAT_ID_BATCH = 40;
/** Keep one huge transcript from turning a whole save into a single oversized request. */
const MAX_UPLOAD_BYTES = 2_000_000;

export type SupabaseSaveHooks = {
  getSettings: () => CloudSettings;
  getSkills: () => CloudSkill[];
  applySettings: (
    settings: CloudSettings | undefined,
    skills: CloudSkill[] | undefined,
  ) => { ok: boolean; message?: string };
};

type StoredUser = { id: string; email: string; displayName?: string; avatarUrl?: string };
type StoredSession = { accessToken: string; refreshToken: string; expiresAt: number; user: StoredUser };
type State = {
  sessionEnc?: string;
  autoSave?: boolean;
  lastSavedAt?: number;
  /** Fingerprint of what this PC last contributed to the preference row. */
  inputSig?: string;
  /** Fingerprint of the preference row as last written to the cloud. */
  stateSig?: string;
};
type StateRow = { state?: unknown; saved_at?: unknown };
type ChatRow = { chat_id?: unknown; title?: unknown; updated_at?: unknown; messages?: unknown };
type AuthBody = {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  expires_at?: unknown;
  user?: unknown;
  session?: unknown;
};

const stateFile = (): string => path.join(app.getPath("userData"), "save-account.json");
const homeDir = (): string => os.homedir();

let hooksRef: SupabaseSaveHooks | null = null;
function saveHooks(): SupabaseSaveHooks {
  if (!hooksRef) throw new Error("The save service is not ready.");
  return hooksRef;
}

/**
 * Autosave, Save now and focus sync can overlap. Running them one at a time keeps an older
 * response from landing after a newer one and avoids uploading the same chats twice.
 */
let operationChain: Promise<unknown> = Promise.resolve();
function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const run = operationChain.then(operation, operation);
  operationChain = run.catch(() => undefined);
  return run;
}

function readState(): State {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as State) : {};
  } catch {
    return {};
  }
}

function writeState(next: State): void {
  const file = stateFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
  fs.renameSync(temporary, file);
}

function encryptSecret(value: string): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new SaveError("Secure storage is unavailable on this computer, so nothing was saved.");
  }
  return safeStorage.encryptString(value).toString("base64");
}

function decryptSecret(value: string | undefined): string | null {
  if (!value || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return safeStorage.decryptString(Buffer.from(value, "base64"));
  } catch {
    return null;
  }
}

class SaveError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

function cleanMessage(raw: string): string {
  // Never echo a token or a response that could contain one.
  const text = raw.replace(/[A-Za-z0-9_-]{28,}/g, "[redacted]").replace(/\s+/g, " ").trim();
  return text.slice(0, 260) || "The save service did not answer.";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The save service did not answer.";
}

function assertConfigured(): void {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    throw new SaveError("Saving is not configured in this build.");
  }
}

const authUrl = (pathname: string): string => `${SUPABASE_URL}/auth/v1${pathname}`;
const restUrl = (pathname: string): string => `${SUPABASE_URL}/rest/v1${pathname}`;

async function request<T>(url: string, init: RequestInit, token?: string): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  });
  const raw = await response.text();
  let parsed: unknown = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = raw;
    }
  }
  if (!response.ok) {
    let message = `The save service returned ${response.status}.`;
    if (parsed && typeof parsed === "object") {
      const body = parsed as Record<string, unknown>;
      const value = body.msg ?? body.message ?? body.error_description ?? body.error ?? body.hint;
      if (typeof value === "string" && value.trim()) message = value;
      if (body.error_code === "invalid_credentials") message = "Email or password is incorrect.";
      if (
        body.error_code === "user_already_exists" ||
        /already (registered|been registered|exists)/i.test(String(value ?? ""))
      ) {
        message = "That email already has an account. Sign in with the password you made.";
      }
    } else if (typeof parsed === "string" && parsed.trim()) {
      message = parsed;
    }
    throw new SaveError(cleanMessage(message), response.status);
  }
  return parsed as T;
}

function normalizeEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase().slice(0, 254) : "";
}

function toSession(raw: unknown): StoredSession | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;
  const source = (body.session && typeof body.session === "object" ? body.session : body) as Record<string, unknown>;
  const accessToken = source.access_token;
  const refreshToken = source.refresh_token;
  const userRaw = source.user ?? body.user;
  if (typeof accessToken !== "string" || typeof refreshToken !== "string" || !userRaw || typeof userRaw !== "object") {
    return null;
  }
  const user = userRaw as Record<string, unknown>;
  if (typeof user.id !== "string") return null;
  const meta = user.user_metadata && typeof user.user_metadata === "object"
    ? (user.user_metadata as Record<string, unknown>)
    : {};
  const email = typeof user.email === "string" ? user.email : "";
  const displayName = typeof meta.full_name === "string"
    ? meta.full_name
    : typeof meta.name === "string"
      ? meta.name
      : "";
  const avatarUrl = typeof meta.avatar_url === "string"
    ? meta.avatar_url
    : typeof meta.picture === "string"
      ? meta.picture
      : "";
  const expiresIn = typeof source.expires_in === "number" ? source.expires_in : 3600;
  const expiresAt = typeof source.expires_at === "number"
    ? source.expires_at
    : Math.floor(Date.now() / 1000) + expiresIn;
  return {
    accessToken,
    refreshToken,
    expiresAt,
    user: {
      id: user.id,
      email: email.slice(0, 254),
      displayName: displayName.slice(0, 80),
      avatarUrl: avatarUrl.slice(0, 400),
    },
  };
}

function readSession(): StoredSession | null {
  const raw = decryptSecret(readState().sessionEnc);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const value = parsed as StoredSession;
    if (typeof value.accessToken !== "string" || typeof value.refreshToken !== "string") return null;
    if (!value.user || typeof value.user.id !== "string") return null;
    return value;
  } catch {
    return null;
  }
}

function storeSession(session: StoredSession): void {
  writeState({ ...readState(), sessionEnc: encryptSecret(JSON.stringify(session)) });
}

function clearAccount(): void {
  const autoSave = readState().autoSave;
  writeState({ autoSave: autoSave !== false });
}

let refreshing: Promise<StoredSession> | null = null;

async function ensureSession(): Promise<StoredSession> {
  const session = readSession();
  if (!session) throw new SaveError("Sign in first.", 401);
  if (session.expiresAt > Math.floor(Date.now() / 1000) + 60) return session;
  if (!refreshing) {
    refreshing = (async () => {
      try {
        const data = await request<AuthBody>(authUrl("/token?grant_type=refresh_token"), {
          method: "POST",
          body: JSON.stringify({ refresh_token: session.refreshToken }),
        });
        const next = toSession(data);
        if (!next) throw new SaveError("Your session expired. Sign in again.", 401);
        storeSession(next);
        return next;
      } catch (error) {
        clearAccount();
        throw new SaveError("Your session expired. Sign in again.", 401);
      } finally {
        refreshing = null;
      }
    })();
  }
  return refreshing;
}

async function db<T>(pathname: string, init: RequestInit, session: StoredSession): Promise<T> {
  return request<T>(restUrl(pathname), init, session.accessToken);
}

/** The signed-in identity, without tokens. Used by the account view and the leaderboards. */
export function currentAccount(): { email: string; displayName: string; avatarUrl: string } | null {
  const session = readSession();
  if (!session) return null;
  return {
    email: session.user.email,
    displayName: session.user.displayName ?? "",
    avatarUrl: session.user.avatarUrl ?? "",
  };
}

function status() {
  const session = readSession();
  return {
    configured: Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY),
    signedIn: Boolean(session),
    owner: isOwnerAccount(session?.user.email),
    email: session?.user.email ?? "",
    displayName: session?.user.displayName ?? "",
    avatarUrl: session?.user.avatarUrl ?? "",
    lastSavedAt: readState().lastSavedAt ?? null,
    autoSave: readState().autoSave !== false,
    secureStorage: safeStorage.isEncryptionAvailable(),
  };
}

async function signUp(rawEmail: unknown, rawPassword: unknown) {
  try {
    assertConfigured();
    const email = normalizeEmail(rawEmail);
    const password = typeof rawPassword === "string" ? rawPassword : "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, message: "Enter a valid email address." };
    }
    if (password.length < MIN_PASSWORD) {
      return { ok: false, message: `Use at least ${MIN_PASSWORD} characters for your password.` };
    }
    const data = await request<AuthBody>(authUrl("/signup"), {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    const session = toSession(data);
    if (!session) {
      return { ok: false, message: "Check your email to confirm the account, then sign in." };
    }
    storeSession(session);
    return { ok: true, ...status() };
  } catch (error) {
    return { ok: false, message: errorText(error) };
  }
}

async function signIn(rawEmail: unknown, rawPassword: unknown) {
  try {
    assertConfigured();
    const email = normalizeEmail(rawEmail);
    const password = typeof rawPassword === "string" ? rawPassword : "";
    if (!email) return { ok: false, message: "Enter your email address." };
    if (!password) return { ok: false, message: "Enter your password." };
    const data = await request<AuthBody>(authUrl("/token?grant_type=password"), {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    const session = toSession(data);
    if (!session) return { ok: false, message: "The account could not be opened." };
    storeSession(session);
    return { ok: true, ...status() };
  } catch (error) {
    return { ok: false, message: errorText(error) };
  }
}

/* ---- Email sign-in: a short one-time code, no password to remember ---- */

/**
 * Supabase sends the code through the project's email templates. The Magic Link template (and the
 * Confirm signup template, which a brand-new address receives) must contain {{ .Token }}, or the
 * message holds only a clickable link. Delivery needs custom SMTP: the built-in mailer reaches
 * project team addresses only.
 */
function emailCodeError(error: unknown): string {
  const message = errorText(error);
  if (!(error instanceof SaveError)) return message;
  if (error.status === 429) {
    if (/email rate limit|over_email_send_rate_limit|daily|quota/i.test(message)) {
      return "Email sign-in is at its limit right now. Use your password, or try again later.";
    }
    return /after \d+ seconds/i.test(message) ? message : "Wait a minute before asking for another code.";
  }
  if (/email address not authorized/i.test(message)) {
    return "Email delivery is not set up for this project yet. Add custom SMTP in Supabase, then try again.";
  }
  if (error.status >= 400 && error.status < 500 && /otp|token|code|invalid|expired/i.test(message)) {
    return "That code is not right or has expired. Ask for a new one.";
  }
  return message;
}

async function sendEmailCode(rawEmail: unknown) {
  try {
    assertConfigured();
    const email = normalizeEmail(rawEmail);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, message: "Enter a valid email address." };
    }
    await request<unknown>(authUrl("/otp"), {
      method: "POST",
      body: JSON.stringify({ email, create_user: true, gotrue_meta_security: {} }),
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: emailCodeError(error) };
  }
}

async function verifyEmailCode(rawEmail: unknown, rawCode: unknown) {
  try {
    assertConfigured();
    const email = normalizeEmail(rawEmail);
    const code = typeof rawCode === "string" ? rawCode.replace(/\D/g, "") : "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, message: "Enter a valid email address." };
    }
    if (code.length < CODE_MIN || code.length > CODE_MAX) {
      return { ok: false, message: "Enter the code from the email." };
    }
    const data = await request<AuthBody>(authUrl("/verify"), {
      method: "POST",
      body: JSON.stringify({ type: "email", email, token: code }),
    });
    const session = toSession(data);
    if (!session) return { ok: false, message: "That code could not be used. Ask for a new one." };
    storeSession(session);
    return { ok: true, ...status() };
  } catch (error) {
    return { ok: false, message: emailCodeError(error) };
  }
}

/* ---- State and chat rows ---- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Renderer-supplied chat index for a targeted pull; unknown shapes are ignored. */
function localHeads(raw: unknown): ChatHead[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const heads: ChatHead[] = [];
  for (const value of raw) {
    if (!isRecord(value) || typeof value.id !== "string") continue;
    heads.push({
      id: value.id.slice(0, 120),
      updatedAt:
        typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : 0,
    });
  }
  return heads;
}

async function readRemoteState(session: StoredSession): Promise<StateRow | null> {
  const rows = await db<StateRow[]>("/save_state?select=state,saved_at", { method: "GET" }, session);
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

function toCloudChat(row: ChatRow): CloudChat | null {
  // New rows are compressed strings; saves written before compression are plain arrays.
  const messages = expandMessages(row.messages);
  if (typeof row.chat_id !== "string" || !messages) return null;
  return {
    id: row.chat_id,
    title: typeof row.title === "string" ? row.title : "Chat",
    updatedAt: typeof row.updated_at === "number" ? row.updated_at : 0,
    messages: messages as CloudChat["messages"],
  };
}

/** Ids and timestamps only: the common sync reads this instead of every transcript. */
async function readRemoteIndex(session: StoredSession): Promise<ChatHead[]> {
  const heads: ChatHead[] = [];
  for (let offset = 0; ; offset += CHAT_PAGE) {
    const rows = await db<ChatRow[]>(
      `/save_chats?select=chat_id,updated_at&order=updated_at.asc,chat_id.asc&limit=${CHAT_PAGE}&offset=${offset}`,
      { method: "GET" },
      session,
    );
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      if (typeof row.chat_id !== "string") continue;
      heads.push({
        id: row.chat_id,
        updatedAt: typeof row.updated_at === "number" ? row.updated_at : 0,
      });
    }
    if (rows.length < CHAT_PAGE) break;
  }
  return heads;
}

/** PostgREST `in` list for chat ids, quoted once and then safely encoded. */
function chatIdList(ids: readonly string[]): string {
  const list = ids.map((id) => `"${id.replace(/(["\\])/g, "\\$1")}"`).join(",");
  return encodeURIComponent(list);
}

/** Full transcripts for the given chats, in small id batches. */
async function readChatsByIds(session: StoredSession, ids: readonly string[]): Promise<CloudChat[]> {
  const chats: CloudChat[] = [];
  for (let index = 0; index < ids.length; index += CHAT_ID_BATCH) {
    const rows = await db<ChatRow[]>(
      `/save_chats?select=chat_id,title,updated_at,messages&chat_id=in.(${chatIdList(ids.slice(index, index + CHAT_ID_BATCH))})`,
      { method: "GET" },
      session,
    );
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const chat = toCloudChat(row);
      if (chat) chats.push(chat);
    }
  }
  return chats;
}

/** Remove the cloud copies of deleted chats. Returns after every batch has been deleted. */
async function deleteChatsByIds(session: StoredSession, ids: readonly string[]): Promise<void> {
  for (let index = 0; index < ids.length; index += CHAT_ID_BATCH) {
    await db<null>(
      `/save_chats?user_id=eq.${encodeURIComponent(session.user.id)}&chat_id=in.(${chatIdList(ids.slice(index, index + CHAT_ID_BATCH))})`,
      { method: "DELETE" },
      session,
    );
  }
}

async function readAllChats(session: StoredSession): Promise<CloudChat[]> {
  const chats: CloudChat[] = [];
  for (let offset = 0; ; offset += CHAT_PAGE) {
    const rows = await db<ChatRow[]>(
      `/save_chats?select=chat_id,title,updated_at,messages&order=updated_at.asc,chat_id.asc&limit=${CHAT_PAGE}&offset=${offset}`,
      { method: "GET" },
      session,
    );
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      const chat = toCloudChat(row);
      if (chat) chats.push(chat);
    }
    if (rows.length < CHAT_PAGE) break;
  }
  return chats;
}

/** Sanitized preferences from the small state row; a push merges these when local values are absent. */
function remoteStateParts(
  row: StateRow | null,
): Pick<CloudPayload, "settings" | "skills" | "themes" | "shell" | "deletedChats" | "pinnedChats"> {
  const state = row && isRecord(row.state) ? row.state : {};
  const clean = sanitizePayload(
    {
      chats: [],
      themes: state.themes,
      shell: state.shell,
      deletedChats: state.deletedChats,
      pinnedChats: state.pinnedChats,
    },
    { settings: state.settings, skills: state.skills, home: homeDir(), now: 0 },
  );
  return {
    settings: clean.settings,
    skills: clean.skills,
    themes: clean.themes,
    shell: clean.shell,
    deletedChats: clean.deletedChats,
    pinnedChats: clean.pinnedChats,
  };
}

function payloadFrom(row: StateRow | null, chats: CloudChat[]): CloudPayload | null {
  if (!row && chats.length === 0) return null;
  const state = row && isRecord(row.state) ? row.state : {};
  const savedAt = row && typeof row.saved_at === "number" ? row.saved_at : Date.now();
  return sanitizePayload(
    {
      chats,
      themes: state.themes,
      shell: state.shell,
      deletedChats: state.deletedChats,
      pinnedChats: state.pinnedChats,
    },
    { settings: state.settings, skills: state.skills, home: homeDir(), now: savedAt },
  );
}

async function probe() {
  try {
    const session = await ensureSession();
    const [row, index] = await Promise.all([readRemoteState(session), readRemoteIndex(session)]);
    return {
      ok: true,
      found: Boolean(row) || index.length > 0,
      updatedAt: row && typeof row.saved_at === "number" ? row.saved_at : null,
    };
  } catch (error) {
    return { ok: false, message: errorText(error) };
  }
}

/**
 * Pull only what this device is missing. With `local`, full transcripts are fetched only for chats
 * that are new or newer in the cloud. Without it (export, restore, diagnostics), everything comes
 * down. A device with no local history passes an empty list and therefore pulls the whole save.
 */
async function pullPayload(local?: readonly ChatHead[]): Promise<CloudPayload | null> {
  const session = await ensureSession();
  const [row, index] = await Promise.all([readRemoteState(session), readRemoteIndex(session)]);
  if (!row && index.length === 0) return null;
  const deletedIds = new Set((remoteStateParts(row).deletedChats ?? []).map((entry) => entry.id));
  const wanted = (local ? staleChats(index, local) : index).filter((chat) => !deletedIds.has(chat.id));
  const chats = wanted.length > 0 ? await readChatsByIds(session, wanted.map((chat) => chat.id)) : [];
  const payload = payloadFrom(row, chats);
  if (payload) {
    const state = readState();
    writeState({ ...state, lastSavedAt: Math.max(state.lastSavedAt ?? 0, payload.savedAt) });
  }
  return payload;
}

type ChatWrite = {
  user_id: string;
  chat_id: string;
  title: string;
  updated_at: number;
  /** `sfz1:` base64 Brotli of the full message array, or a plain array for tiny transcripts. */
  messages: unknown;
};

async function upsertChats(session: StoredSession, chats: readonly CloudChat[]): Promise<void> {
  let batch: ChatWrite[] = [];
  let bytes = 2;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const rows = batch;
    batch = [];
    bytes = 2;
    await db<null>(
      "/save_chats?on_conflict=user_id,chat_id",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(rows),
      },
      session,
    );
  };
  for (const chat of chats) {
    const row: ChatWrite = {
      user_id: session.user.id,
      chat_id: chat.id,
      title: chat.title,
      updated_at: chat.updatedAt,
      messages: await encodeMessages(chat.messages),
    };
    const size = Buffer.byteLength(JSON.stringify(row));
    // Batch by both count and bytes so one large transcript cannot fail a whole save.
    if (batch.length > 0 && (batch.length >= CHAT_BATCH || bytes + size > MAX_UPLOAD_BYTES)) {
      await flush();
    }
    batch.push(row);
    bytes += size;
  }
  await flush();
}

async function pushPayload(input: unknown) {
  const session = await ensureSession();
  const local = sanitizePayload(input, {
    settings: saveHooks().getSettings(),
    skills: saveHooks().getSkills(),
    home: homeDir(),
  });
  const parts = {
    settings: local.settings,
    skills: local.skills,
    themes: local.themes,
    shell: local.shell,
    deletedChats: local.deletedChats,
    pinnedChats: local.pinnedChats,
  };
  const inputSig = stateSignature(parts);
  const previous = readState();

  // The state row carries tombstones now, so every push needs it before uploading a chat that
  // another PC deleted. The index is tiny; full transcripts are only read for newer records.
  const [index, row] = await Promise.all([readRemoteIndex(session), readRemoteState(session)]);
  const remote = remoteStateParts(row);
  const deletedChats = mergeTombstones(local.deletedChats ?? [], remote.deletedChats ?? []);
  const effectiveTombstones = deletedChats.length > 0 ? deletedChats : undefined;
  const deletedIds = new Set(deletedChats.map((entry) => entry.id));
  const liveChats = local.chats.filter((chat) => !deletedIds.has(chat.id));

  const effective = {
    settings: local.settings ?? remote.settings,
    skills: local.skills ?? remote.skills,
    themes: local.themes ?? remote.themes,
    shell: local.shell ?? remote.shell,
    deletedChats: effectiveTombstones,
    pinnedChats: local.pinnedChats ?? remote.pinnedChats,
  };
  const effectiveSig = stateSignature(effective);
  const refreshState = !row || previous.stateSig !== effectiveSig || previous.inputSig !== inputSig;

  const changed = changedChats(liveChats, index);
  await upsertChats(session, changed);

  // A deleted chat must disappear from the cloud, not just from this PC's index. Delete only the
  // ids the remote index still has; repeating that is harmless, and avoids unnecessary requests.
  const cloudDeleted = index.filter((chat) => deletedIds.has(chat.id)).map((chat) => chat.id);
  if (cloudDeleted.length > 0) await deleteChatsByIds(session, cloudDeleted);

  const savedAt = Date.now();
  if (refreshState) {
    await db<null>(
      "/save_state?on_conflict=user_id",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify([
          { user_id: session.user.id, state: { v: 1, savedAt, ...effective }, saved_at: savedAt },
        ]),
      },
      session,
    );
  }

  // Bring back conversations another PC saved after this one last synced. Only those transcripts
  // are downloaded; the renderer merges them with the local copies.
  const stale = staleChats(
    index,
    liveChats.map((chat) => ({ id: chat.id, updatedAt: chat.updatedAt })),
  ).filter((chat) => !deletedIds.has(chat.id));
  const remoteNewer = stale.length > 0
    ? await readChatsByIds(session, stale.map((chat) => chat.id))
    : [];
  const payload: CloudPayload = {
    v: 1,
    savedAt,
    chats: [...liveChats, ...remoteNewer].sort((a, b) => b.updatedAt - a.updatedAt),
    deletedChats: effectiveTombstones,
    settings: effective.settings,
    skills: effective.skills,
    themes: effective.themes,
    shell: effective.shell,
    pinnedChats: effective.pinnedChats,
  };

  writeState({ ...readState(), lastSavedAt: savedAt, inputSig, stateSig: effectiveSig });
  return { ok: true, payload, merged: remoteNewer.length > 0, savedAt, uploaded: changed.length };
}

async function deleteCloud() {
  try {
    const session = await ensureSession();
    await db<null>(
      `/save_chats?user_id=eq.${encodeURIComponent(session.user.id)}`,
      { method: "DELETE" },
      session,
    );
    await db<null>(
      `/save_state?user_id=eq.${encodeURIComponent(session.user.id)}`,
      { method: "DELETE" },
      session,
    );
    const state = readState();
    writeState({ sessionEnc: state.sessionEnc, autoSave: state.autoSave });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: errorText(error) };
  }
}

async function exportSave() {
  try {
    const payload = await pullPayload();
    if (!payload) return { ok: false, message: "There is no cloud save yet." };
    const chosen = await dialog.showSaveDialog({
      title: "Export StudioForge save",
      defaultPath: path.join(app.getPath("downloads"), "studioforge-save.json"),
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (chosen.canceled || !chosen.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(chosen.filePath, JSON.stringify(payload, null, 2), "utf8");
    return { ok: true, path: chosen.filePath };
  } catch (error) {
    return { ok: false, message: errorText(error) };
  }
}

async function restoreSettings() {
  try {
    const session = await ensureSession();
    const row = await readRemoteState(session);
    if (!row) return { ok: false, message: "There is no cloud save yet." };
    const parts = remoteStateParts(row);
    return saveHooks().applySettings(parts.settings, parts.skills);
  } catch (error) {
    return { ok: false, message: errorText(error) };
  }
}

async function signOut() {
  const session = readSession();
  if (session) {
    try {
      await request(authUrl("/logout"), { method: "POST" }, session.accessToken);
    } catch {
      // A local sign-out must work even when the network is down.
    }
  }
  clearAccount();
  return { ok: true, ...status() };
}

export function registerSupabaseSaveIpc(service: SupabaseSaveHooks): void {
  hooksRef = service;

  ipcMain.handle("save:status", () => status());

  ipcMain.handle("save:signUp", (_event, input: { email?: unknown; password?: unknown }) =>
    signUp(input?.email, input?.password),
  );

  ipcMain.handle("save:signIn", (_event, input: { email?: unknown; password?: unknown }) =>
    signIn(input?.email, input?.password),
  );

  ipcMain.handle("save:sendEmailCode", (_event, input: { email?: unknown }) =>
    sendEmailCode(input?.email),
  );

  ipcMain.handle("save:verifyEmailCode", (_event, input: { email?: unknown; code?: unknown }) =>
    verifyEmailCode(input?.email, input?.code),
  );

  ipcMain.handle("save:signOut", () => signOut());

  ipcMain.handle("save:probe", () => probe());

  ipcMain.handle("save:pull", (_event, input: { chats?: unknown } | undefined) =>
    enqueue(async () => {
      try {
        const payload = await pullPayload(localHeads(input?.chats));
        return { ok: true, payload };
      } catch (error) {
        return { ok: false, code: "error", message: errorText(error) };
      }
    }),
  );

  ipcMain.handle("save:push", (_event, input: unknown) =>
    enqueue(async () => {
      try {
        return { ...(await pushPayload(input)) };
      } catch (error) {
        return { ok: false, code: "error", message: errorText(error) };
      }
    }),
  );

  ipcMain.handle("save:setAutoSave", (_event, enabled: unknown) => {
    writeState({ ...readState(), autoSave: enabled !== false });
    return { ok: true, autoSave: enabled !== false };
  });

  ipcMain.handle("save:deleteCloud", () => enqueue(() => deleteCloud()));

  ipcMain.handle("save:export", () => enqueue(() => exportSave()));

  ipcMain.handle("save:restoreSettings", () => enqueue(() => restoreSettings()));
}
