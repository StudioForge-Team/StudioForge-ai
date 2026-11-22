/**
 * The app's own trained 3D prior, trained on this PC.
 *
 * Everything here runs on the CPU with typed arrays: no CUDA, no Python, no downloads. The data
 * comes from the app's own generator, so the model learns the shapes this product can actually
 * build rather than a generic internet distribution it could never afford to learn locally.
 *
 * A sample is a silhouette and the 3D occupancy it came from. Training minimises BCE between the
 * predicted occupancy and the generator's own field; the metric reported is voxel IoU on a
 * held-out split, because IoU is what a viewer actually notices (a missing leg, a hollow head).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planPromptField } from "./meshMaker";

/** Silhouette resolution fed to the model. */
export const OWN_IMAGE = 24;
/** Voxel grid the model predicts. 16³ keeps a CPU training run on this machine to minutes. */
export const OWN_GRID = 16;
const FEATURES = OWN_IMAGE * OWN_IMAGE;
const HIDDEN = 128;
const OUTPUT = OWN_GRID ** 3;

/** Shapes the generator can build, used to sample training prompts. */
const NOUNS = [
  "knight", "wizard", "noob", "saxophone", "lighthouse", "chair", "teapot", "baguette",
  "sailboat", "car", "dragon", "bee", "tree", "well", "robot", "mushroom", "barrel", "table",
  "sword", "pirate", "astronaut", "penguin", "treasure chest", "windmill", "campfire", "cactus",
  "deer", "helmet", "violin", "espresso machine", "tower", "vase", "burger", "helmet",
  "shield", "lamp", "bench", "ladder", "anchor", "goblet", "bicycle", "axe", "canoe",
];
const MODIFIERS = [
  "", "wooden ", "stone ", "metal ", "blue ", "red ", "green ", "small ", "giant ", "old ",
  "ornate ", "cursed ", "polished ", "battered ",
];

export type OwnFieldModel = {
  hidden: Float32Array;
  biasHidden: Float32Array;
  out: Float32Array;
  biasOut: Float32Array;
  metrics: { epochs: number; loss: number; iou: number; samples: number };
};

/** Deterministic RNG so a training run is reproducible from its seed. */
export function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export type Sample = { input: Float32Array; target: Float32Array; prompt: string };

/** A silhouette (24²) and the 16³ occupancy of the plan that produced it. */
export function makeSample(rng: () => number, noun?: string, modifier?: string): Sample | null {
  const chosenNoun = noun ?? NOUNS[Math.floor(rng() * NOUNS.length)] ?? NOUNS[0];
  const chosenModifier = modifier ?? MODIFIERS[Math.floor(rng() * MODIFIERS.length)] ?? "";
  const prompt = `a ${chosenModifier}${chosenNoun}`;
  // 32³ is enough for both the silhouette and the 16³ target, and it samples in a few ms.
  const plan = planPromptField(prompt, "Balanced", 32, { generic: true });
  if (!plan) return null;
  const grid = plan.size;
  const values = plan.values;

  const input = new Float32Array(FEATURES);
  for (let py = 0; py < OWN_IMAGE; py += 1) {
    const y = Math.min(grid - 1, Math.floor(((OWN_IMAGE - 1 - py) / (OWN_IMAGE - 1)) * (grid - 1)));
    for (let px = 0; px < OWN_IMAGE; px += 1) {
      const x = Math.min(grid - 1, Math.floor((px / (OWN_IMAGE - 1)) * (grid - 1)));
      let hit = 0;
      for (let z = 0; z < grid; z += 1) {
        if (values[y * grid * grid + z * grid + x] > 0.5) hit = 1;
      }
      input[py * OWN_IMAGE + px] = hit;
    }
  }

  const target = new Float32Array(OUTPUT);
  for (let ty = 0; ty < OWN_GRID; ty += 1) {
    const sy = Math.min(grid - 1, Math.round((ty / (OWN_GRID - 1)) * (grid - 1)));
    for (let tz = 0; tz < OWN_GRID; tz += 1) {
      const sz = Math.min(grid - 1, Math.round((tz / (OWN_GRID - 1)) * (grid - 1)));
      for (let tx = 0; tx < OWN_GRID; tx += 1) {
        const sx = Math.min(grid - 1, Math.round((tx / (OWN_GRID - 1)) * (grid - 1)));
        target[ty * OWN_GRID * OWN_GRID + tz * OWN_GRID + tx] = values[sy * grid * grid + sz * grid + sx] > 0.5 ? 1 : 0;
      }
    }
  }
  if (rng() < 0.5) {
    // A horizontal mirror of silhouette and field is a free, exactly-labelled second example.
    for (let py = 0; py < OWN_IMAGE; py += 1) {
      for (let px = 0; px < OWN_IMAGE / 2; px += 1) {
        const a = py * OWN_IMAGE + px;
        const b = py * OWN_IMAGE + (OWN_IMAGE - 1 - px);
        const tmp = input[a];
        input[a] = input[b];
        input[b] = tmp;
      }
    }
    for (let ty = 0; ty < OWN_GRID; ty += 1) {
      for (let tz = 0; tz < OWN_GRID; tz += 1) {
        const row = ty * OWN_GRID * OWN_GRID + tz * OWN_GRID;
        for (let tx = 0; tx < OWN_GRID / 2; tx += 1) {
          const a = row + tx;
          const b = row + (OWN_GRID - 1 - tx);
          const tmp = target[a];
          target[a] = target[b];
          target[b] = tmp;
        }
      }
    }
  }
  return { input, target, prompt };
}

