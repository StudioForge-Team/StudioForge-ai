import { useEffect, useState } from "react";
import type { UpdateStatus } from "../electron/updateState";
import { UpdateLogDialog } from "./UpdateLogDialog";

const sf = window.sf;

/** A global update indicator for availability, download progress and restart readiness. */
export function UpdateBanner() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void sf.updates.status().then((next) => {
      if (live) setStatus(next);
    }).catch(() => undefined);
    const off = sf.updates.onStatus((next) => {
      if (live) {
        setStatus(next);
        setError("");
      }
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  // Show the release notes once per downloaded version. Closing it records the version, so a
  // relaunch does not reopen the same log every time. The banner remains for a manual re-open.
  useEffect(() => {
    if (!status || status.phase !== "ready") return;
    const version = status.availableVersion ?? status.version;
    const key = `sf.updateLogSeen.v1.${version}`;
    try {
      if (localStorage.getItem(key) === "1") return;
      localStorage.setItem(key, "1");
    } catch {
      // If storage is unavailable, opening the log is still better than hiding the changelog.
    }
    setLogOpen(true);
  }, [status?.phase, status?.availableVersion, status?.version]);

  const restart = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await sf.updates.install();
      if (!result.ok) setError(result.message ?? "The update could not be started.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const check = async () => {
    setBusy(true);
    setError("");
    try {
      setStatus(await sf.updates.check());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!status || !["available", "downloading", "ready", "installing"].includes(status.phase)) {
    return null;
  }

  const version = status.availableVersion ?? status.version;
  const percent = Math.max(0, Math.min(100, status.percent));
  const downloading = status.phase === "available" || status.phase === "downloading";
  const message = status.phase === "installing"
    ? "Restarting to install the update…"
    : status.phase === "ready"
      ? `StudioForge AI ${version} is ready to install.`
      : status.phase === "available"
        ? `StudioForge AI ${version} is available. Downloading…`
        : `Downloading StudioForge AI ${version}… ${percent}%`;

  return (
    <>
      <div className="update-banner" role="status" aria-live="polite">
        <div className="update-banner-main">
          <span className="update-banner-text">{message}</span>
          {downloading && (
            <span
              className="update-banner-track"
              role="progressbar"
              aria-label="Update download"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <span style={{ width: `${percent}%` }} />
            </span>
          )}
          {error && <span className="update-banner-error">{error}</span>}
        </div>
        {(downloading || status.phase === "ready") && (
          <button type="button" className="btn small-btn" onClick={() => setLogOpen(true)} aria-haspopup="dialog">
            Details
          </button>
        )}
        {status.phase === "ready" && (
          <button type="button" className="btn primary small-btn" onClick={() => void restart()} disabled={busy}>
            {busy ? "Restarting…" : "Restart to update"}
          </button>
        )}
      </div>

      <UpdateLogDialog
        open={logOpen}
        onClose={() => setLogOpen(false)}
        status={status}
        busy={busy}
        onCheck={check}
        onInstall={restart}
      />
    </>
  );
}
