import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UpdateStatus } from "../electron/updateState";
import { updatePhaseLabel } from "../electron/updateState";

const sf = window.sf;

type Props = {
  open: boolean;
  onClose: () => void;
  status: UpdateStatus | null;
  busy?: boolean;
  onCheck?: () => void | Promise<void>;
  onInstall?: () => void | Promise<void>;
};

function when(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Release notes and the updater's own activity log in one place. It is opened from Settings or
 * the update banner, and once automatically when a downloaded update is waiting for a restart.
 */
export function UpdateLogDialog({ open, onClose, status, busy, onCheck, onInstall }: Props) {
  const [lines, setLines] = useState<string[]>([]);
  const [logPath, setLogPath] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Keep the latest phase in a ref so progress updates do not tear down the dialog.
  const phase = status?.phase;

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    void sf.updates
      .log()
      .then((next) => {
        if (!live) return;
        setLines(next.lines);
        setLogPath(next.path);
      })
      .catch(() => {
        if (!live) return;
        setLines([]);
        setLogPath("");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      live = false;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, phase]);

  useEffect(() => {
    if (open) setCopied(false);
  }, [open]);

  if (!open) return null;

  const version = status?.availableVersion ?? status?.version ?? "";
  const notes = status?.releaseNotes?.trim() ?? "";
  const activity = lines.join("\n");
  const title = notes ? "What's new" : "Update log";
  const released = when(status?.releaseDate ?? null);
  const failed = status?.phase === "error";

  const copy = async () => {
    const text = [
      `StudioForge AI ${version}`,
      `Status: ${status ? updatePhaseLabel(status) : "Unknown"}`,
      status?.message ?? "",
      released ? `Released: ${released}` : "",
      notes ? `\nRelease notes\n${notes}` : "",
      activity ? `\nActivity log\n${activity}` : "",
    ].filter(Boolean).join("\n");
    try {
      await sf.clipboard.write(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Copying is a convenience; the dialog stays usable if the clipboard is unavailable.
    }
  };

  return createPortal(
    <div className="menu-backdrop update-log-backdrop" onClick={() => closeRef.current()}>
      <section
        className="menu update-log-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-log-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="menu-head update-log-head">
          <div className="grow-min">
            <div className="menu-title" id="update-log-title">{title}</div>
            <div className="muted menu-sub">
              StudioForge AI {version}
              {released ? ` · released ${released}` : ""}
            </div>
          </div>
          <div className="update-log-head-actions">
            {status && <span className="chip">{updatePhaseLabel(status)}</span>}
            <button className="icon-btn" type="button" onClick={() => closeRef.current()} aria-label="Close update log">
              ×
            </button>
          </div>
        </div>

        <div className="update-log-body">
          {status && (
            <p className={failed ? "update-log-status error-text" : "update-log-status"} role="status">
              {status.message}
            </p>
          )}

          <section className="update-log-section" aria-labelledby="update-log-notes-title">
            <div className="update-log-label" id="update-log-notes-title">Release notes</div>
            {notes ? (
              <pre className="update-log-notes">{notes}</pre>
            ) : (
              <p className="muted small">
                {status?.phase === "disabled"
                  ? "This build has no update feed configured yet."
                  : "No release notes were supplied with this update. The activity log below shows what the updater has done."}
              </p>
            )}
          </section>

          <section className="update-log-section" aria-labelledby="update-log-activity-title">
            <div className="update-log-label" id="update-log-activity-title">Update activity</div>
            {loading ? (
              <p className="muted small">Reading the update log…</p>
            ) : activity ? (
              <pre className="update-log-lines">{activity}</pre>
            ) : (
              <p className="muted small">No update activity has been recorded on this PC yet.</p>
            )}
            {logPath && <div className="update-log-path muted small">Log file: {logPath}</div>}
          </section>
        </div>

        <div className="update-log-actions">
          <button className="btn ghost small-btn" type="button" onClick={() => void copy()} disabled={!notes && !activity}>
            {copied ? "Copied" : "Copy log"}
          </button>
          <div className="update-log-actions-right">
            {status?.canCheck && onCheck && (
              <button className="btn small-btn" type="button" onClick={() => void onCheck()} disabled={busy}>
                {busy ? "Checking…" : "Check now"}
              </button>
            )}
            {status?.canInstall && onInstall && (
              <button className="btn primary small-btn" type="button" onClick={() => void onInstall()} disabled={busy}>
                Restart to update
              </button>
            )}
            <button className="btn small-btn" type="button" onClick={() => closeRef.current()}>
              Close
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  );
}
