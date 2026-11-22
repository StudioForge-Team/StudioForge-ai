/**
 * Hunyuan3D-2mini Turbo, running entirely on this PC.
 *
 * Tencent's 0.6B flow-matching shape model is a substantial upgrade over TripoSR's triplane
 * decoder: it spends several flow steps on the complete volume instead of inventing the unseen
 * side in one pass. The exported ONNX graphs are the same ones WaveSlice uses for local,
 * private image-to-3D. No service is contacted during reconstruction.
 *
 * Pipeline: reference -> 1022 px DINOv2 conditioning -> five flow steps (3072 latents)
 * -> VAE keys/values -> occupancy scan -> dual contouring -> 20k-budget decimation
 * -> a front-projected, editable 2K texture and normal map.
 *
 * The model is Tencent Hunyuan 3D 2.0 Community licensed, not MIT. The weights are downloaded
 * separately and are not redistributed inside this app.
 */
import fs from "node:fs";
import path from "node:path";
import { isGpuRuntimeError, ort } from "./ortRuntime";
import { normalizeGeneratedGlb } from "./meshGeneratorImage";
import {
  contourSurface,
  neuralModelDir,
  normalizeNormals,
  removeImageBackgroundAI,
  smoothSculpt,
  squareSubject,
  writeGlb,
  type NeuralBuild,
  type NeuralProgress,
} from "./meshGeneratorNeural";
import { simplifyMeshToBudget } from "./meshSimplify";
import type { MeshBrief } from "./meshUnderstanding";
import {
  addTextureToGlb,
  decodeImage,
  encodeTextureMaps,
  removeWatermark,
  wantsCleanBody,
  type RgbaImage,
} from "./meshTexture";

/** The model lives beside TripoSR, in its own folder so the two can be installed separately. */
export function hunyuanModelDir(): string {
  return path.join(neuralModelDir(), "hunyuan-mini");
}

const MODEL_FILES = {
  dino: { file: "dinov2_giant_1022_int8.onnx", minimum: 1_100_000_000 },
  dit: { file: "dit_turbo.onnx", minimum: 1_000_000_000 },
  vaeKv: { file: "vae_kv.onnx", minimum: 380_000_000 },
  vaeQuery: { file: "vae_query.onnx", minimum: 1_500_000 },
} as const;

/** True only when every graph is present and fully sized; partial downloads are not usable. */
export function hunyuanAvailable(): boolean {
  try {
    const dir = hunyuanModelDir();
    for (const model of Object.values(MODEL_FILES)) {
      if (fs.statSync(path.join(dir, model.file)).size < model.minimum) return false;
    }
    return true;
  } catch {
    return false;
  }
}

type Session = {
  session: ort.InferenceSession;
  file: string;
  gpu: boolean;
};

/** Sessions are kept here only so a failed/fallback build can release any that are still alive. */
const activeSessions = new Set<ort.InferenceSession>();

type SessionPolicy = { cpuOnly: boolean };

async function releaseSession(session: ort.InferenceSession): Promise<void> {
  activeSessions.delete(session);
  try {
    await session.release();
  } catch {
    // A lost GPU device can reject release; the caller is already falling back to CPU.
  }
}

/**
 * WebGPU keeps the 2.75 GB of weights and the attention work on the Radeon. If a graph cannot
 * use WebGPU, load just that graph on the CPU so a conversion gap does not disable the engine.
 */
