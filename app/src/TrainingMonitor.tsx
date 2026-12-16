import { useEffect, useState } from "react";
import type { ContributionSettings, ContributionStatus, TrainingDeviceMode } from "../electron/contribute";
import type { ForgeChatTrainingStatus } from "../electron/forgeTypes";
import type { MonitorState } from "../electron/trainerMonitor";
import { TrainingChart } from "./TrainingChart";
import { PromptTrainingCard } from "./PromptTrainingCard";
import { Icon } from "./icons";
import { FORGE_CHAT_NAME } from "./chat/forgeChatModel";
import { FORGE_3D_NAME } from "../electron/modelBrand";

const sf = window.sf;

const DEVICE_OPTIONS: Array<{ value: TrainingDeviceMode; label: string }> = [
  { value: "auto", label: "Auto (recommended)" },
  { value: "gpu", label: "GPU (best available)" },
  { value: "cuda", label: "CUDA" },
  { value: "directml", label: "DirectML" },
  { value: "cpu", label: "CPU only" },
];

function deviceModeLabel(mode: TrainingDeviceMode): string {
  return DEVICE_OPTIONS.find((option) => option.value === mode)?.label ?? "Auto (recommended)";
}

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

function targetName(target: "modeler" | "forge"): string {
  return target === "forge" ? FORGE_3D_NAME : "3D modeler";
}

function targetText(status: ContributionStatus): string {
  if (status.targets.modeler && status.targets.forge) return "both targets (50/50)";
  return status.targets.forge ? targetName("forge") : "the 3D modeler";
}

