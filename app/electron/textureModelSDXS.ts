/**
 * SDXS-512-DreamShaper, running locally for the one thing a single-view sculptor cannot see:
 * the back of the subject.
 *
 * The model is a 0.3B one-step diffusion model exported to fp16 ONNX. On this machine the UNet
 * runs on WebGPU in about a second, and the text encoder/VAE fit comfortably in 4 GB because
 * each graph is loaded, used, and released before the next one. No prompt or image leaves the
 * computer and no API key is involved.
 *
 * SDXS is licensed under CreativeML Open RAIL++-M. The verified ONNX files are bundled in the
 * installer and read from resources; an older profile copy is still supported as a fallback.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bundledSdxsModelDir } from "./bundledAssets";
import { downloadFile } from "./localAI";
import { isGpuRuntimeError, ort, sdxsSupported } from "./ortRuntime";
import { encodePng, removeImageBackground, type RgbaImage } from "./meshTexture";

const MODEL_BASE = "https://huggingface.co/blinkfy/CVClass-SDXS-ONNX/resolve/main";
const MODEL_DIR = "sdxs-texture";
const SIGMA = 14.6146;
const GUIDANCE = 2;
/** CLIP is CPU work here; leave the other cores for the desktop and the 3D worker. */
const CPU_THREADS = Math.max(1, Math.min(2, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 4) || 1));
const NEGATIVE_SHARED = "front view, looking at camera, portrait, three-quarter view, 3/4 view, angled view, multiple views, grid, text, watermark, multiple objects, duplicate, cropped head, extra limbs";
/** The rear has no face at all, so suppressing facial features there is correct. */
const REAR_NEGATIVE_PROMPT = `${NEGATIVE_SHARED}, side view, face, eyes, snout, nose, both ears from the front`;
/** A profile needs one eye and a snout; the old rear negative erased them and produced rear views. */
const SIDE_NEGATIVE_PROMPT = `${NEGATIVE_SHARED}, frontal, both eyes, symmetrical front view, centered face, full face, front-facing snout`;
/** A material swatch must not turn into a picture of an object wearing that material. */
export const TEXTURE_SWATCH_NEGATIVE = "3d object, product photo, still life, cube, block, box, chest, trunk, container, furniture, bag, character, person, animal, face, scene, perspective, depth of field, shadow, specular highlight, reflection, folded fabric, seams, grid lines, frame, border, text, watermark, logo, letters, writing, label, blurry, low quality";

type ModelFile = { path: string; bytes: number };
const MODEL_FILES: ModelFile[] = [
  { path: "text_encoder/model.fp16.onnx", bytes: 246_280_550 },
  { path: "unet/model.fp16.onnx", bytes: 689_988_794 },
  { path: "vae_decoder/model.fp16.onnx", bytes: 2_468_157 },
  { path: "tokenizer/vocab.json", bytes: 1_059_962 },
  { path: "tokenizer/merges.txt", bytes: 524_619 },
  { path: "tokenizer/tokenizer_config.json", bytes: 737 },
  { path: "tokenizer/special_tokens_map.json", bytes: 472 },
];
const MODEL_BYTES = MODEL_FILES.reduce((total, file) => total + file.bytes, 0);
export const SDXS_MODEL_BYTES = MODEL_BYTES;

type BackPromptContext = {
  subject?: string;
  look?: string[];
  style?: string;
  category?: string;
  quadruped?: boolean;
} | null;

export type TextureView = "back" | "left" | "right";

/**
 * A rear and a profile need different negative prompts. Using the rear's "no eyes, no snout"
 * prompt for a side erased the profile and made the one-step model paint another front/rear
 * view. The side guard now blocks a frontal composition while allowing one eye and a snout.
 */
export function textureViewNegativePrompt(view: TextureView): string {
  return view === "back" ? REAR_NEGATIVE_PROMPT : SIDE_NEGATIVE_PROMPT;
}

/**
 * The painter is asked for a viewing angle rather than a texture swatch. The negative prompt is
 * applied with classifier-free guidance; a single-step model needs that guard or it tends to
 * draw the familiar front of the character. Rear wording stays exactly as verified on the RX
 * 6400; the side views use a screen direction that matches the atlas camera.
 */
export function textureViewPrompt(brief: BackPromptContext, fallback: string, view: TextureView): string {
  const subject = brief?.subject?.trim() || fallback.trim().replace(/\s+/g, " ").slice(0, 160);
  const animal = brief?.quadruped === true || /animal|creature/i.test(brief?.category ?? "");
  // Extra adjectives such as colour or studio style make this one-step model revert to the
  // familiar front view; colour is applied separately with the front's dominant body colour.
  if (view === "back") {
    const details = [
      animal ? "back of head" : "rear surface",
      animal ? "tail" : "",
      "directly behind",
      "flat rear elevation",
      "symmetrical back",
      "no face",
      "full body",
      "plain white background",
    ]
      .filter(Boolean)
      .join(", ");
    return `rear view of ${subject}, viewed from behind, ${details}`;
  }
  // A camera on the object's right sees the snout on the left side of the frame. Naming that
  // direction stops both side passes from producing the same profile.
  const facing = view === "right" ? "left" : "right";
  const details = [
    "strict side profile",
    "flat orthographic 90-degree elevation",
    "only one side of the body visible",
    animal ? "one visible eye" : "",
    animal ? "one ear visible" : "",
    animal ? `head facing ${facing}` : `front facing ${facing}`,
    animal ? `tail behind, snout to the ${facing}` : "",
    "no front-facing face",
    "no three-quarter view",
    "full body",
    "plain white background",
  ]
    .filter(Boolean)
    .join(", ");
  return `${view} side view of ${subject}, camera at the ${view} side, ${details}`;
}

