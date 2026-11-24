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

  return (
    <section className="tm-card tm-prompt" aria-labelledby="prompt-training-title">
      <div className="tm-card-head">
        <div>
          <h2 id="prompt-training-title" className="tm-card-title">Prompt training</h2>
          <p className="tm-prompt-invite">
            Are you not getting what you want? Then you could train it to what you want.
          </p>
          <p className="tm-card-sub">
            Type the wording you want it to learn. StudioForge builds a target from that prompt,
            finds the closest corpus scenes, and runs one focused pass. The next automatic pass
            returns to normal training.
          </p>
        </div>
        <span className={`tm-chip ${focusActive ? "on" : ""}`}>{focusActive ? "Focused" : "One pass"}</span>
      </div>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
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
          style={{ flex: "1 1 280px", minWidth: 0 }}
        />
        <button
          type="button"
          className="btn primary"
          disabled={busy || prompt.trim().length < 3}
          onClick={() => void start()}
        >
          <Icon name={busy ? "loader" : status.running ? "refresh" : "play"} size={14} />{busy ? "Preparing…" : status.running ? "Restart for this prompt" : "Train this prompt"}
        </button>
      </div>

      <p className="tm-card-sub" style={{ marginTop: 8 }}>
        {status.enabled
          ? "A prompt pass can replace the running pass; automatic training resumes afterwards."
          : "Prompt training runs one focused pass even while automatic training is off."}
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
      {status.running && (
        <p className="tm-card-sub" style={{ marginTop: 8 }}>
          A pass is running now. Starting a prompt pass restarts it; its last saved checkpoint stays.
        </p>
      )}
    </section>
  );
}
