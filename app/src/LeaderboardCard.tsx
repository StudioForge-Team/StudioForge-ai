import { useEffect, useState } from "react";
import { Avatar } from "./Avatar";
import { Icon } from "./icons";

type Entry = { id: string; name: string; avatar: string; gpu: string; steps: number; updated: string; me: boolean };
const sf = window.sf;

/** Leaderboards → Contribution leaderboard: PCs ranked by the steps behind their shared model. */
export function LeaderboardCard({ signedIn }: { signedIn: boolean }) {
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
  }, [signedIn]);

  const mine = entries?.find((entry) => entry.me);
  const rank = mine && entries ? entries.indexOf(mine) + 1 : null;

  return (
    <section className="localai-card" aria-labelledby="leaderboard-title">
      <div className="localai-head">
        <div className="localai-mark" aria-hidden="true">#1</div>
        <div className="grow-min">
          <div className="localai-title-row">
            <h3 id="leaderboard-title" className="localai-title">Contribution leaderboard</h3>
            <span className="chip">{rank ? `You're #${rank}` : signedIn ? "No passes yet" : "Sign in to join"}</span>
          </div>
          <p className="localai-sub">
            Most training steps behind the model. This PC appears automatically after a pass once
            you are signed in, and shared <code>run-status.json</code> files from Downloads join the
            board too.
          </p>
        </div>
      </div>

      {entries === null && <div className="localai-meta muted small">Reading contributor files…</div>}
      {entries?.length === 0 && (
        <div className="localai-meta muted small">
          {signedIn
            ? "No contributor files found yet. A finished contribution pass writes one to the app's private contribution folder."
            : "Sign in from Account, then finish a contribution pass to appear here."}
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
                gap: 9,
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
              <Avatar src={entry.avatar} name={entry.name} size={27} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 13, fontWeight: 600 }}>
                  {entry.name}
                  {entry.me && <span className="chip" style={{ marginLeft: 6 }}>you</span>}
                </span>
                <span className="muted small" style={{ display: "block" }}>
                  {entry.me && entry.name === "Anonymous" ? "Set a name in Account to be recognised" : "Contributor"}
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
        Ranked by the newest model each PC has trained. {signedIn ? "Your account profile is shown on this PC's row." : "Signed-out PCs are not listed."}
      </p>

      {!signedIn && (
        <p className="account-note">
          <Icon name="user" size={12} />Open Account to sign in and set the name and photo used here.
        </p>
      )}
    </section>
  );
}
