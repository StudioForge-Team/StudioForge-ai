import { useEffect, useState } from "react";
import type { DonationEntry } from "../electron/leaderboard";
import { Avatar } from "./Avatar";
import { LeaderboardBoard, type LeaderboardRow } from "./LeaderboardBoard";
import { LeaderboardCard } from "./LeaderboardCard";
import { Icon } from "./icons";
import { monthKey, nextResetDate, requestLeaderboardCheck } from "./donationStats";
import {
  DONATION_LEADERBOARD_THEME_ID,
  TRAINING_LEADERBOARD_THEME_ID,
  themeById,
  type LeaderboardCategory,
  type ThemeId,
} from "./themes";

const sf = window.sf;
const money = (value: number) => `$${value.toLocaleString()}`;

type Profile = Awaited<ReturnType<typeof sf.account.profile>>;

/**
 * Two boards share one view: donations on the left and training on the right. Being listed
 * requires a signed-in account; shared status files from other PCs still join the local-first
 * boards when they are placed in Downloads.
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
  // The boards are read once, after this date, and that is when the presets are decided.
  const closeLabel = nextResetDate().toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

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

  const donationRows: LeaderboardRow[] | null = entries === null
    ? null
    : [...entries]
        .sort((a, b) => b.total - a.total)
        .map((entry) => {
          const monthTotal = entry.months[month] ?? 0;
          return {
            id: entry.id,
            name: entry.name,
            avatar: entry.avatar,
            meta: monthTotal > 0 ? `${money(monthTotal)} this month` : "All-time donor",
            value: money(entry.total),
            me: entry.me,
          };
        });
  const categories: Array<{ category: LeaderboardCategory; themeId: ThemeId }> = [
    { category: "donations", themeId: DONATION_LEADERBOARD_THEME_ID },
    { category: "training", themeId: TRAINING_LEADERBOARD_THEME_ID },
  ];

  return (
    <section className="community-view leaderboards-view" aria-labelledby="leaderboards-title">
      <header className="community-head">
        <div>
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> COMMUNITY</div>
          <div className="tm-title-row">
            <h1 id="leaderboards-title" className="tm-title">Leaderboards</h1>
            <span className="tm-chip">This PC</span>
          </div>
          <p className="tm-sub">Top donors and 3D training contributors.</p>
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
          <span className="cm-award-mark" aria-hidden="true"><Icon name="user" size={17} /></span>
          <div className="grow-min">
            <h2 id="leaderboard-signin-title" className="tm-card-title">Sign in to join the boards</h2>
            <p className="tm-card-sub">Your name and photo appear on both boards.</p>
          </div>
          <button type="button" className="btn primary small-btn" onClick={() => onOpenAccount(true)}>
            <Icon name="user" size={13} />Sign in
          </button>
        </section>
      )}

      <div className="cm-leaderboard-grid">
        <LeaderboardBoard
          id="donation-board-title"
          title="Donations"
          subtitle="All-time total"
          icon="heart"
          rows={donationRows}
          loadingText="Loading donations…"
          emptyText={signedIn ? "No donations yet." : "Sign in and donate to appear here."}
        />
        <LeaderboardCard signedIn={signedIn} />
      </div>

      <section className="cm-rewards" aria-labelledby="category-presets-title">
        <div className="cm-rewards-head">
          <div>
            <h2 id="category-presets-title" className="cm-rewards-title">Monthly rewards</h2>
            <p className="cm-rewards-sub">
              Top 3 each month earn a theme. Next reset: {closeLabel}.
            </p>
          </div>
          {!signedIn && <span className="tm-chip">Sign in to enter</span>}
        </div>
        <div className="cm-reward-grid">
          {categories.map(({ category, themeId }) => {
            const theme = themeById(themeId);
            const owned = ownedThemes.includes(themeId);
            return (
              <article key={category} className={`cm-reward-card ${owned ? "owned" : ""}`}>
                <span
                  className="cm-reward-swatch"
                  aria-hidden="true"
                  style={{ background: `linear-gradient(135deg, ${theme.preview.dark.accent}, ${theme.preview.dark.accentAlt ?? theme.preview.dark.accent})` }}
                />
                <div className="cm-reward-copy">
                  <h3>{theme.name}</h3>
                  <p>{theme.description}</p>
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
