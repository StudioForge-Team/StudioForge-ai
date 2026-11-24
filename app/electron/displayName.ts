/** Public contributor identity. It is intentionally opt-in: no name means Anonymous. */
export const ANONYMOUS = "Anonymous";
export const MAX_DISPLAY_NAME = 32;

/** Keep a shared name single-line, printable and short enough for a table row. */
export function normalizeDisplayName(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_DISPLAY_NAME);
}
