import type { CSSProperties } from "react";
import { Icon } from "./icons";
import { DEFAULT_THEME_ID, THEMES, type ThemeAppearance, type ThemeId } from "./themes";

/**
 * Settings → Themes. Each preset shows its own palette in the gallery; dark and light remain
 * appearances of the selected preset rather than separate themes. Locked presets stay visible
 * so their unlock path is discoverable, but they cannot be selected.
 */
export function ThemesCard({
  themeId,
  appearance,
  ownedThemes,
  accountSignedIn,
  onThemeChange,
  onThemeRedeem,
  onAppearanceChange,
}: {
  themeId: ThemeId;
  appearance: ThemeAppearance;
  ownedThemes: readonly ThemeId[];
  accountSignedIn: boolean;
  onThemeChange: (themeId: ThemeId) => void;
  onThemeRedeem: (themeId: ThemeId) => void;
  onAppearanceChange: (appearance: ThemeAppearance) => void;
}) {
  const owned = new Set(ownedThemes);
  const unlockedCount = THEMES.filter((theme) => owned.has(theme.id)).length;

  return (
    <div className="theme-picker">
      <div className="theme-picker-head">
        <div className="theme-picker-title">
          <Icon name="sliders" size={17} />
          <h3>Select a preset</h3>
        </div>
        <div className="theme-mode-switch" role="group" aria-label="Theme appearance">
          <button
            type="button"
            className={appearance === "dark" ? "on" : ""}
            aria-pressed={appearance === "dark"}
            onClick={() => onAppearanceChange("dark")}
          >
            <Icon name="moon" size={13} />
            Dark
          </button>
          <button
            type="button"
            className={appearance === "light" ? "on" : ""}
            aria-pressed={appearance === "light"}
            onClick={() => onAppearanceChange("light")}
          >
            <Icon name="sun" size={13} />
            Light
          </button>
        </div>
      </div>

      <div className="theme-preset-grid">
        {THEMES.map((theme) => {
          const unlocked = owned.has(theme.id);
          // Account presets unlock only while signed in, so the gallery explains the gate itself.
          const needsAccount = theme.acquisition.source === "account";
          const canRedeem = !unlocked && (theme.acquisition.source === "redeemable" || (needsAccount && accountSignedIn));
          const needsSignIn = !unlocked && needsAccount && !accountSignedIn;
          const needsSponsor = !unlocked && theme.acquisition.source === "sponsor";
          const needsLeaderboard = !unlocked && theme.acquisition.source === "leaderboard";
          const leaderboardCategory = theme.acquisition.source === "leaderboard" ? theme.acquisition.category : "";
          const needsStreak = !unlocked && theme.acquisition.source === "streak";
          const streakDays = theme.acquisition.source === "streak" ? theme.acquisition.days : 0;
          const active = unlocked && theme.id === themeId;
          const preview = theme.preview[appearance];
          const tipId = `theme-tip-${theme.id}`;
          const modes = theme.appearances.includes("light") && theme.appearances.includes("dark")
            ? "Light + Dark"
            : theme.appearances[0] === "light"
              ? "Light"
              : "Dark";
          const previewStyle = {
            "--preview-bg": preview.bg,
            "--preview-panel": preview.panel,
            "--preview-border": preview.border,
            "--preview-muted": preview.muted,
            "--preview-accent": preview.accent,
            "--preview-accent-alt": preview.accentAlt ?? preview.accent,
          } as CSSProperties;

          return (
            <button
              key={theme.id}
              type="button"
              data-theme-preset={theme.id}
              className={`theme-preset ${active ? "active" : ""} ${unlocked ? "owned" : canRedeem ? "locked redeemable" : needsSponsor ? "locked sponsor" : needsLeaderboard ? "locked leaderboard" : needsStreak ? "locked streak" : "locked"}`}
              aria-pressed={active}
              aria-disabled={!unlocked && !canRedeem}
              aria-label={unlocked ? `Use ${theme.name}` : canRedeem ? `Redeem ${theme.name}` : needsSignIn ? `${theme.name}, sign in to redeem` : needsSponsor ? `${theme.name}, donate to unlock` : needsLeaderboard ? `${theme.name}, finish a month top three on the ${leaderboardCategory} leaderboard` : needsStreak ? `${theme.name}, reach a ${streakDays}-day streak` : `${theme.name}, locked`}
              aria-describedby={tipId}
              onClick={() => {
                if (unlocked) onThemeChange(theme.id);
                else if (canRedeem) onThemeRedeem(theme.id);
              }}
              style={previewStyle}
            >
              <span className="theme-preset-art" aria-hidden="true">
                <span className="theme-art-dots"><i /><i /><i /><i /></span>
                <span className="theme-art-window">
                  <span className="theme-art-tabs"><i /><i /></span>
                  <span className="theme-art-body">
                    <span className="theme-art-list"><i /><i /><i /></span>
                    <span className="theme-art-copy"><i /><i /><i /></span>
                  </span>
                  <span className="theme-art-composer"><b /></span>
                </span>
                {!unlocked && (
                  <span className="theme-preset-lock">
                    <span>
                      <Icon name={needsSponsor ? "heart" : needsLeaderboard ? "trophy" : needsStreak ? "flame" : "lock"} size={13} />{needsSponsor ? "Donation" : needsLeaderboard ? "Top 3" : needsStreak ? "Streak" : "Locked"}
                    </span>
                  </span>
                )}
              </span>
              <span className="theme-preset-tip" id={tipId} role="tooltip">
                <strong>{theme.name}</strong>
                <span className="theme-preset-tip-desc">{theme.description}</span>
                <span className={`theme-preset-tip-unlock ${unlocked ? "owned" : "locked"}`}>
                  {unlocked ? theme.acquisition.ownedNote : theme.acquisition.lockedNote}
                </span>
              </span>
              <span className="theme-preset-meta">
                <span className="theme-preset-name">{theme.name}</span>
                {active && <span className="theme-preset-check" aria-hidden="true">✓</span>}
              </span>
              <span className="theme-preset-modes">
                {modes}
                {!unlocked && (
                  <span className="theme-preset-modes-lock">
                    {canRedeem
                      ? " · Redeemable"
                      : needsSignIn
                        ? " · Sign in to redeem"
                        : needsSponsor && theme.acquisition.source === "sponsor"
                          ? ` · Donation ${theme.acquisition.minTotal === 1 ? "any amount" : `$${theme.acquisition.minTotal}+`}`
                          : needsLeaderboard && theme.acquisition.source === "leaderboard"
                            ? ` · Top 3 ${theme.acquisition.category}`
                            : needsStreak
                              ? ` · ${streakDays}-day streak`
                              : " · Locked"}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="theme-picker-foot">
        <span className="chip free">{THEMES.find((theme) => theme.id === DEFAULT_THEME_ID)?.name ?? "StudioForge Default"} is default</span>
        <span className="muted small">
          {unlockedCount} of {THEMES.length} presets unlocked. Hover or focus for a short note on how to get it.
          {THEMES.some((theme) => theme.acquisition.source === "sponsor" && !owned.has(theme.id)) && (
            <> Donation codes redeem in <strong>Donations</strong>.</>
          )}
        </span>
      </div>
    </div>
  );
}
