import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { normalizeDisplayName } from "./displayName";

/**
 * The public identity attached to the signed-in account. It is kept on this PC (like the
 * leaderboard name it replaces) and copied into shared status files by the leaderboard module.
 * A small avatar is stored as a data URL so it travels with the account without a second bucket.
 */
export type AccountProfile = { name: string; avatar: string };

type StoredProfile = { name?: string; avatar?: string; updatedAt?: number };
type ProfileFile = { version?: number; profiles?: Record<string, StoredProfile> };

const MAX_AVATAR_CHARS = 160_000;

const profileFile = () => path.join(app.getPath("userData"), "account-profiles.json");

function readFile(): ProfileFile {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(profileFile(), "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as ProfileFile) : {};
  } catch {
    return {};
  }
}

function writeFile(next: ProfileFile): void {
  const file = profileFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
  fs.renameSync(temporary, file);
}

const accountKey = (email: string): string => email.trim().toLowerCase().slice(0, 254);

/**
 * Avatar input is either an uploaded image (data URL) or an avatar URL already on the account.
 * Shared leaderboard files are stricter: remote URLs would turn a board row into a tracking
 * pixel, so those only accept embedded images.
 */
export function normalizeAvatar(value: unknown, allowRemote = true): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return "";
  if (/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=\s]+$/i.test(text)) {
    return text.length <= MAX_AVATAR_CHARS ? text : "";
  }
  if (allowRemote && /^https:\/\/[^\s]+$/i.test(text) && text.length <= 500) return text;
  return "";
}

export function hasAccountProfile(email: string): boolean {
  return Boolean(readFile().profiles?.[accountKey(email)]);
}

export function readAccountProfile(email: string): AccountProfile {
  const stored = readFile().profiles?.[accountKey(email)];
  return {
    name: normalizeDisplayName(stored?.name),
    avatar: normalizeAvatar(stored?.avatar),
  };
}

export function saveAccountProfile(
  email: string,
  input: { name?: unknown; avatar?: unknown },
): { ok: true; profile: AccountProfile } | { ok: false; message: string } {
  const rawAvatar = typeof input?.avatar === "string" ? input.avatar.trim() : "";
  const avatar = rawAvatar ? normalizeAvatar(rawAvatar) : "";
  if (rawAvatar && !avatar) {
    return { ok: false, message: "Use a PNG, JPEG or WebP image under 160 KB, or remove the photo." };
  }
  const profile: AccountProfile = {
    name: normalizeDisplayName(input?.name),
    avatar,
  };
  const file = readFile();
  const profiles = { ...(file.profiles ?? {}) };
  profiles[accountKey(email)] = { ...profile, updatedAt: Date.now() };
  writeFile({ version: 1, profiles });
  return { ok: true, profile };
}
