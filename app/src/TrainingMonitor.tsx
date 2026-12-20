import { useEffect, useState } from "react";
import type { ContributionSettings, ContributionStatus, TrainingDeviceMode } from "../electron/contribute";
import type { ForgeChatTrainingStatus } from "../electron/forgeTypes";
import type { MonitorState } from "../electron/trainerMonitor";
import { TrainingChart } from "./TrainingChart";
import { PromptTrainingCard } from "./PromptTrainingCard";
import { Icon } from "./icons";
import { FORGE_CHAT_NAME } from "./chat/forgeChatModel";
import { FORGE_3D_NAME } from "../electron/modelBrand";
import { FORGE_CHAT_TARGET_NAME } from "../electron/trainingTargets";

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

function statusLabel(status: ContributionStatus): string {
  if (!status.enabled) return "Off";
  if (status.running) return "Training";
  if (status.state === "starting") return "Starting";
  if (status.state === "background") return "Finishing pass";
  if (status.state === "blocked") return "Waiting for lock";
  if (status.state === "paused") return "Paused";
  if (status.lastPassAt > 0 && status.nextRunAt === 0) return "Up to date";
  return "Waiting";
}

function targetName(target: "forge" | "chat"): string {
  return target === "forge" ? FORGE_3D_NAME : FORGE_CHAT_TARGET_NAME;
}

function targetText(status: ContributionStatus): string {
  if (status.targets.forge && status.targets.chat) return "both targets";
  return status.targets.forge ? targetName("forge") : targetName("chat");
}

function statusText(status: ContributionStatus): string {
  if (!status.enabled) {
    if (status.targets.chat) {
      return "Automatic 3D passes are off. Forge chat still learns from finished chats; its target keeps the Chat teacher on.";
    }
    return "Automatic 3D passes are off. Forge chat still learns from finished chats; turn on its target to refine lessons with the Chat teacher.";
  }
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
    return "Another StudioForge window is already training. This window is not starting a second trainer.";
  }
  if (status.state === "starting") return "Starting the first pass…";
  if (status.state === "paused") return "Pass paused.";
  if (status.lastPassAt > 0) {
    if (status.nextRunAt === 0 && status.message) return status.message;
    const result = status.lastExitCode === 0 ? "finished" : `stopped (exit ${status.lastExitCode ?? "?"})`;
    return `Last pass ${result}.`;
  }
  return status.message || "Training is on.";
}

