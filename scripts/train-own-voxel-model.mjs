/**
 * Trains StudioForge's voxel model.
 *
 * This network does not choose from a list of body plans or props. It reads the sentence and
 * fills a 16x16x16 voxel grid with colour. There is no part vocabulary at runtime: the grid is
 * the model, and the app meshes it.
 *
 * Training scenes come from electron/trainingScenes.ts, which exists only to synthesise data for
 * this script. The app never imports it.
 *
 * Run: node scripts/train-own-voxel-model.mjs [steps]
 */
import fs from "node:fs";
import { textFeatures, FEATURE_DIM } from "../dist-electron/ownBrickFeatures.js";
import { randomPlan, planToParts } from "../dist-electron/trainingScenes.js";
import { rasteriseParts } from "../dist-electron/voxelGrid.js";

const GRID = 24;
const COLOUR_GRID = 12;
const HIDDEN = 192;
const OCCUPANCY = GRID ** 3;
const COLOUR_OUT = COLOUR_GRID ** 3 * 3;
const OUT = OCCUPANCY + COLOUR_OUT;
const COLOUR_ONLY = process.argv.includes("colour");
const DATA_FLAG = process.argv.find((arg) => arg.startsWith("--data="));
const REAL_DATA = DATA_FLAG ? DATA_FLAG.slice(7) : "";
const STEPS = Number(process.argv[2] ?? (COLOUR_ONLY ? 700 : 2000));
const BATCH = 8;
const LR = COLOUR_ONLY ? 0.004 : 0.0022;

let seed = 0x51ed270b;
function random() {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 0x100000000;
}

/* ------------------------------------------------------------------ */
/* Targets: a 16^3 occupancy grid plus an 8^3 colour grid.             */
/* ------------------------------------------------------------------ */

function targetsFor(parts) {
  const grid = rasteriseParts(parts, GRID);
  const occupancy = new Float32Array(OCCUPANCY);
  for (let index = 0; index < OCCUPANCY; index += 1) occupancy[index] = grid.occupancy[index] ? 1 : 0;
  const boundary = boundaryOf(occupancy);
  const colours = new Float32Array(COLOUR_OUT);
  const counts = new Float32Array(COLOUR_GRID ** 3);
  const scale = GRID / COLOUR_GRID;
  for (let z = 0; z < GRID; z += 1) {
    for (let y = 0; y < GRID; y += 1) {
      for (let x = 0; x < GRID; x += 1) {
        const cell = x + y * GRID + z * GRID * GRID;
        if (!grid.occupancy[cell]) continue;
        const cx = Math.floor(x / scale), cy = Math.floor(y / scale), cz = Math.floor(z / scale);
        const target = cx + cy * COLOUR_GRID + cz * COLOUR_GRID * COLOUR_GRID;
        colours[target * 3] += grid.colours[cell * 3];
        colours[target * 3 + 1] += grid.colours[cell * 3 + 1];
        colours[target * 3 + 2] += grid.colours[cell * 3 + 2];
        counts[target] += 1;
      }
    }
  }
  for (let index = 0; index < counts.length; index += 1) {
    if (!counts[index]) continue;
    colours[index * 3] /= counts[index];
    colours[index * 3 + 1] /= counts[index];
    colours[index * 3 + 2] /= counts[index];
  }
  return { occupancy, colours, counts, boundary };
}

/* ------------------------------------------------------------------ */
/* The network: 512 text features -> 96 -> (voxels + colours).         */
/* ------------------------------------------------------------------ */

