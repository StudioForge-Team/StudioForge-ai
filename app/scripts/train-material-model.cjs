/**
 * Train the material network from the app's own material field.
 *
 * The teacher below is the authored, jittered PBR material field. This script samples
 * prompts, plans and seeds, fits the compact network in `electron/materialModel.ts`,
 * evaluates a held-out split and writes `electron/materialModelWeights.ts`.
 *
 * Run with `npm run train:material`. The script is deterministic: the same checkout
 * and seed produce the same weights and metrics.
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const {
  MATERIAL_PARAM_COUNT,
  encodeMaterial,
} = require(path.join(root, "dist-electron", "materialSchema.js"));
const { materialFeatures, MATERIAL_FEATURE_COUNT } = require(path.join(root, "dist-electron", "materialFeatures.js"));
const {
  SURFACE_FAMILY,
  familyForPrompt,
  familyForSurfaceCode,
  teacherMaterialForSurface,
} = require(path.join(root, "dist-electron", "generatedMaterial.js"));

const HIDDEN = 96;
const INPUT = MATERIAL_FEATURE_COUNT;
const OUTPUT = MATERIAL_PARAM_COUNT;
const MATERIAL_MODEL_VERSION = 3;
const EPOCHS = 36;
const BATCH = 64;
const LEARNING_RATE = 0.0025;
const SEED = 20261126;

// The map baker reads every descriptor channel, but a normalized MAE over all 31 treats the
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

// A prompt set, not a material table. The network has to learn the finish from its
// features; the teacher supplies the labels only during this training run.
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
];

const CODES = [0, 1, 2, 3, 4, 5, 6, 7, 11];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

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

function familyFor(code, prompt) {
  return familyForSurfaceCode(code, familyForPrompt(prompt));
}

function buildDataset() {
  const examples = [];
  for (const prompt of PROMPTS) {
    for (const code of CODES) {
      for (const seed of SEEDS) {
        const family = familyFor(code, prompt);
        const target = teacherMaterialForSurface(prompt, seed, code, family);
        examples.push({
          input: materialFeatures(prompt, family, code, seed),
          target: encodeMaterial(target),
          prompt,
          code,
          seed,
          family,
        });
      }
    }
  }
  const random = mulberry32(SEED);
  for (let index = examples.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [examples[index], examples[other]] = [examples[other], examples[index]];
  }
  const heldOutCount = Math.max(1, Math.round(examples.length * 0.15));
  return {
    train: examples.slice(heldOutCount),
    heldOut: examples.slice(0, heldOutCount),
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
  return {
    w1: layer(HIDDEN, INPUT, Math.sqrt(2 / INPUT)),
    b1: new Float32Array(HIDDEN),
    w2: layer(HIDDEN, HIDDEN, Math.sqrt(2 / HIDDEN)),
    b2: new Float32Array(HIDDEN),
    w3: layer(OUTPUT, HIDDEN, Math.sqrt(2 / HIDDEN)),
    b3: new Float32Array(OUTPUT),
  };
}

function sigmoid(value) {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

function forward(network, input) {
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
  return { first, second, output };
}

function gradients(network, input, target) {
  const { first, second, output } = forward(network, input);
  const delta3 = new Float32Array(OUTPUT);
  const gW3 = new Float32Array(OUTPUT * HIDDEN);
  const gB3 = new Float32Array(OUTPUT);
  for (let row = 0; row < OUTPUT; row += 1) {
    const error = (output[row] - target[row]) * output[row] * (1 - output[row])
      * (2 / OUTPUT) * (LOSS_WEIGHTS[row] ?? 1);
    delta3[row] = error;
    gB3[row] = error;
    const offset = row * HIDDEN;
    for (let column = 0; column < HIDDEN; column += 1) gW3[offset + column] = error * second[column];
  }
  const delta2 = new Float32Array(HIDDEN);
  const gW2 = new Float32Array(HIDDEN * HIDDEN);
  const gB2 = new Float32Array(HIDDEN);
  for (let row = 0; row < HIDDEN; row += 1) {
    let sum = 0;
    for (let outputRow = 0; outputRow < OUTPUT; outputRow += 1) {
      sum += delta3[outputRow] * network.w3[outputRow * HIDDEN + row];
    }
    const error = second[row] > 0 ? sum : 0;
    delta2[row] = error;
    gB2[row] = error;
    const offset = row * HIDDEN;
    for (let column = 0; column < HIDDEN; column += 1) gW2[offset + column] = error * second[column];
  }
  const delta1 = new Float32Array(HIDDEN);
  const gW1 = new Float32Array(HIDDEN * INPUT);
  const gB1 = new Float32Array(HIDDEN);
  for (let row = 0; row < HIDDEN; row += 1) {
    let sum = 0;
    for (let secondRow = 0; secondRow < HIDDEN; secondRow += 1) {
      sum += delta2[secondRow] * network.w2[secondRow * HIDDEN + row];
    }
    const error = first[row] > 0 ? sum : 0;
    delta1[row] = error;
    gB1[row] = error;
    const offset = row * INPUT;
    for (let column = 0; column < INPUT; column += 1) gW1[offset + column] = error * input[column];
  }
  return { output, gW1, gB1, gW2, gB2, gW3, gB3 };
}

function mae(network, examples) {
  let total = 0;
  let count = 0;
  for (const example of examples) {
    const { output } = forward(network, example.input);
    for (let index = 0; index < OUTPUT; index += 1) {
      total += Math.abs(output[index] - example.target[index]);
      count += 1;
    }
  }
  return count ? total / count : 1;
}

function meanVector(examples) {
  const mean = new Float32Array(OUTPUT);
  for (const example of examples) {
    for (let index = 0; index < OUTPUT; index += 1) mean[index] += example.target[index];
  }
  for (let index = 0; index < OUTPUT; index += 1) mean[index] /= examples.length;
  return mean;
}

function baselineMae(examples, mean) {
  let total = 0;
  let count = 0;
  for (const example of examples) {
    for (let index = 0; index < OUTPUT; index += 1) {
      total += Math.abs(mean[index] - example.target[index]);
      count += 1;
    }
  }
  return count ? total / count : 1;
}

const ADAM = {
  beta1: 0.9,
  beta2: 0.999,
  epsilon: 1e-8,
};

function makeAdamState(network) {
  const state = {};
  for (const [name, values] of Object.entries(network)) {
    state[name] = {
      m: new Float32Array(values.length),
      v: new Float32Array(values.length),
    };
  }
  return state;
}

function update(network, state, grads, batchSize, step) {
  for (const name of Object.keys(network)) {
    const values = network[name];
    const gradient = grads[name];
    const m = state[name].m;
    const v = state[name].v;
    for (let index = 0; index < values.length; index += 1) {
      const g = gradient[index] / batchSize;
      m[index] = ADAM.beta1 * m[index] + (1 - ADAM.beta1) * g;
      v[index] = ADAM.beta2 * v[index] + (1 - ADAM.beta2) * g * g;
      const mHat = m[index] / (1 - Math.pow(ADAM.beta1, step));
      const vHat = v[index] / (1 - Math.pow(ADAM.beta2, step));
      values[index] -= LEARNING_RATE * mHat / (Math.sqrt(vHat) + ADAM.epsilon);
    }
  }
}

function train(onEpoch) {
  const { train: training, heldOut } = buildDataset();
  const network = makeNetwork();
  const adam = makeAdamState(network);
  const mean = meanVector(training);
  const baseline = baselineMae(heldOut, mean);
  let best = { network: null, heldOut: Infinity, train: Infinity };
  let step = 0;
  const random = mulberry32(SEED ^ 0x9e3779b9);

  for (let epoch = 1; epoch <= EPOCHS; epoch += 1) {
    for (let start = 0; start < training.length; start += BATCH) {
      const batch = training.slice(start, start + BATCH);
      const grads = {
        w1: new Float32Array(network.w1.length),
        b1: new Float32Array(network.b1.length),
        w2: new Float32Array(network.w2.length),
        b2: new Float32Array(network.b2.length),
        w3: new Float32Array(network.w3.length),
        b3: new Float32Array(network.b3.length),
      };
      for (const example of batch) {
        const g = gradients(network, example.input, example.target);
        for (const name of Object.keys(grads)) {
          const target = grads[name];
          const sourceKey = `g${name[0].toUpperCase()}${name.slice(1)}`;
          const source = g[sourceKey];
          for (let index = 0; index < target.length; index += 1) target[index] += source[index];
        }
      }
      step += 1;
      update(network, adam, grads, batch.length, step);
    }
    // A different order each epoch keeps the tiny batch from memorising one sequence.
    for (let index = training.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [training[index], training[other]] = [training[other], training[index]];
    }
    const trainMae = mae(network, training);
    const heldMae = mae(network, heldOut);
    if (heldMae < best.heldOut || (heldMae === best.heldOut && trainMae < best.train)) {
      best = {
        network: cloneNetwork(network),
        heldOut: heldMae,
        train: trainMae,
      };
    }
    if (epoch === 1 || epoch % 4 === 0 || epoch === EPOCHS) {
      const line = `epoch ${String(epoch).padStart(2, " ")}  train MAE ${trainMae.toFixed(4)}  held-out MAE ${heldMae.toFixed(4)}`;
      console.log(line);
      onEpoch?.({ epoch, epochs: EPOCHS, trainMae, heldMae, line });
    }
  }

  if (!best.network) throw new Error("The material network did not produce a checkpoint.");
  return {
    network: best.network,
    metrics: {
      trainMae: Number(best.train.toFixed(5)),
      heldOutMae: Number(best.heldOut.toFixed(5)),
      baselineMae: Number(baseline.toFixed(5)),
    },
    samples: training.length + heldOut.length,
    heldOut: heldOut.length,
  };
}

function cloneNetwork(network) {
  const copy = {};
  for (const [name, values] of Object.entries(network)) copy[name] = values.slice();
  return copy;
}

function writeWeights(network, metrics, samples, heldOut) {
  const order = ["w1", "b1", "w2", "b2", "w3", "b3"];
  const total = order.reduce((sum, name) => sum + network[name].length, 0);
  const values = new Float32Array(total);
  let at = 0;
  for (const name of order) {
    values.set(network[name], at);
    at += network[name].length;
  }
  const base64 = Buffer.from(values.buffer).toString("base64");
  const model = {
    trained: true,
    version: MATERIAL_MODEL_VERSION,
    samples,
    heldOut,
    hidden: HIDDEN,
    metrics,
  };
  const output = `/**
 * Generated by scripts/train-material-model.cjs. Do not edit by hand.
 *
 * ${samples} labelled materials, ${heldOut} held out.
 * Normalised MAE: train ${metrics.trainMae}, held out ${metrics.heldOutMae}, baseline ${metrics.baselineMae}.
 */