/**
 * Every prompt appears equally often.
 *
 * Random sampling gave rare shapes about one sample in forty-three: an axe was reconstructed at
 * 21% IoU and a vase at 55% while the mean sat at 97.6%. Cycling the full noun × modifier grid
 * guarantees each class is covered, which is the fix the evaluation pointed at (coverage, not
 * capacity: the same network already reconstructs the well-covered classes at ~99%).
 */
export function makeDataset(count: number, seed = 1234, onProgress?: (made: number, total: number) => void): Sample[] {
  const rng = makeRng(seed);
  const combos: Array<{ noun: string; modifier: string }> = [];
  for (const modifier of MODIFIERS) for (const noun of NOUNS) combos.push({ noun, modifier });
  for (let i = combos.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [combos[i], combos[j]] = [combos[j], combos[i]];
  }
  const samples: Sample[] = [];
  for (let i = 0; i < count; i += 1) {
    const combo = combos[i % combos.length];
    const sample = makeSample(rng, combo.noun, combo.modifier);
    if (sample) samples.push(sample);
    if (onProgress && (i + 1) % 25 === 0) onProgress(i + 1, count);
  }
  return samples;
}

const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

export function initModel(rng: () => number): OwnFieldModel {
  const hidden = new Float32Array(FEATURES * HIDDEN);
  const out = new Float32Array(HIDDEN * OUTPUT);
  const scale = (size: number): number => Math.sqrt(2 / size);
  const hScale = scale(FEATURES);
  const oScale = scale(HIDDEN);
  for (let i = 0; i < hidden.length; i += 1) hidden[i] = (rng() * 2 - 1) * hScale;
  for (let i = 0; i < out.length; i += 1) out[i] = (rng() * 2 - 1) * oScale;
  return {
    hidden,
    biasHidden: new Float32Array(HIDDEN),
    out,
    biasOut: new Float32Array(OUTPUT).fill(-1.5),
    metrics: { epochs: 0, loss: 1, iou: 0, samples: 0 },
  };
}

/** One forward pass; returns the hidden activations for the backward pass. */
export function forward(model: OwnFieldModel, input: Float32Array): { hidden: Float32Array; output: Float32Array } {
  const h = new Float32Array(HIDDEN);
  for (let j = 0; j < HIDDEN; j += 1) {
    let sum = model.biasHidden[j];
    const row = j * FEATURES;
    for (let i = 0; i < FEATURES; i += 1) sum += model.hidden[row + i] * input[i];
    h[j] = sum > 0 ? sum : 0;
  }
  const output = new Float32Array(OUTPUT);
  for (let k = 0; k < OUTPUT; k += 1) {
    let sum = model.biasOut[k];
    const row = k * HIDDEN;
    for (let j = 0; j < HIDDEN; j += 1) sum += model.out[row + j] * h[j];
    output[k] = sigmoid(sum);
  }
  return { hidden: h, output };
}

export function predict(model: OwnFieldModel, input: Float32Array): Float32Array {
  return forward(model, input).output;
}

type Adam = { m: Float32Array; v: Float32Array };

function adamState(size: number): Adam {
  return { m: new Float32Array(size), v: new Float32Array(size) };
}

/**
 * Train in place. Adam with BCE, mini-batches, and IoU evaluated on the held-out split every
 * epoch so a run reports what a viewer would see, not just a loss that can improve while shapes
 * get worse.
 */
