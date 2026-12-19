import { useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { cycleProgress, type StreakState } from "./streak";
import { STREAK_THEME_UNLOCKS, themeById, type ThemeId } from "./themes";

const TRACK_DAYS = STREAK_THEME_UNLOCKS[STREAK_THEME_UNLOCKS.length - 1].days;

function dayLabel(count: number): string {
  return `${count} ${count === 1 ? "day" : "days"}`;
}

function streakHeading(current: number): string {
  if (current === 1) return "One day in";
  if (current === 7) return "One week strong";
  if (current === 14) return "Two weeks strong";
  return `${dayLabel(current)} in a row`;
}

function nextRewardFor(current: number) {
  return STREAK_THEME_UNLOCKS.find((entry) => current < entry.days);
}

/** Bottom-docked streak gauge: today's count, the weekly pips, the best, and the next preset. */
export function ForgeStreakBar({
  streak,
  onOpen,
}: {
  streak: StreakState;
  onOpen: () => void;
}) {
  const next = nextRewardFor(streak.current);
  const nextName = next ? themeById(next.themeId).name : "";
  // Once every preset is earned, a full row of pips reads as complete instead of starting a new cycle.
  const week = next ? cycleProgress(streak.current) : 7;
  return (
    <button
      type="button"
      className="streak-side"
      onClick={onOpen}
      aria-label={`Open your streak: ${dayLabel(streak.current)} in a row`}
      title={next
        ? `${dayLabel(streak.current)} in a row · ${dayLabel(next.days - streak.current)} to ${nextName}`
        : `${dayLabel(streak.current)} in a row · all presets earned`}
    >
      <span className="streak-side-mark"><Icon name="flame" size={21} /></span>
      <span className="streak-side-body">
        <span className="streak-side-top"><span>DAILY STREAK</span><span>BEST {streak.best}</span></span>
        <span className="streak-side-line">
          <strong>{streak.current}</strong>
          <span>{streak.current === 1 ? "DAY" : "DAYS"}</span>
          <em>{next ? `→ ${nextName.toUpperCase()}` : "ALL SET"}</em>
        </span>
        <span className="streak-side-pips" aria-hidden="true">
          {Array.from({ length: 7 }, (_, index) => (
            <i
              key={index}
              className={index < week ? (index + 1 === week ? "is-on is-now" : "is-on") : ""}
            />
          ))}
        </span>
      </span>
      <Icon name="chevron-right" size={13} />
    </button>
  );
}

function RewardCard({
  days,
  themeId,
  current,
  isNext,
  ownedThemes,
  activeThemeId,
  onUseTheme,
}: {
  days: number;
  themeId: ThemeId;
  current: number;
  isNext: boolean;
  ownedThemes: readonly ThemeId[];
  activeThemeId: ThemeId;
  onUseTheme: (themeId: ThemeId) => void;
}) {
  const theme = themeById(themeId);
  const detail = theme.preview.dark;
  const unlocked = ownedThemes.includes(themeId);
  const active = activeThemeId === themeId;
  const remaining = Math.max(0, days - current);
  const progress = Math.min(100, Math.round((current / days) * 100));
  return (
    <article className={`streak-reward${unlocked ? " is-unlocked" : ""}${active ? " is-active" : ""}${isNext ? " is-next" : ""}`}>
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
        <strong>
          {theme.name} preset · day {days}
          {isNext && <em className="streak-reward-next">Next</em>}
        </strong>
        <span className="streak-reward-text">
          {unlocked
            ? active
              ? "In use in this StudioForge window right now."
              : theme.description
            : remaining > 0
              ? `${dayLabel(remaining)} to go until this preset unlocks.`
              : `Reach a ${days}-day streak to unlock this preset.`}
        </span>
        {!unlocked && (
          <span className="streak-reward-progress" aria-hidden="true"><i style={{ width: `${progress}%` }} /></span>
        )}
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
        <span className="streak-reward-lock">
          <Icon name="lock" size={11} />{remaining > 0 ? `${remaining}d left` : "Locked"}
        </span>
      )}
    </article>
  );
}

