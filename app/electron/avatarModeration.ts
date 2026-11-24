import { app, nativeImage } from "electron";
import crypto from "node:crypto";
import path from "node:path";
import { ort } from "./ortRuntime";

/**
 * Profile photos are classified on this PC before they are shown on a board. The model is
 * OwenElliott/image-safety-classifier-xs (MIT), a 3-class SwiftFormer exported to ONNX:
 * [NSFL, NSFW, SFW]. Its preprocessing (224x224 RGB, normalisation and softmax) is part of the
 * graph, so callers pass 0-255 pixel values. The licence is copied beside the model at build time.
 */
const MODEL_FILE = "image-safety-classifier-xs.onnx";
const MODEL_SIZE = 224;
const FLAG_AT = 0.55;
const EMBEDDED_IMAGE = /^data:image\/(?:png|jpeg|webp);base64,/i;

type Verdict = { safe: true } | { safe: false; message: string };

let sessionPromise: Promise<ort.InferenceSession> | null = null;

function loadSession(): Promise<ort.InferenceSession> {
  if (!ort.InferenceSession) {
    return Promise.reject(new Error("Photo safety checks are unavailable on this build."));
  }
  if (!sessionPromise) {
    // extraResources keeps the model outside app.asar; ONNX Runtime opens the file natively and
    // cannot read a path inside the archive.
    const modelPath = app.isPackaged ? path.join(process.resourcesPath, MODEL_FILE) : path.join(__dirname, MODEL_FILE);
    sessionPromise = ort.InferenceSession.create(modelPath, {
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
      intraOpNumThreads: 2,
      interOpNumThreads: 1,
    }).catch((error) => {
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

function pixelsFor(dataUrl: string): Float32Array {
  const image = nativeImage.createFromDataURL(dataUrl);
  if (image.isEmpty()) throw new Error("That photo could not be read.");
  const size = image.getSize();
  if (size.width < 32 || size.height < 32) throw new Error("Choose a larger photo.");
  const resized = image.resize({ width: MODEL_SIZE, height: MODEL_SIZE, quality: "good" });
  const bitmap = resized.toBitmap();
  if (bitmap.length !== MODEL_SIZE * MODEL_SIZE * 4) throw new Error("That photo could not be prepared.");
  const pixels = new Float32Array(3 * MODEL_SIZE * MODEL_SIZE);
  const plane = MODEL_SIZE * MODEL_SIZE;
  for (let index = 0; index < plane; index += 1) {
    // NativeImage bitmaps are BGRA on every platform Electron supports.
    const offset = index * 4;
    pixels[index] = bitmap[offset + 2];
    pixels[plane + index] = bitmap[offset + 1];
    pixels[plane * 2 + index] = bitmap[offset];
  }
  return pixels;
}

async function evaluate(dataUrl: string): Promise<Verdict> {
  if (!EMBEDDED_IMAGE.test(dataUrl)) {
    return { safe: false, message: "Upload a PNG, JPEG or WebP photo from this PC." };
  }
  try {
    const session = await loadSession();
    const input = new ort.Tensor("float32", pixelsFor(dataUrl), [1, 3, MODEL_SIZE, MODEL_SIZE]);
    const output = await session.run({ [session.inputNames[0]]: input });
    const probabilities = output[session.outputNames[0]]?.data;
    if (!(probabilities instanceof Float32Array) || probabilities.length < 3) {
      throw new Error("The photo safety check returned no result.");
    }
    const nsfl = probabilities[0] ?? 0;
    const nsfw = probabilities[1] ?? 0;
    if (nsfl >= FLAG_AT || nsfw >= FLAG_AT) {
      return {
        safe: false,
        message: "That photo was flagged by the safety check. Choose a different image.",
      };
    }
    return { safe: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      safe: false,
      message: detail.includes("unavailable")
        ? "Photo moderation is unavailable on this build. Remove the photo or try a different image."
        : "That photo could not be safety-checked. Try a different image.",
    };
  }
}

const checked = new Map<string, boolean>();

function fingerprint(dataUrl: string): string {
  return crypto.createHash("sha256").update(dataUrl).digest("hex");
}

/** Check a normalized, embedded avatar before it is saved. */
export async function checkAvatarImage(dataUrl: string): Promise<Verdict> {
  return evaluate(dataUrl);
}

/** Read-only check for avatars arriving in shared leaderboard files. */
export async function isAvatarSafe(dataUrl: string): Promise<boolean> {
  const key = fingerprint(dataUrl);
  const cached = checked.get(key);
  if (cached !== undefined) return cached;
  const verdict = await evaluate(dataUrl);
  if (verdict.safe) checked.set(key, true);
  else if (!verdict.message.includes("unavailable") && !verdict.message.includes("could not be")) {
    checked.set(key, false);
  }
  return verdict.safe;
}