export function trainModel(
  model: OwnFieldModel,
  train: Sample[],
  heldOut: Sample[],
  options: {
    epochs?: number;
    batch?: number;
    rate?: number;
    onEpoch?: (line: string) => void;
    /** Per-batch telemetry, so a dashboard can show a curve before the first epoch ends. */
    onStep?: (info: { epoch: number; step: number; loss: number; batches: number }) => void;
  } = {},
): OwnFieldModel {
  const epochs = options.epochs ?? 12;
  const batch = options.batch ?? 16;
  const rate = options.rate ?? 0.004;
  let step = 0;
  const hM = adamState(model.hidden.length), hV = adamState(model.hidden.length);
  const hbM = adamState(HIDDEN), hbV = adamState(HIDDEN);
  const oM = adamState(model.out.length), oV = adamState(model.out.length);
  const obM = adamState(OUTPUT), obV = adamState(OUTPUT);
  const eps = 1e-8;
  /** Occupied cells count this much more; thin classes would otherwise be ignored. */
  const POSITIVE_WEIGHT = 4;
  const update = (w: Float32Array, grad: Float32Array, m: Float32Array, v: Float32Array, lr: number): void => {
    for (let i = 0; i < w.length; i += 1) {
      m[i] = 0.9 * m[i] + 0.1 * grad[i];
      v[i] = 0.999 * v[i] + 0.001 * grad[i] * grad[i];
      const mh = m[i] / (1 - Math.pow(0.9, step));
      const vh = v[i] / (1 - Math.pow(0.999, step));
      w[i] -= (lr * mh) / (Math.sqrt(vh) + eps);
    }
  };

  const order = train.map((_, index) => index);
  const rng = makeRng(97);
  for (let epoch = 1; epoch <= epochs; epoch += 1) {
    const lr = rate * (0.35 + 0.65 * 0.5 * (1 + Math.cos((Math.PI * (epoch - 1)) / epochs)));
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    let loss = 0;
    let seen = 0;
    for (let start = 0; start < order.length; start += batch) {
      step += 1;
      const gradHidden = new Float32Array(model.hidden.length);
      const gradBiasHidden = new Float32Array(HIDDEN);
      const gradOut = new Float32Array(model.out.length);
      const gradBiasOut = new Float32Array(OUTPUT);
      const slice = order.slice(start, start + batch);
      let batchLoss = 0;
      for (const index of slice) {
        const sample = train[index];
        const { hidden, output } = forward(model, sample.input);
        const deltaOut = new Float32Array(OUTPUT);
        for (let k = 0; k < OUTPUT; k += 1) {
          // Thin subjects (an axe is 28 solid cells of 4096) are almost invisible to a cell-averaged
          // loss, so they stayed at 13% IoU. Weighting occupied cells makes each class count for
          // roughly the same amount of gradient as a bulky one.
          const weight = sample.target[k] > 0.5 ? POSITIVE_WEIGHT : 1;
          const error = (output[k] - sample.target[k]) * weight;
          const cell = weight * (sample.target[k] * Math.log(output[k] + 1e-7) + (1 - sample.target[k]) * Math.log(1 - output[k] + 1e-7));
          loss -= cell;
          batchLoss += cell;
          deltaOut[k] = error;
          gradBiasOut[k] += error;
          const row = k * HIDDEN;
          for (let j = 0; j < HIDDEN; j += 1) gradOut[row + j] += error * hidden[j];
        }
        const deltaHidden = new Float32Array(HIDDEN);
        for (let j = 0; j < HIDDEN; j += 1) {
          let sum = 0;
          for (let k = 0; k < OUTPUT; k += 1) sum += deltaOut[k] * model.out[k * HIDDEN + j];
          deltaHidden[j] = hidden[j] > 0 ? sum : 0;
        }
        for (let j = 0; j < HIDDEN; j += 1) {
          const d = deltaHidden[j];
          if (d === 0) continue;
          gradBiasHidden[j] += d;
          const row = j * FEATURES;
          for (let i = 0; i < FEATURES; i += 1) gradHidden[row + i] += d * sample.input[i];
        }
        seen += 1;
      }
      const scale = 1 / Math.max(1, slice.length);
      for (let i = 0; i < gradHidden.length; i += 1) gradHidden[i] *= scale;
      for (let i = 0; i < gradBiasHidden.length; i += 1) gradBiasHidden[i] *= scale;
      for (let i = 0; i < gradOut.length; i += 1) gradOut[i] *= scale;
      for (let i = 0; i < gradBiasOut.length; i += 1) gradBiasOut[i] *= scale;
      update(model.hidden, gradHidden, hM.m, hM.v, lr);
      update(model.biasHidden, gradBiasHidden, hbM.m, hbM.v, lr);
      update(model.out, gradOut, oM.m, oM.v, lr);
      update(model.biasOut, gradBiasOut, obM.m, obM.v, lr);
    }
    const iou = evaluate(model, heldOut).iou;
    model.metrics = { epochs: epoch, loss: loss / Math.max(1, seen), iou, samples: seen };
    options.onEpoch?.(`epoch ${String(epoch).padStart(2)}  loss ${(loss / Math.max(1, seen)).toFixed(4)}  held-out IoU ${(iou * 100).toFixed(1)}%`);
  }
  return model;
}

