import { useEffect, useState } from "react";
import { LeaderboardBoard, type LeaderboardRow } from "./LeaderboardBoard";

type Entry = { id: string; name: string; avatar: string; gpu: string; steps: number; updated: string; me: boolean };
const sf = window.sf;

/** Leaderboards → training board: PCs ranked by the steps behind their shared model. */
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
  const rows: LeaderboardRow[] | null = entries === null
    ? null
    : entries.map((entry) => ({
        id: entry.id,
        name: entry.name,
        avatar: entry.avatar,
        meta: entry.gpu && entry.gpu !== "unknown GPU" ? entry.gpu : "Contributor",
        value: entry.steps.toLocaleString(),
        unit: "steps",
        me: entry.me,
      }));

  return (
    <LeaderboardBoard
      id="training-board-title"
      title="Training"
      subtitle="Forge 3D steps"
      icon="trophy"
      badge={
        <span className={`tm-chip ${rank ? "on" : ""}`}>
          {rank ? `You're #${rank}` : signedIn ? "No passes yet" : "Sign in to join"}
        </span>
      }
      rows={rows}
      loadingText="Loading training…"
      emptyText={signedIn ? "No training passes yet." : "Sign in and finish a training pass."}
    />
  );
}
