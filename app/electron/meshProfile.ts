/**
 * The machine profile behind the generator's Auto mode.
 *
 * Topology detail follows the CPU and memory. Texture size follows both the machine and the
 * free disk, because a 4K map is a ~32–41 MB GLB and four kept previews plus temporary bakes
 * need room to land. A fast PC with a nearly full disk still gets a smaller map instead of a
 * build that fails at the last write.
 */
export type MeshProfileDetail = "Game-ready" | "Balanced" | "Detailed";
export type MeshProfileQuality = "standard" | "high" | "ultra";
export type MeshProfileLimit = "performance" | "space" | null;

export type MeshProfile = {
  /** The same tiers the main-process quality detector uses. */
  tier: "balanced" | "high" | "ultra";
  detail: MeshProfileDetail;
  textureResolution: 512 | 1024 | 2048 | 4096;
  textureQuality: MeshProfileQuality;
  /** The largest map this machine and free disk can currently support. */
  maxTextureResolution: 512 | 1024 | 2048 | 4096;
  cores: number;
  memoryGb: number;
  freeDiskGb: number | null;
  limitedBy: MeshProfileLimit;
  summary: string;
};

export function chooseMeshProfile(input: {
  cores: number;
  memoryGb: number;
  freeDiskGb: number | null;
}): MeshProfile {
  const cores = Math.max(1, Math.round(input.cores));
  const memoryGb = Math.max(0, input.memoryGb);
  const freeDiskGb = input.freeDiskGb === null || !Number.isFinite(input.freeDiskGb)
    ? null
    : Math.max(0, input.freeDiskGb);

  const tier = cores >= 10 && memoryGb >= 24
    ? "ultra"
    : cores >= 6 && memoryGb >= 12
      ? "high"
      : "balanced";
  const detail: MeshProfileDetail = tier === "ultra"
    ? "Detailed"
    : tier === "high"
      ? "Balanced"
      : "Game-ready";
  const performanceMax: 512 | 1024 | 2048 | 4096 = tier === "ultra"
    ? 4096
    : tier === "high"
      ? 2048
      : 1024;

  // 4 GB keeps room for four held previews, a 4K bake's temporary buffers and normal disk
  // churn. 2K and 1K need progressively less; below 0.75 GB only the small map is safe.
  const spaceMax: 512 | 1024 | 2048 | 4096 = freeDiskGb === null || freeDiskGb >= 4
    ? 4096
    : freeDiskGb >= 1.5
      ? 2048
      : freeDiskGb >= 0.75
        ? 1024
        : 512;
  const maxTextureResolution = Math.min(performanceMax, spaceMax) as 512 | 1024 | 2048 | 4096;

  // A Fastest build should stay fast even on a large machine. Balanced tops out at 2K, and
  // Detailed can use the 4K final pass when the hardware and disk allow it.
  const detailCeiling: 512 | 2048 | 4096 = detail === "Detailed"
    ? 4096
    : detail === "Balanced"
      ? 2048
      : 512;
  const textureResolution = Math.min(detailCeiling, maxTextureResolution) as 512 | 1024 | 2048 | 4096;
  const textureQuality: MeshProfileQuality = textureResolution >= 1024 ? "high" : "standard";
  const limitedBy: MeshProfileLimit = maxTextureResolution < performanceMax
    ? "space"
    : tier === "balanced"
      ? "performance"
      : null;

  const memory = memoryGb >= 10 ? Math.round(memoryGb).toString() : memoryGb.toFixed(1);
  const disk = freeDiskGb === null
    ? "free space unknown"
    : freeDiskGb >= 10
      ? `${Math.round(freeDiskGb)} GB free`
      : `${freeDiskGb.toFixed(1)} GB free`;
  const capacity = `${cores} cores · ${memory} GB RAM · ${disk}`;
  const choice = `${detail} · ${textureResolution} px maps`;
  const summary = limitedBy === "space"
    ? `${capacity} → ${choice} (space-safe)`
    : limitedBy === "performance"
      ? `${capacity} → ${choice} (low-power profile)`
      : `${capacity} → ${choice}`;

  return {
    tier,
    detail,
    textureResolution,
    textureQuality,
    maxTextureResolution,
    cores,
    memoryGb,
    freeDiskGb,
    limitedBy,
    summary,
  };
}
