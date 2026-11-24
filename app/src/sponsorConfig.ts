/**
 * One funding link for the whole app. The GitHub Sponsors profile is activated outside the
 * app, so this file is the only place the URL has to change.
 */
export const SPONSOR_URL = "https://github.com/sponsors/StudioForge-Team";
export const SPONSOR_PROFILE_URL = "https://github.com/StudioForge-Team";

const LAST_SHOWN_KEY = "sf.sponsorPrompt.lastShown.v1";
const OPT_OUT_KEY = "sf.sponsorPrompt.optOut.v1";
const SESSIONS_KEY = "sf.sponsorPrompt.sessions.v1";

/** Never ask on the first launches: the app has to earn a little trust first. */
export const SPONSOR_MIN_SESSIONS = 3;
/** Then a single, quiet ask roughly every six weeks. */
export const SPONSOR_INTERVAL_MS = 45 * 24 * 60 * 60 * 1_000;

function readNumber(key: string): number {
  try {
    const value = Number(localStorage.getItem(key) || 0);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Without storage the prompt still respects the per-session guard.
  }
}

export function registerSponsorSession(): void {
  write(SESSIONS_KEY, String(readNumber(SESSIONS_KEY) + 1));
}

export function sponsorPromptOptedOut(): boolean {
  return readNumber(OPT_OUT_KEY) === 1;
}

export function sponsorPromptEligible(now = Date.now()): boolean {
  if (sponsorPromptOptedOut()) return false;
  if (readNumber(SESSIONS_KEY) < SPONSOR_MIN_SESSIONS) return false;
  const last = readNumber(LAST_SHOWN_KEY);
  return last === 0 || now - last >= SPONSOR_INTERVAL_MS;
}

export function markSponsorPromptShown(optOut = false): void {
  write(LAST_SHOWN_KEY, String(Date.now()));
  if (optOut) write(OPT_OUT_KEY, "1");
}
