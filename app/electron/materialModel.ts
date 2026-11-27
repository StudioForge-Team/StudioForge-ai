/**
 * The trained material model.
 *
 * A residual MLP maps prompt features, the part's surface code and the build seed to one
 * continuous PBR descriptor. Training data and metrics are produced by
 * `scripts/train-material-model.cjs`; the generated weights live next to this file.
 *
 * Shape: 512 features -> 128 -> 96 -> 96 (skip from the second layer into the third) -> 36.
 * SiLU activations, sigmoid output. The network is deliberately compact: material inference
 * happens once per surface code in a build, and the resulting descriptor is rendered by the
 * existing field and map baker. That keeps a trained material path without putting a neural
 * network in the multi-megapixel inner loop.
 */
import fs from "node:fs";
import type { GeneratedMaterial, SurfaceFamily } from "./generatedMaterial";
import { materialFeatures, MATERIAL_FEATURE_COUNT } from "./materialFeatures";
import { decodeMaterial, MATERIAL_PARAM_COUNT } from "./materialSchema";
import { MATERIAL_MODEL, MATERIAL_VOCAB, MATERIAL_WEIGHTS_B64 } from "./materialModelWeights";

export const MATERIAL_MODEL_ARCHITECTURE = "residual-mlp-128-96-96-silu";
const H1 = 128;
const H2 = 96;
const H3 = 96;
const INPUT = MATERIAL_FEATURE_COUNT;
const OUTPUT = MATERIAL_PARAM_COUNT;

type Network = {
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: Float32Array;
  w3: Float32Array;
  b3: Float32Array;
  w4: Float32Array;
  b4: Float32Array;
};

let cached: Network | null = null;
let cachedFile = "";
// A utility process inherits the main process's environment, so this is also how the texture
// bake worker discovers a checkpoint written by in-app training.
let runtimeFile = process.env.SF_MATERIAL_MODEL || "";

/**
 * Point the runtime at a checkpoint written by in-app training. The bundled checkpoint remains
 * the fallback when the file is absent, unreadable, or for a different network shape.
 */
export function setMaterialModelCheckpoint(file: string | null): void {
  // Always invalidate: in-app training rewrites the same path, and the next bake must see it.
  runtimeFile = file || "";
  cached = null;
  cachedFile = "";
}

function decodeBase64Weights(base64: string): Network {
  if (!base64) {
    throw new Error("The trained material weights are missing. Run npm run train:material.");
  }
  const bytes = Buffer.from(base64, "base64");
  if (bytes.byteLength % 4 !== 0) throw new Error("The trained material weights are not float32 data.");
  const values = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  let at = 0;
  const take = (length: number): Float32Array => {
    const slice = values.slice(at, at + length);
    if (slice.length !== length) throw new Error("The trained material weights are truncated.");
    at += length;
    return slice;
  };
  const network = {
    w1: take(H1 * INPUT),
    b1: take(H1),
    w2: take(H2 * H1),
    b2: take(H2),
    w3: take(H3 * H2),
    b3: take(H3),
    w4: take(OUTPUT * H3),
    b4: take(OUTPUT),
  };
  if (at !== values.length) throw new Error("The trained material weights have trailing data.");
  return network;
}

function readRuntimeWeights(file: string): Network | null {
  try {
    if (!file || !fs.existsSync(file)) return null;
    const checkpoint = JSON.parse(fs.readFileSync(file, "utf8")) as {
      trained?: unknown;
      architecture?: unknown;
      features?: unknown;
      hidden?: unknown;
      vocab?: unknown;
      weights?: unknown;
    };
    // A checkpoint from the previous architecture cannot be forward-passed by this code. Ignore
    // it so an in-app checkpoint never breaks a newer bundled model.
    if (checkpoint.trained !== true) return null;
    if (checkpoint.architecture !== MATERIAL_MODEL_ARCHITECTURE) return null;
    if (checkpoint.features !== INPUT) return null;
    const hidden = checkpoint.hidden;
    if (!Array.isArray(hidden) || hidden.length !== 3 || hidden[0] !== H1 || hidden[1] !== H2 || hidden[2] !== H3) return null;
    if (typeof checkpoint.weights !== "string") return null;
    // The encoder's vocabulary is part of the model contract: weights trained with different
    // word slots must never be forward-passed with the bundled encoder.
    const vocab = checkpoint.vocab;
    if (!Array.isArray(vocab) || vocab.length !== MATERIAL_VOCAB.length) return null;
    for (let index = 0; index < vocab.length; index += 1) {
      if (vocab[index] !== MATERIAL_VOCAB[index]) return null;
    }
    return decodeBase64Weights(checkpoint.weights);
  } catch {
    // A corrupt or partial checkpoint must leave the shipped model usable.
    return null;
  }
}

function decodeWeights(): Network {
  const key = runtimeFile || "bundled";
  if (cached && cachedFile === key) return cached;
  cached = readRuntimeWeights(runtimeFile) ?? decodeBase64Weights(MATERIAL_WEIGHTS_B64);
  cachedFile = key;
  return cached;
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

/** SiLU: smooth, non-monotonic below zero, and stable to differentiate from its sigmoid. */
function silu(value: number): number {
  return value * sigmoid(value);
}

function forward(input: Float32Array, network: Network): Float32Array {
  const h1 = new Float32Array(H1);
  for (let row = 0; row < H1; row += 1) {
    let sum = network.b1[row];
    const offset = row * INPUT;
    for (let column = 0; column < INPUT; column += 1) sum += network.w1[offset + column] * input[column];
    h1[row] = silu(sum);
  }
  const h2 = new Float32Array(H2);
  for (let row = 0; row < H2; row += 1) {
    let sum = network.b2[row];
    const offset = row * H1;
    for (let column = 0; column < H1; column += 1) sum += network.w2[offset + column] * h1[column];
    h2[row] = silu(sum);
  }
  const h3 = new Float32Array(H3);
  for (let row = 0; row < H3; row += 1) {
    let sum = network.b3[row];
    const offset = row * H2;
    for (let column = 0; column < H2; column += 1) sum += network.w3[offset + column] * h2[column];
    // Residual: the third layer refines the second instead of relearning it.
    h3[row] = silu(sum) + h2[row];
  }
  const output = new Float32Array(OUTPUT);
  for (let row = 0; row < OUTPUT; row += 1) {
    let sum = network.b4[row];
    const offset = row * H3;
    for (let column = 0; column < H3; column += 1) sum += network.w4[offset + column] * h3[column];
    output[row] = sigmoid(sum);
  }
  return output;
}

export type MaterialSynthesisInput = {
  prompt: string;
  family: SurfaceFamily;
  code: number;
  seed: number;
};

/** Generate one material descriptor with the trained network. */
export function synthesizeMaterial(input: MaterialSynthesisInput): GeneratedMaterial {
  const network = decodeWeights();
  const features = materialFeatures(input.prompt, input.family, input.code, input.seed);
  return decodeMaterial(forward(features, network), input.seed, input.family, input.code);
}

/** Training/evaluation entry point; the runtime uses `synthesizeMaterial`. */
export function predictMaterialVector(input: MaterialSynthesisInput): Float32Array {
  return forward(materialFeatures(input.prompt, input.family, input.code, input.seed), decodeWeights());
}

export const MATERIAL_MODEL_INFO = {
  trained: MATERIAL_MODEL.trained,
  version: MATERIAL_MODEL.version,
  architecture: MATERIAL_MODEL.architecture,
  hidden: [H1, H2, H3] as const,
  metrics: MATERIAL_MODEL.metrics,
  samples: MATERIAL_MODEL.samples,
} as const;
