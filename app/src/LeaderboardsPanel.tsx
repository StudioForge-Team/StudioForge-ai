import { useEffect, useState } from "react";
import type { DonationEntry } from "../electron/leaderboard";
import { LeaderboardCard } from "./LeaderboardCard";
import { TrainingNameCard } from "./TrainingNameCard";
import { Icon } from "./icons";
import {
  awardForMonth,
  monthKey,
  monthLabel,
  nextResetDate,
  previousMonthKey,
} from "./donationStats";
import { leaderboardThemeForPlace, themeById, type ThemeId } from "./themes";

const sf = window.sf;
const money = (value: number) => `$${value.toLocaleString()}`;

type RankedDonor = DonationEntry & { monthTotal: number };

function medal(place: number): string {
  return place === 1 ? "gold" : place === 2 ? "silver" : "bronze";
}

function DonorRows({ entries, value }: { entries: RankedDonor[]; value: (entry: RankedDonor) => number }) {
  if (entries.length === 0) {
    return <p className="tm-empty">No donations recorded for this board yet. Redeem a donation code to appear.</p>;
  }
  return (
    <div className="cm-board">
      {entries.slice(0, 8).map((entry, index) => {
        const amount = value(entry);
        return (
          <div className={`cm-board-row ${entry.me ? "me" : ""}`} key={entry.id}>
            <span className={`cm-rank cm-rank-${medal(index + 1)}`}>{index + 1}</span>
            <span className="cm-board-name">
              {entry.name}
              {entry.me && <span className="chip">you</span>}
            </span>
            <span className="cm-board-amount">{money(amount)}</span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Two boards share one view: the existing training contribution board and the monthly donations
 * board. Donations are local-first — this PC plus any donation-status.json files shared into
 * Downloads — because the app has no server.
 */
export function LeaderboardsPanel({
  ownedThemes,
  onOpenDonations,
}: {
  ownedThemes: readonly ThemeId[];
  onOpenDonations: () => void;
}) {
  const [entries, setEntries] = useState<DonationEntry[] | null>(null);
  const month = monthKey();
  const lastMonth = previousMonthKey();
  const award = awardForMonth(lastMonth);

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const result = await sf.leaderboard.donations();
        if (alive) setEntries(result.entries);
      } catch {
        if (alive) setEntries([]);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const thisMonth: RankedDonor[] = (entries ?? [])
    .map((entry) => ({ ...entry, monthTotal: entry.months[month] ?? 0 }))
    .filter((entry) => entry.monthTotal > 0)
    .sort((a, b) => b.monthTotal - a.monthTotal);
  const allTime: RankedDonor[] = (entries ?? [])
    .map((entry) => ({ ...entry, monthTotal: entry.months[month] ?? 0 }))
    .sort((a, b) => b.total - a.total);
  const reset = nextResetDate();
  const awardTheme = award ? themeById(award.themeId) : null;
  const awardOwned = award ? ownedThemes.includes(award.themeId) : false;

  return (
    <section className="community-view" aria-labelledby="leaderboards-title">
      <header className="community-head">
        <div>
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> COMMUNITY</div>
          <div className="tm-title-row">
            <h1 id="leaderboards-title" className="tm-title">Leaderboards</h1>
            <span className="tm-chip">Updated live</span>
          </div>
          <p className="tm-sub">
            Training contributions and monthly donations, ranked on this PC. Shared status files
            placed in Downloads join the boards automatically.
          </p>
        </div>
        <div className="tm-actions">
          <button type="button" className="btn ghost" onClick={onOpenDonations}>
            <Icon name="heart" size={14} />Donations
          </button>
        </div>
      </header>

      <div className="tm-grid">
        <TrainingNameCard />
        <LeaderboardCard />
      </div>

      <section className="tm-card cm-donation-board" aria-labelledby="donation-board-title">
        <div className="tm-card-head">
          <div>
            <h2 id="donation-board-title" className="tm-card-title">Most donated</h2>
            <p className="tm-card-sub">
              {monthLabel(month)} · closes {reset.toLocaleDateString(undefined, { month: "long", day: "numeric" })}
            </p>
          </div>
          <span className="tm-chip on">This month</span>
        </div>
        {entries === null ? (
          <p className="tm-empty">Reading donation status files…</p>
        ) : (
          <div className="cm-board-split">
            <div>
              <h3 className="cm-board-label">This month</h3>
              <DonorRows entries={thisMonth} value={(entry) => entry.monthTotal} />
            </div>
            <div>
              <h3 className="cm-board-label">All time</h3>
              <DonorRows entries={allTime} value={(entry) => entry.total} />
            </div>
          </div>
        )}
        <p className="cm-board-note">
          Your total is saved automatically. Other donors appear when their donation-status.json is
          shared into Downloads; nothing is uploaded.
        </p>
      </section>

      <section className="cm-card cm-monthly-card" aria-labelledby="monthly-awards-title">
        <div className="cm-award-mark" aria-hidden="true"><Icon name="trophy" size={18} /></div>
        <div className="grow-min">
          <h2 id="monthly-awards-title" className="tm-card-title">Monthly preset awards</h2>
          <p className="tm-card-sub">
            The previous month's top three donors keep their place presets permanently. The next
            board closes on {reset.toLocaleDateString(undefined, { month: "long", day: "numeric" })}.
          </p>
          <div className="cm-award-list">
            {[1, 2, 3].map((place) => {
              const theme = leaderboardThemeForPlace(place);
              if (!theme) return null;
              const owned = ownedThemes.includes(theme);
              return (
                <span key={place} className={`cm-award-pill ${owned ? "owned" : ""}`}>
                  <span className={`cm-rank cm-rank-${medal(place)}`}>{place}</span>
                  {themeById(theme).name}
                  {owned ? <Icon name="check" size={11} /> : null}
                </span>
              );
            })}
          </div>
        </div>
        <div className="cm-award-status">
          <span className="tm-stat-label">Last month</span>
          <strong>{awardTheme ? awardTheme.name : "Not awarded yet"}</strong>
          <span className="tm-stat-note">
            {award
              ? `${monthLabel(award.month)} · finished #${award.place}${awardOwned ? " · owned" : ""}`
              : `${monthLabel(lastMonth)} · top three earn a preset`}
          </span>
        </div>
      </section>
    </section>
  );
}
