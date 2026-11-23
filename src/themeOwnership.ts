import { CLASSIC_THEME_ID, defaultOwnedThemeIds, isThemeId, type ThemeId } from "./themes";

const OWNED_KEY = "sf.themes.owned.v2";
const LEGACY_OWNED_KEY = "sf.themes.owned.v1";

function readOwned(key: string): ThemeId[] | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!Array.isArray(raw)) return null;
    return raw.filter(isThemeId);
  } catch {
    return null;
  }
}

/**
 * Included presets are always owned. The Classic was included in the v1 record, but it is
 * redeemable again until the user claims it; a v2 record keeps it only after that redemption.
 */
export function loadOwnedThemes(): ThemeId[] {
  const included = defaultOwnedThemeIds();
  const current = readOwned(OWNED_KEY);
  const legacy = current === null ? readOwned(LEGACY_OWNED_KEY) : null;
  const stored = current ?? legacy ?? [];
  const earned = stored.filter(
    (id) => !included.includes(id) && !(legacy !== null && id === CLASSIC_THEME_ID),
  );
  return [...new Set([...included, ...earned])];
}

export function saveOwnedThemes(ids: readonly ThemeId[]): void {
  try {
    localStorage.setItem(OWNED_KEY, JSON.stringify(ids));
  } catch {
    // A lost ownership record only re-locks an earned preset; it must never break the app.
  }
}

/**
 * Training status comes from the main process. Enabling contribution is enough to earn the
 * preset; a finished pass or any recorded steps also counts, so a later opt-out keeps it.
 */
export function contributionUnlocksTheme(status: unknown): boolean {
  if (!status || typeof status !== "object") return false;
  const value = status as {
    enabled?: unknown;
    lastPassAt?: unknown;
    steps?: unknown;
    history?: unknown;
  };
  return value.enabled === true
    || (typeof value.lastPassAt === "number" && value.lastPassAt > 0)
    || (typeof value.steps === "number" && value.steps > 0)
    || (Array.isArray(value.history) && value.history.length > 0);
}
