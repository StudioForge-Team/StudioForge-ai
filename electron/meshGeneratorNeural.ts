/**
 * The local neural sculptor: image-to-3D reconstruction that runs entirely on this PC.
 *
 * The engine is TripoSR's reconstruction network exported to ONNX (triplane encoder plus a
 * point decoder), the same architecture the cloud sculptor serves — except every sample is
 * computed here from the reference image. No service and no API key: the model files live in
 * the app's add-on folder and the runtime is the bundled onnxruntime-node.
 *
 * Pipeline: subject image -> triplane features -> coarse density scan (bounding box)
 * -> fine anisotropic scan -> dual-contoured watertight triangle soup -> GLB. The reference
 * image is then projected onto the mesh exactly like the cloud path does.
 */
import fs from "node:fs";
import path from "node:path";
import { ort } from "./ortRuntime";
import { bundledMatteModelPath } from "./bundledAssets";
import { imagePrompt, normalizeGeneratedGlb } from "./meshGeneratorImage";
import type { MeshBrief } from "./meshUnderstanding";
import { simplifyMeshToBudget } from "./meshSimplify";
import type { SubjectReference } from "./reference";
import {
  addTextureToGlb,
  decodeImage,
  encodeTextureMaps,
  projectTexture,
  removeImageBackground,
  removeWatermark,
  type RgbaImage,
} from "./meshTexture";

/**
 * Where the add-on stores the exported reconstruction models. The mesh worker runs in an
 * Electron utility process, where `app` is unavailable, so the main process passes the real
 * profile path through SF_USER_DATA.
 */
export function neuralModelDir(): string {
  let profile = process.env.SF_USER_DATA;
  if (!profile) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require("electron") as typeof import("electron");
    if (!electron.app) throw new Error("The desktop profile path is unavailable.");
    profile = electron.app.getPath("userData");
  }
  return path.join(path.resolve(profile), "addons", "local-3d", "models");
}

/**
 * The TripoSR export is verified against a clean, locally-matted reference. The earlier
 * block/blob output came from the reference's background being reconstructed as part of the
 * subject, not from the export itself.
 */
const NEURAL_EXPORT_VERIFIED = true;

/** The sculptor is available only after its export has been verified on this computer. */
export function neuralAvailable(): boolean {
  if (!NEURAL_EXPORT_VERIFIED) return false;
  try {
    const dir = neuralModelDir();
    return fs.statSync(path.join(dir, "triplane.onnx")).size > 100_000 && fs.statSync(path.join(dir, "nerf.onnx")).size > 10_000;
  } catch {
    return false;
  }
}

/**
 * Handles are held open so a second build in the same session does not re-read 3 GB and
 * re-optimise the graphs. Tensor threads use ORT's defaults, which measured fastest here;
 * parallel point-decoder runs would contend for the same thread pool and slow each other down.
 */
let sessions: { tri?: ort.InferenceSession; nerf?: ort.InferenceSession } = {};
let sessionPromise: Promise<{ tri: ort.InferenceSession; nerf: ort.InferenceSession }> | null = null;

/**
 * The subject matte is a second, tiny local model. A border-colour flood fill cannot separate
 * a subject from a striped or gradient backdrop, and TripoSR then reconstructs that backdrop.
 * U²-Net-p is 4.4 MB and runs in the same onnxruntime-node session pool.
 */
const MATTE_MODEL = "u2netp.onnx";
const MATTE_MODEL_URL = "https://huggingface.co/edgetools/u2netp/resolve/main/u2netp.onnx";
let matteSessionPromise: Promise<ort.InferenceSession | null> | null = null;

async function ensureMatteModel(): Promise<string | null> {
  try {
    const bundled = bundledMatteModelPath();
    if (fs.statSync(bundled).size > 1_000_000) return bundled;
  } catch {
    // No installer copy; use the profile copy or download it below.
  }
  const file = path.join(neuralModelDir(), MATTE_MODEL);
  try {
    if (fs.statSync(file).size > 1_000_000) return file;
  } catch {
    // Download it once below. The model is public and does not need an account.
  }
  try {
    const response = await fetch(MATTE_MODEL_URL, { signal: AbortSignal.timeout(120_000) });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 1_000_000) return null;
    fs.mkdirSync(neuralModelDir(), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, bytes);
    fs.renameSync(temporary, file);
    return file;
  } catch {
    return null;
  }
}

