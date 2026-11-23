/**
 * Release notes that ship with the build. The updater only has notes while an update is being
 * offered, so the update center falls back to these; Settings can always open the log offline.
 *
 * There is deliberately one entry: the StudioForge release. This copy is frozen after shipping:
 * do not rewrite the title, date, tags or highlights unless the user explicitly asks. Do not add
 * per-version entries until the user gives the next release a name.
 */
export type ReleaseLogEntry = {
  version: string;
  label: string;
  date: string;
  headline: string;
  summary: string;
  tags: string[];
  notes: string;
};

export const FIRST_RELEASE_LABEL = "StudioForge";

const FIRST_RELEASE: ReleaseLogEntry = {
  version: "0.1.12",
  label: FIRST_RELEASE_LABEL,
  date: "2026-11-22",
  headline: "Every theme, everywhere.",
  summary:
    "Four presets, visible locks, and short notes for how each one is earned.",
  tags: ["Themes", "Gold", "Four presets"],
  notes: [
    "- Four presets, one app. StudioForge Default, OG, The Classic and Gold skin every screen.",
    "- Locks you can see. Presets you do not own stay locked until you redeem or earn them.",
    "- Know how you got it. Hover or focus a preset for a short description and how to get it.",
    "- Gold. Parchment and espresso with brushed-gold actions; enable “Help train the 3D AI?” to unlock.",
  ].join("\n"),
};

export const RELEASE_LOG: ReleaseLogEntry[] = [FIRST_RELEASE];

/** The StudioForge release is the only bundled release entry until the next name is chosen. */
export function bundledRelease(_version?: string): ReleaseLogEntry {
  return FIRST_RELEASE;
}

/** UI name for the release line; no version number until the user names the next update. */
export function updateLabel(_version?: string): string {
  return FIRST_RELEASE_LABEL;
}
