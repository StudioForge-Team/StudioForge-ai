import { AURUM_THEME_ID, EMBER_THEME_ID, NEBULA_THEME_ID, type ThemeId } from "./themes";

/**
 * Public half of the sponsor-code signing key. Codes are signed offline with
 * `npm run sponsor:code`, so verification needs no network, account or GitHub API — just this key.
 * Regenerate the pair with `npm run sponsor:keygen` and paste the new public key here.
 */
const SPONSOR_PUBLIC_KEY =
  "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEFyPS9sXZ8/cnpWYLJMXY57EsWlp+2QwvYJZJPNzViCGlNKdCYGYKoVBDv8Q/FbD8hEIY7MUM2H4avfY5aMU6JQ==";

const TOTAL_KEY = "sf.sponsor.total.v1";
const REDEEMED_KEY = "sf.sponsor.redeemed.v1";

export type SponsorUnlock = {
  minTotal: number;
  themeId: ThemeId;
  name: string;
  blurb: string;
};

/** Ordered by threshold; every tier stays owned once it is unlocked. */
export const SPONSOR_UNLOCKS: readonly SponsorUnlock[] = [
  {
    minTotal: 1,
    themeId: EMBER_THEME_ID,
    name: "Ember",
    blurb: "Any amount: copper light and rose heat.",
  },
  {
    minTotal: 50,
    themeId: NEBULA_THEME_ID,
    name: "Nebula",
    blurb: "$50 total: indigo space with cyan and violet light.",
  },
  {
    minTotal: 100,
    themeId: AURUM_THEME_ID,
    name: "Aurum",
    blurb: "$100 total: black glass, gold hairlines, slow sheen.",
  },
];

function loadRedeemedCodeIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(REDEEMED_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

function rememberRedeemedCode(id: string): void {
  try {
    const ids = loadRedeemedCodeIds();
    if (!ids.includes(id)) localStorage.setItem(REDEEMED_KEY, JSON.stringify([...ids, id]));
  } catch {
    // Without storage a code could be redeemed again, but the theme still unlocks this session.
  }
}

export function loadSponsorTotal(): number {
  try {
    const stored = Number(localStorage.getItem(TOTAL_KEY) || 0);
    return Number.isFinite(stored) && stored > 0 ? stored : 0;
  } catch {
    return 0;
  }
}

export function saveSponsorTotal(total: number): void {
  try {
    localStorage.setItem(TOTAL_KEY, String(Math.floor(total)));
  } catch {
    // Without storage the theme stays owned for this session only.
  }
}

export function sponsorThemeIdsForTotal(total: number): ThemeId[] {
  return SPONSOR_UNLOCKS.filter((unlock) => total >= unlock.minTotal).map((unlock) => unlock.themeId);
}

export function topSponsorThemeForTotal(total: number): ThemeId | null {
  const unlocked = SPONSOR_UNLOCKS.filter((unlock) => total >= unlock.minTotal);
  return unlocked.length > 0 ? unlocked[unlocked.length - 1].themeId : null;
}

export type SponsorCodeResult =
  | { ok: true; total: number; codeId: string }
  | { ok: false; message: string };

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalised = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalised.padEnd(Math.ceil(normalised.length / 4) * 4, "=");
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

/**
 * A code looks like `SF1.<base64url payload>.<base64url signature>`. The signature covers the
 * payload exactly as sent, so editing the total or the username invalidates it.
 */
export async function verifySponsorCode(code: string): Promise<SponsorCodeResult> {
  // Codes often arrive wrapped across lines in a message; ignore any whitespace.
  const parts = code.replace(/\s+/g, "").split(".");
  if (parts.length !== 3 || parts[0] !== "SF1") {
    return { ok: false, message: "That does not look like a StudioForge donation code." };
  }

  let payloadBytes: Uint8Array<ArrayBuffer>;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    payloadBytes = fromBase64Url(parts[1]);
    signature = fromBase64Url(parts[2]);
  } catch {
    return { ok: false, message: "That code is damaged. Copy the whole line and try again." };
  }

  if (!SPONSOR_PUBLIC_KEY) {
    return { ok: false, message: "Donation codes are not configured in this build." };
  }

  try {
    const key = await crypto.subtle.importKey(
      "spki",
      fromBase64Url(SPONSOR_PUBLIC_KEY),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      signature,
      payloadBytes,
    );
    if (!valid) {
      return { ok: false, message: "That code could not be verified. Check that you copied all of it." };
    }

    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      v?: unknown;
      total?: unknown;
      id?: unknown;
    };
    if (payload.v !== 1 || typeof payload.total !== "number" || !Number.isFinite(payload.total) || payload.total <= 0) {
      return { ok: false, message: "That code has an unexpected format." };
    }

    // Each code carries a unique id, so a code that already unlocked themes on this PC
    // cannot be pasted a second time. Fresh codes for a higher total still work.
    const id = typeof payload.id === "string" ? payload.id.trim() : "";
    if (id && loadRedeemedCodeIds().includes(id)) {
      return { ok: false, message: "This code has already been redeemed on this PC." };
    }

    const total = Math.floor(payload.total);
    saveSponsorTotal(Math.max(loadSponsorTotal(), total));
    if (id) rememberRedeemedCode(id);
    return { ok: true, total, codeId: id };
  } catch {
    return { ok: false, message: "This build could not check donation codes." };
  }
}
