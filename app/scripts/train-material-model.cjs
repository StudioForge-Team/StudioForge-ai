/**
 * Train the material network from the app's own material field.
 *
 * The teacher is the authored, jittered PBR material field. This script samples prompts, plans
 * and seeds, fits the compact residual network in `electron/materialModel.ts`, evaluates a
 * held-out split plus a prompt-disjoint split, and writes `electron/materialModelWeights.ts`.
 *
 * The pipeline is deliberately more than a loop over batches:
 *  - a 256-word vocabulary learned from the corpus, shipped with the weights, so common material
 *    words no longer collide in hashed buckets;
 *  - prompt-disjoint validation, so a low score cannot come from memorising one prompt's seeds;
 *  - AdamW, warmup + cosine decay, Huber loss, global gradient clipping and an EMA copy of the
 *    weights, with checkpoint selection on a mix of in-distribution and unseen-prompt error;
 *  - early stopping, per-channel error reporting and deterministic seeds.
 *
 * The hot path is engineered for this dataset's shape. Prompt features are extremely sparse,
 * so the first layer is stored input-major and evaluated over only the active features; the
 * teacher depends only on family/code/seed, so its labels are computed once per triple instead
 * of once per prompt; SiLU's sigmoid is cached for the backward pass; and checkpoint selection
 * uses fixed validation monitors while final metrics still score the complete splits.
 *
 * Run with `npm run train:material`. The same checkout and seed produce the same weights.
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const {
  MATERIAL_PARAM_COUNT,
  encodeMaterial,
} = require(path.join(root, "dist-electron", "materialSchema.js"));
const {
  MATERIAL_FEATURE_COUNT,
  MATERIAL_TEXT_FEATURE_COUNT,
  buildMaterialVocabIndex,
  materialFeaturesWithVocab,
  materialVocabFromCorpus,
} = require(path.join(root, "dist-electron", "materialFeatures.js"));
const {
  familyForPrompt,
  familyForSurfaceCode,
  teacherMaterialForSurface,
} = require(path.join(root, "dist-electron", "generatedMaterial.js"));

const H1 = 128;
const H2 = 96;
const H3 = 96;
const INPUT = MATERIAL_FEATURE_COUNT;
const OUTPUT = MATERIAL_PARAM_COUNT;
const ARCHITECTURE = "residual-mlp-128-96-96-silu";
const MATERIAL_MODEL_VERSION = 4;

const EPOCHS = 120;
const BATCH = 32;
const LEARNING_RATE = 0.005;
const MIN_LR_FRACTION = 0.05;
const WEIGHT_DECAY = 1e-4;
const WARMUP_EPOCHS = 3;
const EMA_DECAY = 0.999;
const HUBER_DELTA = 0.12;
const CLIP_NORM = 5;
const TEXT_DROPOUT = 0.2;
const PATIENCE = 10;
const SEED = 20261127;
const VALIDATION_SHARE = 0.14;
const UNSEEN_PROMPT_SHARE = 0.18;
const MONITOR_SIZE = 1000;
// Labels repeat across a family's prompts, so rotate a small number of them per epoch instead of
// replaying every wording. Every family/code/seed target is still present in every epoch.
const PROMPTS_PER_FAMILY = 2;

// The map baker reads every descriptor channel, but a normalized MAE over all 36 treats the
// palette and the texture-defining channels as equally important. A model can post a tiny MAE
// while under-predicting weave, vein, normalScale, grain or relief, which is exactly how flat
// maps survive a green trainer report. Weight the channels that create visible surface detail.
const LOSS_WEIGHTS = [
  1, 1, 1, 1, 1, 1,             // shadow / light
  1.5, 1.5, 1.5,                // frequency
  2, 2, 2, 2, 2,                // flow / plate / vein / weave / cloud
  1.75, 2, 2, 2, 2, 2,          // slope / grain / normal / albedo / contrast / relief
  1.5, 1.5, 1.5, 1.5, 1.25, 1.5, 1.5, 1.5, // PBR + cell/micro/pattern
  1.5, 1,                        // warp / repeat
  0.5,                           // swap axes
  2, 2, 2, 1.5, 1.5,             // micro normal / edge wear / cavity dirt / roughness variation / detail scale
];

// A prompt set, not a material table. The network has to learn the finish from its features;
// the teacher supplies the labels only during this training run. The list mixes bare subjects,
// material nouns, colours and finishes so the vocabulary covers real prompts.
const PROMPTS = [
  "a wooden chair", "a stone well", "a red dragon", "a plush fox", "a spaceship",
  "a pine tree", "a knight's sword", "a ceramic mug", "a red sports car", "a robot",
  "a leather boot", "a table lamp", "a wooden door", "a wooden crate", "a barrel",
  "a treasure chest", "a sailing ship", "a sword", "a shield", "a saxophone",
  "a mushroom", "a hamburger", "a flower pot", "a bookshelf", "a park bench",
  "a wooden fence", "a stone castle", "a stone bridge", "a brick wall", "a tent",
  "a cape", "a flag", "a boulder", "a lizard", "a fish", "a wolf", "a cat",
  "a dog", "a bear", "a rabbit", "a horse", "a tree", "a bush", "a fern",
  "a plant", "a helmet", "a tank", "a truck", "a drone", "a gear", "an engine",
  "a blade", "an axe", "a hammer", "a boat", "a staff", "a bow", "a roof",
  "a shingle", "a statue", "a temple", "a shrine", "a ruin", "a desk", "a vase",
  "a bowl", "a plate", "a trunk", "a box", "a cabinet", "a wardrobe",
  "a curtain", "a rug", "a scarf", "a robe", "a sail", "a banner", "a kite",
  "a mystery object", "an abstract sculpture", "a smooth unknown prop",
  "a plain matte surface", "a simple object", "warm oak wood", "dark walnut timber",
  "white marble stone", "rough granite", "brushed steel", "rusted iron",
  "red painted metal", "blue glossy car paint", "woven linen cloth",
  "green leaf surface", "weathered roof shingles", "red dragon scales",
  "soft fox fur", "charcoal black plastic", "cream painted plaster",
  "lava", "molten lava", "magma", "glowing embers", "a volcano", "volcanic rock",
  "a fire elemental", "a lava flow", "obsidian", "a glowing crystal",
  "white marble", "black marble", "veined marble", "a marble statue", "a marble column",
  "polished marble", "rough marble stone",
  "polished oak", "dark walnut wood", "pale ash timber", "cedar planks",
  "chrome plate", "brass fitting", "rusted iron", "steel panel",
  "linen fabric", "denim cloth", "silk fabric", "burlap sack",
  "grey granite", "sandstone rock", "polished concrete", "rough fieldstone",
  "a polished oak dining table", "a weathered stone statue", "a rusted iron gate",
  "a glossy red sports car", "a matte black helmet", "a pale marble column",
  "a brushed brass door handle", "a rough concrete wall", "a worn leather satchel",
  "a painted wooden toy", "a shiny chrome bumper", "a matte ceramic vase",
  "a silk wedding dress", "a wool winter coat", "a glass window pane",
  "a stained glass window", "a brick chimney", "a thatched roof cottage",
  "an ancient stone ruin", "a frozen ice crystal", "a sandstone desert arch",
  "a bamboo fence", "a copper kettle", "a silver coin", "a golden crown",
  "a tarnished bronze bell", "a rusty metal bucket", "a polished steel blade",
  "a wooden ship hull", "a stone gargoyle", "a clay brick", "a terracotta pot",
  "a porcelain doll", "a rubber tire", "a leather football", "a plastic bottle",
  "a velvet cushion", "a cotton t-shirt", "a canvas backpack", "a denim jacket",
  "a mossy rock", "a pine cone", "a coral reef", "a seashell",
  "a feathered wing", "a scaled tail", "a furry paw", "a mechanical arm",
  "a steam engine", "a rusty robot", "a chrome spaceship", "an iron anchor",
  "a wooden rowboat", "a steel bridge", "a glass bottle", "a marble fountain",
  "a lava lamp", "a glowing lantern", "a campfire", "a charcoal grill",
  "a snowy pine tree", "a weathered barn door", "a sea worn driftwood plank",
];

// Every surface code the runtime can assign (0–7 are the base families, 11–24 are the compact
// material classes such as glass, leather, brick, gold and rust). Training each slot means a
// brick part is not silently inferred as generic stone just because the code was unseen.
const CODES = [0, 1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(values, random) {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [values[index], values[other]] = [values[other], values[index]];
  }
  return values;
}

function familyFor(code, promptFamily) {
  return familyForSurfaceCode(code, promptFamily);
}

function promptDisjointCorpus() {
  const prompts = shuffle([...PROMPTS], mulberry32(SEED ^ 0x85ebca6b));
  const unseenCount = Math.max(6, Math.round(prompts.length * UNSEEN_PROMPT_SHARE));
  return {
    seen: prompts.slice(unseenCount),
    unseen: prompts.slice(0, unseenCount),
  };
}

/** Compress a mostly-zero feature vector into the pairs the network actually multiplies. */
function sparseFeatures(features) {
  const indices = [];
  const values = [];
  for (let index = 0; index < features.length; index += 1) {
    const value = features[index];
    if (value !== 0) {
      indices.push(index);
      values.push(value);
    }
  }
  return { indices: Int32Array.from(indices), weights: Float32Array.from(values) };
}

