/**
 * StudioForge's own 2D image-asset generator.
 *
 * This deliberately uses the free Pollinations painter that the app already uses for sculpt
 * references. It never calls Roblox's generative AI, Studio's AI mesh/material tools, or an
 * Open Cloud image endpoint. The request carries an explicit negative prompt, and transparent art
 * asks the painter for a native alpha PNG as well as running a local matte, so the asset is usable
 * as game art whichever model answers. A near-flat reply counts as a failure, not an asset.
 */
import { randomInt } from "node:crypto";
import { decodeImage, encodePng, removeImageBackground, type RgbaImage } from "./meshTexture";
import { generateFallbackImage } from "./imageFallback";
import { writeImageOutput } from "./imageOutput";

export const AI_IMAGE_TOOL_NAME = "generate_image";

export const IMAGE_KINDS = ["decal", "texture", "icon", "ui"] as const;
export type ImageKind = (typeof IMAGE_KINDS)[number];

const KIND_DEFAULTS: Record<ImageKind, number> = {
  decal: 1024,
  texture: 1024,
  icon: 512,
  ui: 1024,
};

export const AI_IMAGE_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: AI_IMAGE_TOOL_NAME,
    description:
      "Generate a new 2D image asset with StudioForge's own free image painter: a decal, seamless material texture, game UI icon, or UI background. Textures are painted at a power-of-two size and healed into a seamless tile that repeats edge to edge. If that free service is unavailable, it paints a deterministic offline texture or emblem instead. It saves a PNG in Downloads/StudioForge AI/Images and shows the finished asset inline in the chat. Decals and icons are cut out to a real alpha PNG by default; set transparent to choose. This never uses Roblox's AI or Roblox's asset generators. It does not upload the image to Roblox, so the returned file must be uploaded once before a Decal or ImageLabel can reference its asset id. Use it when the user asks for image art, icons, decals, textures or UI backgrounds.",
    parameters: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "A specific description of the image subject, composition, colours and mood. Maximum 700 characters.",
        },
        kind: {
          type: "string",
          enum: IMAGE_KINDS,
          description: "decal for transparent game art, texture for a seamless material map, icon for a game UI symbol, ui for a background artwork with empty space for controls. Defaults to decal.",
        },
        size: {
          type: "number",
          description: "Square output size in pixels: 256 to 2048. Defaults to 1024 (512 for icons). Textures snap to the nearest power of two (256, 512, 1024, 2048); other kinds round to a multiple of 64. The image service may return a smaller size; the result reports the real dimensions.",
        },
        transparent: {
          type: "boolean",
          description: "Cut the background out and keep a real alpha channel. Defaults to true for decal and icon, false for texture and ui. Use it when the art should sit on top of the game instead of filling a rectangle.",
        },
      },
      required: ["prompt"],
    },
  },
};

export type AiImageResult = {
  path: string;
  bytes: number;
  width: number;
  height: number;
  kind: ImageKind;
  prompt: string;
  provider: string;
  transparent: boolean;
  fallback: boolean;
  fallbackReason?: string;
  /** Measured mean colour step across the wrap edges of a tileable texture (0..255; 0 is a perfect match). */
  seam?: number;
};

export type RunImageOptions = {
  directory: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  seed?: number;
  timeoutMs?: number;
  now?: Date;
  /** Tests can supply a decoder; the app uses Electron's nativeImage through decodeImage. */
  decodeImageImpl?: (bytes: Buffer, preferredSize: number) => Promise<RgbaImage | null>;
  /** Tests can shorten the retry pauses; production uses the rate-limit-safe defaults. */
  retryDelaysMs?: number[];
  /** Extra painter tries with a new seed when the reply is blank or undecodable. Defaults to 1. */
  blankRetries?: number;
};

const IMAGE_API = "https://image.pollinations.ai/prompt";
const MAX_IMAGE_BYTES = 24 * 1024 * 1024;
const RETRY_DELAYS_MS = [1_500, 3_500];
const RETRYABLE_STATUS = new Set([402, 429, 500, 502, 503, 504]);