async function openSession(file: string, providers: string[]): Promise<Session> {
  let lastError: unknown = null;
  for (const provider of providers) {
    try {
      return {
        file,
        gpu: provider !== "cpu",
        session: await ort.InferenceSession.create(file, {
          graphOptimizationLevel: "all",
          executionProviders: [provider],
          // A CPU fallback must not consume every core while the user is trying to use the PC.
          ...(provider === "cpu" ? { intraOpNumThreads: 2, interOpNumThreads: 1 } : {}),
        }),
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("No ONNX Runtime execution provider could load this model.");
}

/**
 * Loads one graph, uses it, and releases it before the next graph. Holding DINO, DiT and both
 * VAE graphs together needs about 16 MB more than this 4 GB card has; the sequential path keeps
 * peak VRAM to one large graph while doing exactly the same number of file reads on a cold build.
 */
async function withSession<T>(
  file: string,
  run: (session: ort.InferenceSession, gpu: boolean) => Promise<T>,
  policy: SessionPolicy = { cpuOnly: false },
  onCpuFallback?: () => void,
  providers: string[] = ["webgpu", "cpu"],
): Promise<T> {
  let entry = await openSession(file, policy.cpuOnly ? ["cpu"] : providers);
  if (!entry.gpu) policy.cpuOnly = true;
  activeSessions.add(entry.session);
  try {
    try {
      return await run(entry.session, entry.gpu);
    } catch (error) {
      // A device reset happens after the graph has run, while ORT is downloading its output.
      // The session cannot be reused once that happens; reload this graph on the CPU and rerun
      // the same step. Keep later graphs on CPU too, so a dead device is not retried repeatedly.
      if (!entry.gpu || !isGpuRuntimeError(error)) throw error;
      await releaseSession(entry.session);
      policy.cpuOnly = true;
      try {
        onCpuFallback?.();
      } catch {
        // Progress reporting must not prevent the CPU retry.
      }
      entry = await openSession(file, ["cpu"]);
      activeSessions.add(entry.session);
      return await run(entry.session, false);
    }
  } finally {
    await releaseSession(entry.session);
  }
}

/** Frees GPU memory before a fallback engine starts. */
export function disposeHunyuanSessions(): void {
  for (const session of activeSessions) {
    try {
      session.release();
    } catch {
      // A failed release must not make the fallback unusable.
    }
  }
  activeSessions.clear();
}

export type HunyuanInput = {
  prompt: string;
  image: { bytes: Buffer; mimeType: string };
  /** Decoded in the main process, where Electron's nativeImage decoder is available. */
  decodedImage?: RgbaImage;
  detail: string;
  maxTriangles?: number;
  brief?: MeshBrief | null;
  cleanWatermark?: boolean;
  seed?: number;
};

const LATENT_COUNT = 3072;
const LATENT_CHANNELS = 64;
const ENCODER_SIZE = 1022;
const QUERY_BATCH = 131_072;
const BOX = 1.01;

/** The consistency flow-matching schedule from the checkpoint: five Euler steps, noise to shape. */
export const HUNYUAN_SIGMAS = [0, 199 / 999, 399 / 999, 599 / 999, 799 / 999, 1] as const;

/** Hunyuan expects a white studio background and a subject filling about 85% of the frame. */
function prepareHunyuanSubject(subject: RgbaImage): { textureSubject: RgbaImage; tensor: Float32Array } {
  const encoder = squareSubject(subject, ENCODER_SIZE, "white");
  const textureSubject = squareSubject(subject, 2048, "none");
  const pixels = ENCODER_SIZE * ENCODER_SIZE;
  const tensor = new Float32Array(3 * pixels);
  for (let i = 0; i < pixels; i += 1) {
    tensor[i] = encoder.data[i * 4] / 255;
    tensor[pixels + i] = encoder.data[i * 4 + 1] / 255;
    tensor[2 * pixels + i] = encoder.data[i * 4 + 2] / 255;
  }
  return { textureSubject, tensor };
}

function seedFromPrompt(prompt: string): number {
  let hash = 2_166_136_261;
  for (let i = 0; i < prompt.length; i += 1) {
    hash ^= prompt.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash ^ 0x9e37_79b9) >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b_79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function gaussian(random: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = random();
  while (v === 0) v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Decodes the float16 output of DINO/VAE if an ONNX graph returns it as raw half words. */
function asFloat32(data: unknown): Float32Array {
  if (data instanceof Float32Array) return data;
  const Float16 = (globalThis as unknown as { Float16Array?: new (source: ArrayLike<number>) => Float32Array }).Float16Array;
  if (Float16 && data instanceof Float16) return Float32Array.from(data);
  if (data instanceof Uint16Array) {
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i += 1) {
      const half = data[i];
      const sign = (half & 0x8000) ? -1 : 1;
      const exponent = (half >>> 10) & 0x1f;
      const fraction = half & 0x03ff;
      out[i] = exponent === 0
        ? sign * 2 ** -14 * (fraction / 1024)
        : exponent === 31
          ? fraction ? Number.NaN : sign * Infinity
          : sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
    }
    return out;
  }
  if (data instanceof Float64Array) return Float32Array.from(data);
  throw new Error("The local model returned an unsupported tensor type.");
}

async function sampleLatents(
  dit: ort.InferenceSession,
  cond: ort.Tensor,
  seed: number,
  onStep: (step: number) => void,
): Promise<Float32Array> {
  const count = LATENT_COUNT * LATENT_CHANNELS;
  const random = mulberry32(seed);
  const x = new Float32Array(count);
  for (let i = 0; i < count; i += 1) x[i] = gaussian(random);
  const guidance = new ort.Tensor("float32", new Float32Array([5]), [1]);
  const names = dit.inputNames;
  const xName = names.find((name) => /^x$/i.test(name)) ?? names[0];
  const tName = names.find((name) => /^t$/i.test(name)) ?? names[1];
  const condName = names.find((name) => /cond/i.test(name)) ?? names[2];
  const guidanceName = names.find((name) => /guid/i.test(name)) ?? names[3];
  const outputName = dit.outputNames[0];

  for (let step = 0; step + 1 < HUNYUAN_SIGMAS.length; step += 1) {
    const sigma = HUNYUAN_SIGMAS[step];
    const next = HUNYUAN_SIGMAS[step + 1];
    onStep(step);
    const result = await dit.run({
      [xName]: new ort.Tensor("float32", x, [1, LATENT_COUNT, LATENT_CHANNELS]),
      [tName]: new ort.Tensor("float32", new Float32Array([sigma]), [1]),
      [condName]: cond,
      [guidanceName]: guidance,
    });
    const velocity = asFloat32((result[outputName] ?? Object.values(result)[0])?.data);
    const delta = next - sigma;
    for (let i = 0; i < x.length; i += 1) x[i] += delta * velocity[i];
  }
  return x;
}

/**
 * Runs the VAE on a regular grid. The model's occupancy is positive inside the shape, so the
 * existing dual-contour extractor can turn the grid into a watertight surface at iso 0.
 */
async function sampleOccupancy(
  query: ort.InferenceSession,
  k: ort.Tensor,
  v: ort.Tensor,
  resolution: number,
  onProgress: (fraction: number) => void,
): Promise<{ density: Float32Array; dims: [number, number, number] }> {
  const dims: [number, number, number] = [resolution, resolution, resolution];
  const total = resolution ** 3;
  const density = new Float32Array(total);
  const points = new Float32Array(QUERY_BATCH * 3);
  const names = query.inputNames;
  const pointsName = names.find((name) => /point/i.test(name)) ?? names[0];
  const kName = names.find((name) => /^k$/i.test(name)) ?? names[1];
  const vName = names.find((name) => /^v$/i.test(name)) ?? names[2];
  const outputName = query.outputNames[0];
  const step = (BOX * 2) / (resolution - 1);
  const zPlane = resolution * resolution;
  const coords = new Float32Array(resolution);
  for (let i = 0; i < resolution; i += 1) coords[i] = -BOX + i * step;

  for (let done = 0; done < total; done += QUERY_BATCH) {
    const count = Math.min(QUERY_BATCH, total - done);
    let at = 0;
    for (let i = 0; i < count; i += 1) {
      const index = done + i;
      const z = Math.floor(index / zPlane);
      const inPlane = index - z * zPlane;
      const y = Math.floor(inPlane / resolution);
      const x = inPlane - y * resolution;
      points[at++] = coords[x];
      points[at++] = coords[y];
      points[at++] = coords[z];
    }
    const result = await query.run({
      // A view keeps ORT's tensor on the full batch buffer; the old slice copied every query.
      [pointsName]: new ort.Tensor("float32", points.subarray(0, count * 3), [1, count, 3]),
      [kName]: k,
      [vName]: v,
    });
    const logits = asFloat32((result[outputName] ?? Object.values(result)[0])?.data);
    density.set(logits.subarray(0, count), done);
    onProgress((done + count) / total);
  }
  return { density, dims };
}

/** Resolves the model's canonical frame to the app's Y-up, +Z-front texture frame. */
export function orientHunyuan(positions: Float32Array): void {
  // Hunyuan3D is trained on Y-up objects with the reference camera on +Z. The VAE returns that
  // same canonical frame, so no rotation is needed here. Keeping this named step makes the
  // basis explicit and testable if a future export changes its convention.
  void positions;
}

/**
 * Drops tiny disconnected islands left by an occupancy contour. The main body, limbs and horns
 * are one connected surface; the few stray triangles visible beside a reconstructed character
 * are not. Components below 1% of the largest island are removed before decimation.
 */
export function keepMainComponents(
  mesh: { positions: number[]; indices: number[] },
  minimumFraction = 0.01,
): { positions: number[]; indices: number[]; removed: number } {
  const vertexCount = Math.floor(mesh.positions.length / 3);
  const triangleCount = Math.floor(mesh.indices.length / 3);
  if (vertexCount < 3 || triangleCount < 2) return { ...mesh, removed: 0 };
  const parent = new Int32Array(vertexCount);
  const rank = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i += 1) parent[i] = i;
  const find = (value: number): number => {
    let root = value;
    while (parent[root] !== root) root = parent[root];
    while (parent[value] !== value) {
      const next = parent[value];
      parent[value] = root;
      value = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    let rootA = find(a);
    let rootB = find(b);
    if (rootA === rootB) return;
    if (rank[rootA] < rank[rootB]) [rootA, rootB] = [rootB, rootA];
    parent[rootB] = rootA;
    if (rank[rootA] === rank[rootB]) rank[rootA] += 1;
  };
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    union(mesh.indices[i], mesh.indices[i + 1]);
    union(mesh.indices[i + 1], mesh.indices[i + 2]);
  }
  const sizes = new Uint32Array(vertexCount);
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) sizes[find(mesh.indices[i])] += 1;
  let largest = 0;
  for (const size of sizes) if (size > largest) largest = size;
  if (largest < 2) return { ...mesh, removed: 0 };
  const threshold = Math.max(2, Math.floor(largest * Math.max(0, Math.min(1, minimumFraction))));
  const keep = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i += 1) if (sizes[find(i)] >= threshold) keep[i] = 1;
  const indices: number[] = [];
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i];
    const b = mesh.indices[i + 1];
    const c = mesh.indices[i + 2];
    if (keep[find(a)] && keep[find(b)] && keep[find(c)]) indices.push(a, b, c);
  }
  return { positions: mesh.positions, indices, removed: triangleCount - indices.length / 3 };
}

