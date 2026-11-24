import { useEffect } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import type { StreakState } from "./streak";
import { STREAK_THEME_UNLOCKS, themeById, type ThemeId } from "./themes";

function dayLabel(count: number): string {
  return `${count} ${count === 1 ? "day" : "days"}`;
}

/** Bottom-docked streak gauge: count, best, and progress toward the 14-day ceiling. */
export function ForgeStreakBar({
  streak,
  onOpen,
}: {
  streak: StreakState;
  onOpen: () => void;
}) {
  const next = STREAK_THEME_UNLOCKS.find((entry) => streak.current < entry.days);
  const progress = Math.min(100, Math.round((streak.current / 14) * 100));
  return (
    <button
      type="button"
      className="streak-side"
      onClick={onOpen}
      aria-label={`Open your ${streak.current}-day streak`}
      title={next
        ? `${streak.current}-day streak · ${next.days - streak.current} days to ${themeById(next.themeId).name}`
        : `${streak.current}-day streak · all presets earned`}
    >
      <span className="streak-side-mark"><Icon name="sparkles" size={22} /></span>
      <span className="streak-side-body">
        <span className="streak-side-top"><span>DAILY STREAK</span><span>BEST {streak.best}</span></span>
        <span className="streak-side-line">
          <strong>{streak.current}</strong>
          <span>{streak.current === 1 ? "DAY" : "DAYS"}</span>
          <em>{next ? `→ ${themeById(next.themeId).name.toUpperCase()}` : "ALL SET"}</em>
        </span>
        <span className="streak-side-meter" aria-hidden="true"><i style={{ width: `${progress}%` }} /></span>
      </span>
      <Icon name="chevron-right" size={13} />
    </button>
  );
}

function RewardCard({
  days,
  themeId,
  current,
  ownedThemes,
  activeThemeId,
  onUseTheme,
}: {
  days: number;
  themeId: ThemeId;
  current: number;
  ownedThemes: readonly ThemeId[];
  activeThemeId: ThemeId;
  onUseTheme: (themeId: ThemeId) => void;
}) {
  const theme = themeById(themeId);
  const detail = theme.preview.dark;
  const unlocked = ownedThemes.includes(themeId);
  const active = activeThemeId === themeId;
  const remaining = Math.max(0, days - current);
  return (
    <article className={`streak-reward ${unlocked ? "is-unlocked" : ""} ${active ? "is-active" : ""}`}>
      <span
        className="streak-reward-art"
        aria-hidden="true"
        style={{ background: `linear-gradient(145deg, ${detail.panel}, ${detail.bg})` }}
      >
        <i style={{ background: detail.accent }} />
        <i style={{ background: detail.accentAlt ?? detail.accent }} />
        <i style={{ background: detail.border }} />
      </span>
      <span className="streak-reward-copy">
        <strong>{theme.name} preset {unlocked ? "earned" : `· day ${days}`}</strong>
        <span>
          {unlocked
            ? active
              ? "In use in this StudioForge window right now."
              : theme.description
            : remaining > 0
              ? `${dayLabel(remaining)} to go until this preset unlocks.`
              : `Reach a ${days}-day streak to unlock this preset.`}
        </span>
      </span>
      {unlocked ? (
        <button
          type="button"
          className={active ? "btn ghost small-btn" : "btn primary small-btn"}
          disabled={active}
          onClick={() => onUseTheme(themeId)}
        >
          {active ? "Using" : "Use"}
        </button>
      ) : (
        <span className="streak-reward-lock"><Icon name="lock" size={11} />{remaining > 0 ? `${remaining}d` : "Locked"}</span>
      )}
    </article>
  );
}

/** The full streak log: a fourteen-day track and the two permanently earned presets. */
export function ForgeStreakDialog({
  open,
  streak,
  ownedThemes,
  activeThemeId,
  onUseTheme,
  onClose,
}: {
  open: boolean;
  streak: StreakState;
  ownedThemes: readonly ThemeId[];
  activeThemeId: ThemeId;
  onUseTheme: (themeId: ThemeId) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const lit = Math.min(streak.current, 14);
  const today = streak.current <= 14 ? streak.current : 0;
  const nextReward = STREAK_THEME_UNLOCKS.find((entry) => streak.current < entry.days);

  return createPortal(
    <div className="streak-backdrop" onClick={onClose}>
      <section
        className="streak-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="streak-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="streak-dialog-head">
          <div className="streak-eyebrow">STUDIOFORGE <span>/</span> STREAK</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close streak">×</button>
        </header>

        <div className="streak-hero">
          <div className="streak-hero-mark">
            <Icon name="sparkles" size={44} />
          </div>
          <span className="streak-kicker">CURRENT STREAK</span>
          <h2 id="streak-title">{streak.current === 1 ? "One day in" : `${dayLabel(streak.current)} in a row`}</h2>
          <p>Come back tomorrow to keep it going. Your best stays saved on this PC.</p>
        </div>

        <div className="streak-rail">
          <div className="streak-rail-head">
            <span>14-DAY TRACK</span>
            <strong>{lit}<small>/14</small></strong>
          </div>
          <div className="streak-heat" role="img" aria-label={`${streak.current} of 14 days complete`}>
            {Array.from({ length: 14 }, (_, index) => {
              const day = index + 1;
              return (
                <span
                  key={day}
                  className={`streak-heat-slot ${day <= lit ? "is-lit" : ""} ${today === day ? "is-today" : ""}`}
                >
                  <i />
                </span>
              );
            })}
          </div>
          <div className="streak-rail-scale" aria-hidden="true"><span>1</span><span>7</span><span>14</span></div>
        </div>
        <p className="streak-rail-note">
          {streak.current > 14
            ? `Cycle ${Math.floor((streak.current - 1) / 7) + 1}. Best on this PC: ${dayLabel(streak.best)}.`
            : nextReward
              ? `${dayLabel(nextReward.days - streak.current)} until ${themeById(nextReward.themeId).name}. Best on this PC: ${dayLabel(streak.best)}.`
              : `Every streak preset is earned. Best on this PC: ${dayLabel(streak.best)}.`}
        </p>

        <div className="streak-rewards">
          <div className="streak-rewards-head">
            <h3>STREAK REWARDS</h3>
            <span>Permanent</span>
          </div>
          {STREAK_THEME_UNLOCKS.map((entry) => (
            <RewardCard
              key={entry.days}
              {...entry}
              current={streak.current}
              ownedThemes={ownedThemes}
              activeThemeId={activeThemeId}
              onUseTheme={onUseTheme}
            />
          ))}
        </div>

        <footer className="streak-dialog-foot">
          <button type="button" className="btn primary" onClick={onClose}>Close</button>
          <span>Stored on this PC · a missed day resets the count</span>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
