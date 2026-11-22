import type { RgbaImage } from "./meshTexture";

/**
 * A cheap, deterministic quality score for a candidate reference image. It is deliberately
 * computed on an already-matted thumbnail: the goal is to reject a busy background, a tiny
 * subject or a soft image before paying to decode and bake the winner at full resolution.
 */
export type ReferenceMetrics = {
  score: number;
  coverage: number;
  borderOpacity: number;
  sharpness: number;
  composition: number;
};

const clamp = (value: number): number => Math.max(0, Math.min(1, value));

/** Width over height of the opaque subject's bounding box, in [0, ∞). */
export function subjectAspect(image: RgbaImage): number {
  let minX = image.width;
  let maxX = -1;
  let minY = image.height;
  let maxY = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (image.data[(y * image.width + x) * 4 + 3] < 128) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return 0;
  return (maxX - minX + 1) / Math.max(1, maxY - minY + 1);
}

/**
 * Counts separate opaque columns in the bottom fifth of the subject. A standing animal shows
 * two or more runs (its legs); a head-and-neck portrait is one wide run. This catches busts
 * even when their ears and mane make the bounding box look wide.
 */
export function legRuns(image: RgbaImage): number {
  let minX = image.width;
  let maxX = -1;
  let minY = image.height;
  let maxY = -1;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (image.data[(y * image.width + x) * 4 + 3] < 128) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return 0;
  const band = Math.max(2, Math.round((maxY - minY + 1) * 0.2));
  const from = maxY - band + 1;
  let runs = 0;
  let inside = false;
  for (let x = minX; x <= maxX; x += 1) {
    let opaque = false;
    for (let y = from; y <= maxY; y += 1) {
      if (image.data[(y * image.width + x) * 4 + 3] >= 128) {
        opaque = true;
        break;
      }
    }
    if (opaque && !inside) runs += 1;
    inside = opaque;
  }
  return runs;
}

/**
 * A quadruped needs a full-body reference. The painter occasionally returns a head-and-neck
 * portrait for a plain animal prompt, and TripoSR then faithfully reconstructs a bust. Separate
 * leg columns are the signal that the whole animal, not just its head, is in frame.
 */
export function referenceFitsBrief(image: RgbaImage, options: { quadruped?: boolean; prompt?: string }): boolean {
  if (options.quadruped !== true) return true;
  // An explicit head, bust or mask request is not a full-body subject.
  if (/\b(head|bust|portrait|mask|helmet)\b/i.test(options.prompt ?? "")) return true;
  return subjectAspect(image) >= 0.5 && legRuns(image) >= 2;
}

export function scoreReference(image: RgbaImage): ReferenceMetrics {
  const { width, height, data } = image;
  let subjectPixels = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let luminanceTotal = 0;
  let luminanceSquared = 0;
  let borderPixels = 0;
  let borderOpaque = 0;
  const isSubject = (x: number, y: number): boolean => data[(y * width + x) * 4 + 3] >= 128;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const border = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      if (border) {
        borderPixels += 1;
        if (isSubject(x, y)) borderOpaque += 1;
      }
      if (!isSubject(x, y)) continue;
      subjectPixels += 1;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      const at = (y * width + x) * 4;
      const luminance = (data[at] * 0.2126 + data[at + 1] * 0.7152 + data[at + 2] * 0.0722) / 255;
      luminanceTotal += luminance;
      luminanceSquared += luminance * luminance;
    }
  }

  const coverage = subjectPixels / Math.max(1, width * height);
  if (subjectPixels < width * height * 0.01) {
    return { score: 0, coverage, borderOpacity: 1, sharpness: 0, composition: 0 };
  }

  // Average Laplacian magnitude finds a soft or upscaled picture while ignoring the clean
  // background. It is normalised by local contrast so a dark subject is not punished.
  let edgeTotal = 0;
  let edgeSamples = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (!isSubject(x, y)) continue;
      if (!isSubject(x - 1, y) || !isSubject(x + 1, y) || !isSubject(x, y - 1) || !isSubject(x, y + 1)) continue;
      const channel = (sx: number, sy: number): number => {
        const at = (sy * width + sx) * 4;
        return (data[at] * 0.2126 + data[at + 1] * 0.7152 + data[at + 2] * 0.0722) / 255;
      };
      edgeTotal += Math.abs(4 * channel(x, y) - channel(x - 1, y) - channel(x + 1, y) - channel(x, y - 1) - channel(x, y + 1));
      edgeSamples += 1;
    }
  }

  const mean = luminanceTotal / subjectPixels;
  const deviation = Math.sqrt(Math.max(0, luminanceSquared / subjectPixels - mean * mean));
  const sharpness = edgeSamples
    ? clamp((edgeTotal / edgeSamples) / (deviation + 0.02) / 0.6)
    : 0;
  const fill = clamp(1 - Math.abs(coverage - 0.35) / 0.45);
  const border = 1 - (borderPixels ? borderOpaque / borderPixels : 1);
  const centreX = (minX + maxX) / (2 * Math.max(1, width - 1));
  const centreY = (minY + maxY) / (2 * Math.max(1, height - 1));
  const composition = clamp(1 - Math.hypot(centreX - 0.5, centreY - 0.5) / 0.5);
  const score = clamp(0.32 * fill + 0.25 * border + 0.28 * sharpness + 0.15 * composition);
  return { score, coverage, borderOpacity: borderPixels ? borderOpaque / borderPixels : 1, sharpness, composition };
}

/**
 * Keeps the purpose-built painted reference unless another candidate is clearly better.
 * A photo must beat it by a visible margin; otherwise the prompt-specific look wins.
 */
export function chooseReference<T extends { score: number; painted: boolean }>(candidates: T[]): T | null {
  if (!candidates.length) return null;
  const best = [...candidates].sort((a, b) => b.score - a.score || Number(a.painted) - Number(b.painted))[0];
  const painted = candidates.find((candidate) => candidate.painted);
  if (painted && best !== painted && best.score < painted.score + 0.08) return painted;
  return best;
}
