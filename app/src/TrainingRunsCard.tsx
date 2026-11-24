import { useEffect, useState } from "react";
import { Icon } from "./icons";

type Run = {
  id: string;
  kind: "local" | "shared";
  label: string;
  displayName: string;
  provider: string;
  gpu: string;
  steps: number;
  smooth: number | null;
  block: number | null;
  scenes: number;
  rate: number;
  batch: number;
  samplesPerSec: number;
  updated: string;
  modelPath: string;
  modelMB: number;
  stale: boolean;
};

const sf = window.sf;
const ANONYMOUS = "Anonymous";

const speed = (value: number): string =>
  Number.isFinite(value) && value > 0 ? Math.round(value).toLocaleString() : "—";

/** Settings → Training runs: importable models from this PC and shared runs. */
export function TrainingRunsCard({ onChanged }: { onChanged?: () => void }) {
  const [runs, setRuns] = useState<Run[]>([]);
  const [savedName, setSavedName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    try {
      const [nextRuns, prefs] = await Promise.all([
        sf.runs.list(),
        sf.settings.get() as Promise<{ displayName?: string }>,
      ]);
      setRuns(nextRuns);
      setSavedName(typeof prefs.displayName === "string" ? prefs.displayName : "");
    } catch {
      setRuns([]);
    }
  };

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, []);

  const nameOf = (run: Run) => run.displayName || (run.kind === "local" ? savedName : "") || ANONYMOUS;

  const importRun = async (run: Run) => {
    setBusy(run.id);
    setMessage(null);
    try {
      const result = await sf.trained.importPath(run.modelPath);
      if (result.ok) {
        setMessage({ ok: true, text: `Imported the model from ${nameOf(run)}.` });
        onChanged?.();
      } else {
        setMessage({ ok: false, text: result.message ?? "That run's model file could not be imported." });
      }
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="localai-card" aria-labelledby="training-runs-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">GPU</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="training-runs-title" className="localai-title">Training runs</h3>
            <span className="chip">{runs.length}</span>
          </div>
          <p className="localai-sub">
            This PC's trainer, plus shared runs found in Downloads. Names stay Anonymous until you sign in and set a profile in Account.
          </p>
        </div>
      </div>

      <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
        {runs.map((run) => (
          <div
            key={run.id}
            style={{
              display: "grid",
              gridTemplateColumns: "minmax(0,1fr) auto auto",
              gap: 10,
              alignItems: "center",
              border: "1px solid var(--theme-line-soft)",
              borderRadius: 10,
              padding: "9px 11px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0, fontWeight: 600 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 4,
                  flexShrink: 0,
                  background: run.stale ? "var(--muted)" : "var(--ok)",
                }}
              />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{nameOf(run)}</span>
              {run.kind === "local" && <span className="chip">you</span>}
            </div>
            <span style={{ fontSize: 12.5, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
              {speed(run.samplesPerSec)}
              <span className="muted small"> scenes/s</span>
            </span>
            <button
              type="button"
              className="btn"
              disabled={busy === run.id || run.modelMB === 0}
              onClick={() => void importRun(run)}
            >
              <Icon name={busy === run.id ? "loader" : "download"} size={13} />{busy === run.id ? "Importing…" : "Import"}
            </button>
          </div>
        ))}
        {!runs.length && <p className="localai-sub">No runs found yet.</p>}
      </div>

      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button type="button" className="btn" onClick={() => void refresh()}><Icon name="refresh" size={14} />Refresh</button>
        <button type="button" className="btn" onClick={() => void sf.trained.reveal()}><Icon name="folder" size={14} />Show installed model</button>
      </div>
      {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}
    </section>
  );
}
