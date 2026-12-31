import { memo, useEffect, useRef, useState } from "react";
import { Markdown } from "./Markdown";
import { Icon } from "./icons";
import { useCopyFeedback } from "./useCopyFeedback";
import { errorTitle, explainError, type ErrorCause } from "../electron/errorCause";
import { FindExcerpt, MarkedText } from "./chat/FindExcerpt";
import type { MessageMatch } from "./chat/chatTranscript";
import { ASSISTANT_NAME } from "./chat/assistantIdentity";

const SOURCE_LABEL: Record<ErrorCause["source"], string> = {
  provider: "Model provider",
  network: "Connection",
  studio: "Studio",
  app: "This app",
  unknown: "Unknown",
};

export type ToolRun = {
  id: string;
  name: string;
  label?: string;
  status: "running" | "ok" | "failed";
  detail?: string;
  /** A viewport capture from Studio, shown so the user sees what the model was shown. */
  image?: string;
  /** The saved PNG for a generated image asset; the transcript keeps this instead of the preview. */
  imagePath?: string;
  /** decal, texture, icon or ui, for the caption on a generated asset. */
  imageKind?: string;
  /** A locally generated sound, previewed from the app (never uploaded). */
  audioPath?: string;
  audioKind?: string;
  audioDuration?: number;
  startedAt?: number;
  endedAt?: number;
};

export type Usage = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };

export type TurnData = {
  content: string;
  error?: boolean;
  /** Kept separately so a failed request does not erase the response already received. */
  errorMessage?: string;
  /** "busy" only when the provider explicitly asked the user to retry later. */
  errorCode?: string;
  /** The provider's wait in seconds, so the error card can show Busy · 47s. */
  errorRetrySeconds?: number;
  /** A durable note when the reply came from a fallback provider. */
  notice?: string;
  stopped?: boolean;
  reasoning?: string;
  tools?: ToolRun[];
  usage?: Usage;
  startedAt?: number;
  endedAt?: number;
};