function formatStorage(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type ChatTeacherCardProps = {
  chat: ForgeChatTrainingStatus | null;
  busy: boolean;
  chatTargetOn: boolean;
  windowsOnly?: boolean;
  onSetMode: (mode: "best" | "local") => void;
  onRetryTeacher: () => void;
  onOpenLocalFolder: () => void;
};

/** The per-user teacher choice: on-PC Local AI (default) or free online Best keyless AI. */
function ChatTeacherCard({ chat, busy, chatTargetOn, windowsOnly = false, onSetMode, onRetryTeacher, onOpenLocalFolder }: ChatTeacherCardProps) {
  const teacherMode = chat?.teacherMode ?? "local";
  const teacherModeLabel = teacherMode === "local" ? "Local AI" : "Best keyless AI";
  const teacherModelName = chat?.teacherModel || (teacherMode === "local" ? "Local Qwen2.5 Coder 1.5B" : "Nemotron 3.5 Super VL");
  const localMissing = teacherMode === "local" && !windowsOnly && chat?.teacherLocalReady === false;
  const teacherRunning = chat?.teacherRunning === true;
  const teacherPending = chat?.teacherPending ?? 0;
  const localBlocked = teacherMode === "local" && (localMissing || windowsOnly);
  const retryBlockedReason = !chatTargetOn
    ? "Turn on the Forge chat target to retry the Chat teacher."
    : teacherMode === "local" && windowsOnly
      ? "Local AI needs the Windows local engine."
      : teacherMode === "local" && localMissing
        ? "Add the local engine files first."
        : undefined;
  const showStatus = Boolean(chat?.teacherStatus) && !localMissing && !(windowsOnly && teacherMode === "local");
  return (
    <section className="tm-card tm-teacher" aria-labelledby="chat-teacher-title">
      <div className="tm-card-head">
        <div>
          <h2 id="chat-teacher-title" className="tm-card-title">Chat teacher</h2>
          <p className="tm-card-sub">Finished chats become lessons. Pick the model that refines them.</p>
        </div>
        <span className="tm-chip">{teacherModeLabel}</span>
      </div>
      <div className="tm-chart-tabs tm-teacher-tabs" role="radiogroup" aria-label="Chat teacher model">
        <button
          type="button"
          role="radio"
          aria-checked={teacherMode === "best"}
          className={teacherMode === "best" ? "on" : ""}
          disabled={busy}
          onClick={() => onSetMode("best")}
        >
          Best keyless AI
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={teacherMode === "local"}
          className={teacherMode === "local" ? "on" : ""}
          disabled={busy || windowsOnly}
          title={windowsOnly ? "Local AI needs the Windows local engine." : undefined}
          onClick={() => onSetMode("local")}
        >
          Local AI
        </button>
      </div>
      <p className="tm-card-sub">
        {teacherMode === "best"
          ? `${teacherModelName} refines each lesson through a free online route. Secrets are redacted before each turn is sent. No key is needed.`
          : "Local AI (Qwen2.5 Coder 1.5B) refines lessons on this PC. No chat text leaves this PC for the teacher. The training budget sets and caps its CPU thread count; a pinned CPU thread count can lower it. GPU memory maps to model layers when a GPU-enabled local engine is installed."}
      </p>
      {teacherMode === "local" && chat?.teacherLocalGpu === false && !windowsOnly && (
        <p className="tm-card-sub">
          The installed local engine reports CPU only. GPU offload needs a GPU-enabled local engine; CPU threads and the training budget still apply.
        </p>
      )}
      {teacherMode === "local" && chat?.teacherEngine && !windowsOnly && (
        <p className="tm-card-sub">Active local engine: {chat.teacherEngine}.</p>
      )}
      {showStatus && (
        <p className={`tm-card-sub ${/unavailable/i.test(chat?.teacherStatus ?? "") ? "danger" : ""}`}>
          {chat?.teacherStatus}
        </p>
      )}
      {chat?.storageBytes != null && (
        <p className="tm-card-sub">
          Compact local chat storage: {formatStorage(chat.storageBytes)} for {(chat.chatLessons ?? 0).toLocaleString()} lesson{(chat.chatLessons ?? 0) === 1 ? "" : "s"}.
        </p>
      )}
      {windowsOnly && teacherMode === "local" && (
        <p className="tm-card-sub danger">Local AI needs the Windows local engine. Switch to Best keyless AI on this platform.</p>
      )}
      {localMissing && (
        <div className="tm-teacher-setup">
          <p className="tm-card-sub danger">
            Local AI engine files are missing. Put <code>llama-server.exe</code> in the <code>llama</code> subfolder and{" "}
            <code>qwen2.5-coder-1.5b-instruct-q4_k_m.gguf</code> in the <code>local-engine</code> folder.
            Local AI checks again automatically after you add them.
          </p>
          <div className="tm-teacher-actions">
            <button type="button" className="tm-teacher-action" disabled={busy} onClick={onOpenLocalFolder}>
              Open local-engine folder
            </button>
            {chat?.teacherLocalFolder && <span className="tm-teacher-path">{chat.teacherLocalFolder}</span>}
          </div>
        </div>
      )}
      {teacherPending > 0 && (
        <div className="tm-teacher-actions">
          <span className="tm-teacher-count">
            {teacherPending.toLocaleString()} raw lesson{teacherPending === 1 ? "" : "s"} waiting for the teacher.
          </span>
          <button
            type="button"
            className="tm-teacher-action"
            disabled={busy || teacherRunning || !chatTargetOn || localBlocked}
            title={retryBlockedReason}
            onClick={onRetryTeacher}
          >
            {teacherRunning ? "Refining..." : "Retry now"}
          </button>
        </div>
      )}
    </section>
  );
}

/** One live view of the automatic trainer: switch, budget, loss curve and chat status. */
export function TrainingMonitor() {
  const [status, setStatus] = useState<ContributionStatus | null>(null);
  const [chat, setChat] = useState<ForgeChatTrainingStatus | null>(null);
  const [monitor, setMonitor] = useState<MonitorState | null>(null);
  const [busy, setBusy] = useState<"settings" | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [error, setError] = useState("");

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
    const chatStatuses = window.setInterval(() => void refreshChat(), 4_000);
    const savedHistory = window.setInterval(() => void refreshMonitor(), 10_000);
    const offChat = sf.forge.onChatChange((next) => setChat(next));
    return () => {
      window.clearInterval(statuses);
      window.clearInterval(chatStatuses);
      window.clearInterval(savedHistory);
      offChat();
    };
  }, []);

  const setTarget = async (target: "forge" | "chat", enabled: boolean) => {
    if (!status) return;
    const targets = { ...status.targets, [target]: enabled };
    if (!targets.forge && !targets.chat) {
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

  const setTeacherMode = async (mode: "best" | "local") => {
    if (chat && chat.teacherMode === mode) return;
    setMessage(null);
    try {
      const next = await sf.forge.setChatTeacherMode(mode);
      setChat(next);
      setMessage({
        ok: true,
        text: mode === "local"
          ? "Chat teacher is now Local AI. Pending lessons refine on this PC."
          : "Chat teacher is now Best keyless AI through a free online route.",
      });
    } catch (problem) {
      setMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    }
  };

  const retryChatTeacher = async () => {
    setMessage(null);
    try {
      const next = await sf.forge.retryChatTeacher();
      setChat(next);
      const text = next.message || "Teacher retry requested.";
      setMessage({ ok: !/target is off/i.test(text), text });
    } catch (problem) {
      setMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    }
  };

  const openLocalEngineFolder = async () => {
    setMessage(null);
    try {
      const result = await sf.forge.openLocalEngineFolder();
      setMessage({
        ok: result.ok,
        text: result.ok ? `Opened the local-engine folder: ${result.path}` : result.message || "Could not open the local-engine folder.",
      });
    } catch (problem) {
      setMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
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
            <p className="tm-sub">Automatic 3D training, Forge V1.0 chat and Local AI need Windows x64. Free remote models work here.</p>
          </div>
        </header>
        <section className="tm-card tm-live">
          <h2 className="tm-card-title">Windows only</h2>
          <p className="tm-live-copy">
            The automatic 3D trainer uses the bundled Windows Python runtime, and Forge V1.0 chat and Local AI
            use the Windows local engine. This build still supports free remote models, the local
            3D modeler, Studio bridge, Luau editing, playtests, interface building and cloud saves.
          </p>
        </section>
        <ChatTeacherCard
          chat={chat}
          busy={busy !== null}
          chatTargetOn={status.targets?.chat !== false}
          windowsOnly
          onSetMode={(mode) => void setTeacherMode(mode)}
          onRetryTeacher={() => void retryChatTeacher()}
          onOpenLocalFolder={() => void openLocalEngineFolder()}
        />
        {message && <p className={`tm-message ${message.ok ? "" : "danger"}`}>{message.text}</p>}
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
  const savedForgeHistory = (monitor?.history ?? []).map((point) => ({
    at: point.t,
    step: point.steps,
    loss: point.smooth || point.block,
    run: point.run,
  })).filter((point) => Number.isFinite(point.step) && Number.isFinite(point.loss));
  // Saved history carries the run key; the live status only carries the current pass.
  const forgeHistory = savedForgeHistory.length >= 2 ? savedForgeHistory : status.history;
  const targets = status.targets ?? { forge: true, chat: true };
  const teacherMode = chat?.teacherMode ?? "best";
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
            {FORGE_3D_NAME} trains the 3D modeler on local scenes. {FORGE_CHAT_TARGET_NAME} always
            learns from finished chats. Its target keeps the Chat teacher on and includes Forge chat
            in automatic passes.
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
            <p className="tm-live-copy">{statusText(status)}</p>
          </div>
          <label className={`ai-tool-toggle ${status.enabled ? "" : "disabled"} tm-toggle`}>
            <input
              type="checkbox"
              checked={status.enabled}
              disabled={busy !== null}
              onChange={(event) => void save(
                { enabled: event.target.checked },
                event.target.checked
                  ? "Training is on. The next pass starts now."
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
                  {FORGE_3D_NAME} trains the 3D modeler. {FORGE_CHAT_TARGET_NAME} trains the local
                  chat memory that Forge V1.0 recalls in chat. They train separately. Forge 3D and
                  Forge V1.0 chat stay on this PC; the chat teacher uses Local AI by default, or
                  Best keyless AI when you pick it.
                </p>
              </div>
              <span className="chip">{targets.forge && targets.chat ? "Both on" : targetName(targets.chat ? "chat" : "forge")}</span>
            </div>
            <div className="tm-target-list">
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
                  <small>The 3D modeler. Trains on every 3D scene in the local corpus.</small>
                </span>
              </label>
              <label className={`ai-tool-toggle ${targets.chat ? "" : "disabled"}`}>
                <input
                  type="checkbox"
                  checked={targets.chat}
                  disabled={busy !== null}
                  onChange={(event) => void setTarget("chat", event.target.checked)}
                />
                <span className="ai-tool-switch" aria-hidden="true" />
                <span className="ai-tool-toggle-copy">
                  <strong>{targetName("chat")}</strong>
                  <small>Local chat memory. Always learns from finished chats, even when this target is off. Turn it on to refine lessons with the Chat teacher and include Forge chat in training passes.</small>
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
              The training budget controls 3D duty and sets and caps Local AI's CPU threads. CPU threads can lower that count.
              GPU memory (capped at 80%) sets Local AI GPU layers when a GPU-enabled local engine is installed, with CPU fallback;
              batch size applies to the next 3D pass.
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

      <ChatTeacherCard
        chat={chat}
        busy={busy !== null}
        chatTargetOn={targets.chat !== false}
        onSetMode={(mode) => void setTeacherMode(mode)}
        onRetryTeacher={() => void retryChatTeacher()}
        onOpenLocalFolder={() => void openLocalEngineFolder()}
      />

      <PromptTrainingCard status={status} onStatus={setStatus} onMessage={setMessage} />

      <section className="tm-card tm-chart-card" aria-labelledby="training-chart-title">
        <div className="tm-card-head">
          <div>
            <h2 id="training-chart-title" className="tm-card-title">Smarts</h2>
            <p className="tm-card-sub">Forge 3D counts training steps. {FORGE_CHAT_NAME} learns from chats with any model, refined by a separate teacher model.</p>
          </div>
          <span className={`tm-chip ${running ? "on" : ""}`}>{running ? "Live" : "Saved"}</span>
        </div>
        <TrainingChart
          history={forgeHistory}
          forgeTotal={monitor ? monitor.runs.reduce((sum, run) => sum + run.steps, 0) : null}
          live={running}
          enabled={status.enabled}
          chatHistory={chat?.smartsHistory ?? []}
          chatExamples={chat?.examples ?? 0}
          chatLessons={chat?.chatLessons ?? 0}
          chatTeacherOnly
          chatTeacherModel={chat?.teacherModel ?? ""}
          chatTeacherCurated={chat?.teacherCurated ?? 0}
          chatTeacherPending={chat?.teacherPending ?? 0}
          chatTeacherStatus={chat?.teacherStatus ?? ""}
        />
      </section>

      <p className="tm-foot muted small">
        {teacherMode === "local"
          ? "Forge 3D training, chat lessons and Forge V1.0 chat stay on this PC. Local AI refines lessons on this PC, so lesson excerpts stay on this PC too."
          : "Forge 3D training, chat lessons and Forge V1.0 chat stay on this PC. You chose Best keyless AI, so the chat teacher uses a free online route and receives redacted turns; secrets are removed before each turn is sent to the teacher."}
      </p>
    </section>
  );
}
