/**
 * Stable text/part features for the trained material model.
 *
 * Word and character hashes make the model respond to prompts it was not trained on
 * verbatim; the surface code and prompt family tell it which part of a multi-material
 * model is being rendered. The seed Fourier features preserve per-build variation.
 */
import type { SurfaceFamily } from "./generatedMaterial";

export const MATERIAL_FEATURE_COUNT = 128;

const FAMILIES: SurfaceFamily[] = [
  "plain", "wood", "stone", "metal", "cloth", "leaf", "roof", "membrane", "scale", "fur", "lava", "marble",
];

function hashText(value: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function materialFeatures(
  prompt: string,
  family: SurfaceFamily,
  code: number,
  seed: number,
): Float32Array {
  const features = new Float32Array(MATERIAL_FEATURE_COUNT);
  const text = ` ${prompt.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

  // 64 word buckets. Counts are capped so a repeated colour word cannot drown
  // out the material noun in a long prompt.
  for (const word of text.trim().split(/\s+/)) {
    if (!word) continue;
    const bucket = hashText(word) % 64;
    features[bucket] = Math.min(2, features[bucket] + 1);
  }

  // 32 character-trigram buckets give unknown words a useful neighbourhood
  // (oak/wood, stone/stoneware) instead of a one-hot dead end.
  const compact = text.replace(/\s+/g, " ");
  for (let index = 0; index + 2 < compact.length; index += 1) {
    const trigram = compact.slice(index, index + 3);
    const bucket = 64 + (hashText(trigram, 0x9e3779b9) % 32);
    features[bucket] = Math.min(1, features[bucket] + 0.25);
  }

  // 12 surface-code slots, including brushed metal at 11. The newer material classes are
  // projected onto the trained slot that is closest to them instead of landing on code 0 (which
  // would make glass and metal indistinguishable to the network).
  const codeAlias: Record<number, number> = {
    12: 7, // glass -> membrane
    13: 4, // leather -> cloth
    14: 2, // ceramic -> stone
    15: 4, // rubber -> cloth
    16: 4, // plastic -> cloth
    17: 0, // painted -> plain
    18: 2, // weathered -> stone
    19: 2, // concrete -> stone
    20: 2, // brick -> stone
    21: 1, 22: 1, // wood species -> wood
    23: 3, 24: 3, // gold/rust -> metal
  };
  const requestedSlot = Number.isFinite(code) ? Math.floor(code) : 0;
  const codeSlot = codeAlias[requestedSlot] ?? (requestedSlot >= 0 && requestedSlot < 12 ? requestedSlot : 0);
  features[96 + codeSlot] = 1;

  // Family slots occupy 108–119. These are a hint, not a lookup: the weights learn
  // how much each family's finish should influence the output.
  const familyIndex = FAMILIES.indexOf(family);
  features[108 + (familyIndex >= 0 ? familyIndex : 0)] = 1;

  // 8 seed buckets. The seed still varies the material, but a bucket is a
  // distribution the trainer can cover; a raw 32-bit seed is not. This is what
  // lets a build-time seed such as 20260101 land inside the trained manifold.
  features[120 + ((seed >>> 0) % 8)] = 1;
  return features;
}