/**
 * Keeps only the dominant connected surface. The body, limbs and horns are one watertight
 * contour; anything detached is a reconstruction leftover, including a flat reference-image
 * card large enough to survive keepMainComponents' 1% threshold. Removing every detached island
 * is deliberately stricter than removing only thin ones: a slightly curved card otherwise still
 * leaks into the character and skews its global texture bounds.
 */
export function removeDetachedComponents(
  mesh: { positions: number[]; indices: number[] },
): { positions: number[]; indices: number[]; removed: number } {
  const vertexCount = Math.floor(mesh.positions.length / 3);
  const triangleCount = Math.floor(mesh.indices.length / 3);
  if (vertexCount < 3 || triangleCount < 2) return { ...mesh, removed: 0 };
  const parent = new Int32Array(vertexCount);
  const rank = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i += 1) parent[i] = i;
  const find = (value: number): number => {
    let root = value;
    while (parent[root] !== root) root = parent[root];
    while (parent[value] !== value) {
      const next = parent[value];
      parent[value] = root;
      value = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    let rootA = find(a);
    let rootB = find(b);
    if (rootA === rootB) return;
    if (rank[rootA] < rank[rootB]) [rootA, rootB] = [rootB, rootA];
    parent[rootB] = rootA;
    if (rank[rootA] === rank[rootB]) rank[rootA] += 1;
  };
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    union(mesh.indices[i], mesh.indices[i + 1]);
    union(mesh.indices[i + 1], mesh.indices[i + 2]);
  }
  const islandTriangles = new Uint32Array(vertexCount);
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) islandTriangles[find(mesh.indices[i])] += 1;
  let largestRoot = -1;
  let largestCount = 0;
  for (let root = 0; root < vertexCount; root += 1) {
    if (islandTriangles[root] <= largestCount) continue;
    largestCount = islandTriangles[root];
    largestRoot = root;
  }
  const indices: number[] = [];
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    if (find(mesh.indices[i]) !== largestRoot) continue;
    indices.push(mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]);
  }
  return { positions: mesh.positions, indices, removed: triangleCount - indices.length / 3 };
}