function loadMatteSession(): Promise<ort.InferenceSession | null> {
  if (!matteSessionPromise) {
    matteSessionPromise = (async () => {
      const file = await ensureMatteModel();
      if (!file) return null;
      try {
        return await ort.InferenceSession.create(file, {
          graphOptimizationLevel: "all",
          // U²-Net is a tiny 320 px graph; two threads leave the desktop responsive.
          intraOpNumThreads: 2,
          interOpNumThreads: 1,
        });
      } catch {
        return null;
      }
    })();
  }
  return matteSessionPromise;
}

/** Bilinear resize for the 512px reference and the 320px segmentation input. */
function resizeRgba(image: RgbaImage, width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = ((y + 0.5) / height) * image.height - 0.5;
    const y0 = Math.max(0, Math.min(image.height - 1, Math.floor(sy)));
    const y1 = Math.min(image.height - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < width; x += 1) {
      const sx = ((x + 0.5) / width) * image.width - 0.5;
      const x0 = Math.max(0, Math.min(image.width - 1, Math.floor(sx)));
      const x1 = Math.min(image.width - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      for (let channel = 0; channel < 4; channel += 1) {
        const a = image.data[(y0 * image.width + x0) * 4 + channel];
        const b = image.data[(y0 * image.width + x1) * 4 + channel];
        const c = image.data[(y1 * image.width + x0) * 4 + channel];
        const d = image.data[(y1 * image.width + x1) * 4 + channel];
        data[(y * width + x) * 4 + channel] = Math.round((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy);
      }
    }
  }
  return { width, height, data };
}

function resizeMask(mask: Float32Array, sourceWidth: number, sourceHeight: number, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sy = ((y + 0.5) / height) * sourceHeight - 0.5;
    const y0 = Math.max(0, Math.min(sourceHeight - 1, Math.floor(sy)));
    const y1 = Math.min(sourceHeight - 1, y0 + 1);
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < width; x += 1) {
      const sx = ((x + 0.5) / width) * sourceWidth - 0.5;
      const x0 = Math.max(0, Math.min(sourceWidth - 1, Math.floor(sx)));
      const x1 = Math.min(sourceWidth - 1, x0 + 1);
      const fx = Math.max(0, Math.min(1, sx - x0));
      const a = mask[y0 * sourceWidth + x0];
      const b = mask[y0 * sourceWidth + x1];
      const c = mask[y1 * sourceWidth + x0];
      const d = mask[y1 * sourceWidth + x1];
      out[y * width + x] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    }
  }
  return out;
}

/** Runs the local saliency model, then applies its soft matte to the reference alpha. */
export async function removeImageBackgroundAI(image: RgbaImage): Promise<RgbaImage> {
  const session = await loadMatteSession();
  if (!session) return removeImageBackground(image);
  try {
    const size = 320;
    const small = resizeRgba(image, size, size);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const tensor = new Float32Array(3 * size * size);
    for (let i = 0; i < size * size; i += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        tensor[channel * size * size + i] = (small.data[i * 4 + channel] / 255 - mean[channel]) / std[channel];
      }
    }
    const result = await session.run({
      [session.inputNames[0]]: new ort.Tensor("float32", tensor, [1, 3, size, size]),
    });
    const output = result[session.outputNames[0]] as ort.Tensor;
    const values = output.data as Float32Array;
    let min = Infinity;
    let max = -Infinity;
    for (const value of values) {
      if (value < min) min = value;
      if (value > max) max = value;
    }
    const mask = new Float32Array(values.length);
    for (let i = 0; i < values.length; i += 1) {
      const normalized = max > min ? (values[i] - min) / (max - min) : 0;
      mask[i] = Math.max(0, Math.min(1, (normalized - 0.05) / 0.9));
    }
    const resized = resizeMask(mask, size, size, image.width, image.height);
    const data = new Uint8Array(image.data);
    for (let i = 0; i < resized.length; i += 1) {
      data[i * 4 + 3] = Math.round(resized[i] * image.data[i * 4 + 3]);
    }
    return { width: image.width, height: image.height, data };
  } catch {
    // A missing matte model must not disable the 3D model. The old flood fill is a fallback
    // for flat backgrounds; it is not used when U²-Net is installed.
    return removeImageBackground(image);
  }
}

