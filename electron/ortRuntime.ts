/**
 * ONNX Runtime 1.31 on Node 24 exposes a broken native Float16Array path: a 16 MB float16
 * input (exactly the size of Hunyuan3D's 5330 × 1536 conditioning tensor) fails with
 * "not enough space" on both CPU and WebGPU. ORT's older Uint16Array representation handles the
 * same tensor correctly. Hide the new global before loading ORT so its Tensor wrapper selects
 * that path; the model and the serialized graph are unchanged.
 *
 * This module must be the only place that requires onnxruntime-node.
 */
type OrtModule = typeof import("onnxruntime-node");
type OrtSession = import("onnxruntime-node").InferenceSession;
type OrtTensor = import("onnxruntime-node").Tensor;

const host = globalThis as typeof globalThis & { Float16Array?: unknown };
if (typeof host.Float16Array === "function") {
  try {
    Object.defineProperty(globalThis, "Float16Array", {
      value: undefined,
      configurable: true,
      writable: true,
    });
  } catch {
    // If the property is locked down, ORT's native path remains available for float32 use.
  }
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const loaded = require("onnxruntime-node") as OrtModule;

/**
 * A namespace rather than a plain object so existing annotations (`ort.InferenceSession`,
 * `ort.Tensor`) keep their exact instance types while `new ort.Tensor` and
 * `ort.InferenceSession.create` still resolve to the runtime constructors.
 */
export namespace ort {
  export type InferenceSession = OrtSession;
  export type Tensor = OrtTensor;
  export type SessionOptions = NonNullable<Parameters<typeof loaded.InferenceSession.create>[1]>;
  export const InferenceSession = loaded.InferenceSession;
  export const Tensor = loaded.Tensor;
}

/**
 * WebGPU can lose its device after a driver reset or a bad buffer map. ONNX Runtime reports
 * that as a failed download rather than a recoverable provider error, so callers need to
 * recognize it and rerun the same graph on the CPU instead of discarding the whole build.
 */
export function isGpuRuntimeError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /webgpu|mapasync|map_async|failed to download data|device (?:is |has been )?lost|not enough space|GPU/i.test(message);
}
