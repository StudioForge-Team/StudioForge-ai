import { useEffect, useState } from "react";
import type { ContributionStatus } from "../electron/contribute";
import type { TrainingDataStatus } from "../electron/trainingData";
import { TrainingChart } from "./TrainingChart";
import { LeaderboardCard } from "./LeaderboardCard";
import { PromptTrainingCard } from "./PromptTrainingCard";
import { TrainingNameCard } from "./TrainingNameCard";

const sf = window.sf;

type Message = { ok: boolean; text: string } | null;

function secondsUntil(at: number, now: number): number {
  return at > now ? Math.max(1, Math.ceil((at - now) / 1_000)) : 0;
}

function statusLabel(status: ContributionStatus): string {
  if (!status.enabled) return "Off";
  if (status.running) return "Training";
  if (status.state === "starting") return "Starting";
  if (status.state === "background") return "Finishing pass";
  if (status.state === "blocked") return "Waiting for lock";
  if (status.state === "paused") return "Paused";
  return "Waiting";
}

function statusText(status: ContributionStatus, now: number): string {
  if (!status.enabled) {
    return "Training is off. Turn it on to start a pass; passes repeat while StudioForge stays open.";
  }
  const next = secondsUntil(status.nextRunAt, now);
  if (status.running) {
    if (status.target > 0) {
      return `Pass in progress: ${status.steps.toLocaleString()} of ${status.target.toLocaleString()} steps.`;
    }
    return status.message || "Preparing the training corpus…";
  }
  if (status.state === "background") {
    return status.message || "A pass started before StudioForge closed is still training in the background.";
  }
  if (status.state === "blocked") {
    return next > 0
      ? `Another StudioForge window is already training. This window checks again in ${next}s.`
      : "Another StudioForge window is already training. This window is not starting a second trainer.";
  }
  if (status.state === "starting") return "Starting the first pass…";
  if (status.state === "paused") {
    return next > 0 ? `Pass paused. The next pass starts in ${next}s.` : "Pass paused. The next pass starts shortly.";
  }
  if (status.lastPassAt > 0) {
    const result = status.lastExitCode === 0 ? "finished" : `stopped (exit ${status.lastExitCode ?? "?"})`;
    return next > 0
      ? `Last pass ${result}. The next one starts in ${next}s.`
      : `Last pass ${result}. Waiting for the next pass.`;
  }
  return next > 0 ? `Training is on. The first pass starts in ${next}s.` : status.message || "Training is on. Waiting for the next pass.";
}

function when(iso: string): string {
  if (!iso) return "never";
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return "never";
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return `${Math.round(diff / 86_400_000)} d ago`;
}

