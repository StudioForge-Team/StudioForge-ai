/**
 * Optional monocular depth for single-image builds.
 *
 * Depth Anything V2 Small (Apache-2.0, ONNX export by onnx-community) is a 25M-parameter ViT-S
 * model. The quantized graph is 26 MB and runs on CPU in about a second on the machines this app
 * targets; no GPU, account, API key or network request is involved after installation.
 *
 * This is depth *guidance*, not a replacement for the image silhouette. The reference mask still
 * owns the outline; the depth map only moves the front/back surface inside that outline. A missing
 * model, a failed session or a low-variance prediction returns null and the existing rounded
 * silhouette volume is used unchanged, so the build never gets worse because of this pass.
 */
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { ort } from "./ortRuntime";
import type { RgbaImage } from "./meshTexture";

const MODEL_FILE = "depth-anything-v2-small.onnx";
const MODEL_BYTES_MIN = 20 * 1024 * 1024;
const INPUT_SIZE = 518;
const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

export type DepthMap = {
  width: number;
  height: number;
  /** Relative inverse depth, normalised 0..1; larger means closer to the camera. */
  values: Float32Array;
  /** The prediction was made from the square subject crop, not the full photo. */
  alignedToFrame?: boolean;
};

let sessionPromise: Promise<ort.InferenceSession> | null = null;

function modelPath(): string {
  const override = process.env.SF_DEPTH_MODEL;
  if (override) return override;
  if (app?.isPackaged) return path.join(process.resourcesPath, "model", MODEL_FILE);
  // Compiled output lives in dist-electron; the source checkpoint lives beside it during dev.
  return path.join(__dirname, "..", "electron", "model", MODEL_FILE);
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/**
 * The Windows installer ships the ONNX runtime; the macOS build deliberately does not. Returning
 * false is normal there, and callers keep the old silhouette path.
 */
export function monocularDepthAvailable(platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== "win32" || !ort.InferenceSession) return false;
  return fileSize(modelPath()) >= MODEL_BYTES_MIN;
}

function loadSession(): Promise<ort.InferenceSession> | null {
  if (!monocularDepthAvailable()) return null;
  if (!sessionPromise) {
    sessionPromise = ort.InferenceSession.create(modelPath(), {
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
      // One inference should never starve the window or the mesh worker. The graph itself is
      // small; two intra-op threads are enough for the 518² ViT-S pass.
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
    }).catch((error) => {
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

/** Bilinear RGB sample composited over white, matching the cutout references the painter makes. */
function samplePixel(image: RgbaImage, x: number, y: number, out: [number, number, number]): void {
  const sx = Math.max(0, Math.min(image.width - 1, x));
  const sy = Math.max(0, Math.min(image.height - 1, y));
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(image.width - 1, x0 + 1);
  const y1 = Math.min(image.height - 1, y0 + 1);
  const fx = sx - x0;
  const fy = sy - y0;
  const at = (px: number, py: number): number[] => {
    const index = (py * image.width + px) * 4;
    const alpha = image.data[index + 3] / 255;
    return [
      image.data[index] * alpha + 255 * (1 - alpha),
      image.data[index + 1] * alpha + 255 * (1 - alpha),
      image.data[index + 2] * alpha + 255 * (1 - alpha),
    ];
  };
  const topLeft = at(x0, y0);
  const topRight = at(x1, y0);
  const bottomLeft = at(x0, y1);
  const bottomRight = at(x1, y1);
  for (let channel = 0; channel < 3; channel += 1) {
    out[channel] = (topLeft[channel] * (1 - fx) + topRight[channel] * fx) * (1 - fy)
      + (bottomLeft[channel] * (1 - fx) + bottomRight[channel] * fx) * fy;
  }
}

function blurDepth(values: Float32Array): Float32Array {
  const blurred = new Float32Array(values.length);
  for (let y = 0; y < INPUT_SIZE; y += 1) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(INPUT_SIZE - 1, y + 1);
    for (let x = 0; x < INPUT_SIZE; x += 1) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(INPUT_SIZE - 1, x + 1);
      blurred[y * INPUT_SIZE + x] = (
        values[y0 * INPUT_SIZE + x0] + values[y0 * INPUT_SIZE + x] + values[y0 * INPUT_SIZE + x1]
        + values[y * INPUT_SIZE + x0] + values[y * INPUT_SIZE + x] + values[y * INPUT_SIZE + x1]
        + values[y1 * INPUT_SIZE + x0] + values[y1 * INPUT_SIZE + x] + values[y1 * INPUT_SIZE + x1]
      ) / 9;
    }
  }
  return blurred;
}

function percentile(sorted: Float32Array, fraction: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(fraction * (sorted.length - 1))))];
}

