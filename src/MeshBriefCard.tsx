import { useState } from "react";
import { Icon } from "./icons";

export type MeshReasoningData = {
  status: "ready" | "needs-clarification";
  confidence: number;
  evidence: string;
  assumptions: string[];
  checks: string[];
  concerns: string[];
  clarification?: string;
};

export type MeshBriefData = {
  subject: string;
  category: string;
  identity: string;
  style: string;
  construction: string[];
  look: string[];
  avoid: string[];
  workflow: Array<{ title: string; direction: string }>;
  finish: { metallic: number; roughness: number; note: string };
  summary: string;
  referencePrompt: string;
  learned: number;
  reasoning: MeshReasoningData;
  quadruped?: boolean;
};

type TeachStatus = { ok: boolean; message: string } | null;

export function MeshBriefCard({ brief, meshId }: { brief: MeshBriefData; meshId?: string }) {
  const [mode, setMode] = useState<"idle" | "correct">("idle");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState<"approved" | "corrected" | null>(null);
  const [status, setStatus] = useState<TeachStatus>(null);
  const ready = brief.reasoning.status === "ready";

  const teach = async (verdict: "approved" | "corrected") => {
    if (!meshId || saving) return;
    setSaving(verdict);
    setStatus(null);
    try {
      const result = await window.sf.mesh.teach({ id: meshId, verdict, notes: verdict === "corrected" ? notes.trim() : "" });
      setStatus({ ok: result.ok, message: result.message });
      if (result.ok) {
        setMode("idle");
        setNotes("");
      }
    } catch (error) {
      setStatus({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className="mesh-brief" aria-label={ready ? "What the AI reasoned before building" : "What the AI needs before building"}>
      <header className="mesh-brief-head">
        <div>
          <span className="mesh-brief-eyebrow">Reasoned read</span>
          <strong>{brief.subject}</strong>
          <span className="mesh-brief-category">{brief.category}</span>
        </div>
        {brief.learned > 0 && <span className="mesh-brief-learned">Using {brief.learned} taught example{brief.learned === 1 ? "" : "s"}</span>}
      </header>

      <div className={`mesh-brief-reasoning ${ready ? "ready" : "blocked"}`}>
        <div className="mesh-brief-reasoning-head">
          <span className={`mesh-brief-reasoning-status ${ready ? "ready" : "blocked"}`}>{ready ? "Ready to build" : "Needs one detail"}</span>
          <code>{Math.round(brief.reasoning.confidence * 100)}% confidence</code>
        </div>
        <p className="mesh-brief-reasoning-evidence">{brief.reasoning.evidence}</p>
        {!ready && brief.reasoning.clarification && (
          <p className="mesh-brief-reasoning-clarification" role="status">{brief.reasoning.clarification}</p>
        )}
        <details className="mesh-brief-reasoning-details" open>
          <summary>Assumptions and constraints <span>{brief.reasoning.checks.length} checks</span></summary>
          <div className="mesh-brief-reasoning-grid">
            <div>
              <h4>Assumptions</h4>
              <ul>{brief.reasoning.assumptions.map((line, index) => <li key={`${line}-${index}`}>{line}</li>)}</ul>
            </div>
            <div>
              <h4>What it will enforce</h4>
              <ul>{brief.reasoning.checks.map((line, index) => <li key={`${line}-${index}`}>{line}</li>)}</ul>
            </div>
          </div>
          {brief.reasoning.concerns.length > 0 && (
            <div className="mesh-brief-reasoning-concerns">
              <h4>Concerns</h4>
              <ul>{brief.reasoning.concerns.map((line, index) => <li key={`${line}-${index}`}>{line}</li>)}</ul>
            </div>
          )}
        </details>
        <small className="mesh-brief-reasoning-note">Checks are constraints, not a visual proof of the mesh.</small>
      </div>

      <p className="mesh-brief-identity">{brief.identity}</p>
      <div className="mesh-brief-finish">
        <span>Finish</span>
        <strong>{brief.finish.note}</strong>
        <code>M {brief.finish.metallic.toFixed(2)} · R {brief.finish.roughness.toFixed(2)}</code>
      </div>
      <details className="mesh-brief-plan" open>
        <summary>Modeler's build plan <span>{brief.workflow.length} passes</span></summary>
        <ol>
          {brief.workflow.map((stage, index) => (
            <li key={`${stage.title}-${index}`}>
              <strong>{stage.title}</strong>
              <span>{stage.direction}</span>
            </li>
          ))}
        </ol>
      </details>
      <div className="mesh-brief-grid">
        <div>
          <h3>Construction direction</h3>
          <ul>{brief.construction.slice(0, 4).map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
        <div>
          <h3>Look direction</h3>
          <ul>{brief.look.slice(0, 4).map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      </div>
      <details className="mesh-brief-avoid">
        <summary>What it will avoid</summary>
        <div>{brief.avoid.join(" · ")}</div>
      </details>

      {ready && meshId && (
        <>
          <div className="mesh-brief-teach">
            <span>Optional correction</span>
            <div className="mesh-brief-actions">
              <button type="button" className="mesh-brief-approve" disabled={!!saving || status?.ok} onClick={() => void teach("approved")}>
                <Icon name={saving === "approved" ? "loader" : "check"} size={13} />{saving === "approved" ? "Saving…" : "This is right"}
              </button>
              <button type="button" className="mesh-brief-correct" disabled={!!saving || status?.ok} onClick={() => setMode(mode === "correct" ? "idle" : "correct")}>
                <Icon name="pencil" size={13} />Needs changes
              </button>
            </div>
          </div>
          {mode === "correct" && (
            <div className="mesh-brief-correction">
              <label htmlFor={`mesh-correction-${meshId}`}>What should it change next time?</label>
              <textarea
                id={`mesh-correction-${meshId}`}
                value={notes}
                maxLength={400}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="e.g. make the wings larger, keep the snout short, use darker wood…"
                disabled={!!saving}
              />
              <button type="button" disabled={!notes.trim() || !!saving} onClick={() => void teach("corrected")}>
                <Icon name={saving === "corrected" ? "loader" : "upload"} size={13} />{saving === "corrected" ? "Teaching…" : "Teach correction"}
              </button>
            </div>
          )}
          {status && <div className={`mesh-brief-status ${status.ok ? "ok" : "error"}`} role="status">{status.message}</div>}
          <small className="mesh-brief-note">Saved locally for similar prompts; does not retrain model weights.</small>
        </>
      )}
    </section>
  );
}