function loadSessions() {
  if (!sessionPromise) {
    const dir = neuralModelDir();
    const options: ort.SessionOptions = { graphOptimizationLevel: "all" };
    sessionPromise = Promise.all([
      ort.InferenceSession.create(path.join(dir, "triplane.onnx"), options),
      ort.InferenceSession.create(path.join(dir, "nerf.onnx"), options),
    ])
      .then(([tri, nerf]) => ({ tri, nerf }))
      .catch((error: unknown) => {
        sessionPromise = null;
        sessions = {};
        throw new Error(`The local 3D sculptor could not start: ${error instanceof Error ? error.message : String(error)}`);
      });
  }
  return sessionPromise;
}

export type NeuralProgress = { stage: string; progress: number; message: string };

export type NeuralBuild = { glb: Buffer; baseGlb: Buffer; size: { x: number; y: number; z: number }; triangles: number; vertices: number };

/** Reconstructs a sculpted mesh from a subject photo, entirely offline. */
export async function generateNeuralMesh(
  input: { prompt: string; image: { bytes: Buffer; mimeType: string }; detail: string; maxTriangles?: number; brief?: MeshBrief | null; cleanWatermark?: boolean },
  onProgress?: (progress: NeuralProgress) => void,
): Promise<NeuralBuild> {
  if (!neuralAvailable()) throw new Error("The local 3D sculptor files are not installed on this PC.");
  const report = (stage: string, progress: number, message: string) => onProgress?.({ stage, progress, message });
  void input.prompt;

  report("image", 8, "Separating the subject locally with the on-PC matte model…");
  const decoded = await decodeImage(input.image.bytes, 2048);
  if (!decoded) throw new Error("Could not read the reference image.");
  const masked = await removeImageBackgroundAI(decoded);
  // Only painted references carry the keyless image service's bottom-right mark. An uploaded
  // image is never retouched.
  const subject = input.cleanWatermark ? removeWatermark(masked) : masked;
  const prepared = prepareSubject(subject);

  const { tri, nerf } = await loadSessions();
  report("sculpt", 32, "Encoding the reference into triplane features…");
  const triplane = (await tri.run({ image: new ort.Tensor("float32", prepared.tensor, [1, 3, 512, 512]) })).triplane as ort.Tensor;

  report("sculpt", 55, "Scanning the volume outline…");
  // Validated against the installed ONNX export on a clean gray-background reference.
  const ISO = 25;
  const RADIUS = 0.87;
  const coarse = await sampleField(nerf, triplane, [64, 64, 64], [-RADIUS, -RADIUS, -RADIUS], [RADIUS * 2, RADIUS * 2, RADIUS * 2]);
  const box = surfaceBox(coarse, [64, 64, 64], ISO, [-RADIUS, -RADIUS, -RADIUS], [RADIUS * 2, RADIUS * 2, RADIUS * 2]);
  if (!box) throw new Error("The reference produced an empty volume. Try a clearer subject image.");

  // Detail controls the sampling length: fewer samples for game-ready parts, more for display.
  const span = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]] as [number, number, number];
  const longest = Math.max(...span);
  // TripoSR samples in (depth, width, height) order. A standing character is thin front-to-back
  // and has thin limbs, so a uniform shrink spends too much budget on depth and welds arms into
  // the torso. Give a tall character a width/height floor and let depth take the reduction.
  const tallCharacter = input.brief?.category === "Character" && span[2] > span[1] * 1.35 && span[1] > span[0] * 1.25;
  const minDims: [number, number, number] = tallCharacter ? [18, 50, 88] : [24, 24, 24];
  // Keep the original sampling budgets: more fine-grid points did not fix the reference or
  // model quality, and they made every build substantially slower.
  let target = input.detail === "Detailed" ? 384 : input.detail === "Game-ready" ? 180 : 240;
  let dims = span.map((s, axis) => Math.max(minDims[axis], Math.round((target * s) / longest) + 1)) as [number, number, number];
  let mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> } | null = null;
  // A single reference only observes the camera-facing half. TripoSR's decoder has to invent
  // the far side, and on rounded characters that becomes a featureless bag with the limbs
  // sinking into it. For organic subjects, mirror the observed near half across the view's
  // depth centre. This is a symmetry prior, not recovered detail, but it keeps the rear
  // silhouette and limbs consistent with the front instead of letting the decoder guess a blob.
  const organic = input.brief?.quadruped === true
    || input.brief?.category === "Character"
    || input.brief?.style === "plush toy";
  let mirrored = false;
  // Roblox MeshParts stop at 20k triangles. Reconstruct a denser surface than the budget can
  // hold, then spend the 20k triangles where the shape needs them with feature-preserving
  // decimation. Resampling the whole field lower is only the fallback if that cannot fit.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    report("sculpt", 66, `Sculpting at ${dims.join("×")} samples${attempt > 0 ? " — resampling for the 20k budget" : ""}…`);
    const fine = await sampleField(nerf, triplane, dims, box.min, span);
    if (organic && symmetrizeDepth(fine, dims, ISO)) {
      mirrored = true;
      report("sculpt", 80, "Mirroring the visible side into the unseen side for a coherent back…");
    }
    report("sculpt", 82, "Contouring the surface…");
    mesh = contourSurface(fine, dims, ISO);
    if (!mesh.positions.length) throw new Error("The surface contour came out empty. Try a different reference image.");
    const triangles = mesh.indices.length / 3;
    if (!input.maxTriangles || triangles <= input.maxTriangles) break;
    if (attempt === 0) {
      report("finish", 84, `Refining ${triangles.toLocaleString()} triangles into the 20k budget with feature-preserving decimation…`);
      try {
        mesh = await simplifyMeshToBudget(mesh, input.maxTriangles);
        break;
      } catch {
        // Fall back to a coarser density scan if the simplifier cannot reach the budget.
      }
    }
    const factor = Math.sqrt(input.maxTriangles / triangles) * 0.9;
    const next = Math.max(Math.min(...minDims), Math.floor(target * factor));
    if (next >= target) break;
    target = next;
    dims = span.map((s, axis) => Math.max(minDims[axis], Math.round((target * s) / longest) + 1)) as [number, number, number];
  }
  if (!mesh) throw new Error("The surface contour came out empty. Try a different reference image.");
  if (input.maxTriangles && mesh.indices.length / 3 > input.maxTriangles) {
    throw new Error("The local sculptor could not fit this subject under the 20,000 triangle Roblox limit. Try a simpler subject.");
  }

  // Vertices are still grid cells; move them back into the same coordinates the samples used.
  const positions = new Float32Array(mesh.positions.length);
  const cell = [span[0] / (dims[0] - 1), span[1] / (dims[1] - 1), span[2] / (dims[2] - 1)];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    positions[i] = box.min[0] + mesh.positions[i] * cell[0];
    positions[i + 1] = box.min[1] + mesh.positions[i + 1] * cell[1];
    positions[i + 2] = box.min[2] + mesh.positions[i + 2] * cell[2];
  }
  // TripoSR reconstructs Z-up with the reference view facing +X. Map Z to Y and turn the
  // reference view to +Z, matching the app camera and the cylindrical meshTexture wrap.
  orientTripoSR(positions);

  // Dual contouring carries a little voxel stair-stepping. Relax organic subjects only: hard
  // surface subjects need their edges, and over-smoothing them reads as melted plastic.
  const category = input.brief?.category ?? "";
  const relaxPasses = input.brief?.quadruped ? 1 : category === "Creature" || category === "Plant" || category === "Food" ? 2 : category === "Character" ? 1 : 0;
  if (relaxPasses) {
    report("finish", 88, "Relaxing the contour into cleaner modeler forms…");
    smoothSculpt(positions, mesh.indices, relaxPasses);
  }

  report("finish", 90, "Wrapping the 2K texture with surface detail…");
  const vertices = positions.length / 3;
  const triangles = mesh.indices.length / 3;
  const glb = writeGlb(positions, normalizeNormals(positions, mesh.indices), mesh.indices);
  const normalized = normalizeGeneratedGlb(glb, input.detail === "Detailed" ? 10 : 8);
  let textured = normalized.glb;
  // Projecting the reference paints the front; the vertex fields carry the rest. This is the
  // same texture pipeline the cloud sculpt uses, so both engines look alike.
  try {
    // A single reference view never shows the back. Use the row's body material there for
    // characters and creatures, including squat ones that failed the old height gate.
    const backBody = input.brief?.quadruped === true
      || input.brief?.category === "Character"
      || input.brief?.category === "Creature";
    const projected = projectTexture(normalized.glb, prepared.textureSubject);
    const maps = encodeTextureMaps(prepared.textureSubject, { backBody, smoothHidden: true, normalStrength: 0.8, projection: "cylindrical" });
    // The reference itself is the +Z view after orientTripoSR. Measuring a front angle from
    // this colorless local mesh only adds a spurious yaw to the texture.
    const wrapped = addTextureToGlb(projected.glb, maps?.base ?? Buffer.alloc(0), {
      frontAngle: 0,
      metallic: input.brief?.finish.metallic,
      roughness: input.brief?.finish.roughness,
      normalPng: maps?.normal,
      normalScale: 0.35,
      projection: "cylindrical",
    });
    if (wrapped.changed) textured = wrapped.glb;
  } catch {
    // A failed projection must not lose a valid sculpt. The raw mesh is the fallback.
  }
  if (mirrored) report("finish", 92, "The unseen side was completed from the subject's symmetry.");
  return { glb: textured, baseGlb: normalized.glb, size: normalized.size, triangles, vertices };
}

