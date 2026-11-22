import { useEffect, useState } from "react";
import type { UpdateStatus } from "../electron/updateState";
import { updatePhaseLabel } from "../electron/updateState";

const sf = window.sf;

function text(error: unknown): string {
  return (error instanceof Error ? error.message : String(error ?? "")).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    "",
  );
}

function tone(status: UpdateStatus): string {
  if (status.phase === "ready" || status.phase === "up-to-date") return "free";
  if (status.phase === "error") return "warn";
  return "";
}

/** Settings → App updates. The version shown is always the StudioForge AI version. */
export function UpdateCard() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [localError, setLocalError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void sf.updates
      .status()
      .then((next) => {
        if (live) setStatus(next);
      })
      .catch((error) => {
        if (live) setLocalError(text(error));
      });
    const off = sf.updates.onStatus((next) => {
      if (live) setStatus(next);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  const check = async () => {
    setBusy(true);
    setLocalError("");
    try {
      setStatus(await sf.updates.check());
    } catch (error) {
      setLocalError(text(error));
    } finally {
      setBusy(false);
    }
  };

  const restart = async () => {
    setBusy(true);
    setLocalError("");
    try {
      const result = await sf.updates.install();
      if (!result.ok) setLocalError(result.message ?? "The update could not be started.");
    } catch (error) {
      setLocalError(text(error));
    } finally {
      setBusy(false);
    }
  };

  const active = status?.phase === "downloading" || status?.phase === "available";
  const percent = Math.max(0, Math.min(100, status?.percent ?? 0));

  return (
    <section className="localai-card update-card" aria-labelledby="updates-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">UP</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="updates-title" className="localai-title">App updates</h3>
            {status && <span className={`chip ${tone(status)}`}>{updatePhaseLabel(status)}</span>}
          </div>
          <p className="localai-sub">
            {status ? `StudioForge AI ${status.version}` : "Reading this build's version…"} · downloaded over
            HTTPS and verified against the installer's SHA-512. Updates install only when you choose Restart.
          </p>
        </div>
      </div>

      {active && (
        <div className="localai-progress-wrap" aria-live="polite">
          <div className="localai-progress-head">
            <span className="grow-min">{status?.message}</span>
            <span>{percent}%</span>
          </div>
          <div
            className="localai-progress"
            role="progressbar"
            aria-label="Update download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
        </div>
      )}

      {status && !active && status.phase !== "ready" && (
        <div className={status.phase === "error" ? "localai-note error-text" : "localai-sub"} role="status">
          {status.message}
        </div>
      )}

      {status?.phase === "ready" && (
        <div className="localai-sub" role="status">
          {status.message}
        </div>
      )}

      {localError && <div className="localai-note error-text" role="alert">{localError}</div>}

      <div className="localai-actions">
        <button
          type="button"
          className="btn"
          onClick={() => void check()}
          disabled={!status?.canCheck || busy}
          title={status?.canCheck ? "Check the configured update feed now" : "This build has no update feed"}
        >
          {status?.phase === "checking" || busy ? "Checking…" : "Check for updates"}
        </button>
        {status?.canInstall && (
          <button type="button" className="btn primary" onClick={() => void restart()} disabled={busy}>
            {busy ? "Restarting…" : "Restart to update"}
          </button>
        )}
      </div>

      {status?.phase === "disabled" && (
        <div className="localai-footer muted small">
          This local build has no public update feed. Auto-update is ready for when the installer is
          published to the release channel.
        </div>
      )}
    </section>
  );
}
