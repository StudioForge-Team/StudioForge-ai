import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UpdateStatus } from "../electron/updateState";
import { updatePhaseLabel } from "../electron/updateState";
import { Icon } from "./icons";
import changelogCards from "./assets/update/changelog-cards.jpg";
import downloadFlow from "./assets/update/download-flow-blue.jpg";
import forgeBrand from "./assets/update/forge-brand.jpg";
import forgeGeometry from "./assets/update/forge-geometry.jpg";
import studioforgeMark from "./assets/update/studioforge-mark.png";

const sf = window.sf;

export type UpdateLogTab = "changelog" | "support" | "status";

type Props = {
  open: boolean;
  onClose: () => void;
  status: UpdateStatus | null;
  busy?: boolean;
  onCheck?: () => void | Promise<void>;
  onInstall?: () => void | Promise<void>;
  initialTab?: UpdateLogTab;
};

type ChangelogItem = {
  title: string;
  body: string;
  image: string;
  kicker: string;
};

const VISUALS = [
  { image: changelogCards, kicker: "Release notes", match: /changelog|release|notes|history|log|activity|version/i },
  { image: downloadFlow, kicker: "Delivery", match: /download|update|install|progress|speed|feed|retry/i },
  { image: forgeGeometry, kicker: "Creation", match: /model|3d|mesh|texture|material|geometry|render|craft|generator/i },
  { image: forgeBrand, kicker: "StudioForge", match: /performance|memory|cache|optimi|fast|quick|stable|improve/i },
];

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

/**
 * Turn update-feed notes into visual cards. Feeds are inconsistent about bullets, headings and
 * paragraph breaks; keep the first line of every change and move the rest into the card body.
 */
function changelogItems(notes: string): ChangelogItem[] {
  const lines = notes.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const bullets = lines.filter((line) => /^[•*-]\s+/.test(line));
  const source = (bullets.length ? bullets : lines)
    .map((line) => line.replace(/^[•*-]\s+/, "").replace(/\s+/g, " ").trim())
    .filter((line) => line && !/^StudioForge AI\s+v?\d/i.test(line));

  const usedImages = new Set<string>();
  return [...new Set(source)].slice(0, 6).map((line, index) => {
    const sentences = line.replace(/[.]+$/, "").split(/(?<=[.!?])\s+/);
    let title = sentences[0] ?? line;
    let body = sentences.slice(1).join(" ");
    if (title.length > 64) {
      const cut = title.lastIndexOf(" ", 60);
      if (cut > 24) {
        body = `${title.slice(cut).trim()} ${body}`.trim();
        title = title.slice(0, cut).trim();
      }
    }
    let visual = VISUALS.find((entry) => entry.match.test(line)) ?? VISUALS[index % VISUALS.length];
    // Keep the thumbnail strip visually varied even when several notes mention the same topic.
    if (usedImages.has(visual.image)) {
      for (let step = 1; step <= VISUALS.length; step += 1) {
        const candidate = VISUALS[(VISUALS.indexOf(visual) + step) % VISUALS.length];
        if (!usedImages.has(candidate.image)) {
          visual = candidate;
          break;
        }
      }
    }
    usedImages.add(visual.image);
    return {
      title: title || "Update improvement",
      body,
      image: visual.image,
      kicker: visual.kicker,
    };
  });
}

function ChangelogView({ items, onShowStatus }: { items: ChangelogItem[]; onShowStatus: () => void }) {
  const [selected, setSelected] = useState(0);
  const current = items[Math.min(selected, Math.max(0, items.length - 1))];

  useEffect(() => {
    setSelected(0);
  }, [items.length, items[0]?.title]);

  if (!current) {
    return (
      <div className="update-empty-changelog">
        <div className="update-empty-art"><img src={forgeBrand} alt="" /></div>
        <p className="update-eyebrow">Release notes</p>
        <h3>No changelog in this build</h3>
        <p className="muted">
          This release did not include release notes. The updater activity is still available under Status.
        </p>
        <button type="button" className="btn" onClick={onShowStatus}>View update status</button>
      </div>
    );
  }

  const go = (direction: number) => {
    setSelected((value) => (value + direction + items.length) % items.length);
  };

  return (
    <div
      className="changelog"
      role="region"
      aria-roledescription="carousel"
      aria-label="Release highlights"
      tabIndex={0}
      onKeyDown={(event) => {
        if (items.length < 2) return;
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          go(-1);
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          go(1);
        }
      }}
    >
      <div
        className="changelog-hero"
        style={{ backgroundImage: `linear-gradient(90deg, rgba(6, 7, 12, 0.94) 4%, rgba(6, 7, 12, 0.3) 72%, rgba(6, 7, 12, 0.08)), url(${current.image})` }}
      >
        <div className="changelog-hero-copy">
          <span className="changelog-kicker">{current.kicker}</span>
          <h3>{current.title}</h3>
          {current.body && <p>{current.body}</p>}
        </div>
        {items.length > 1 && (
          <>
            <button type="button" className="changelog-arrow changelog-arrow-left" onClick={() => go(-1)} aria-label="Previous release note">‹</button>
            <button type="button" className="changelog-arrow changelog-arrow-right" onClick={() => go(1)} aria-label="Next release note">›</button>
          </>
        )}
        <span className="changelog-count">{String(selected + 1).padStart(2, "0")} <i>/ {String(items.length).padStart(2, "0")}</i></span>
      </div>

      <div className="changelog-thumbs" role="tablist" aria-label="Choose a release note">
        {items.map((item, index) => (
          <button
            key={`${item.title}-${index}`}
            type="button"
            role="tab"
            aria-selected={index === selected}
            className={`changelog-thumb ${index === selected ? "on" : ""}`}
            style={{ backgroundImage: `url(${item.image})` }}
            onClick={() => setSelected(index)}
            title={item.title}
          >
            <span>{String(index + 1).padStart(2, "0")}</span>
          </button>
        ))}
      </div>

      <div className="changelog-foot">
        <span>{items.length > 1 ? "Use ← → or the tiles to browse" : "Highlight from this release"}</span>
        <div className="changelog-dots" aria-hidden="true">
          {items.map((item, index) => <span key={item.title} className={index === selected ? "on" : ""} />)}
        </div>
      </div>
    </div>
  );
}

