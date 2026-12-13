import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon } from "./icons";
import { thinkingSummary, type ThinkingView } from "./thinking";

type Props = {
  view: ThinkingView;
  model: string;
  disabled?: boolean;
  onSelect: (value: string) => Promise<void>;
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A visible slider for the model's published thinking levels. The thumb moves continuously; the saved value snaps to the nearest level. */
export function ThinkingControl({ view, model, disabled, onSelect }: Props) {
  const inputId = useId();
  const lastIndex = Math.max(0, view.options.length - 1);
  const currentIndex = Math.max(0, view.options.findIndex((option) => option.value === view.value));
  const ratioForIndex = (index: number) => (lastIndex > 0 ? (index / lastIndex) * 100 : 0);
  const indexForRatio = (ratio: number) =>
    lastIndex > 0 ? Math.round((clamp(ratio, 0, 100) / 100) * lastIndex) : 0;
  const currentRatio = ratioForIndex(currentIndex);
  const [draftIndex, setDraftIndex] = useState(currentIndex);
  const [draftRatio, setDraftRatio] = useState(currentRatio);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const active = !disabled && !view.disabled && view.options.length > 1;
  const currentLabel = thinkingSummary(view);
  const draftLabel = view.options[draftIndex]?.label ?? currentLabel;
  const firstLabel = view.options[0]?.label ?? "";
  const lastLabel = view.options[view.options.length - 1]?.label ?? "";
  const tickPosition = (index: number) => (lastIndex > 0 ? `${(index / lastIndex) * 100}%` : "0%");

  // The saved value can change from a model switch or a refresh. Follow it unless a save is in flight.
  useEffect(() => {
    if (!savingRef.current) {
      setDraftIndex(currentIndex);
      setDraftRatio(currentRatio);
    }
  }, [currentIndex, currentRatio]);

  const commit = async (index: number) => {
    const option = view.options[index];
    if (!active || !option || option.value === view.value || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSelect(option.value);
    } catch (err) {
      setDraftIndex(currentIndex);
      setDraftRatio(currentRatio);
      setError(err instanceof Error ? err.message : "The thinking level could not be saved.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const setRatio = (ratio: number) => {
    const next = clamp(ratio, 0, 100);
    setDraftRatio(next);
    setDraftIndex(indexForRatio(next));
  };

  const commitRatio = (ratio: number) => {
    const next = clamp(ratio, 0, 100);
    setDraftRatio(next);
    const index = indexForRatio(next);
    setDraftIndex(index);
    void commit(index);
  };

  const moveTo = (index: number) => {
    const next = clamp(index, 0, lastIndex);
    setDraftRatio(ratioForIndex(next));
    setDraftIndex(next);
    void commit(next);
  };

  if (!active) {
    return (
      <div
        className={`think-wrap think-slider is-static ${view.unknown ? "unverified" : ""}`}
        role="group"
        aria-label={`Thinking level: ${currentLabel}. ${view.note}`}
        title={view.note}
      >
        <div className="think-slider-track">
          <div className="think-slider-copy">
            <span className="think-slider-label"><Icon name="sparkles" size={11} /><span>Thinking</span></span>
            <span className="think-slider-value">{currentLabel}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`think-wrap think-slider ${view.unknown ? "unverified" : ""} ${saving ? "is-saving" : ""} ${dragging ? "is-dragging" : ""} ${error ? "has-error" : ""}`}
      title={`Thinking level for ${model}. ${view.note}`}
    >
      <div className="think-slider-track">
        <div className="think-slider-copy">
          <label className="think-slider-label" htmlFor={inputId}>
            <Icon name="sparkles" size={11} />
            <span>Thinking</span>
          </label>
          <output className="think-slider-value" htmlFor={inputId} aria-live="polite">{draftLabel}</output>
        </div>
        <div className="think-slider-range">
          <span className="think-slider-ticks" aria-hidden="true">
            {view.options.map((option, index) => (
              <span key={option.value} className="think-slider-tick" style={{ left: tickPosition(index) }} />
            ))}
          </span>
          <span className="think-slider-thumb" aria-hidden="true" style={{ "--think-ratio": draftRatio / 100 } as CSSProperties} />
          <input
            id={inputId}
            className="think-slider-input"
            type="range"
            min={0}
            max={100}
            step={1}
            value={draftRatio}
            disabled={saving}
            aria-label={`Thinking level for ${model}`}
            aria-valuetext={draftLabel}
            aria-busy={saving}
            style={{ "--think-progress": `${draftRatio}%` } as CSSProperties}
            onChange={(event) => {
              setRatio(Number(event.currentTarget.value));
              setError(null);
            }}
            onPointerDown={() => setDragging(true)}
            onPointerUp={(event) => {
              setDragging(false);
              commitRatio(Number(event.currentTarget.value));
            }}
            onPointerCancel={() => {
              setDragging(false);
              setDraftRatio(currentRatio);
              setDraftIndex(currentIndex);
            }}
            onLostPointerCapture={(event) => {
              setDragging(false);
              commitRatio(Number(event.currentTarget.value));
            }}
            onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
              if (saving) return;
              if (event.key === "ArrowRight" || event.key === "ArrowUp" || event.key === "PageUp") {
                event.preventDefault();
                moveTo(draftIndex + 1);
              } else if (event.key === "ArrowLeft" || event.key === "ArrowDown" || event.key === "PageDown") {
                event.preventDefault();
                moveTo(draftIndex - 1);
              } else if (event.key === "Home") {
                event.preventDefault();
                moveTo(0);
              } else if (event.key === "End") {
                event.preventDefault();
                moveTo(lastIndex);
              }
            }}
            onBlur={(event) => {
              setDragging(false);
              commitRatio(Number(event.currentTarget.value));
            }}
          />
        </div>
      </div>
      <span className="think-slider-ends" aria-hidden="true">
        <span>{firstLabel}</span>
        <span>{lastLabel}</span>
      </span>
      {error && <span className="think-slider-error" role="alert">{error}</span>}
    </div>
  );
}
