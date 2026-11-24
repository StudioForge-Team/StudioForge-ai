import fs from "node:fs";
import path from "node:path";
import type { ConcreteSoundKind } from "./soundDesign";

export type SoundOutput = {
  baseName: string;
  wavPath: string;
  bytes: number;
};

/** A safe file stem: the kind keeps the name meaningful even when the prompt is long. */
export function soundSlug(prompt: string, kind: ConcreteSoundKind): string {
  const text = `${kind}-${prompt}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 52);
  return text || "sound";
}

function timestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

/**
 * Writes the finished WAV to disk. The file is written under a temporary name first, so a
 * failed write never leaves a half-valid WAV with a normal name.
 */
export function writeSoundOutput(options: {
  wav: Buffer;
  prompt: string;
  kind: ConcreteSoundKind;
  directory: string;
  now?: Date;
}): SoundOutput {
  fs.mkdirSync(options.directory, { recursive: true });
  const root = `${soundSlug(options.prompt, options.kind)}-${timestamp(options.now ?? new Date())}`;
  let baseName = root;
  let attempt = 2;
  while (fs.existsSync(path.join(options.directory, `${baseName}.wav`))) {
    baseName = `${root}-${attempt++}`;
  }
  const wavPath = path.join(options.directory, `${baseName}.wav`);
  const temporary = `${wavPath}.part`;
  try {
    fs.writeFileSync(temporary, options.wav);
    fs.renameSync(temporary, wavPath);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The original write error is the useful one.
    }
    throw error;
  }
  return { baseName, wavPath, bytes: options.wav.length };
}