/** Keeps the original rear-view entry point for callers and tests. */
export function backViewPrompt(brief: BackPromptContext, fallback: string): string {
  return textureViewPrompt(brief, fallback, "back");
}

/** Where the local back-view model lives: the installer bundle first, the profile second. */
export function sdxsModelDir(): string {
  const bundled = bundledSdxsModelDir();
  if (MODEL_FILES.every((file) => fileSize(path.join(bundled, file.path)) === file.bytes)) return bundled;
  let profile = process.env.SF_USER_DATA;
  if (!profile) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require("electron") as typeof import("electron");
    if (!electron.app) throw new Error("The desktop profile path is unavailable.");
    profile = electron.app.getPath("userData");
  }
  return path.join(path.resolve(profile), "addons", "local-3d", "models", MODEL_DIR);
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/**
 * True only on a build that ships the ONNX runtime and when every graph and tokenizer file is
 * present at its published size. The macOS package deliberately omits both, so checking the
 * model directory alone would advertise a feature that cannot start.
 */
export function sdxsAvailable(platform: NodeJS.Platform = process.platform): boolean {
  if (!sdxsSupported(platform)) return false;
  let dir: string;
  try {
    dir = sdxsModelDir();
  } catch {
    // A clean checkout or a non-Electron test run has no profile path; report unavailable.
    return false;
  }
  return MODEL_FILES.every((file) => fileSize(path.join(dir, file.path)) === file.bytes);
}

/**
 * Downloads only missing or incomplete files. `downloadFile` keeps a resumable `.part` and
 * checks the final size, so an interrupted first build does not discard 690 MB of progress.
 */
async function ensureSdxsModel(onProgress?: (message: string, percent: number) => void): Promise<string> {
  if (!sdxsSupported()) {
    throw new Error("The local reference-texture model is included in the Windows build only.");
  }
  const dir = sdxsModelDir();
  fs.mkdirSync(dir, { recursive: true });
  let completed = MODEL_FILES.reduce((total, file) => total + (fileSize(path.join(dir, file.path)) === file.bytes ? file.bytes : 0), 0);
  for (const file of MODEL_FILES) {
    const target = path.join(dir, file.path);
    if (fileSize(target) === file.bytes) continue;
    onProgress?.(`Downloading the on-PC back-view model — ${file.path}`, Math.round((completed / MODEL_BYTES) * 6));
    // A single graph can take a little while on a slow connection; the timeout is a guard
    // against a dead socket, not a speed target.
    const signal = AbortSignal.timeout(15 * 60_000);
    await downloadFile(`${MODEL_BASE}/${file.path}`, target, {
      signal,
      expectedBytes: file.bytes,
      onProgress: (received, total) => {
        const fileFraction = total > 0 ? Math.min(1, received / total) : 0;
        const percent = Math.round(((completed + file.bytes * fileFraction) / MODEL_BYTES) * 6);
        onProgress?.(`Downloading the on-PC back-view model — ${Math.round(fileFraction * 100)}%`, percent);
      },
    });
    completed += file.bytes;
  }
  onProgress?.("On-PC back-view model ready.", 6);
  return dir;
}

type TokenizerData = {
  vocab: Record<string, number>;
  merges: Map<string, number>;
  byteEncoder: Record<number, string>;
  cache: Map<string, string[]>;
  bos: number;
  eos: number;
};

let tokenizerPromise: Promise<TokenizerData> | null = null;

function bytesToUnicode(): Record<number, string> {
  const bytes: number[] = [];
  for (let value = 33; value <= 126; value += 1) bytes.push(value);
  for (let value = 161; value <= 172; value += 1) bytes.push(value);
  for (let value = 174; value <= 255; value += 1) bytes.push(value);
  const chars = bytes.map((value) => String.fromCharCode(value));
  let extra = 0;
  for (let value = 0; value < 256; value += 1) {
    if (bytes.includes(value)) continue;
    bytes.push(value);
    chars.push(String.fromCharCode(256 + extra));
    extra += 1;
  }
  const result: Record<number, string> = {};
  bytes.forEach((value, index) => {
    result[value] = chars[index];
  });
  return result;
}

async function loadTokenizer(): Promise<TokenizerData> {
  if (tokenizerPromise) return tokenizerPromise;
  tokenizerPromise = (async () => {
    const dir = path.join(sdxsModelDir(), "tokenizer");
    const raw = JSON.parse(await fs.promises.readFile(path.join(dir, "vocab.json"), "utf8")) as Record<string, number>;
    const mergeText = await fs.promises.readFile(path.join(dir, "merges.txt"), "utf8");
    const merges = new Map<string, number>();
    for (const line of mergeText.split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      if (!merges.has(line)) merges.set(line, merges.size);
    }
    const bos = raw["<|startoftext|>"];
    const eos = raw["<|endoftext|>"];
    if (typeof bos !== "number" || typeof eos !== "number") throw new Error("The local back-view tokenizer is missing its CLIP tokens.");
    return { vocab: raw, merges, byteEncoder: bytesToUnicode(), cache: new Map(), bos, eos };
  })().catch((error) => {
    tokenizerPromise = null;
    throw error;
  });
  return tokenizerPromise;
}

