import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { RELEASE_LOG } from "./releaseLog";
import releaseSpotlight from "./assets/update/release-spotlight.webp";
import studioforgeMark from "./assets/studioforge-icon.png";

type Props = {
  open: boolean;
  onClose: () => void;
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
 * Turn the frozen release notes into highlights. The first sentence becomes the title and the
 * rest becomes the body, so the page stays readable without editing the release copy.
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
    <ol className="release-notes" aria-label="Highlights of this release">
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

/** The release page and its archive. This view is deliberately independent of updater activity. */
export function UpdateLogDialog({ open, onClose }: Props) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setHistoryOpen(false);
    setSelectedIndex(0);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!open) return null;

  const selected = RELEASE_LOG[selectedIndex] ?? RELEASE_LOG[0];
  if (!selected) return null;
  const items = releaseNotes(selected.notes);
  const released = formatDate(selected.date);
  const title = historyOpen ? "Release history" : "Release";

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
              <p className="update-eyebrow">StudioForge AI · Release</p>
              <h2 id="update-center-title">{title}</h2>
              <p className="update-center-version">
                {selected.label}{released ? ` · ${released}` : ""}
              </p>
            </div>
          </div>
          <div className="update-center-head-actions">
            <button
              type="button"
              className="update-center-history"
              onClick={() => setHistoryOpen((value) => !value)}
              aria-expanded={historyOpen}
            >
              <Icon name={historyOpen ? "arrow-left" : "clock"} size={14} />
              {historyOpen ? "Back to release" : "Release history"}
            </button>
            <button type="button" className="icon-btn" onClick={() => closeRef.current()} aria-label="Close release log">×</button>
          </div>
        </header>

        <div className="update-center-panel">
          {historyOpen ? (
            <section className="release-history" aria-labelledby="release-history-title">
              <div className="release-history-head">
                <p className="update-eyebrow">Archive</p>
                <h3 id="release-history-title">All releases</h3>
                <p className="muted small">Pick a release to read its notes again.</p>
              </div>
              <div className="release-history-list">
                {RELEASE_LOG.map((entry, index) => (
                  <button
                    key={`${entry.label}-${index}`}
                    type="button"
                    className={`release-history-row ${index === selectedIndex ? "current" : ""}`}
                    aria-current={index === selectedIndex ? "true" : undefined}
                    onClick={() => {
                      setSelectedIndex(index);
                      setHistoryOpen(false);
                    }}
                  >
                    <span className="release-history-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                    <span className="release-history-copy">
                      <strong>{entry.label}</strong>
                      <small>{entry.headline}</small>
                    </span>
                    <span className="release-history-date">{formatDate(entry.date)}</span>
                    <Icon name="chevron-right" size={15} />
                  </button>
                ))}
              </div>
              {RELEASE_LOG.length <= 1 && (
                <p className="release-history-empty muted small">
                  This is the first release. Older releases will appear here after the next update.
                </p>
              )}
            </section>
          ) : (
            <>
              <div className="release-spotlight" style={{ backgroundImage: `url(${releaseSpotlight})` }}>
                <span className="release-spotlight-veil" aria-hidden="true" />
                <div className="release-spotlight-copy">
                  <p className="release-spotlight-eyebrow">Release · {released}</p>
                  <h3>{selected.headline}</h3>
                  <p>{selected.summary}</p>
                  <div className="release-spotlight-tags">
                    {selected.tags.map((tag) => <span key={tag}>{tag}</span>)}
                  </div>
                </div>
                <span className="release-spotlight-version">{selected.label}</span>
              </div>

              <div className="release-highlights-head">
                <p className="update-eyebrow">App highlights</p>
                <h3>What this release brings</h3>
              </div>
              {items.length > 0 && <ReleaseNotes items={items} />}
            </>
          )}
        </div>
      </section>
    </div>,
    document.body,
  );
}