/** Voxel IoU on a set, plus the worst sample so failures are named instead of averaged away. */
export function evaluate(model: OwnFieldModel, samples: Sample[]): { iou: number; worst: number; solid: number; worstPrompt: string } {
  let total = 0;
  let worst = 1;
  let worstPrompt = "";
  let solid = 0;
  for (const sample of samples) {
    const output = predict(model, sample.input);
    let intersection = 0;
    let union = 0;
    for (let k = 0; k < OUTPUT; k += 1) {
      const predicted = output[k] > 0.5 ? 1 : 0;
      const actual = sample.target[k] > 0.5 ? 1 : 0;
      if (predicted && actual) intersection += 1;
      if (predicted || actual) union += 1;
    }
    const iou = union === 0 ? 1 : intersection / union;
    total += iou;
    if (iou < worst) worstPrompt = sample.prompt;
    worst = Math.min(worst, iou);
    solid += (intersection / OUTPUT) * 100;
  }
  return { iou: total / Math.max(1, samples.length), worst, solid: solid / Math.max(1, samples.length), worstPrompt };
}

/** Weights travel as one binary blob: small, exact, and quick to load at startup. */
export function serializeModel(model: OwnFieldModel): Buffer {
  const arrays = [model.hidden, model.biasHidden, model.out, model.biasOut];
  const head = Buffer.alloc(16);
  head.writeUInt32LE(FEATURES, 0);
  head.writeUInt32LE(HIDDEN, 4);
  head.writeUInt32LE(OUTPUT, 8);
  head.writeUInt32LE(arrays.reduce((sum, array) => sum + array.length, 0), 12);
  const meta = Buffer.from(JSON.stringify(model.metrics), "utf8");
  const metaHead = Buffer.alloc(4);
  metaHead.writeUInt32LE(meta.length, 0);
  return Buffer.concat([head, metaHead, meta, ...arrays.map((array) => Buffer.from(array.buffer, array.byteOffset, array.byteLength))]);
}

export function loadModel(file: string): OwnFieldModel | null {
  try {
    const blob = fs.readFileSync(file);
    if (blob.readUInt32LE(0) !== FEATURES || blob.readUInt32LE(4) !== HIDDEN || blob.readUInt32LE(8) !== OUTPUT) return null;
    const metaLength = blob.readUInt32LE(16);
    const metrics = JSON.parse(blob.toString("utf8", 20, 20 + metaLength));
    let offset = 20 + metaLength;
    const take = (length: number): Float32Array => {
      const array = new Float32Array(blob.buffer.slice(blob.byteOffset + offset, blob.byteOffset + offset + length * 4));
      offset += length * 4;
      return array;
    };
    return {
      hidden: take(FEATURES * HIDDEN),
      biasHidden: take(HIDDEN),
      out: take(HIDDEN * OUTPUT),
      biasOut: take(OUTPUT),
      metrics,
    };
  } catch {
    return null;
  }
}

/**
 * The trained model's occupancy as a field at `size`³, for the existing surface extractor.
 * Trilinear upsampling keeps the silhouette the network predicted without inventing detail.
 */
