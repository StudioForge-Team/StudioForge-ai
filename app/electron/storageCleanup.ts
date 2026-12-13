/**
 * Remove derived training copies that are no longer needed. Only files with a known name are
 * removed: old recovery checkpoints, old model backups and the Cap3D download cache. User files,
 * models and the training history are never touched. The newest copy of each stays.
 */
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

/** Keep one recovery checkpoint, one model backup, and drop the old dashboard folder. */
export function cleanupStorage(): number {
  const root = path.dirname(trainerDir());
  let freed = prune(path.join(trainerDir(), "recovery"), 1, /^own-unet-.*\.pt$/i);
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
