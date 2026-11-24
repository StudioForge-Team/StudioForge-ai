import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { hasAccountProfile, readAccountProfile } from "./accountProfile";
import { cleanDisplayName } from "./nameModeration";
import { isOwnerAccount } from "./ownerAccess";
import { currentAccount } from "./supabaseSave";

const settingsFile = () => path.join(app.getPath("userData"), "settings.json");

/** The old leaderboard name is kept as a migration fallback for the first account profile. */
function legacyDisplayName(owner: boolean): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), "utf8")) as { displayName?: unknown };
    return cleanDisplayName(parsed.displayName, { allowProductName: owner });
  } catch {
    return "";
  }
}

/**
 * The public name used on every shared leaderboard. It belongs to the signed-in account: a
 * signed-out PC stays off the boards, and the previous local leaderboard name is only a fallback
 * while the account has no saved profile yet.
 */
export function savedDisplayName(): string {
  const account = currentAccount();
  if (!account) return "";
  const owner = isOwnerAccount(account.email);
  const profile = readAccountProfile(account.email);
  // Once a profile has been saved, clearing the name means Anonymous; it must not fall back to
  // the old local leaderboard name or the auth provider's metadata.
  if (hasAccountProfile(account.email)) return profile.name;
  return cleanDisplayName(account.displayName || legacyDisplayName(owner), { allowProductName: owner });
}

/** The moderated avatar that appears beside the name on boards this PC can see. */
export function savedAvatar(): string {
  const account = currentAccount();
  if (!account) return "";
  return readAccountProfile(account.email).avatar;
}