function examplesFor(prompts, vocab) {
  const examples = [];
  // The teacher is a function of (family, code, seed); every prompt of the same family would
  // rebuild the identical descriptor. Cache it, even though each prompt keeps its own features.
  const targets = new Map();
  for (const prompt of prompts) {
    const promptFamily = familyForPrompt(prompt);
    for (const code of CODES) {
      const family = familyFor(code, promptFamily);
      for (const seed of SEEDS) {
        const key = `${family}|${code}|${seed}`;
        let target = targets.get(key);
        if (!target) {
          target = encodeMaterial(teacherMaterialForSurface(prompt, seed, code, promptFamily));
          targets.set(key, target);
        }
        const sparse = sparseFeatures(materialFeaturesWithVocab(prompt, family, code, seed, vocab));
        examples.push({
          indices: sparse.indices,
          weights: sparse.weights,
          target,
          prompt,
          code,
          seed,
          family,
        });
      }
    }
  }
  return examples;
}

function buildDataset() {
  const vocabWords = materialVocabFromCorpus(PROMPTS);
  const vocab = buildMaterialVocabIndex(vocabWords);
  const { seen, unseen } = promptDisjointCorpus();

  const seenExamples = shuffle(examplesFor(seen, vocab), mulberry32(SEED ^ 0x9e3779b9));
  const heldOutCount = Math.max(1, Math.round(seenExamples.length * VALIDATION_SHARE));
  const unseenExamples = shuffle(examplesFor(unseen, vocab), mulberry32(SEED ^ 0x27d4eb2f));

  return {
    train: seenExamples.slice(heldOutCount),
    heldOut: seenExamples.slice(0, heldOutCount),
    unseen: unseenExamples,
    vocabWords,
    unseenPromptCount: unseen.length,
  };
}