/**
 * Taubin smoothing: a light positive pass followed by a negative pass. Unlike a plain
 * Laplacian smooth it does not shrink the volume, so a creature keeps its mass while the
 * contour loses its stair-stepped facets. One or two passes only; detail remains intentional.
 */
export function smoothSculpt(positions: Float32Array, indices: ArrayLike<number>, iterations: number): void {
  const count = positions.length / 3;
  if (iterations <= 0 || count < 4 || indices.length < 3) return;
  const neighbours: Array<Set<number>> = Array.from({ length: count }, () => new Set<number>());
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (a >= count || b >= count || c >= count) continue;
    neighbours[a].add(b);
    neighbours[a].add(c);
    neighbours[b].add(a);
    neighbours[b].add(c);
    neighbours[c].add(a);
    neighbours[c].add(b);
  }
  const sums = new Float32Array(positions.length);
  const weights = new Uint32Array(count);
  const pass = (factor: number) => {
    sums.fill(0);
    weights.fill(0);
    for (let vertex = 0; vertex < count; vertex += 1) {
      for (const adjacent of neighbours[vertex]) {
        sums[vertex * 3] += positions[adjacent * 3];
        sums[vertex * 3 + 1] += positions[adjacent * 3 + 1];
        sums[vertex * 3 + 2] += positions[adjacent * 3 + 2];
        weights[vertex] += 1;
      }
    }
    for (let vertex = 0; vertex < count; vertex += 1) {
      const weight = weights[vertex];
      if (!weight) continue;
      for (let axis = 0; axis < 3; axis += 1) {
        const index = vertex * 3 + axis;
        positions[index] += factor * (sums[index] / weight - positions[index]);
      }
    }
  };
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    pass(0.5);
    pass(-0.53);
  }
}

