import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UpdateStatus } from "../electron/updateState";
import { updatePhaseLabel } from "../electron/updateState";
import { Icon } from "./icons";
import { bundledRelease } from "./releaseLog";
import releaseSpotlight from "./assets/update/release-spotlight.webp";
import forgeBrand from "./assets/update/forge-brand.jpg";
import studioforgeMark from "./assets/studioforge-icon.png";

const sf = window.sf;

export type UpdateLogTab = "changelog" | "status";

type Props = {
  open: boolean;
  onClose: () => void;
  status: UpdateStatus | null;
  busy?: boolean;
  onCheck?: () => void | Promise<void>;
  onInstall?: () => void | Promise<void>;
  initialTab?: UpdateLogTab;
};

type ReleaseNote = {
  title: string;
  body: string;
};

function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 MB";
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  return `${(value / 1024 ** 2).toFixed(1)} MB`;
}

/** Strip the light Markdown used by GitHub release notes so highlights never show asterisks. */
function plainNote(line: string): string {
  return line
    .replace(/^[•*-]\s+/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Turn release notes into highlights. Feeds are inconsistent about bullets, headings and paragraph
 * breaks; keep the first line of every change as the title and move the rest into the body.
 */
function releaseNotes(notes: string): ReleaseNote[] {
  const lines = notes.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const bullets = lines.filter((line) => /^[•*-]\s+/.test(line));
  const source = (bullets.length ? bullets : lines)
    .map(plainNote)
    .filter((line) => line && !/^StudioForge AI\s+v?\d/i.test(line));

  return [...new Set(source)].slice(0, 6).map((line) => {
    const sentences = line.replace(/[.]+$/, "").split(/(?<=[.!?])\s+/);
    let title = (sentences[0] ?? line).replace(/[.]+$/, "");
    let body = sentences.slice(1).join(" ");
    if (title.length > 84) {
      const cut = title.lastIndexOf(" ", 80);
      if (cut > 24) {
        body = `${title.slice(cut).trim()} ${body}`.trim();
        title = title.slice(0, cut).trim();
      }
    }
    return {
      title: title || "Release improvement",
      body,
    };
  });
}

function ReleaseNotes({ items }: { items: ReleaseNote[] }) {
  return (
    <ol className="release-notes" aria-label="What changed in this release">
      {items.map((item, index) => (
        <li className="release-note" key={`${item.title}-${index}`}>
          <span className="release-note-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
          <div className="release-note-copy">
            <h3>{item.title}</h3>
            {item.body && <p>{item.body}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Release notes and updater activity in one visual update center. */
export function UpdateLogDialog({ open, onClose, status, busy, onCheck, onInstall, initialTab = "changelog" }: Props) {
  const [lines, setLines] = useState<string[]>([]);
  const [logPath, setLogPath] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tab, setTab] = useState<UpdateLogTab>(initialTab);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const phase = status?.phase;

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    void sf.updates.log()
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
    if (open) {
      setTab(initialTab);
      setCopied(false);
    }
  }, [open, initialTab]);

  if (!open) return null;

  const requestedVersion = status?.availableVersion ?? status?.version ?? "";
  const bundled = bundledRelease(requestedVersion);
  const remoteNotes = status?.releaseNotes?.trim() ?? "";
  const notes = remoteNotes || bundled?.notes || "";
  const version = requestedVersion || bundled?.version || "";
  const intro = bundled && version === bundled.version ? bundled : null;
  const percent = Math.max(0, Math.min(100, status?.percent ?? 0));
  const activity = lines.join("\n");
  const items = releaseNotes(notes);
  const released = formatDate(status?.releaseDate ?? (remoteNotes ? null : bundled?.date ?? null));
  const failed = status?.phase === "error";
  const title = tab === "changelog" ? "What's new" : "Update status";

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
      // Clipboard access is a convenience; every section remains usable without it.
    }
  };

  return createPortal(
    <div className="update-center-backdrop" onClick={() => closeRef.current()}>
      <section
        className="update-center-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-center-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="update-center-head">
          <div className="update-center-identity">
            <div className="update-center-mark" aria-hidden="true"><img src={studioforgeMark} alt="" /></div>
            <div className="grow-min">
              <p className="update-eyebrow">StudioForge AI · Update center</p>
              <h2 id="update-center-title">{title}</h2>
              <p className="update-center-version">
                StudioForge AI {version}{released ? ` · ${released}` : ""}
              </p>
            </div>
          </div>
          <div className="update-center-head-actions">
            {status && <span className={`chip ${failed ? "warn" : ""}`}>{updatePhaseLabel(status)}</span>}
            <button type="button" className="icon-btn" onClick={() => closeRef.current()} aria-label="Close update center">×</button>
          </div>
        </header>

        <div className={`update-center-panel update-center-panel-${tab}`}>
          {status && (
            <div className={failed ? "update-center-status error-text" : "update-center-status"} role="status">
              <span className="update-status-dot" />
              <span>{status.message}</span>
              {status.phase === "downloading" && status.total > 0 && (
                <span className="update-status-transfer">{formatBytes(status.transferred)} / {formatBytes(status.total)}</span>
              )}
            </div>
          )}

          {tab === "changelog" && intro && (
            <div className="release-spotlight" style={{ backgroundImage: `url(${releaseSpotlight})` }}>
              <span className="release-spotlight-veil" aria-hidden="true" />
              <div className="release-spotlight-copy">
                <p className="release-spotlight-eyebrow">Release spotlight · {formatDate(intro.date)}</p>
                <h3>{intro.headline}</h3>
                <p>{intro.summary}</p>
                <div className="release-spotlight-tags">
                  {intro.tags.map((tag) => <span key={tag}>{tag}</span>)}
                </div>
              </div>
              <span className="release-spotlight-version">v{intro.version}</span>
            </div>
          )}

          {tab === "changelog" && items.length > 0 && <ReleaseNotes items={items} />}

          {tab === "changelog" && !intro && items.length === 0 && (
            <div className="update-empty-changelog">
              <div className="update-empty-art"><img src={forgeBrand} alt="" /></div>
              <p className="update-eyebrow">Release notes</p>
              <h3>No changelog in this build</h3>
              <p className="muted">
                This release did not include release notes. The updater activity is still available under Status.
              </p>
              <button type="button" className="btn" onClick={() => setTab("status")}>View update status</button>
            </div>
          )}

          {tab === "status" && (
            <div className="update-status-panel">
              <div className="update-status-heading">
                <div className="update-status-identity">
                  <div
                    className="update-status-ring"
                    style={{ background: `conic-gradient(#7f9dff ${percent}%, rgba(106, 122, 168, 0.18) 0)` }}
                    aria-hidden="true"
                  >
                    <span>{percent}%</span>
                  </div>
                  <div>
                    <p className="update-eyebrow">Current status</p>
                    <h3>{status ? updatePhaseLabel(status) : "Unknown"}</h3>
                  </div>
                </div>
                <div className="update-status-actions">
                  {status?.canCheck && onCheck && (
                    <button type="button" className="btn small-btn" onClick={() => void onCheck()} disabled={busy}>
                      {busy ? "Checking…" : "Check now"}
                    </button>
                  )}
                  {status?.phase === "ready" && onInstall && (
                    <button type="button" className="btn primary small-btn" onClick={() => void onInstall()} disabled={busy}>
                      {busy ? "Restarting…" : "Restart to update"}
                    </button>
                  )}
                </div>
              </div>
              <div className="update-status-facts">
                <div><span>Installed</span><strong>StudioForge AI {status?.version ?? "—"}</strong></div>
                <div><span>Available</span><strong>{status?.availableVersion ? `StudioForge AI ${status.availableVersion}` : "None"}</strong></div>
                <div><span>Transfer</span><strong>{status && status.total > 0 ? `${formatBytes(status.transferred)} / ${formatBytes(status.total)}` : "—"}</strong></div>
              </div>
              <div className="update-status-log-head">
                <span>Recent activity</span>
                <button type="button" className="btn ghost small-btn" onClick={() => void copy()} disabled={!activity && !notes}>
                  {copied ? "Copied" : "Copy log"}
                </button>
              </div>
              {loading ? (
                <p className="muted small">Reading the update log…</p>
              ) : activity ? (
                <pre className="update-status-lines">{activity}</pre>
              ) : (
                <p className="muted small">No update activity has been recorded on this PC yet.</p>
              )}
              {logPath && <div className="update-log-path muted small">Log file: {logPath}</div>}
            </div>
          )}
        </div>

        <nav className="update-center-tabs" role="tablist" aria-label="Update center sections">
          <button type="button" role="tab" aria-selected={tab === "changelog"} className={tab === "changelog" ? "on" : ""} onClick={() => setTab("changelog")}>
            <Icon name="sparkles" size={15} /> Changelog
          </button>
          <button type="button" role="tab" aria-selected={tab === "status"} className={tab === "status" ? "on" : ""} onClick={() => setTab("status")}>
            <Icon name="activity" size={15} /> Status
          </button>
        </nav>
      </section>
    </div>,
    document.body,
  );
}