export function normalizeImageKind(value: unknown): ImageKind {
  return typeof value === "string" && (IMAGE_KINDS as readonly string[]).includes(value)
    ? value as ImageKind
    : "decal";
}

export function normalizeImageSize(value: unknown, kind: ImageKind): number {
  const requested = typeof value === "number" && Number.isFinite(value) ? value : KIND_DEFAULTS[kind];
  const clamped = Math.max(256, Math.min(2048, requested));
  if (kind === "texture") {
    // Roblox mipmaps, texture streaming and the seamless pass all work best on a power-of-two
    // side, so a 700px texture ask becomes 512 and a 1500px ask becomes 2048.
    return 2 ** Math.max(8, Math.min(11, Math.round(Math.log2(clamped))));
  }
  return Math.max(256, Math.min(2048, Math.round(clamped / 64) * 64));
}

/** Decals and icons want alpha by default; a texture or UI plate keeps its painted backdrop. */
export function normalizeTransparent(value: unknown, kind: ImageKind): boolean {
  return typeof value === "boolean" ? value : kind === "decal" || kind === "icon";
}

/**
 * The painter needs a concrete shot, not a bare subject noun. A cut-out asset also needs a backdrop
 * with nothing on it: a painted shadow or vignette survives the cut as a grey halo.
 */
export function imagePromptFor(kind: ImageKind, prompt: string, transparent = kind === "decal" || kind === "icon"): string {
  const subject = prompt.trim().replace(/\s+/g, " ");
  const common = "single finished game asset, polished professional game art, crisp clean edges, strong readable silhouette, rich colour, sharp focus, no text, no lettering, no watermark, no logo, no signature, no border, no collage, no multiple panels";
  const backdrop = transparent
    ? "isolated on a flat uniform light grey background, no shadow, no reflection, no floor, no vignette, no background gradient"
    : "on a simple clean background";
  switch (kind) {
    case "texture":
      return `Seamless tileable game texture of ${subject}. Photographic material sample filling the frame edge to edge, orthographic flat top-down surface view, flat even lighting, no vignette, no spotlight, consistent texel density, high detail, PBR albedo, surface pattern only, no objects, no central subject, no scenery, no perspective, no horizon, no shadows, no seams, edges repeat perfectly, game-ready, ${common}.`;
    case "icon":
      return `A single game UI icon of ${subject}. Centered symbol, bold readable silhouette, simple flat lighting, high contrast, ${backdrop}, ${common}.`;
    case "ui":
      return `Roblox game UI background artwork: ${subject}. Deliberate composition with empty space for interface controls, cohesive palette, readable contrast, subtle depth, ${common}.`;
    case "decal":
    default:
      return `Game-ready Roblox decal illustration of ${subject}. One centered subject filling most of the frame with a small margin, bold shapes, strong contrast, clean edges, ${backdrop}, ${common}.`;
  }
}

/** What the painter should avoid. Weak generations show up as lettering, noise or a duplicate
 *  subject more often than as a missing one. A cut-out also has to avoid anything on the backdrop,
 *  because a painted shadow or vignette survives the matte as a grey smear. A texture also has to
 *  avoid anything that breaks the tiling: a lit centre, dark corners, a horizon or a 3D object. */
export function imageNegativePrompt(transparent: boolean, kind: ImageKind = "decal"): string {
  const base = "text, lettering, typography, watermark, logo, signature, blurry, out of focus, low detail, jpeg artifacts, noise, duplicate subject, collage, multiple panels, frame, border, cropped subject";
  if (kind === "texture") {
    const texture = `${base}, vignette, dark corners, spotlight, lighting gradient, horizon, perspective, central object, 3d render, scenery, landscape`;
    return transparent ? `${texture}, cast shadow, drop shadow, reflection, floor, ground plane` : texture;
  }
  return transparent
    ? `${base}, cast shadow, drop shadow, reflection, floor, ground plane, vignette, gradient background`
    : base;
}

