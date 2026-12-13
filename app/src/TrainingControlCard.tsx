import { useEffect, useState } from "react";
import { Icon } from "./icons";
import { FORGE_3D_NAME } from "../electron/modelBrand";
import type { ContributionStatus, TrainingDeviceMode } from "../electron/contribute";

type TrainingStatus = ContributionStatus;

const sf = window.sf;
const DEVICE_OPTIONS: Array<{ value: TrainingDeviceMode; label: string }> = [
  { value: "auto", label: "Auto (recommended)" },
  { value: "gpu", label: "GPU (best available)" },
  { value: "cuda", label: "CUDA" },
  { value: "directml", label: "DirectML" },
  { value: "cpu", label: "CPU only" },
];

/**
 * The visible state of the automatic loop. `enabled` is the saved switch; the pass can be
 * starting, training, waiting for its next turn, paused, or blocked by another app window.
 * Never call it "off" unless the saved switch is actually false.
 */
function targetLabel(targets: TrainingStatus["targets"] | undefined): string {
  if (!targets) return "the 3D U-Net";
  if (targets.modeler && targets.forge) return "both targets (50/50)";
  return targets.forge ? FORGE_3D_NAME : "the 3D modeler";
}

function trainingStateText(status: TrainingStatus | null, now: number): string {
  if (!status) return "Reading training status…";
  const nextIn = status.nextRunAt > now
    ? Math.max(1, Math.ceil((status.nextRunAt - now) / 1_000))
    : 0;
  if (!status.enabled) return "Training is off. Turn it on to start the automatic loop.";
  if (status.running) {
    return status.target > 0
      ? `Training ${targetLabel(status.targets)} · ${status.steps.toLocaleString()} / ${status.target.toLocaleString()} steps · ${status.rate.toFixed(1)} it/s`
      : status.message || "Preparing the training corpus…";
  }
  if (status.state === "blocked") {
    return nextIn > 0
      ? `Another StudioForge window is already training. This window will check again in ${nextIn}s.`
      : "Another StudioForge window is already training. This window is not starting a second trainer.";
  }
  if (status.state === "paused") {
    return nextIn > 0
      ? `Pass paused. Next pass starts in ${nextIn}s.`
      : "Pass paused. Next pass starts shortly.";
  }
  if (status.lastPassAt > 0) {
    if (status.lastExitCode === 0) {
      return nextIn > 0
        ? `Pass complete. Next pass starts in ${nextIn}s.`
        : "Pass complete. Waiting for the next pass.";
    }
    return nextIn > 0
      ? `Training pass stopped (exit ${status.lastExitCode ?? "?"}); retrying in ${nextIn}s.`
      : `Training pass stopped (exit ${status.lastExitCode ?? "?"}); retrying shortly.`;
  }
  if (nextIn > 0) return `Training is on. First pass starts in ${nextIn}s.`;
  return status.message || "Training is on. Waiting for the next pass.";
}

/**
 * The training switch and its resource controls. The same persisted setting drives the
 * automatic loop: turning it on starts a pass, and each finished pass queues the next one while
 * StudioForge stays open. There is deliberately no separate "start" action.
 */
