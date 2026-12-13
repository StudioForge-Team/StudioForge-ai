import { useEffect, useState } from "react";
import { Icon } from "./icons";

type Status = Awaited<ReturnType<typeof window.sf.localReference.status>>;
type Progress = { stage: string; percent: number; message: string; received?: number; total?: number };

const sf = window.sf;

function size(bytes: number): string {
  return bytes >= 1_073_741_824
    ? `${(bytes / 1_073_741_824).toFixed(2)} GB`
    : `${Math.max(1, Math.round(bytes / 1_048_576))} MB`;
}

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, "").trim()
    || "The reference model could not finish that step.";
}

/**
 * The SDXS painter is the one large optional asset. Keeping it out of the installer makes the
 * download small for everyone; people who want the offline painter install it here once.
 */
export function LocalReferenceCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<"download" | "remove" | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const refresh = async () => {
    const next = await sf.localReference.status();
    setStatus(next);
    return next;
  };

  useEffect(() => {
    void refresh().catch((err) => setMsg({ ok: false, text: errorText(err) }));
    return sf.localReference.onProgress((next) => {
      setProgress(next);
      if (next.percent >= 100) void refresh().catch(() => undefined);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const download = async () => {
    setBusy("download");
    setMsg(null);
    setProgress({ stage: "download", percent: 0, message: "Preparing the download…" });
    try {
      const result = await sf.localReference.download();
      setMsg({ ok: result.ok, text: result.message ?? (result.ok ? "Installed." : "Download failed.") });
      setStatus(result.status);
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
      setProgress(null);
      await refresh().catch(() => undefined);
    }
  };

  const cancel = async () => {
    try {
      const result = await sf.localReference.cancel();
      setStatus(result.status);
      setMsg({ ok: true, text: "Download paused. Starting it again resumes from the downloaded bytes." });
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    }
  };

  const remove = async () => {
    setBusy("remove");
    setMsg(null);
    try {
      const result = await sf.localReference.remove();
      setMsg({ ok: result.ok, text: result.message ?? (result.ok ? "Removed." : "Could not remove it.") });
      setStatus(result.status);
      setConfirmRemove(false);
    } catch (err) {
      setMsg({ ok: false, text: errorText(err) });
    } finally {
      setBusy(null);
    }
  };

  if (!status) return null;
  const installed = status.installed === true && status.supported !== false;
  const active = busy === "download" ? progress : null;

  return (
    <section className={`localai-card ${installed ? "installed" : ""}`} aria-labelledby="reference-model-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">REF</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="reference-model-title" className="localai-title">SDXS reference painter</h3>
            <span className={`chip ${installed ? "free" : ""}`}>
              {installed ? "Installed" : busy === "download" ? "Downloading" : "Not installed"}
            </span>
          </div>
          <p className="localai-sub">
            SDXS-512-DreamShaper is the optional reference model. It is a small one-step image model that
            paints the front reference for text-only 3D builds on this PC. It is not Forge 3D and it does
            not train Forge 3D. The {size(status.totalBytes)} download is left out of the installer;
            install it once here if you want the offline painter.
          </p>
        </div>
      </div>

      {!status.supported && (
        <div className="localai-note error-text">This add-on is available on Windows x64.</div>
      )}

      {status.supported && !installed && (
        <div className="localai-meta muted small">
          About {size(status.totalBytes)} · stored in this app's profile · the download resumes after a pause.
        </div>
      )}

      {active && (
        <div className="localai-progress-wrap" aria-live="polite">
          <div className="localai-progress-head">
            <span className="grow-min">{active.message}</span>
            <span>{Math.max(0, Math.min(100, active.percent))}%</span>
          </div>
          <div
            className="localai-progress"
            role="progressbar"
            aria-label={active.message}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={active.percent}
          >
            <span style={{ width: `${Math.max(0, Math.min(100, active.percent))}%` }} />
          </div>
          <div className="localai-progress-foot">
            <span className="muted small">
              {active.received && active.total
                ? `${size(active.received)} of ${size(active.total)}`
                : "The first install is the only large download."}
            </span>
            <button className="btn ghost small-btn" onClick={() => void cancel()}>
              <Icon name="x" size={13} />Pause
            </button>
          </div>
        </div>
      )}

      {msg && (
        <div className={msg.ok ? "ok-text small" : "error-text small"} role="status">
          {msg.text}
        </div>
      )}

      <div className="localai-actions">
        {status.supported && !installed && (
          <button className="btn primary" onClick={() => void download()} disabled={busy !== null}>
            <Icon name={busy === "download" ? "loader" : "download"} size={14} />
            {busy === "download" ? "Downloading…" : status.bytes > 0 ? "Resume download" : "Download model"}
          </button>
        )}

        {installed && (
          <>
            <button className="btn ghost small-btn" onClick={() => void sf.localReference.reveal()}>
              <Icon name="folder" size={13} />Open folder
            </button>
            {!status.bundled && (confirmRemove ? (
              <>
                <button className="btn danger" onClick={() => void remove()} disabled={busy !== null}>
                  <Icon name={busy === "remove" ? "loader" : "trash"} size={14} />
                  {busy === "remove" ? "Removing…" : "Delete the files"}
                </button>
                <button className="btn ghost" onClick={() => setConfirmRemove(false)} disabled={busy !== null}>
                  <Icon name="check" size={14} />Keep it
                </button>
              </>
            ) : (
              <button className="btn ghost" onClick={() => setConfirmRemove(true)} disabled={busy !== null}>
                <Icon name="trash" size={14} />Remove
              </button>
            ))}
          </>
        )}
      </div>

      {installed && (
        <div className="localai-meta muted small">
          {size(status.bytes)} on disk · {status.bundled ? "included with this build" : "downloaded once"}
        </div>
      )}
    </section>
  );
}