const INPUT = FEATURE_DIM;
const rand = (scale) => (random() * 2 - 1) * scale;
const W1 = Float32Array.from({ length: INPUT * HIDDEN }, () => rand(Math.sqrt(2 / INPUT)));
const B1 = new Float32Array(HIDDEN);
const W2 = Float32Array.from({ length: HIDDEN * OUT }, () => rand(Math.sqrt(2 / HIDDEN)));
const B2 = new Float32Array(OUT);
// Colour fine-tune: keep the learned shape, retrain only how it is painted.
if (COLOUR_ONLY) {
  const source = fs.readFileSync("electron/ownVoxelWeights.ts", "utf8");
  const layout = /OWN_VOXEL_LAYOUT = \{([^}]+)\}/.exec(source)?.[1] ?? "";
  const hiddenInFile = Number(/hidden:\s*(\d+)/.exec(layout)?.[1] ?? 0);
  if (hiddenInFile && hiddenInFile !== HIDDEN) {
    throw new Error(`weights were trained with ${hiddenInFile} hidden units, but this script uses ${HIDDEN}: retrain from scratch instead of fine-tuning`);
  }
  const encoded = /OWN_VOXEL_WEIGHTS = "([^"]+)"/.exec(source)[1];
  const binary = Buffer.from(encoded, "base64");
  const all = new Float32Array(binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength));
  let at = 0;
  for (const block of [W1, B1, W2, B2]) {
    block.set(all.subarray(at, at + block.length));
    at += block.length;
  }
  console.log(`loaded ${all.length} weights for colour fine-tune`);
}

const gradW1 = new Float32Array(W1.length);
const gradB1 = new Float32Array(B1.length);
const gradW2 = new Float32Array(W2.length);
const gradB2 = new Float32Array(B2.length);
const mW1 = new Float32Array(W1.length), vW1 = new Float32Array(W1.length);
const mB1 = new Float32Array(B1.length), vB1 = new Float32Array(B1.length);
const mW2 = new Float32Array(W2.length), vW2 = new Float32Array(W2.length);
const mB2 = new Float32Array(B2.length), vB2 = new Float32Array(B2.length);

const sigmoid = (value) => 1 / (1 + Math.exp(-value));
const h1 = new Float32Array(HIDDEN);

function forward(x) {
  for (let unit = 0; unit < HIDDEN; unit += 1) {
    let sum = B1[unit];
    const row = unit * INPUT;
    for (let index = 0; index < INPUT; index += 1) sum += x[index] * W1[row + index];
    h1[unit] = sum > 0 ? sum : 0;
  }
  const out = new Float32Array(OUT);
  for (let unit = 0; unit < OUT; unit += 1) {
    let sum = B2[unit];
    const row = unit * HIDDEN;
    for (let index = 0; index < HIDDEN; index += 1) sum += h1[index] * W2[row + index];
    out[unit] = sum;
  }
  return out;
}

/** Boundary mask: solid cells touching empty space, where silhouette errors show up. */
function boundaryOf(occupancy) {
  const mask = new Float32Array(OCCUPANCY);
  const g = GRID;
  for (let z = 0; z < g; z += 1) {
    for (let y = 0; y < g; y += 1) {
      for (let x = 0; x < g; x += 1) {
        const cell = x + y * g + z * g * g;
        let edge = false;
        for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
          const nx = x + dx, ny = y + dy, nz = z + dz;
          if (nx < 0 || ny < 0 || nz < 0 || nx >= g || ny >= g || nz >= g) { edge = true; break; }
          if (!occupancy[nx + ny * g + nz * g * g]) { edge = true; break; }
        }
        mask[cell] = edge ? 2.5 : 1;
      }
    }
  }
  return mask;
}

