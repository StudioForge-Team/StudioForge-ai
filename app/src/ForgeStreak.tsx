import { useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { cycleProgress, type StreakState } from "./streak";
import { STREAK_THEME_UNLOCKS, themeById, type ThemeId } from "./themes";

/** A forge flame drawn in code so it inherits the current palette and stays crisp. */
export function ForgeFlame({ size = 24, className = "" }: { size?: number; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "") || "mark";
  return (
    <svg
      className={`forge-flame ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`flame-${id}`} x1="10" y1="42" x2="38" y2="5" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ff6b2c" />
          <stop offset="0.55" stopColor="#ff9f43" />
          <stop offset="1" stopColor="#ffe08a" />
        </linearGradient>
      </defs>
      <path
        d="M25.2 2.8c1.2 7.7 7.8 10.3 7.8 20.4A11.8 11.8 0 0 1 21 35c-6.5 0-11.6-5-11.6-11.6 0-5.3 3-8.7 6.2-12.6.2 4.5 1.8 7.3 4 8.5 1.8-5.3 4.4-9.3 5.6-16.5Z"
        fill={`url(#flame-${id})`}
      />
      <path
        d="M24.2 20.8c.7 4.2 4.3 6 4.3 11a6.3 6.3 0 0 1-12.6 0c0-3.2 1.8-5.2 3.4-7.4.3 2.4 1.2 3.7 2.3 4.3.8-2.8 2-5 2.6-7.9Z"
        fill="#fff4cf"
      />
      <path d="M35.5 9.2a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM10.8 25.6a1.6 1.6 0 1 1-3.2 0 1.6 1.6 0 0 1 3.2 0Z" fill="#ffd66e" />
    </svg>
  );
}

function dayLabel(count: number): string {
  return `${count} ${count === 1 ? "day" : "days"}`;
}

/** Compact row shown in the sidebar: flame, count, and the current seven-day cycle. */
export function ForgeStreakBar({
  streak,
  onOpen,
}: {
  streak: StreakState;
  onOpen: () => void;
}) {
  const filled = cycleProgress(streak.current);
  return (
    <button
      type="button"
      className="streak-side"
      onClick={onOpen}
      aria-label={`Open your ${streak.current}-day Forge streak`}
      title={`${streak.current}-day Forge streak`}
    >
      <span className="streak-side-mark"><ForgeFlame size={25} /></span>
      <span className="streak-side-copy">
        <strong>{streak.current}-day streak</strong>
        <span>{streak.current > 1 ? "Keep the forge hot" : "Light the forge"}</span>
      </span>
      <span className="streak-pips" aria-hidden="true">
        {Array.from({ length: 7 }, (_, index) => (
          <i key={index} className={index < filled ? "on" : ""} />
        ))}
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
        <strong>{theme.name} preset {unlocked ? "unlocked" : `· ${days}-day reward`}</strong>
        <span>
          {unlocked
            ? active
              ? "This forge is lighting your StudioForge right now."
              : theme.description
            : remaining > 0
              ? `${dayLabel(remaining)} until ${theme.name} unlocks.`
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

/** The full streak card: fourteen days, the next reward, and the forge's presets. */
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
  const filled = Math.min(streak.current, 14);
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
          <div className="streak-eyebrow">STUDIOFORGE <span>/</span> FORGE STREAK</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close streak">×</button>
        </header>

        <div className="streak-hero">
          <div className="streak-hero-mark">
            <span className="streak-halo" aria-hidden="true" />
            <ForgeFlame size={82} />
          </div>
          <span className="streak-kicker">{streak.current === 1 ? "FIRST SPARK" : "THE FORGE IS LIT"}</span>
          <h2 id="streak-title">{dayLabel(streak.current)} in a row!</h2>
          <p>
            {streak.current === 1
              ? "You showed up today. Open StudioForge tomorrow to build the streak."
              : "You showed up today. Come back tomorrow to keep the forge hot."}
          </p>
        </div>

        <div className="streak-grid" role="img" aria-label={`${dayLabel(streak.current)} of a fourteen-day streak ladder`}>
          {Array.from({ length: 14 }, (_, index) => {
            const day = index + 1;
            const isFilled = day <= filled;
            const isToday = today === day;
            return (
              <span
                key={day}
                className={`streak-day ${isFilled ? "is-filled" : ""} ${isToday ? "is-today" : ""} ${day > filled ? "is-future" : ""}`}
              >
                <span className="streak-day-mark">
                  {isFilled ? <ForgeFlame size={22} /> : <i />}
                </span>
                <small>{day}</small>
              </span>
            );
          })}
        </div>
        <p className="streak-grid-note">
          {streak.current > 14
            ? `Seven-day cycle ${Math.floor((streak.current - 1) / 7) + 1}. Best on this PC: ${dayLabel(streak.best)}.`
            : nextReward
              ? `${dayLabel(nextReward.days - streak.current)} to your next preset. Best on this PC: ${dayLabel(streak.best)}.`
              : `Every forge preset is unlocked. Best on this PC: ${dayLabel(streak.best)}.`}
        </p>

        <div className="streak-rewards">
          <div className="streak-rewards-head">
            <h3>Streak presets</h3>
            <span>Yours to keep</span>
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
          <button type="button" className="btn primary" onClick={onClose}>Keep forging</button>
          <span>Tracked on this PC · resets after a missed day</span>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
