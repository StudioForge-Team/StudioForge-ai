import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import {
  SPONSOR_URL,
  markSponsorPromptShown,
  registerSponsorSession,
  sponsorPromptEligible,
} from "./sponsorConfig";
import { SPONSOR_UNLOCKS, loadSponsorTotal } from "./sponsorAccess";

/**
 * The permanent, quiet surface: one card at the bottom of Settings. No counters, no urgency,
 * and nothing behind it — sponsorship only covers signing, notarization and hosting.
 */
export function SponsorCard() {
  const total = loadSponsorTotal();
  const earned = SPONSOR_UNLOCKS.filter((entry) => total >= entry.minTotal);
  const top = earned[earned.length - 1];

  return (
    <section className="localai-card sponsor-card" aria-labelledby="sponsor-title">
      <div className="localai-head">
        <div className="localai-mark sponsor-mark" aria-hidden="true"><Icon name="heart" size={17} /></div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="sponsor-title" className="localai-title">Support StudioForge</h3>
            <span className={`chip ${top ? "free" : ""}`}>{top ? `${top.name} sponsor` : "Optional"}</span>
          </div>
          <p className="localai-sub">
            {top
              ? `Thank you — $${total} sponsored, so ${earned.map((entry) => entry.name).join(", ")} ${earned.length === 1 ? "is" : "are"} unlocked. Sponsorship pays for signing, notarization and hosting.`
              : "StudioForge is free, local and ad-free. Sponsorship pays for code signing, notarization and hosting, and sponsor codes unlock the Ember, Nebula and Aurum presets in Settings → Themes. Nothing else is locked behind it."}
          </p>
        </div>
      </div>
      <div className="sponsor-card-actions">
        <a className="btn" href={SPONSOR_URL} target="_blank" rel="noreferrer">
          <Icon name="external" size={13} />Sponsor on GitHub
        </a>
        <span className="muted small">One-time or monthly</span>
      </div>
    </section>
  );
}

/** The session start and its jitter are fixed once per app launch. */
const SESSION_STARTED_AT = Date.now();
const SESSION_DELAY = 22 * 60_000 + Math.random() * 8 * 60_000;
const QUIET_DELAY = 8_000;
/** "Don't ask again" is permanent; the other buttons only suppress the next six weeks. */
/** One ask per app session, even if the chat view remounts. */
let promptedThisSession = false;
let sessionCounted = false;

function markShownForSession(optOut: boolean) {
  promptedThisSession = true;
  markSponsorPromptShown(optOut);
}

/**
 * A small corner card, never a modal: it waits until the app has been open for a while, the
 * window is focused and the user is not typing, streaming or in another dialog.
 */
export function SponsorPrompt({ active, blocked }: { active: boolean; blocked: boolean }) {
  const [open, setOpen] = useState(false);
  const blockedRef = useRef(blocked);
  const dismissedRef = useRef(false);

  useEffect(() => {
    blockedRef.current = blocked;
  }, [blocked]);

  useEffect(() => {
    // StrictMode mounts effects twice in development; count the launch once.
    if (sessionCounted) return;
    sessionCounted = true;
    registerSponsorSession();
  }, []);

  useEffect(() => {
    if (!active || promptedThisSession || dismissedRef.current) return;
    if (!sponsorPromptEligible()) return;
    let cancelled = false;
    let quietTimer: number | undefined;
    const wait = Math.max(0, SESSION_STARTED_AT + SESSION_DELAY - Date.now());
    const timer = window.setTimeout(() => {
      const tick = () => {
        if (cancelled) return;
        if (blockedRef.current || document.visibilityState !== "visible") {
          quietTimer = window.setTimeout(tick, 2_500);
          return;
        }
        promptedThisSession = true;
        setOpen(true);
      };
      quietTimer = window.setTimeout(tick, QUIET_DELAY);
    }, wait);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (quietTimer) window.clearTimeout(quietTimer);
    };
  }, [active]);

  const dismiss = (optOut: boolean) => {
    dismissedRef.current = true;
    markShownForSession(optOut);
    setOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        dismiss(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div className="sponsor-prompt" role="dialog" aria-labelledby="sponsor-prompt-title">
      <button
        type="button"
        className="icon-btn sponsor-prompt-close"
        onClick={() => dismiss(false)}
        aria-label="Dismiss sponsor message"
      >×</button>
      <div className="sponsor-prompt-mark" aria-hidden="true"><Icon name="heart" size={16} /></div>
      <div className="sponsor-prompt-copy">
        <strong id="sponsor-prompt-title">Enjoying StudioForge?</strong>
        <p>
          It stays free, local and ad-free. Sponsorship covers the signing and notarization that
          keep installs clean, and unlocks the Ember, Nebula and Aurum presets.
        </p>
      </div>
      <div className="sponsor-prompt-actions">
        <a
          className="btn primary small-btn"
          href={SPONSOR_URL}
          target="_blank"
          rel="noreferrer"
          onClick={() => dismiss(false)}
        >
          <Icon name="external" size={13} />Sponsor on GitHub
        </a>
        <button type="button" className="btn ghost small-btn" onClick={() => dismiss(false)}>
          Maybe later
        </button>
      </div>
      <button type="button" className="sponsor-prompt-optout" onClick={() => dismiss(true)}>
        Don’t ask again
      </button>
    </div>,
    document.body,
  );
}
