import { useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import type { StreakState } from "./streak";
import { STREAK_THEME_UNLOCKS, themeById, type ThemeId } from "./themes";

/** A steel anvil with forge sparks: the StudioForge mark for a day at the bench. */
export function ForgeMark({ size = 24, className = "" }: { size?: number; className?: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "") || "mark";
  return (
    <svg
      className={`forge-mark ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`steel-${id}`} x1="9" y1="11" x2="38" y2="40" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#e2edff" />
          <stop offset="0.42" stopColor="#8eadd6" />
          <stop offset="0.76" stopColor="#506f9b" />
          <stop offset="1" stopColor="#2d476a" />
        </linearGradient>
        <linearGradient id={`spark-${id}`} x1="26" y1="5" x2="41" y2="27" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff1a8" />
          <stop offset="0.55" stopColor="#ffad45" />
          <stop offset="1" stopColor="#ef5a27" />
        </linearGradient>
      </defs>
      <path
        d="M6 15h23c1.2 0 2 .4 2.8 1.1L43 23l-10.1 6.9c-.8.7-1.7 1.1-2.9 1.1h-3.4l2 8h6v4H13v-4h6l2-8H6V15Z"
        fill={`url(#steel-${id})`}
      />
      <path d="M8 18h20v2H8z" fill="#fff" opacity="0.3" />
      <path d="M17 29h12" stroke="#0b1422" strokeWidth="2" strokeLinecap="round" opacity="0.32" />
      <path d="m32 4 2.2 5.8L40 12l-5.8 2.2L32 20l-2.2-5.8L24 12l5.8-2.2L32 4Z" fill={`url(#spark-${id})`} />
      <path d="m41 17 1.4 3.6L46 22l-3.6 1.4L41 27l-1.4-3.6L36 22l3.6-1.4L41 17Z" fill={`url(#spark-${id})`} opacity="0.72" />
    </svg>
  );
}

function dayLabel(count: number): string {
  return `${count} ${count === 1 ? "day" : "days"}`;
}

/** Bottom-docked forge gauge: count, best, and heat toward the 14-day ceiling. */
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
      aria-label={`Open your ${streak.current}-day Forge streak`}
      title={next
        ? `${streak.current}-day streak · ${next.days - streak.current} days to ${themeById(next.themeId).name}`
        : `${streak.current}-day streak · every forge preset earned`}
    >
      <span className="streak-side-mark"><ForgeMark size={27} /></span>
      <span className="streak-side-body">
        <span className="streak-side-top"><span>FORGE STREAK</span><span>BEST {streak.best}</span></span>
        <span className="streak-side-line">
          <strong>{streak.current}</strong>
          <span>{streak.current === 1 ? "DAY" : "DAYS"}</span>
          <em>{next ? `→ ${themeById(next.themeId).name.toUpperCase()}` : "MAX HEAT"}</em>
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
        <strong>{theme.name} preset {unlocked ? "forged" : `· day ${days}`}</strong>
        <span>
          {unlocked
            ? active
              ? "Equipped on this StudioForge window right now."
              : theme.description
            : remaining > 0
              ? `${dayLabel(remaining)} of heat until this preset is forged.`
              : `Reach a ${days}-day streak to forge this preset.`}
        </span>
      </span>
      {unlocked ? (
        <button
          type="button"
          className={active ? "btn ghost small-btn" : "btn primary small-btn"}
          disabled={active}
          onClick={() => onUseTheme(themeId)}
        >
          {active ? "On" : "Equip"}
        </button>
      ) : (
        <span className="streak-reward-lock"><Icon name="lock" size={11} />{remaining > 0 ? `${remaining}d` : "Locked"}</span>
      )}
    </article>
  );
}

/** The full forge log: a fourteen-slot heat rail and the two permanently earned presets. */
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
          <div className="streak-eyebrow">STUDIOFORGE <span>/</span> FORGE LOG</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close forge log">×</button>
        </header>

        <div className="streak-hero">
          <div className="streak-hero-mark">
            <span className="streak-halo" aria-hidden="true" />
            <ForgeMark size={92} />
          </div>
          <span className="streak-kicker">{streak.current === 1 ? "FIRST HEAT" : "THE ANVIL REMEMBERS"}</span>
          <h2 id="streak-title">{streak.current === 1 ? "First day at the anvil" : `${dayLabel(streak.current)} at the anvil`}</h2>
          <p>
            {streak.current === 1
              ? "The forge is warm. Return tomorrow and the heat carries."
              : "Every return keeps the heat. Come back tomorrow and the anvil remembers."}
          </p>
        </div>

        <div className="streak-rail">
          <div className="streak-rail-head">
            <span>14-DAY FORGE</span>
            <strong>{lit}<small>/14</small></strong>
          </div>
          <div className="streak-heat" role="img" aria-label={`${streak.current} of 14 forge heat slots lit`}>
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
            ? `Cycle ${Math.floor((streak.current - 1) / 7) + 1} at the bench. Best on this PC: ${dayLabel(streak.best)}.`
            : nextReward
              ? `${dayLabel(nextReward.days - streak.current)} of heat to your next preset. Best on this PC: ${dayLabel(streak.best)}.`
              : `Every forge preset is earned. Best on this PC: ${dayLabel(streak.best)}.`}
        </p>

        <div className="streak-rewards">
          <div className="streak-rewards-head">
            <h3>FORGE REWARDS</h3>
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
          <button type="button" className="btn primary" onClick={onClose}>Back to the forge</button>
          <span>Stored on this PC · a missed day cools the count</span>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