/** Release notes, support actions and updater activity in one visual update center. */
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

  const version = status?.availableVersion ?? status?.version ?? "";
  const notes = status?.releaseNotes?.trim() ?? "";
  const activity = lines.join("\n");
  const items = changelogItems(notes);
  const released = formatDate(status?.releaseDate ?? null);
  const failed = status?.phase === "error";
  const title = tab === "changelog" ? "What's new" : tab === "support" ? "Update support" : "Update status";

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

          {tab === "changelog" && <ChangelogView items={items} onShowStatus={() => setTab("status")} />}

          {tab === "support" && (
            <div className="update-support">
              <div className="update-support-intro">
                <div className="update-support-icon"><Icon name="sparkles" size={22} /></div>
                <div>
                  <h3>Need a hand with this update?</h3>
                  <p className="muted">Copy the report for support, check the feed again, or restart when the update is ready.</p>
                </div>
              </div>
              <div className="update-support-grid">
                <button type="button" className="update-support-card" onClick={() => void copy()}>
                  <span className="update-support-card-icon"><Icon name="paperclip" size={17} /></span>
                  <strong>{copied ? "Copied to clipboard" : "Copy update report"}</strong>
                  <span>Version, release notes, and recent updater activity.</span>
                </button>
                {status?.canCheck && onCheck && (
                  <button type="button" className="update-support-card" onClick={() => void onCheck()} disabled={busy}>
                    <span className="update-support-card-icon"><Icon name="loader" size={17} /></span>
                    <strong>{busy ? "Checking…" : "Check for updates"}</strong>
                    <span>Ask the configured update feed for a newer build.</span>
                  </button>
                )}
                {status?.canInstall && onInstall && (
                  <button type="button" className="update-support-card update-support-card-primary" onClick={() => void onInstall()} disabled={busy}>
                    <span className="update-support-card-icon"><Icon name="arrow-up" size={17} /></span>
                    <strong>{busy ? "Restarting…" : "Restart to update"}</strong>
                    <span>Close StudioForge AI and finish installing the downloaded build.</span>
                  </button>
                )}
              </div>
              <div className="update-support-tips">
                <div><span>01</span><strong>Stay open</strong><p>Downloads continue in the background while you keep working.</p></div>
                <div><span>02</span><strong>Restart when ready</strong><p>Save your work first; the installer finishes after the app closes.</p></div>
                <div><span>03</span><strong>Still stuck?</strong><p>Copy the report above, then check the feed again from Support.</p></div>
              </div>
              <div className="update-support-note">
                <span>Update log</span>
                <code>{logPath || "No local update log yet."}</code>
              </div>
            </div>
          )}

          {tab === "status" && (
            <div className="update-status-panel">
              <div className="update-status-heading">
                <div>
                  <p className="update-eyebrow">Current status</p>
                  <h3>{status ? updatePhaseLabel(status) : "Unknown"}</h3>
                </div>
                {status?.phase === "ready" && onInstall && (
                  <button type="button" className="btn primary small-btn" onClick={() => void onInstall()} disabled={busy}>
                    {busy ? "Restarting…" : "Restart to update"}
                  </button>
                )}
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
          <button type="button" role="tab" aria-selected={tab === "support"} className={tab === "support" ? "on" : ""} onClick={() => setTab("support")}>
            <Icon name="settings" size={15} /> Support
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