function bpe(token: string, data: TokenizerData): string[] {
  const cached = data.cache.get(token);
  if (cached) return cached;
  let word = Array.from(token);
  if (!word.length) return [];
  word[word.length - 1] += "</w>";
  const pairsOf = (parts: string[]): Set<string> => {
    const pairs = new Set<string>();
    for (let index = 0; index + 1 < parts.length; index += 1) pairs.add(`${parts[index]} ${parts[index + 1]}`);
    return pairs;
  };
  let pairs = pairsOf(word);
  while (pairs.size) {
    let best: string | null = null;
    let rank = Infinity;
    for (const pair of pairs) {
      const value = data.merges.get(pair);
      if (value !== undefined && value < rank) {
        rank = value;
        best = pair;
      }
    }
    if (best === null) break;
    const [first, second] = best.split(" ");
    const next: string[] = [];
    for (let index = 0; index < word.length; index += 1) {
      if (index + 1 < word.length && word[index] === first && word[index + 1] === second) {
        next.push(first + second);
        index += 1;
      } else {
        next.push(word[index]);
      }
    }
    word = next;
    pairs = pairsOf(word);
  }
  data.cache.set(token, word);
  return word;
}

/** CLIP's byte-level BPE, including the start/end tokens and padding to 77 positions. */
export async function tokenizeClip(text: string): Promise<number[]> {
  const data = await loadTokenizer();
  const pattern = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/giu;
  const words = text.normalize("NFKC").toLowerCase().match(pattern) ?? [];
  const ids = [data.bos];
  for (const word of words) {
    let encoded = "";
    for (const byte of Buffer.from(word, "utf8")) encoded += data.byteEncoder[byte];
    for (const piece of bpe(encoded, data)) {
      const id = data.vocab[piece];
      if (typeof id === "number") ids.push(id);
    }
  }
  ids.push(data.eos);
  if (ids.length > 77) {
    ids.length = 76;
    ids.push(data.eos);
  }
  while (ids.length < 77) ids.push(data.eos);
  return ids;
}

type OpenSession = { session: ort.InferenceSession; gpu: boolean };

async function releaseSession(session: ort.InferenceSession): Promise<void> {
  try {
    await session.release();
  } catch {
    // A lost GPU device can reject release; the caller is already falling back to the material.
  }
}

function runtimeOptions(provider: "webgpu" | "cpu"): ort.SessionOptions {
  return {
    graphOptimizationLevel: "all",
    executionProviders: [provider],
    // CPU CLIP and VAE graphs must not take every core away from the foreground app.
    ...(provider === "cpu" ? { intraOpNumThreads: CPU_THREADS, interOpNumThreads: 1 } : {}),
  };
}

async function openSession(file: string, provider: "webgpu" | "cpu"): Promise<OpenSession> {
  return {
    session: await ort.InferenceSession.create(file, runtimeOptions(provider)),
    gpu: provider === "webgpu",
  };
}

function inputType(session: ort.InferenceSession, name: string): string {
  const metadata = (session as unknown as { inputMetadata?: Array<{ name: string; type: string }> }).inputMetadata;
  return metadata?.find((entry) => entry.name === name)?.type ?? "float32";
}

function float32ToFloat16(value: number): number {
  const view = new Float32Array(1);
  const int = new Int32Array(view.buffer);
  view[0] = value;
  const bits = int[0];
  const sign = (bits >>> 16) & 0x8000;
  let exponent = ((bits >>> 23) & 0xff) - 127 + 15;
  let mantissa = bits & 0x7fffff;
  if (exponent <= 0) {
    if (exponent < -10) return sign;
    mantissa = (mantissa | 0x800000) >> (1 - exponent);
    return sign | ((mantissa + 0x1000) >> 13);
  }
  if (exponent >= 31) return sign | 0x7c00 | (mantissa ? 0x200 : 0);
  return sign | (exponent << 10) | ((mantissa + 0x1000) >> 13);
}

function halfToFloat(bits: number): number {
  const sign = (bits & 0x8000) << 16;
  let exponent = (bits >>> 10) & 0x1f;
  let mantissa = bits & 0x3ff;
  let out: number;
  if (exponent === 0) {
    if (mantissa === 0) out = sign;
    else {
      exponent = 1;
      while (!(mantissa & 0x400)) {
        mantissa <<= 1;
        exponent -= 1;
      }
      mantissa &= 0x3ff;
      out = sign | ((exponent + 127 - 15) << 23) | (mantissa << 13);
    }
  } else if (exponent === 31) {
    out = sign | 0x7f800000 | (mantissa << 13);
  } else {
    out = sign | ((exponent + 127 - 15) << 23) | (mantissa << 13);
  }
  return new Float32Array(new Int32Array([out]).buffer)[0];
}

function float32Data(tensor: ort.Tensor): Float32Array {
  if (tensor.type === "float32") return tensor.data as Float32Array;
  if (tensor.type === "float16") {
    const bits = tensor.data as unknown as ArrayLike<number>;
    const output = new Float32Array(bits.length);
    for (let index = 0; index < bits.length; index += 1) output[index] = halfToFloat(bits[index]);
    return output;
  }
  return Float32Array.from(tensor.data as ArrayLike<number>, Number);
}

function tensorFor(session: ort.InferenceSession, name: string, data: Float32Array, dims: number[]): ort.Tensor {
  const type = inputType(session, name);
  if (type.includes("float16")) {
    const half = new Uint16Array(data.length);
    for (let index = 0; index < data.length; index += 1) half[index] = float32ToFloat16(data[index]);
    return new ort.Tensor("float16", half, dims);
  }
  if (type.includes("int64")) {
    return new ort.Tensor("int64", BigInt64Array.from(data, (value) => BigInt(Math.trunc(value))), dims);
  }
  if (type.includes("int32")) {
    return new ort.Tensor("int32", Int32Array.from(data, Math.trunc), dims);
  }
  return new ort.Tensor("float32", data, dims);
}

