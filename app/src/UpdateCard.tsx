import { useEffect, useState } from "react";
import type { UpdateStatus } from "../electron/updateState";
import { updatePhaseLabel } from "../electron/updateState";
import { UpdateLogDialog } from "./UpdateLogDialog";
import { Icon } from "./icons";
import { updateLabel } from "./releaseLog";
import studioforgeMark from "./assets/studioforge-icon.png";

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

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 MB";
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(value / 1024))} KB`;
}

/** Settings → App updates. The version shown is always the StudioForge AI version. */
export function UpdateCard({ onDialogChange }: { onDialogChange?: (open: boolean) => void }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [localError, setLocalError] = useState("");
  const [busy, setBusy] = useState(false);
  const [logOpen, setLogOpen] = useState(false);

  useEffect(() => {
    onDialogChange?.(logOpen);
  }, [logOpen, onDialogChange]);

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
  const manual = status?.manual === true;
  const percent = Math.max(0, Math.min(100, status?.percent ?? 0));
  const transfer = active && status && status.total > 0
    ? `${formatBytes(status.transferred)} of ${formatBytes(status.total)}`
    : "";
  const speed = active && status && status.bytesPerSecond > 0
    ? `${formatBytes(status.bytesPerSecond)}/s`
    : "";

  return (
    <>
      <section className="localai-card update-card" aria-labelledby="updates-title">
        <div className="localai-head">
          <div className="localai-mark update-card-mark" aria-hidden="true"><img src={studioforgeMark} alt="" /></div>
          <div className="grow-min">
            <div className="localai-title-row">
              <h3 id="updates-title" className="localai-title">App updates</h3>
              {status && <span className={`chip ${tone(status)}`}>{updatePhaseLabel(status)}</span>}
            </div>
            <p className="localai-sub">
              {status ? `StudioForge AI · ${updateLabel(status.version)}` : "Reading this build's update…"}
              {manual
                ? " · macOS updates arrive as a new DMG. Your chats and settings stay in place."
                : status?.canCheck ? " · downloaded over HTTPS and verified against the installer's SHA-512. Updates install only when you choose Restart." : " · install a newer release over this build; chats and settings stay in place."}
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
            {(transfer || speed) && (
              <div className="update-progress-meta muted small">
                {transfer}
                {transfer && speed ? " · " : ""}
                {speed}
              </div>
            )}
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
            title={status?.canCheck ? "Check the configured update feed now" : manual ? "macOS updates use a new DMG" : "Updates are installed from a new release"}
          >
            <Icon name={busy ? "loader" : "refresh"} size={14} />{busy ? "Working…" : status?.phase === "error" ? "Retry check" : "Check for updates"}
          </button>
          {manual && status?.manualUrl && (
            <a className="btn" href={status.manualUrl} target="_blank" rel="noreferrer">
              <Icon name="download" size={14} />Download the latest DMG
            </a>
          )}
          {status?.canInstall && (
            <button type="button" className="btn primary" onClick={() => void restart()} disabled={busy}>
              <Icon name={busy ? "loader" : "download"} size={14} />{busy ? "Restarting…" : "Restart to update"}
            </button>
          )}
          <button
            type="button"
            className="btn ghost"
            onClick={() => setLogOpen(true)}
            aria-haspopup="dialog"
            title="Browse the release log bundled with this build"
          >
            <Icon name="book" size={14} />View release log
          </button>
        </div>

        {status?.phase === "disabled" && (
          <div className="localai-footer muted small">
            {manual
              ? "This unsigned macOS build cannot use Squirrel.Mac. Download the new DMG and drag it into Applications; your chats and settings stay in place."
              : "This build installs updates from a new release; your chats and settings stay in place."}
          </div>
        )}
      </section>

      <UpdateLogDialog open={logOpen} onClose={() => setLogOpen(false)} />
    </>
  );
}
