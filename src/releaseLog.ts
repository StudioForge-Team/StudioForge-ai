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

const RELEASE_0_1_10: ReleaseLogEntry = {
  version: "0.1.10",
  date: "2026-11-22",
  headline: "A release worth celebrating.",
  summary:
    "The release log now lives inside the app, GPU memory keeps a fifth in reserve, CPU Auto reads every thread, and the training invite waits for the right moment.",
  tags: ["Release log", "Training", "Hardware"],
  notes: [
    "- One log, always open. Settings → App updates keeps this changelog inside the build, so View release log works offline and after the update feed goes quiet.",
    "- GPU memory leaves headroom. Training stops at 80% of VRAM, keeping the desktop, browser and games smooth while the card is busy.",
    "- CPU Auto reads the whole machine. Auto scales with this PC's threads instead of stopping at eight; a manual thread count still overrides it.",
    "- The training invite waits. \"Help train the 3D AI?\" appears at most once every two weeks, about an hour into a session, and only after you pause.",
  ].join("\n"),
};

export const RELEASE_LOG: ReleaseLogEntry[] = [RELEASE_0_1_10];

/** Exact version match; a blank version (status still loading) gets the newest bundled entry. */
export function bundledRelease(version?: string): ReleaseLogEntry | null {
  const target = (version ?? "").trim().replace(/^v/i, "");
  if (!target) return RELEASE_LOG[0] ?? null;
  return RELEASE_LOG.find((entry) => entry.version === target) ?? null;
}
