import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { checkAvatarImage } from "./avatarModeration";
import { checkDisplayName, cleanDisplayName } from "./nameModeration";
import { isOwnerAccount } from "./ownerAccess";

/**
 * The public identity attached to the signed-in account. It is kept on this PC (like the
 * leaderboard name it replaces) and copied into shared status files by the leaderboard module.
 * A small avatar is stored as a data URL so it travels with the account without a second bucket.
 */
export type AccountProfile = { name: string; avatar: string };

type StoredProfile = { name?: string; avatar?: string; avatarCheckedAt?: number; updatedAt?: number };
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
 * Avatars are embedded data URLs. Callers that only render an existing account may allow a remote
 * URL, but saved profiles and shared leaderboard files accept embedded images only, so a board row
 * cannot become a tracking pixel.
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
  const owner = isOwnerAccount(email);
  return {
    // A saved name is filtered on every read, and a photo is only ever exposed on the owner
    // account. Old unchecked photos stay hidden until the profile is saved again.
    name: cleanDisplayName(stored?.name, { allowProductName: owner }),
    avatar: owner && stored?.avatarCheckedAt ? normalizeAvatar(stored.avatar, false) : "",
  };
}

/**
 * Saves a moderated public identity. Photos must be embedded, and are classified locally before
 * they are written to disk; a name that violates the policy is rejected with a user-facing reason.
 */
export async function saveAccountProfile(
  email: string,
  input: { name?: unknown; avatar?: unknown },
): Promise<{ ok: true; profile: AccountProfile } | { ok: false; message: string }> {
  const owner = isOwnerAccount(email);
  const name = checkDisplayName(input?.name, { allowProductName: owner });
  if (!name.ok) return name;
  const rawAvatar = typeof input?.avatar === "string" ? input.avatar.trim() : "";
  if (rawAvatar && !owner) {
    return { ok: false, message: "Profile photos are limited to the StudioForge owner account." };
  }
  const avatar = rawAvatar ? normalizeAvatar(rawAvatar, false) : "";
  if (rawAvatar && !avatar) {
    return { ok: false, message: "Upload a PNG, JPEG or WebP image under 160 KB from this PC, or remove the photo." };
  }
  if (avatar) {
    const safety = await checkAvatarImage(avatar);
    if (!safety.safe) return { ok: false, message: safety.message };
  }
  const profile: AccountProfile = { name: name.name, avatar };
  const file = readFile();
  const profiles = { ...(file.profiles ?? {}) };
  profiles[accountKey(email)] = {
    ...profile,
    ...(avatar ? { avatarCheckedAt: Date.now() } : {}),
    updatedAt: Date.now(),
  };
  writeFile({ version: 1, profiles });
  return { ok: true, profile };
}
