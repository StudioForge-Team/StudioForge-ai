/**
 * Remove derived training copies that are no longer needed. Only files with a known name are
 * removed: old recovery checkpoints, a recovery copy identical to the live checkpoint, old model
 * backups and the Cap3D download cache. User files, models and the training history are never
 * touched. The newest differing copy of each stays.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { trainerDir } from "./storagePaths";

function newestFirst(folder: string, pattern: RegExp): string[] {
  try {
    return fs.readdirSync(folder)
      .filter((name) => pattern.test(name))
      .map((name) => ({ name, at: fs.statSync(path.join(folder, name)).mtimeMs }))
      .filter((file) => file.at > 0)
      .sort((a, b) => b.at - a.at)
      .map((file) => file.name);
  } catch {
    return [];
  }
}

function prune(folder: string, keep: number, pattern: RegExp): number {
  let freed = 0;
  for (const name of newestFirst(folder, pattern).slice(keep)) {
    const file = path.join(folder, name);
    try {
      if (!fs.statSync(file).isFile()) continue;
      const size = fs.statSync(file).size;
      fs.rmSync(file, { force: true });
      freed += size;
    } catch {
      // A locked copy is retried on the next start.
    }
  }
  return freed;
}

/** An unreadable marker is treated as active: deleting a rollback copy is never worth the risk. */
function trainingPassActive(root: string): boolean {
  const marker = path.join(root, "contribute", "background-pass.json");
  let raw: string;
  try {
    raw = fs.readFileSync(marker, "utf8");
  } catch {
    return false;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const pid = Number(parsed.pid);
    const started = Number(parsed.started);
    if (!Number.isInteger(pid) || pid <= 0) return true;
    if (Number.isFinite(started) && Date.now() / 1_000 - started > 2_400) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  } catch {
    return true;
  }
}

function sameBytes(first: string, second: string): boolean {
  try {
    const a = fs.statSync(first);
    const b = fs.statSync(second);
    if (!a.isFile() || !b.isFile() || a.size !== b.size) return false;
    const digest = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    return digest(first) === digest(second);
  } catch {
    return false;
  }
}

/** Longer than the 15-minute pass limit, so a freshly started pass has its marker by then. */
const RECOVERY_GRACE_MS = 20 * 60_000;

/**
 * A recovery copy byte-identical to the live checkpoint adds no rollback point. Remove it only
 * when no training pass is running and the copy is old enough that its pass would have written
 * its marker; the next pass snapshots the live checkpoint before it starts.
 */
function pruneDuplicateRecovery(folder: string, liveCheckpoint: string): number {
  if (!fs.existsSync(liveCheckpoint)) return 0;
  const freshAfter = Date.now() - RECOVERY_GRACE_MS;
  let freed = 0;
  for (const name of newestFirst(folder, /^own-unet-.*\.pt$/i)) {
    const file = path.join(folder, name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.mtimeMs > freshAfter || !sameBytes(file, liveCheckpoint)) continue;
    try {
      fs.rmSync(file, { force: true });
      freed += stat.size;
    } catch {
      // A locked copy is retried on the next start.
    }
  }
  return freed;
}

/** Keep one differing recovery checkpoint, one model backup, and drop the old Cap3D cache. */
export function cleanupStorage(): number {
  const root = path.dirname(trainerDir());
  const recovery = path.join(trainerDir(), "recovery");
  let freed = prune(recovery, 1, /^own-unet-.*\.pt$/i);
  if (!trainingPassActive(root)) {
    freed += pruneDuplicateRecovery(recovery, path.join(trainerDir(), "own-unet.pt"));
  }
  freed += prune(path.join(root, "backup"), 1, /^own-model-.*\.json$/i);
  // The full caption table is only a download cache for building scenes_cache.npz. Once the
  // cache exists, the 244 MB CSV is no longer needed and can be fetched again if required.
  const captionCsv = path.join(trainerDir(), "data", "Cap3D_automated_Objaverse_full.csv");
  if (fs.existsSync(path.join(trainerDir(), "scenes_cache.npz")) && fs.existsSync(captionCsv)) {
    try {
      const size = fs.statSync(captionCsv).size;
      fs.rmSync(captionCsv, { force: true });
      freed += size;
    } catch {
      // A running fetch keeps the file for the next start.
    }
  }
  return freed;
}