export function fieldFromSilhouette(model: OwnFieldModel, silhouette: Float32Array, size = 32): { size: number; values: Float32Array } {
  const predicted = predict(model, silhouette);
  const values = new Float32Array(size * size * size);
  const scale = (OWN_GRID - 1) / (size - 1);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const sx = x * scale, sy = y * scale, sz = z * scale;
        const x0 = Math.floor(sx), y0 = Math.floor(sy), z0 = Math.floor(sz);
        const x1 = Math.min(OWN_GRID - 1, x0 + 1), y1 = Math.min(OWN_GRID - 1, y0 + 1), z1 = Math.min(OWN_GRID - 1, z0 + 1);
        const tx = sx - x0, ty = sy - y0, tz = sz - z0;
        const at = (ix: number, iy: number, iz: number): number => predicted[iy * OWN_GRID * OWN_GRID + iz * OWN_GRID + ix];
        const c00 = at(x0, y0, z0) * (1 - tx) + at(x1, y0, z0) * tx;
        const c10 = at(x0, y1, z0) * (1 - tx) + at(x1, y1, z0) * tx;
        const c01 = at(x0, y0, z1) * (1 - tx) + at(x1, y0, z1) * tx;
        const c11 = at(x0, y1, z1) * (1 - tx) + at(x1, y1, z1) * tx;
        const c0 = c00 * (1 - ty) + c10 * ty;
        const c1 = c01 * (1 - ty) + c11 * ty;
        values[y * size * size + z * size + x] = c0 * (1 - tz) + c1 * tz;
      }
    }
  }
  return { size, values };
}

export function saveModel(model: OwnFieldModel, file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serializeModel(model));
}


/* ------------------------------------------------------------------ */
/* Runtime: finding and using the trained weights the app ships with.  */
/* ------------------------------------------------------------------ */

let cached: { file: string; model: OwnFieldModel } | null = null;

/**
 * Where the trained weights live. Checked in order so a dev build, a packaged app and an explicit
 * environment override all work; a missing file is a normal state, not an error.
 */
let userFieldDir: string | null = null;

/** Where in-app training writes its weights; the build pipeline checks this before the shipped copy. */
export function setOwnFieldDirectory(dir: string): void {
  userFieldDir = dir;
  cached = null;
}

export function ownTrainingFile(): string {
  return path.join(userFieldDir ?? path.join(__dirname, "..", "electron", "model"), "own-field.bin");
}

export function ownFieldFiles(): string[] {
  const files: string[] = [];
  if (userFieldDir) files.push(path.join(userFieldDir, "own-field.bin"));
  // An explicit override is authoritative: if it points at a missing file the app must take the
  // procedural path, not quietly load some other weights. That is what makes the fallback testable.
  if (process.env.STUDIOFORGE_OWN_FIELD) return [process.env.STUDIOFORGE_OWN_FIELD];
  files.push(path.join(__dirname, "..", "electron", "model", "own-field.bin"));
  files.push(path.join(__dirname, "model", "own-field.bin"));
  if (process.resourcesPath) files.push(path.join(process.resourcesPath, "model", "own-field.bin"));
  return files;
}

/** The trained weights, or null when they are absent or unreadable. Never throws. */
export function loadOwnField(): { file: string; model: OwnFieldModel } | null {
  if (cached) return cached;
  for (const file of ownFieldFiles()) {
    const model = loadModel(file);
    if (model) {
      cached = { file, model };
      return cached;
    }
  }
  return null;
}

/** Test hook: forget any loaded weights so a case can point at a different file. */
export function forgetOwnField(): void {
  cached = null;
}

/** Resample the app's conditioning silhouette (side², row 0 at the top) to the model's input. */
export function silhouetteToInput(silhouette: ArrayLike<number>, side = 32): Float32Array {
  const input = new Float32Array(FEATURES);
  for (let py = 0; py < OWN_IMAGE; py += 1) {
    const sy = Math.min(side - 1, Math.round((py / (OWN_IMAGE - 1)) * (side - 1)));
    for (let px = 0; px < OWN_IMAGE; px += 1) {
      const sx = Math.min(side - 1, Math.round((px / (OWN_IMAGE - 1)) * (side - 1)));
      input[py * OWN_IMAGE + px] = silhouette[sy * side + sx] > 0.5 ? 1 : 0;
    }
  }
  return input;
}

/**
 * The shape a trained build uses: the network's occupancy, upsampled for the extractor.
 * Returns null when no weights are installed or the silhouette is unusable.
 */
export function ownTrainedField(silhouette: ArrayLike<number>, size: number): { size: number; values: Float32Array; iou: number } | null {
  const loaded = loadOwnField();
  if (!loaded) return null;
  if (!silhouette || silhouette.length < 16) return null;
  const side = Math.round(Math.sqrt(silhouette.length));
  if (side * side !== silhouette.length) return null;
  const input = silhouetteToInput(silhouette, side);
  let solid = 0;
  for (let i = 0; i < input.length; i += 1) if (input[i] > 0.5) solid += 1;
  if (solid < 10) return null;
  const field = fieldFromSilhouette(loaded.model, input, size);
  return { ...field, iou: loaded.model.metrics?.iou ?? 0 };
}


