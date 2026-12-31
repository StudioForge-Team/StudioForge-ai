import { useEffect, useState } from "react";
import type { ContributionSettings, ContributionStatus, TrainingDeviceMode } from "../electron/contribute";
import type { ForgeChatTrainingStatus, ForgeOwnModelInfo, ForgeOwnModelStatus } from "../electron/forgeTypes";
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
    if (status.target > 0 && status.targets.forge) {
      return `Pass in progress for ${targetText(status)}: ${status.steps.toLocaleString()} of ${status.target.toLocaleString()} steps.`;
    }
    if (status.message) return status.message;
    if (status.target > 0) {
      return `Pass in progress for ${targetText(status)}: ${status.steps.toLocaleString()} of ${status.target.toLocaleString()} steps.`;
    }
    return status.targets.forge ? "Preparing the training corpus…" : "Training Forge chat…";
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
    ? "Turn on the Forge V1.0 target to retry the Chat teacher."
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
          : "Local AI (Qwen2.5 Coder 1.5B) is only the teacher. It refines lessons on this PC for StudioForge's own model; Qwen never answers Forge V1.0 chat. No chat text leaves this PC for the teacher. The training budget sets and caps its CPU thread count; a pinned CPU thread count can lower it. GPU memory maps to model layers when a GPU-enabled local engine is installed."}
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

const OWN_MODEL_CAPABILITIES: Array<{ name: string; detail: string }> = [
  { name: "Multi-edit", detail: "Targeted script edits in Studio through multi_edit, plus execute_luau and build_ui." },
  { name: "Internet", detail: "Live web search with page reading and cited sources through StudioForge Search." },
  { name: "Studio tools", detail: "Reads scripts, runs playtests, and builds UI, 3D models, images and sounds." },
  { name: "World knowledge", detail: "Bundled encyclopedia, curated facts and a math lab for reasoning." },
  { name: "Memory", detail: "Your finished chat lessons and the built-in lesson bank." },
  { name: "On this PC", detail: "The model, lessons and search run locally; only search phrases leave this PC." },
];

