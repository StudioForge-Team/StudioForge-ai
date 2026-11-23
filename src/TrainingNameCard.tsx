import { useEffect, useState } from "react";
import { Icon } from "./icons";

const sf = window.sf;

/** The public name used on the training leaderboard. Stored on this PC only. */
export function TrainingNameCard() {
  const [name, setName] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void (sf.settings.get() as Promise<{ displayName?: string }>).then((prefs) => {
      if (!alive) return;
      const value = typeof prefs.displayName === "string" ? prefs.displayName : "";
      setName(value);
      setSaved(value);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await sf.settings.setDisplayName({ displayName: name });
      setName(result.displayName);
      setSaved(result.displayName);
      setMessage({
        ok: true,
        text: result.displayName ? `Saved. You appear as ${result.displayName}.` : "Saved. You appear as Anonymous.",
      });
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="localai-card" aria-labelledby="training-name-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">ME</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="training-name-title" className="localai-title">Leaderboard name</h3>
            <span className={`chip ${saved ? "free" : ""}`}>{saved ? "Named" : "Anonymous"}</span>
          </div>
          <p className="localai-sub">
            Shown next to your training speed and on the contribution leaderboard. Leave it blank to stay
            Anonymous; nothing else about this PC is shown.
          </p>
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <input
          className="input"
          value={name}
          maxLength={32}
          placeholder="Anonymous"
          aria-label="Leaderboard name"
          style={{ flex: 1, minWidth: 0 }}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !busy) void save();
          }}
        />
        <button className="btn primary" disabled={busy || name.trim() === saved} onClick={() => void save()}>
          <Icon name={busy ? "loader" : "check"} size={14} />{busy ? "Saving…" : "Save"}
        </button>
      </div>
      {message && <p className={`localai-sub ${message.ok ? "" : "danger"}`}>{message.text}</p>}
      <p className="localai-meta muted small">Stored on this PC. It is only shared when you contribute or share a run-status file.</p>
    </section>
  );
}
