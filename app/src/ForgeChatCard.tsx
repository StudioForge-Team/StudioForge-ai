import { useEffect, useState } from "react";
import type { ForgeChatTrainingStatus } from "../electron/forgeTypes";
import { Icon } from "./icons";
import {
  FORGE_CHAT_BASE_URL,
  FORGE_CHAT_CONTEXT,
  FORGE_CHAT_ENGINE_NAME,
  FORGE_CHAT_MODEL,
  FORGE_CHAT_NAME,
  FORGE_CHAT_PROVIDER,
  FORGE_CHAT_REASONING,
  FORGE_CHAT_REQUEST_CONTEXT,
} from "./chat/forgeChatModel";

const sf = window.sf;

function n(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString() : "0";
}

function when(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "never";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

/**
 * Forge V1.0 is the app's default chat model. It uses the local engine installed on this PC; its
 * memory trainer and default-model action live together here.
 */
export function ForgeChatCard({ onChanged }: { onChanged?: () => void }) {
  const [status, setStatus] = useState<ForgeChatTrainingStatus | null>(null);
  const [current, setCurrent] = useState<{ providerId?: string; model?: string } | undefined>(undefined);
  const [busy, setBusy] = useState<"default" | "rebuild" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = async () => {
    try {
      setStatus(await sf.forge.chatStatus());
    } catch {
      setStatus(null);
    }
    try {
      const settings = await sf.settings.get() as { providerId?: string; model?: string };
      setCurrent({ providerId: settings.providerId, model: settings.model });
    } catch {
      setCurrent(undefined);
    }
  };

  useEffect(() => {
    void refresh();
    const off = sf.forge.onChatChange((next) => setStatus(next));
    return () => { off(); };
  }, []);

  const isDefault = current?.providerId === FORGE_CHAT_PROVIDER && current?.model === FORGE_CHAT_MODEL;

  const makeDefault = async () => {
    setBusy("default");
    setMessage(null);
    try {
      const result = await sf.settings.select({
        providerId: FORGE_CHAT_PROVIDER,
        baseUrl: FORGE_CHAT_BASE_URL,
        model: FORGE_CHAT_MODEL,
        name: FORGE_CHAT_NAME,
        reasoning: FORGE_CHAT_REASONING,
        context: FORGE_CHAT_REQUEST_CONTEXT,
      }) as { ok?: boolean; message?: string };
      if (result?.ok === false) {
        setMessage({ ok: false, text: result.message || `${FORGE_CHAT_NAME} could not be selected.` });
        return;
      }
      setCurrent({ providerId: FORGE_CHAT_PROVIDER, model: FORGE_CHAT_MODEL });
      onChanged?.();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const trainNow = async () => {
    setBusy("rebuild");
    setMessage(null);
    try {
      const result = await sf.forge.retrainChat();
      setStatus(result.status);
      setMessage({ ok: result.ok, text: result.message });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
    }
  };

  const counts = status
    ? `${n(status.examples)} examples · ${n(status.coding)} coding · ${n(status.planning)} planning · ${n(status.speech)} voice · ${n(status.building)} building`
    : "Reading local examples…";

  return (
    <section className="localai-card" aria-labelledby="forge-chat-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">AI</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="forge-chat-title" className="localai-title">{FORGE_CHAT_NAME}</h3>
            <span className={`chip ${isDefault ? "free" : ""}`}>
              {current === undefined ? "Checking…" : isDefault ? "Default model" : "Not selected"}
            </span>
          </div>
          <p className="localai-sub">
            {FORGE_CHAT_NAME} is the app&apos;s default chat model. It runs on the local engine installed on this
            PC. It keeps a 5M local memory budget and has its own voice for coding, planning and explanations.
          </p>
        </div>
      </div>

      <div className="localai-meta muted small">
        {counts}
        {status ? status.files > 0 ? ` · ${status.files} learned game file${status.files === 1 ? "" : "s"}` : " · built-in only" : ""}
        {status && status.chatLessons > 0 ? ` · ${status.chatLessons} chat lesson${status.chatLessons === 1 ? "" : "s"}` : ""}
        {status && status.selectedFiles > 0 ? ` · ${status.selectedFiles} selected` : ""}
        {status?.trainedAt ? ` · trained ${when(status.trainedAt)}` : status ? " · built-in examples only" : ""}
        {status?.trainedAt && status.quality > 0 ? ` · reference match ${status.quality}%` : ""}
        {status && status.quality > 0 && status.previousQuality > status.quality ? ` · previous ${status.previousQuality}%` : ""}
        {status?.trainedAt && status.checks > 0 ? ` · ${status.checks} checks` : ""}
      </div>
      <p className="localai-sub">
        The reference match uses {status?.checks ? `${status.checks} held-out prompts` : "held-out prompts"}. It
        checks the local lookup, not the model weights or answer quality. Files with no scripts or parts
        add no examples. Train now rebuilds only the chat index; Forge 3D does not run.
      </p>
      <div className="localai-meta muted small">
        {Math.round(FORGE_CHAT_CONTEXT / 1_000_000)}M local memory; the local engine reads up to {Math.round(FORGE_CHAT_REQUEST_CONTEXT / 1_000)}K per request.
        {status?.lastSource ? ` Last trained from ${status.lastSource}.` : ""}
      </div>
      <div className="localai-meta muted small">
        Declared engine: {FORGE_CHAT_ENGINE_NAME}. {FORGE_CHAT_NAME} does not fall back to another route.
        {FORGE_CHAT_NAME} accepts a reply only when the route identifies this engine.
      </div>

      {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}

      <div className="localai-actions">
        {current !== undefined && !isDefault && (
          <button type="button" className="btn primary" onClick={() => void makeDefault()} disabled={busy !== null}>
            <Icon name={busy === "default" ? "loader" : "check"} size={14} />
            {busy === "default" ? "Selecting…" : `Use ${FORGE_CHAT_NAME} as default`}
          </button>
        )}
        <button type="button" className="btn primary" onClick={() => void trainNow()} disabled={busy !== null}>
          <Icon name={busy === "rebuild" ? "loader" : "play"} size={14} />
          {busy === "rebuild" ? "Training chat only…" : "Train now"}
        </button>
      </div>

      <p className="localai-sub" style={{ marginTop: 8 }}>
        {FORGE_CHAT_NAME} learns from your finished chats. Each chat becomes a local lesson, and the
        chat index rebuilds by itself. This is local memory, not new neural weights; replies still run
        on this PC with the local engine. No Toolbox or game files are needed.
      </p>
    </section>
  );
}
