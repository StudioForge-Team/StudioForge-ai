import fs from "node:fs";
import path from "node:path";

export type MeshOutput = {
  baseName: string;
  glbPath: string;
  scriptPath?: string;
};

/** A safe file stem from the user's prompt, without trusting any of its characters. */
export function meshSlug(prompt: string): string {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "model";
}

function timestamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, "-");
}

/**
 * Writes a local mesh and, when present, the exact Studio script that creates it. Local builds
 * always leave both files behind, so a disconnected Studio or a cancelled save dialog cannot
 * leave the user with only an in-memory preview.
 */
export function writeMeshOutput(options: {
  glb: Buffer;
  prompt: string;
  directory: string;
  studioCode?: string;
  now?: Date;
}): MeshOutput {
  fs.mkdirSync(options.directory, { recursive: true });

  const root = `${meshSlug(options.prompt)}-${timestamp(options.now ?? new Date())}`;
  let baseName = root;
  let attempt = 2;
  while (
    fs.existsSync(path.join(options.directory, `${baseName}.glb`)) ||
    fs.existsSync(path.join(options.directory, `${baseName}.luau`))
  ) {
    baseName = `${root}-${attempt++}`;
  }

  const glbPath = path.join(options.directory, `${baseName}.glb`);
  const scriptPath = options.studioCode ? path.join(options.directory, `${baseName}.luau`) : undefined;
  fs.writeFileSync(glbPath, options.glb);

  if (options.studioCode && scriptPath) {
    try {
      fs.writeFileSync(scriptPath, options.studioCode);
    } catch (error) {
      // Do not claim a successful output when only half of it reached disk.
      try {
        fs.unlinkSync(glbPath);
      } catch {
        // The GLB may already be gone; the original write error is the useful one.
      }
      throw error;
    }
  }

  return { baseName, glbPath, scriptPath };
}
