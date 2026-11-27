import { useEffect, useState } from "react";
import { Icon } from "./icons";

type ModelStatus = {
  installed: boolean;
  source: string;
  summary: string;
  steps: number;
  loss: number;
  trainedAt: string;
  trainerRunning: boolean;
  trainerExportPath: string;
  trainerExportAt: string;
  trainerSteps: number;
  trainerLoss: number;
  blockLoss: number;
  styles: string[];
  loadError: string;
};

const sf = window.sf;

function when(iso: string): string {
  if (!iso) return "never";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "never";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/** Settings → Trained 3D model: import the trainer's export, or drop one from another PC. */
export function ModelImportCard({ onChange, onChanged }: { onChange?: () => void; onChanged?: () => void }) {
  const [status, setStatus] = useState<ModelStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    try {
      setStatus(await sf.trained.status());
    } catch {
      setStatus(null);
    }
  };

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, []);

  const run = async (action: "import" | "remove") => {
    setBusy(true);
    setMessage(null);
    try {
      const result = action === "import" ? await sf.trained.import() : await sf.trained.remove();
      if ("status" in result && result.status) setStatus(result.status);
      if (action === "import") {
        const failure = "message" in result && typeof result.message === "string" ? result.message : "That file could not be imported.";
        setMessage(result.ok ? { ok: true, text: "Model installed. The generator uses it from now on." } : { ok: false, text: failure });
        if (result.ok) { onChange?.(); onChanged?.(); }
      } else {
        setMessage({ ok: true, text: "Removed. Import a model to build again." });
        onChange?.();
        onChanged?.();
      }
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const pending = Boolean(status?.trainerExportAt) && status?.trainerExportAt !== status?.trainedAt;
  const sourceLabel = status?.source?.startsWith("trainer export")
    ? "trained on this PC"
    : status?.source?.startsWith("auto-import") || status?.source?.includes("StudioForge contribution")
      ? "trained on this PC"
      : "bundled trainer";
  return (
    <section className="localai-card" aria-labelledby="own-model-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">AI</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="own-model-title" className="localai-title">Trained 3D model</h3>
            <span className={`chip ${status?.installed ? "free" : ""}`}>{status?.installed ? "Installed" : "Bundled model"}</span>
          </div>
          <p className="localai-sub">
            {status?.installed
              ? `${status.summary}${status.steps ? ` · ${status.steps.toLocaleString()} steps` : ""} · ${sourceLabel}. Styles: ${status.styles.includes("smooth") ? "Smooth" : ""}${status.styles.includes("block") ? `${status.styles.includes("smooth") ? " + " : ""}Brick` : ""}. The generator uses these weights for every build. Training data stays on this PC; a configured publisher can share improved models.`
              : "No trained model is installed, so the generator cannot build. Import a model export below."}
          </p>
        </div>
      </div>

      {status?.loadError && (
        <p className="localai-sub" role="alert" style={{ color: "#f0b34a" }}>
          {status.loadError}
        </p>
      )}
      <div className="localai-meta muted small">
        Trainer: {status?.trainerRunning ? "running now" : "not running"}
        {status?.trainerSteps ? ` · ${status.trainerSteps.toLocaleString()} steps · loss ${status.trainerLoss.toFixed(3)} · brick ${status.blockLoss ? status.blockLoss.toFixed(3) : "—"}` : ""}
        {status?.trainerExportAt ? ` · last export ${when(status.trainerExportAt)}` : " · no export yet"}
      </div>
      <p className="localai-sub">
        The app installs the newest of: the model bundled with this build, the trainer's export, contribution output,
        and any <code>own-model.json</code> dropped in the imports folder. Both folders live in the app's private storage
        and are watched live — no restart. New training data merged from the training data folder feeds the next pass,
        so everyone's install starts current.
      </p>
      {pending && (
        <p className="localai-sub">
          A newer export is waiting at <code>{status?.trainerExportPath}</code>.
        </p>
      )}

      <div className="localai-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void run("import")}>
          <Icon name={busy ? "loader" : "upload"} size={14} />{busy ? "Working…" : "Import model file"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void sf.trained.revealImports()}>
          <Icon name="folder" size={14} />Open imports folder
        </button>
        {status?.installed && (
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => void sf.trained.reveal()}>
              <Icon name="file" size={14} />Show file
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void run("remove")}>
              <Icon name="trash" size={14} />Remove
            </button>
          </>
        )}
      </div>
      {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}
    </section>
  );
}
