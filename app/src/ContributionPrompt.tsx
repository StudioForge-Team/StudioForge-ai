import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ContributionStatus } from "../electron/contribute";
import { Icon } from "./icons";

const sf = window.sf;
const SHOWN_KEY = "sf.contributionPrompt.v1";
/** One ask every other week is plenty for an optional contribution. */
const PROMPT_INTERVAL = 14 * 24 * 60 * 60 * 1_000;
/**
 * It only becomes eligible around an hour after launch, and the exact moment is re-rolled each
 * session so it feels like an occasional discovery rather than a scheduled interruption.
 */
const SESSION_STARTED_AT = Date.now();
const SESSION_DELAY = 45 * 60_000 + Math.random() * 30 * 60_000;
/** Then wait for a quiet moment, so a modal never lands in the middle of typing or a click. */
const QUIET_DELAY = 8_000;
const RECHECK_DELAY = 2_500;

/** One popup per app session, regardless of how many times the chat view is mounted. */
let promptedThisSession = false;

function lastPromptAt(): number {
  try {
    const stored = Number(localStorage.getItem(SHOWN_KEY) || 0);
    return Number.isFinite(stored) ? stored : 0;
  } catch {
    return 0;
  }
}

function rememberPrompt(): void {
  try {
    localStorage.setItem(SHOWN_KEY, String(Date.now()));
  } catch {
    // The session guard still prevents the popup from repeating in this run.
  }
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim()
    || "Training could not be started. Try again from Training monitor.";
}

/**
 * Fortnightly, opt-in prompt for the local 3D training loop. It never changes the setting by itself:
 * "Not now" only dismisses, and the primary action explicitly starts a contribution pass.
 *
 * Timing is deliberately unhurried: it becomes eligible around an hour into the session, at a
 * slightly different point each launch, then waits for the window to be focused and the user to
 * pause. A modal that appears mid-sentence or over a dialog is why the old timer felt wrong.
 */