/** Exposed for tests and diagnostics: a non-Roblox free image endpoint with a per-request seed. */
export function imageAssetUrl(
  prompt: string,
  kind: ImageKind,
  size: number,
  seed: number,
  transparent = kind === "decal" || kind === "icon",
): string {
  const query = new URLSearchParams({
    width: String(size),
    height: String(size),
    nologo: "true",
    model: "flux",
    seed: String(Math.abs(Math.trunc(seed)) % 2_147_483_647),
    negative_prompt: imageNegativePrompt(transparent, kind),
    // The painter can return a real alpha PNG for models that support it; the local matte below
    // still runs, so an older model that ignores this flag is not a regression.
    ...(transparent ? { transparent: "true" } : {}),
  });
  return `${IMAGE_API}/${encodeURIComponent(imagePromptFor(kind, prompt, transparent))}?${query.toString()}`;
}

function abortError(): Error {
  const error = new Error("Image generation stopped.");
  error.name = "AbortError";
  return error;
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(abortError());
    }, { once: true });
  });
}

function imageMime(bytes: Buffer): string | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** A free-tier failure often comes back as a near-flat square instead of an error. Saving that as
 *  the asset is worse than using the offline painter, so it is treated as a failed generation. */
export function isBlankImage(image: RgbaImage): boolean {
  const { width, height, data } = image;
  if (!data.length || width < 4 || height < 4) return true;
  const step = Math.max(1, Math.floor((width * height) / 2000));
  let red = 0;
  let green = 0;
  let blue = 0;
  let sampled = 0;
  for (let pixel = 0; pixel < width * height; pixel += step) {
    const at = pixel * 4;
    red += data[at];
    green += data[at + 1];
    blue += data[at + 2];
    sampled += 1;
  }
  if (!sampled) return true;
  const mean = [red / sampled, green / sampled, blue / sampled];
  let flat = 0;
  for (let pixel = 0; pixel < width * height; pixel += step) {
    const at = pixel * 4;
    const delta = Math.abs(data[at] - mean[0]) + Math.abs(data[at + 1] - mean[1]) + Math.abs(data[at + 2] - mean[2]);
    if (delta <= 12) flat += 1;
  }
  return flat / sampled > 0.98;
}

function transparentShare(image: RgbaImage): boolean {
  if (!image.data.length) return false;
  let transparent = 0;
  let sampled = 0;
  const step = Math.max(1, Math.floor(image.width * image.height / 4000));
  for (let pixel = 0; pixel < image.width * image.height; pixel += step) {
    if (image.data[pixel * 4 + 3] < 16) transparent += 1;
    sampled += 1;
  }
  return sampled > 0 && transparent / sampled > 0.02;
}

/** Rolls every pixel by the given offset, wrapping around both edges. */
function rollImage(data: Uint8Array, width: number, height: number, shiftX: number, shiftY: number): Uint8Array {
  const out = new Uint8Array(data.length);
  const sx = ((shiftX % width) + width) % width;
  const sy = ((shiftY % height) + height) % height;
  for (let y = 0; y < height; y += 1) {
    const sourceY = (y + sy) % height;
    for (let x = 0; x < width; x += 1) {
      const from = (sourceY * width + ((x + sx) % width)) * 4;
      const to = (y * width + x) * 4;
      out[to] = data[from];
      out[to + 1] = data[from + 1];
      out[to + 2] = data[from + 2];
      out[to + 3] = data[from + 3];
    }
  }
  return out;
}

/** Blends the two sides of a centre seam with a symmetric ramp: 50/50 at the seam, untouched at
 *  the band edge. Both sides meet at the same average value, so the seam disappears. */