function timestepTensor(session: ort.InferenceSession, name: string, value: number): ort.Tensor {
  const type = inputType(session, name);
  if (type.includes("float16")) {
    const data = new Uint16Array([float32ToFloat16(value)]);
    return new ort.Tensor("float16", data, [1]);
  }
  if (type.includes("int64")) return new ort.Tensor("int64", BigInt64Array.from([BigInt(value)]), [1]);
  if (type.includes("int32")) return new ort.Tensor("int32", Int32Array.from([value]), [1]);
  return new ort.Tensor("float32", Float32Array.from([value]), [1]);
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), 1 | value);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function latentNoise(seed: number): Float32Array {
  const random = mulberry32(seed || 1);
  const data = new Float32Array(4 * 64 * 64);
  for (let index = 0; index < data.length; index += 2) {
    const u = Math.max(random(), 1e-12);
    const v = random();
    const magnitude = Math.sqrt(-2 * Math.log(u)) * SIGMA;
    data[index] = magnitude * Math.cos(2 * Math.PI * v);
    if (index + 1 < data.length) data[index + 1] = magnitude * Math.sin(2 * Math.PI * v);
  }
  return data;
}

function averageColour(image: RgbaImage): [number, number, number] {
  let red = 0;
  let green = 0;
  let blue = 0;
  let count = 0;
  for (let index = 0; index < image.width * image.height; index += 1) {
    const at = index * 4;
    if (image.data[at + 3] < 160) continue;
    red += image.data[at];
    green += image.data[at + 1];
    blue += image.data[at + 2];
    count += 1;
  }
  return count ? [red / count, green / count, blue / count] : [128, 128, 128];
}

/** The dominant opaque colour, so eyes or a dark accessory do not become the back's body colour. */
function dominantColour(image: RgbaImage): [number, number, number] {
  const bins = new Uint32Array(16 * 16 * 16);
  for (let index = 0; index < image.width * image.height; index += 1) {
    const at = index * 4;
    if (image.data[at + 3] < 160) continue;
    bins[((image.data[at] >> 4) << 8) | ((image.data[at + 1] >> 4) << 4) | (image.data[at + 2] >> 4)] += 1;
  }
  let best = 0;
  let bestCount = 0;
  for (let index = 0; index < bins.length; index += 1) {
    if (bins[index] > bestCount) {
      best = index;
      bestCount = bins[index];
    }
  }
  if (!bestCount) return averageColour(image);
  const key = best;
  let red = 0;
  let green = 0;
  let blue = 0;
  let count = 0;
  for (let index = 0; index < image.width * image.height; index += 1) {
    const at = index * 4;
    if (image.data[at + 3] < 160) continue;
    if ((((image.data[at] >> 4) << 8) | ((image.data[at + 1] >> 4) << 4) | (image.data[at + 2] >> 4)) !== key) continue;
    red += image.data[at];
    green += image.data[at + 1];
    blue += image.data[at + 2];
    count += 1;
  }
  return count ? [red / count, green / count, blue / count] : averageColour(image);
}

/**
 * The model often invents the right form but a neutral studio colour. Preserve the generated
 * folds and highlights by transferring the front's dominant hue through each pixel's
 * luminance; a per-channel gain can leave blue studio fringes visibly blue on a red subject.
 */
function matchFrontColour(image: RgbaImage, front: RgbaImage): RgbaImage {
  if (!image.width || !image.height) return image;
  const target = dominantColour(front);
  const source = averageColour(image);
  const targetLum = Math.max(8, target[0] * 0.2126 + target[1] * 0.7152 + target[2] * 0.0722);
  const sourceLum = Math.max(8, source[0] * 0.2126 + source[1] * 0.7152 + source[2] * 0.0722);
  const distance = Math.hypot(target[0] - source[0], target[1] - source[1], target[2] - source[2]);
  if (distance < 38) return image;
  const data = new Uint8Array(image.data);
  for (let index = 0; index < image.width * image.height; index += 1) {
    const at = index * 4;
    if (data[at + 3] === 0) continue;
    const lum = Math.max(1, data[at] * 0.2126 + data[at + 1] * 0.7152 + data[at + 2] * 0.0722);
    const shade = Math.max(0.38, Math.min(1.55, lum / sourceLum));
    for (let channel = 0; channel < 3; channel += 1) {
      const tinted = target[channel] * shade;
      data[at + channel] = Math.max(0, Math.min(255, Math.round(data[at + channel] * 0.08 + tinted * 0.92)));
    }
  }
  return { width: image.width, height: image.height, data };
}

/**
 * A one-step float16 model can technically run on the CPU but produces rainbow pixel noise
 * instead of an image. Measure the local luminance gradient inside the matte and reject that
 * output so the builder keeps the clean material rear rather than baking noise into the model.
 */
export function backViewLooksUsable(image: RgbaImage, maximumDetail = 55): boolean {
  const { width, height, data } = image;
  if (width < 16 || height < 16) return false;
  const at = (x: number, y: number) => (y * width + x) * 4;
  const luminance = (x: number, y: number) => {
    const offset = at(x, y);
    return data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722;
  };
  let samples = 0;
  let detail = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      if (data[at(x, y) + 3] < 128) continue;
      if (data[at(x - 1, y) + 3] < 128 || data[at(x + 1, y) + 3] < 128) continue;
      if (data[at(x, y - 1) + 3] < 128 || data[at(x, y + 1) + 3] < 128) continue;
      const centre = luminance(x, y);
      detail += Math.abs(centre - luminance(x - 1, y))
        + Math.abs(centre - luminance(x + 1, y))
        + Math.abs(centre - luminance(x, y - 1))
        + Math.abs(centre - luminance(x, y + 1));
      samples += 1;
    }
  }
  if (samples < width * height * 0.01) return false;
  return detail / (samples * 4) <= maximumDetail;
}