export function ContributionPrompt({
  onOpenTraining,
  forceOpenSignal = 0,
  blocked = false,
}: {
  onOpenTraining: () => void;
  forceOpenSignal?: number;
  blocked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panelRef = useRef<HTMLElement>(null);
  const blockedRef = useRef(blocked);
  const lastActivity = useRef(Date.now());

  useEffect(() => {
    blockedRef.current = blocked;
    // A reply, draft or dialog ending is not an invitation to pounce: restart the quiet window.
    lastActivity.current = Date.now();
  }, [blocked]);

  // The popup control page can show this on demand, even while its switch is off.
  useEffect(() => {
    if (forceOpenSignal > 0) setOpen(true);
  }, [forceOpenSignal]);

  useEffect(() => {
    const onPopupFlags = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string; enabled?: boolean }>).detail;
      if (detail?.name === "contribution" && detail.enabled === false) setOpen(false);
    };
    window.addEventListener("sf:popup-flags", onPopupFlags);
    return () => window.removeEventListener("sf:popup-flags", onPopupFlags);
  }, []);

  useEffect(() => {
    if (promptedThisSession || Date.now() - lastPromptAt() < PROMPT_INTERVAL) return;
    let live = true;
    let settleTimer = 0;
    let pollTimer = 0;

    const noteActivity = () => {
      lastActivity.current = Date.now();
    };
    // Returning to the window counts as activity: the prompt should not pounce the moment the
    // user alt-tabs back, only after they have had a moment to re-engage.
    const noteReturn = () => {
      if (document.visibilityState === "visible") lastActivity.current = Date.now();
    };
    const activityEvents = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const name of activityEvents) window.addEventListener(name, noteActivity, { passive: true });
    window.addEventListener("focus", noteReturn);
    document.addEventListener("visibilitychange", noteReturn);

    const canOpen = () => live
      && !promptedThisSession
      && !blockedRef.current
      && document.visibilityState === "visible"
      && document.hasFocus()
      && Date.now() - lastActivity.current >= QUIET_DELAY;

    const poll = () => {
      pollTimer = window.setTimeout(() => {
        if (!live) return;
        if (canOpen()) {
          promptedThisSession = true;
          rememberPrompt();
          setOpen(true);
          return;
        }
        poll();
      }, RECHECK_DELAY);
    };

    void Promise.all([sf.settings.get(), sf.contribute.status()])
      .then(([rawPrefs, status]) => {
        if (!live) return;
        const prefs = rawPrefs as { showTips?: boolean; showContributionPrompt?: boolean };
        const contribution = status as ContributionStatus;
        if (prefs.showContributionPrompt === false || prefs.showTips === false || contribution.enabled || contribution.supported === false) return;
        const remaining = Math.max(0, SESSION_STARTED_AT + SESSION_DELAY - Date.now());
        settleTimer = window.setTimeout(poll, remaining);
      })
      .catch(() => {
        // A failed preference read must never take the app down or force a popup.
      });

    return () => {
      live = false;
      if (settleTimer) window.clearTimeout(settleTimer);
      if (pollTimer) window.clearTimeout(pollTimer);
      for (const name of activityEvents) window.removeEventListener(name, noteActivity);
      window.removeEventListener("focus", noteReturn);
      document.removeEventListener("visibilitychange", noteReturn);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [open, busy]);

  const dismiss = () => {
    if (!busy) setOpen(false);
  };

  const contribute = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const status = await sf.contribute.save({ enabled: true }) as ContributionStatus;
      if (!status.enabled) throw new Error(status.message || "Training did not start.");
      setOpen(false);
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setBusy(false);
    }
  };

  const review = () => {
    setOpen(false);
    onOpenTraining();
  };

  if (!open) return null;

  return createPortal(
    <div
      className="contribution-popup-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <section
        ref={panelRef}
        className="contribution-popup"
        role="dialog"
        aria-modal="true"
        aria-labelledby="contribution-popup-title"
        aria-describedby="contribution-popup-copy"
        aria-busy={busy}
        tabIndex={-1}
      >
        <button
          type="button"
          className="icon-btn contribution-popup-close"
          aria-label="Dismiss contribution popup"
          onClick={dismiss}
        >
          ×
        </button>

        <div className="contribution-popup-art" aria-hidden="true">
          <span className="contribution-popup-orbit" />
          <Icon name="cube" size={27} />
        </div>
        <div className="contribution-popup-eyebrow">STUDIOFORGE LABS <span>/</span> 3D MODEL <em>Optional</em></div>
        <h2 id="contribution-popup-title">Help train the 3D AI?</h2>
        <p id="contribution-popup-copy" className="contribution-popup-copy">
          StudioForge can learn from its 3D training data on this PC while the app is open. It runs
          quietly in the background, uses a small share of the machine, and your training data stays
          on this PC. Only the learned model can be shared by a configured publisher.
        </p>

        <div className="contribution-popup-points">
          <div className="contribution-popup-point">
            <div className="contribution-popup-point-icon"><Icon name="shield" size={15} /></div>
            <div className="contribution-popup-point-copy"><b>Private data</b><small>Your corpus stays on this PC</small></div>
          </div>
          <div className="contribution-popup-point">
            <div className="contribution-popup-point-icon"><Icon name="activity" size={15} /></div>
            <div className="contribution-popup-point-copy"><b>Small share</b><small>Adjust it whenever you want</small></div>
          </div>
          <div className="contribution-popup-point">
            <div className="contribution-popup-point-icon"><Icon name="sliders" size={15} /></div>
            <div className="contribution-popup-point-copy"><b>Your choice</b><small>Turn it off at any time</small></div>
          </div>
        </div>

        {error && <p className="contribution-popup-error" role="alert">{error}</p>}

        <div className="contribution-popup-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void contribute()}>
            <Icon name={busy ? "loader" : "upload"} size={14} />{busy ? "Starting training…" : "Yes, contribute"}
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={dismiss}>
            <Icon name="x" size={14} />Not now
          </button>
        </div>

        <p className="contribution-popup-foot">
          This is optional. Review the budget or stop training anytime in{" "}
          <button type="button" className="link-btn" onClick={review}>Training monitor</button>.
        </p>
      </section>
    </div>,
    document.body,
  );
}