function healSeam(data: Uint8Array, width: number, height: number, vertical: boolean): void {
  const length = vertical ? width : height;
  const other = vertical ? height : width;
  const seam = length >> 1;
  const band = Math.max(1, Math.min(seam - 1, length >> 4));
  for (let distance = 0; distance < band; distance += 1) {
    const t = distance / band;
    const weight = 0.5 * (1 - t * t * (3 - 2 * t));
    const low = seam - 1 - distance;
    const high = seam + distance;
    for (let along = 0; along < other; along += 1) {
      const a = vertical ? (along * width + low) * 4 : (low * width + along) * 4;
      const b = vertical ? (along * width + high) * 4 : (high * width + along) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        const va = data[a + channel];
        const vb = data[b + channel];
        data[a + channel] = Math.round(va + (vb - va) * weight);
        data[b + channel] = Math.round(vb + (va - vb) * weight);
      }
    }
  }
}

/**
 * Turns a painted image into a tile: the old wrap edges are moved to the centre cross, where the
 * two sides are blended with a symmetric ramp, then the image is rolled back. The left and right
 * edges and the top and bottom edges now match, so a texture repeats without a hard line.
 */
export function makeSeamless(image: RgbaImage): RgbaImage {
  const { width, height } = image;
  if (width < 16 || height < 16 || width % 2 !== 0 || height % 2 !== 0) return image;
  const data = rollImage(image.data, width, height, width >> 1, height >> 1);
  healSeam(data, width, height, true);
  healSeam(data, width, height, false);
  const healed = rollImage(data, width, height, width >> 1, height >> 1);
  return { width, height, data: healed };
}

/** Mean colour step across the wrap edges: 0 is a perfect tile, 255 is black meeting white. */
export function seamError(image: RgbaImage): number {
  const { width, height, data } = image;
  if (width < 2 || height < 2 || data.length < width * height * 4) return 255;
  let total = 0;
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    const left = y * width * 4;
    const right = (y * width + width - 1) * 4;
    total += Math.abs(data[left] - data[right]) + Math.abs(data[left + 1] - data[right + 1]) + Math.abs(data[left + 2] - data[right + 2]);
    count += 3;
  }
  for (let x = 0; x < width; x += 1) {
    const top = x * 4;
    const bottom = ((height - 1) * width + x) * 4;
    total += Math.abs(data[top] - data[bottom]) + Math.abs(data[top + 1] - data[bottom + 1]) + Math.abs(data[top + 2] - data[bottom + 2]);
    count += 3;
  }
  return total / count;
}

const CUT_FRINGE = 22;
const CUT_SOFT = 58;

/**
 * A hard alpha cut leaves the studio backdrop on the one-pixel edge of the subject, which reads as
 * a grey halo on a dark wall. This eats that fringe and gives the remaining edge a soft alpha.
 */
export function featherCutout(image: RgbaImage): RgbaImage {
  const { width, height } = image;
  if (width < 3 || height < 3) return image;
  const data = new Uint8Array(image.data);
  // The cut only cleared alpha, so the border still carries the backdrop colour.
  const samples: Array<[number, number, number]> = [];
  const collect = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    if (data[at + 3] < 16) samples.push([data[at], data[at + 1], data[at + 2]]);
  };
  for (let x = 0; x < width; x += 1) { collect(x, 0); collect(x, height - 1); }
  for (let y = 1; y < height - 1; y += 1) { collect(0, y); collect(width - 1, y); }
  if (!samples.length) return image;
  const backdrop = [0, 1, 2].map((channel) => {
    const values = samples.map((colour) => colour[channel]).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)] ?? 0;
  });
  const alpha = new Uint8Array(width * height);
  for (let index = 0; index < alpha.length; index += 1) alpha[index] = data[index * 4 + 3];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (alpha[index] === 0) continue;
      const onEdge = (x > 0 && alpha[index - 1] === 0) || (x + 1 < width && alpha[index + 1] === 0)
        || (y > 0 && alpha[index - width] === 0) || (y + 1 < height && alpha[index + width] === 0);
      if (!onEdge) continue;
      const at = index * 4;
      const distance = Math.hypot(data[at] - backdrop[0], data[at + 1] - backdrop[1], data[at + 2] - backdrop[2]);
      if (distance <= CUT_FRINGE) data[at + 3] = 0;
      else if (distance < CUT_SOFT) data[at + 3] = Math.round(255 * ((distance - CUT_FRINGE) / (CUT_SOFT - CUT_FRINGE)));
    }
  }
  return { width, height, data };
}

