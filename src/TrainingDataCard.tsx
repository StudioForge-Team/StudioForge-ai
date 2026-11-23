import { useEffect, useState } from "react";
import { Icon } from "./icons";

type ImportStatus = {
  folder: string;
  cache: string;
  scenes: number;
  waiting: number;
  running: boolean;
  lastImport: { file: string; added: number; dropped?: number; scenes: number; at: string } | null;
  lastRefreshAt?: number;
  nextRefreshAt?: number;
  message: string;
};

const sf = window.sf;

function when(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "never";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

/** Settings → Training data: scene packs dropped in the app's data folder are merged without a dialog. */
export function TrainingDataCard() {
  const [status, setStatus] = useState<ImportStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    try {
      setStatus(await sf.training.status());
    } catch {
      setStatus(null);
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 4_000);
    const off = sf.training.onImported((next) => {
      setStatus(next);
      setMessage({ ok: true, text: next.message || "Training data imported." });
    });
    return () => {
      window.clearInterval(timer);
      off();
    };
  }, []);

  const run = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await sf.training.import();
      setStatus(next);
      setMessage({ ok: !next.message.startsWith("could not"), text: next.message || "Nothing waiting." });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="localai-card" aria-labelledby="training-data-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">DA</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="training-data-title" className="localai-title">Training data</h3>
            <span className={`chip ${status?.running ? "free" : ""}`}>
              {status?.running ? "Importing" : status?.waiting ? `${status.waiting} waiting` : "Auto-import"}
            </span>
          </div>
          <p className="localai-sub">
            StudioForge grows the 3D library by itself: it downloads a fresh captioned batch and keeps every
            object the library does not already have. Nothing is dropped, so the library has no size limit.
            Old packs are deleted after a successful merge. Each item keeps its description, a reference
            image and four rendered angles. You can still drop a scene pack (<code>.npz</code> with
            <code>occ</code>, <code>col</code> and <code>texts</code>) into the training data folder.
          </p>
        </div>
      </div>

      <div className="localai-meta muted small">
        {status?.scenes ? `${status.scenes.toLocaleString()} scenes in the corpus` : "Corpus size appears after the first import"}
        {status?.lastImport
          ? ` · last: ${status.lastImport.file} (+${status.lastImport.added.toLocaleString()}${status.lastImport.dropped ? `, -${status.lastImport.dropped.toLocaleString()} old` : ""}) ${when(status.lastImport.at)}`
          : " · waiting for the first fresh batch"}
      </div>

      <div className="localai-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        <button type="button" className="btn" disabled={busy || status?.running === true} onClick={() => void run()}>
          <Icon name={busy || status?.running ? "loader" : "refresh"} size={14} />{busy || status?.running ? "Importing…" : "Check for data now"}
        </button>
        <button type="button" className="btn ghost" onClick={() => void sf.training.reveal()}>
          <Icon name="folder" size={14} />Open data folder
        </button>
      </div>
      {status?.message && <p className="localai-sub">{status.message}</p>}
      {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}
    </section>
  );
}
