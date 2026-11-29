/**
 * Parser for the automatic trainer's console output.
 *
 * The trainer reports both style heads in one line:
 *
 *   step 1,400/5,000 smooth 0.421 block 0.512 3.7 it/s (12,800 scenes/s)
 *
 * Older builds printed a single `loss` value. Both shapes are understood here so the in-app
 * Loss stat and the training chart keep receiving points when either trainer writes them. The
 * parser is deliberately pure (no Electron imports) so it can be tested without an app shell.
 */

export type TrainerStepLine = {
  steps: number;
  target: number;
  loss: number;
  /** Training iterations per second, as printed by the trainer. */
  rate: number;
};

const STEP_LINE = /step\s+([\d,]+)\s*\/\s*([\d,]+)\s+(?:smooth\s+(-?[\d.]+|nan|inf)\s+block\s+(-?[\d.]+|nan|inf)|loss\s+(-?[\d.]+|nan|inf))\s+([\d.]+)\s*it\/s/i;

/** Returns the step point a line carries, or null for banners, validation lines and noise. */
export function parseTrainerStepLine(line: string): TrainerStepLine | null {
  const match = STEP_LINE.exec(line);
  if (!match) return null;
  const steps = Number(match[1].replace(/,/g, ""));
  const target = Number(match[2].replace(/,/g, ""));
  const rate = Number(match[6]);
  if (!Number.isFinite(steps) || !Number.isFinite(target) || !Number.isFinite(rate)) return null;
  // Prefer the smooth head (the primary model), then the block head, then the legacy single
  // loss. A head that did not train in this reporting window prints `nan`; it must not hide the
  // other head's real value.
  const loss = [match[3], match[4], match[5]]
    .map((value) => (value === undefined ? Number.NaN : Number(value)))
    .find((value) => Number.isFinite(value) && value >= 0);
  if (loss === undefined) return null;
  return { steps, target, loss, rate };
}
