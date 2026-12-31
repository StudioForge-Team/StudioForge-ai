/**
 * Deterministic offline fallback for the image-asset tool.
 *
 * Pollinations is useful when its free painter is available, but it is rate-limited and can be
 * down. This module paints a usable game texture or emblem from the prompt locally, with no AI
 * service and no Roblox generation. It is intentionally not presented as a neural image model.
 */
import type { RgbaImage } from "./meshTexture";
import { generateTextureImage, resolveTextureStyle } from "./textureModel";

export type FallbackImage = {
  image: RgbaImage;
  provider: string;
  method: string;
};

type Motif =
  | "shield" | "star" | "diamond" | "flame" | "skull" | "sword" | "potion" | "rune"
  | "coin" | "heart" | "crown" | "key" | "chest" | "bolt" | "leaf" | "eye" | "snowflake" | "paw" | "arrow" | "ghost";

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hash(x: number, y: number, seed: number): number {
  const value = Math.sin(x * 12.9898 + y * 78.233 + seed * 0.017) * 43_758.5453;
  return value - Math.floor(value);
}

function motifFor(prompt: string): Motif {
  const text = prompt.toLowerCase();
  if (/\b(?:skull|bone|undead|death|skeleton)\b/.test(text)) return "skull";
  if (/\b(?:ghost|spirit|phantom|haunt)\b/.test(text)) return "ghost";
  if (/\b(?:flame|fire|ember|lava|inferno|magma)\b/.test(text)) return "flame";
  if (/\b(?:sword|blade|dagger|weapon|katana)\b/.test(text)) return "sword";
  if (/\b(?:potion|elixir|bottle|brew)\b/.test(text)) return "potion";
  if (/\b(?:rune|sigil|glyph|arcane|magic|spell)\b/.test(text)) return "rune";
  if (/\b(?:snowflake|snow|winter|frozen|frost|blizzard)\b/.test(text)) return "snowflake";
  if (/\b(?:star|cosmic|galaxy|celestial|sun)\b/.test(text)) return "star";
  if (/\b(?:heart|hearts|love|health)\b/.test(text)) return "heart";
  if (/\b(?:crown|king|queen|royal|throne)\b/.test(text)) return "crown";
  if (/\b(?:chest|treasure|loot|crate)\b/.test(text)) return "chest";
  if (/\b(?:key|keys|lockpick)\b/.test(text)) return "key";
  if (/\b(?:coin|coins|money|token|medal|badge)\b/.test(text)) return "coin";
  if (/\b(?:lightning|bolt|thunder|electric|shock|zap)\b/.test(text)) return "bolt";
  if (/\b(?:leaf|leaves|tree|plant|nature|herb|flower|clover)\b/.test(text)) return "leaf";
  if (/\b(?:eye|eyes|vision)\b/.test(text)) return "eye";
  if (/\b(?:paw|paws|cat|dog|wolf|fox|pet|animal|beast)\b/.test(text)) return "paw";
  if (/\b(?:arrow|arrows|pointer)\b/.test(text)) return "arrow";
  if (/\b(?:gem|diamond|crystal|ice)\b/.test(text)) return "diamond";
  return "shield";
}

/** Distance from (x, y) to the line segment (ax, ay)-(bx, by). */
function segmentDistance(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0 ? clamp01(((x - ax) * dx + (y - ay) * dy) / lengthSq) : 0;
  return Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
}

