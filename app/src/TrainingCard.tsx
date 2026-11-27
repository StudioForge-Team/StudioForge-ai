/**
 * In-app training card, shown on the Models screen.
 *
 * Other users should not need a terminal to benefit from the app's own model: it ships trained,
 * and this card shows what is installed, what it scores, and lets anyone retrain it on their own
 * machine. Training runs in a worker in the main process, so the window stays usable.
 */
import { useEffect, useState } from "react";
import { Icon } from "./icons";

type Status = {
  running: boolean;
  profile: { cores: number; ramGb: number; batch: number; label: string; note: string };
  weights: { file: string; iou: number; epochs: number } | null;
  output: string;
  texture: {
    trained: boolean;
    bundled: boolean;
    file: string;
    version: number;
    metrics: { trainMae: number; heldOutMae: number; baselineMae: number; unseenPromptMae?: number };
    samples: number;
    trainedAt: string;
  };
  textureOutput: string;
};

type Progress = {
  type: string;
  iou?: number;
  worst?: number;
  epoch?: number;
  loss?: number;
  note?: string;
  line?: string;
  made?: number;
  total?: number;
  step?: number;
  batches?: number;
  seconds?: number;
  message?: string;
  stage?: string;
  trainMae?: number;
  heldMae?: number;
  version?: number;
};

export function TrainingCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [samples, setSamples] = useState<{ made: number; total: number } | null>(null);
  const [totalEpochs, setTotalEpochs] = useState(16);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [phase, setPhase] = useState<"shape" | "texture" | "">("");
  const [log, setLog] = useState<string[]>([]);

  const refresh = () => {
    void window.sf.train.status().then((next) => setStatus(next as Status));
  };

  useEffect(() => {
    refresh();
    const off = window.sf.train.onProgress((event) => {
      const update = event as Progress;
      setProgress(update);
      if (update.type === "done") {
        setRunning(false);
        setPhase("");
        refresh();
      }
      if (update.type === "texture") {
        setPhase("texture");
        setLog((lines) => [update.message ?? "Training the texture AI…", ...lines].slice(0, 6));
      }
      if (update.type === "texture-epoch" && update.line) {
        setLog((lines) => [`texture ${update.line}`, ...lines].slice(0, 6));
      }
      if (update.type === "texture-done") {
        const held = typeof update.heldMae === "number" ? update.heldMae.toFixed(4) : "—";
        setLog((lines) => [`Texture AI updated: held-out MAE ${held}`, ...lines].slice(0, 6));
        refresh();
      }
      if (update.type === "texture-error") {
        setLog((lines) => [`Texture AI error: ${update.message ?? "training failed"}`, ...lines].slice(0, 6));
      }
      if (update.type === "error") {
        setRunning(false);
        setPhase("");
        setLog((lines) => [`error: ${update.message ?? "training failed"}`, ...lines].slice(0, 6));
      }
      if (update.type === "data" && update.total) setSamples({ made: update.made ?? 0, total: update.total });
      if (update.type === "epoch" && update.line) setLog((lines) => [update.line ?? "", ...lines].slice(0, 6));
    });
    return () => { off(); };
  }, []);

  const start = async () => {
    setLog([]);
    setRunning(true);
    setSamples(null);
    setProgress(null);
    setPhase("shape");
    const result = await window.sf.train.start(2000, 16);
    if (result.epochs) setTotalEpochs(result.epochs);
    if (!result.ok) {
      setRunning(false);
      setLog([result.message ?? "could not start training"]);
    }
  };

  const stop = async () => {
    await window.sf.train.cancel();
    setRunning(false);
  };

  // Epochs completed over epochs requested. Per-batch events are used for the log, but the bar
  // only depends on epoch events, which always reach the renderer.
  const percent = running && progress?.epoch
    ? Math.min(99, (progress.epoch / Math.max(1, totalEpochs)) * 100)
    : progress?.type === "done" ? 100 : null;

  return (
    <section className="training-card">
      <header>
        <div>
          <h2>StudioForge model</h2>
          <p className="muted">
            {status?.weights
              ? `Trained on this machine family: ${Math.round(status.weights.iou * 100)}% held-out IoU · ${status.weights.epochs} epochs.`
              : "No trained weights installed — builds fall back to the prompt plan."}
            {status?.texture
              ? ` Texture AI: ${status.texture.trained
                ? `checkpoint v${status.texture.version}, held-out MAE ${status.texture.metrics.heldOutMae.toFixed(4)}${status.texture.metrics.unseenPromptMae ? `, unseen-prompt MAE ${status.texture.metrics.unseenPromptMae.toFixed(4)}` : ""}`
                : "bundled model"}.`
              : ""}
          </p>
        </div>
        <div className="training-actions">
          {running ? (
            <button type="button" onClick={() => void stop()}><Icon name="stop" size={13} />Stop</button>
          ) : (
            <button type="button" onClick={() => void start()}><Icon name="play" size={13} />Train shape + texture</button>
          )}
        </div>
      </header>

      <p className="muted small">
        {status ? `${status.profile.note} · ${status.profile.label}` : "detecting hardware…"}
        {samples ? ` · samples ${samples.made}/${samples.total}` : ""}
        {progress?.type === "epoch" && progress.iou !== undefined ? ` · held-out ${(progress.iou * 100).toFixed(1)}%` : ""}
        {phase === "texture" ? " · training texture AI…" : ""}
      </p>

      {percent !== null && (
        <div className="training-bar"><span style={{ width: `${percent}%` }} /></div>
      )}

      {log.length > 0 && (
        <ul className="training-log">
          {log.map((line, index) => <li key={index}>{line}</li>)}
        </ul>
      )}
    </section>
  );
}