/**
 * A material swatch is expected to be detailed, so the smooth-view quality gate is too strict;
 * this rejects only the extreme high-frequency noise the fp16 UNet produces on a CPU fallback.
 */
export function textureSwatchLooksUsable(image: RgbaImage, maximumDetail = 55): boolean {
  if (image.width < 64 || image.height < 64) return false;
  let opaque = 0;
  for (let index = 3; index < image.data.length; index += 4) if (image.data[index] > 32) opaque += 1;
  if (opaque < image.width * image.height * 0.5) return false;
  return backViewLooksUsable(image, maximumDetail);
}

/** Drop the faint grey/cyan matte fringe that a saliency model leaves around the silhouette. */
function cleanGeneratedMatte(image: RgbaImage): RgbaImage {
  const data = new Uint8Array(image.data);
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] >= 48) continue;
    data[index] = 0;
    data[index + 1] = 0;
    data[index + 2] = 0;
    data[index + 3] = 0;
  }
  return { width: image.width, height: image.height, data };
}

type Matte = (image: RgbaImage) => Promise<RgbaImage>;

export type BackViewOptions = {
  front: RgbaImage;
  brief?: BackPromptContext;
  prompt: string;
  /** Which unseen face of the subject to paint. Defaults to the rear. */
  view?: TextureView;
  seed?: number;
  matte?: Matte;
  onProgress?: (message: string, percent: number) => void;
};

export type BackViewResult = {
  image: RgbaImage;
  prompt: string;
  seed: number;
  generatedInMs: number;
  gpu: boolean;
};

export type TextureViewsOptions = {
  front: RgbaImage;
  brief?: BackPromptContext;
  prompt: string;
  views?: TextureView[];
  seeds?: Partial<Record<TextureView, number>>;
  matte?: Matte;
  onProgress?: (message: string, percent: number) => void;
};

export type TextureViewsResult = {
  images: Partial<Record<TextureView, RgbaImage>>;
  prompts: Partial<Record<TextureView, string>>;
  seeds: Partial<Record<TextureView, number>>;
  failures: Array<{ view: TextureView; message: string }>;
  generatedInMs: number;
  gpu: boolean;
};

export type TextureSwatchOptions = {
  prompt: string;
  negativePrompt?: string;
  seed?: number;
  onProgress?: (message: string, percent: number) => void;
};

export type TextureSwatchResult = {
  image: RgbaImage;
  prompt: string;
  negativePrompt: string;
  seed: number;
  generatedInMs: number;
  gpu: boolean;
};

/**
 * The local model is a general image model, so the swatch prompt has to say "flat material"
 * explicitly; otherwise it paints the object the material belongs to instead of the surface.
 */
export function textureSwatchPrompt(prompt: string): string {
  const subject = prompt.trim().replace(/\s+/g, " ").slice(0, 180);
  return `seamless ${subject} texture wallpaper, flat 2D material background filling the entire frame edge to edge, straight-on orthographic view, even diffuse lighting, no shadows, no objects, no product, no box, no container, no scene, no perspective, no border, no text, no watermark, high detail, photorealistic`;
}

function defaultSeed(view: TextureView): number {
  return view === "back" ? 31 : view === "right" ? 47 : 63;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Paints the requested views in one model residency. The old path loaded the 690 MB UNet, the
 * text encoder and the VAE for every angle; on a 4 GB card those repeated allocations were the
 * main source of desktop-wide stalls. The text encoder and VAE are tiny CPU graphs, the UNet
 * stays on the GPU, and every view shares the same sessions.
 */
async function encodeClipText(session: ort.InferenceSession, text: string): Promise<Float32Array> {
  const ids = await tokenizeClip(text);
  const inputName = session.inputNames[0];
  const result = await session.run({
    [inputName]: new ort.Tensor("int64", BigInt64Array.from(ids, (id) => BigInt(id)), [1, 77]),
  });
  const output = result[session.outputNames[0]] ?? Object.values(result)[0];
  return Float32Array.from(float32Data(output));
}

async function decodeLatentToImage(session: ort.InferenceSession, latent: Float32Array): Promise<RgbaImage> {
  const inputName = session.inputNames[0];
  const result = await session.run({
    [inputName]: tensorFor(session, inputName, latent, [1, 4, 64, 64]),
  });
  const imageTensor = result[session.outputNames[0]] ?? Object.values(result)[0];
  const pixels = float32Data(imageTensor);
  const height = Number(imageTensor.dims[2]);
  const width = Number(imageTensor.dims[3]);
  if (!width || !height || pixels.length < width * height * 3) {
    throw new Error("The local texture model returned an empty image.");
  }
  const plane = width * height;
  const rgba = new Uint8Array(plane * 4);
  for (let index = 0; index < plane; index += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const value = (pixels[channel * plane + index] / 2 + 0.5) * 255;
      rgba[index * 4 + channel] = Math.max(0, Math.min(255, Math.round(value)));
    }
    rgba[index * 4 + 3] = 255;
  }
  return { width, height, data: rgba };
}

/**
 * Paints a flat, tileable material swatch from a text prompt. Unlike the view painter, this
 * keeps the whole image because the result is the texture itself, not a subject on a backdrop.
 * WebGPU is tried first; the CPU backend is attempted rather than refusing to run on an AMD
 * machine. If the one-step fp16 model produces CPU noise, the caller falls back to the built-in
 * painter instead of baking noise into the mesh.
 */