function motifDistance(x: number, y: number, motif: Motif): number {
  switch (motif) {
    case "star": {
      const angle = Math.atan2(y, x);
      const radius = 0.43 + 0.22 * Math.cos(5 * angle);
      return Math.hypot(x, y) - radius;
    }
    case "diamond":
      return Math.abs(x) / 0.58 + Math.abs(y) / 0.72 - 1;
    case "flame":
      return Math.min(Math.hypot(x * 1.15, (y + 0.06) * 0.86) - 0.5, Math.abs(x) * 1.8 + y - 0.42);
    case "skull": {
      const head = Math.hypot(x, y * 0.94) - 0.55;
      const jaw = Math.max(Math.abs(x) - 0.26, y - 0.43, -y - 0.44);
      return Math.min(head, jaw);
    }
    case "sword": {
      const blade = Math.max(Math.abs(x) - 0.085, y - 0.64, -y - 0.58);
      const guard = Math.max(Math.abs(x) - 0.42, y - 0.20, -y - 0.08);
      const grip = Math.max(Math.abs(x) - 0.055, y - 0.54, -y - 0.20);
      return Math.min(blade, guard, grip);
    }
    case "potion": {
      const body = Math.hypot(x, (y - 0.2) * 1.05) - 0.38;
      const neck = Math.max(Math.abs(x) - 0.12, y - 0.68, -y - 0.18);
      const stopper = Math.max(Math.abs(x) - 0.17, y - 0.72, -y - 0.61);
      return Math.min(body, neck, stopper);
    }
    case "rune":
      return Math.abs(Math.hypot(x, y) - 0.54) - 0.09;
    case "coin":
      return Math.hypot(x, y) - 0.56;
    case "heart": {
      // Classic implicit heart: (X² + Y² − 1)³ − X²Y³ = 0, with Y pointing up and the point at the bottom.
      const hx = x * 1.7;
      const hy = -y * 1.7 + 0.05;
      return (Math.pow(hx * hx + hy * hy - 1, 3) - hx * hx * hy * hy * hy) * 0.18;
    }
    case "crown": {
      const w = x / 0.58;
      const top = -0.46 + 0.3 * (1 - Math.abs(Math.cos(w * 1.5 * Math.PI)));
      return Math.max(Math.abs(x) - 0.58, y - 0.44, top - y);
    }
    case "key": {
      const bow = Math.abs(Math.hypot(x, y + 0.34) - 0.2) - 0.075;
      const shaft = Math.max(Math.abs(x) - 0.075, y - 0.64, -y - 0.16);
      const toothA = Math.max(Math.abs(x - 0.16) - 0.12, Math.abs(y - 0.38) - 0.065);
      const toothB = Math.max(Math.abs(x - 0.16) - 0.12, Math.abs(y - 0.54) - 0.065);
      return Math.min(bow, shaft, toothA, toothB);
    }
    case "chest": {
      const body = Math.max(Math.abs(x) - 0.56, Math.abs(y - 0.16) - 0.32);
      const lid = Math.max(Math.hypot(x, (y + 0.16) * 1.35) - 0.54, y + 0.16);
      return Math.min(body, lid);
    }
    case "bolt": {
      const top = segmentDistance(x, y, 0.18, -0.6, -0.17, 0.06) - 0.11;
      const mid = segmentDistance(x, y, -0.17, 0.06, 0.14, 0.06) - 0.095;
      const tip = segmentDistance(x, y, 0.14, 0.06, -0.2, 0.62) - 0.11;
      return Math.min(top, mid, tip);
    }
    case "leaf": {
      const u = x * 0.819 - y * 0.574;
      const v = x * 0.574 + y * 0.819;
      return (Math.hypot(u / 0.34, v / 0.64) - 1) * 0.34;
    }
    case "eye": {
      const lens = Math.max(Math.hypot(x, y + 0.66) - 0.9, Math.hypot(x, y - 0.66) - 0.9);
      return Math.max(lens, -(Math.hypot(x, y) - 0.15));
    }
    case "snowflake": {
      let best = Infinity;
      for (let arm = 0; arm < 6; arm += 1) {
        const angle = (arm * Math.PI) / 3 + Math.PI / 6;
        const ex = Math.cos(angle) * 0.58;
        const ey = Math.sin(angle) * 0.58;
        best = Math.min(best, segmentDistance(x, y, 0, 0, ex, ey) - 0.055);
        const bx = ex * 0.6;
        const by = ey * 0.6;
        best = Math.min(
          best,
          segmentDistance(x, y, bx, by, bx + Math.cos(angle + 0.9) * 0.18, by + Math.sin(angle + 0.9) * 0.18) - 0.04,
          segmentDistance(x, y, bx, by, bx + Math.cos(angle - 0.9) * 0.18, by + Math.sin(angle - 0.9) * 0.18) - 0.04,
        );
      }
      return best;
    }
    case "paw": {
      const pad = (Math.hypot(x / 0.44, (y - 0.26) / 0.36) - 1) * 0.36;
      const toes = Math.min(
        Math.hypot(x + 0.42, y + 0.12) - 0.155,
        Math.hypot(x + 0.16, y + 0.38) - 0.165,
        Math.hypot(x - 0.16, y + 0.38) - 0.165,
        Math.hypot(x - 0.42, y + 0.12) - 0.155,
      );
      return Math.min(pad, toes);
    }
    case "arrow": {
      const head = Math.max(Math.abs(x) - (y + 0.62) * 0.69, y + 0.1, -y - 0.62);
      const shaft = Math.max(Math.abs(x) - 0.11, y - 0.58, -y - 0.05);
      return Math.min(head, shaft);
    }
    case "ghost": {
      const dome = Math.hypot(x, y + 0.06) - 0.5;
      const hem = 0.46 + 0.07 * Math.sin(x * 9);
      const body = Math.max(Math.abs(x) - 0.5, y - hem, -y - 0.06);
      return Math.min(dome, body);
    }
    case "shield":
    default: {
      // A superellipse reads as a shield at small sizes without a fragile triangle join.
      return Math.pow(Math.abs(x / 0.56), 2.25) + Math.pow(Math.abs((y - 0.02) / 0.67), 2.25) - 1;
    }
  }
}

