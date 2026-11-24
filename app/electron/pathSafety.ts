import path from "node:path";

/** URLs that may be handed to the operating system. */
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function isExternalUrl(raw: string): boolean {
  try {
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
