import type { ThemeId } from "./themes";

const HISTORY_KEY = "sf.donation.history.v1";
const AWARDS_KEY = "sf.donation.awards.v1";

export type DonationRecord = {
  codeId: string;
  /** The amount this code added over the previous total. */
  amount: number;
  total: number;
  at: number;
};

export type MonthlyAward = {
  month: string;
  place: number;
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

export function monthKey(value: Date | number = new Date()): string {
  const date = value instanceof Date ? value : new Date(value);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${date.getFullYear()}-${month}`;
}

export function previousMonthKey(now = new Date()): string {
  return monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1));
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

export function loadMonthlyAwards(): MonthlyAward[] {
  return readList<MonthlyAward>(AWARDS_KEY).filter(
    (entry) => entry && typeof entry.month === "string" && typeof entry.place === "number" && typeof entry.themeId === "string",
  );
}

export function awardForMonth(month: string): MonthlyAward | undefined {
  return loadMonthlyAwards().find((entry) => entry.month === month);
}

export function saveMonthlyAward(award: MonthlyAward): void {
  const awards = loadMonthlyAwards().filter((entry) => entry.month !== award.month);
  writeList(AWARDS_KEY, [...awards, award].slice(-36));
}

/** Mirror the ledger into the file the local donation leaderboard reads. */
export function syncDonationStatus(total: number): void {
  try {
    void window.sf?.leaderboard?.saveDonation({ total, months: monthlyTotals() }).catch(() => undefined);
  } catch {
    // The donations view still shows the local total when the status file cannot be written.
  }
}

/** The dates the monthly board closes; the first day of the following month at midnight. */
export function nextResetDate(now = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth() + 1, 1);
}