function makeNetwork() {
  const random = mulberry32(SEED ^ 0x51ed270b);
  const normal = () => {
    const u = Math.max(random(), 1e-9);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
  };
  const layer = (rows, columns, scale) => {
    const values = new Float32Array(rows * columns);
    for (let index = 0; index < values.length; index += 1) values[index] = normal() * scale;
    return values;
  };
  const w1 = layer(INPUT, H1, Math.sqrt(2 / INPUT));
  // Text rows start inert: the prompt family is already a structural input, so wording can only
  // add noise. They still receive gradients whenever a word is active, but an unused word can
  // never contribute random activation.
  w1.fill(0, 0, MATERIAL_TEXT_FEATURE_COUNT * H1);
  return {
    // Input-major so a sparse forward pass walks contiguous hidden-unit rows.
    w1,
    b1: new Float32Array(H1),
    w2: layer(H2, H1, Math.sqrt(2 / H1)),
    b2: new Float32Array(H2),
    w3: layer(H3, H2, Math.sqrt(2 / H2)),
    b3: new Float32Array(H3),
    w4: layer(OUTPUT, H3, Math.sqrt(2 / H3)),
    b4: new Float32Array(OUTPUT),
  };
}

function cloneNetwork(network) {
  const copy = {};
  for (const [name, values] of Object.entries(network)) copy[name] = values.slice();
  return copy;
}

