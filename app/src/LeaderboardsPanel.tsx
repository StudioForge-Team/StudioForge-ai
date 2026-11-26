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
  const categories: Array<{ category: LeaderboardCategory; themeId: ThemeId; board: string; rule: string }> = [
    {
      category: "donations",
      themeId: DONATION_LEADERBOARD_THEME_ID,
      board: "Donations",
      rule: "Top 3 on the donations board when the month closes",
    },
    {
      category: "training",
      themeId: TRAINING_LEADERBOARD_THEME_ID,
      board: "Training",
      rule: "Top 3 on the training board when the month closes",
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
            Donations and training contributions, ranked on this PC. Only signed-in accounts are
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

      <div className="cm-leaderboard-grid">
        <LeaderboardBoard
          id="donation-board-title"
          title="Donations"
          subtitle="All-time total · top 3 when the month closes earn Patron."
          badge={<span className="tm-chip on">All time</span>}
          rows={donationRows}
          loadingText="Reading donation status files…"
          emptyText={signedIn ? "No donations recorded for this board yet." : "Sign in and donate to appear on this board."}
          note="Every donation from a signed-in account is saved under that account's profile. Other donors appear when their donation-status.json is shared into Downloads; nothing is uploaded."
        />
        <LeaderboardCard signedIn={signedIn} />
      </div>

      <section className="cm-category-section" aria-labelledby="category-presets-title">
        <div className="cm-section-head">
          <div>
            <h2 id="category-presets-title" className="tm-card-title">Leaderboard presets</h2>
            <p className="tm-card-sub">
              The top three on each board when a month closes earn that category's preset. The
              boards are read once after the close — the next one is {closeLabel} — and a preset
              stays owned once it is awarded. Nothing is awarded mid-month.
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