/** "4s", "1m 12s". Shared with the composer status line. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
}

function toolTime(t: ToolRun, now: number): string | null {
  if (!t.startedAt) return null;
  return formatDuration((t.endedAt ?? now) - t.startedAt);
}

/** Loads the WAV only when the reader asks for it; transcript storage keeps just the path. */
function RunAudio({ tool }: { tool: ToolRun }) {
  const [src, setSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!tool.audioPath) return null;
  const load = async () => {
    if (src || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await window.sf.sound.read(tool.audioPath!);
      if (!result.ok || !result.dataUrl) throw new Error(result.message || "The sound could not be read.");
      setSrc(result.dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="run-audio">
      <div className="run-audio-head">
        <span>
          {tool.audioKind ?? "sound"}{tool.audioDuration ? ` · ${tool.audioDuration.toFixed(2)}s` : ""}
        </span>
        <span className="run-audio-actions">
          {!src && (
            <button type="button" className="btn ghost small-btn" onClick={() => void load()} disabled={busy}>
              <Icon name="play" size={13} />{busy ? "Loading…" : "Preview"}
            </button>
          )}
          <button type="button" className="btn ghost small-btn" onClick={() => void window.sf.sound.open(tool.audioPath!)}>
            <Icon name="external" size={13} />Open player
          </button>
          <button type="button" className="btn ghost small-btn" onClick={() => void window.sf.sound.reveal(tool.audioPath!)}>
            <Icon name="folder" size={13} />Show file
          </button>
        </span>
      </div>
      {src && <audio controls autoPlay src={src} />}
      {error && <span className="run-audio-error">{error}</span>}
    </div>
  );
}

/** A generated image asset is part of the answer: shown at a useful size, not folded into the log. */
function RunAsset({ tool }: { tool: ToolRun }) {
  const [loaded, setLoaded] = useState("");
  const [error, setError] = useState("");
  const path = tool.imagePath;
  const src = tool.image ?? loaded;

  useEffect(() => {
    // The live turn already carries a preview; an older transcript reloads it from the saved PNG.
    if (tool.image || !path) return;
    let live = true;
    setError("");
    window.sf.image.preview(path)
      .then((result) => {
        if (!live) return;
        if (result.ok && result.dataUrl) setLoaded(result.dataUrl);
        else setError(result.message || "The image could not be loaded.");
      })
      .catch((err) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [tool.image, path]);

  const run = async (action: "open" | "reveal") => {
    if (!path) return;
    const result = await window.sf.image[action](path);
    if (!result.ok && result.message) setError(result.message);
  };

  return (
    <figure className="turn-asset">
      <button
        type="button"
        className="turn-asset-frame"
        onClick={() => void run("open")}
        disabled={!path}
        title={path ? `Open the full-size image: ${path}` : "Generated image"}
      >
        {src
          ? <img src={src} alt={`Generated ${tool.imageKind ?? "image"}`} />
          : <span className="turn-asset-empty">{error || "Loading preview…"}</span>}
      </button>
      <figcaption className="turn-asset-meta">
        <span className="turn-asset-kind">{tool.imageKind ?? "image"}</span>
        {path && (
          <span className="turn-asset-actions">
            <button type="button" className="btn ghost small-btn" onClick={() => void run("open")}>
              <Icon name="external" size={12} />Open
            </button>
            <button type="button" className="btn ghost small-btn" onClick={() => void run("reveal")}>
              <Icon name="folder" size={12} />Show file
            </button>
          </span>
        )}
      </figcaption>
      {error && src && <span className="turn-asset-error">{error}</span>}
    </figure>
  );
}

function tokenLabel(usage?: Usage): string | null {
  if (!usage) return null;
  const out = usage.completion_tokens;
  const input = usage.prompt_tokens;
  if (out === undefined && input === undefined) return null;
  if (out !== undefined && input !== undefined) return `${input.toLocaleString()} in · ${out.toLocaleString()} out`;
  return `${(out ?? input ?? 0).toLocaleString()} tokens`;
}

function TurnInner({ data, streaming, now, onRetry, onSwitchModel, onConnectStudio, onBranch, messageIndex, findMatch, keepLiveWorkOpen = false }: { data: TurnData; streaming: boolean; now: number; onRetry?: () => void; onSwitchModel?: () => void; onConnectStudio?: () => void; onBranch?: (index: number) => void; messageIndex?: number; findMatch?: MessageMatch; keepLiveWorkOpen?: boolean }) {
  const tools = data.tools ?? [];
  // Generated images belong in the reply itself; captures stay attached to the step that took them.
  const assets = tools.filter((t) => t.name === "generate_image" && t.status === "ok" && (t.image || t.imagePath));
  const hasDetails = Boolean(data.reasoning) || tools.length > 0;
  // The disclosure controls the job log, never the answer: a finished reply always stays readable.
  // Live turns start open; turns restored from history start folded so the transcript stays short.
  const [open, setOpen] = useState(streaming);
  const { state: copied, copy } = useCopyFeedback(() => data.content);
  const [showThought, setShowThought] = useState(true);
  const [openTools, setOpenTools] = useState<Record<string, boolean>>({});
  // A reader who opens or closes the log keeps that choice when the reply finishes.
  const touched = useRef(false);
  const wasStreaming = useRef(streaming);
  // The startedAt of the reply that streamed on this instance. It tells a live Forge V1.0 reply
  // apart from a saved turn that takes the same list position when the reader opens another chat.
  const liveStartedAt = useRef<number | null>(null);
  if (streaming) liveStartedAt.current = data.startedAt ?? null;

  useEffect(() => {
    if (wasStreaming.current && !streaming && hasDetails && !touched.current) {
      // Forge V1.0 is StudioForge's own local model: its live reply keeps its thinking and steps
      // open after it ends, so the reader always sees what it did. Saved history stays folded.
      const liveForge = keepLiveWorkOpen && liveStartedAt.current !== null && liveStartedAt.current === data.startedAt;
      if (!liveForge) setOpen(false);
    }
    if (!streaming) liveStartedAt.current = null;
    wasStreaming.current = streaming;
  }, [streaming, hasDetails, keepLiveWorkOpen, data.startedAt]);

  // Find must reveal what it found: open the work log, the matching thought, and the matching
  // tool detail. The evidence strip stays visible even for hits in otherwise collapsed records.
  const findKey = findMatch?.key ?? "";
  useEffect(() => {
    if (!findMatch) return;
    setOpen(true);
    if (findMatch.fields.includes("reasoning")) setShowThought(true);
    if (findMatch.toolIndices.length > 0) {
      setOpenTools((previous) => {
        const next = { ...previous };
        for (const index of findMatch.toolIndices) {
          const tool = tools[index];
          if (tool) next[tool.id] = true;
        }
        return next;
      });
    }
  }, [findKey]);

  const elapsed = data.startedAt ? (data.endedAt ?? now) - data.startedAt : 0;
  // "Worked for 0s" is noise on an instant reply.
  const duration = data.startedAt && elapsed >= 1000 ? formatDuration(elapsed) : null;
  const steps = tools.length;
  const verb = streaming ? "Working" : data.error ? "Stopped" : data.stopped ? (duration ? "Stopped after" : "Stopped") : "Worked";
  const durationText = duration ? (data.stopped && !data.error ? ` ${duration}` : ` for ${duration}`) : "";
  const stoppedCommand = tools.some((t) => t.status === "failed" && /a command already running may still finish/i.test(t.detail ?? ""));
  const usageText = tokenLabel(data.usage);
  const cause = data.error ? explainError(data.errorMessage ?? data.content, data.errorRetrySeconds) : null;
  const failureTitle = errorTitle(cause, data.errorCode);

  const details = (
    <div className="turn-details">
      {data.reasoning && (
        <div className="thought">
          <button type="button" className="thought-head" aria-expanded={showThought} onClick={() => setShowThought((v) => !v)}>
            <span className="thought-spark" aria-hidden="true">✦</span>
            <span>Thought{streaming && !data.content ? "…" : ""}</span>
            <span className={`thought-chev ${showThought ? "on" : ""}`} aria-hidden="true">›</span>
          </button>
          {showThought && (
            <div className="thought-text">
              <MarkedText text={data.reasoning} terms={findMatch?.fields.includes("reasoning") ? findMatch.terms : []} />
            </div>
          )}
        </div>
      )}

      {steps > 0 && (
        <div className="run-list" aria-label="Steps taken">
          {tools.map((t, toolIndex) => {
            // A capture is evidence, so it is shown without the reader having to expand the step.
            const isOpen = openTools[t.id] ?? (t.status === "failed" || Boolean(t.image));
            const time = toolTime(t, now);
            return (
              <div key={t.id} className={`run ${t.status}`}>
                <button
                  type="button"
                  className="run-row"
                  aria-expanded={isOpen}
                  onClick={() => setOpenTools((v) => ({ ...v, [t.id]: !isOpen }))}
                >
                  <span className={`run-icon ${t.status}`} aria-hidden="true">
                    {t.status === "running" ? <span className="run-spin" /> : t.status === "ok" ? "✓" : "!"}
                  </span>
                  <span className="run-main">
                    <span className="run-label">{t.label ?? "Studio skill"}</span>
                    <span className="run-name">{t.name}</span>
                  </span>
                  {time && <span className="run-time">{time}</span>}
                  <span className={`run-chev ${isOpen ? "on" : ""}`} aria-hidden="true">›</span>
                </button>
                {isOpen && (
                  <div className="run-detail">
                    {t.status === "running"
                      ? <MarkedText text={t.detail ?? (
                          t.name === "load_skill"
                            ? "Loading skill instructions…"
                            : t.name === "rig_3d_model"
                              ? "Building the segmented rig and inserting it in Studio…"
                              : t.name === "generate_3d_model"
                                ? "Building a 3D model on this PC…"
                                : t.name === "edit_3d_model"
                                  ? "Editing the 3D model with words on this PC…"
                                  : t.name === "generate_sound"
                                  ? "Designing and rendering the WAV on this PC…"
                                  : t.name === "build_ui"
                                    ? "Building the ScreenGui in Studio…"
                            : "Running tool…"
                        )} terms={findMatch?.toolIndices.includes(toolIndex) ? findMatch.terms : []} />
                      : <MarkedText text={t.detail ?? "No output recorded."} terms={findMatch?.toolIndices.includes(toolIndex) ? findMatch.terms : []} />}
                    {t.audioPath && <RunAudio tool={t} />}
                    {t.image && t.name !== "generate_image" && (
                      <a className="run-shot" href={t.image} target="_blank" rel="noreferrer" title="Open the capture">
                        <img src={t.image}               alt="Generated image or viewport capture" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const answer = (
    <>
      {data.notice && (
        <div className="turn-notice" role="status">{data.notice}</div>
      )}
      {data.stopped && (
        <div className="muted small" role="status">
          {/* The turn header already says "Stopped" (and how long it ran), so this line explains
              the consequence instead of repeating the verb. */}
          {stoppedCommand
            ? "A command may still be running — check its result before retrying."
            : "The reply ended early. Nothing is still running."}
          {!streaming && onRetry && <button className="btn ghost small-btn" onClick={onRetry}><Icon name="play" size={13} />Continue safely</button>}
        </div>
      )}
      {data.error && cause && (
        <div className="turn-error" role="alert">
          <div className="turn-error-title">{failureTitle}</div>
          <div className="turn-cause">
            <div className="turn-cause-head">
              <span className="turn-cause-source">{SOURCE_LABEL[cause.source]}</span>
              <span className="turn-cause-title">{cause.cause}</span>
            </div>
            <div className="turn-cause-next">{cause.next}</div>
          </div>
          <details className="turn-error-raw">
            <summary>Raw error</summary>
            <div className="turn-error-body">{data.errorMessage ?? data.content}</div>
          </details>
          {!streaming && (onRetry || (onSwitchModel && (cause.source === "provider" || cause.source === "unknown")) || (onConnectStudio && cause.connectStudio)) && (
            <div className="turn-error-actions">
              {onConnectStudio && cause.connectStudio && (
                <button className="btn small-btn" onClick={onConnectStudio}>
                  <Icon name="plug" size={13} />Connect Studio
                </button>
              )}
              {onRetry && (
                <button className="btn small-btn" onClick={onRetry}>
                  <Icon name={data.tools?.length ? "play" : "refresh"} size={13} />{data.tools?.length ? "Continue safely" : "Retry"}
                </button>
              )}
              {onSwitchModel && (cause.source === "provider" || cause.source === "unknown") && (
                <button className="btn ghost small-btn" onClick={onSwitchModel}>
                  <Icon name="sliders" size={13} />Choose another model
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {data.content && (!data.error || data.errorMessage) ? (
        <div className={`turn-text ${streaming ? "live" : ""}`}>
          <Markdown text={data.content} />
        </div>
      ) : streaming ? (
        <div className="turn-skeleton" aria-label="Waiting for the model" role="status">
          <span />
          <span />
          <span />
        </div>
      ) : null}

      {assets.length > 0 && (
        <div className="turn-assets">
          {assets.map((t) => <RunAsset key={t.id} tool={t} />)}
        </div>
      )}

      {!streaming && !data.error && data.content && (
        <div className="turn-actions">
          <button
            className="btn ghost small-btn"
            onClick={() => void copy()}
          >
            <Icon name={copied === "ok" ? "check" : "copy"} size={13} />{copied === "ok" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy reply"}
          </button>
          {onRetry && !data.stopped && !(data.tools?.length) && (
            <button className="btn ghost small-btn" onClick={onRetry}>
              <Icon name="refresh" size={13} />Regenerate
            </button>
          )}
          {onBranch && messageIndex !== undefined && (
            <button
              className="btn ghost small-btn"
              onClick={() => onBranch(messageIndex)}
              title="Start a new chat from this reply; this conversation stays untouched"
            >
              <Icon name="layers" size={13} />Branch
            </button>
          )}
          {usageText && (
            <span className="turn-usage" title="Tokens counted by the provider for this reply">
              {usageText}
            </span>
          )}
        </div>
      )}
    </>
  );

  return (
    <div className={`turn ${hasDetails ? "" : "plain"}`}>
      {findMatch && <FindExcerpt match={findMatch} />}
      {hasDetails && (
        <button
          type="button"
          className="turn-head"
          aria-expanded={open}
          onClick={() => {
            touched.current = true;
            setOpen((v) => !v);
          }}
        >
          <span className="turn-mark" aria-hidden="true"><Icon name="sparkles" size={13} /></span>
          <span className="turn-title">
            {ASSISTANT_NAME} · {verb}
            {durationText}
            {steps > 0 ? ` · ${steps} step${steps === 1 ? "" : "s"}` : ""}
          </span>
          <span className="turn-chevron" aria-hidden="true">⌄</span>
        </button>
      )}
      <div className="turn-body">
        {hasDetails && open && details}
        {answer}
      </div>
    </div>
  );
}

/**
 * Streaming re-renders the thread many times a second. Only the live turn changes, and the shared
 * clock only matters while it streams, so a finished turn is never re-rendered for a new timestamp.
 */
export const Turn = memo(TurnInner, (a, b) => {
  if (a.data !== b.data || a.streaming !== b.streaming || a.onRetry !== b.onRetry || a.onSwitchModel !== b.onSwitchModel || a.onConnectStudio !== b.onConnectStudio || a.onBranch !== b.onBranch || a.messageIndex !== b.messageIndex || a.findMatch?.key !== b.findMatch?.key || a.keepLiveWorkOpen !== b.keepLiveWorkOpen) return false;
  return !a.streaming || a.now === b.now;
});
