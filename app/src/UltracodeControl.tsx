import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import {
  clampUltracodeMinutes,
  ULTRACODE_MAX_MINUTES,
  ULTRACODE_MIN_MINUTES,
  ULTRACODE_PRESETS,
  ultracodeTimeLabel,
} from "./chat/ultracodeModel";

type Props = {
  /** The saved Ultracode switch for Forge V1.0 at Ultra. */
  active: boolean;
  /** The saved custom time in minutes (1..480). */
  minutes: number;
  /** Save the switch and the time together; the parent reloads the settings. */
  onSave: (active: boolean, minutes: number) => Promise<void> | void;
};

/**
 * The optional Ultracode mode inside the picker card, shown only at Forge V1.0's Ultra level.
 * It asks no questions: the turn keeps working toward the chosen deadline and stops at a good
 * point around it. Presets cover common times; the number field takes any value 1..480 minutes.
 */
export function UltracodeControl({ active, minutes, onSave }: Props) {
  const saved = clampUltracodeMinutes(minutes);
  const [draft, setDraft] = useState(String(saved));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setDraft(String(saved)); }, [saved]);

  // Saves run one at a time and never drop a click: a request made while a save is in flight
  // (for example a preset clicked right after the time field lost focus) runs after it.
  const busy = useRef(false);
  const pending = useRef<{ active: boolean; minutes: number } | null>(null);
  const run = async (nextActive: boolean, nextMinutes: number) => {
    const request = { active: nextActive, minutes: clampUltracodeMinutes(nextMinutes) };
    if (busy.current) {
      pending.current = request;
      return;
    }
    busy.current = true;
    setSaving(true);
    let current: { active: boolean; minutes: number } | null = request;
    try {
      while (current) {
        await onSave(current.active, current.minutes);
        current = pending.current;
        pending.current = null;
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const commitDraft = () => {
    // The field only shows while Ultracode is on, so a new time keeps it on and saves at once.
    const raw = draft.trim();
    const value = raw === "" ? NaN : Number(raw);
    if (!Number.isFinite(value)) {
      setDraft(String(saved));
      return;
    }
    const next = clampUltracodeMinutes(value);
    setDraft(String(next));
    if (next !== saved) void run(true, next);
  };

  return (
    <div className={`ultracode${active ? " is-on" : ""}`}>
      <div className="ultracode-head">
        <div className="ultracode-copy">
          <span className="ultracode-title">
            <Icon name="flame" size={12} />
            <span>Ultracode</span>
          </span>
          <span className="ultracode-sub">Keeps working until a good stopping point around your deadline. Asks no questions.</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={active}
          aria-label="Ultracode"
          className="ultracode-switch"
          onClick={() => void run(!active, saved)}
        >
          <span className="ultracode-knob" aria-hidden="true" />
        </button>
      </div>
      {active && (
        <div className="ultracode-time">
          <div className="ultracode-presets" role="group" aria-label="Ultracode time">
            {ULTRACODE_PRESETS.map((m) => (
              <button
                key={m}
                type="button"
                className={`ultracode-preset${saved === m ? " on" : ""}`}
                aria-pressed={saved === m}
                onClick={() => void run(true, m)}
              >
                {ultracodeTimeLabel(m)}
              </button>
            ))}
          </div>
          <label className="ultracode-custom">
            <span>Custom</span>
            <input
              type="number"
              className="input ultracode-input"
              min={ULTRACODE_MIN_MINUTES}
              max={ULTRACODE_MAX_MINUTES}
              step={1}
              inputMode="numeric"
              value={draft}
              disabled={saving}
              aria-label="Custom Ultracode time in minutes"
              onChange={(event) => setDraft(event.target.value)}
              onBlur={(event) => {
                // A click on a preset or the switch moves focus there first; that control's own
                // save must win, so skip the blur save while focus stays inside this card.
                const next = event.relatedTarget as Node | null;
                if (next && event.currentTarget.closest(".ultracode")?.contains(next)) return;
                if (!saving) commitDraft();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  commitDraft();
                }
              }}
            />
            <span>min · up to {ultracodeTimeLabel(ULTRACODE_MAX_MINUTES)}</span>
          </label>
        </div>
      )}
    </div>
  );
}