/**
 * Runs the local depth graph on a matted or raw reference. The result is normalised by robust
 * percentiles so a high-key studio photo and a dark fantasy image both use the full 0..1 range.
 * Low contrast or non-finite output is rejected instead of pushing noise into the mesh.
 */
export async function estimateDepth(
  image: RgbaImage,
  frame?: { left: number; top: number; span: number },
): Promise<DepthMap | null> {
  const session = loadSession();
  if (!session) return null;
  try {
    const active = await session;
    const input = new Float32Array(3 * INPUT_SIZE * INPUT_SIZE);
    const plane = INPUT_SIZE * INPUT_SIZE;
    const rgb: [number, number, number] = [0, 0, 0];
    for (let y = 0; y < INPUT_SIZE; y += 1) {
      // A subject frame is square by construction. Cropping to it before the network removes
      // unrelated background and keeps the subject's own aspect instead of stretching a tall
      // portrait into a square. Without a frame, the whole image is sampled.
      const sourceY = frame
        ? frame.top + ((y + 0.5) / INPUT_SIZE) * frame.span - 0.5
        : (y + 0.5) * image.height / INPUT_SIZE - 0.5;
      for (let x = 0; x < INPUT_SIZE; x += 1) {
        const sourceX = frame
          ? frame.left + ((x + 0.5) / INPUT_SIZE) * frame.span - 0.5
          : (x + 0.5) * image.width / INPUT_SIZE - 0.5;
        samplePixel(image, sourceX, sourceY, rgb);
        input[y * INPUT_SIZE + x] = (rgb[0] / 255 - IMAGENET_MEAN[0]) / IMAGENET_STD[0];
        input[plane + y * INPUT_SIZE + x] = (rgb[1] / 255 - IMAGENET_MEAN[1]) / IMAGENET_STD[1];
        input[plane * 2 + y * INPUT_SIZE + x] = (rgb[2] / 255 - IMAGENET_MEAN[2]) / IMAGENET_STD[2];
      }
    }
    const tensor = new ort.Tensor("float32", input, [1, 3, INPUT_SIZE, INPUT_SIZE]);
    const output = await active.run({ [active.inputNames[0]]: tensor });
    const raw = output[active.outputNames[0]]?.data;
    if (!(raw instanceof Float32Array) || raw.length !== plane) {
      return null;
    }
    const sorted = Float32Array.from(raw).sort();
    const low = percentile(sorted, 0.02);
    const high = percentile(sorted, 0.98);
    if (!Number.isFinite(low) || !Number.isFinite(high) || high - low < 0.02) return null;
    const scale = 1 / (high - low);
    const values = new Float32Array(plane);
    let sum = 0;
    for (let index = 0; index < plane; index += 1) {
      const value = Math.max(0, Math.min(1, (raw[index] - low) * scale));
      values[index] = value;
      sum += value;
    }
    const mean = sum / plane;
    let variance = 0;
    for (let index = 0; index < plane; index += 1) {
      const delta = values[index] - mean;
      variance += delta * delta;
    }
    // A flat prediction has no usable relief; leave the existing rounded volume alone.
    if (variance / plane < 1e-4) return null;
    return { width: INPUT_SIZE, height: INPUT_SIZE, values: blurDepth(values), alignedToFrame: Boolean(frame) };
  } catch {
    // A failed optional pass must not fail the model build. The caller falls back to the
    // silhouette-only volume, which is the path every previous release shipped.
    return null;
  }
}