/**
 * Icons are the smallest asset and the one people see at full size. Painting them at twice the
 * target and letting the decoder shrink with best-quality filtering gives cleaner edges than
 * asking for 512 pixels directly. Larger assets are already at the painter's sweet spot.
 */
export function painterSizeFor(size: number): number {
  return size <= 768 ? Math.min(1536, size * 2) : size;
}

async function fetchPaintedImage(
  prompt: string,
  kind: ImageKind,
  size: number,
  options: RunImageOptions,
  transparent: boolean,
  seed: number,
): Promise<Buffer> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = imageAssetUrl(prompt, kind, painterSizeFor(size), seed, transparent);
  const retryDelays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  let lastFailure = "";
  for (let attempt = 0; attempt < retryDelays.length + 1; attempt += 1) {
    if (options.signal?.aborted) throw abortError();
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: { Accept: "image/png,image/jpeg,image/webp" },
        signal: requestSignal(options.signal, options.timeoutMs ?? 120_000),
      });
    } catch (error) {
      if (options.signal?.aborted) throw abortError();
      lastFailure = error instanceof Error ? error.message : String(error);
      if (attempt < retryDelays.length) {
        await wait(retryDelays[attempt], options.signal);
        continue;
      }
      break;
    }
    if (!response.ok) {
      const retryAfter = Number(response.headers.get("retry-after"));
      if (RETRYABLE_STATUS.has(response.status) && attempt < retryDelays.length) {
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(6_000, Math.max(1_000, retryAfter * 1_000))
          : retryDelays[attempt];
        await wait(waitMs, options.signal);
        continue;
      }
      const type = response.headers.get("content-type") ?? "";
      const detail = type.includes("json") ? (await response.text().catch(() => "")).slice(0, 180) : "";
      throw new Error(`The free image service could not paint this asset (HTTP ${response.status})${detail ? `: ${detail}` : ". Try again in a minute."}`);
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) throw new Error("The generated image is larger than the 24 MB limit.");
    let bytes: Buffer;
    try {
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (options.signal?.aborted) throw abortError();
      lastFailure = error instanceof Error ? error.message : String(error);
      if (attempt < retryDelays.length) {
        await wait(retryDelays[attempt], options.signal);
        continue;
      }
      break;
    }
    if (!imageMime(bytes)) throw new Error("The image service returned a file that is not a PNG, JPEG or WebP image.");
    if (bytes.length < 200) throw new Error("The image service returned an empty image.");
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error("The generated image is larger than the 24 MB limit.");
    return bytes;
  }
  throw new Error(`The free image service closed the connection before returning an image${lastFailure ? ` (${lastFailure.slice(0, 120)})` : ""}. Check your internet connection and try again.`);
}

/**
 * Paints, decodes, optionally cuts out the background, and saves a real PNG. The model only
 * receives a compact result; full image bytes never enter the chat context.
 */