export function TrainingControlCard() {
  const [status, setStatus] = useState<TrainingStatus | null>(null);
  const [busy, setBusy] = useState<"toggle" | "stop" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const refresh = async () => {
    try {
      setStatus(await sf.contribute.status());
    } catch {
      // The next poll tries again; a transient IPC failure should not remove the controls.
    }
  };

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 2_000);
    const clock = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(clock);
    };
  }, []);

  const setEnabled = async (enabled: boolean) => {
    setBusy("toggle");
    setMessage(null);
    try {
      setStatus(await sf.contribute.save({ enabled }));
      setMessage({
        ok: true,
        text: enabled
          ? "Training is on. A pass starts in a few seconds and another follows after each one."
          : "Training is off. The current pass and the next pass are stopped.",
      });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const stop = async () => {
    setBusy("stop");
    setMessage(null);
    try {
      setStatus(await sf.contribute.stop());
      setMessage({ ok: true, text: "The current pass is stopped. The next pass starts shortly because training is on." });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const setTarget = async (target: "modeler" | "forge", enabled: boolean) => {
    if (!status) return;
    const targets = { ...status.targets, [target]: enabled };
    if (!targets.modeler && !targets.forge) {
      setMessage({ ok: false, text: "Keep at least one training target on." });
      return;
    }
    setBusy("toggle");
    setMessage(null);
    try {
      setStatus(await sf.contribute.save({ targets }));
      setMessage({
        ok: true,
        text: `${target === "forge" ? FORGE_3D_NAME : "3D modeler"} training is ${enabled ? "on" : "off"}. The next pass uses this choice.`,
      });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const setShare = async (share: number) => {
    try {
      setStatus(await sf.contribute.save({ share }));
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  };

  const setDevice = async (deviceMode: TrainingDeviceMode) => {
    try {
      setStatus(await sf.contribute.save({ deviceMode }));
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  };

  const setStartAtLogin = async (startAtLogin: boolean) => {
    try {
      setStatus(await sf.contribute.save({ startAtLogin }));
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  };

  const onGpu = status?.device === "GPU";
  const targets = status?.targets ?? { modeler: true, forge: true };
  const chip = !status
    ? "Reading"
    : !status.enabled
      ? "Off"
      : status.running
        ? "Training"
        : status.state === "blocked"
          ? "Waiting for lock"
          : status.state === "paused"
            ? "Paused"
            : status.state === "starting"
              ? "Starting"
              : "Waiting";

  return (
    <section className="localai-card" aria-labelledby="training-control-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">TR</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="training-control-title" className="localai-title">Trainer</h3>
            <span className={`chip ${status?.running ? "free" : ""}`}>{chip}</span>
            <span className={`chip ${onGpu ? "free" : ""}`}>{onGpu ? "GPU" : "CPU"}</span>
          </div>
          <p className="localai-sub">
            Trains the 3D modeler from the modeler library and the Roblox scenes you add in
            Add-ons. Forge V1.0 is a separate model: it learns from your chats in Trainer. Each model
            keeps its own progress and quality.
          </p>
        </div>
      </div>

      <label className={`ai-tool-toggle ${status?.enabled ? "" : "disabled"}`} style={{ marginTop: 10 }}>
        <input
          type="checkbox"
          checked={status?.enabled === true}
          disabled={!status || busy !== null}
          onChange={(event) => void setEnabled(event.target.checked)}
        />
        <span className="ai-tool-switch" aria-hidden="true" />
        <span className="ai-tool-toggle-copy">
          <strong>{status ? (status.enabled ? "Training is on" : "Training is off") : "Reading training setting…"}</strong>
          <small>Training starts and repeats by itself; there is no separate start button.</small>
        </span>
      </label>

      <div style={{ marginTop: 12 }}>
        <div className="localai-sub" style={{ display: "flex", justifyContent: "space-between", gap: 12, marginBottom: 6 }}>
          <span>Training targets</span>
          <span>{targets.modeler && targets.forge ? "50% / 50%" : targets.forge ? "Forge 3D 100%" : "3D modeler 100%"}</span>
        </div>
        <label className={`ai-tool-toggle ${targets.modeler ? "" : "disabled"}`}>
          <input
            type="checkbox"
            checked={targets.modeler}
            disabled={!status || busy !== null}
            onChange={(event) => void setTarget("modeler", event.target.checked)}
          />
          <span className="ai-tool-switch" aria-hidden="true" />
          <span className="ai-tool-toggle-copy">
            <strong>3D modeler</strong>
            <small>General props, characters and scenes. {targets.modeler && targets.forge ? "Gets half of each batch." : "Uses the full pass."}</small>
          </span>
        </label>
        <label className={`ai-tool-toggle ${targets.forge ? "" : "disabled"}`} style={{ marginTop: 6 }}>
          <input
            type="checkbox"
            checked={targets.forge}
            disabled={!status || busy !== null}
            onChange={(event) => void setTarget("forge", event.target.checked)}
          />
          <span className="ai-tool-switch" aria-hidden="true" />
          <span className="ai-tool-toggle-copy">
            <strong>{FORGE_3D_NAME}</strong>
            <small>Roblox place and toolbox scenes. {targets.modeler && targets.forge ? "Gets half of each batch." : "Uses the full pass."}</small>
          </span>
        </label>
        <div className="localai-sub" style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 12 }}>
          <span>Training budget: {status?.share ?? 10}% of this PC · max 80%</span>
          <span>
            {onGpu
              ? `${status.gpu || "GPU"} · ${Math.round((status?.duty ?? 1) * 100)}% duty`
              : `${status?.cpuThreads ?? 1} thread${status?.cpuThreads === 1 ? "" : "s"} · ${Math.round((status?.duty ?? 1) * 100)}% duty`}
          </span>
        </div>
        <input
          type="range"
          min={5}
          max={80}
          step={5}
          value={Math.min(80, status?.share ?? 10)}
          disabled={!status}
          style={{ width: "100%" }}
          onChange={(event) => void setShare(Number(event.target.value))}
        />
        <p className="localai-sub" style={{ marginTop: 5 }}>
          {onGpu
            ? "The spatial U-Net trains on the detected GPU in timed bursts, so this budget also controls how much GPU time it uses. If the GPU pass fails, the app retries on the packaged CPU runtime."
            : "The spatial U-Net trains on the packaged CPU runtime in short bursts, so it holds only its share of the machine. Every pass validates held-out scenes and only installs weights that improve the score."}
        </p>
        <div className="localai-sub" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginTop: 8 }}>
          <span>Hardware mode</span>
          <select
            value={status?.deviceMode ?? "auto"}
            disabled={!status || busy !== null}
            onChange={(event) => void setDevice(event.target.value as TrainingDeviceMode)}
            style={{
              minWidth: 160,
              height: 29,
              padding: "0 7px",
              border: "1px solid var(--border)",
              borderRadius: 7,
              background: "var(--bg)",
              color: "var(--text)",
              font: "inherit",
            }}
          >
            {DEVICE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>
        <p className="localai-sub" style={{ marginTop: 4 }}>
          Auto chooses a compatible GPU runtime when available, then falls back to CPU. Fine-tune CPU
          threads, GPU memory and batch size in Training → Advanced hardware settings.
        </p>
      </div>

      <label className={`ai-tool-toggle ${status ? "" : "disabled"}`} style={{ marginTop: 10 }}>
        <input
          type="checkbox"
          checked={status?.startAtLogin === true}
          disabled={!status || busy !== null}
          onChange={(event) => void setStartAtLogin(event.target.checked)}
        />
        <span className="ai-tool-switch" aria-hidden="true" />
        <span className="ai-tool-toggle-copy">
          <strong>Open StudioForge at login</strong>
          <small>Training resumes automatically when this PC starts and StudioForge opens.</small>
        </span>
      </label>

      <div className="localai-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        <button
          type="button"
          className="btn ghost"
          disabled={!status?.running || busy !== null}
          onClick={() => void stop()}
        >
          <Icon name={busy === "stop" ? "loader" : "stop"} size={14} />{busy === "stop" ? "Stopping…" : "Stop current pass"}
        </button>
      </div>

      <p className="localai-sub" style={{ marginTop: 10 }}>
        {trainingStateText(status, now)}
      </p>
      {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}
    </section>
  );
}