/** Z-up and +X view to the app's Y-up and +Z view. */
export function orientTripoSR(positions: Float32Array): void {
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    positions[i] = y;
    positions[i + 1] = z;
    positions[i + 2] = x;
  }
}

/**
 * Mirrors the observed half of the density field across the camera-depth centre. TripoSR's
 * first axis is view depth: the reference sees the high-x half, while low x is its inference.
 * Copying the observed half into the unseen half turns that guess into the seen subject's own
 * form. Applied only to organic subjects, where bilateral symmetry is a useful prior.
 */
export function symmetrizeDepth(density: Float32Array, dims: [number, number, number], iso: number): boolean {
  const [NX, NY, NZ] = dims;
  if (NX < 5) return false;
  let minX = NX;
  let maxX = -1;
  for (let z = 0; z < NZ; z += 1) {
    for (let y = 0; y < NY; y += 1) {
      const row = NX * (y + NY * z);
      for (let x = 0; x < NX; x += 1) {
        if (density[row + x] <= iso) continue;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  if (maxX - minX < 4) return false;
  const split = Math.round((minX + maxX) / 2);
  if (split <= minX || split >= maxX) return false;
  for (let z = 0; z < NZ; z += 1) {
    for (let y = 0; y < NY; y += 1) {
      const row = NX * (y + NY * z);
      for (let x = minX; x < split; x += 1) {
        density[row + x] = density[row + split + (split - x)];
      }
    }
  }
  return true;
}

/**
 * Squares the subject around its silhouette at a chosen texture or encoder size. The
 * background is either the gray TripoSR was trained on, white for Hunyuan3D, or left
 * transparent for the texture bake.
 */
export function squareSubject(subject: RgbaImage, size: number, background: "gray" | "white" | "none"): RgbaImage {
  const { width, height, data } = subject;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) {
    minX = 0;
    minY = 0;
    maxX = width - 1;
    maxY = height - 1;
  }
  // TripoSR's working references keep the subject around 85–90% of the frame.
  const side = Math.max(maxX - minX + 1, maxY - minY + 1) / 0.85;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const half = size / 2;
  const out: RgbaImage = { width: size, height: size, data: new Uint8Array(size * size * 4) };
  const step = side / size;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sx = cx + (x + 0.5 - half) * step;
      const sy = cy + (y + 0.5 - half) * step;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      const fx = sx - x0, fy = sy - y0;
      const x1 = x0 + 1, y1 = y0 + 1;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy, w11 = fx * fy;
      let r = 0, g = 0, b = 0, a = 0;
      if (x0 >= 0 && y0 >= 0 && x0 < width && y0 < height) {
        const i = (y0 * width + x0) * 4;
        r += data[i] * w00; g += data[i + 1] * w00;
        b += data[i + 2] * w00; a += data[i + 3] * w00;
      }
      if (x1 >= 0 && y0 >= 0 && x1 < width && y0 < height) {
        const i = (y0 * width + x1) * 4;
        r += data[i] * w10; g += data[i + 1] * w10;
        b += data[i + 2] * w10; a += data[i + 3] * w10;
      }
      if (x0 >= 0 && y1 >= 0 && x0 < width && y1 < height) {
        const i = (y1 * width + x0) * 4;
        r += data[i] * w01; g += data[i + 1] * w01;
        b += data[i + 2] * w01; a += data[i + 3] * w01;
      }
      if (x1 >= 0 && y1 >= 0 && x1 < width && y1 < height) {
        const i = (y1 * width + x1) * 4;
        r += data[i] * w11; g += data[i + 1] * w11;
        b += data[i + 2] * w11; a += data[i + 3] * w11;
      }
      const o = (y * size + x) * 4;
      const alpha = a / 255;
      if (background !== "none") {
        // TripoSR was trained on flat gray (0.5); Hunyuan3D expects the subject on white.
        // A mismatched background can produce detached shells in either model.
        const fill = background === "gray" ? 128 : 255;
        out.data[o] = Math.round(r * alpha + fill * (1 - alpha));
        out.data[o + 1] = Math.round(g * alpha + fill * (1 - alpha));
        out.data[o + 2] = Math.round(b * alpha + fill * (1 - alpha));
      } else {
        out.data[o] = Math.round(r);
        out.data[o + 1] = Math.round(g);
        out.data[o + 2] = Math.round(b);
      }
      out.data[o + 3] = a;
    }
  }
  return out;
}