export async function runAiImageTool(
  input: { prompt?: unknown; kind?: unknown; size?: unknown; transparent?: unknown },
  options: RunImageOptions,
): Promise<AiImageResult> {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw new Error("Describe the image asset you want to generate.");
  if (prompt.length > 700) throw new Error("The image prompt must be 700 characters or shorter.");
  if (!options.directory) throw new Error("No image output folder was provided.");

  const kind = normalizeImageKind(input.kind);
  const size = normalizeImageSize(input.size, kind);
  const transparent = normalizeTransparent(input.transparent, kind);
  let decoded: RgbaImage | null = null;
  let provider = "Pollinations free painter";
  let fallback = false;
  let fallbackReason: string | undefined;
  try {
    const firstSeed = options.seed ?? randomInt(1, 2_147_483_647);
    // A free-tier reply can be blank or undecodable for one seed and fine for the next, so try
    // again with a new seed (up to two extra tries) before dropping to the offline painter.
    const tries = Math.max(1, Math.min(3, (options.blankRetries ?? 1) + 1));
    let lastProblem = "The image service returned an image that could not be decoded.";
    for (let attempt = 0; attempt < tries; attempt += 1) {
      const seed = firstSeed + attempt * 7_919;
      const raw = await fetchPaintedImage(prompt, kind, size, options, transparent, seed);
      const candidate = await (options.decodeImageImpl ?? decodeImage)(raw, size);
      if (!candidate || candidate.width < 8 || candidate.height < 8) {
        lastProblem = "The image service returned an image that could not be decoded.";
        continue;
      }
      if (isBlankImage(candidate)) {
        lastProblem = "The painter returned a nearly blank image; retry with a more specific prompt.";
        continue;
      }
      decoded = candidate;
      break;
    }
    if (!decoded) throw new Error(lastProblem);
  } catch (error) {
    if (options.signal?.aborted) throw abortError();
    fallbackReason = error instanceof Error ? error.message : String(error);
    // The free painter is rate-limited and occasionally unavailable. A deterministic local
    // texture/emblem keeps image-asset generation usable without involving Roblox's AI.
    const local = generateFallbackImage(kind, prompt, size);
    decoded = local.image;
    provider = local.provider;
    fallback = true;
  }

  // A painted texture is almost never a true tile, so its wrap seams are healed before saving.
  // Transparent art has to sit on a surface or UI without a rectangle of studio backdrop: the
  // offline emblem already has a transparent background, and the painter's backdrop is cut and
  // feathered so the edge does not keep a grey fringe.
  let final: RgbaImage;
  if (fallback) final = decoded;
  else if (kind === "texture" && !transparent) final = makeSeamless(decoded);
  else if (transparent) final = featherCutout(removeImageBackground(decoded));
  else final = decoded;
  // Measure the real wrap step of a tileable texture, so the result text only reports a number it checked.
  const seam = kind === "texture" && !transparent ? seamError(final) : undefined;
  const png = encodePng(final.width, final.height, Buffer.from(final.data), 6);
  if (png.length > MAX_IMAGE_BYTES) throw new Error("The finished PNG is larger than the 24 MB limit.");
  const output = writeImageOutput({ png, prompt, kind, directory: options.directory, now: options.now });
  return {
    path: output.pngPath,
    bytes: png.length,
    width: final.width,
    height: final.height,
    kind,
    prompt,
    provider,
    transparent: transparent && transparentShare(final),
    fallback,
    ...(fallbackReason ? { fallbackReason } : {}),
    ...(seam !== undefined ? { seam: Math.round(seam * 10) / 10 } : {}),
  };
}

export function aiImageResultText(prompt: string, result: AiImageResult): string {
  return [
    `Generated a ${result.kind} image asset for: ${prompt}`,
    "The finished asset is shown inline in the chat.",
    `Saved: ${result.path}`,
    `Image: ${result.width}×${result.height} PNG, ${(result.bytes / 1024).toFixed(0)} KB${result.transparent ? ", transparent background" : ""}.`,
    ...(result.kind === "texture" && !result.transparent
      ? [
          `Seamless tile: makeSeamless blended the wrap seam so the left and right edges and the top and bottom edges repeat${
            result.seam !== undefined ? ` (measured wrap step ${result.seam.toFixed(1)}/255; 0 is a perfect match)` : ""
          }${(result.width & (result.width - 1)) === 0 && (result.height & (result.height - 1)) === 0 ? ", at a power-of-two size" : ""}, so it tiles in a Roblox texture, Decal or SurfaceAppearance.`,
        ]
      : []),
    `Provider: ${result.provider}. StudioForge's own image pipeline; no Roblox AI was used.`,
    ...(result.fallback && result.fallbackReason
      ? [`The free painter was unavailable (${result.fallbackReason.slice(0, 180)}), so this is the offline procedural asset.`]
      : []),
    "The PNG is local and was not uploaded. To use it in Roblox, upload it in Creator Dashboard → Development Items (or Studio's Asset Manager), then reference the returned image asset id from a Decal, ImageLabel or texture.",
  ].join("\n");
}