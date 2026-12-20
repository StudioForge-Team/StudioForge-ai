import path from "node:path";
import { fileURLToPath } from "node:url";

/** URLs that may be handed to the operating system. */
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function isExternalUrl(raw: string): boolean {
  try {
    if (raw.length > 4096) return false;
    return EXTERNAL_PROTOCOLS.has(new URL(raw).protocol);
  } catch {
    return false;
  }
}

/**
 * True when candidate is the root itself or a descendant of root.
 *
 * This is a lexical check; callers that accept a path from the renderer should resolve
 * symlinks with realpath first so a link cannot point outside the allowed directory.
 */
export function isPathWithin(root: string, candidate: string): boolean {
  const base = path.resolve(root);
  const target = path.resolve(candidate);
  const relative = path.relative(base, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

/**
 * The only page allowed to keep the app's preload bridge is the packaged renderer, or the
 * Vite dev server while developing. Everything else is an external navigation.
 */
export function isTrustedRendererUrl(raw: string, rendererIndex: string, devUrl?: string): boolean {
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return false;
  }

  if (devUrl) {
    try {
      const dev = new URL(devUrl);
      if (dev.protocol !== "http:" && dev.protocol !== "https:") return false;
      return target.origin === dev.origin;
    } catch {
      return false;
    }
  }

  // file://host/... is a remote SMB path, not the packaged renderer.
  if (target.protocol !== "file:" || target.hostname !== "") return false;
  try {
    const candidate = path.resolve(fileURLToPath(target));
    const expected = path.resolve(rendererIndex);
    return process.platform === "win32"
      ? candidate.toLowerCase() === expected.toLowerCase()
      : candidate === expected;
  } catch {
    return false;
  }
}