function paletteGradient(colors: Array<[number, number, number]>, t: number): [number, number, number] {
  if (colors.length === 0) return [180, 190, 200];
  const at = clamp01(t) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(at));
  const mix = at - index;
  const a = colors[index];
  const b = colors[index + 1] ?? a;
  return [
    a[0] + (b[0] - a[0]) * mix,
    a[1] + (b[1] - a[1]) * mix,
    a[2] + (b[2] - a[2]) * mix,
  ];
}

function shadeColour(rgb: [number, number, number], factor: number): [number, number, number] {
  return [rgb[0] * factor, rgb[1] * factor, rgb[2] * factor];
}

function emblemImage(prompt: string, size: number, ui: boolean): FallbackImage {
  const style = resolveTextureStyle(prompt);
  const motif = motifFor(prompt);
  const seed = Math.floor(hash(11, 23, prompt.length) * 10_000);
  const data = new Uint8Array(size * size * 4);
  const background = style.colors[0] ?? [20, 24, 38];
  const glowColour = style.colors[2] ?? [120, 220, 255];
  const rimColour = style.colors[3] ?? style.colors[1] ?? [240, 240, 240];
  for (let py = 0; py < size; py += 1) {
    const y = ((py + 0.5) / size) * 2 - 1;
    for (let px = 0; px < size; px += 1) {
      const x = ((px + 0.5) / size) * 2 - 1;
      const at = (py * size + px) * 4;
      if (ui) {
        // A quiet background with room for real controls; the accent stays near the edges.
        const diagonal = (x + y) * 0.5;
        const base = paletteGradient(style.colors, clamp01(0.32 + diagonal * 0.22 - y * 0.18));
        const glow = Math.max(0, 1 - Math.hypot(x - 0.72, y - 0.55) / 1.4);
        const line = Math.abs(Math.sin((x * 7 + y * 5) * Math.PI)) > 0.985 ? 0.10 : 0;
        const grain = (hash(px, py, seed) - 0.5) * 7;
        data[at] = Math.max(0, Math.min(255, Math.round(base[0] * 0.72 + glowColour[0] * glow * 0.22 + line * 255 + grain)));
        data[at + 1] = Math.max(0, Math.min(255, Math.round(base[1] * 0.72 + glowColour[1] * glow * 0.22 + line * 255 + grain)));
        data[at + 2] = Math.max(0, Math.min(255, Math.round(base[2] * 0.72 + glowColour[2] * glow * 0.22 + line * 255 + grain)));
        data[at + 3] = 255;
        continue;
      }

      const distance = motifDistance(x, y, motif);
      const inside = 1 - smoothstep(-0.018, 0.018, distance);
      const glow = (1 - smoothstep(0, 0.20, distance)) * (1 - inside);
      if (inside <= 0.01 && glow <= 0.01) {
        data[at] = 0;
        data[at + 1] = 0;
        data[at + 2] = 0;
        data[at + 3] = 0;
        continue;
      }
      const t = clamp01(0.52 + (x * 0.16) + (-y * 0.22) + (hash(px, py, seed) - 0.5) * 0.08);
      let colour = paletteGradient(style.colors, t);
      const rim = inside * (1 - smoothstep(-0.085, -0.015, distance));
      // Light from the top-left: a diagonal falloff reads as a rounded, lit emblem instead of flat fill.
      const light = 0.55 * (1 - (px + 0.5) / size) + 0.45 * (1 - (py + 0.5) / size);
      const innerShade = 0.66 + 0.38 * light;
      colour = shadeColour(colour, innerShade);
      colour = [
        colour[0] * (1 - rim) + rimColour[0] * rim,
        colour[1] * (1 - rim) + rimColour[1] * rim,
        colour[2] * (1 - rim) + rimColour[2] * rim,
      ];
      const alpha = Math.round(255 * Math.max(inside, glow * 0.62));
      const glowMix = glow * 0.7;
      const sheen = inside * clamp01(-x * 0.6 - y * 0.7 - 0.3) * 0.22 * 255;
      data[at] = Math.max(0, Math.min(255, Math.round(colour[0] * inside + glowColour[0] * glowMix + sheen)));
      data[at + 1] = Math.max(0, Math.min(255, Math.round(colour[1] * inside + glowColour[1] * glowMix + sheen)));
      data[at + 2] = Math.max(0, Math.min(255, Math.round(colour[2] * inside + glowColour[2] * glowMix + sheen)));
      data[at + 3] = alpha;
    }
  }
  return {
    image: { width: size, height: size, data },
    provider: "StudioForge procedural fallback (offline)",
    method: `${motif}:${style.id}`,
  };
}

/** Local fallback used only when the free painter is unavailable or returns an invalid image. */
export function generateFallbackImage(kind: string, prompt: string, size: number): FallbackImage {
  if (kind === "texture") {
    const texture = generateTextureImage(prompt.slice(0, 300), { size });
    return {
      image: { width: texture.width, height: texture.height, data: texture.data },
      provider: "StudioForge procedural fallback (offline)",
      method: texture.method,
    };
  }
  return emblemImage(prompt, size, kind === "ui");
}