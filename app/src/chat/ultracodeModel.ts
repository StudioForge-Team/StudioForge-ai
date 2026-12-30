/**
 * Ultracode limits and labels shared by the picker control. Keep the numbers in step with
 * electron/ultracode.ts, which owns the settings rule and the chat-loop deadline.
 */
export const ULTRACODE_DEFAULT_MINUTES = 30;
export const ULTRACODE_MIN_MINUTES = 1;
export const ULTRACODE_MAX_MINUTES = 480;
export const ULTRACODE_PRESETS = [15, 30, 60, 120] as const;

/** Keep a typed or picked time in whole minutes inside 1..480. A broken value uses the fallback. */
export function clampUltracodeMinutes(value: number, fallback = ULTRACODE_DEFAULT_MINUTES): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(ULTRACODE_MAX_MINUTES, Math.max(ULTRACODE_MIN_MINUTES, Math.round(value)));
}

/** "30 min", "1 h", "1 h 30 min" for the presets, the custom field and the composer badge. */
export function ultracodeTimeLabel(minutes: number): string {
  const m = clampUltracodeMinutes(minutes);
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (h === 0) return `${rest} min`;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}
