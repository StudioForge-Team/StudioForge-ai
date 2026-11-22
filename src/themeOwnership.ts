import { defaultOwnedThemeIds, isThemeId, type ThemeId } from "./themes";

const OWNED_KEY = "sf.themes.owned.v1";

/** Included presets are always owned, even after an old or damaged ownership record. */
export function loadOwnedThemes(): ThemeId[] {
  const included = defaultOwnedThemeIds();
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(OWNED_KEY) ?? "[]");
    if (!Array.isArray(raw)) return included;
    const earned = raw.filter(isThemeId).filter((id) => !included.includes(id));
    return [...new Set([...included, ...earned])];
  } catch {
    return included;
  }
}

export function saveOwnedThemes(ids: readonly ThemeId[]): void {
  try {
    localStorage.setItem(OWNED_KEY, JSON.stringify(ids));
  } catch {
    // A lost ownership record only re-locks the earned preset; it must never break the app.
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