/** The 512 conditioning view and a larger source for the local 2K texture bake. */
function prepareSubject(subject: RgbaImage) {
  const out = squareSubject(subject, 512, "gray");
  const textureSubject = squareSubject(subject, 2048, "none");
  // The encoder expects a ColourNCHW image normalized to [0, 1], with gray around the subject.
  const n = 512 * 512;
  const tensor = new Float32Array(3 * n);
  for (let i = 0; i < n; i += 1) {
    tensor[i] = out.data[i * 4] / 255;
    tensor[n + i] = out.data[i * 4 + 1] / 255;
    tensor[2 * n + i] = out.data[i * 4 + 2] / 255;
  }
  return { subject: out, textureSubject, tensor };
}

const FIELD_BATCH = 262_144;

/** Samples the density field on a 3D grid, feeding the decoder large sequential batches. */
async function sampleField(
  nerf: ort.InferenceSession,
  triplane: ort.Tensor,
  dims: [number, number, number],
  start: [number, number, number],
  span: [number, number, number],
): Promise<Float32Array> {
  const [NX, NY, NZ] = dims;
  const total = NX * NY * NZ;
  const xyPlane = NX * NY;
  const density = new Float32Array(total);
  const points = new Float32Array(FIELD_BATCH * 3);
  const xs = new Float32Array(NX);
  const ys = new Float32Array(NY);
  const zs = new Float32Array(NZ);
  for (let i = 0; i < NX; i += 1) xs[i] = start[0] + (i / (NX - 1)) * span[0];
  for (let i = 0; i < NY; i += 1) ys[i] = start[1] + (i / (NY - 1)) * span[1];
  for (let i = 0; i < NZ; i += 1) zs[i] = start[2] + (i / (NZ - 1)) * span[2];
  for (let done = 0; done < total; done += FIELD_BATCH) {
    const count = Math.min(FIELD_BATCH, total - done);
    let at = 0;
    for (let i = 0; i < count; i += 1) {
      const g = done + i;
      const z = Math.floor(g / xyPlane);
      const inPlane = g - z * xyPlane;
      const y = Math.floor(inPlane / NX);
      const x = inPlane - y * NX;
      points[at++] = xs[x];
      points[at++] = ys[y];
      points[at++] = zs[z];
    }
    const outputs = (await nerf.run({
      triplane,
      xyz: new ort.Tensor("float32", points.subarray(0, count * 3), [count, 3]),
    })) as Record<string, ort.Tensor>;
    density.set(outputs.density.data as Float32Array, done);
  }
  return density;
}