export async function generateTextureSwatch(options: TextureSwatchOptions): Promise<TextureSwatchResult> {
  const description = options.prompt.trim();
  if (!description) throw new Error("Describe the texture you want.");
  const prompt = textureSwatchPrompt(description);
  const negative = options.negativePrompt?.trim() || TEXTURE_SWATCH_NEGATIVE;
  const seed = options.seed ?? 31;
  const started = Date.now();
  const dir = await ensureSdxsModel(options.onProgress);
  options.onProgress?.("Encoding the local texture prompt…", 7);

  const [hidden, negativeHidden] = await (async () => {
    const text = await openSession(path.join(dir, "text_encoder", "model.fp16.onnx"), "cpu");
    try {
      return [await encodeClipText(text.session, prompt), await encodeClipText(text.session, negative)] as const;
    } finally {
      await releaseSession(text.session);
    }
  })();

  let unet: OpenSession;
  let gpu = true;
  try {
    unet = await openSession(path.join(dir, "unet", "model.fp16.onnx"), "webgpu");
  } catch {
    gpu = false;
    options.onProgress?.("WebGPU could not start; trying the local CPU backend…", 8);
    unet = await openSession(path.join(dir, "unet", "model.fp16.onnx"), "cpu");
  }

  const rawLatent = latentNoise(seed);
  const sample = new Float32Array(rawLatent.length);
  const divisor = Math.sqrt(SIGMA * SIGMA + 1);
  for (let at = 0; at < sample.length; at += 1) sample[at] = rawLatent[at] / divisor;

  const noise = new Float32Array(rawLatent.length);
  try {
    const run = async (conditioning: Float32Array): Promise<Float32Array> => {
      const feeds: Record<string, ort.Tensor> = {};
      for (const name of unet.session.inputNames) {
        if (/sample|latent/i.test(name)) feeds[name] = tensorFor(unet.session, name, sample, [1, 4, 64, 64]);
        else if (/timestep/i.test(name)) feeds[name] = timestepTensor(unet.session, name, 999);
        else if (/encoder|hidden|cond/i.test(name)) feeds[name] = tensorFor(unet.session, name, conditioning, [1, 77, 768]);
        else throw new Error(`Unknown texture UNet input: ${name}`);
      }
      const result = await unet.session.run(feeds);
      const output = result[unet.session.outputNames[0]] ?? Object.values(result)[0];
      return float32Data(output);
    };
    const positive = await run(hidden);
    const negativeValue = await run(negativeHidden);
    for (let at = 0; at < noise.length; at += 1) {
      noise[at] = negativeValue[at] + GUIDANCE * (positive[at] - negativeValue[at]);
    }
  } finally {
    await releaseSession(unet.session);
  }

  const decoded = new Float32Array(rawLatent.length);
  for (let at = 0; at < decoded.length; at += 1) decoded[at] = rawLatent[at] - SIGMA * noise[at];
  options.onProgress?.("Decoding the painted texture locally…", 10);
  const vae = await openSession(path.join(dir, "vae_decoder", "model.fp16.onnx"), "cpu");
  let image: RgbaImage;
  try {
    image = await decodeLatentToImage(vae.session, decoded);
  } finally {
    await releaseSession(vae.session);
  }
  // The CPU fp16 fallback is the only path that produces rainbow noise; keep that gate strict.
  // A real GPU texture may legitimately contain high-frequency detail, so allow it there.
  if (!textureSwatchLooksUsable(image, gpu ? 210 : 55)) {
    throw new Error("The local texture model returned an unusable image.");
  }
  return {
    image,
    prompt,
    negativePrompt: negative,
    seed,
    generatedInMs: Date.now() - started,
    gpu,
  };
}

export type PromptReferenceOptions = {
  prompt: string;
  seed?: number;
  onProgress?: (message: string, percent: number) => void;
};

export type PromptReferenceResult = {
  bytes: Buffer;
  mimeType: "image/png";
  prompt: string;
  seed: number;
  generatedInMs: number;
  gpu: boolean;
};

const PROMPT_REFERENCE_NEGATIVE = "multiple views, grid, collage, contact sheet, text, watermark, logo, cropped head, cropped feet, close-up, side view, rear view, duplicate, extra limbs, blurry, low quality, heavy shadow";

/** A centred front reference for the own model's image branch, painted by the local SDXS model. */
export function promptReferencePrompt(prompt: string): string {
  const subject = prompt.trim().replace(/\s+/g, " ").slice(0, 180);
  return `three-quarter view of ${subject}, centred full subject, entire object visible, isolated on a pure white seamless studio background, bright high-key even lighting, no shadows, no shadow under the object, complete silhouette, product reference photo, sharp focus, no text, no watermark`;
}

/**
 * Paints a front-facing reference locally. The own model's image branch needs a matted subject
 * and a clean silhouette; using the same local SDXS weights avoids depending on a remote image
 * service while keeping the 3D inference itself on this PC.
 */
