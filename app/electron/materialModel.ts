/**
 * The trained material model.
 *
 * A compact MLP maps prompt features, the part's surface code and the build seed to
 * one continuous PBR descriptor. Training data and metrics are produced by
 * `scripts/train-material-model.cjs`; the generated weights live next to this file.
 *
 * The network is deliberately small: material inference happens once per surface
 * code in a build, and the resulting descriptor is rendered by the existing field
 * and map baker. That keeps a trained material path without putting a neural
 * network in the multi-megapixel inner loop.
 */
import fs from "node:fs";
import type { GeneratedMaterial, SurfaceFamily } from "./generatedMaterial";
import { materialFeatures } from "./materialFeatures";
import { decodeMaterial, MATERIAL_PARAM_COUNT } from "./materialSchema";
import { MATERIAL_MODEL, MATERIAL_WEIGHTS_B64 } from "./materialModelWeights";

const HIDDEN = 96;
const INPUT = 128;
const OUTPUT = MATERIAL_PARAM_COUNT;

type Network = {
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: Float32Array;
  w3: Float32Array;
  b3: Float32Array;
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
    w1: take(HIDDEN * INPUT),
    b1: take(HIDDEN),
    w2: take(HIDDEN * HIDDEN),
    b2: take(HIDDEN),
    w3: take(OUTPUT * HIDDEN),
    b3: take(OUTPUT),
  };
  if (at !== values.length) throw new Error("The trained material weights have trailing data.");
  return network;
}

function readRuntimeWeights(file: string): Network | null {
  try {
    if (!file || !fs.existsSync(file)) return null;
    const checkpoint = JSON.parse(fs.readFileSync(file, "utf8")) as {
      trained?: unknown;
      hidden?: unknown;
      weights?: unknown;
    };
    if (checkpoint.trained !== true || checkpoint.hidden !== HIDDEN || typeof checkpoint.weights !== "string") return null;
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

function forward(input: Float32Array, network: Network): Float32Array {
  const first = new Float32Array(HIDDEN);
  for (let row = 0; row < HIDDEN; row += 1) {
    let sum = network.b1[row];
    const offset = row * INPUT;
    for (let column = 0; column < INPUT; column += 1) sum += network.w1[offset + column] * input[column];
    first[row] = sum > 0 ? sum : 0;
  }
  const second = new Float32Array(HIDDEN);
  for (let row = 0; row < HIDDEN; row += 1) {
    let sum = network.b2[row];
    const offset = row * HIDDEN;
    for (let column = 0; column < HIDDEN; column += 1) sum += network.w2[offset + column] * first[column];
    second[row] = sum > 0 ? sum : 0;
  }
  const output = new Float32Array(OUTPUT);
  for (let row = 0; row < OUTPUT; row += 1) {
    let sum = network.b3[row];
    const offset = row * HIDDEN;
    for (let column = 0; column < HIDDEN; column += 1) sum += network.w3[offset + column] * second[column];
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
  hidden: HIDDEN,
  metrics: MATERIAL_MODEL.metrics,
  samples: MATERIAL_MODEL.samples,
} as const;