let step = 0;
function trainStep(batch) {
  gradW1.fill(0); gradB1.fill(0); gradW2.fill(0); gradB2.fill(0);
  let loss = 0;
  for (const example of batch) {
    const out = forward(example.x);
    const delta = new Float32Array(OUT);
    // Occupancy: BCE weighted towards the surface, plus a Dice term so the filled volume
    // matches the scene instead of drifting to the class average.
    if (!COLOUR_ONLY) {
      let overlap = 0, predicted = 0, wanted = 0;
      for (let index = 0; index < OCCUPANCY; index += 1) {
        const probability = sigmoid(out[index]);
        const truth = example.target.occupancy[index];
        const weight = truth ? example.target.boundary[index] : 0.4;
        loss -= weight * (truth * Math.log(Math.max(probability, 1e-6)) + (1 - truth) * Math.log(Math.max(1 - probability, 1e-6)));
        delta[index] = (weight * (probability - truth)) / BATCH;
        overlap += probability * truth;
        predicted += probability;
        wanted += truth;
      }
      const dice = (2 * overlap) / (predicted + wanted + 1e-6);
      loss += (1 - dice) * 8;
      const denominator = (predicted + wanted) ** 2 + 1e-6;
      for (let index = 0; index < OCCUPANCY; index += 1) {
        const probability = sigmoid(out[index]);
        const truth = example.target.occupancy[index];
        const gradient = -8 * ((2 * truth) / (predicted + wanted + 1e-6) - (2 * overlap) / denominator);
        delta[index] += (gradient * probability * (1 - probability)) / BATCH;
      }
    }
    // Colour: only where the cell actually contains solid voxels.
    const colourWeight = COLOUR_ONLY ? 24 : 8;
    const summed = [0, 0, 0];
    const wanted = [0, 0, 0];
    let painted = 0;
    for (let index = 0; index < COLOUR_OUT; index += 1) {
      const cell = Math.floor(index / 3);
      if (!example.target.counts[cell]) continue;
      const probability = sigmoid(out[OCCUPANCY + index]);
      const truth = example.target.colours[index] / 255;
      const error = probability - truth;
      loss += colourWeight * error * error;
      delta[OCCUPANCY + index] = (colourWeight * error * probability * (1 - probability)) / BATCH;
      summed[index % 3] += probability;
      wanted[index % 3] += truth;
      if (index % 3 === 2) painted += 1;
    }
    // Hue anchor: the whole object's average colour must match, so a grey average cannot win.
    if (painted) {
      for (let channel = 0; channel < 3; channel += 1) {
        const mean = summed[channel] / painted;
        const target = wanted[channel] / painted;
        loss += 40 * (mean - target) ** 2;
        for (let index = channel; index < COLOUR_OUT; index += 3) {
          const cell = Math.floor(index / 3);
          if (!example.target.counts[cell]) continue;
          const probability = sigmoid(out[OCCUPANCY + index]);
          delta[OCCUPANCY + index] += (40 * 2 * (mean - target) * probability * (1 - probability)) / (painted * BATCH);
        }
      }
    }
    for (let unit = 0; unit < OUT; unit += 1) {
      const d = delta[unit];
      if (!d) continue;
      gradB2[unit] += d;
      const row = unit * HIDDEN;
      for (let index = 0; index < HIDDEN; index += 1) gradW2[row + index] += d * h1[index];
    }
    const d1 = new Float32Array(HIDDEN);
    for (let index = 0; index < HIDDEN; index += 1) {
      if (!h1[index]) continue;
      let sum = 0;
      for (let unit = 0; unit < OUT; unit += 1) {
        const d = delta[unit];
        if (d) sum += d * W2[unit * HIDDEN + index];
      }
      d1[index] = sum;
    }
    for (let unit = 0; unit < HIDDEN; unit += 1) {
      const d = d1[unit];
      gradB1[unit] += d;
      const row = unit * INPUT;
      for (let index = 0; index < INPUT; index += 1) if (example.x[index]) gradW1[row + index] += d * example.x[index];
    }
  }
  step += 1;
  const beta1 = 0.9, beta2 = 0.999, epsilon = 1e-8;
  // Cosine decay: coarse structure first, then fine voxels settle instead of oscillating.
  const cycle = LR * (0.08 + 0.92 * 0.5 * (1 + Math.cos((Math.PI * step) / STEPS)));
  const update = (weights, grads, m, v, lr) => {
    for (let index = 0; index < weights.length; index += 1) {
      m[index] = beta1 * m[index] + (1 - beta1) * grads[index];
      v[index] = beta2 * v[index] + (1 - beta2) * grads[index] * grads[index];
      weights[index] -= lr * (m[index] / (1 - beta1 ** step)) / (Math.sqrt(v[index] / (1 - beta2 ** step)) + epsilon);
    }
  };
  update(W1, gradW1, mW1, vW1, cycle);
  update(B1, gradB1, mB1, vB1, cycle);
  update(W2, gradW2, mW2, vW2, cycle * 0.6);
  update(B2, gradB2, mB2, vB2, cycle * 0.6);
  return loss / BATCH;
}

