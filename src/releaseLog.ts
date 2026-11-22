/**
 * Release notes that ship with the build. The updater only has notes while an update is being
 * offered, so the update center falls back to these; Settings can always open the log offline.
 *
 * Keep the bullets user-facing: the update center turns each bullet into one card, with the first
 * sentence as its title. Markdown emphasis is stripped by the parser.
 */
export type ReleaseLogEntry = {
  version: string;
  date: string;
  headline: string;
  summary: string;
  tags: string[];
  notes: string;
};

const RELEASE_0_1_9: ReleaseLogEntry = {
  version: "0.1.9",
  date: "2026-11-22",
  headline: "The update center, turned up.",
  summary: "A release log that stays with the build, hardware limits that respect the machine, and a quieter invitation to help train the model.",
  tags: ["Release log", "Training", "Hardware"],
  notes: [
    "- Release notes that stay. Settings → App updates now has View release log: the full changelog is bundled with the build, opens offline, and can be revisited after any update.",
    "- GPU memory keeps its headroom. Training stops at 80% of VRAM, so the desktop, browser and games keep the rest, and the advanced slider makes the ceiling explicit.",
    "- CPU Auto counts every thread. Auto scales with this PC instead of stopping at eight: 12 threads use 10 at an 80% budget, 32 use 26. Pin a count whenever you want a different split.",
    "- The training invite knows when to wait. \"Help train the 3D AI?\" appears at most once every two weeks, about an hour into a session, and only after you pause; it never interrupts a reply, draft or dialog.",
    "- A sharper update center. A new release spotlight, cleaner cards and a Status tab keep the changelog readable and the updater honest.",
  ].join("\n"),
};

const RELEASE_0_1_8: ReleaseLogEntry = {
  version: "0.1.8",
  date: "2026-11-22",
  headline: "A calmer training loop.",
  summary: "GPU memory capped at 80%, CPU Auto scaled with the PC, and a training invite that waits for the right moment.",
  tags: ["Training", "Hardware", "Focus"],
  notes: [
    "- GPU memory stops at 80%. A training pass can no longer claim the whole card, leaving VRAM for the desktop, browser and games, and the advanced GPU memory slider now ends at 80%.",
    "- CPU Auto reads this PC's threads. Auto scales with the processor instead of stopping at eight: a 12-thread machine uses ten threads at an 80% budget, and a 32-thread machine uses 26. A manual thread count still overrides it.",
    "- The training invite gives you space. \"Help train the 3D AI?\" now appears at most once every two weeks, about an hour into a session, and only when the window is focused and you have paused. It never lands during a reply, a draft or a dialog.",
    "- The training budget reaches its target. Auto no longer plateaus on larger CPUs, so an 80% budget can use 80% of the machine; the duty cycle keeps the average there and still leaves room to work.",
  ].join("\n"),
};

export const RELEASE_LOG: ReleaseLogEntry[] = [RELEASE_0_1_9, RELEASE_0_1_8];

/** Exact version match; a blank version (status still loading) gets the newest bundled entry. */
export function bundledRelease(version?: string): ReleaseLogEntry | null {
  const target = (version ?? "").trim().replace(/^v/i, "");
  if (!target) return RELEASE_LOG[0] ?? null;
  return RELEASE_LOG.find((entry) => entry.version === target) ?? null;
}