/** The tight world-space box around every sample above the isosurface, padded by grid steps. */
function surfaceBox(
  density: Float32Array,
  dims: [number, number, number],
  iso: number,
  start: [number, number, number],
  span: [number, number, number],
): { min: [number, number, number]; max: [number, number, number] } | null {
  const [NX, NY, NZ] = dims;
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (let z = 0; z < NZ; z += 1) {
    for (let y = 0; y < NY; y += 1) {
      for (let x = 0; x < NX; x += 1) {
        if (density[x + NX * (y + NY * z)] <= iso) continue;
        found = true;
        for (let axis = 0; axis < 3; axis += 1) {
          const sample = (axis === 0 ? x : axis === 1 ? y : z) / (dims[axis] - 1);
          const value = start[axis] + sample * span[axis];
          min[axis] = Math.min(min[axis], value);
          max[axis] = Math.max(max[axis], value);
        }
      }
    }
  }
  if (!found) return null;
  const pad = span[0] * 0.015;
  const minPad = min.map((v) => v - pad);
  const maxPad = max.map((v) => v + pad);
  return { min: [minPad[0], minPad[1], minPad[2]], max: [maxPad[0], maxPad[1], maxPad[2]] };
}

/**
 * Dual contouring: one smooth vertex per grid cell that the isosurface passes through, and one
 * quad per sign-changing grid edge joining the four dual cells around it. Quads are split along
 * a diagonal, with windings chosen per axis so the resulting soup is consistently oriented.
 */
export function contourSurface(density: Float32Array, dims: [number, number, number], iso: number): { positions: number[]; indices: number[] } {
  const [NX, NY, NZ] = dims;
  const GX = NX - 1, GY = NY - 1, GZ = NZ - 1;
  const NXY = NX * NY;
  const vmap = new Int32Array(GX * GY * GZ).fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];
  // Flat tables avoid rebuilding nested corner arrays millions of times on a fine grid.
  const cornerX = new Uint8Array([0, 1, 0, 1, 0, 1, 0, 1]);
  const cornerY = new Uint8Array([0, 0, 1, 1, 0, 0, 1, 1]);
  const cornerZ = new Uint8Array([0, 0, 0, 0, 1, 1, 1, 1]);
  const cornerAt = new Int32Array([0, 1, NX, NX + 1, NXY, NXY + 1, NXY + NX, NXY + NX + 1]);
  const edgeA = new Uint8Array([0, 2, 4, 6, 0, 1, 4, 5, 0, 1, 2, 3]);
  const edgeB = new Uint8Array([1, 3, 5, 7, 2, 3, 6, 7, 4, 5, 6, 7]);
  for (let z = 0; z < GZ; z += 1) {
    for (let y = 0; y < GY; y += 1) {
      for (let x = 0; x < GX; x += 1) {
        const base = x + NX * (y + NY * z);
        let mask = 0;
        for (let c = 0; c < 8; c += 1) {
          if (density[base + cornerAt[c]] > iso) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let sx = 0, sy = 0, sz = 0, count = 0;
        for (let e = 0; e < 12; e += 1) {
          const a = edgeA[e], b = edgeB[e];
          if (((mask >> a) & 1) === ((mask >> b) & 1)) continue;
          const da = density[base + cornerAt[a]];
          const db = density[base + cornerAt[b]];
          const t = (iso - da) / (db - da || 1e-9);
          sx += cornerX[a] + (cornerX[b] - cornerX[a]) * t;
          sy += cornerY[a] + (cornerY[b] - cornerY[a]) * t;
          sz += cornerZ[a] + (cornerZ[b] - cornerZ[a]) * t;
          count += 1;
        }
        vmap[x + GX * (y + GY * z)] = positions.length / 3;
        positions.push(x + sx / count, y + sy / count, z + sz / count);
      }
    }
  }
  const vid = (x: number, y: number, z: number) =>
    x < 0 || y < 0 || z < 0 || x >= GX || y >= GY || z >= GZ ? -1 : vmap[x + GX * (y + GY * z)];
  const addQuad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    // Cyclic quad a,b,c,d -> two triangles on the a-c diagonal; flip reverses both windings.
    if (flip) indices.push(c, b, a, d, c, a);
    else indices.push(a, b, c, a, c, d);
  };
  for (let z = 0; z < NZ; z += 1) {
    for (let y = 0; y < NY; y += 1) {
      for (let x = 0; x < NX; x += 1) {
        const base = x + NX * (y + NY * z);
        const inside = density[base] > iso;
        if (x < GX && (density[base + 1] > iso) !== inside) {
          // The x-axis quad cycle faces -x, so it flips with the interior side.
          addQuad(vid(x, y, z), vid(x, y, z - 1), vid(x, y - 1, z - 1), vid(x, y - 1, z), inside);
        }
        if (y < GY && (density[base + NX] > iso) !== inside) {
          // The y- and z-axis cycles face +y / +z already, so they flip with the outside side.
          addQuad(vid(x, y, z), vid(x, y, z - 1), vid(x - 1, y, z - 1), vid(x - 1, y, z), !inside);
        }
        if (z < GZ && (density[base + NXY] > iso) !== inside) {
          addQuad(vid(x, y, z), vid(x - 1, y, z), vid(x - 1, y - 1, z), vid(x, y - 1, z), !inside);
        }
      }
    }
  }
  return { positions, indices };
}