/* ------------------------------------------------------------------ */
/* Real web data: Cap3D/ABO point clouds converted to voxel scenes.     */
/* ------------------------------------------------------------------ */

function loadReal(file) {
  if (!file || !fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
  const scenes = [];
  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    const bits = Buffer.from(record.occupancy, "base64");
    const occupancy = new Uint8Array(OCCUPANCY);
    for (let index = 0; index < OCCUPANCY; index += 1) occupancy[index] = (bits[index >> 3] >> (index & 7)) & 1;
    const packed = Buffer.from(record.colours, "base64");
    const colours = new Float32Array(COLOUR_OUT);
    const counts = new Float32Array(COLOUR_GRID ** 3);
    for (let cell = 0; cell < counts.length; cell += 1) {
      colours[cell * 3] = packed[cell * 3];
      colours[cell * 3 + 1] = packed[cell * 3 + 1];
      colours[cell * 3 + 2] = packed[cell * 3 + 2];
      counts[cell] = occupancy.some ? 1 : 1;
    }
    // counts only gate colour cells that are painted; derive from the packed colour grid.
    for (let cell = 0; cell < counts.length; cell += 1) counts[cell] = packed[cell * 3] || packed[cell * 3 + 1] || packed[cell * 3 + 2] ? 1 : 0;
    // Cap3D captions open with "A 3D model of…"; strip that so prompts read like prompts.
    const text = String(record.text).replace(/^(an?\s+)?(3d|three[ -]dimensional)\s+(model|scan|asset|render)\s+of\s+(an?\s+)?/i, "").replace(/^(a|an)\s+/i, "");
    scenes.push({ x: textFeatures(text), target: { occupancy, colours, counts, boundary: boundaryOf(occupancy) }, text });
    if (scenes.length >= 8000) break;
  }
  console.log(`real scenes loaded: ${scenes.length} from ${file}`);
  return scenes;
}

const realScenes = COLOUR_ONLY ? [] : loadReal(REAL_DATA);
const started = Date.now();
let running = 0;
for (let iteration = 1; iteration <= STEPS; iteration += 1) {
  const batch = [];
  for (let index = 0; index < BATCH; index += 1) {
    // Real web scenes dominate the mix, synthetic scenes keep creatures and vivid colour alive.
    if (realScenes.length && random() < 0.55) {
      batch.push(realScenes[Math.floor(random() * realScenes.length)]);
      continue;
    }
    const { plan, text } = randomPlan(random);
    batch.push({ x: textFeatures(text), target: targetsFor(planToParts(plan)) });
  }
  running = running * 0.9 + trainStep(batch) * 0.1;
  if (iteration % 100 === 0 || iteration === STEPS) {
    console.log(`step ${iteration}/${STEPS} loss ${running.toFixed(2)} ${((Date.now() - started) / 1000).toFixed(0)}s`);
  }
}

