/**
 * Ultracode: the optional Forge V1.0 mode that appears at the Ultra thinking level.
 *
 * When it is on, the turn works toward a deadline the user chose. The chat loop keeps running
 * work rounds while time remains, wraps up at a clean stopping point around the deadline, and
 * never asks the user questions. Everything here is pure, so the settings handlers, the chat
 * loop and the tests share one source of truth.
 */

export const ULTRACODE_PROVIDER = "forge";
export const ULTRACODE_LEVEL = "ultra";
export const ULTRACODE_DEFAULT_MINUTES = 30;
export const ULTRACODE_MIN_MINUTES = 1;
export const ULTRACODE_MAX_MINUTES = 480;

export type UltracodeSettings = {
  providerId?: string;
  thinking?: string;
  ultracode?: boolean;
  ultracodeMinutes?: number;
};

export type UltracodePhase = "on" | "wrap" | "reached";

/** The custom time in whole minutes, kept inside 1..480. A missing or broken value uses the fallback. */
export function normalizeUltracodeMinutes(value: unknown, fallback = ULTRACODE_DEFAULT_MINUTES): number {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(ULTRACODE_MAX_MINUTES, Math.max(ULTRACODE_MIN_MINUTES, Math.round(n)));
}

/** Forge V1.0 at the Ultra level; the only place Ultracode appears. */
export function ultracodeAvailable(settings: Pick<UltracodeSettings, "providerId" | "thinking">): boolean {
  return settings.providerId === ULTRACODE_PROVIDER
    && String(settings.thinking ?? "").trim().toLowerCase() === ULTRACODE_LEVEL;
}

/** True only on Forge V1.0 at Ultra when the user switched Ultracode on. */
export function ultracodeActive(settings: UltracodeSettings): boolean {
  return ultracodeAvailable(settings) && settings.ultracode === true;
}

/** Read-time repair: keep the custom time valid and switch Ultracode off when Forge is not at Ultra. */
export function normalizeUltracodeSettings<T extends UltracodeSettings>(settings: T): { settings: T; changed: boolean } {
  const next = { ...settings } as T;
  let changed = false;
  const minutes = normalizeUltracodeMinutes(next.ultracodeMinutes);
  if (next.ultracodeMinutes !== minutes) { next.ultracodeMinutes = minutes; changed = true; }
  const on = ultracodeAvailable(next) && next.ultracode === true;
  if (next.ultracode !== on) { next.ultracode = on; changed = true; }
  return { settings: next, changed };
}

/** The settings:save rule: apply the sent fields, then switch Ultracode off if Forge left Ultra. */
export function applyUltracodeSave<T extends UltracodeSettings>(
  settings: T,
  input: { thinking?: unknown; ultracode?: unknown; ultracodeMinutes?: unknown },
): { settings: T; changed: boolean } {
  const next = { ...settings } as T;
  let changed = false;
  if (typeof input.thinking === "string" && /^[a-z]{2,16}$/.test(input.thinking)) {
    if (next.thinking !== input.thinking) { next.thinking = input.thinking; changed = true; }
  }
  if (input.ultracodeMinutes !== undefined) {
    const minutes = normalizeUltracodeMinutes(input.ultracodeMinutes);
    if (next.ultracodeMinutes !== minutes) { next.ultracodeMinutes = minutes; changed = true; }
  }
  if (input.ultracode !== undefined) {
    const on = input.ultracode === true;
    if (next.ultracode !== on) { next.ultracode = on; changed = true; }
  }
  if (next.ultracode === true && !ultracodeAvailable(next)) {
    next.ultracode = false;
    changed = true;
  }
  return { settings: next, changed };
}

/** The moment the Ultracode turn stops starting new work. */
export function ultracodeDeadline(startMs: number, minutes: number): number {
  return startMs + normalizeUltracodeMinutes(minutes) * 60_000;
}

/** How long before the deadline the turn starts wrapping up at a clean stopping point. */
export function ultracodeWrapWindow(totalMs: number): number {
  return Math.min(120_000, Math.max(30_000, Math.round(totalMs * 0.15)));
}

/** Whole minutes left, rounded up so one second left reads "1 minute". */
export function ultracodeMinutesLeft(deadlineAt: number, now: number): number {
  return Math.max(0, Math.ceil((deadlineAt - now) / 60_000));
}

export function ultracodeClock(deadlineAt: number): string {
  const d = new Date(deadlineAt);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function ultracodePhase(deadlineAt: number, now: number, wrapWindowMs: number): UltracodePhase {
  const remaining = deadlineAt - now;
  if (remaining <= 0) return "reached";
  return remaining <= wrapWindowMs ? "wrap" : "on";
}

/**
 * The system-prompt text for this round. The opening line is machine-readable for Forge V1.0's
 * local engine ("Forge V1.0 ultracode: on|wrap|reached, N seconds left."); the rest are the
 * rules the model follows: decide alone, keep working, stop clean around the deadline.
 */
export function ultracodeDirective(deadlineAt: number, now: number, wrapWindowMs: number): string {
  const phase = ultracodePhase(deadlineAt, now, wrapWindowMs);
  const seconds = Math.max(0, Math.ceil((deadlineAt - now) / 1000));
  const clock = ultracodeClock(deadlineAt);
  if (phase === "reached") {
    return `\n\nForge V1.0 ultracode: reached. The Ultracode deadline (${clock}) is here. Do not start new work and do not call tools. Stop at this clean point and give your final summary now: what is done, what you checked, and what is left. Do not ask the user questions.`;
  }
  const left = ultracodeMinutesLeft(deadlineAt, now);
  const minutes = `${left} minute${left === 1 ? "" : "s"}`;
  if (phase === "wrap") {
    return `\n\nForge V1.0 ultracode: wrap, ${seconds} seconds left. The Ultracode deadline is near (${clock}, ${minutes} left). Finish only the step already in hand, verify it, and then give your final summary. Do not start new large work. Do not ask the user questions: decide the best option yourself.`;
  }
  return `\n\nForge V1.0 ultracode: on, ${seconds} seconds left. Ultracode is ON until ${clock} (${minutes} left). Keep working on the request until then: finish every part, verify each change with a tool, fix what fails, and do not stop at the first working version while useful work remains. Do not ask the user questions and never wait for an answer: choose the most reasonable default, say what you chose, and keep going. Aim to stop around ${clock} at a good place: finish the step in progress, verify it, never leave a half-made change behind, and end with one short summary of what is done, what you checked, and what is left.`;
}

/** The work-strip line when the turn enters the wrap window. */
export function ultracodeWrapStatus(deadlineAt: number, now: number): string {
  const left = Math.max(1, Math.ceil((deadlineAt - now) / 1000));
  return `Ultracode: ${left >= 60 ? `${Math.ceil(left / 60)} min` : `${left} s`} left — wrapping up at a clean stopping point…`;
}

/** The work-strip line when the deadline is reached and the turn stops starting new work. */
export function ultracodeReachedStatus(minutes: number): string {
  return `Ultracode: ${minutes} min deadline reached — stopping at a clean point…`;
}

/** Shown when the deadline cut the turn off before the model wrote its own final summary. */
export function ultracodeStoppedNote(minutes: number): string {
  return `Ultracode stopped at its ${minutes}-minute deadline before another step started. Send "continue" to keep going.`;
}