/* ------------------------------------------------------------------ */
/* Portability: match the work to the machine running it.             */
/* ------------------------------------------------------------------ */

export type DeviceProfile = {
  cores: number;
  ramGb: number;
  batch: number;
  label: "small" | "standard" | "large";
  note: string;
};

/**
 * Pick a batch size from the hardware instead of hard-coding one. Small machines get smaller
 * batches (less memory, more frequent progress), big ones get larger batches (fewer Adam updates
 * per sample). Everything else in the trainer is allocation-stable, so this is the only knob that
 * needs to move.
 */
export function deviceProfile(): DeviceProfile {
  const cores = Math.max(1, os.cpus()?.length ?? 1);
  const ramGb = Math.round((os.totalmem() ?? 0) / 1024 ** 3);
  const batch = cores <= 4 ? 8 : cores <= 12 ? 16 : 32;
  const label: DeviceProfile["label"] = cores <= 4 ? "small" : cores <= 12 ? "standard" : "large";
  return {
    cores,
    ramGb,
    batch,
    label,
    note: `${cores} cores · ${ramGb} GB RAM · batch ${batch}`,
  };
}

/* ------------------------------------------------------------------ */
/* Dataset cache: generation is ~90% of a run, so pay for it once.     */
/* ------------------------------------------------------------------ */

const CACHE_MAGIC = "SFDS";

/** Samples are binary occupancy, so the cache stores bytes: ~4.7 KB per sample instead of 18 KB. */
export function saveDataset(samples: Sample[], file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const count = samples.length;
  const header = Buffer.alloc(16);
  header.write(CACHE_MAGIC, 0, "ascii");
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(count, 8);
  header.writeUInt32LE(FEATURES + OUTPUT, 12);
  const body = Buffer.alloc(count * (FEATURES + OUTPUT));
  for (let i = 0; i < count; i += 1) {
    const offset = i * (FEATURES + OUTPUT);
    for (let f = 0; f < FEATURES; f += 1) body[offset + f] = samples[i].input[f] > 0.5 ? 1 : 0;
    for (let t = 0; t < OUTPUT; t += 1) body[offset + FEATURES + t] = samples[i].target[t] > 0.5 ? 1 : 0;
  }
  const prompts = Buffer.from(JSON.stringify(samples.map((sample) => sample.prompt)), "utf8");
  const promptHead = Buffer.alloc(4);
  promptHead.writeUInt32LE(prompts.length, 0);
  fs.writeFileSync(file, Buffer.concat([header, promptHead, prompts, body]));
}

export function loadDataset(file: string): Sample[] | null {
  try {
    if (!fs.existsSync(file)) return null;
    const blob = fs.readFileSync(file);
    if (blob.toString("ascii", 0, 4) !== CACHE_MAGIC) return null;
    const count = blob.readUInt32LE(8);
    const stride = blob.readUInt32LE(12);
    if (stride !== FEATURES + OUTPUT) return null;
    const promptLength = blob.readUInt32LE(16);
    const prompts: string[] = JSON.parse(blob.toString("utf8", 20, 20 + promptLength));
    const start = 20 + promptLength;
    if (blob.length !== start + count * stride) return null;
    const samples: Sample[] = [];
    for (let i = 0; i < count; i += 1) {
      const input = new Float32Array(FEATURES);
      const target = new Float32Array(OUTPUT);
      const offset = start + i * stride;
      for (let f = 0; f < FEATURES; f += 1) input[f] = blob[offset + f];
      for (let t = 0; t < OUTPUT; t += 1) target[t] = blob[offset + FEATURES + t];
      samples.push({ input, target, prompt: prompts[i] ?? "" });
    }
    return samples;
  } catch {
    return null;
  }
}

/** Dataset from disk when it exists, otherwise generate once and cache it. */
export function cachedDataset(
  count: number,
  seed: number,
  cacheDir: string,
  onProgress?: (made: number, total: number) => void,
  onCache?: (hit: boolean, file: string) => void,
): Sample[] {
  const file = path.join(cacheDir, `own-dataset-${count}-${seed}.bin`);
  const cached = loadDataset(file);
  if (cached) {
    onCache?.(true, file);
    onProgress?.(count, count);
    return cached;
  }
  onCache?.(false, file);
  const samples = makeDataset(count, seed, onProgress);
  try {
    saveDataset(samples, file);
  } catch {
    // A read-only install directory is not a reason to fail a training run.
  }
  return samples;
}