/* Quality report: does the grid actually follow the sentence? */
const report = (prompt) => {
  const out = forward(textFeatures(prompt));
  let solid = 0;
  let red = 0, green = 0, blue = 0, coloured = 0;
  for (let index = 0; index < OCCUPANCY; index += 1) if (sigmoid(out[index]) > 0.5) solid += 1;
  for (let cell = 0; cell < COLOUR_GRID ** 3; cell += 1) {
    if (!out[OCCUPANCY + cell * 3] && !out[OCCUPANCY + cell * 3 + 1]) continue;
    red += sigmoid(out[OCCUPANCY + cell * 3]);
    green += sigmoid(out[OCCUPANCY + cell * 3 + 1]);
    blue += sigmoid(out[OCCUPANCY + cell * 3 + 2]);
    coloured += 1;
  }
  const share = ((solid / OCCUPANCY) * 100).toFixed(1);
  console.log(prompt, "->", solid, `voxels (${share}%), palette`, [red, green, blue].map((value) => (value / Math.max(1, coloured)).toFixed(2)).join(","));
};
for (const prompt of ["a red dragon with wings and horns", "a stone castle", "a wooden chair", "a golden knight with a sword"]) report(prompt);

/* ------------------------------------------------------------------ */
/* Held-out quality: IoU of the painted volume against unseen scenes.  */
/* ------------------------------------------------------------------ */

const evalSet = (() => {
  let evalSeed = 0x9e3779b9;
  const next = () => {
    evalSeed ^= evalSeed << 13; evalSeed >>>= 0;
    evalSeed ^= evalSeed >> 17;
    evalSeed ^= evalSeed << 5; evalSeed >>>= 0;
    return evalSeed / 0x100000000;
  };
  const scenes = [];
  for (let index = 0; index < 24; index += 1) {
    const { plan, text } = randomPlan(next);
    scenes.push({ x: textFeatures(text), target: targetsFor(planToParts(plan)) });
  }
  return scenes;
})();

function heldOutIou() {
  let total = 0;
  for (const scene of evalSet) {
    const out = forward(scene.x);
    let overlap = 0, union = 0;
    for (let index = 0; index < OCCUPANCY; index += 1) {
      const predicted = sigmoid(out[index]) > 0.5 ? 1 : 0;
      const truth = scene.target.occupancy[index];
      if (predicted && truth) overlap += 1;
      if (predicted || truth) union += 1;
    }
    total += overlap / Math.max(1, union);
  }
  return total / evalSet.length;
}

if (process.argv.includes("eval")) {
  const source = fs.readFileSync("electron/ownVoxelWeights.ts", "utf8");
  const encoded = /OWN_VOXEL_WEIGHTS = "([^"]+)"/.exec(source)[1];
  const binary = Buffer.from(encoded, "base64");
  const all = new Float32Array(binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength));
  let at = 0;
  for (const block of [W1, B1, W2, B2]) {
    block.set(all.subarray(at, at + block.length));
    at += block.length;
  }
  console.log(`held-out IoU (current weights): ${heldOutIou().toFixed(3)}`);
  process.exit(0);
}

const all = new Float32Array(W1.length + B1.length + W2.length + B2.length);
let cursor = 0;
for (const block of [W1, B1, W2, B2]) {
  all.set(block, cursor);
  cursor += block.length;
}
const base64 = Buffer.from(all.buffer).toString("base64");
const file = `/**
 * Weights for StudioForge's voxel model, produced by scripts/train-own-voxel-model.mjs.
 * The network reads text and fills a ${GRID}^3 occupancy grid plus a ${COLOUR_GRID}^3 colour grid.
 * Layout: W1 ${INPUT}x${HIDDEN}, b1 ${HIDDEN}, W2 ${HIDDEN}x${OUT}, b2 ${OUT}.
 * Do not edit by hand: retrain instead.
 */
export const OWN_VOXEL_LAYOUT = { input: ${INPUT}, hidden: ${HIDDEN}, grid: ${GRID}, colourGrid: ${COLOUR_GRID}, output: ${OUT} } as const;

export const OWN_VOXEL_WEIGHTS = "${base64}";
`;
fs.writeFileSync("electron/ownVoxelWeights.ts", file);
console.log(`wrote electron/ownVoxelWeights.ts (${(file.length / 1024 / 1024).toFixed(1)} MB, ${all.length} floats)`);
