import { useEffect, useState } from "react";
import type { UpdateStatus } from "../electron/updateState";
import { UpdateLogDialog } from "./UpdateLogDialog";
import { Icon } from "./icons";
import forgeBrand from "./assets/update/forge-brand.jpg";
import studioforgeMark from "./assets/studioforge-icon.png";

const sf = window.sf;

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 MB";
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  return `${(value / 1024 ** 2).toFixed(1)} MB`;
}

function titleFor(status: UpdateStatus): string {
  if (status.phase === "ready") return "Update Ready";
  if (status.phase === "installing") return "Installing Update";
  if (status.phase === "available") return "Update Available";
  return "Downloading Update";
}

function subtitleFor(status: UpdateStatus, version: string): string {
  if (status.phase === "ready") return `Version ${version} has downloaded and is ready to install.`;
  if (status.phase === "installing") return "Restarting StudioForge AI to install the update…";
  if (status.phase === "available") return `Version ${version} is available. Preparing the download…`;
  return `Version ${version} is downloading in the background. Keep working — it will be ready here.`;
}

const PREVIEW_UPDATE: UpdateStatus = {
  phase: "downloading",
  version: "0.1.20",
  availableVersion: "0.1.21-preview",
  percent: 42,
  transferred: 64 * 1024 * 1024,
  total: 152 * 1024 * 1024,
  bytesPerSecond: 3.2 * 1024 * 1024,
  releaseName: null,
  releaseNotes: "",
  releaseDate: null,
  message: "Preview of the update window.",
  canCheck: false,
  canInstall: false,
};

/** A launcher-style update window that keeps release information in one visual place. */
export function UpdateBanner({ previewSignal = 0 }: { previewSignal?: number }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [preview, setPreview] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [error, setError] = useState("");

  // The popup control page can preview this window even while its switch is off.
  useEffect(() => {
    if (previewSignal > 0) {
      setPreview(true);
      setMinimized(false);
    }
  }, [previewSignal]);

  useEffect(() => {
    if (preview) {
      setEnabled(true);
      return;
    }
    let live = true;
    void sf.settings.get().then((raw) => {
      if (live) setEnabled((raw as { showUpdatePopup?: boolean }).showUpdatePopup !== false);
    }).catch(() => {
      if (live) setEnabled(true);
    });
    return () => {
      live = false;
    };
  }, [preview]);

  useEffect(() => {
    const onPopupFlags = (event: Event) => {
      const detail = (event as CustomEvent<{ name?: string; enabled?: boolean }>).detail;
      if (detail?.name !== "update") return;
      setEnabled(detail.enabled !== false);
      if (detail.enabled === false) setPreview(false);
    };
    window.addEventListener("sf:popup-flags", onPopupFlags);
    return () => window.removeEventListener("sf:popup-flags", onPopupFlags);
  }, []);

  useEffect(() => {
    if (preview) {
      setStatus(PREVIEW_UPDATE);
      return;
    }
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
  }, [preview]);

  // Reset the old seen flags once, then show the release log once per downloaded version. The
  // footer and Settings keep it available after closing.
  useEffect(() => {
    try {
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index);
        if (key?.startsWith("sf.updateLogSeen.v2.")) localStorage.removeItem(key);
      }
    } catch {
      // The session still works without storage; the next release log simply opens again.
    }
  }, []);

  useEffect(() => {
    if (preview || !status || status.phase !== "ready") return;
    const version = status.availableVersion ?? status.version;
    const key = `sf.updateLogSeen.v3.${version}`;
    try {
      if (localStorage.getItem(key) === "1") return;
      localStorage.setItem(key, "1");
    } catch {
      // If storage is unavailable, opening the release log is still better than hiding it.
    }
    setLogOpen(true);
  }, [preview, status?.phase, status?.availableVersion, status?.version]);

  const restart = async () => {
    if (preview) return;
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

  if (!preview && enabled !== true) return null;
  if (!status || !["available", "downloading", "ready", "installing"].includes(status.phase)) {
    return null;
  }

  const version = status.availableVersion ?? status.version;
  const versionLabel = version.startsWith("v") ? version : `v${version}`;
  const percent = Math.max(0, Math.min(100, status.percent));
  const active = status.phase === "available" || status.phase === "downloading";
  const transfer = status.total > 0
    ? `${formatBytes(status.transferred)} of ${formatBytes(status.total)}`
    : "";
  const speed = status.bytesPerSecond > 0 ? `${formatBytes(status.bytesPerSecond)}/s` : "";

  return (
    <>
      {minimized ? (
        <div className="update-mini" role="status" aria-live="polite">
          <div className="update-mini-art" aria-hidden="true"><img src={studioforgeMark} alt="" /></div>
          <div className="update-mini-copy">
            <strong>{titleFor(status)}</strong>
            <span>{active ? `${percent}% · ${transfer || "Downloading"}` : `StudioForge AI ${versionLabel}`}</span>
          </div>
          <button type="button" className="btn small-btn" onClick={() => setMinimized(false)}><Icon name="external" size={13} />Open</button>
        </div>
      ) : (
        <div className="update-launcher-stage">
          <section
            className={`update-launcher update-launcher-${status.phase}`}
            role="dialog"
            aria-labelledby="update-launcher-title"
            aria-live="polite"
          >
            <button
              type="button"
              className="update-launcher-min"
              onClick={() => setMinimized(true)}
              aria-label="Minimize update window"
              title="Minimize"
            >
              −
            </button>

            <div className="update-launcher-art" aria-hidden="true">
              <img className="update-launcher-brand-bg" src={forgeBrand} alt="" />
              <span className="update-launcher-art-glow" />
              <div className="update-launcher-topline">
                <span className="update-launcher-wordmark"><span />StudioForge AI</span>
                <span className="update-launcher-chip">Update</span>
              </div>
              <div className="update-launcher-logo"><img src={studioforgeMark} alt="" /></div>
              <span className="update-launcher-art-fade" />
            </div>

            <h2 className="update-launcher-title" id="update-launcher-title">{titleFor(status)}</h2>
            <p className="update-launcher-subtitle">{subtitleFor(status, version)}</p>

            <div className="update-launcher-progress-block">
              <div className="update-launcher-progress-head">
                <span>{active ? "Download progress" : status.phase === "ready" ? "Download complete" : "Installing update"}</span>
                <strong>{percent}<small>%</small></strong>
              </div>
              <div
                className="update-launcher-progress"
                role="progressbar"
                aria-label="Update download"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <span style={{ width: `${percent}%` }} />
              </div>
              <div className="update-launcher-meta">
                <span>{active ? transfer || "Connecting…" : status.phase === "ready" ? "Ready to install" : "Verified installer"}</span>
                <span>{active ? (speed || "Waiting for data") : status.phase === "ready" ? "Verified installer" : "Please wait"}</span>
              </div>
            </div>

            {error && <div className="update-launcher-error" role="alert">{error}</div>}

            {status.phase === "ready" && (
              <button type="button" className="update-launcher-primary" onClick={() => void restart()} disabled={busy}>
                <Icon name={busy ? "loader" : "download"} size={15} />{busy ? "Restarting…" : "Restart to update"}
              </button>
            )}

            <div className="update-launcher-footer">
              <button type="button" onClick={() => setLogOpen(true)}><Icon name="book" size={14} /> Release</button>
              {preview && <button type="button" onClick={() => setPreview(false)}>Close preview</button>}
            </div>
            <div className="update-launcher-version">StudioForge AI · {versionLabel}</div>
          </section>
        </div>
      )}

      <UpdateLogDialog open={logOpen} onClose={() => setLogOpen(false)} />
    </>
  );
}
