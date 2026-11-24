/**
 * Daily streak rules.
 *
 * A streak is counted in the PC's local calendar, not in elapsed 24-hour blocks: opening the app
 * twice on Tuesday must not count twice, and opening it on Wednesday must extend the streak even
 * if the gap was only a few hours. This module has no Electron or browser imports so the tests
 * can exercise it directly in Node.
 */

export type StreakState = {
  /** Consecutive local days visited, including today once the app has been opened. */
  current: number;
  /** The longest streak this PC has recorded. */
  best: number;
  /** Local calendar day of the most recent visit, as YYYY-MM-DD. */
  lastDay: string;
};

export type StreakUpdate = {
  state: StreakState;
  /** True when the stored state needs to be written. */
  changed: boolean;
  /** True when yesterday's visit extended the streak. */
  extended: boolean;
  /** True when a missed day reset the count to one. */
  reset: boolean;
  /** True for the first visit recorded on this PC. */
  started: boolean;
  /** True when today had already been recorded. */
  alreadyToday: boolean;
};

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_STREAK = 36_500;

/** The local calendar key, deliberately not ISO's UTC-shifted date. */
export function localDayKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** A day number that compares calendar dates without DST or timezone shifts. */
export function dayNumber(key: string): number | null {
  const match = DAY_KEY.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const value = Date.UTC(year, month - 1, day);
  const date = new Date(value);
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(value / 86_400_000);
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(MAX_STREAK, Math.max(1, Math.round(value)))
    : 1;
}

/** Stored values are untrusted: a corrupt record starts a fresh streak instead of breaking the app. */
export function normalizeStreak(raw: unknown): StreakState | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.lastDay !== "string" || dayNumber(value.lastDay) === null) return null;
  const current = count(value.current);
  const best = Math.max(current, count(value.best));
  return { current, best, lastDay: value.lastDay };
}

/**
 * Record a visit for `today`. A future `lastDay` (the clock was moved back) is left alone: it
 * neither extends nor resets the streak, so a temporary clock correction cannot destroy it.
 */
export function touchStreak(previous: unknown, today: string = localDayKey()): StreakUpdate {
  const todayNumber = dayNumber(today);
  if (todayNumber === null) {
    const fallback = normalizeStreak(previous) ?? { current: 1, best: 1, lastDay: today };
    return { state: fallback, changed: false, extended: false, reset: false, started: false, alreadyToday: false };
  }

  const stored = normalizeStreak(previous);
  if (!stored) {
    return {
      state: { current: 1, best: 1, lastDay: today },
      changed: true,
      extended: false,
      reset: false,
      started: true,
      alreadyToday: false,
    };
  }

  const lastNumber = dayNumber(stored.lastDay);
  if (lastNumber === null || todayNumber < lastNumber) {
    return { state: stored, changed: false, extended: false, reset: false, started: false, alreadyToday: false };
  }

  if (todayNumber === lastNumber) {
    return { state: stored, changed: false, extended: false, reset: false, started: false, alreadyToday: true };
  }

  const extended = todayNumber === lastNumber + 1;
  const current = extended ? Math.min(MAX_STREAK, stored.current + 1) : 1;
  return {
    state: { current, best: Math.max(stored.best, current), lastDay: today },
    changed: true,
    extended,
    reset: !extended,
    started: false,
    alreadyToday: false,
  };
}

/** Seven pips in the compact bar: the progress through the current seven-day cycle. */
export function cycleProgress(current: number): number {
  if (!Number.isFinite(current) || current <= 0) return 0;
  const whole = Math.floor(current);
  return whole % 7 === 0 ? 7 : whole % 7;
}