export async function generatePromptReference(options: PromptReferenceOptions): Promise<PromptReferenceResult> {
  const description = options.prompt.trim();
  if (!description) throw new Error("Describe the subject to paint a reference for.");
  const prompt = promptReferencePrompt(description);
  const seed = options.seed ?? 7;
  const started = Date.now();
  const dir = await ensureSdxsModel(options.onProgress);
  options.onProgress?.("Encoding the local reference prompt…", 6);

  const [hidden, negativeHidden] = await (async () => {
    const text = await openSession(path.join(dir, "text_encoder", "model.fp16.onnx"), "cpu");
    try {
      return [await encodeClipText(text.session, prompt), await encodeClipText(text.session, PROMPT_REFERENCE_NEGATIVE)] as const;
    } finally {
      await releaseSession(text.session);
    }
  })();

  const unet = await openSession(path.join(dir, "unet", "model.fp16.onnx"), "webgpu");
  const rawLatent = latentNoise(seed);
  const sample = new Float32Array(rawLatent.length);
  const divisor = Math.sqrt(SIGMA * SIGMA + 1);
  for (let at = 0; at < sample.length; at += 1) sample[at] = rawLatent[at] / divisor;
  const noise = new Float32Array(rawLatent.length);
  try {
    const run = async (conditioning: Float32Array): Promise<Float32Array> => {
      const feeds: Record<string, ort.Tensor> = {};
      for (const name of unet.session.inputNames) {
        if (/sample|latent/i.test(name)) feeds[name] = tensorFor(unet.session, name, sample, [1, 4, 64, 64]);
        else if (/timestep/i.test(name)) feeds[name] = timestepTensor(unet.session, name, 999);
        else if (/encoder|hidden|cond/i.test(name)) feeds[name] = tensorFor(unet.session, name, conditioning, [1, 77, 768]);
        else throw new Error(`Unknown reference UNet input: ${name}`);
      }
      const result = await unet.session.run(feeds);
      const output = result[unet.session.outputNames[0]] ?? Object.values(result)[0];
      return float32Data(output);
    };
    const positive = await run(hidden);
    const negative = await run(negativeHidden);
    for (let at = 0; at < noise.length; at += 1) {
      noise[at] = negative[at] + GUIDANCE * (positive[at] - negative[at]);
    }
  } finally {
    await releaseSession(unet.session);
  }

  options.onProgress?.("Decoding the reference on this PC…", 8);
  const decoded = new Float32Array(rawLatent.length);
  for (let at = 0; at < decoded.length; at += 1) decoded[at] = rawLatent[at] - SIGMA * noise[at];
  const vae = await openSession(path.join(dir, "vae_decoder", "model.fp16.onnx"), "cpu");
  let image: RgbaImage;
  try {
    image = await decodeLatentToImage(vae.session, decoded);
  } finally {
    await releaseSession(vae.session);
  }
  image = removeImageBackground(image);
  image = cleanGeneratedMatte(image);
  let opaque = 0;
  for (let index = 3; index < image.data.length; index += 4) if (image.data[index] > 32) opaque += 1;
  if (opaque < image.width * image.height * 0.05) throw new Error("The local reference model returned an empty subject.");
  if (!backViewLooksUsable(image, 210)) throw new Error("The local reference model returned an unusable image.");
  options.onProgress?.("Local reference ready.", 9);
  return {
    bytes: encodePng(image.width, image.height, Buffer.from(image.data), 6),
    mimeType: "image/png",
    prompt,
    seed,
    generatedInMs: Date.now() - started,
    gpu: true,
  };
}

