/**
 * Monthly cadence for the leaderboard category presets.
 *
 * The boards are local-first: this PC's status files plus any shared into Downloads, ranked as
 * they are shown. A preset marks a finished month rather than whatever the ranking happens to be
 * at some moment, so the boards are read once after a month closes and the top three then receive
 * that board's preset. This module is pure so the renderer can own the storage and the rule can
 * be tested without Electron.
 */

/** `2026-11`. Zero-padded, so comparing two keys compares two calendar months. */
export function monthKey(value: Date | number = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export type MonthClose = {
  /** The month that has just started; the standings being recorded are the ones it replaced. */
  month: string;
  /**
   * No usable checkpoint yet (first run on this PC, or an unreadable one). The clock starts
   * without awarding, because a rank held right now is not a finished month.
   */
  baseline: boolean;
};

/**
 * What this check should do, or null while the recorded month is still the current one.
 *
 * Only a month that is strictly behind the checkpoint closes. A clock set back, or a checkpoint
 * from a later month, therefore never awards again. Missing several months still closes once:
 * there is no history to replay, so the current standings decide who won the last close.
 */
export function pendingMonthClose(closedThrough: string | null, now: Date = new Date()): MonthClose | null {
  const month = monthKey(now);
  const saved = typeof closedThrough === "string" && MONTH_KEY.test(closedThrough) ? closedThrough : null;
  if (saved === null) return { month, baseline: true };
  if (saved >= month) return null;
  return { month, baseline: false };
}