/** One live view of the automatic trainer: switch, budget, loss curve and corpus status. */
export function TrainingMonitor() {
  const [status, setStatus] = useState<ContributionStatus | null>(null);
  const [data, setData] = useState<TrainingDataStatus | null>(null);
  const [busy, setBusy] = useState<"settings" | "data" | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const refreshStatus = async () => {
    try {
      setStatus(await sf.contribute.status());
      setError("");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  const refreshData = async () => {
    try {
      setData(await sf.training.status());
    } catch {
      // A transient training-data read must not hide the live trainer state.
    }
  };

  useEffect(() => {
    void refreshStatus();
    void refreshData();
    const statuses = window.setInterval(() => void refreshStatus(), 2_000);
    const corpus = window.setInterval(() => void refreshData(), 10_000);
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    const off = sf.training.onImported((next) => {
      setData(next);
      setMessage({ ok: true, text: next.message || "Training data imported." });
    });
    return () => {
      window.clearInterval(statuses);
      window.clearInterval(corpus);
      window.clearInterval(clock);
      off();
    };
  }, []);

  const save = async (input: { enabled?: boolean; share?: number; startAtLogin?: boolean; runWhenClosed?: boolean }, text?: string) => {
    setBusy("settings");
    setMessage(null);
    try {
      setStatus(await sf.contribute.save(input));
      if (text) setMessage({ ok: true, text });
    } catch (problem) {
      setMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      setBusy(null);
    }
  };

  const setShare = async (share: number) => {
    setStatus((current) => current ? { ...current, share } : current);
    try {
      setStatus(await sf.contribute.save({ share }));
    } catch (problem) {
      setMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    }
  };

  const importData = async () => {
    setBusy("data");
    setMessage(null);
    try {
      const next = await sf.training.import();
      setData(next);
      setMessage({
        ok: !next.message.startsWith("could not"),
        text: next.message || "Nothing waiting to import.",
      });
    } catch (problem) {
      setMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      setBusy(null);
    }
  };

  if (!status) {
    return (
      <section className="training-monitor" aria-label="Training">
        <header className="tm-head">
          <div>
            <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> TRAINING</div>
            <h1 className="tm-title">Training</h1>
            <p className="tm-sub">{error || "Reading this PC's training state…"}</p>
          </div>
        </header>
        <div className="turn-skeleton" role="status" aria-label="Reading training status"><span /><span /><span /></div>
      </section>
    );
  }

  const running = status.running;
  const device = status.device === "GPU" ? status.gpu || "GPU" : "CPU";
  const lastPoint = status.history[status.history.length - 1] ?? null;
  const shownSteps = running ? status.steps : status.steps || lastPoint?.step || 0;
  const shownLoss = status.loss ?? lastPoint?.loss ?? null;
  const progress = status.target > 0 ? Math.max(0, Math.min(100, (shownSteps / status.target) * 100)) : 0;
  const validation = status.validation;
  const validationNote = validation
    ? validation.emaImage == null
      ? (running ? "latest check" : "last validation")
      : `EMA ${validation.emaImage.toFixed(4)}`
    : "waiting for a check";
  const lastImport = data?.lastImport;

  return (
    <section className="training-monitor" aria-labelledby="training-title">
      <header className="tm-head">
        <div className="grow-min">
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> TRAINING</div>
          <div className="tm-title-row">
            <h1 id="training-title" className="tm-title">Training</h1>
            <span className={`tm-status ${status.enabled ? "on" : ""}`} role="status">
              <span className={`tm-dot ${running ? "on" : ""}`} aria-hidden="true" />
              {statusLabel(status)}
            </span>
          </div>
          <p className="tm-sub">
            The 3D model learns quietly on this PC while StudioForge is open. Every pass validates held-out
            scenes and only installs weights that improve the score.
          </p>
        </div>
        <div className="tm-actions">
          <button type="button" className="btn" onClick={() => void sf.monitor.reveal("contribute")}>
            Training folder
          </button>
        </div>
      </header>

      {error && <div className="tm-error error-text small">{error}</div>}

      <section className="tm-card tm-live" aria-labelledby="training-live-title">
        <div className="tm-live-head">
          <div className="grow-min">
            <h2 id="training-live-title" className="tm-card-title">Automatic training</h2>
            <p className="tm-live-copy">{statusText(status, now)}</p>
          </div>
          <label className={`ai-tool-toggle ${status.enabled ? "" : "disabled"} tm-toggle`}>
            <input
              type="checkbox"
              checked={status.enabled}
              disabled={busy !== null}
              onChange={(event) => void save(
                { enabled: event.target.checked },
                event.target.checked
                  ? "Training is on. The next pass starts shortly."
                  : "Training is off. The current pass and the queue are stopped.",
              )}
            />
            <span className="ai-tool-switch" aria-hidden="true" />
            <span className="ai-tool-toggle-copy">
              <strong>{status.enabled ? "On" : "Off"}</strong>
              <small>{busy === "settings" ? "Saving…" : "Trains between passes"}</small>
            </span>
          </label>
        </div>

        <div
          className={`tm-progress ${running && status.target === 0 ? "indeterminate" : ""}`}
          role="progressbar"
          aria-label="Current pass progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
        >
          <span style={{ width: `${running && status.target === 0 ? 100 : progress}%` }} />
        </div>

        <div className="tm-stats">
          <div className="tm-stat">
            <div className="tm-stat-label">{running || !lastPoint ? "Current pass" : "Last pass"}</div>
            <div className="tm-stat-value">{shownSteps.toLocaleString()}</div>
            <div className="tm-stat-note">
              {status.target > 0 ? `of ${status.target.toLocaleString()} steps` : lastPoint ? "last recorded step" : "preparing corpus"}
            </div>
          </div>
          <div className="tm-stat">
            <div className="tm-stat-label">Loss</div>
            <div className="tm-stat-value">{shownLoss == null ? "—" : shownLoss.toFixed(2)}</div>
            <div className="tm-stat-note">{running ? "current batch" : "last batch"}</div>
          </div>
          <div className="tm-stat">
            <div className="tm-stat-label">Validation</div>
            <div className="tm-stat-value">{validation ? validation.image.toFixed(4) : "—"}</div>
            <div className="tm-stat-note">{validationNote}</div>
          </div>
          <div className="tm-stat">
            <div className="tm-stat-label">Speed</div>
            <div className="tm-stat-value">{status.rate > 0 ? status.rate.toFixed(1) : "—"}</div>
            <div className="tm-stat-note">
              {running ? `it/s · ${device} · ${status.cpuThreads} thread${status.cpuThreads === 1 ? "" : "s"}` : "it/s"}
            </div>
          </div>
        </div>

        <div className="tm-controls">
          <label className="tm-range">
            <span>Training budget</span>
            <input
              type="range"
              min={5}
              max={80}
              step={5}
              value={status.share}
              disabled={busy !== null}
              onChange={(event) => void setShare(Number(event.target.value))}
            />
            <strong>{status.share}%</strong>
          </label>
          <label className="tm-check">
            <input
              type="checkbox"
              checked={status.startAtLogin}
              disabled={busy !== null}
              onChange={(event) => void save({ startAtLogin: event.target.checked })}
            />
            Open StudioForge at login
          </label>
          <label
            className="tm-check tm-run-closed"
            title="Let the current pass finish in the background after the window closes. It stops at the end of that pass."
          >
            <input
              type="checkbox"
              checked={status.runWhenClosed}
              disabled={busy !== null}
              onChange={(event) => void save({ runWhenClosed: event.target.checked })}
            />
            Keep training after closing StudioForge
          </label>
        </div>

        {message && <p className={`tm-message ${message.ok ? "" : "danger"}`}>{message.text}</p>}
      </section>

      <PromptTrainingCard status={status} onStatus={setStatus} onMessage={setMessage} />

      <section className="tm-card tm-chart-card" aria-labelledby="training-chart-title">
        <div className="tm-card-head">
          <div>
            <h2 id="training-chart-title" className="tm-card-title">Training loss</h2>
            <p className="tm-card-sub">Lower is better. This pass reports a point every 20 steps.</p>
          </div>
          <span className={`tm-chip ${running ? "on" : ""}`}>{running ? "Live" : "Last pass"}</span>
        </div>
        <TrainingChart history={status.history} live={running} enabled={status.enabled} />
      </section>

      <div className="tm-grid">
        <TrainingNameCard />
        <LeaderboardCard />
      </div>

      <section className="tm-card tm-data" aria-labelledby="training-data-title">
        <div className="tm-card-head">
          <div>
            <h2 id="training-data-title" className="tm-card-title">Training data</h2>
            <p className="tm-card-sub">
              {data?.scenes ? `${data.scenes.toLocaleString()} scenes in the corpus` : "Corpus size appears after the first import"}
              {data?.waiting ? ` · ${data.waiting} waiting` : ""}
              {lastImport ? ` · last fresh batch ${when(lastImport.at)}` : ""}
            </p>
          </div>
          <span className="tm-chip">{data?.running ? "Importing" : data?.growing ? "Refreshing scenes" : "Auto-refresh"}</span>
        </div>
        <div className="tm-data-actions">
          <button type="button" className="btn" disabled={busy !== null || data?.running || data?.growing} onClick={() => void importData()}>
            {busy === "data" || data?.running ? "Importing…" : "Check for dropped data now"}
          </button>
          <button type="button" className="btn ghost" onClick={() => void sf.training.reveal()}>
            Open data folder
          </button>
        </div>
        <p className="tm-card-sub">
          Fresh captioned scenes are fetched automatically. Each refresh adds a new batch and removes the
          oldest scenes, so the corpus keeps its size and old scene packs are deleted after the swap.
        </p>
        {data?.message && <p className="tm-card-sub">{data.message}</p>}
      </section>

      <p className="tm-foot muted small">
        Training is on this PC only. Nothing is uploaded.
      </p>
    </section>
  );
}
