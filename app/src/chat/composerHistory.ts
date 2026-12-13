/**
 * Undo history for the controlled composer textarea. The browser's own undo stack is wiped
 * whenever React rewrites the value (send clear, edit restore, a starter prompt), so this small
 * stack keeps Ctrl+Z and Ctrl+Y working on the text the reader actually typed.
 */
export type ComposerHistory = {
  past: string[];
  future: string[];
  /** When the current typing burst started, in ms. Zero after undo or a programmatic change. */
  lastAt: number;
  /** The last value this stack has seen, including programmatic changes. */
  lastValue: string;
};

const COALESCE_MS = 600;
const LIMIT = 80;

export function createComposerHistory(initial = ""): ComposerHistory {
  return { past: [], future: [], lastAt: 0, lastValue: initial };
}

function pushPast(history: ComposerHistory, value: string): void {
  history.past.push(value);
  if (history.past.length > LIMIT) history.past.splice(0, history.past.length - LIMIT);
}

/** Forget every step, for a chat switch or a new edit target. */
export function resetComposerHistory(history: ComposerHistory, value: string): void {
  history.past.length = 0;
  history.future.length = 0;
  history.lastAt = 0;
  history.lastValue = value;
}

/** Record a keystroke. Fast typing in one burst becomes one undo step. */
export function recordComposerChange(history: ComposerHistory, next: string, now = Date.now()): void {
  if (next === history.lastValue) return;
  if (history.past.length === 0 || history.lastAt === 0 || now - history.lastAt >= COALESCE_MS) {
    pushPast(history, history.lastValue);
  }
  history.future.length = 0;
  history.lastAt = now;
  history.lastValue = next;
}

/** Record a value the app set itself: one full undo step, never merged with typing. */
export function recordComposerReset(history: ComposerHistory, next: string): void {
  if (next === history.lastValue) return;
  pushPast(history, history.lastValue);
  history.future.length = 0;
  history.lastAt = 0;
  history.lastValue = next;
}

/** Return the previous value, or null when there is nothing to undo. */
export function undoComposer(history: ComposerHistory, current: string): string | null {
  // A value the app changed without recording it is still worth one undo step.
  if (current !== history.lastValue) {
    pushPast(history, history.lastValue);
    history.lastValue = current;
  }
  const previous = history.past.pop();
  if (previous === undefined) return null;
  history.future.push(current);
  history.lastAt = 0;
  history.lastValue = previous;
  return previous;
}

/** Return the next value, or null when there is nothing to redo. */
export function redoComposer(history: ComposerHistory, current: string): string | null {
  if (current !== history.lastValue) history.lastValue = current;
  const next = history.future.pop();
  if (next === undefined) return null;
  pushPast(history, current);
  history.lastAt = 0;
  history.lastValue = next;
  return next;
}
