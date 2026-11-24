import { normalizeDisplayName } from "./displayName";

/**
 * Public names appear on leaderboards and inside shared status files. This is a local first pass:
 * it catches explicit terms, common leetspeak/separator tricks, and names that impersonate the app
 * or its staff. It is deliberately conservative about ordinary words.
 */

const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "8": "b",
  "9": "g",
  "@": "a",
  $: "s",
  "!": "i",
  "|": "i",
  "+": "t",
};

/** Short or ambiguous terms are matched as whole words only. */
const BLOCKED_WORDS = new Set([
  "ass",
  "cock",
  "cum",
  "dick",
  "fag",
  "kike",
  "kys",
  "nazi",
  "pedo",
  "porn",
  "rape",
  "sex",
  "sexy",
  "shit",
  "slut",
  "spic",
  "tits",
  "xxx",
]);

/** Longer, unambiguous terms are also matched inside obfuscated compounds. */
const BLOCKED_PARTS = [
  "asshole",
  "bastard",
  "bitch",
  "blowjob",
  "bullshit",
  "cocksucker",
  "cunt",
  "dickhead",
  "dildo",
  "faggot",
  "fuck",
  "handjob",
  "heilhitler",
  "hentai",
  "hitler",
  "killyourself",
  "molest",
  "nazi",
  "nigga",
  "nigger",
  "onlyfan",
  "paedophile",
  "pedophile",
  "porn",
  "pussy",
  "rapist",
  "retard",
  "tranny",
  "wetback",
  "whitepower",
  "whore",
] as const;

const RESERVED_WORDS = new Set([
  "admin",
  "administrator",
  "developer",
  "moderator",
  "official",
  "owner",
  "staff",
  "support",
]);

const URL_LIKE = /(?:https?:\/\/|www\.|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i;

/** The app's own names are reserved for the owner account. */
const PRODUCT_NAMES = new Set(["studioforge", "studioforge ai", "studioforgeai"]);
export type DisplayNameOptions = { allowProductName?: boolean };

/** Confusable Cyrillic letters that survive Unicode normalization. */
const HOMOGLYPHS: Record<string, string> = {
  а: "a",
  в: "b",
  е: "e",
  к: "k",
  м: "m",
  н: "h",
  о: "o",
  р: "p",
  с: "c",
  т: "t",
  у: "y",
  х: "x",
};

function folded(value: unknown): string {
  return normalizeDisplayName(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/[а-я]/g, (letter) => HOMOGLYPHS[letter] ?? letter)
    .replace(/[01345789@$!|+]/g, (character) => LEET[character] ?? character)
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isBlockedName(name: string, options: DisplayNameOptions): boolean {
  if (URL_LIKE.test(name)) return true;
  const foldedName = folded(name);
  if (!foldedName) return false;
  const words = foldedName.split(" ").filter(Boolean);
  const compact = foldedName.replace(/\s+/g, "");
  const squashed = compact.replace(/(.)\1+/g, "$1");
  const variants = [compact, squashed];

  const brandName = compact.includes("studioforge");
  // The owner account is the brand. It may use StudioForge names (including staff-style suffixes),
  // but explicit profanity is still blocked below. Every other account is impersonating.
  if (brandName && !options.allowProductName) return true;
  if (words.some((word) => RESERVED_WORDS.has(word)) && !(brandName && options.allowProductName)) return true;
  if (words.some((word) => BLOCKED_WORDS.has(word))) return true;
  if (variants.some((variant) => BLOCKED_WORDS.has(variant))) return true;
  if (variants.some((variant) => BLOCKED_PARTS.some((part) => variant.includes(part)))) return true;
  return false;
}

/** A safe public name, or an empty string when the name must not be shown. */
export function cleanDisplayName(value: unknown, options: DisplayNameOptions = {}): string {
  const name = normalizeDisplayName(value);
  return name && !isBlockedName(name, options) ? name : "";
}

/** Check a name before saving it, returning the normalized value or a user-facing reason. */
export function checkDisplayName(
  value: unknown,
  options: DisplayNameOptions = {},
): { ok: true; name: string } | { ok: false; message: string } {
  const name = normalizeDisplayName(value);
  if (name && isBlockedName(name, options)) {
    const appName = PRODUCT_NAMES.has(folded(name));
    return {
      ok: false,
      message: appName && !options.allowProductName
        ? "StudioForge names are reserved for the StudioForge owner account."
        : "That display name is not allowed. Choose a different name.",
    };
  }
  return { ok: true, name };
}
