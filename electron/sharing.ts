import crypto from "node:crypto";

/** What a shared key may be used for. Any field left out means "no limit of that kind". */
export type ShareLimits = {
  /** Total replies the recipient may send with the key. */
  messages?: number;
  /** Total tokens (input + output) the recipient may spend. */
  tokens?: number;
  /** Wall-clock expiry, epoch milliseconds. */
  expiresAt?: number;
};

/** The encrypted contents of a share code. The key itself is inside, so the code is a secret. */
export type SharePayload = {
  v: 1;
  providerId: string;
  baseUrl: string;
  apiKey: string;
  keyLabel?: string;
  from?: string;
  limits?: ShareLimits;
  createdAt: number;
};

/** Usage counters that live on the recipient's imported key. */
export type ShareUse = ShareLimits & {
  usedMessages: number;
  usedTokens: number;
  /** Who the code says it came from. Free text, chosen by the sender. */
  from?: string;
  shareId: string;
  importedAt: number;
  /** Epoch ms of the last reply sent with this key on this PC, for the Sharing list. */
  lastUsedAt?: number;
};

/** What an issued code still grants, judged on the sender's side. */
export type OutStatus = { expired: boolean; text: string };

export type Quota = {
  blocked: boolean;
  reason?: string;
  messagesLeft?: number;
  tokensLeft?: number;
  expired: boolean;
  daysLeft?: number;
};

const PREFIX = "SFKEY1";
/** 120k iterations is slow enough to make guessing a passphrase expensive, still instant to open. */
const ITERATIONS = 120000;

function b64(buf: Buffer): string {
  return buf.toString("base64url");
}

export function sealShare(payload: SharePayload, passphrase: string): string {
  if (!passphrase || passphrase.trim().length < 6) {
    throw new Error("Use a passphrase of at least 6 characters. It is the only way to open the code.");
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.pbkdf2Sync(passphrase.trim(), salt, ITERATIONS, 32, "sha256");
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, b64(salt), b64(iv), b64(tag), b64(body)].join(".");
}

/** Accepts a pasted code with line breaks or spaces around it. */
export function normalizeShareCode(code: string): string {
  return code.replace(/\s+/g, "");
}