export const MATERIAL_WEIGHTS_B64 = "${base64}";

export const MATERIAL_MODEL = ${JSON.stringify(model, null, 2)} as const;
`;
  const target = path.join(root, "electron", "materialModelWeights.ts");
  fs.writeFileSync(target, output);
  console.log(`wrote ${target} (${(base64.length / 1024).toFixed(1)} KiB of weights)`);
}

function packWeights(network) {
  const order = ["w1", "b1", "w2", "b2", "w3", "b3"];
  const total = order.reduce((sum, name) => sum + network[name].length, 0);
  const values = new Float32Array(total);
  let at = 0;
  for (const name of order) {
    values.set(network[name], at);
    at += network[name].length;
  }
  return Buffer.from(values.buffer).toString("base64");
}

/**
 * Train the app's texture model and write a checkpoint the runtime can load directly. This is
 * the same teacher and network as the build script, but the JSON checkpoint lives in the user's
 * profile so in-app training can improve the texture AI without touching the read-only install.
 */
function trainMaterialModel(file, onEpoch) {
  const result = train(onEpoch);
  const checkpoint = {
    trained: true,
    version: MATERIAL_MODEL_VERSION,
    hidden: HIDDEN,
    samples: result.samples,
    heldOut: result.heldOut,
    metrics: result.metrics,
    trainedAt: new Date().toISOString(),
    weights: packWeights(result.network),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(checkpoint), "utf8");
  return {
    version: checkpoint.version,
    hidden: checkpoint.hidden,
    samples: checkpoint.samples,
    metrics: checkpoint.metrics,
    trainedAt: checkpoint.trainedAt,
    file,
  };
}

if (require.main === module) {
  try {
    const result = train();
    writeWeights(result.network, result.metrics, result.samples, result.heldOut);
    console.log(JSON.stringify(result.metrics, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  }
}

module.exports = {
  MATERIAL_MODEL_VERSION,
  HIDDEN,
  trainMaterialModel,
};
