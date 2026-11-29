import { useId, useMemo } from "react";
import type { ContributionPoint } from "../electron/contribute";

type Props = { history: ContributionPoint[]; live?: boolean; enabled?: boolean | null };

const WIDTH = 760;
const HEIGHT = 238;
const PAD = { left: 46, right: 18, top: 18, bottom: 28 };

function pointsFor(history: ContributionPoint[]): ContributionPoint[] {
  return history
    .filter((point) => Number.isFinite(point.step) && Number.isFinite(point.loss) && point.loss >= 0)
    .slice(-180);
}

/** A small, dependency-free SVG chart of the current pass's training loss. Lower is better. */
export function TrainingChart({ history, live = false, enabled = null }: Props) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const points = useMemo(() => pointsFor(history), [history]);

  if (points.length < 2) {
    const title = enabled === false
      ? "Training is off"
      : enabled === true
        ? (live ? "Waiting for the first loss point" : "Waiting for the next pass")
        : "Reading training state…";
    const copy = enabled === false
      ? "Turn on Training on this PC above. Each pass draws its loss here."
      : enabled === true
        ? (live
          ? "The trainer reports its loss every 100 steps. This updates while a pass runs."
          : "The next pass will draw its loss here. The switch stays on between passes.")
        : "The graph appears as soon as the app reads the saved training setting.";
    return (
      <div className="tm-chart-empty">
        <span className="tm-chart-empty-mark" aria-hidden="true">∿</span>
        <div>
          <strong>{title}</strong>
          <p className="muted small">{copy}</p>
        </div>
      </div>
    );
  }

  let min = Math.min(...points.map((point) => point.loss));
  let max = Math.max(...points.map((point) => point.loss));
  const span = Math.max(0.02, max - min);
  min -= span * 0.12;
  max += span * 0.12;
  const y = (value: number) => PAD.top + ((max - value) / (max - min)) * (HEIGHT - PAD.top - PAD.bottom);
  const x = (index: number) => PAD.left + (index / Math.max(1, points.length - 1)) * (WIDTH - PAD.left - PAD.right);
  const line = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)} ${y(point.loss).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1).toFixed(1)} ${HEIGHT - PAD.bottom} L${PAD.left} ${HEIGHT - PAD.bottom} Z`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => {
    const value = max - fraction * (max - min);
    return { value, y: y(value) };
  });
  const firstStep = points[0].step;
  const lastStep = points[points.length - 1].step;

  return (
    <div className="tm-chart-wrap">
      <div className="tm-chart-legend">
        <span><i style={{ background: "var(--accent)" }} /> training loss</span>
        <span className="grow" />
        <span className="muted">{points.length} points · step {lastStep.toLocaleString()}</span>
      </div>
      <svg
        className="tm-chart"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`Training loss for this pass, step ${firstStep} to ${lastStep}`}
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id={`tm-area-${id}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((tick) => (
          <g key={tick.y}>
            <line x1={PAD.left} y1={tick.y} x2={WIDTH - PAD.right} y2={tick.y} className="tm-chart-grid" />
            <text x={PAD.left - 8} y={tick.y + 4} textAnchor="end" className="tm-chart-axis">{tick.value.toFixed(2)}</text>
          </g>
        ))}
        <text x={PAD.left} y={HEIGHT - 8} className="tm-chart-axis">step {firstStep.toLocaleString()}</text>
        <text x={WIDTH - PAD.right} y={HEIGHT - 8} textAnchor="end" className="tm-chart-axis">step {lastStep.toLocaleString()}</text>
        <path d={area} fill={`url(#tm-area-${id})`} />
        <path d={line} className="tm-chart-line tm-chart-line-loss" />
      </svg>
    </div>
  );
}
