import { useState } from "react";
import { Icon } from "./icons";
import type { ContributionStatus } from "../electron/contribute";

const sf = window.sf;

type Props = {
  status: ContributionStatus;
  onStatus: (status: ContributionStatus) => void;
  onMessage: (message: { ok: boolean; text: string } | null) => void;
};

/**
 * One-off prompt training. The main process turns the prompt into a target shape and the trainer
 * picks matching corpus scenes; this card only collects the wording and reports what was chosen.
 */
export function PromptTrainingCard({ status, onStatus, onMessage }: Props) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);

  const start = async () => {
    const clean = prompt.trim();
    if (clean.length < 3) {
      onMessage({ ok: false, text: "Type a prompt with at least a subject." });
      return;
    }
    setBusy(true);
    onMessage(null);
    try {
      const next = await sf.contribute.focus(clean);
      onStatus(next);
      const accepted = next.focusPrompt === clean || next.running || next.state === "starting";
      onMessage({
        ok: accepted,
        text: next.message || (accepted ? `Prompt pass queued for “${clean}”.` : "The prompt pass did not start."),
      });
    } catch (error) {
      onMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  const focusActive = Boolean(status.focusPrompt) && (status.running || status.state === "starting");
  const forgeTargetOn = status.targets?.forge !== false;

  return (
    <section className="tm-card tm-prompt" aria-labelledby="prompt-training-title">
      <div className="tm-card-head">
        <div>
          <h2 id="prompt-training-title" className="tm-card-title">Prompt training</h2>
          <p className="tm-prompt-invite">Train the exact thing you want.</p>
          <p className="tm-card-sub">
            Type what you want it to learn. StudioForge finds close scenes and runs one focused
            pass. Automatic training resumes afterwards.
          </p>
        </div>
        <span className={`tm-chip ${focusActive ? "on" : ""}`}>{focusActive ? "Focused" : "One pass"}</span>
      </div>

      <div className="tm-prompt-row">
        <input
          className="input"
          value={prompt}
          maxLength={160}
          placeholder="e.g. a red dragon with folded wings"
          aria-label="Prompt to train"
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !busy) void start();
          }}
        />
        <button
          type="button"
          className="btn primary"
          disabled={busy || prompt.trim().length < 3 || !forgeTargetOn}
          onClick={() => void start()}
        >
          <Icon name={busy ? "loader" : status.running ? "refresh" : "play"} size={14} />{busy ? "Preparing…" : status.running ? "Restart for this prompt" : "Train this prompt"}
        </button>
      </div>

      <p className="tm-card-sub tm-prompt-note">
        {!forgeTargetOn
          ? "Turn on Forge 3D training to train a prompt."
          : status.running
            ? "A prompt pass restarts the running pass. The last checkpoint stays."
            : status.enabled
              ? "A prompt pass replaces the running pass. Automatic training resumes after."
              : "Runs one focused pass even while automatic training is off."}
      </p>
      {status.focusPrompt && (
        <div className="tm-prompt-focus">
          <span className="chip">Training target</span>
          <strong>{status.focusPrompt}</strong>
          {status.focusSubject && <span className="muted small"> · {status.focusSubject}</span>}
          {status.focusMatches > 0 && (
            <span className="muted small"> · {status.focusMatches.toLocaleString()} matching scenes</span>
          )}
          {status.focusIou != null && (
            <span className="muted small"> · prompt fit {status.focusIou.toFixed(4)}</span>
          )}
        </div>
      )}
    </section>
  );
}
