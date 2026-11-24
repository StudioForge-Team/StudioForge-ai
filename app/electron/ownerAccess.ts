import { createHash } from "node:crypto";

/**
 * The owner's account gets every preset. The value is the SHA-256 of the normalized sign-in
 * email, so the email itself is not stored in the repository. This is an entitlement check, not
 * authentication: it only runs after the main process has a real saved account session.
 */
const OWNER_EMAIL_SHA256 = "30fd60a8fb459606e3e73fe4f3ddf2a93c85bb05048858d2b1160328dd52ca36";

export function isOwnerAccount(email: unknown): boolean {
  if (typeof email !== "string") return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return createHash("sha256").update(normalized).digest("hex") === OWNER_EMAIL_SHA256;
}