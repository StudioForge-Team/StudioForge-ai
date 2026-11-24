/**
 * Contribution leaderboard: every PC that writes a run-status.json into Downloads appears here,
 * ranked by the training steps behind its model. There is no server, so a contributor shows up
 * only when their status file is shared onto this machine.
 *
 * Identity is opt-in. A status file contributes a displayName only when its owner set one in
 * Settings → Add-ons; without it the row is Anonymous. This PC's current setting also overrides
 * an older local status file, so changing the name updates the board without waiting for a run.
 */
import fs from "node:fs";
import path from "node:path";
import { ANONYMOUS, normalizeDisplayName } from "./displayName";
import { savedDisplayName } from "./profile";
import { contributeDir, downloadsDir, importsDir, trainerDir } from "./storagePaths";

export type LeaderboardEntry = {
  id: string;
  name: string;
  gpu: string;
  steps: number;
  updated: string;
  me: boolean;
};

const myRunDirs = () => [contributeDir(), importsDir(), trainerDir()].map((dir) => path.resolve(dir).toLowerCase());
const normalizedPath = (file: string) => path.resolve(file).toLowerCase();
const isNewer = (candidate: string, current: string): boolean => {
  const next = Date.parse(candidate);
  if (!Number.isFinite(next)) return false;
  const previous = Date.parse(current);
  return !Number.isFinite(previous) || next > previous;
};

export function contributionLeaderboard(): { entries: LeaderboardEntry[] } {
  const root = downloadsDir();
  const best = new Map<string, LeaderboardEntry>();
  const localDirs = myRunDirs();

  const walk = (dir: string, depth: number) => {
    if (depth < 0) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth - 1);
        continue;
      }
      if (entry.name.toLowerCase() !== "run-status.json") continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
        const steps = Number(parsed.steps ?? 0);
        if (!Number.isFinite(steps) || steps <= 0) continue;
        const me = localDirs.includes(path.dirname(normalizedPath(full)));
        const chosenName = me ? savedDisplayName() : normalizeDisplayName(parsed.displayName);
        const name = chosenName || ANONYMOUS;
        // Anonymous runs stay distinct per file instead of collapsing into one row.
        const id = me ? "this-pc" : chosenName ? `name:${name.toLowerCase()}` : `file:${full.toLowerCase()}`;
        const gpu = String(parsed.gpu ?? "unknown GPU");
        const updated = String(parsed.updated ?? "");
        const current = best.get(id);
        // This PC's newest pass wins even when an older imported run had more steps. Remote entries
        // still compare by steps, which is the leaderboard's actual ranking rule.
        if (!current || (me ? isNewer(updated, current.updated) : steps > current.steps)) {
          best.set(id, { id, name, gpu, steps, updated, me });
        }
      } catch {
        // A half-written status file is skipped; the next poll reads it again.
      }
    }
  };

  walk(root, 3);
  for (const dir of [importsDir(), contributeDir(), trainerDir()]) walk(dir, 0);
  const entries = [...best.values()];
  // A freshly installed model may not have a run-status file yet, and an old status file can
  // predate the model it is meant to describe. Show the model's own step count when it is newer,
  // so the board never ranks this PC by a stale pass.
  const local = localModelEntry();
  if (local) {
    const current = entries.find((entry) => entry.me);
    if (!current) entries.push(local);
    else if (isNewer(local.updated, current.updated)) entries[entries.indexOf(current)] = local;
  }
  return { entries: entries.sort((a, b) => b.steps - a.steps) };
}

function localModelEntry(): LeaderboardEntry | null {
  const file = path.join(contributeDir(), "own-model.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const meta = parsed.meta && typeof parsed.meta === "object" ? parsed.meta as Record<string, unknown> : {};
    const steps = Number(meta.steps ?? 0);
    if (!Number.isFinite(steps) || steps <= 0) return null;
    return {
      id: "this-pc",
      name: savedDisplayName() || ANONYMOUS,
      gpu: "this PC",
      steps,
      updated: new Date(fs.statSync(file).mtimeMs).toISOString(),
      me: true,
    };
  } catch {
    return null;
  }
}
