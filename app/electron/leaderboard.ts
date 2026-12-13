/**
 * Contribution leaderboard: every PC that writes a run-status.json into Downloads appears here,
 * ranked by the training steps behind its model. There is no server, so a contributor shows up
 * only when their status file is shared onto this machine.
 *
 * Identity belongs to the signed-in account. This PC is omitted from both boards while signed
 * out; a signed-in profile supplies the name and avatar. Shared files may also carry a name and
 * an embedded avatar, but they cannot prove who is signed in on the PC that produced them.
 */
import fs from "node:fs";
import path from "node:path";
import { ANONYMOUS } from "./displayName";
import { cleanDisplayName } from "./nameModeration";
import { savedAvatar, savedDisplayName } from "./profile";
import { currentAccount } from "./supabaseSave";
import { contributeDir, downloadsDir, importsDir, trainerDir } from "./storagePaths";

export type LeaderboardEntry = {
  id: string;
  name: string;
  avatar: string;
  gpu: string;
  steps: number;
  updated: string;
  me: boolean;
};

export type DonationStatus = {
  total: number;
  months: Record<string, number>;
};

export type DonationEntry = DonationStatus & {
  id: string;
  name: string;
  avatar: string;
  updated: string;
  me: boolean;
};

const DONATION_FILE = "donation-status.json";
const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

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
  const totals = new Map<string, LeaderboardEntry>();
  const runs = new Map<string, { id: string; name: string; avatar: string; gpu: string; steps: number; updated: string; me: boolean }>();
  const seen = new Set<string>();
  const localDirs = myRunDirs();
  const signedIn = currentAccount() !== null;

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
      const fileKey = normalizedPath(full);
      if (seen.has(fileKey)) continue;
      seen.add(fileKey);
      try {
        const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
        const steps = Number(parsed.steps ?? 0);
        if (!Number.isFinite(steps) || steps <= 0) continue;
        const me = localDirs.includes(path.dirname(normalizedPath(full)));
        // Being on the board requires an account. Shared files from other PCs still appear, but
        // this PC's own run is omitted until its owner signs in.
        if (me && !signedIn) continue;
        const chosenName = me ? savedDisplayName() : cleanDisplayName(parsed.displayName);
        const name = chosenName || ANONYMOUS;
        // Profile photos are owner-only; shared files cannot prove which account produced them.
        const avatar = me ? savedAvatar() : "";
        // Anonymous runs stay distinct per file instead of collapsing into one row.
        const id = me ? "this-pc" : chosenName ? `name:${name.toLowerCase()}` : `file:${full.toLowerCase()}`;
        const gpu = String(parsed.gpu ?? "unknown GPU");
        const updated = String(parsed.updated ?? "");
        // A copied status file has the same run start. Count the run once, at its highest step.
        const started = String(parsed.started ?? "");
        const runKey = `${id}|${started || full.toLowerCase()}`;
        const known = runs.get(runKey);
        if (!known) {
          runs.set(runKey, { id, name, avatar, gpu, steps, updated, me });
        } else {
          const newer = isNewer(updated, known.updated);
          known.steps = Math.max(known.steps, steps);
          if (newer) {
            known.updated = updated;
            known.gpu = gpu;
          }
        }
      } catch {
        // A half-written status file is skipped; the next poll reads it again.
      }
    }
  };

  walk(root, 3);
  for (const dir of [importsDir(), contributeDir(), trainerDir()]) walk(dir, 0);
  for (const run of runs.values()) {
    const current = totals.get(run.id);
    // The board shows all training a contributor did, so each distinct run adds its steps.
    if (!current) {
      totals.set(run.id, { ...run });
    } else {
      current.steps += run.steps;
      if (isNewer(run.updated, current.updated)) {
        current.updated = run.updated;
        current.gpu = run.gpu;
      }
    }
  }
  const entries = [...totals.values()];
  // A freshly installed model may not have a run-status file yet. Show the model's own step
  // count only when there is no run total to show.
  const local = localModelEntry();
  if (local && !entries.some((entry) => entry.me)) entries.push(local);
  return { entries: entries.sort((a, b) => b.steps - a.steps) };
}