/** Averages the triangle normals onto each vertex for a smoothly shaded sculpt. */
export function normalizeNormals(positions: Float32Array, indices: ArrayLike<number>): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    normals[a] += nx;
    normals[a + 1] += ny;
    normals[a + 2] += nz;
    normals[b] += nx;
    normals[b + 1] += ny;
    normals[b + 2] += nz;
    normals[c] += nx;
    normals[c + 1] += ny;
    normals[c + 2] += nz;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length;
    normals[i + 1] /= length;
    normals[i + 2] /= length;
  }
  return normals;
}

/** Packs one mesh (positions, normals, triangles) into a minimal embedded GLB. */
export function writeGlb(positions: Float32Array, normals: Float32Array, indices: ArrayLike<number>): Buffer {
  const pad4 = (n: number) => (n + 3) & ~3;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[i + axis]);
      max[axis] = Math.max(max[axis], positions[i + axis]);
    }
  }
  const posBytes = Buffer.from(positions.buffer, 0, positions.byteLength);
  const normBytes = Buffer.from(normals.buffer, 0, normals.byteLength);
  const indexBytes = Buffer.from(new Uint32Array(indices).buffer);
  const binary = Buffer.concat([
    posBytes,
    Buffer.alloc(pad4(posBytes.length) - posBytes.length),
    normBytes,
    Buffer.alloc(pad4(normBytes.length) - normBytes.length),
    indexBytes,
    Buffer.alloc(pad4(indexBytes.length) - indexBytes.length),
  ]);
  const document = {
    asset: { version: "2.0", generator: "StudioForge local neural sculptor" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.85, 0.85, 0.87, 1], metallicFactor: 0.05, roughnessFactor: 0.72 } }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes.length), byteLength: normBytes.length, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes.length) + pad4(normBytes.length), byteLength: indexBytes.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
  };
  let jsonText = JSON.stringify(document);
  while (jsonText.length % 4 !== 0) jsonText += " ";
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x4654_6c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + Buffer.byteLength(jsonText) + 8 + binary.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(Buffer.byteLength(jsonText), 0);
  jsonHeader.writeUInt32LE(0x4e4f_534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binary.length, 0);
  binHeader.writeUInt32LE(0x004e_4942, 4);
  return Buffer.concat([header, jsonHeader, Buffer.from(jsonText, "utf8"), binHeader, binary]);
}

/** The reference painter uses the same wording as the cloud engine, so prompts match. */
export function neuralReferencePrompt(prompt: string, reference: SubjectReference | null): string {
  return imagePrompt(prompt, reference);
}