export function openShare(code: string, passphrase: string): SharePayload {
  const parts = normalizeShareCode(code).split(".");
  if (parts.length !== 5 || parts[0] !== PREFIX) {
    throw new Error("That does not look like a StudioForge share code. Paste the whole line that starts with SFKEY1.");
  }
  if (!passphrase.trim()) throw new Error("Enter the passphrase that came with the code.");
  const [, saltB64, ivB64, tagB64, bodyB64] = parts;
  let parsed: unknown;
  try {
    const salt = Buffer.from(saltB64, "base64url");
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    // Node throws before returning the key material if the passphrase is wrong, which is the point.
    const key = crypto.pbkdf2Sync(passphrase.trim(), salt, ITERATIONS, 32, "sha256");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const out = Buffer.concat([decipher.update(Buffer.from(bodyB64, "base64url")), decipher.final()]);
    parsed = JSON.parse(out.toString("utf8"));
  } catch {
    throw new Error("The code could not be opened. Check the passphrase and that the whole code was pasted.");
  }
  const p = parsed as Partial<SharePayload>;
  if (p.v !== 1 || typeof p.providerId !== "string" || typeof p.baseUrl !== "string" || typeof p.apiKey !== "string" || !p.apiKey) {
    throw new Error("That code is incomplete or from a different version of StudioForge.");
  }
  if (!/^https?:\/\//i.test(p.baseUrl)) throw new Error("That code points at an address that is not http or https.");
  return {
    v: 1,
    providerId: p.providerId,
    baseUrl: p.baseUrl.replace(/\/+$/, ""),
    apiKey: p.apiKey,
    keyLabel: typeof p.keyLabel === "string" ? p.keyLabel : undefined,
    from: typeof p.from === "string" ? p.from : undefined,
    limits: normalizeLimits(p.limits),
    createdAt: typeof p.createdAt === "number" ? p.createdAt : Date.now(),
  };
}

/** Drops empty or nonsensical limits, so "0" never means unlimited by accident. */
export function normalizeLimits(input?: Partial<ShareLimits> | null): ShareLimits | undefined {
  if (!input) return undefined;
  const out: ShareLimits = {};
  if (typeof input.messages === "number" && Number.isFinite(input.messages) && input.messages > 0) {
    out.messages = Math.floor(input.messages);
  }
  if (typeof input.tokens === "number" && Number.isFinite(input.tokens) && input.tokens > 0) {
    out.tokens = Math.floor(input.tokens);
  }
  if (typeof input.expiresAt === "number" && Number.isFinite(input.expiresAt) && input.expiresAt > Date.now()) {
    out.expiresAt = Math.floor(input.expiresAt);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function days(ms: number): string {
  const d = ms / 86_400_000;
  if (d >= 2) return `${Math.ceil(d)} days`;
  const h = ms / 3_600_000;
  if (h >= 2) return `${Math.ceil(h)} hours`;
  return `${Math.max(1, Math.ceil(ms / 60_000))} minutes`;
}

/** Reads a shared key's counters against the limits it was issued with. */
export function quotaStatus(shared: ShareUse | undefined, now = Date.now()): Quota {
  if (!shared) return { blocked: false, expired: false };
  const expired = typeof shared.expiresAt === "number" && now >= shared.expiresAt;
  const messagesLeft = typeof shared.messages === "number" ? Math.max(0, shared.messages - shared.usedMessages) : undefined;
  const tokensLeft = typeof shared.tokens === "number" ? Math.max(0, shared.tokens - shared.usedTokens) : undefined;
  const daysLeft = typeof shared.expiresAt === "number" && !expired ? Math.ceil((shared.expiresAt - now) / 86_400_000) : undefined;
  if (expired) {
    return { blocked: true, expired: true, reason: `This shared key expired ${days(now - (shared.expiresAt ?? now))} ago.`, messagesLeft, tokensLeft };
  }
  if (messagesLeft !== undefined && messagesLeft <= 0) {
    return { blocked: true, expired: false, reason: "This shared key has used all of its messages.", messagesLeft, tokensLeft };
  }
  if (tokensLeft !== undefined && tokensLeft <= 0) {
    return { blocked: true, expired: false, reason: "This shared key has used its whole token budget.", messagesLeft, tokensLeft };
  }
  return { blocked: false, expired: false, messagesLeft, tokensLeft, daysLeft };
}

/** One line for the key list, e.g. "120 of 200 messages left · expires in 5 days". */
export function quotaSummary(shared: ShareUse, now = Date.now()): string {
  const q = quotaStatus(shared, now);
  const bits: string[] = [];
  if (q.messagesLeft !== undefined) bits.push(`${q.messagesLeft.toLocaleString()} of ${shared.messages?.toLocaleString()} messages left`);
  if (q.tokensLeft !== undefined) bits.push(`${q.tokensLeft.toLocaleString()} tokens left`);
  if (shared.expiresAt) {
    // The same wording the panel uses, so minutes and hours never read as "1 day".
    bits.push(q.expired ? "expired" : `expires in ${days(shared.expiresAt - now)}`);
  }
  if (bits.length === 0) return "No limits set";
  return bits.join(" · ");
}

/**
 * A one-line warning when a shared key is close to running out, so the last
 * allowed message is not a surprise. Returns null while there is room to spare.
 */
export function lowAllowance(shared: ShareUse | undefined, now = Date.now()): string | null {
  if (!shared) return null;
  const q = quotaStatus(shared, now);
  if (q.blocked) return null;
  if (q.messagesLeft !== undefined && q.messagesLeft <= 2) {
    return q.messagesLeft === 1 ? "Only 1 message left on this shared key." : `Only ${q.messagesLeft} messages left on this shared key.`;
  }
  if (q.tokensLeft !== undefined) {
    const budget = shared.tokens ?? 0;
    // A percentage floor keeps a big budget from crying wolf, the flat floor keeps a small one honest.
    const floor = Math.max(1_000, Math.round(budget * 0.1));
    if (q.tokensLeft <= floor) return `About ${q.tokensLeft.toLocaleString()} tokens left on this shared key.`;
  }
  if (typeof shared.expiresAt === "number" && shared.expiresAt - now <= 86_400_000) {
    return `This shared key stops working in ${days(shared.expiresAt - now)}.`;
  }
  return null;
}

/** Runs a code the sender handed out through the clock, without needing the recipient. */
export function outStatus(limits: ShareLimits | undefined, now = Date.now()): OutStatus {
  const expiresAt = limits?.expiresAt;
  if (typeof expiresAt !== "number") return { expired: false, text: "No expiry" };
  if (now >= expiresAt) return { expired: true, text: `Expired ${new Date(expiresAt).toLocaleDateString()}` };
  return { expired: false, text: `Valid until ${new Date(expiresAt).toLocaleDateString()} · ${days(expiresAt - now)} left` };
}

/** How long an issued code was meant to last, in whole hours, for a replacement code. */
export function hoursForReplacement(limits: ShareLimits | undefined, createdAt: number): number | undefined {
  if (typeof limits?.expiresAt !== "number") return undefined;
  const hours = Math.round((limits.expiresAt - createdAt) / 3_600_000);
  return hours > 0 ? hours : undefined;
}

/** Stable id for one issued code, so importing it twice replaces rather than duplicates. */
export function shareIdFor(p: SharePayload): string {
  return crypto.createHash("sha256").update(`${p.providerId}|${p.baseUrl}|${p.apiKey}|${p.createdAt}`).digest("hex").slice(0, 20);
}