export async function generateTextureViews(options: TextureViewsOptions): Promise<TextureViewsResult> {
  const requested = options.views?.length
    ? Array.from(new Set(options.views))
    : (["back", "right", "left"] as TextureView[]);
  const started = Date.now();
  const dir = await ensureSdxsModel(options.onProgress);
  const prompts: Partial<Record<TextureView, string>> = {};
  const seeds: Partial<Record<TextureView, number>> = {};
  for (const view of requested) {
    prompts[view] = textureViewPrompt(options.brief ?? null, options.prompt, view);
    seeds[view] = options.seeds?.[view] ?? defaultSeed(view);
  }

  const textPath = path.join(dir, "text_encoder", "model.fp16.onnx");
  const unetPath = path.join(dir, "unet", "model.fp16.onnx");
  const vaePath = path.join(dir, "vae_decoder", "model.fp16.onnx");
  const hidden: Partial<Record<TextureView, Float32Array>> = {};
  const negativeHidden: Partial<Record<TextureView, Float32Array>> = {};
  const images: Partial<Record<TextureView, RgbaImage>> = {};
  const failures: Array<{ view: TextureView; message: string }> = [];
  let gpu = true;

  options.onProgress?.("Encoding the local camera prompts…", 7);
  {
    const opened = await openSession(textPath, "cpu");
    try {
      const run = async (ids: number[]): Promise<Float32Array> => {
        const inputName = opened.session.inputNames[0];
        const result = await opened.session.run({
          [inputName]: new ort.Tensor("int64", BigInt64Array.from(ids, (id) => BigInt(id)), [1, 77]),
        });
        const output = result[opened.session.outputNames[0]] ?? Object.values(result)[0];
        return Float32Array.from(float32Data(output));
      };
      const negativeCache = new Map<string, Float32Array>();
      for (const view of requested) {
        hidden[view] = await run(await tokenizeClip(prompts[view] ?? options.prompt));
        const negativeText = textureViewNegativePrompt(view);
        let negative = negativeCache.get(negativeText);
        if (!negative) {
          negative = await run(await tokenizeClip(negativeText));
          negativeCache.set(negativeText, negative);
        }
        negativeHidden[view] = negative;
      }
    } finally {
      await releaseSession(opened.session);
    }
  }

  const latents: Partial<Record<TextureView, { rawLatent: Float32Array; noise: Float32Array }>> = {};
  let unet: OpenSession;
  try {
    unet = await openSession(unetPath, "webgpu");
  } catch (error) {
    gpu = false;
    throw new Error(
      "The 360° texture model could not start on the GPU. Keeping the clean front/rear material instead of running the noisy CPU fallback. "
      + (error instanceof Error ? error.message : String(error)),
    );
  }
  try {
    for (const [index, view] of requested.entries()) {
      options.onProgress?.(`Painting the ${view} view (${index + 1}/${requested.length}) on the GPU…`, 8 + index);
      const rawLatent = latentNoise(seeds[view] ?? defaultSeed(view));
      const sample = new Float32Array(rawLatent.length);
      const divisor = Math.sqrt(SIGMA * SIGMA + 1);
      for (let at = 0; at < sample.length; at += 1) sample[at] = rawLatent[at] / divisor;
      const run = async (conditioning: Float32Array): Promise<Float32Array> => {
        const feeds: Record<string, ort.Tensor> = {};
        for (const name of unet.session.inputNames) {
          if (/sample|latent/i.test(name)) feeds[name] = tensorFor(unet.session, name, sample, [1, 4, 64, 64]);
          else if (/timestep/i.test(name)) feeds[name] = timestepTensor(unet.session, name, 999);
          else if (/encoder|hidden|cond/i.test(name)) feeds[name] = tensorFor(unet.session, name, conditioning, [1, 77, 768]);
          else throw new Error(`Unknown back-view UNet input: ${name}`);
        }
        const result = await unet.session.run(feeds);
        const output = result[unet.session.outputNames[0]] ?? Object.values(result)[0];
        return float32Data(output);
      };
      try {
        const positive = await run(hidden[view] ?? hidden.back ?? hidden.right ?? hidden.left!);
        const negative = await run(negativeHidden[view] ?? negativeHidden.back ?? negativeHidden.right ?? negativeHidden.left!);
        const noise = new Float32Array(positive.length);
        for (let at = 0; at < noise.length; at += 1) {
          noise[at] = negative[at] + GUIDANCE * (positive[at] - negative[at]);
        }
        latents[view] = { rawLatent, noise };
        options.onProgress?.(`${view[0].toUpperCase()}${view.slice(1)} view painted.`, 9 + index);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push({ view, message });
        options.onProgress?.(
          `The ${view} view could not be painted. ${isGpuRuntimeError(error)
            ? "The GPU lost its context; skipping the slow CPU retry that only produces noise."
            : message}`,
          9 + index,
        );
        if (isGpuRuntimeError(error)) {
          gpu = false;
          break;
        }
      }
      // Give the desktop compositor a turn between GPU-heavy views instead of stacking them.
      await sleep(90);
    }
  } finally {
    await releaseSession(unet.session);
  }

  const ready = requested.filter((view) => latents[view]);
  if (ready.length) {
    await sleep(100);
    options.onProgress?.("Decoding the painted view locally…", 10);
    const opened = await openSession(vaePath, "cpu");
    try {
      for (const view of ready) {
        const latent = latents[view];
        if (!latent) continue;
        try {
          const decoded = new Float32Array(latent.rawLatent.length);
          for (let at = 0; at < decoded.length; at += 1) decoded[at] = latent.rawLatent[at] - SIGMA * latent.noise[at];
          const inputName = opened.session.inputNames[0];
          const result = await opened.session.run({
            [inputName]: tensorFor(opened.session, inputName, decoded, [1, 4, 64, 64]),
          });
          const imageTensor = result[opened.session.outputNames[0]] ?? Object.values(result)[0];
          const pixels = float32Data(imageTensor);
          const height = Number(imageTensor.dims[2]);
          const width = Number(imageTensor.dims[3]);
          if (!width || !height || pixels.length < width * height * 3) throw new Error("The 360° texture model returned an empty image.");
          const plane = width * height;
          const rgba = new Uint8Array(plane * 4);
          for (let index = 0; index < plane; index += 1) {
            for (let channel = 0; channel < 3; channel += 1) {
              const value = (pixels[channel * plane + index] / 2 + 0.5) * 255;
              rgba[index * 4 + channel] = Math.max(0, Math.min(255, Math.round(value)));
            }
            rgba[index * 4 + 3] = 255;
          }
          let image: RgbaImage = { width, height, data: rgba };
          image = options.matte ? await options.matte(image) : removeImageBackground(image);
          image = cleanGeneratedMatte(image);
          let opaque = 0;
          for (let index = 3; index < image.data.length; index += 4) if (image.data[index] > 32) opaque += 1;
          if (opaque < image.width * image.height * 0.01) throw new Error("The 360° texture model returned an empty subject.");
          // CPU inference of this fp16 UNet returns noise; the quality gate rejects that. The
          // VAE runs on the CPU here only, after the GPU session has already gone away.
          if (!backViewLooksUsable(image, 55)) {
            throw new Error("The 360° texture model returned an unusable image; keeping the material side.");
          }
          images[view] = matchFrontColour(image, options.front);
          options.onProgress?.(`${view[0].toUpperCase()}${view.slice(1)} view decoded locally.`, 11);
        } catch (error) {
          failures.push({ view, message: error instanceof Error ? error.message : String(error) });
        }
      }
    } finally {
      await releaseSession(opened.session);
    }
  }

  if (Object.keys(images).length) {
    options.onProgress?.(`Painted ${Object.keys(images).length} of ${requested.length} requested view${requested.length === 1 ? "" : "s"}.`, 11);
  }
  return {
    images,
    prompts,
    seeds,
    failures,
    generatedInMs: Date.now() - started,
    gpu,
  };
}

/**
 * Generates one 512 px rear or side view and returns it as RGBA pixels. Everything is local; the
 * returned image is the model's guess, not a mirrored copy of the front. Kept as a thin wrapper
 * for tests and existing callers; the 360° path uses the shared-session entry point.
 */
export async function generateBackView(options: BackViewOptions): Promise<BackViewResult> {
  const { view: requestedView, seed, ...shared } = options;
  const view = requestedView ?? "back";
  const result = await generateTextureViews({
    ...shared,
    views: [view],
    ...(seed === undefined ? {} : { seeds: { [view]: seed } }),
  });
  const image = result.images[view];
  if (!image) {
    throw new Error(result.failures.find((failure) => failure.view === view)?.message
      ?? `The local texture model could not paint the ${view} view.`);
  }
  return {
    image,
    prompt: result.prompts[view] ?? "",
    seed: result.seeds[view] ?? defaultSeed(view),
    generatedInMs: result.generatedInMs,
    gpu: result.gpu,
  };
}