function formatEta(seconds: number): string {
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.max(0, Math.round(seconds))}s`;
}

/** Short local date and time for a saved pass, for example "Dec 31, 10:51 AM". */
function formatPassTime(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "—";
  try {
    return new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return new Date(at).toLocaleString();
  }
}

function passLoss(loss: number | null | undefined): string {
  return typeof loss === "number" && Number.isFinite(loss) ? loss.toFixed(2) : "—";
}

type OwnModelCardProps = {
  model: ForgeOwnModelStatus | null;
  chat: ForgeChatTrainingStatus | null;
  busy: boolean;
  windowsOnly?: boolean;
  /** True when automatic training is on for the chat target, so new chats start the next pass. */
  autoTrainOn?: boolean;
  message: Message;
  onOpenFolder: () => void;
  onTrain: () => void;
  onCancel: () => void;
};

/** The Forge V1.0 model card: what the local model is, its tools, and live training progress. */
function OwnModelCard({ model, chat, busy, windowsOnly = false, autoTrainOn = false, message, onOpenFolder, onTrain, onCancel }: OwnModelCardProps) {
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [verification, setVerification] = useState<{ ok: boolean; text: string; info?: ForgeOwnModelInfo } | null>(null);
  const job = model?.job;
  const trained = model?.trained === true;
  const history = model?.history ?? [];
  const lastSaved = history[0];
  const running = job?.running === true;
  const checking = running && job?.phase === "checking";
  const finished = Boolean(job && job.finishedAt > 0 && job.phase !== "idle");
  const savedIdle = !running && !finished && Boolean(lastSaved);
  const total = job?.target && job.target > 0 ? job.target : 60;
  const step = Math.min(Math.max(0, job?.step ?? 0), total);
  const percent = running
    ? (checking ? 100 : Math.round((step / total) * 100))
    : finished && job?.passed
      ? 100
      : savedIdle && lastSaved?.passed
        ? 100
        : 0;
  const liveLoss = typeof job?.loss === "number" && Number.isFinite(job.loss) ? job.loss : null;
  const shownLoss = running || finished ? liveLoss : savedIdle ? lastSaved?.loss ?? null : null;
  const loss = shownLoss == null ? "—" : shownLoss.toFixed(4);
  const rate = job?.rate ?? 0;
  const eta = running && !checking && rate > 0 ? Math.max(0, Math.round((total - step) / rate)) : null;
  const lessons = running || finished ? job?.lessons ?? chat?.chatLessons ?? 0 : savedIdle ? lastSaved?.lessons ?? 0 : chat?.chatLessons ?? 0;
  const chatLessons = running || finished ? job?.chatLessons ?? 0 : savedIdle ? lastSaved?.chatLessons ?? 0 : chat?.chatLessons ?? 0;
  const bankLessons = Math.max(0, lessons - chatLessons);
  const livePass = running || finished;
  const chatSpeech = livePass ? job?.chatSpeech ?? 0 : savedIdle ? lastSaved?.chatSpeech ?? 0 : chat?.speech ?? 0;
  const chatPlans = livePass ? job?.chatPlans ?? 0 : savedIdle ? lastSaved?.chatPlans ?? 0 : 0;
  const passed = finished && job?.passed === true;
  const savedPassed = savedIdle && lastSaved?.passed === true;
  const badge = running
    ? (checking ? "Checking quality" : "Training live")
    : model && !model.available
      ? "Setup needed"
      : trained
        ? "Your trained model"
        : "Starter model";
  const phaseLabel = running
    ? (checking ? "Quality check" : "Training")
    : finished
      ? (passed ? "Passed" : job?.passed === false ? "Rejected" : "Stopped")
      : savedIdle
        ? (savedPassed ? "Passed" : "Rejected")
        : "Ready";
  const verifiedInfo = verification?.ok ? verification.info : undefined;
  const verifyMeta = verifiedInfo
    ? [
        verifiedInfo.framework,
        `${verifiedInfo.params.toLocaleString("en-US")} parameters`,
        `${verifiedInfo.layers} layers`,
        `${verifiedInfo.heads} heads`,
        `dim ${verifiedInfo.dim}`,
        `context ${verifiedInfo.context}`,
        verifiedInfo.initialization === "random" ? "trained from random weights" : `initialization: ${verifiedInfo.initialization || "unknown"}`,
        `weights ${verifiedInfo.weightsSha256.slice(0, 12)}…`,
      ].join(" · ")
    : "";
  useEffect(() => {
    setVerification(null);
  }, [model?.checkpoint, model?.checkpointStamp, job?.running, job?.finishedAt]);
  const verifyModel = async () => {
    if (verifyBusy) return;
    setVerifyBusy(true);
    setVerification(null);
    try {
      const result = await sf.forge.verifyOwnModel();
      setVerification({ ok: result.ok, text: result.message, info: result.info });
    } catch (problem) {
      setVerification({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      setVerifyBusy(false);
    }
  };
  return (
    <section className="tm-card tm-model-card" aria-labelledby="own-model-title">
      <div className="tm-model-hero">
        <div className="grow-min">
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> FORGE V1.0 MODEL</div>
          <h2 id="own-model-title" className="tm-model-title">Forge V1.0</h2>
          <p className="tm-model-lede">
            StudioForge's own model, trained from scratch on this PC. It reads the full chat, earlier
            turns, saved lessons and bundled docs, checks its draft, and answers with real Luau code,
            logic steps or a plain explanation. It can use <strong>multi_edit</strong> to change Studio
            scripts and <strong>web_search</strong> to find current facts on the internet with cited sources.
            Qwen2.5 Coder 1.5B is only the Local AI teacher that prepares lessons; it never answers Forge V1.0 chat.
          </p>
        </div>
        <span className={`tm-model-badge ${running ? "on" : passed ? "ok" : ""}`}>{badge}</span>
      </div>
      <ul className="tm-cap-row" aria-label="Forge V1.0 capabilities">
        {OWN_MODEL_CAPABILITIES.map((item) => (
          <li key={item.name} className="tm-cap" title={item.detail}>{item.name}</li>
        ))}
      </ul>
      <div className={`tm-model-job ${running ? "running" : passed || savedPassed ? "passed" : finished || savedIdle ? "failed" : ""}`}>
        <div className="tm-model-job-head">
          <span className="tm-model-job-title">
            {running
              ? (checking ? "Checking the new checkpoint…" : "Training Forge V1.0 on this PC")
              : finished
                ? (passed ? "Last training pass passed" : job?.passed === false ? "Last training pass did not pass" : "Last training pass stopped")
                : savedIdle
                  ? (savedPassed ? "Last training pass passed" : "Last training pass did not pass")
                  : "Ready to train"}
          </span>
          <span className="tm-model-job-step">
            {running
              ? `Step ${step.toLocaleString()} / ${total.toLocaleString()}`
              : savedIdle && lastSaved
                ? `${lastSaved.steps.toLocaleString()} steps · ${formatPassTime(lastSaved.at)}`
                : `${total} steps per pass`}
          </span>
        </div>
        <div
          className="tm-progress tm-model-bar"
          role="progressbar"
          aria-label="Forge V1.0 training progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={{ width: `${running ? Math.max(4, percent) : percent}%` }} />
        </div>
        <div className="tm-model-stats">
          <div className="tm-model-stat"><span>Loss</span><b>{loss}</b></div>
          <div className="tm-model-stat"><span>Speed</span><b>{running && rate > 0 ? `${rate.toFixed(2)}/s` : "—"}</b></div>
          <div className="tm-model-stat"><span>ETA</span><b>{running ? (checking ? "checking" : eta != null ? formatEta(eta) : "—") : "—"}</b></div>
          <div className="tm-model-stat" title={chatLessons > 0 ? `${chatLessons.toLocaleString()} from your finished chats` : undefined}><span>Lessons</span><b>{lessons.toLocaleString()}</b></div>
          <div className="tm-model-stat" title="Speech lessons learned from your finished chats"><span>Chat speech</span><b>{chatSpeech.toLocaleString()}</b></div>
          <div className="tm-model-stat" title="Chat lessons with a thinking plan that Forge V1.0 learns to write before its answer"><span>Thinking plans</span><b>{chatPlans.toLocaleString()}</b></div>
          <div className="tm-model-stat"><span>CPU threads</span><b>{job?.threads ? job.threads : "auto"}</b></div>
          <div className="tm-model-stat"><span>Pass</span><b>{phaseLabel}</b></div>
        </div>
        {(running || finished || savedIdle) && lessons > 0 && (
          <p className="tm-model-mix">
            <strong>{lessons.toLocaleString()} lessons {running || finished ? "in this pass" : "in the last pass"}</strong>:{" "}
            {bankLessons.toLocaleString()} built-in + {chatLessons.toLocaleString()} from your chats.
            {(chatSpeech > 0 || chatPlans > 0) && ` ${chatSpeech.toLocaleString()} speech and ${chatPlans.toLocaleString()} thinking plans.`}
          </p>
        )}
        {(job?.message && (running || finished)) && (
          <p className="tm-model-job-msg">
            {job.message}
            {finished && passed && job.promoted && " The new checkpoint is active for your next chat."}
          </p>
        )}
      </div>
      {model?.checkpoint ? (
        <p className="tm-model-checkpoint">
          <span>Active checkpoint</span>
          <code>{model.checkpoint}</code>
        </p>
      ) : (
        <p className="tm-card-sub danger">No Forge V1.0 checkpoint was found. Train the model or reinstall StudioForge.</p>
      )}
      {!windowsOnly && (
        <p className="tm-model-next">
          {autoTrainOn
            ? "Automatic training is on: new lessons from finished chats start the next pass, and you can press Train model at any time."
            : "Automatic training is off for Forge V1.0: press Train model whenever you want a new pass."}
          {chat && (chat.teacherPending ?? 0) > 0
            ? ` ${(chat.teacherPending ?? 0).toLocaleString()} raw chat lesson${(chat.teacherPending ?? 0) === 1 ? "" : "s"} still wait for the Chat teacher.`
            : ""}
        </p>
      )}
      {verification && (
        <div className={`tm-model-verify ${verification.ok ? "ok" : "danger"}`} role="status">
          <strong>{verification.ok ? "Actual AI check passed" : "Actual AI check failed"}</strong>
          <span>{verification.text}</span>
          {verifyMeta && <span className="tm-model-verify-meta">{verifyMeta}</span>}
        </div>
      )}
      {history.length > 0 && (
        <details className="tm-pass-history">
          <summary className="tm-pass-head">
            <span>Recent passes</span>
            <span>{history.length === 1 ? "1 saved · newest first" : `${history.length} saved · newest first`}</span>
          </summary>
          <ul aria-label="Recent Forge V1.0 training passes">
            {history.map((item) => (
              <li key={item.at}>
                <span className={`tm-pass-chip ${item.passed ? "passed" : "failed"}`}>
                  {item.passed ? "Passed" : "Rejected"}
                </span>
                <span className="tm-pass-meta">
                  {formatPassTime(item.at)} · {item.steps.toLocaleString()} steps · {item.lessons.toLocaleString()} lessons
                  {item.chatLessons > 0 ? ` (${item.chatLessons.toLocaleString()} from chats)` : ""} · loss {passLoss(item.loss)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <ol className="tm-model-steps" aria-label="How training works">
        <li><strong>Gather.</strong> The built-in lesson bank and lessons from your finished chats (coding, thinking plans and speech) become one local lesson file.</li>
        <li><strong>Train.</strong> A real pass runs on this PC with PyTorch inside your training budget. <strong>Verify model</strong> loads the active checkpoint, counts its parameters and runs forward and generation probes.</li>
        <li><strong>Check.</strong> A gate tests code, logic and plain answers. Only a pass replaces the active model, and your next chat loads it. Qwen is a frozen teacher and is never trained.</li>
      </ol>
      {windowsOnly ? (
        <p className="tm-card-sub danger">Training Forge V1.0 needs Windows x64.</p>
      ) : (
        <div className="tm-model-actions">
          <button type="button" className="tm-teacher-action primary" disabled={busy || running} onClick={onTrain}>
            {running ? (checking ? "Checking…" : "Training…") : "Train model"}
          </button>
          <button
            type="button"
            className="tm-teacher-action"
            disabled={busy || running || verifyBusy || !model?.checkpoint}
            onClick={() => void verifyModel()}
          >
            {verifyBusy ? "Verifying…" : "Verify model"}
          </button>
          {running && (
            <button type="button" className="tm-teacher-action" disabled={busy} onClick={onCancel}>
              Stop training
            </button>
          )}
          <button type="button" className="tm-teacher-action" disabled={busy} onClick={onOpenFolder}>
            Open model folder
          </button>
          {model?.folder && <span className="tm-teacher-path">{model.folder}</span>}
        </div>
      )}
      {message && <p className={`tm-card-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}
    </section>
  );
}

