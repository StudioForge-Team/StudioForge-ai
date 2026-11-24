import {
  cycleProgress,
  localDayKey,
  normalizeStreak,
  touchStreak,
  type StreakState,
  type StreakUpdate,
} from "../electron/streak";

export { cycleProgress };
export type { StreakState, StreakUpdate } from "../electron/streak";

const STREAK_KEY = "sf.streak.v1";
/** Fired after a visit changes the stored streak so any mounted surface can refresh. */
export const STREAK_CHANGED = "studioforge:streak-changed";

function readStored(): StreakState | null {
  try {
    return normalizeStreak(JSON.parse(localStorage.getItem(STREAK_KEY) ?? "null"));
  } catch {
    return null;
  }
}

function writeStored(state: StreakState): void {
  try {
    localStorage.setItem(STREAK_KEY, JSON.stringify(state));
  } catch {
    // A locked-down renderer cannot keep the streak; this session still shows its count.
  }
}

/** Record today's visit and return the resulting streak. */
export function recordStreakVisit(today: string = localDayKey()): StreakUpdate {
  const update = touchStreak(readStored(), today);
  if (update.changed) {
    writeStored(update.state);
    try {
      window.dispatchEvent(new Event(STREAK_CHANGED));
    } catch {
      // The shell also refreshes on focus and its timer.
    }
  }
  return update;
}

/** Read the streak and record today's visit; safe to call on every mount. */
export function loadStreak(): StreakState {
  return recordStreakVisit().state;
}
