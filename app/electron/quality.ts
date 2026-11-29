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
  /**
   * Output size of the final surface maps, in texels. Roblox accepts up to 4096 but suggests about
   * 1024 for a 20×20 stud object, so the lower tiers stay there; the top tier doubles it for
   * machines that can afford the bake.
   */
  textureSize: number;
  /** The bake runs at textureSize × this and is box-filtered down. */
  supersample: number;
};

const TIERS: Record<QualityTier, Omit<BuildQuality, "tier">> = {
  // Roblox's recommended map size for a 20×20 stud object, baked at 2× and filtered down. The old
  // 1× bake left stair-stepped normal and edge texels at exactly the size most users ship.
  balanced: { textureSize: 1024, supersample: 2 },
  // A 2048 map with a 2× bake. The previous high tier resolved a 2048 bake back down to 1024,
  // which threw away the texel-scale grain on every material; keeping the full 2048 is what makes
  // cloth weave, timber latewood and stone joints survive at arm's length.
  high: { textureSize: 2048, supersample: 2 },
  // The largest map Roblox's own guidance asks for. A 4K map bakes at one sample rather than
  // an 8K intermediate, so the top tier stays within memory while still producing a real 4096
  // map; the note reports what the file actually contains.
  ultra: { textureSize: 4096, supersample: 1 },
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
