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
      "Generate a new 2D image asset with StudioForge's own free image painter: a decal, seamless material texture, game UI icon, or UI background. If that free service is unavailable, it paints a deterministic offline texture or emblem instead. It saves a PNG in Downloads/StudioForge AI/Images and shows the finished asset inline in the chat. Decals and icons are cut out to a real alpha PNG by default; set transparent to choose. This never uses Roblox's AI or Roblox's asset generators. It does not upload the image to Roblox, so the returned file must be uploaded once before a Decal or ImageLabel can reference its asset id. Use it when the user asks for image art, icons, decals, textures or UI backgrounds.",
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
          description: "Square output size in pixels: 256 to 2048. Defaults to 1024 (512 for icons). The image service may return a smaller size; the result reports the real dimensions.",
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
  return Math.max(256, Math.min(2048, Math.round(requested / 64) * 64));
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
      return `Seamless tileable game texture of ${subject}. Orthographic top-down material view, flat even lighting, high detail with consistent texel density, PBR albedo, no perspective, no objects, no scenery, no shadows, no seams, edges repeat perfectly, game-ready, ${common}.`;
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
 *  because a painted shadow or vignette survives the matte as a grey smear. */
export function imageNegativePrompt(transparent: boolean): string {
  const base = "text, lettering, typography, watermark, logo, signature, blurry, out of focus, low detail, jpeg artifacts, noise, duplicate subject, collage, multiple panels, frame, border, cropped subject";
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
    negative_prompt: imageNegativePrompt(transparent),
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
): Promise<Buffer> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const seed = options.seed ?? randomInt(1, 2_147_483_647);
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
    const raw = await fetchPaintedImage(prompt, kind, size, options, transparent);
    decoded = await (options.decodeImageImpl ?? decodeImage)(raw, size);
    if (!decoded || decoded.width < 8 || decoded.height < 8) {
      throw new Error("The image service returned an image that could not be decoded.");
    }
    if (isBlankImage(decoded)) {
      throw new Error("The painter returned a nearly blank image; retry with a more specific prompt.");
    }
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

  // Transparent art has to sit on a surface or UI without a rectangle of studio backdrop. The
  // offline emblem already has a transparent background; the painter's backdrop is cut and then
  // feathered so the edge does not keep a grey fringe.
  const final = fallback
    ? decoded
    : transparent
      ? featherCutout(removeImageBackground(decoded))
      : decoded;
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
  };
}

export function aiImageResultText(prompt: string, result: AiImageResult): string {
  return [
    `Generated a ${result.kind} image asset for: ${prompt}`,
    "The finished asset is shown inline in the chat.",
    `Saved: ${result.path}`,
    `Image: ${result.width}×${result.height} PNG, ${(result.bytes / 1024).toFixed(0)} KB${result.transparent ? ", transparent background" : ""}.`,
    `Provider: ${result.provider}. StudioForge's own image pipeline; no Roblox AI was used.`,
    ...(result.fallback && result.fallbackReason
      ? [`The free painter was unavailable (${result.fallbackReason.slice(0, 180)}), so this is the offline procedural asset.`]
      : []),
    "The PNG is local and was not uploaded. To use it in Roblox, upload it in Creator Dashboard → Development Items (or Studio's Asset Manager), then reference the returned image asset id from a Decal, ImageLabel or texture.",
  ].join("\n");
}