function makeScratch() {
  return {
    z1: new Float32Array(H1),
    h1: new Float32Array(H1),
    s1: new Float32Array(H1),
    z2: new Float32Array(H2),
    h2: new Float32Array(H2),
    s2: new Float32Array(H2),
    z3: new Float32Array(H3),
    h3: new Float32Array(H3),
    s3: new Float32Array(H3),
    out: new Float32Array(OUTPUT),
    d4: new Float32Array(OUTPUT),
    carry: new Float32Array(H3),
    d3: new Float32Array(H3),
    d2: new Float32Array(H2),
    d1: new Float32Array(H1),
    dropIndices: new Int32Array(INPUT),
    dropValues: new Float32Array(INPUT),
  };
}

function sigmoid(value) {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function silu(value) {
  return value * sigmoid(value);
}

function siluGradient(sig, value) {
  return sig * (1 + value * (1 - sig));
}

/** Forward pass over the active feature pairs only; the sigmoid is kept for the backward pass. */
function forwardSparse(network, indices, values, count, scratch) {
  const { z1, h1, s1, z2, h2, s2, z3, h3, s3, out } = scratch;
  z1.set(network.b1);
  for (let index = 0; index < count; index += 1) {
    const value = values[index];
    if (value === 0) continue;
    const base = indices[index] * H1;
    for (let row = 0; row < H1; row += 1) z1[row] += network.w1[base + row] * value;
  }
  for (let row = 0; row < H1; row += 1) {
    const value = z1[row];
    const sig = sigmoid(value);
    s1[row] = sig;
    h1[row] = value * sig;
  }
  for (let row = 0; row < H2; row += 1) {
    let sum = network.b2[row];
    const offset = row * H1;
    for (let column = 0; column < H1; column += 1) sum += network.w2[offset + column] * h1[column];
    z2[row] = sum;
    const sig = sigmoid(sum);
    s2[row] = sig;
    h2[row] = sum * sig;
  }
  for (let row = 0; row < H3; row += 1) {
    let sum = network.b3[row];
    const offset = row * H2;
    for (let column = 0; column < H2; column += 1) sum += network.w3[offset + column] * h2[column];
    z3[row] = sum;
    const sig = sigmoid(sum);
    s3[row] = sig;
    h3[row] = sum * sig + h2[row];
  }
  for (let row = 0; row < OUTPUT; row += 1) {
    let sum = network.b4[row];
    const offset = row * H3;
    for (let column = 0; column < H3; column += 1) sum += network.w4[offset + column] * h3[column];
    out[row] = sigmoid(sum);
  }
  return scratch;
}

function zeroGradients(grads) {
  for (const values of Object.values(grads)) values.fill(0);
}

/**
 * One example's gradients, accumulated into `grads`. Huber loss damps the few channels whose
 * teacher values sit far from the rest without flattening the common case.
 */
function accumulateGradients(network, indices, values, count, target, grads, scratch) {
  forwardSparse(network, indices, values, count, scratch);
  const { h1, h2, h3, z1, z2, z3, s1, s2, s3, out, d4, carry, d3, d2, d1 } = scratch;

  for (let row = 0; row < OUTPUT; row += 1) {
    const error = out[row] - target[row];
    const clipped = error > HUBER_DELTA ? HUBER_DELTA : error < -HUBER_DELTA ? -HUBER_DELTA : error;
    const delta = clipped * out[row] * (1 - out[row]) * (2 / OUTPUT) * (LOSS_WEIGHTS[row] ?? 1);
    d4[row] = delta;
    grads.b4[row] += delta;
    const offset = row * H3;
    for (let column = 0; column < H3; column += 1) grads.w4[offset + column] += delta * h3[column];
  }

  for (let row = 0; row < H3; row += 1) {
    let sum = 0;
    for (let outputRow = 0; outputRow < OUTPUT; outputRow += 1) {
      sum += d4[outputRow] * network.w4[outputRow * H3 + row];
    }
    // h3 = silu(z3) + h2, so the skip receives the same upstream gradient as the activation.
    carry[row] = sum;
    d3[row] = sum * siluGradient(s3[row], z3[row]);
    grads.b3[row] += d3[row];
    const offset = row * H2;
    for (let column = 0; column < H2; column += 1) grads.w3[offset + column] += d3[row] * h2[column];
  }

  for (let row = 0; row < H2; row += 1) {
    let sum = carry[row];
    for (let thirdRow = 0; thirdRow < H3; thirdRow += 1) {
      sum += d3[thirdRow] * network.w3[thirdRow * H2 + row];
    }
    d2[row] = sum * siluGradient(s2[row], z2[row]);
    grads.b2[row] += d2[row];
    const offset = row * H1;
    for (let column = 0; column < H1; column += 1) grads.w2[offset + column] += d2[row] * h1[column];
  }

  for (let row = 0; row < H1; row += 1) {
    let sum = 0;
    for (let secondRow = 0; secondRow < H2; secondRow += 1) {
      sum += d2[secondRow] * network.w2[secondRow * H1 + row];
    }
    d1[row] = sum * siluGradient(s1[row], z1[row]);
    grads.b1[row] += d1[row];
  }
  for (let index = 0; index < count; index += 1) {
    const value = values[index];
    if (value === 0) continue;
    const base = indices[index] * H1;
    for (let row = 0; row < H1; row += 1) grads.w1[base + row] += d1[row] * value;
  }
}

const ADAM = { beta1: 0.9, beta2: 0.999, epsilon: 1e-8 };

function makeAdamState(network) {
  const state = {};
  for (const [name, values] of Object.entries(network)) {
    state[name] = { m: new Float32Array(values.length), v: new Float32Array(values.length) };
  }
  return state;
}

function makeGradients(network) {
  const grads = {};
  for (const [name, values] of Object.entries(network)) grads[name] = new Float32Array(values.length);
  return grads;
}

function learningRateAt(step, totalSteps, warmupSteps) {
  if (step <= warmupSteps) return LEARNING_RATE * (step / Math.max(1, warmupSteps));
  const progress = Math.min(1, (step - warmupSteps) / Math.max(1, totalSteps - warmupSteps));
  return LEARNING_RATE * (MIN_LR_FRACTION + (1 - MIN_LR_FRACTION) * 0.5 * (1 + Math.cos(Math.PI * progress)));
}

/** AdamW with global-norm clipping. Biases are not decayed. */
function applyStep(network, adam, grads, batchSize, stepNumber, rate) {
  let normSq = 0;
  for (const gradient of Object.values(grads)) {
    for (let index = 0; index < gradient.length; index += 1) {
      gradient[index] /= batchSize;
      normSq += gradient[index] * gradient[index];
    }
  }
  const norm = Math.sqrt(normSq);
  const clip = norm > CLIP_NORM ? CLIP_NORM / norm : 1;
  const beta1Power = 1 - Math.pow(ADAM.beta1, stepNumber);
  const beta2Power = 1 - Math.pow(ADAM.beta2, stepNumber);

  for (const [name, values] of Object.entries(network)) {
    const gradient = grads[name];
    const state = adam[name];
    const decay = name.startsWith("w") ? WEIGHT_DECAY : 0;
    for (let index = 0; index < values.length; index += 1) {
      const value = gradient[index] * clip;
      state.m[index] = ADAM.beta1 * state.m[index] + (1 - ADAM.beta1) * value;
      state.v[index] = ADAM.beta2 * state.v[index] + (1 - ADAM.beta2) * value * value;
      const mHat = state.m[index] / beta1Power;
      const vHat = state.v[index] / beta2Power;
      values[index] -= rate * (mHat / (Math.sqrt(vHat) + ADAM.epsilon) + decay * values[index]);
    }
  }
}

function updateEma(ema, network, decay) {
  for (const [name, values] of Object.entries(ema)) {
    const source = network[name];
    for (let index = 0; index < values.length; index += 1) {
      values[index] = decay * values[index] + (1 - decay) * source[index];
    }
  }
}

const CHANNELS = {
  plate: 10,
  vein: 11,
  weave: 12,
  grain: 15,
  normalScale: 16,
  relief: 19,
  metalness: 20,
  roughness: 21,
  microNormal: 31,
  edgeWear: 32,
  cavityDirt: 33,
  roughnessVariation: 34,
  detailScale: 35,
};

/** Unweighted MAE plus the weighted objective and the channels that decide visible detail. */
function evaluate(network, examples, scratch) {
  let total = 0;
  let count = 0;
  let weightedTotal = 0;
  let weightSum = 0;
  const channelTotals = {};
  const channelCounts = {};
  for (const name of Object.keys(CHANNELS)) {
    channelTotals[name] = 0;
    channelCounts[name] = 0;
  }
  for (const example of examples) {
    const { out } = forwardSparse(network, example.indices, example.weights, example.indices.length, scratch);
    for (let index = 0; index < OUTPUT; index += 1) {
      const error = Math.abs(out[index] - example.target[index]);
      const weight = LOSS_WEIGHTS[index] ?? 1;
      total += error;
      count += 1;
      weightedTotal += error * weight;
      weightSum += weight;
      const channelName = CHANNEL_BY_INDEX[index];
      if (channelName !== undefined) {
        channelTotals[channelName] += error;
        channelCounts[channelName] += 1;
      }
    }
  }
  const channels = {};
  for (const name of Object.keys(CHANNELS)) {
    channels[name] = channelCounts[name] ? channelTotals[name] / channelCounts[name] : 0;
  }
  return {
    mae: count ? total / count : 1,
    weighted: weightSum ? weightedTotal / weightSum : 1,
    channels,
  };
}

const CHANNEL_BY_INDEX = Object.fromEntries(
  Object.entries(CHANNELS).map(([name, index]) => [index, name]),
);

function meanVector(examples) {
  const mean = new Float32Array(OUTPUT);
  for (const example of examples) {
    for (let index = 0; index < OUTPUT; index += 1) mean[index] += example.target[index];
  }
  for (let index = 0; index < OUTPUT; index += 1) mean[index] /= Math.max(1, examples.length);
  return mean;
}

function evaluateMean(mean, examples) {
  let total = 0;
  let count = 0;
  for (const example of examples) {
    for (let index = 0; index < OUTPUT; index += 1) {
      total += Math.abs(mean[index] - example.target[index]);
      count += 1;
    }
  }
  return { mae: count ? total / count : 1 };
}

function round(value, digits = 5) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

function train(onEpoch, options = {}) {
  const started = Date.now();
  const epochs = Math.max(1, Math.round(Number(options.epochs) || EPOCHS));
  const dataset = buildDataset();
  const { train: training, heldOut, unseen } = dataset;
  const network = makeNetwork();
  const ema = cloneNetwork(network);
  const adam = makeAdamState(network);
  const grads = makeGradients(network);
  const scratch = makeScratch();
  const mean = meanVector(training);
  const baselineHeldOut = evaluateMean(mean, heldOut).mae;
  const baselineUnseen = evaluateMean(mean, unseen).mae;
  // Fixed monitors keep per-epoch model selection cheap; the reported metrics still score every
  // held-out and unseen-prompt example after training finishes.
  const trainMonitor = training.slice(0, MONITOR_SIZE);
  const heldMonitor = heldOut.slice(0, MONITOR_SIZE);
  const unseenMonitor = unseen.slice(0, MONITOR_SIZE);
  // Group training examples by prompt family and wording so each epoch can rotate a subset.
  const promptsByFamily = new Map();
  for (const example of training) {
    const promptFamily = familyForPrompt(example.prompt);
    let prompts = promptsByFamily.get(promptFamily);
    if (!prompts) {
      prompts = new Map();
      promptsByFamily.set(promptFamily, prompts);
    }
    let group = prompts.get(example.prompt);
    if (!group) {
      group = [];
      prompts.set(example.prompt, group);
    }
    group.push(example);
  }
  const rotation = [...promptsByFamily.values()].map((prompts) => [...prompts.values()]);
  let epochSampleEstimate = 0;
  for (const prompts of rotation) {
    const count = Math.min(PROMPTS_PER_FAMILY, prompts.length);
    const total = prompts.reduce((sum, group) => sum + group.length, 0);
    epochSampleEstimate += (count * total) / prompts.length;
  }
  const stepsPerEpoch = Math.ceil(epochSampleEstimate / BATCH);
  const totalSteps = stepsPerEpoch * epochs;
  const warmupSteps = Math.max(1, stepsPerEpoch * WARMUP_EPOCHS);

  let best = { composite: Infinity, network: null, epoch: 0, heldOut: null, unseen: null, train: null };
  let step = 0;
  let epochsRun = 0;
  const random = mulberry32(SEED ^ 0x1b873593);
  const augment = mulberry32(SEED ^ 0x2545f491);

  for (let epoch = 1; epoch <= epochs; epoch += 1) {
    epochsRun = epoch;
    const epochExamples = [];
    for (const prompts of rotation) {
      const count = Math.min(PROMPTS_PER_FAMILY, prompts.length);
      for (let offset = 0; offset < count; offset += 1) {
        const group = prompts[((epoch - 1) * count + offset) % prompts.length];
        for (const example of group) epochExamples.push(example);
      }
    }
    shuffle(epochExamples, random);
    for (let start = 0; start < epochExamples.length; start += BATCH) {
      const batchEnd = Math.min(epochExamples.length, start + BATCH);
      zeroGradients(grads);
      for (let index = start; index < batchEnd; index += 1) {
        const example = epochExamples[index];
        let indices = example.indices;
        let values = example.weights;
        let count = indices.length;
        // Prompt dropout: some examples keep only the structural part/family/seed features.
        // The teacher's finish is determined by those inputs, so this stops the network using
        // prompt-family correlations as a shortcut and is what lets unseen wording land on the
        // right material instead of an interpolation of seen sentences.
        if (augment() < TEXT_DROPOUT) {
          let kept = 0;
          for (let slot = 0; slot < indices.length; slot += 1) {
            if (indices[slot] >= MATERIAL_TEXT_FEATURE_COUNT) {
              scratch.dropIndices[kept] = indices[slot];
              scratch.dropValues[kept] = values[slot];
              kept += 1;
            }
          }
          indices = scratch.dropIndices;
          values = scratch.dropValues;
          count = kept;
        }
        accumulateGradients(network, indices, values, count, example.target, grads, scratch);
      }
      step += 1;
      applyStep(network, adam, grads, batchEnd - start, step, learningRateAt(step, totalSteps, warmupSteps));
      // Warm up the EMA quickly, then let it settle over roughly the last thousand steps.
      const decay = Math.min(EMA_DECAY, (1 + step) / (12 + step));
      updateEma(ema, network, decay);
    }

    const trainScore = evaluate(network, trainMonitor, scratch);
    const heldScore = evaluate(network, heldMonitor, scratch);
    const unseenScore = evaluate(network, unseenMonitor, scratch);
    const emaHeldScore = evaluate(ema, heldMonitor, scratch);
    const emaUnseenScore = evaluate(ema, unseenMonitor, scratch);
    const rawComposite = 0.5 * heldScore.weighted + 0.5 * unseenScore.weighted;
    const emaComposite = 0.5 * emaHeldScore.weighted + 0.5 * emaUnseenScore.weighted;
    const useEma = emaComposite <= rawComposite;
    const composite = useEma ? emaComposite : rawComposite;

    if (composite < best.composite) {
      best = {
        composite,
        network: cloneNetwork(useEma ? ema : network),
        epoch,
        heldOut: useEma ? emaHeldScore : heldScore,
        unseen: useEma ? emaUnseenScore : unseenScore,
        train: trainScore,
        useEma,
      };
    }

    if (epoch === 1 || epoch % 2 === 0 || epoch === epochs) {
      const line = `epoch ${String(epoch).padStart(2, " ")}  train MAE ${trainScore.mae.toFixed(4)}  held-out MAE ${heldScore.mae.toFixed(4)}  unseen-prompt MAE ${unseenScore.mae.toFixed(4)}${useEma ? "  (EMA)" : ""}`;
      console.log(line);
      onEpoch?.({ epoch, epochs, trainMae: trainScore.mae, heldMae: heldScore.mae, unseenMae: unseenScore.mae, line });
    }
    if (epoch >= WARMUP_EPOCHS + PATIENCE && epoch - best.epoch >= PATIENCE) {
      console.log(`early stop at epoch ${epoch}: no validation improvement for ${PATIENCE} epochs`);
      break;
    }
  }

  if (!best.network) throw new Error("The material network did not produce a checkpoint.");
  const finalTrain = evaluate(best.network, training, scratch);
  const finalHeldOut = evaluate(best.network, heldOut, scratch);
  const finalUnseen = evaluate(best.network, unseen, scratch);
  const metrics = {
    trainMae: round(finalTrain.mae),
    heldOutMae: round(finalHeldOut.mae),
    baselineMae: round(baselineHeldOut),
    unseenPromptMae: round(finalUnseen.mae),
    unseenBaselineMae: round(baselineUnseen),
    weightedHeldOutMae: round(finalHeldOut.weighted),
    bestEpoch: best.epoch,
    epochs: epochsRun,
    seconds: round((Date.now() - started) / 1000, 1),
  };
  return {
    network: best.network,
    metrics,
    samples: training.length + heldOut.length + unseen.length,
    heldOut: heldOut.length,
    unseenPromptCount: dataset.unseenPromptCount,
    unseen: unseen.length,
    vocabWords: dataset.vocabWords,
    channels: Object.fromEntries(Object.entries(finalUnseen.channels).map(([name, value]) => [name, round(value)])),
    ema: best.useEma,
  };
}

function packWeights(network) {
  // Training keeps w1 input-major for the sparse pass; the runtime expects hidden-major rows,
  // so transpose only when writing a checkpoint.
  const order = ["b1", "w2", "b2", "w3", "b3", "w4", "b4"];
  const total = H1 * INPUT + order.reduce((sum, name) => sum + network[name].length, 0);
  const values = new Float32Array(total);
  let at = 0;
  for (let input = 0; input < INPUT; input += 1) {
    const base = input * H1;
    for (let row = 0; row < H1; row += 1) values[row * INPUT + input] = network.w1[base + row];
  }
  at += H1 * INPUT;
  for (const name of order) {
    values.set(network[name], at);
    at += network[name].length;
  }
  return Buffer.from(values.buffer).toString("base64");
}

function writeWeights(result) {
  const base64 = packWeights(result.network);
  const model = {
    trained: true,
    version: MATERIAL_MODEL_VERSION,
    architecture: ARCHITECTURE,
    features: INPUT,
    vocabSize: result.vocabWords.length,
    hidden: [H1, H2, H3],
    samples: result.samples,
    heldOut: result.heldOut,
    unseenPrompts: result.unseenPromptCount,
    metrics: result.metrics,
  };
  const output = `/**
 * Generated by scripts/train-material-model.cjs. Do not edit by hand.
 *
 * ${result.samples} labelled materials: ${result.heldOut} in-distribution held out and
 * ${result.unseen} from ${result.unseenPromptCount} prompts the model never trained on.
 * Normalised MAE: train ${result.metrics.trainMae}, held out ${result.metrics.heldOutMae}
 * (baseline ${result.metrics.baselineMae}), unseen prompts ${result.metrics.unseenPromptMae}
 * (baseline ${result.metrics.unseenBaselineMae}).
 */
export const MATERIAL_WEIGHTS_B64 = "${base64}";

export const MATERIAL_VOCAB: readonly string[] = ${JSON.stringify(result.vocabWords)};

export const MATERIAL_MODEL = ${JSON.stringify(model, null, 2)} as const;
`;
  const target = path.join(root, "electron", "materialModelWeights.ts");
  fs.writeFileSync(target, output);
  console.log(`wrote ${target} (${(base64.length / 1024).toFixed(1)} KiB of weights, ${result.vocabWords.length}-word vocabulary)`);
}

/**
 * Train the app's texture model and write a checkpoint the runtime can load directly. The
 * checkpoint lives in the user's profile so in-app training can improve the texture AI without
 * touching the read-only install.
 */
function trainMaterialModel(file, onEpoch, options = {}) {
  const result = train(onEpoch, options);
  const checkpoint = {
    trained: true,
    version: MATERIAL_MODEL_VERSION,
    architecture: ARCHITECTURE,
    features: INPUT,
    hidden: [H1, H2, H3],
    vocab: result.vocabWords,
    samples: result.samples,
    heldOut: result.heldOut,
    unseenPrompts: result.unseenPromptCount,
    metrics: result.metrics,
    trainedAt: new Date().toISOString(),
    weights: packWeights(result.network),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(checkpoint), "utf8");
  return {
    version: checkpoint.version,
    architecture: checkpoint.architecture,
    samples: checkpoint.samples,
    metrics: checkpoint.metrics,
    trainedAt: checkpoint.trainedAt,
    file,
  };
}

if (require.main === module) {
  try {
    const result = train();
    writeWeights(result);
    console.log(JSON.stringify(result.metrics, null, 2));
    console.log("unseen-prompt channels:", JSON.stringify(result.channels));
  } catch (error) {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  }
}

module.exports = {
  MATERIAL_MODEL_VERSION,
  HIDDEN: [H1, H2, H3],
  trainMaterialModel,
};