function readDonationFile(file: string): DonationStatus | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const total = Math.floor(Number(parsed.total ?? 0));
    if (!Number.isFinite(total) || total <= 0) return null;
    const months: Record<string, number> = {};
    const raw = parsed.months && typeof parsed.months === "object" ? parsed.months as Record<string, unknown> : {};
    for (const [key, value] of Object.entries(raw)) {
      if (!MONTH_KEY.test(key)) continue;
      const amount = Math.floor(Number(value));
      if (Number.isFinite(amount) && amount > 0) months[key] = amount;
    }
    return { total, months };
  } catch {
    return null;
  }
}

/**
 * Donations leaderboard. Like the contribution board there is no server: this PC's own
 * donation-status.json plus any copies shared into Downloads make up the board.
 */
export async function donationLeaderboard(): Promise<{ entries: DonationEntry[] }> {
  const best = new Map<string, DonationEntry>();
  const localFile = path.join(contributeDir(), DONATION_FILE);
  const local = readDonationFile(localFile);
  if (local && currentAccount()) {
    best.set("this-pc", {
      ...local,
      id: "this-pc",
      name: savedDisplayName() || ANONYMOUS,
      avatar: savedAvatar(),
      updated: new Date(fs.statSync(localFile).mtimeMs).toISOString(),
      me: true,
    });
  }

  const walk = async (dir: string, depth: number): Promise<void> => {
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
        await walk(full, depth - 1);
        continue;
      }
      if (entry.name.toLowerCase() !== DONATION_FILE) continue;
      const status = readDonationFile(full);
      if (!status) continue;
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
      } catch {
        continue;
      }
      const name = cleanDisplayName(parsed.displayName);
      const id = name ? `donor:${name.toLowerCase()}` : `file:${full.toLowerCase()}`;
      const updated = String(parsed.updated ?? "");
      const current = best.get(id);
      if (!current || status.total > current.total || isNewer(updated, current.updated)) {
        best.set(id, {
          ...status,
          id,
          name: name || ANONYMOUS,
          // Profile photos are owner-only; shared files cannot prove which account produced them.
          avatar: "",
          updated,
          me: false,
        });
      }
    }
  };
  await walk(downloadsDir(), 3);
  return { entries: [...best.values()].sort((a, b) => b.total - a.total) };
}

export function writeDonationStatus(status: DonationStatus): { ok: boolean; path: string; message?: string } {
  const total = Math.max(0, Math.floor(Number(status?.total) || 0));
  const months: Record<string, number> = {};
  const raw = status?.months && typeof status.months === "object" ? status.months : {};
  for (const [key, value] of Object.entries(raw)) {
    if (!MONTH_KEY.test(key)) continue;
    const amount = Math.floor(Number(value));
    if (Number.isFinite(amount) && amount > 0) months[key] = amount;
  }
  const dir = contributeDir();
  const file = path.join(dir, DONATION_FILE);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      displayName: savedDisplayName(),
      avatar: savedAvatar(),
      total,
      months: Object.fromEntries(Object.entries(months).sort(([a], [b]) => b.localeCompare(a)).slice(0, 24)),
      updated: new Date().toISOString(),
    }, null, 2));
    return { ok: true, path: file };
  } catch (error) {
    return { ok: false, path: file, message: error instanceof Error ? error.message : String(error) };
  }
}

function localModelEntry(): LeaderboardEntry | null {
  if (!currentAccount()) return null;
  const file = path.join(contributeDir(), "own-model.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const meta = parsed.meta && typeof parsed.meta === "object" ? parsed.meta as Record<string, unknown> : {};
    const steps = Number(meta.steps ?? 0);
    if (!Number.isFinite(steps) || steps <= 0) return null;
    return {
      id: "this-pc",
      name: savedDisplayName() || ANONYMOUS,
      avatar: savedAvatar(),
      gpu: "this PC",
      steps,
      updated: new Date(fs.statSync(file).mtimeMs).toISOString(),
      me: true,
    };
  } catch {
    return null;
  }
}