/** The full streak log: a two-week day grid and the two permanently earned presets. */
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
  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.offsetParent !== null || element === document.activeElement);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && dialog.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first || active === dialog) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last || active === dialog) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Move focus into the dialog when it opens, then give it back to the sidebar card on close.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => dialogRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      const target = previous && previous !== document.body && document.contains(previous)
        ? previous
        : document.querySelector<HTMLElement>(".streak-side");
      target?.focus();
    };
  }, [open]);

  if (!open) return null;
  const lit = Math.min(streak.current, TRACK_DAYS);
  const today = streak.current <= TRACK_DAYS ? streak.current : 0;
  const nextReward = nextRewardFor(streak.current);
  const nextTheme = nextReward ? themeById(nextReward.themeId) : null;
  const remaining = nextReward ? nextReward.days - streak.current : 0;
  const cycle = Math.floor((streak.current - 1) / 7) + 1;
  const rewardLabel = STREAK_THEME_UNLOCKS
    .map((entry) => `day ${entry.days} unlocks ${themeById(entry.themeId).name}`)
    .join(", ");

  return createPortal(
    <div className="streak-backdrop" onClick={onClose}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="streak-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="streak-title"
        aria-describedby="streak-desc"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="streak-dialog-head">
          <div className="streak-eyebrow">STUDIOFORGE <span>/</span> STREAK</div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close streak">×</button>
        </header>

        <div className="streak-hero">
          <div className="streak-hero-mark">
            <Icon name="flame" size={38} />
          </div>
          <span className="streak-kicker">CURRENT STREAK</span>
          <h2 id="streak-title">{streakHeading(streak.current)}</h2>
          <p id="streak-desc">
            {nextReward
              ? "Come back tomorrow to keep it going. Your best stays saved on this PC."
              : "Every streak preset is earned. Keep going to raise your best on this PC."}
          </p>
          <span className={`streak-next${nextReward ? "" : " is-done"}`}>
            <Icon name={nextReward ? "flame" : "sparkles"} size={12} />
            {nextReward && nextTheme
              ? `${dayLabel(remaining)} to ${nextTheme.name}`
              : "All presets earned"}
          </span>
        </div>

        <div className="streak-rail">
          <div className="streak-rail-head">
            <span>TWO-WEEK TRACK</span>
            <div className="streak-rail-meta">
              <span>BEST {dayLabel(streak.best).toUpperCase()}</span>
              <strong>{lit}<small>/{TRACK_DAYS}</small></strong>
            </div>
          </div>
          <div
            className="streak-grid"
            role="img"
            aria-label={`${lit} of ${TRACK_DAYS} days complete${today ? `, today is day ${today}` : ""}. ${rewardLabel}.`}
          >
            {Array.from({ length: TRACK_DAYS }, (_, index) => {
              const day = index + 1;
              const complete = day <= lit;
              const isToday = today === day;
              const reward = STREAK_THEME_UNLOCKS.find((entry) => entry.days === day);
              const rewardTheme = reward ? themeById(reward.themeId) : null;
              return (
                <span
                  key={day}
                  className={`streak-day${complete ? " is-complete" : ""}${isToday ? " is-today" : ""}${reward ? " is-reward" : ""}`}
                  style={rewardTheme ? ({ "--reward-accent": rewardTheme.preview.dark.accent } as CSSProperties) : undefined}
                  title={rewardTheme ? `Day ${day} unlocks ${rewardTheme.name}` : `Day ${day}`}
                >
                  <span className="streak-day-num">{day}</span>
                  {complete && <span className="streak-day-check"><Icon name="check" size={13} /></span>}
                  {reward && <i className="streak-day-reward" aria-hidden="true" />}
                </span>
              );
            })}
          </div>
          <div className="streak-legend" aria-hidden="true">
            <span className="streak-legend-item"><i className="swatch is-done" />Done</span>
            <span className="streak-legend-item"><i className="swatch is-today" />Today</span>
            <span className="streak-legend-item streak-legend-reward"><i className="swatch is-reward" />Reward day</span>
          </div>
          {streak.current > TRACK_DAYS && (
            <p className="streak-cycle-note">
              Bonus cycle {cycle} · Best on this PC: {dayLabel(streak.best)}.
            </p>
          )}
        </div>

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
              isNext={nextReward?.days === entry.days}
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

/** A short, dismissible notice shown when the streak earns one or more presets. */
export function StreakUnlockNotice({
  themeIds,
  onUseTheme,
  onOpen,
  onDismiss,
}: {
  themeIds: readonly ThemeId[];
  onUseTheme: (themeId: ThemeId) => void;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);
  useEffect(() => {
    if (themeIds.length === 0) return;
    const timer = window.setTimeout(() => dismissRef.current(), 14000);
    return () => window.clearTimeout(timer);
  }, [themeIds]);
  if (themeIds.length === 0) return null;
  const theme = themeById(themeIds[themeIds.length - 1]);
  const detail = theme.preview.dark;
  return (
    <div className="streak-unlock" role="status" aria-live="polite">
      <span
        className="streak-unlock-art"
        aria-hidden="true"
        style={{ background: `linear-gradient(145deg, ${detail.panel}, ${detail.bg})` }}
      >
        <i style={{ background: detail.accent }} />
        <i style={{ background: detail.accentAlt ?? detail.accent }} />
        <i style={{ background: detail.border }} />
      </span>
      <span className="streak-unlock-copy">
        <span className="streak-unlock-kicker"><Icon name="flame" size={11} />Streak reward unlocked</span>
        <strong>{theme.name} preset is yours</strong>
        <span>
          {themeIds.length > 1 ? `${themeIds.length} presets added. ` : ""}
          Use it now or find it in Themes.
        </span>
      </span>
      <div className="streak-unlock-actions">
        <button type="button" className="btn primary small-btn" onClick={() => onUseTheme(theme.id)}>Use preset</button>
        <button type="button" className="btn ghost small-btn" onClick={onOpen}>View streak</button>
      </div>
      <button type="button" className="streak-unlock-x" aria-label="Dismiss streak reward" onClick={onDismiss}>×</button>
    </div>
  );
}
