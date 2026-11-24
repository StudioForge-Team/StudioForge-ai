import fs from "node:fs";
import path from "node:path";

export type ImageOutput = {
  baseName: string;
  pngPath: string;
  bytes: number;
};

/** A safe, readable file stem that keeps the asset kind visible in the Downloads folder. */
export function imageSlug(kind: string, prompt: string): string {
  const text = `${kind}-${prompt}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 52);
  return text || "image";
}

function timestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

/** Writes a finished PNG under a temporary name first, so a failure cannot leave a broken image. */
export function writeImageOutput(options: {
  png: Buffer;
  prompt: string;
  kind: string;
  directory: string;
  now?: Date;
}): ImageOutput {
  fs.mkdirSync(options.directory, { recursive: true });
  const root = `${imageSlug(options.kind, options.prompt)}-${timestamp(options.now ?? new Date())}`;
  let baseName = root;
  let attempt = 2;
  while (fs.existsSync(path.join(options.directory, `${baseName}.png`))) {
    baseName = `${root}-${attempt++}`;
  }
  const pngPath = path.join(options.directory, `${baseName}.png`);
  const temporary = `${pngPath}.part`;
  try {
    fs.writeFileSync(temporary, options.png);
    fs.renameSync(temporary, pngPath);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // The original write error is the useful one.
    }
    throw error;
  }
  return { baseName, pngPath, bytes: options.png.length };
}