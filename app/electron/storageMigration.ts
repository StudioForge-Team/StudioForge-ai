import fs from "node:fs";
import path from "node:path";
import { contributeDir, downloadsDir, importsDir, studioForgeRoot, trainingDataDir } from "./storagePaths";

/**
 * Older builds used visible folders inside Downloads. Move their contents into the app's private
 * storage once, without deleting a file or overwriting an existing one.
 */
const LEGACY_FOLDERS = [
  { from: "StudioForge Imports", to: importsDir },
  { from: "StudioForge Data", to: trainingDataDir },
  { from: "StudioForge Contribute", to: contributeDir },
  { from: "StudioForge Training Monitor", to: () => path.join(studioForgeRoot(), "legacy-training-monitor") },
];

function uniqueDestination(dir: string, name: string): string {
  const candidate = path.join(dir, name);
  if (!fs.existsSync(candidate)) return candidate;
  const parsed = path.parse(name);
  for (let index = 2; index < 1000; index += 1) {
    const next = path.join(dir, `${parsed.name} (legacy ${index})${parsed.ext}`);
    if (!fs.existsSync(next)) return next;
  }
  return path.join(dir, `${parsed.name} (legacy)${parsed.ext}`);
}

function moveInto(source: string, destination: string) {
  fs.mkdirSync(destination, { recursive: true });
  for (const name of fs.readdirSync(source)) {
    const from = path.join(source, name);
    const to = uniqueDestination(destination, name);
    try {
      fs.renameSync(from, to);
    } catch {
      // A file on another volume or held open by an older copy is copied instead of lost.
      try {
        fs.cpSync(from, to, { recursive: true });
        fs.rmSync(from, { recursive: true, force: true });
      } catch {
        // Leave it in place; the next launch retries and nothing is deleted.
      }
    }
  }
  try {
    fs.rmdirSync(source);
  } catch {
    // Something is still there (or another program is using it); never remove it recursively.
  }
}

export function migrateLegacyDownloads(): void {
  const downloads = downloadsDir();
  for (const folder of LEGACY_FOLDERS) {
    const source = path.join(downloads, folder.from);
    try {
      if (fs.existsSync(source) && fs.statSync(source).isDirectory()) moveInto(source, folder.to());
    } catch {
      // Migration is best effort and runs again on the next launch.
    }
  }
}
