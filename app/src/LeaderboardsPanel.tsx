import { useEffect, useState } from "react";
import type { DonationEntry } from "../electron/leaderboard";
import { Avatar } from "./Avatar";
import { LeaderboardCard } from "./LeaderboardCard";
import { Icon } from "./icons";
import { monthKey, monthLabel, nextResetDate, requestLeaderboardCheck } from "./donationStats";
import {
  DONATION_LEADERBOARD_THEME_ID,
  TRAINING_LEADERBOARD_THEME_ID,
  themeById,
  type LeaderboardCategory,
  type ThemeId,
} from "./themes";

const sf = window.sf;
const money = (value: number) => `$${value.toLocaleString()}`;

type RankedDonor = DonationEntry & { monthTotal: number };
type Profile = Awaited<ReturnType<typeof sf.account.profile>>;

function medal(place: number): string {
  return place === 1 ? "gold" : place === 2 ? "silver" : "bronze";
}

function DonorRows({ entries, value, signedIn }: { entries: RankedDonor[]; value: (entry: RankedDonor) => number; signedIn: boolean }) {
  if (entries.length === 0) {
    return <p className="tm-empty">{signedIn ? "No donations recorded for this board yet." : "Sign in and donate to appear on this board."}</p>;
  }
  return (
    <div className="cm-board">
      {entries.slice(0, 8).map((entry, index) => {
        const amount = value(entry);
        return (
          <div className={`cm-board-row ${entry.me ? "me" : ""}`} key={entry.id}>
            <span className={`cm-rank cm-rank-${medal(index + 1)}`}>{index + 1}</span>
            <Avatar src={entry.avatar} name={entry.name} size={25} />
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
 * Two boards share one view: training contributions and donations. Being listed requires a
 * signed-in account; shared status files from other PCs still join the local-first boards when
 * they are placed in Downloads.
 */
export function LeaderboardsPanel({
  ownedThemes,
  signedIn,
  onOpenDonations,
  onOpenAccount,
}: {
  ownedThemes: readonly ThemeId[];
  signedIn: boolean;
  onOpenDonations: () => void;
  onOpenAccount: (startSignIn?: boolean) => void;
}) {
  const [entries, setEntries] = useState<DonationEntry[] | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const month = monthKey();

  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      try {
        const [result, account] = await Promise.all([
          sf.leaderboard.donations(),
          signedIn ? sf.account.profile().catch(() => null) : Promise.resolve(null),
        ]);
        if (!alive) return;
        setEntries(result.entries);
        setProfile(account);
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
  }, [signedIn]);

  // Opening the boards re-checks category presets so a new training rank is picked up promptly.
  useEffect(() => {
    if (signedIn) requestLeaderboardCheck();
  }, [signedIn]);

  const thisMonth: RankedDonor[] = (entries ?? [])
    .map((entry) => ({ ...entry, monthTotal: entry.months[month] ?? 0 }))
    .filter((entry) => entry.monthTotal > 0)
    .sort((a, b) => b.monthTotal - a.monthTotal);
  const allTime: RankedDonor[] = (entries ?? [])
    .map((entry) => ({ ...entry, monthTotal: entry.months[month] ?? 0 }))
    .sort((a, b) => b.total - a.total);
  const reset = nextResetDate();
  const categories: Array<{ category: LeaderboardCategory; themeId: ThemeId; board: string; rule: string }> = [
    {
      category: "donations",
      themeId: DONATION_LEADERBOARD_THEME_ID,
      board: "Donations",
      rule: "Top 3 on the all-time donations board",
    },
    {
      category: "training",
      themeId: TRAINING_LEADERBOARD_THEME_ID,
      board: "Training",
      rule: "Top 3 on the training leaderboard",
    },
  ];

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
            Training contributions and donations, ranked on this PC. Only signed-in accounts are
            listed; shared status files placed in Downloads join the boards too.
          </p>
        </div>
        <div className="tm-actions">
          {signedIn ? (
            <button type="button" className="cm-account-pill" onClick={() => onOpenAccount(false)} title="Open account profile">
              <Avatar src={profile?.avatar} name={profile?.name} size={24} />
              <span>{profile?.name || "Signed in"}</span>
              <span className="chip free">you</span>
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={() => onOpenAccount(true)}>
              <Icon name="user" size={14} />Sign in to join
            </button>
          )}
          <button type="button" className="btn ghost" onClick={onOpenDonations}>
            <Icon name="heart" size={14} />Donations
          </button>
        </div>
      </header>

      {!signedIn && (
        <section className="cm-card cm-signin-callout" aria-labelledby="leaderboard-signin-title">
          <div className="cm-award-mark" aria-hidden="true"><Icon name="user" size={18} /></div>
          <div className="grow-min">
            <h2 id="leaderboard-signin-title" className="tm-card-title">An account puts you on the board</h2>
            <p className="tm-card-sub">
              Sign in and set a name and photo in Account. Signed-out PCs stay off both boards, and
              the top-three category presets are awarded to signed-in accounts.
            </p>
          </div>
          <button type="button" className="btn primary" onClick={() => onOpenAccount(true)}>
            <Icon name="user" size={14} />Sign in or sign up
          </button>
        </section>
      )}

      <div className="tm-grid">
        <LeaderboardCard signedIn={signedIn} />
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
              <DonorRows entries={thisMonth} value={(entry) => entry.monthTotal} signedIn={signedIn} />
            </div>
            <div>
              <h3 className="cm-board-label">All time</h3>
              <DonorRows entries={allTime} value={(entry) => entry.total} signedIn={signedIn} />
            </div>
          </div>
        )}
        <p className="cm-board-note">
          Every donation from a signed-in account is saved automatically under that account's
          profile. Other donors appear when their donation-status.json is shared into Downloads;
          nothing is uploaded.
        </p>
      </section>

      <section className="cm-category-section" aria-labelledby="category-presets-title">
        <div className="cm-section-head">
          <div>
            <h2 id="category-presets-title" className="tm-card-title">Leaderboard presets</h2>
            <p className="tm-card-sub">
              The top three on each board earn that category's preset. Presets are permanent and
              awarded automatically — no code, claim step or monthly rotation.
            </p>
          </div>
          {!signedIn && (
            <p className="cm-board-note">
              <Icon name="user" size={11} /> Sign in to be eligible.
            </p>
          )}
        </div>
        <div className="cm-category-grid">
          {categories.map(({ category, themeId, board, rule }) => {
            const theme = themeById(themeId);
            const owned = ownedThemes.includes(themeId);
            return (
              <article key={category} className={`cm-category-card ${owned ? "owned" : ""}`}>
                <span
                  className="cm-category-swatch"
                  aria-hidden="true"
                  style={{ background: `linear-gradient(135deg, ${theme.preview.dark.accent}, ${theme.preview.dark.accentAlt ?? theme.preview.dark.accent})` }}
                />
                <div className="cm-category-copy">
                  <span className="cm-board-label">{board} preset</span>
                  <h3>{theme.name}</h3>
                  <p>{rule}. {theme.description}</p>
                </div>
                <span className={`cm-award-pill ${owned ? "owned" : ""}`}>
                  {owned ? <><Icon name="check" size={11} />Owned</> : <><Icon name="lock" size={11} />Top 3</>}
                </span>
              </article>
            );
          })}
        </div>
      </section>
    </section>
  );
}
