import studioforgeIcon from "./assets/studioforge-icon.png";
import { Icon } from "./icons";

type StudioInfo = { status: string; step?: string; message?: string; hint?: string; count?: number };

type Props = {
  model: string;
  providerName: string;
  studio: StudioInfo;
  onChooseModel: () => void;
  onConnectStudio: () => void;
  onOpenStudio: () => void;
  onSkip: () => void;
};

/** First-run checklist shown until a provider and a model are ready. */
export function Onboarding({ model, providerName, studio, onChooseModel, onConnectStudio, onOpenStudio, onSkip }: Props) {
  const modelDone = !!model;
  const studioDone = studio.status === "connected";
  const connecting = studio.status === "connecting";
  const failed = studio.status === "error";

  return (
    <div className="onboard">
      <div className="onboard-head">
        <div className="onboard-logo" aria-hidden="true"><img src={studioforgeIcon} alt="" /></div>
        <div>
          <h1 className="onboard-title">Welcome to StudioForge AI</h1>
          <p className="muted onboard-sub">Choose a free model and connect Studio, then describe the change you want.</p>
        </div>
      </div>

      <ol className="onboard-steps">
        <li className={`onboard-step ${modelDone ? "done" : ""}`}>
          <span className={`step-mark ${modelDone ? "ok" : ""}`} aria-hidden="true">{modelDone ? "✓" : "1"}</span>
          <div className="onboard-body">
            <div className="onboard-step-head">
              <span className="onboard-step-title">Choose a free AI model</span>
              {modelDone && <span className="chip free">Ready</span>}
            </div>
            <div className="muted small">
              {modelDone
                ? `${providerName} · ${model}`
                : "Start keyless with Pollinations or LLM7, or add a free API key for Groq, Gemini or NVIDIA. Ollama and LM Studio run on this PC; Local AI is available on Windows x64. No paid APIs and no billing."}
            </div>
            {!modelDone && (
              <div className="onboard-actions">
                <button className="btn primary small-btn" onClick={onChooseModel}>
                  <Icon name="sparkles" size={14} />Choose a free model
                </button>
              </div>
            )}
          </div>
        </li>

        <li className={`onboard-step ${studioDone ? "done" : ""}`}>
          <span className={`step-mark ${studioDone ? "ok" : ""}`} aria-hidden="true">{studioDone ? "✓" : "2"}</span>
          <div className="onboard-body">
            <div className="onboard-step-head">
              <span className="onboard-step-title">Connect Roblox Studio</span>
              {studioDone && <span className="chip free">Ready</span>}
            </div>
            <div className="muted small">
              {studioDone
                ? `${studio.count ?? 1} Studio window${(studio.count ?? 1) === 1 ? "" : "s"} connected.`
                : connecting
                  ? studio.step ?? "Connecting…"
                  : "Open your place, enable Assistant ⟩ Manage MCP Servers ⟩ \u201cEnable Studio as MCP server\u201d, then connect."}
            </div>

            {failed && (
              <div className="onboard-error" role="alert">
                <div className="error-text small">{studio.message}</div>
                {studio.hint && <div className="muted small">{studio.hint}</div>}
              </div>
            )}

            {!studioDone && (
              <div className="onboard-actions">
                <button className="btn small-btn" onClick={onConnectStudio} disabled={connecting}>
                  <Icon name={connecting ? "loader" : failed ? "refresh" : "plug"} size={14} />{connecting ? "Connecting…" : failed ? "Retry connection" : "Connect Studio"}
                </button>
                <button className="btn ghost small-btn" onClick={onOpenStudio}>
                  <Icon name="panel-right" size={14} />Open Studio panel
                </button>
              </div>
            )}
          </div>
        </li>
      </ol>

      <div className="onboard-foot">
        <span className="muted small">
          {modelDone && studioDone ? "All set — ask for a change below." : `${Number(modelDone) + Number(studioDone)} of 2 connected`}
        </span>
        <button className="btn ghost small-btn" onClick={onSkip}>
          <Icon name="x" size={13} />Skip for now
        </button>
      </div>
    </div>
  );
}
