import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Icon } from "./icons";
import { type ThinkingView } from "./thinking";

type Props = {
  view: ThinkingView;
  model: string;
  disabled?: boolean;
  onSelect: (value: string) => Promise<void>;
};

const COMMIT_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/** A visible, discrete slider for the model's published thinking levels. */
export function ThinkingControl({ view, model, disabled, onSelect }: Props) {
  const inputId = useId();
  const currentIndex = Math.max(0, view.options.findIndex((option) => option.value === view.value));
  const [draftIndex, setDraftIndex] = useState(currentIndex);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const active = !disabled && !view.disabled && view.options.length > 1;
  const currentLabel = view.options[currentIndex]?.label ?? "Off";
  const draftLabel = view.options[draftIndex]?.label ?? currentLabel;
  const firstLabel = view.options[0]?.label ?? "";
  const lastLabel = view.options[view.options.length - 1]?.label ?? "";
  const progress = view.options.length > 1 ? (draftIndex / (view.options.length - 1)) * 100 : 0;

  // The saved value can change from a model switch or a refresh. Follow it unless a save is in flight.
  useEffect(() => {
    if (!savingRef.current) setDraftIndex(currentIndex);
  }, [currentIndex]);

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
      setError(err instanceof Error ? err.message : "The thinking level could not be saved.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (!active) {
    return (
      <div
        className={`think-wrap think-slider is-static ${view.unknown ? "unverified" : ""}`}
        role="group"
        aria-label={`Thinking level: ${currentLabel}. ${view.note}`}
        title={view.note}
      >
        <span className="think-slider-label"><Icon name="sparkles" size={12} /><span>Thinking</span></span>
        <span className="think-slider-value">{currentLabel}</span>
      </div>
    );
  }

  return (
    <div
      className={`think-wrap think-slider ${view.unknown ? "unverified" : ""} ${saving ? "is-saving" : ""} ${error ? "has-error" : ""}`}
      title={`Thinking level for ${model}. ${view.note}`}
    >
      <label className="think-slider-label" htmlFor={inputId}>
        <Icon name="sparkles" size={12} />
        <span>Thinking</span>
      </label>
      <output className="think-slider-value" htmlFor={inputId} aria-live="polite">{draftLabel}</output>
      <input
        id={inputId}
        className="think-slider-input"
        type="range"
        min={0}
        max={view.options.length - 1}
        step={1}
        value={draftIndex}
        disabled={saving}
        aria-label={`Thinking level for ${model}`}
        aria-valuetext={draftLabel}
        aria-busy={saving}
        style={{ "--think-progress": `${progress}%` } as CSSProperties}
        onChange={(event) => {
          setDraftIndex(Number(event.currentTarget.value));
          setError(null);
        }}
        onPointerUp={(event) => void commit(Number(event.currentTarget.value))}
        onKeyUp={(event: ReactKeyboardEvent<HTMLInputElement>) => {
          if (COMMIT_KEYS.has(event.key)) void commit(Number(event.currentTarget.value));
        }}
        onBlur={(event) => void commit(Number(event.currentTarget.value))}
      />
      <span className="think-slider-ends" aria-hidden="true">
        <span>{firstLabel}</span>
        <span>{lastLabel}</span>
      </span>
      {error && <span className="think-slider-error" role="alert">{error}</span>}
    </div>
  );
}
