import { monthKey, pendingMonthClose, type MonthClose } from "../electron/leaderboardPeriod";
import type { LeaderboardCategory, ThemeId } from "./themes";

const HISTORY_KEY = "sf.donation.history.v1";
const AWARDS_KEY = "sf.leaderboard.awards.v1";
const PERIOD_KEY = "sf.leaderboard.period.v1";
export { monthKey };
/** Fired after a donation/profile update so the shell can re-check the category presets. */
export const LEADERBOARD_CHANGED = "studioforge:leaderboard-changed";

export type DonationRecord = {
  codeId: string;
  /** The amount this code added over the previous total. */
  amount: number;
  total: number;
  at: number;
};

export type LeaderboardAward = {
  category: LeaderboardCategory;
  themeId: ThemeId;
  at: number;
};

function readList<T>(key: string): T[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeList<T>(key: string, value: T[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // History is a convenience; the unlocked total still lives in sponsorAccess.
  }
}

export function loadDonationHistory(): DonationRecord[] {
  return readList<DonationRecord>(HISTORY_KEY).filter(
    (entry) =>
      entry &&
      typeof entry.codeId === "string" &&
      Number.isFinite(entry.amount) &&
      Number.isFinite(entry.total) &&
      Number.isFinite(entry.at),
  );
}

/**
 * A code carries a cumulative total, so the new donation is the difference from the previous
 * total. Codes are single-use, which keeps this ledger from double-counting the same payment.
 */
export function recordDonation(input: { codeId: string; total: number; previousTotal: number }): DonationRecord[] {
  const history = loadDonationHistory();
  if (input.codeId && history.some((entry) => entry.codeId === input.codeId)) return history;
  const total = Math.max(0, Math.floor(input.total));
  const amount = Math.max(0, total - Math.max(0, Math.floor(input.previousTotal)));
  const next: DonationRecord[] = [
    { codeId: input.codeId, amount, total, at: Date.now() },
    ...history,
  ].slice(0, 100);
  writeList(HISTORY_KEY, next);
  return next;
}

export function monthLabel(key: string): string {
  const [year, month] = key.split("-").map((part) => Number(part));
  if (!year || !month) return key;
  return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

export function monthlyTotals(records = loadDonationHistory()): Record<string, number> {
  const months: Record<string, number> = {};
  for (const record of records) {
    const key = monthKey(record.at);
    months[key] = (months[key] ?? 0) + record.amount;
  }
  return months;
}

export function loadLeaderboardAwards(): LeaderboardAward[] {
  return readList<LeaderboardAward>(AWARDS_KEY).filter(
    (entry) =>
      entry &&
      (entry.category === "donations" || entry.category === "training") &&
      typeof entry.themeId === "string" &&
      Number.isFinite(entry.at),
  );
}

export function awardForCategory(category: LeaderboardCategory): LeaderboardAward | undefined {
  return loadLeaderboardAwards().find((entry) => entry.category === category);
}

export function saveLeaderboardAward(award: LeaderboardAward): void {
  const awards = loadLeaderboardAwards().filter((entry) => entry.category !== award.category);
  writeList(AWARDS_KEY, [...awards, award].slice(-4));
}

/**
 * The month-close work this check should do, or null while the current month is still open.
 *
 * Category presets are monthly: being top three in the middle of a month earns nothing yet.
 */
export function pendingAwardMonth(now = new Date()): MonthClose | null {
  let closedThrough: string | null = null;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PERIOD_KEY) || "null");
    const saved = parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>).closedThrough
      : null;
    closedThrough = typeof saved === "string" ? saved : null;
  } catch {
    closedThrough = null;
  }
  return pendingMonthClose(closedThrough, now);
}

/**
 * Remember that the standings were recorded. Call it only after the boards were read, so a check
 * that could not reach them leaves the month open and retries instead of costing the award.
 */
export function recordAwardMonth(month: string): void {
  try {
    localStorage.setItem(PERIOD_KEY, JSON.stringify({ closedThrough: month }));
  } catch {
    // Awarding twice is filtered by awardForCategory, so a lost write costs only a retry.
  }
}

export function requestLeaderboardCheck(): void {
  try {
    window.dispatchEvent(new Event(LEADERBOARD_CHANGED));
  } catch {
    // The award check also runs on focus and its regular timer.
  }
}

/** Mirror the ledger into the file the local donation leaderboard reads. */
export async function syncDonationStatus(total: number): Promise<void> {
  try {
    await window.sf?.leaderboard?.saveDonation({ total, months: monthlyTotals() });
  } catch {
    // The donations view still shows the local total when the status file cannot be written.
  }
}

/** The dates the monthly board closes; the first day of the following month at midnight. */
export function nextResetDate(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1);
}
