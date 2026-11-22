/**
 * Release notes that ship with the build. The updater only has notes while an update is being
 * offered, so the update center falls back to these; Settings can always open the log offline.
 *
 * Keep one entry for the current release: the update center renders it as a single release page,
 * and each bullet becomes one highlight, with the first sentence as its title. Markdown emphasis
 * is stripped by the parser.
 */
export type ReleaseLogEntry = {
  version: string;
  date: string;
  headline: string;
  summary: string;
  tags: string[];
  notes: string;
};

const RELEASE_0_1_11: ReleaseLogEntry = {
  version: "0.1.11",
  date: "2026-11-22",
  headline: "The forge opens.",
  summary:
    "StudioForge AI is ready for everyone: build in Studio, run free models, make 3D assets on your PC, and switch to The Classic for a hit of classic Roblox.",
  tags: ["The release", "The Classic", "Free models"],
  notes: [
    "- Build in Studio. Ask for a change; StudioForge reads the place, edits it, and verifies the result before calling it done.",
    "- Free models, no billing. Start keyless with Pollinations or LLM7, add a free key for more, or run a local model on this PC.",
    "- Assets made here. Meshes, textures, rigs and sounds are generated locally, with no Roblox AI and no upload.",
    "- The Classic. Silver panels, beveled buttons and Play-green primaries bring classic Roblox back for the release.",
  ].join("\n"),
};

export const RELEASE_LOG: ReleaseLogEntry[] = [RELEASE_0_1_11];

/** Exact version match; a blank version (status still loading) gets the newest bundled entry. */
export function bundledRelease(version?: string): ReleaseLogEntry | null {
  const target = (version ?? "").trim().replace(/^v/i, "");
  if (!target) return RELEASE_LOG[0] ?? null;
  return RELEASE_LOG.find((entry) => entry.version === target) ?? null;
}