/** One live view of the automatic trainer: switch, budget, loss curve and chat status. */
export function TrainingMonitor() {
  const [status, setStatus] = useState<ContributionStatus | null>(null);
  const [chat, setChat] = useState<ForgeChatTrainingStatus | null>(null);
  const [ownModel, setOwnModel] = useState<ForgeOwnModelStatus | null>(null);
  const [monitor, setMonitor] = useState<MonitorState | null>(null);
  const [busy, setBusy] = useState<"settings" | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [modelMessage, setModelMessage] = useState<Message>(null);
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

  const refreshOwnModel = async () => {
    try {
      setOwnModel(await sf.forge.ownModelStatus());
    } catch {
      // Older builds and other platforms may not expose the own-model trainer.
    }
  };

  useEffect(() => {
    void refreshStatus();
    void refreshChat();
    void refreshOwnModel();
    void refreshMonitor();
    const statuses = window.setInterval(() => {
      void refreshStatus();
      void refreshOwnModel();
    }, 2_000);
    const chatStatuses = window.setInterval(() => void refreshChat(), 4_000);
    const savedHistory = window.setInterval(() => {
      void refreshMonitor();
      void refreshOwnModel();
    }, 10_000);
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

  const openOwnModelFolder = async () => {
    setModelMessage(null);
    try {
      const result = await sf.forge.openOwnModelFolder();
      setModelMessage({
        ok: result.ok,
        text: result.ok ? `Opened the Forge V1.0 model folder: ${result.path}` : result.message || "Could not open the Forge V1.0 model folder.",
      });
    } catch (problem) {
      setModelMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    }
  };

  const trainOwnModel = async () => {
    setModelMessage(null);
    try {
      const result = await sf.forge.trainOwnModel();
      setModelMessage({ ok: result.ok, text: result.message });
      void refreshOwnModel();
    } catch (problem) {
      setModelMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    }
  };

  const cancelOwnModelTraining = async () => {
    setModelMessage(null);
    try {
      setOwnModel(await sf.forge.cancelOwnModelTraining());
      setModelMessage({ ok: true, text: "Stopping Forge V1.0 training. The active checkpoint stays in place." });
    } catch (problem) {
      setModelMessage({ ok: false, text: problem instanceof Error ? problem.message : String(problem) });
    }
  };

  if (!status) {
    return (
      <section className="training-monitor" aria-label="Trainer">
        <header className="tm-head">
          <div>
            <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> MODEL TRAINING</div>
            <h1 className="tm-title">Model training</h1>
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
            <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> MODEL TRAINING</div>
            <h1 className="tm-title">Model training</h1>
            <p className="tm-sub">Automatic 3D training, the Forge V1.0 model and Local AI need Windows x64. Free remote models work here.</p>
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
        <OwnModelCard
          model={ownModel}
          chat={chat}
          busy={busy !== null}
          windowsOnly
          message={modelMessage}
          onOpenFolder={() => void openOwnModelFolder()}
          onTrain={() => void trainOwnModel()}
          onCancel={() => void cancelOwnModelTraining()}
        />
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
  const targets = status.targets ?? { forge: true, chat: true };
  // Chat-only automatic training: the card shows chat lessons, own-model steps, loss and quality
  // instead of 3D progress, and never claims to prepare a 3D corpus that this mode does not use.
  const chatOnly = targets.chat !== false && targets.forge === false;
  const lastPoint = status.history[status.history.length - 1] ?? null;
  const shownSteps = running ? status.steps : status.steps || lastPoint?.step || 0;
  const shownLoss = status.loss ?? lastPoint?.loss ?? null;
  const progress = status.target > 0
    ? Math.max(0, Math.min(100, (shownSteps / status.target) * 100))
    : chatOnly && !running && status.lastExitCode === 0 ? 100 : 0;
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
  const teacherMode = chat?.teacherMode ?? "best";
  const coreCount = Math.max(1, navigator.hardwareConcurrency || 8);
  const cpuThreadChoices = Array.from({ length: Math.min(coreCount, 16) }, (_, index) => index + 1);
  if (coreCount > 16) cpuThreadChoices.push(coreCount);

  return (
    <section className="training-monitor" aria-labelledby="training-title">
      <header className="tm-head">
        <div className="grow-min">
          <div className="tm-eyebrow">STUDIOFORGE LABS <span> / </span> MODEL TRAINING</div>
          <div className="tm-title-row">
            <h1 id="training-title" className="tm-title">Model training</h1>
            <span className={`tm-status ${status.enabled ? "on" : ""}`} role="status">
              <span className={`tm-dot ${running ? "on" : ""}`} aria-hidden="true" />
              {statusLabel(status)}
            </span>
          </div>
          <p className="tm-sub">
            Train StudioForge's own models on this PC. {FORGE_CHAT_TARGET_NAME} is the local chat model:
            it learns from finished chats, uses multi_edit and internet search, and trains in automatic
            passes. {FORGE_3D_NAME} trains the 3D modeler on local scenes.
          </p>
        </div>
        <div className="tm-actions">
          <button type="button" className="btn" onClick={() => void sf.monitor.reveal("contribute")}>
            <Icon name="folder" size={14} />Trainer folder
          </button>
        </div>
      </header>

      {error && <div className="tm-error error-text small">{error}</div>}

      <OwnModelCard
        model={ownModel}
        chat={chat}
        busy={busy !== null}
        autoTrainOn={status.enabled && targets.chat !== false}
        message={modelMessage}
        onOpenFolder={() => void openOwnModelFolder()}
        onTrain={() => void trainOwnModel()}
        onCancel={() => void cancelOwnModelTraining()}
      />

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
          {chatOnly ? (
            <>
              <div className="tm-stat">
                <div className="tm-stat-label">{running ? "Current pass" : "Chat lessons"}</div>
                <div className="tm-stat-value">
                  {running
                    ? (status.target > 0 ? status.steps.toLocaleString() : "…")
                    : (chat?.chatLessons ?? 0).toLocaleString()}
                </div>
                <div className="tm-stat-note">
                  {running
                    ? status.target > 0
                      ? `of ${status.target.toLocaleString()} own-model steps`
                      : "rebuilding chat memory"
                    : `${(chat?.teacherCurated ?? 0).toLocaleString()} refined by ${chat?.teacherModel || "the Chat teacher"}`}
                </div>
              </div>
              <div className="tm-stat">
                <div className="tm-stat-label">Loss</div>
                <div className="tm-stat-value">{running && shownLoss != null ? shownLoss.toFixed(2) : "—"}</div>
                <div className="tm-stat-note">{running ? "current batch" : "own-model training loss"}</div>
              </div>
              <div className="tm-stat">
                <div className="tm-stat-label">Chat quality</div>
                <div className="tm-stat-value">{chat ? `${chat.quality}%` : "—"}</div>
                <div className="tm-stat-note">{chat ? `over ${chat.checks} reference prompts` : "waiting for chat memory"}</div>
              </div>
              <div className="tm-stat">
                <div className="tm-stat-label">Speed</div>
                <div className="tm-stat-value">{running && status.rate > 0 ? status.rate.toFixed(1) : "—"}</div>
                <div className="tm-stat-note">
                  {running
                    ? `steps/s · ${status.cpuThreads} CPU thread${status.cpuThreads === 1 ? "" : "s"}`
                    : "steps/s"}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="tm-stat">
                <div className="tm-stat-label">{running || !lastPoint ? "Current pass" : "Last pass"}</div>
                <div className="tm-stat-value">{shownSteps.toLocaleString()}</div>
                <div className="tm-stat-note">
                  {status.target > 0
                    ? `of ${status.target.toLocaleString()} steps`
                    : running
                      ? "preparing corpus"
                      : lastPoint
                        ? "last recorded step"
                        : "no 3D pass yet"}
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
            </>
          )}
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
                  chat memory and the Forge V1.0 own model that answer chat. They train separately.
                  Forge 3D and Forge V1.0 chat stay on this PC; the chat teacher uses Local AI by
                  default, or Best keyless AI when you pick it.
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
                  <small>The Forge V1.0 local model and its chat memory. Always learns from finished chats, even when this target is off. Turn it on to refine lessons with the Chat teacher, train Forge V1.0 in automatic passes, and show model progress here.</small>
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
