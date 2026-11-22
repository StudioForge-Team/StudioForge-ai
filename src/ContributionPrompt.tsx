import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ContributionStatus } from "../electron/contribute";
import { Icon } from "./icons";

const sf = window.sf;
const SHOWN_KEY = "sf.contributionPrompt.v1";
const ONE_WEEK = 7 * 24 * 60 * 60 * 1_000;
const OPEN_DELAY = 6_000;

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
 * Weekly, opt-in prompt for the local 3D training loop. It never changes the setting by itself:
 * "Not now" only dismisses, and the primary action explicitly starts a contribution pass.
 */
export function ContributionPrompt({ onOpenTraining }: { onOpenTraining: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (promptedThisSession || Date.now() - lastPromptAt() < ONE_WEEK) return;
    let live = true;
    let timer = 0;

    void Promise.all([sf.settings.get(), sf.contribute.status()])
      .then(([rawPrefs, status]) => {
        if (!live) return;
        const prefs = rawPrefs as { showTips?: boolean };
        const contribution = status as ContributionStatus;
        if (prefs.showTips === false || contribution.enabled) return;
        timer = window.setTimeout(() => {
          if (!live) return;
          promptedThisSession = true;
          rememberPrompt();
          setOpen(true);
        }, OPEN_DELAY);
      })
      .catch(() => {
        // A failed preference read must never take the app down or force a popup.
      });

    return () => {
      live = false;
      if (timer) window.clearTimeout(timer);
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
        <div className="contribution-popup-eyebrow">STUDIOFORGE LABS <span>/</span> 3D MODEL</div>
        <h2 id="contribution-popup-title">Help train the 3D AI?</h2>
        <p id="contribution-popup-copy" className="contribution-popup-copy">
          StudioForge can learn from its 3D training data on this PC while the app is open. It runs
          quietly in the background, uses a small share of the machine, and your training data stays
          on this PC. Only the learned model can be shared by a configured publisher.
        </p>

        <div className="contribution-popup-points">
          <span><b>Private data</b>Your corpus stays here</span>
          <span><b>Small share</b>Adjust it anytime</span>
          <span><b>Your choice</b>Turn it off whenever</span>
        </div>

        {error && <p className="contribution-popup-error" role="alert">{error}</p>}

        <div className="contribution-popup-actions">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void contribute()}>
            {busy ? "Starting training…" : "Yes, contribute"}
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={dismiss}>
            Not now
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
