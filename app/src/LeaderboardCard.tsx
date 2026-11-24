import { useEffect, useState } from "react";

type Entry = { id: string; name: string; gpu: string; steps: number; updated: string; me: boolean };
const sf = window.sf;

/** Leaderboards → Contribution leaderboard: PCs ranked by the steps behind their shared model. */
export function LeaderboardCard() {
  const [entries, setEntries] = useState<Entry[] | null>(null);

  useEffect(() => {
    const refresh = async () => {
      try {
        const result = await sf.leaderboard.get();
        setEntries(result.entries);
      } catch {
        setEntries([]);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const mine = entries?.find((entry) => entry.me);
  const rank = mine && entries ? entries.indexOf(mine) + 1 : null;

  return (
    <section className="localai-card" aria-labelledby="leaderboard-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">#1</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="leaderboard-title" className="localai-title">Contribution leaderboard</h3>
            <span className="chip">{rank ? `You're #${rank}` : "No passes yet"}</span>
          </div>
          <p className="localai-sub">
            Most training steps behind the model. This PC appears automatically after a pass, and shared
            <code> run-status.json</code> files from Downloads join the board too. Contributors stay Anonymous
            until they set a name.
          </p>
        </div>
      </div>

      {entries === null && <div className="localai-meta muted small">Reading contributor files…</div>}
      {entries?.length === 0 && (
        <div className="localai-meta muted small">
          No contributor files found yet. A finished contribution pass writes one to the app's private
          contribution folder.
        </div>
      )}

      {entries && entries.length > 0 && (
        <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
          {entries.slice(0, 5).map((entry, index) => (
            <div
              key={entry.id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 10px",
                borderRadius: 10,
                background: entry.me
                  ? "color-mix(in srgb, var(--accent) 12%, transparent)"
                  : "var(--theme-hover)",
                border: entry.me
                  ? "1px solid color-mix(in srgb, var(--accent) 30%, transparent)"
                  : "1px solid var(--theme-line-soft)",
              }}
            >
              <span style={{ width: 22, fontSize: 12.5, fontWeight: 700, color: index === 0 ? "var(--accent)" : "var(--muted)" }}>
                {index === 0 ? "1" : index + 1}
              </span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 13, fontWeight: 600 }}>
                  {entry.name}
                  {entry.me && <span className="chip" style={{ marginLeft: 6 }}>you</span>}
                </span>
                <span className="muted small" style={{ display: "block" }}>
                  {entry.me && entry.name === "Anonymous" ? "Set a name above to be recognised" : "Contributor"}
                </span>
              </span>
              <span style={{ fontSize: 13, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
                {entry.steps.toLocaleString()}
                <span className="muted small" style={{ fontWeight: 400 }}> steps</span>
              </span>
            </div>
          ))}
        </div>
      )}

      <p className="localai-meta muted small" style={{ marginTop: 10 }}>
        Ranked by the newest model each PC has trained. Anonymous entries never reveal a PC or host name.
      </p>
    </section>
  );
}
