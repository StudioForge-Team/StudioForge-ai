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

const RELEASE_0_1_12: ReleaseLogEntry = {
  version: "0.1.12",
  date: "2026-11-22",
  headline: "Every theme, everywhere.",
  summary:
    "StudioForge AI 0.1.12 takes the whole app into the theme gallery: four complete presets, visible locks, and hover notes that show how each one was earned.",
  tags: ["Themes", "Classic Gold", "Four presets"],
  notes: [
    "- Four presets, one app. StudioForge Default, OG, The Classic and Classic Gold now reskin every screen, from chat and settings to the generator, model picker, training and updates.",
    "- Locks you can see. Presets you do not own carry a lock over the preview and cannot be selected until you earn them.",
    "- Know how you got it. Hover or focus any preset for its description plus how it was earned, or exactly what unlocks it.",
    "- Classic Gold. The Classic family in brass and evergreen; turn on “Help train the 3D AI?” in Training monitor and the preset stays yours.",
  ].join("\n"),
};

export const RELEASE_LOG: ReleaseLogEntry[] = [RELEASE_0_1_12];

/** Exact version match; a blank version (status still loading) gets the newest bundled entry. */
export function bundledRelease(version?: string): ReleaseLogEntry | null {
  const target = (version ?? "").trim().replace(/^v/i, "");
  if (!target) return RELEASE_LOG[0] ?? null;
  return RELEASE_LOG.find((entry) => entry.version === target) ?? null;
}
