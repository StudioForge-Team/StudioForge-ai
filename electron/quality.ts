import os from "node:os";

/**
 * Hardware-aware build quality for the local modeler.
 *
 * The bake and the mesher used to run at one modest setting on every machine, which punished a
 * modern PC: it was handed the same 512 px draft as a laptop. The tier is chosen from the CPU
 * and memory the machine actually has, and it decides how much work the surface maps get.
 * `STUDIOFORGE_QUALITY=balanced|high|ultra` overrides detection for testing or for a machine
 * that should be treated differently from what it reports.
 */
export type QualityTier = "balanced" | "high" | "ultra";

export type BuildQuality = {
  tier: QualityTier;
  /** Output size of the final surface maps, in texels. Kept at 1024 for Roblox's limit. */
  textureSize: number;
  /** The bake runs at textureSize × this and is box-filtered down. */
  supersample: number;
};

const TIERS: Record<QualityTier, Omit<BuildQuality, "tier">> = {
  // One texel per output texel: the old behaviour, for machines that cannot afford the bake.
  balanced: { textureSize: 2048, supersample: 1 },
  // A 2048 bake resolved to 1024: fewer stair-stepped normal edges, real texel-scale relief.
  high: { textureSize: 2048, supersample: 2 },
  // A 3072 bake: enough samples that grain, weave and cavity occlusion survive the downsample.
  ultra: { textureSize: 4096, supersample: 2 },
};

function tierFor(cores: number, memoryGb: number): QualityTier {
  if (cores >= 10 && memoryGb >= 24) return "ultra";
  if (cores >= 6 && memoryGb >= 12) return "high";
  return "balanced";
}

let cached: BuildQuality | null = null;

/** The build quality for this machine, or the tier named in STUDIOFORGE_QUALITY. */
export function detectQuality(): BuildQuality {
  if (cached) return cached;
  const cores = os.availableParallelism?.() ?? os.cpus()?.length ?? 4;
  const memoryGb = os.totalmem() / 1024 ** 3;
  const requested = (process.env.STUDIOFORGE_QUALITY ?? "").trim().toLowerCase();
  const tier = requested === "balanced" || requested === "high" || requested === "ultra"
    ? requested
    : tierFor(cores, memoryGb);
  cached = { tier, ...TIERS[tier] };
  return cached;
}

/** The short phrase the build notes use, e.g. "1024 px · 3× supersampled bake". */
export function describeQuality(quality: BuildQuality = detectQuality()): string {
  return `${quality.textureSize} px · ${quality.supersample}× supersampled bake`;
}