function statusText(status: ContributionStatus, now: number): string {
  if (!status.enabled) {
    return "Training is off. Turn it on to start a pass; passes repeat while StudioForge stays open.";
  }
  const next = secondsUntil(status.nextRunAt, now);
  if (status.running) {
    if (status.target > 0) {
      return `Pass in progress for ${targetText(status)}: ${status.steps.toLocaleString()} of ${status.target.toLocaleString()} steps.`;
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

/** One live view of the automatic trainer: switch, budget, loss curve and chat status. */
export function TrainingMonitor() {
  const [status, setStatus] = useState<ContributionStatus | null>(null);
  const [chat, setChat] = useState<ForgeChatTrainingStatus | null>(null);
  const [monitor, setMonitor] = useState<MonitorState | null>(null);
  const [busy, setBusy] = useState<"settings" | null>(null);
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

  const refreshChat = async () => {
    try {
      setChat(await sf.forge.chatStatus());
    } catch {
      // The chat trainer can be absent on a build without the local engine.
    }
  };

  const refreshMonitor = async () => {
    try {
      setMonitor(await sf.monitor.state());
    } catch {
      // The saved history is optional; the live pass still draws.
    }
  };

  useEffect(() => {
    void refreshStatus();
    void refreshChat();
    void refreshMonitor();
    const statuses = window.setInterval(() => void refreshStatus(), 2_000);
    const savedHistory = window.setInterval(() => void refreshMonitor(), 10_000);
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    const offChat = sf.forge.onChatChange((next) => setChat(next));
    return () => {
      window.clearInterval(statuses);
      window.clearInterval(savedHistory);
      window.clearInterval(clock);
      offChat();
    };
  }, []);

  const setTarget = async (target: "modeler" | "forge", enabled: boolean) => {
    if (!status) return;
    const targets = { ...status.targets, [target]: enabled };
    if (!targets.modeler && !targets.forge) {
      setMessage({ ok: false, text: "Keep at least one training target on." });
      return;
    }
    await save(
      { targets },
      `${targetName(target)} training is ${enabled ? "on" : "off"}. The next pass uses this choice.`,
    );
  };

  const save = async (input: Partial<ContributionSettings>, text?: string) => {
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

  const setTeacherOnly = async (enabled: boolean) => {
    setBusy("settings");
    setMessage(null);
    try {
      setChat(await sf.forge.setChatTeacherOnly(enabled));
      setMessage({
        ok: true,
        text: enabled
          ? "Chat now uses teacher lessons only. Built-in patterns are off."
          : "Built-in patterns can fill gaps when no teacher lesson matches.",
      });
    } catch (problem) {
      setMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      setBusy(null);
    }
  };

  if (!status) {
    return (
      <section className="training-monitor" aria-label="Trainer">
        <header className="tm-head">
          <div>
            <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> TRAINING</div>
            <h1 className="tm-title">Trainer</h1>
            <p className="tm-sub">{error || "Reading this PC's training state…"}</p>
          </div>
        </header>
        <div className="turn-skeleton" role="status" aria-label="Reading training status"><span /><span /><span /></div>
      </section>
    );
  }

  if (status.supported === false) {
    return (
      <section className="training-monitor" aria-label="Trainer">
        <header className="tm-head">
          <div>
            <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> TRAINING</div>
            <h1 className="tm-title">Trainer</h1>
            <p className="tm-sub">Automatic training is available on Windows x64 only.</p>
          </div>
        </header>
        <section className="tm-card tm-live">
          <h2 className="tm-card-title">Windows only</h2>
          <p className="tm-live-copy">
            The automatic trainer uses the bundled Windows Python runtime. The macOS build still supports
            the local 3D modeler, Studio bridge, Luau editing, playtests, interface building and cloud saves.
          </p>
        </section>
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
  const savedModelerHistory = (monitor?.history ?? []).map((point) => ({
    at: point.t,
    step: point.steps,
    loss: point.smooth || point.block,
    run: point.run,
  })).filter((point) => Number.isFinite(point.step) && Number.isFinite(point.loss));
  // Saved history carries the run key; the live status only carries the current pass.
  const modelerHistory = savedModelerHistory.length >= 2 ? savedModelerHistory : status.history;
  const targets = status.targets ?? { modeler: true, forge: true };
  const coreCount = Math.max(1, navigator.hardwareConcurrency || 8);
  const cpuThreadChoices = Array.from({ length: Math.min(coreCount, 16) }, (_, index) => index + 1);
  if (coreCount > 16) cpuThreadChoices.push(coreCount);

  return (
    <section className="training-monitor" aria-labelledby="training-title">
      <header className="tm-head">
        <div className="grow-min">
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> TRAINER</div>
          <div className="tm-title-row">
            <h1 id="training-title" className="tm-title">Trainer</h1>
            <span className={`tm-status ${status.enabled ? "on" : ""}`} role="status">
              <span className={`tm-dot ${running ? "on" : ""}`} aria-hidden="true" />
              {statusLabel(status)}
            </span>
          </div>
          <p className="tm-sub">
            The 3D modeler learns from the modeler library and Roblox scenes on this PC. The chat teacher is
            separate: it learns from every finished chat, whichever model wrote the reply, and has no fixed
            lesson limit. Built-in patterns are starter examples only; the first teacher lesson turns them
            off by default. When both targets are on, each batch is split 50/50. Every pass validates
            held-out scenes and only installs weights that improve the score.
          </p>
        </div>
        <div className="tm-actions">
          <button type="button" className="btn" onClick={() => void sf.monitor.reveal("contribute")}>
            <Icon name="folder" size={14} />Trainer folder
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
              {running
                ? `it/s · ${device} · ${status.device === "GPU"
                  ? `${Math.round(status.duty * 100)}% duty`
                  : `${status.cpuThreads} thread${status.cpuThreads === 1 ? "" : "s"} · ${Math.round(status.duty * 100)}% duty`}`
                : "it/s"}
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

        <details className="tm-advanced">
          <summary>
            <span>Advanced settings</span>
            <strong>
              {deviceModeLabel(status.deviceMode)} · {status.device === "GPU" ? status.gpu || "GPU" : "CPU"}
            </strong>
          </summary>
          <div className="tm-advanced-targets">
            <div className="tm-live-head">
              <div className="grow-min">
                <h2 id="trainer-targets-title" className="tm-card-title">Training targets</h2>
                <p className="tm-live-copy">
                  Both targets train the same 3D model. When both are on, every batch has an equal number
                  of 3D modeler and Roblox scenes, so each gets half of the pass resources.
                </p>
              </div>
              <span className="chip">{targets.modeler && targets.forge ? "50% / 50%" : `${targetName(targets.forge ? "forge" : "modeler")} 100%`}</span>
            </div>
            <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
              <label className={`ai-tool-toggle ${targets.modeler ? "" : "disabled"}`}>
                <input
                  type="checkbox"
                  checked={targets.modeler}
                  disabled={busy !== null}
                  onChange={(event) => void setTarget("modeler", event.target.checked)}
                />
                <span className="ai-tool-switch" aria-hidden="true" />
                <span className="ai-tool-toggle-copy">
                  <strong>{targetName("modeler")}</strong>
                  <small>General props, characters and scenes. {targets.modeler && targets.forge ? "Half of every batch." : "The full pass."}</small>
                </span>
              </label>
              <label className={`ai-tool-toggle ${targets.forge ? "" : "disabled"}`}>
                <input
                  type="checkbox"
                  checked={targets.forge}
                  disabled={busy !== null}
                  onChange={(event) => void setTarget("forge", event.target.checked)}
                />
                <span className="ai-tool-switch" aria-hidden="true" />
                <span className="ai-tool-toggle-copy">
                  <strong>{targetName("forge")}</strong>
                  <small>Roblox place and toolbox scenes for the 3D model. Add them in Settings → Add-ons. {targets.modeler && targets.forge ? "Half of every batch." : "The full pass."}</small>
                </span>
              </label>
            </div>
          </div>
          <div className="tm-advanced-grid">
            <label className="tm-advanced-field">
              <span>Device</span>
              <select
                value={status.deviceMode}
                disabled={busy !== null}
                onChange={(event) => void save({ deviceMode: event.target.value as TrainingDeviceMode })}
              >
                {DEVICE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
            <label className="tm-advanced-field">
              <span>CPU threads</span>
              <select
                value={status.cpuThreadsOverride}
                disabled={busy !== null}
                onChange={(event) => void save({ cpuThreadsOverride: Number(event.target.value) })}
              >
                <option value={0}>Auto</option>
                {cpuThreadChoices.map((count) => (
                  <option key={count} value={count}>{count}</option>
                ))}
              </select>
            </label>
            <label className="tm-advanced-field tm-advanced-wide">
              <span>GPU memory (max 80%)</span>
              <input
                type="range"
                min={20}
                max={80}
                step={5}
                value={status.gpuMemoryShare}
                disabled={busy !== null}
                onChange={(event) => void save({ gpuMemoryShare: Number(event.target.value) })}
              />
              <strong>{status.gpuMemoryShare}%</strong>
            </label>
            <label className="tm-advanced-field">
              <span>Batch size</span>
              <select
                value={status.batchSize}
                disabled={busy !== null}
                onChange={(event) => void save({ batchSize: Number(event.target.value) })}
              >
                <option value={0}>Auto (8 CPU / 16 GPU)</option>
                {[4, 8, 16, 32].map((batch) => (
                  <option key={batch} value={batch}>{batch}</option>
                ))}
              </select>
            </label>
            <p className="tm-advanced-note tm-advanced-wide">
              Auto picks a compatible CUDA or DirectML Python when it is installed, then falls back to the packaged CPU runtime.
              The training budget controls duty; CPU threads, GPU memory (capped at 80%) and batch size are limits for the next pass.
            </p>
            <p className="tm-advanced-note tm-advanced-wide">
              {status.device === "GPU"
                ? `Active plan: ${device} · ${Math.round(status.duty * 100)}% duty · ${status.gpuMemoryShare}% GPU memory · batch ${status.batch}.`
                : `Active plan: ${status.cpuThreads} CPU thread${status.cpuThreads === 1 ? "" : "s"} · ${Math.round(status.duty * 100)}% duty · about ${status.machineShare}% actual share · batch ${status.batch}.`}
            </p>
            {(status.deviceMode === "gpu" || status.deviceMode === "cuda" || status.deviceMode === "directml")
              && status.device === "CPU"
              && (status.running || status.lastPassAt > 0) && (
              <p className="tm-advanced-note tm-advanced-wide danger">
                The requested {deviceModeLabel(status.deviceMode)} runtime is not available; {status.running ? "this pass is" : "the last pass used"} CPU.
              </p>
            )}
          </div>
        </details>

        {message && <p className={`tm-message ${message.ok ? "" : "danger"}`}>{message.text}</p>}
      </section>

      <PromptTrainingCard status={status} onStatus={setStatus} onMessage={setMessage} />

      <section className="tm-card tm-chart-card" aria-labelledby="training-chart-title">
        <div className="tm-card-head">
          <div>
            <h2 id="training-chart-title" className="tm-card-title">Smarts</h2>
            <p className="tm-card-sub">Forge 3D counts training steps. {FORGE_CHAT_NAME} learns from chats with any model.</p>
          </div>
          <span className={`tm-chip ${running ? "on" : ""}`}>{running ? "Live" : "Saved"}</span>
        </div>
        <TrainingChart
          history={modelerHistory}
          modelerTotal={monitor ? monitor.runs.reduce((sum, run) => sum + run.steps, 0) : null}
          live={running}
          enabled={status.enabled}
          chatHistory={chat?.smartsHistory ?? []}
          chatExamples={chat?.examples ?? 0}
          chatLessons={chat?.chatLessons ?? 0}
          chatTeacherOnly={chat?.teacherOnly ?? false}
        />
        {chat && (
          <label
            className="tm-check"
            title="Use only lessons learned from finished chats. Built-in patterns stay off."
            style={{ marginTop: 10 }}
          >
            <input
              type="checkbox"
              checked={chat.teacherOnly ?? false}
              disabled={busy !== null}
              onChange={(event) => void setTeacherOnly(event.target.checked)}
            />
            Teacher lessons only
          </label>
        )}
      </section>

      <p className="tm-foot muted small">
        Training is on this PC only. Nothing is uploaded.
      </p>
    </section>
  );
}