function occupancyResolution(detail: string): number {
  // The final mesh is capped at 20k triangles, so a finer scan mostly spends GPU time on
  // detail that decimation removes. These grids still resolve far more surface than the 20k
  // budget can keep; the volume scan is the largest fixed cost after the flow steps.
  if (detail === "Detailed") return 192;
  if (detail === "Game-ready") return 144;
  return 160;
}

/**
 * Reconstructs a sculpt from a subject photo with Hunyuan3D-2mini Turbo. The reference matte
 * and all inference stay on this PC; only the optional reference lookup/painting happens online.
 */
export async function generateHunyuanMesh(
  input: HunyuanInput,
  onProgress?: (progress: NeuralProgress) => void,
): Promise<NeuralBuild> {
  if (!hunyuanAvailable()) throw new Error("The Hunyuan3D model files are not installed on this PC.");
  const report = (stage: string, progress: number, message: string) => onProgress?.({ stage, progress, message });
  const sessionPolicy: SessionPolicy = { cpuOnly: false };
  const onCpuFallback = () => report("model", 50, "The GPU lost its context; finishing this stage on the CPU…");
  const runSession = <T>(file: string, run: (session: ort.InferenceSession, gpu: boolean) => Promise<T>): Promise<T> =>
    withSession(file, run, sessionPolicy, onCpuFallback);

  report("image", 6, "Separating the subject locally with the on-PC matte model…");
  const decoded = input.decodedImage ?? await decodeImage(input.image.bytes, 2048);
  if (!decoded) throw new Error("Could not read the reference image.");
  const masked = await removeImageBackgroundAI(decoded);
  const subject = input.cleanWatermark ? removeWatermark(masked) : masked;
  const prepared = prepareHunyuanSubject(subject);

  report("model", 12, "Loading the DINOv2 conditioner into GPU memory…");
  let usedCpu = false;
  const cond = await runSession(path.join(hunyuanModelDir(), MODEL_FILES.dino.file), async (session, gpu) => {
    usedCpu ||= !gpu;
    report("sculpt", 30, "Reading the reference with the DINOv2 conditioner…");
    const encoderResult = await session.run({
      [session.inputNames[0]]: new ort.Tensor("float32", prepared.tensor, [1, 3, ENCODER_SIZE, ENCODER_SIZE]),
    });
    const encoded = (encoderResult[session.outputNames[0]] ?? Object.values(encoderResult)[0]) as ort.Tensor;
    if (!encoded?.data) throw new Error("The local model did not return image conditioning.");
    // Own the conditioning buffer before the DINO session is released. Float16Array is a
    // distinct native type, so copy it with slice() instead of coercing it to Uint16Array.
    const copy = (encoded.data as unknown as { slice: () => ArrayLike<number> }).slice();
    return new ort.Tensor(encoded.type, copy as never, encoded.dims);
  });

  report("model", 36, "Loading the five-step flow model…");
  const latents = await runSession(path.join(hunyuanModelDir(), MODEL_FILES.dit.file), async (session, gpu) => {
    usedCpu ||= !gpu;
    report("sculpt", 39, "Sampling the complete shape from five flow-matching steps…");
    return sampleLatents(session, cond, input.seed ?? seedFromPrompt(input.prompt), (step) => {
      report("sculpt", 40 + step * 5, `Flow step ${step + 1} of 5 — resolving the full shape…`);
    });
  });

  report("finish", 66, "Building the volume representation…");
  const resolution = occupancyResolution(input.detail);
  const { density, dims } = await runSession(path.join(hunyuanModelDir(), MODEL_FILES.vaeKv.file), async (kvSession, kvGpu) => {
    usedCpu ||= !kvGpu;
    const kv = await kvSession.run({
      [kvSession.inputNames[0]]: new ort.Tensor("float32", latents, [1, LATENT_COUNT, LATENT_CHANNELS]),
    });
    const k = (kv.k ?? Object.values(kv)[0]) as ort.Tensor;
    const v = (kv.v ?? Object.values(kv)[1]) as ort.Tensor;
    if (!k?.data || !v?.data) throw new Error("The local model did not return a volume representation.");
    // Keep the KV session alive while the query graph uses its outputs; together they are only
    // ~0.4 GB, and that avoids copying the float16 key/value buffers just to free the session.
    return runSession(path.join(hunyuanModelDir(), MODEL_FILES.vaeQuery.file), async (querySession, queryGpu) => {
      usedCpu ||= !queryGpu;
      report("sculpt", 70, `Scanning the ${resolution}³ volume for a watertight surface…`);
      return sampleOccupancy(querySession, k, v, resolution, (fraction) => {
        report("finish", Math.round(70 + fraction * 13), `Scanning the volume… ${Math.round(fraction * 100)}%`);
      });
    });
  });
  if (usedCpu) report("model", 84, "Finished the reconstruction with a partial CPU fallback.");

  report("finish", 85, "Contouring the watertight surface…");
  const contour = contourSurface(density, dims, 0);
  if (!contour.positions.length || contour.indices.length < 3) {
    throw new Error("The local model produced an empty surface. Try a clearer reference image.");
  }

  const step = (BOX * 2) / (resolution - 1);
  let positions: Float32Array<ArrayBufferLike> = new Float32Array(contour.positions.length);
  for (let i = 0; i < contour.positions.length; i += 3) {
    positions[i] = -BOX + contour.positions[i] * step;
    positions[i + 1] = -BOX + contour.positions[i + 1] * step;
    positions[i + 2] = -BOX + contour.positions[i + 2] * step;
  }
  let indices: ArrayLike<number> = contour.indices;
  if (!indices.length) throw new Error("The local model produced an empty surface. Try a clearer reference image.");
  let triangles = indices.length / 3;

  if (input.maxTriangles && triangles > input.maxTriangles) {
    report("finish", 88, `Refining ${triangles.toLocaleString()} triangles into the 20k budget with feature-preserving decimation…`);
    const simplified = await simplifyMeshToBudget({ positions, indices }, input.maxTriangles);
    positions = simplified.positions instanceof Float32Array ? simplified.positions : new Float32Array(simplified.positions);
    indices = simplified.indices;
    triangles = indices.length / 3;
  }
  if (input.maxTriangles && triangles > input.maxTriangles) {
    throw new Error("The local model could not fit this subject under the 20,000 triangle Roblox limit. Try a simpler subject.");
  }

  orientHunyuan(positions);
  const category = input.brief?.category ?? "";
  const relaxPasses = input.brief?.quadruped
    ? 1
    : category === "Creature" || category === "Character" || category === "Plant" || category === "Food"
      ? 1
      : 0;
  if (relaxPasses) smoothSculpt(positions, indices, relaxPasses);

  report("finish", 91, "Wrapping the 2K reference texture and normal detail…");
  const vertices = positions.length / 3;
  const glb = writeGlb(positions, normalizeNormals(positions, indices), indices);
  const normalized = normalizeGeneratedGlb(glb, input.detail === "Detailed" ? 10 : 8);
  let textured = normalized.glb;
  try {
    // A plush's near-black hands, feet or horns can land on the torso when the reconstruction
    // changes the pose. Run the same body cleanup the image sculptor uses before projecting.
    const cleanBody = wantsCleanBody(
      `${input.prompt} ${input.brief?.identity ?? ""} ${input.brief?.style ?? ""} ${input.brief?.look?.join(" ") ?? ""}`,
    );
    // The reconstructed surface is real 3D. Project the photographed front directly onto the
    // faces the camera could see. A front-planar UV keeps the photographed face sharp instead
    // of stretching it around a cylinder; the hidden side uses the subject's clean body colour.
    report("texture", 92, "Projecting the photographed front onto the 3D surface…");
    const maps = encodeTextureMaps(prepared.textureSubject, {
      backBody: true,
      cleanBody,
      smoothHidden: true,
      normalStrength: 0.8,
      projection: "front",
    });
    const wrapped = addTextureToGlb(normalized.glb, maps?.base ?? Buffer.alloc(0), {
      frontAngle: 0,
      metallic: input.brief?.finish.metallic,
      roughness: input.brief?.finish.roughness,
      normalPng: maps?.normal,
      normalScale: 0.35,
      projection: "front",
    });
    if (wrapped.changed) {
      textured = wrapped.glb;
      report("texture", 97, "Projected the 2K reference and normal detail onto the actual 3D surface.");
    }
  } catch {
    // A failed texture projection must not lose a valid sculpt.
  }

  report("finish", 98, "Local Hunyuan3D sculpt ready.");
  return { glb: textured, baseGlb: normalized.glb, size: normalized.size, triangles, vertices };
}
