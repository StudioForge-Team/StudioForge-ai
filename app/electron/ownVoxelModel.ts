import { blockOccupancy, meshFromBlocks } from "./blockMesh";
import { CORPUS_COLOURS } from "./corpusColours";
import { headsOf, outputSize } from "./modelFile";
import { planPromptField, type MakerDetail, type MakerResult, type PromptPlan } from "./meshMaker";
import type { StudyApplication } from "./subjectStudy";
import { meshFromField, upsample, type ColourSampler, type Field } from "./surfaceNets";
import { getTextModel } from "./ownTextModelRuntime";
import { SPATIAL_UNET } from "./ownUnetWeights";
import { spatialForward } from "./ownUnetInference";
import { FRAME_CENTRED, canonicalViews, canonicalVolume, frameOf, resampleViews } from "./voxelFrame";
import { reviewAndRepairField } from "./visualReview";

/**
 * StudioForge's own model: text in, a density field out.
 *
 * One shared trunk (word embeddings + hidden layer) feeds two style heads:
 *  - smooth: a 32³ field meshed with surface nets into a continuous surface
 *  - block:  a coarse occupancy grid meshed into merged cubes, the Brick Maker look
 * The trainer weights the smooth head far more heavily; the app picks the head per build.
 */

export type ModelStyle = "smooth" | "block";

export type OwnHead = { style: ModelStyle; grid: number; colourGrid: number };

export type OwnModel = {
  trained?: boolean;
  version?: number;
  /** "attn-residual" adds learned token attention and a residual hidden layer (v4). */
  arch?: string;
  grid: number;
  colourGrid: number;
  hidden: number;
  embed: number;
  /** Exact float count for architectures whose layout is not the MLP formula. */
  weightCount?: number;
  vocab: string[];
  weights: string;
  /** How many hashed sub-word buckets sit at the start of the vocabulary (after <unk>). */
  subwords?: number;
  heads?: OwnHead[];
  /** Optional silhouette encoder trained from the same scenes. */
  image?: { size: number; channels?: number };
  /** Optional 360° colour panorama encoder (RGB, row-major). */
  texture?: { width: number; height: number };
  /** Checkpoints exported with the public-corpus colour prior opt into the new texture palette. */
  texturePrior?: boolean;
  /** v7 spatial models add a prompt-conditioned 4³ volume prior. */
  textVolume?: boolean;
  /** v7 spatial models also add a supervised prompt-to-8³ occupancy residual. */
  textCoarse?: boolean;
  /** v8 spatial models predict frozen image-encoder feature deltas from the prompt. */
  textFeat?: boolean;
  /** Multiplier applied to the prompt-to-coarse residual; older files without it use 0.5. */
  coarseScale?: number;
  meta?: { name?: string; steps?: number; loss?: number; scenes?: number; trainedAt?: string; source?: string; styles?: string; image?: string; texture?: string; valLoss?: number; bestStep?: number; imageIou?: number; textIou?: number; focusPrompt?: string; focusIou?: number; frame?: string; modelRevision?: number };
};

export class ModelNotTrainedError extends Error {
  constructor() {
    super("No trained 3D model is installed yet. Let the trainer run, then import its export in Settings.");
  }
}

let active: OwnModel = SPATIAL_UNET;
// Both the spatial model and the text model stay decoded at once: the app runs them together as
// an ensemble, so a single-entry cache would re-decode 39 MB of weights on every build.
const decodes = new Map<OwnModel, Float32Array>();
let lookup: Map<string, number> = new Map();

function index(): Map<string, number> {
  if (lookup.size !== active.vocab.length) {
    lookup = new Map();
    active.vocab.forEach((word, position) => lookup.set(word, position));
  }
  return lookup;
}

export function setActiveModel(model: OwnModel | null): void {
  active = model ?? getTextModel();
  decodes.clear();
  lookup = new Map();
}

export function getActiveModel(): OwnModel {
  return active;
}

export function isOwnModelTrained(): boolean {
  return active.trained !== false && active.weights.length > 0 && active.vocab.length > 0;
}

/** Which styles the installed model can build. */
export function availableStyles(): ModelStyle[] {
  // Both styles are always offered: without a checkpoint the plan shapes the smooth surface and
  // the block maker still has a field to voxelise.
  if (!isOwnModelTrained()) return ["smooth", "block"];
  return [...new Set(headsOf(active).map((head) => head.style))];
}

export function headFor(style: ModelStyle): OwnHead | null {
  return headsOf(active).find((head) => head.style === style) ?? null;
}

function decoded(model: OwnModel = active): Float32Array {
  const cached = decodes.get(model);
  if (cached) return cached;
  if (model.trained === false || !model.weights) throw new ModelNotTrainedError();
  const binary = Buffer.from(model.weights, "base64");
  const copy = new ArrayBuffer(binary.byteLength - (binary.byteLength % 4));
  new Uint8Array(copy).set(binary.subarray(0, copy.byteLength));
  const data = new Float32Array(copy);
  decodes.set(model, data);
  return data;
}

/** The same style head on another model, or null when that model does not have one. */
function headForModel(model: OwnModel, style: ModelStyle): OwnHead | null {
  return headsOf(model).find((head) => head.style === style) ?? null;
}

/** FNV-1a: the trainer hashes sub-words with exactly this, so both sides agree. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(text, "utf8")) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Character trigrams of an unseen word, hashed into the vocabulary's sub-word buckets. */
export function subwordIds(word: string, buckets: number): number[] {
  if (buckets <= 0) return [];
  const padded = `^${word}$`;
  const ids = new Set<number>();
  for (let i = 0; i + 3 <= padded.length; i += 1) ids.add(1 + (fnv1a(padded.slice(i, i + 3)) % buckets));
  return [...ids];
}

/** Index 0 is <unk>; the trainer reserves it the same way. */
export function tokenise(prompt: string): number[] {
  const map = index();
  const buckets = active.subwords ?? 0;
  const words = prompt.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 2);
  const tokens: number[] = [];
  for (const word of words) {
    if (tokens.length >= 16) break;
    const known = map.get(word);
    if (known !== undefined) {
      tokens.push(known);
      continue;
    }
    // Unseen words are not just <unk>: their trigrams give each one its own vector.
    const pieces = subwordIds(word, buckets);
    if (pieces.length) tokens.push(...pieces.slice(0, Math.max(1, 16 - tokens.length)));
    else tokens.push(0);
  }
  if (!tokens.length) tokens.push(0);
  return tokens.slice(0, 16);
}

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value));

/**
 * Forward pass: word embeddings -> learned token attention -> hidden -> residual block
 * -> image residual -> selected style head. The attention/residual layers only exist in v4
 * models; older files keep their exact original layout and behaviour.
 */
function forward(prompt: string, head: OwnHead, silhouette?: ArrayLike<number>, textureInput?: ArrayLike<number>, applyCoarse?: boolean): Float32Array {
  if (active.arch === "spatial-unet") {
    return ensembleField(spatialForward(active, tokenise(prompt), silhouette, applyCoarse), prompt, head, silhouette, textureInput);
  }
  return textModelForward(active, prompt, head, silhouette, textureInput);
}

/**
 * Share of the text model in the ensemble; the spatial U-Net supplies the rest. The U-Net keeps
 * improving while the bundled text model is fixed, so a large text share becomes a drag. On the
 * current held-out split the text model at 10% scored 0.7616 against 0.7578 at 40% and 0.7614
 * for the U-Net alone.
 */
const ENSEMBLE_WEIGHT = 0.1;

/**
 * Averages the spatial U-Net with the installed text model, cell by cell.
 *
 * The two models fail differently. The U-Net follows the reference silhouette but loses thin
 * parts through its 4³ bottleneck; the text model keeps a subject's canonical layout but only
 * weakly places it. Blending their probabilities measured 0.7515 held-out occupancy IoU on 393
 * unseen scenes with the bundled text model, against 0.6948 for that text model alone and 0.7412
 * for the U-Net alone (trainer/eval_models.py). A later U-Net continuation reached 0.7614 on the
 * validation slices, so the text share is kept small. The blend is done in probability space and
 * returned as logits, which is what every caller below expects.
 */
function ensembleField(spatial: Float32Array, prompt: string, head: OwnHead, silhouette?: ArrayLike<number>, textureInput?: ArrayLike<number>): Float32Array {
  // The bundled text model predicts in the library's own frame (each object anchored at a corner
  // of its grid). A checkpoint that records `frame: "centred"` outputs a centred volume, so
  // averaging the two frames would leave a ghost of the shape in the old corner. The text share
  // is worth about 0.0002 held-out IoU, so a canonical model simply runs on its own.
  if (active.meta?.frame === "centred") return spatial;
  const text = getTextModel();
  const partner = headForModel(text, head.style);
  // Without a reference view the U-Net is reading text alone (0.22 held-out text IoU) and the
  // text model is better on its own, so nothing is averaged in.
  if (!partner || !silhouette || silhouette.length < 32 * 32) return spatial;
  if (partner.grid !== head.grid || partner.colourGrid !== head.colourGrid) return spatial;
  const blended = textModelForward(text, prompt, partner, silhouette, textureInput);
  if (blended.length !== spatial.length) return spatial;
  const out = new Float32Array(spatial.length);
  for (let i = 0; i < out.length; i += 1) {
    const probability = Math.min(1 - 1e-6, Math.max(1e-6,
      sigmoid(spatial[i]) * (1 - ENSEMBLE_WEIGHT) + sigmoid(blended[i]) * ENSEMBLE_WEIGHT));
    out[i] = Math.log(probability / (1 - probability));
  }
  return out;
}

function textModelForward(model: OwnModel, prompt: string, head: OwnHead, silhouette?: ArrayLike<number>, textureInput?: ArrayLike<number>): Float32Array {
  // This body predates the ensemble and reads the installed model throughout; name the model it
  // was given `active` so the layout below stays readable against the file format.
  const active = model;
  const all = decoded(model);
  const { hidden, embed, vocab } = model;
  const heads = headsOf(model);
  const output = outputSize(head);
  const attentionResidual = active.arch === "attn-residual";

  let cursor = 0;
  const embedding = cursor;
  cursor += vocab.length * embed;
  const attention = cursor;
  if (attentionResidual) cursor += embed + 1; // attention weight + bias
  const w1 = cursor;
  cursor += embed * hidden + hidden;
  const fc2 = cursor;
  if (attentionResidual) cursor += hidden * hidden + hidden;
  const headOffsets = new Map<ModelStyle, { w: number; b: number }>();
  for (const candidate of heads) {
    const size = outputSize(candidate);
    const w = cursor;
    cursor += hidden * size + size;
    headOffsets.set(candidate.style, { w, b: w + hidden * size });
  }
  const imageStart = cursor;
  const imageChannels = active.image?.channels ?? 1;
  const imageCells = active.image ? active.image.size ** 2 * imageChannels : 0;
  const textureStart = imageStart + (active.image ? imageCells * hidden + hidden : 0);

  const tokens = tokenise(prompt);
  const pooled = new Float32Array(embed);
  if (attentionResidual) {
    const valid = tokens.filter((token) => token > 0);
    if (valid.length) {
      const scores = valid.map((token) => {
        let score = all[attention + embed]; // bias sits after the attention weight
        for (let i = 0; i < embed; i += 1) score += all[embedding + token * embed + i] * all[attention + i];
        return score;
      });
      const top = Math.max(...scores);
      let total = 0;
      const weights = scores.map((score) => {
        const weight = Math.exp(score - top);
        total += weight;
        return weight;
      });
      for (let token = 0; token < valid.length; token += 1) {
        const weight = weights[token] / total;
        const base = embedding + valid[token] * embed;
        for (let i = 0; i < embed; i += 1) pooled[i] += all[base + i] * weight;
      }
    }
  } else {
    for (const token of tokens) {
      const base = embedding + token * embed;
      for (let i = 0; i < embed; i += 1) pooled[i] += all[base + i];
    }
    for (let i = 0; i < embed; i += 1) pooled[i] /= tokens.length;
  }

  const units = new Float32Array(hidden);
  for (let unit = 0; unit < hidden; unit += 1) {
    let sum = all[w1 + embed * hidden + unit]; // b1 sits after W1
    const row = w1 + unit * embed;
    for (let i = 0; i < embed; i += 1) sum += pooled[i] * all[row + i];
    units[unit] = sum > 0 ? sum : 0;
  }
  if (attentionResidual) {
    const residual = new Float32Array(hidden);
    const bias = fc2 + hidden * hidden;
    for (let unit = 0; unit < hidden; unit += 1) {
      let sum = all[bias + unit];
      const row = fc2 + unit * hidden;
      for (let i = 0; i < hidden; i += 1) sum += units[i] * all[row + i];
      residual[unit] = sum > 0 ? sum : 0;
    }
    for (let unit = 0; unit < hidden; unit += 1) units[unit] += residual[unit];
  }
  // The image branch is appended after every text weight, so an older model without it loads
  // unchanged. It adds a silhouette-derived residual to the text units.
  const image = active.image;
  if (image && silhouette && image.size > 0 && silhouette.length === imageCells) {
    const cells = imageCells;
    const bias = imageStart + hidden * cells;
    for (let unit = 0; unit < hidden; unit += 1) {
      let sum = all[bias + unit];
      const row = imageStart + unit * cells;
      for (let i = 0; i < cells; i += 1) sum += silhouette[i] * all[row + i];
      units[unit] += sum;
    }
  }
  // 360° colour is appended after the silhouette branch, so a v4 model keeps its exact layout.
  // It carries material and colour all around the subject; absent input means the branch is
  // skipped entirely, including its bias, exactly like the image branch.
  const texture = active.texture;
  if (texture && textureInput && texture.width > 0 && texture.height > 0
    && textureInput.length === texture.width * texture.height * 3) {
    const cells = texture.width * texture.height * 3;
    const bias = textureStart + hidden * cells;
    for (let unit = 0; unit < hidden; unit += 1) {
      let sum = all[bias + unit];
      const row = textureStart + unit * cells;
      for (let i = 0; i < cells; i += 1) sum += textureInput[i] * all[row + i];
      units[unit] += sum;
    }
  }
  const target = headOffsets.get(head.style);
  if (!target) throw new Error(`This model has no ${head.style} head.`);
  const out = new Float32Array(output);
  for (let unit = 0; unit < output; unit += 1) {
    let sum = all[target.b + unit];
    const row = target.w + unit * hidden;
    for (let i = 0; i < hidden; i += 1) sum += units[i] * all[row + i];
    out[unit] = sum;
  }
  return out;
}

/** Box blur: raw logits are noisy at the threshold, which tears holes in the surface. */
export function smoothField(field: Field, rounds: number): Field {
  const size = field.size;
  let values = field.values;
  for (let round = 0; round < rounds; round += 1) {
    const next = new Float32Array(values.length);
    for (let z = 0; z < size; z += 1) {
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          let sum = 0, count = 0;
          for (let dz = -1; dz <= 1; dz += 1) {
            for (let dy = -1; dy <= 1; dy += 1) {
              for (let dx = -1; dx <= 1; dx += 1) {
                const nx = x + dx, ny = y + dy, nz = z + dz;
                if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
                sum += values[nx + ny * size + nz * size * size];
                count += 1;
              }
            }
          }
          next[x + y * size + z * size * size] = sum / count;
        }
      }
    }
    values = next;
  }
  return { size, values };
}

/**
 * Some prompts come back under the fixed 0.5 threshold and mesh to nothing at all. When that
 * happens, promote the model's densest connected cluster to a surface, keeping its shape.
 * Scattered specks are left alone: growing them into a blob is how every quiet prompt used to
 * come out as the same lump. No fallback shape: it is still this model's own field.
 */
export function ensureSurface(field: Field, targetFraction = 0.1): Field {
  let filled = 0;
  for (const value of field.values) if (value > 0.5) filled += 1;
  const minimum = Math.max(64, Math.floor(field.values.length * 0.01));
  if (filled >= minimum) return field;

  // Quiet prompts are mostly exact zeros, so the percentile over all cells can be zero while real
  // signal exists. Take the top slice of the cells that actually respond.
  const positive: number[] = [];
  for (const value of field.values) if (value > 0.001) positive.push(value);
  if (positive.length < 32) return field;
  positive.sort((a, b) => a - b);
  const cut = positive[Math.min(positive.length - 1, Math.floor(positive.length * (1 - targetFraction)))];
  // No signal at all: nothing can be recovered from a flat field.
  if (!(cut > 0.001)) return field;

  const size = field.size;
  const mask = new Uint8Array(field.values.length);
  for (let i = 0; i < mask.length; i += 1) mask[i] = field.values[i] >= cut ? 1 : 0;
  const at = (x: number, y: number, z: number): number => x + y * size + z * size * size;

  // Only the largest connected cluster is a shape; the rest is threshold noise.
  const seen = new Uint8Array(mask.length);
  let best: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    const cluster: number[] = [];
    seen[start] = 1;
    stack.length = 0;
    stack.push(start);
    while (stack.length) {
      const index = stack.pop()!;
      cluster.push(index);
      const x = index % size;
      const y = Math.floor(index / size) % size;
      const z = Math.floor(index / (size * size));
      const visit = (nx: number, ny: number, nz: number) => {
        if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) return;
        const next = at(nx, ny, nz);
        if (!mask[next] || seen[next]) return;
        seen[next] = 1;
        stack.push(next);
      };
      visit(x + 1, y, z); visit(x - 1, y, z);
      visit(x, y + 1, z); visit(x, y - 1, z);
      visit(x, y, z + 1); visit(x, y, z - 1);
    }
    if (cluster.length > best.length) best = cluster;
  }
  // A cluster too small to carry a silhouette is not worth manufacturing a shape around.
  if (best.length < Math.max(32, Math.floor(field.values.length * 0.002))) return field;

  const keep = new Uint8Array(mask.length);
  for (const index of best) keep[index] = 1;
  // One dilation round closes pinholes in the cluster without inflating its silhouette.
  const grown = keep.slice();
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (keep[at(x, y, z)]) continue;
        if ((x > 0 && keep[at(x - 1, y, z)]) || (x < size - 1 && keep[at(x + 1, y, z)])
          || (y > 0 && keep[at(x, y - 1, z)]) || (y < size - 1 && keep[at(x, y + 1, z)])
          || (z > 0 && keep[at(x, y, z - 1)]) || (z < size - 1 && keep[at(x, y, z + 1)])) grown[at(x, y, z)] = 1;
      }
    }
  }
  const values = new Float32Array(field.values.length);
  for (let i = 0; i < values.length; i += 1) {
    values[i] = grown[i] ? 0.85 : Math.min(0.45, field.values[i]);
  }
  return { size, values };
}

/**
 * Turns the raw prediction into an object rather than a soft lump:
 *  - mirror across X (the corpus and its augmentation are symmetric, so an asymmetric blob is noise),
 *  - push probabilities away from 0.5 so the surface is crisp at the threshold,
 *  - keep only the largest connected piece, so stray specks do not become floating shards.
 */
/**
 * A one-cell closing pass: grow every solid cell into empty neighbours, then take that growth
 * back. Two parts that meet at exactly the same coordinate survive the plan's maths but can leave
 * an empty cell row between them once sampled, which is why a lighthouse's four shaft tiers and a
 * noob's head arrived as a pile of separate shells. The closing bridges those hairline seams and
 * leaves flat surfaces where they were.
 */
export function closeField(field: Field, passes = 1): Field {
  const { size } = field;
  const neighbours: Array<[number, number, number]> = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const step = (source: Float32Array<ArrayBuffer>, grow: boolean): Float32Array<ArrayBuffer> => {
    const next = new Float32Array(source.length);
    next.set(source);
    for (let z = 0; z < size; z += 1) {
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const index = x + y * size + z * size * size;
          if (grow ? source[index] >= 0.5 : source[index] < 0.5) continue;
          for (const [dx, dy, dz] of neighbours) {
            const nx = x + dx, ny = y + dy, nz = z + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
            const at = nx + ny * size + nz * size * size;
            if (grow ? source[at] >= 0.5 : source[at] < 0.5) {
              next[index] = grow ? Math.max(source[index], 0.52) : Math.min(source[index], 0.48);
              break;
            }
          }
        }
      }
    }
    return next;
  };
  let values: Float32Array<ArrayBuffer> = new Float32Array(field.values);
  for (let pass = 0; pass < passes; pass += 1) {
    values = step(values, true);
    values = step(values, false);
  }
  return { size, values };
}

export function cleanField(field: Field): Field {
  const { size } = field;
  const values = new Float32Array(field.values);
  const at = (x: number, y: number, z: number): number => x + y * size + z * size * size;

  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size >> 1; x += 1) {
        const left = at(x, y, z);
        const right = at(size - 1 - x, y, z);
        const mean = (values[left] + values[right]) / 2;
        values[left] = mean;
        values[right] = mean;
      }
    }
  }

  for (let i = 0; i < values.length; i += 1) {
    values[i] = Math.min(1, Math.max(0, 0.5 + (values[i] - 0.5) * 1.9));
  }

  const filled = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i += 1) filled[i] = values[i] > 0.5 ? 1 : 0;
  const seen = new Uint8Array(values.length);
  let best: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < filled.length; start += 1) {
    if (!filled[start] || seen[start]) continue;
    const component: number[] = [];
    seen[start] = 1;
    stack.length = 0;
    stack.push(start);
    while (stack.length) {
      const index = stack.pop()!;
      component.push(index);
      const x = index % size;
      const y = Math.floor(index / size) % size;
      const z = Math.floor(index / (size * size));
      const visit = (nx: number, ny: number, nz: number) => {
        if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) return;
        const next = at(nx, ny, nz);
        if (!filled[next] || seen[next]) return;
        seen[next] = 1;
        stack.push(next);
      };
      visit(x + 1, y, z);
      visit(x - 1, y, z);
      visit(x, y + 1, z);
      visit(x, y - 1, z);
      visit(x, y, z + 1);
      visit(x, y, z - 1);
    }
    if (component.length > best.length) best = component;
  }
  if (best.length) {
    const keep = new Uint8Array(values.length);
    for (const index of best) keep[index] = 1;
    for (let i = 0; i < values.length; i += 1) if (!keep[i]) values[i] = Math.min(values[i], 0.499);
  }
  return { size, values };
}

export function fieldFromPrompt(prompt: string, style: ModelStyle = "smooth"): Field {
  const head = headFor(style);
  if (!head) throw new Error(`This model has no ${style} head. Retrain or import one that does.`);
  const out = forward(prompt, head);
  const occ = head.grid ** 3;
  const values = new Float32Array(occ);
  for (let i = 0; i < occ; i += 1) values[i] = sigmoid(out[i]);
  return { size: head.grid, values };
}

/** Colours are predicted on a coarser grid and sampled trilinearly onto the surface. */
const PROMPT_COLOURS: Record<string, [number, number, number]> = {
  red: [200, 45, 45], orange: [230, 130, 40], yellow: [235, 210, 70], green: [70, 165, 80],
  teal: [55, 160, 165], blue: [55, 95, 200], purple: [130, 75, 185], pink: [225, 130, 175],
  white: [235, 235, 235], grey: [145, 145, 150], gray: [145, 145, 150], black: [45, 45, 50],
  brown: [125, 85, 55], gold: [220, 175, 60], golden: [220, 175, 60], silver: [195, 200, 210],
};

/** The colour head averages to neutral beige, so a named colour in the prompt sets the hue. */
function promptTint(prompt: string): [number, number, number] | null {
  const words = prompt.toLowerCase().split(/[^a-z]+/);
  for (const word of words) {
    const colour = PROMPT_COLOURS[word];
    if (colour) return colour;
  }
  return null;
}

/** Words that describe the request rather than the material being requested. */
const CORPUS_TINT_STOP = new Set([
  "the", "and", "with", "for", "from", "that", "this", "into", "over", "under", "its", "their",
  "model", "style", "styled", "low", "poly", "realistic", "cartoon", "anime", "chibi", "toy",
  "small", "large", "tall", "wide", "thin", "detailed", "simple", "single", "complete", "front",
]);

/**
 * A colour prior read from the public training captions.
 *
 * The trained colour head is a spatial predictor: it knows where a surface is, but its palette
 * averages toward the ABO corpus mean. This lookup adds the corpus's own measured colour for the
 * words the user actually typed (piano, barrel, wooden, metal…). It is a weighted average of the
 * occupied albedo of every public scene whose caption contains the word, so it is evidence rather
 * than a hand-written material table. Explicit colour words and an uploaded/reference image still
 * take precedence.
 */
function corpusTint(prompt: string): [number, number, number] | null {
  const words = prompt.toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3 && !CORPUS_TINT_STOP.has(word));
  let red = 0, green = 0, blue = 0, total = 0;
  for (const word of words) {
    const prior = CORPUS_COLOURS[word];
    if (!prior) continue;
    // A word seen in a handful of scenes is useful evidence but must not outweigh a common
    // material word. The square root keeps the corpus's long tail present without letting one
    // unusual object dominate a two-word prompt.
    const weight = Math.min(1.2, Math.sqrt(prior[3] / 20));
    red += prior[0] * weight;
    green += prior[1] * weight;
    blue += prior[2] * weight;
    total += weight;
  }
  if (total <= 0) return null;
  return [red / total, green / total, blue / total];
}

function colourSampler(
  out: Float32Array,
  head: OwnHead,
  tint: [number, number, number] | null = null,
  tintStrength = 0.65,
): ColourSampler {
  const grid = head.grid;
  const colourGrid = head.colourGrid;
  const base = grid ** 3;
  const cells = colourGrid ** 3;
  // Auto-exposure: the colour head is trained on dark point-cloud albedo, so raw predictions land
  // near black and every model reads as grey. The gain must be shared by all three channels and
  // based on luminance: per-channel gains amplified each channel independently, so a cell that was
  // barely redder than its neighbour was pushed to saturated red while the next went cyan, which
  // is what painted models with rainbow speckle. One shared gain keeps the learned hue intact.
  const lum: number[] = [];
  let meanR = 0, meanG = 0, meanB = 0, occupied = 0;
  for (let cell = 0; cell < cells; cell += 1) {
    if (sigmoid(out[cell]) <= 0.5) continue;
    const r = sigmoid(out[base + cell * 3]);
    const g = sigmoid(out[base + cell * 3 + 1]);
    const b = sigmoid(out[base + cell * 3 + 2]);
    lum.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
    meanR += r; meanG += g; meanB += b; occupied += 1;
  }
  lum.sort((a, b) => a - b);
  const p90 = lum.length ? lum[Math.floor(lum.length * 0.9)] : 0.2;
  // Capped at 6: beyond that a near-uniform head is amplified into flat, oversaturated blocks.
  const sharedGain = Math.min(6, Math.max(1, 0.85 / Math.max(0.02, p90)));
  const meanHue: [number, number, number] = occupied
    ? [(meanR / occupied) * 255, (meanG / occupied) * 255, (meanB / occupied) * 255]
    : [188, 190, 188];
  const gain = (_offset: number): number => sharedGain;
  return (x: number, y: number, z: number): [number, number, number] => {
    const fx = Math.min(colourGrid - 1, Math.max(0, x * colourGrid - 0.5));
    const fy = Math.min(colourGrid - 1, Math.max(0, y * colourGrid - 0.5));
    const fz = Math.min(colourGrid - 1, Math.max(0, z * colourGrid - 0.5));
    const x0 = Math.floor(fx), x1 = Math.min(colourGrid - 1, x0 + 1);
    const y0 = Math.floor(fy), y1 = Math.min(colourGrid - 1, y0 + 1);
    const z0 = Math.floor(fz), z1 = Math.min(colourGrid - 1, z0 + 1);
    const tx = fx - x0, ty = fy - y0, tz = fz - z0;
    const channel = (offset: number): number => {
      const at = (ix: number, iy: number, iz: number): number =>
        sigmoid(out[base + (ix + iy * colourGrid + iz * colourGrid * colourGrid) * 3 + offset]) * 255;
      const c00 = at(x0, y0, z0) * (1 - tx) + at(x1, y0, z0) * tx;
      const c10 = at(x0, y1, z0) * (1 - tx) + at(x1, y1, z0) * tx;
      const c01 = at(x0, y0, z1) * (1 - tx) + at(x1, y0, z1) * tx;
      const c11 = at(x0, y1, z1) * (1 - tx) + at(x1, y1, z1) * tx;
      return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
    };
          // Pull each cell toward the surface's mean colour so the head's per-cell noise reads as
      // material variation instead of confetti, while the exposed brightness still comes through.
      // 0.55 (was 0.35) because the leftover cell-to-cell flicker showed up as dark flecks on
      // otherwise smooth stone; the mean keeps the hue, the clamp keeps cells from dropping to
      // near-black pits when the head predicts a very dark cell inside a lit area.
      const mix = 0.55;
      const floor = 0.55;
      const meanExposed: [number, number, number] = [
        meanHue[0] * sharedGain, meanHue[1] * sharedGain, meanHue[2] * sharedGain,
      ];
      const shaded: [number, number, number] = [0, 1, 2].map((c) => {
        const blended = channel(c) * gain(c) * (1 - mix) + meanExposed[c] * mix;
        return Math.min(255, Math.max(meanExposed[c] * floor, blended));
      }) as [number, number, number];
      if (!tint) return shaded;
      // Keep the model's light/dark structure, move the hue most of the way to the named colour.
      const shade = (shaded[0] + shaded[1] + shaded[2]) / (3 * 255);
      const strength = Math.min(0.85, Math.max(0.0, tintStrength));
      return [
        Math.min(255, shaded[0] * (1 - strength) + tint[0] * strength * (0.55 + shade * 0.9)),
        Math.min(255, shaded[1] * (1 - strength) + tint[1] * strength * (0.55 + shade * 0.9)),
        Math.min(255, shaded[2] * (1 - strength) + tint[2] * strength * (0.55 + shade * 0.9)),
      ];
  };
}

/**
 * Lets the planned parts define the silhouette while the model's field still decides the surface.
 * The trained field alone averages over the corpus and turns every prompt into a ball; a subject
 * the family table recognises gets its real proportions instead.
 */
/**
 * A multi-step fallback for subjects the prompt planner does not recognise.
 *
 * A front silhouette alone has no depth. The old path intersected it with the trained field,
 * which often left a flat relief. This builds a rounded volume instead: a distance transform
 * across the reference silhouette supplies a local thickness, each row gets a rounded profile,
 * and a relaxation pass removes the voxel stair-step. The result is still a real volume, not a
 * textured card, and the AI's full-colour front atlas can then cover it at full UV resolution.
 */
export function silhouetteDepthField(
  reference: ArrayLike<number>,
  referenceSize: number,
  target: number,
  /** Optional 0..1 relative-inverse-depth map in the same crop as the silhouette. */
  relief?: ArrayLike<number>,
): Field | null {
  const side = Math.max(8, Math.floor(referenceSize));
  const grid = Math.max(24, Math.floor(target));
  if (reference.length < side * side) return null;
  const reliefMask = relief && relief.length >= side * side ? relief : null;
  const mask = new Uint8Array(side * side);
  let minRow = side, maxRow = -1, minColumn = side, maxColumn = -1;
  for (let row = 0; row < side; row += 1) {
    for (let column = 0; column < side; column += 1) {
      if (reference[row * side + column] < 0.5) continue;
      mask[row * side + column] = 1;
      minRow = Math.min(minRow, row);
      maxRow = Math.max(maxRow, row);
      minColumn = Math.min(minColumn, column);
      maxColumn = Math.max(maxColumn, column);
    }
  }
  if (maxRow < minRow || maxColumn < minColumn) return null;

  // One reference is one subject. A matte that leaves a handle plus a few detached panel specks
  // must not be extruded as several floating shells, so keep the largest 4-connected region and
  // reject a frame that is mostly disconnected fragments. The old code accepted the fragments and
  // turned them into the floating shards a "door" build showed.
  const seenMask = new Uint8Array(mask.length);
  const queueMask: number[] = [];
  let maskCount = 0;
  let bestCount = 0;
  let bestPixels: number[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start]) continue;
    maskCount += 1;
    if (seenMask[start]) continue;
    const pixels: number[] = [];
    seenMask[start] = 1;
    queueMask.length = 0;
    queueMask.push(start);
    for (let head = 0; head < queueMask.length; head += 1) {
      const index = queueMask[head];
      pixels.push(index);
      const x = index % side;
      const y = (index - x) / side;
      const visit = (nx: number, ny: number) => {
        if (nx < 0 || ny < 0 || nx >= side || ny >= side) return;
        const next = ny * side + nx;
        if (!mask[next] || seenMask[next]) return;
        seenMask[next] = 1;
        queueMask.push(next);
      };
      visit(x + 1, y); visit(x - 1, y); visit(x, y + 1); visit(x, y - 1);
    }
    if (pixels.length > bestCount) { bestCount = pixels.length; bestPixels = pixels; }
  }
  if (maskCount === 0 || bestCount / maskCount < 0.55) return null;
  if (bestCount < side * side * 0.005) return null;
  if (bestCount !== maskCount) {
    mask.fill(0);
    for (const index of bestPixels) mask[index] = 1;
    minRow = side; maxRow = -1; minColumn = side; maxColumn = -1;
    for (const index of bestPixels) {
      const x = index % side;
      const y = (index - x) / side;
      minRow = Math.min(minRow, y); maxRow = Math.max(maxRow, y);
      minColumn = Math.min(minColumn, x); maxColumn = Math.max(maxColumn, x);
    }
  }

  // Distance from each foreground pixel to the nearest empty pixel. This is the thickness
  // budget: a thin blade stays thin, while a head or torso can round out.
  const distance = new Float32Array(mask.length);
  const queue: number[] = [];
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index]) distance[index] = Infinity;
    else queue.push(index);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const row = Math.floor(index / side);
    const column = index % side;
    const nextDistance = distance[index] + 1;
    const visit = (r: number, c: number) => {
      if (r < 0 || c < 0 || r >= side || c >= side) return;
      const next = r * side + c;
      if (!mask[next] || distance[next] <= nextDistance) return;
      distance[next] = nextDistance;
      queue.push(next);
    };
    visit(row + 1, column); visit(row - 1, column);
    visit(row, column + 1); visit(row, column - 1);
  }

  const rowMax = new Float32Array(side);
  const rowWidth = new Float32Array(side);
  for (let row = minRow; row <= maxRow; row += 1) {
    for (let column = minColumn; column <= maxColumn; column += 1) {
      const index = row * side + column;
      if (!mask[index]) continue;
      rowMax[row] = Math.max(rowMax[row], distance[index]);
      rowWidth[row] += 1;
    }
  }
  const spanColumns = Math.max(1, maxColumn - minColumn + 1);
  const values = new Float32Array(grid ** 3);
  const centre = grid / 2;
  const scale = side / grid;
  let filled = 0;
  for (let y = 0; y < grid; y += 1) {
    // Preserve the reference frame's aspect ratio. Stretching the subject's bounding box to
    // fill the cube turned a short, wide object into a full-height slab.
    const row = Math.max(0, Math.min(side - 1, Math.floor(y * scale)));
    const rowHalfWidth = Math.max(1, rowWidth[row] / 2);
    const maxDistance = Math.max(0.5, rowMax[row]);
    for (let x = 0; x < grid; x += 1) {
      const column = Math.max(0, Math.min(side - 1, Math.floor(x * scale)));
      const index = row * side + column;
      if (!mask[index]) continue;
      const thicknessRatio = Math.max(0, Math.min(1, distance[index] / maxDistance));
      // A row's own width decides its maximum depth. The square root gives a rounded cross
      // section instead of a flat extrusion, and the centre slice is always solid.
      const widthFraction = rowHalfWidth / spanColumns;
      const halfDepth = Math.max(0.8, Math.min(grid * 0.24, grid * 0.9 * widthFraction) * Math.sqrt(thicknessRatio));
      // Monocular depth moves the front surface only. A nose or brow then sits proud of the
      // cheeks while the back of the head stays put; moving the whole cross-section would make
      // the subject lean. Without a map the two radii are equal and this is the previous field.
      const near = reliefMask ? Math.max(0, Math.min(1, Number(reliefMask[index]) || 0.5)) : 0.5;
      const backHalf = halfDepth;
      const frontHalf = Math.max(0.8, halfDepth * (1 + (near - 0.5) * 0.8));
      const low = Math.max(0, Math.floor(centre - backHalf));
      const high = Math.min(grid - 1, Math.ceil(centre + frontHalf));
      for (let z = low; z <= high; z += 1) {
        const edge = z + 0.5 < centre
          ? (centre - (z + 0.5)) / Math.max(0.8, backHalf)
          : ((z + 0.5) - centre) / Math.max(0.8, frontHalf);
        if (edge > 1) continue;
        const at = x + y * grid + z * grid * grid;
        values[at] = 0.5 + 0.4 * Math.sqrt(Math.max(0, 1 - edge * edge));
        filled += 1;
      }
    }
  }
  // 0.5% of the volume, not 1% of one face. The face-sized test let a 2,700-voxel fragment pass
  // at 72³ and become the entire model; a real subject fills far more than this.
  if (filled < Math.max(64, grid ** 3 * 0.005)) return null;
  // Two rounds remove the stair-step of the low-resolution mask; one left visible bands in the
  // finished surface when the reference was a smooth object such as a plush or a figurine.
  return smoothField({ size: grid, values }, 2);
}

/**
 * The planned parts already carry deliberate materials. Sample that colour field instead of the
 * text-only colour head, which predicts high-frequency hues and turns a red dragon's wings into
 * rainbow noise. Surface vertices sit on the boundary, so look a little further than the exact
 * cell to find the owning part.
 */
/**
 * The surface code of the part under a point, using the same grid lookup as the colour sampler.
 * Returns 0 ("plain") outside the plan so a vertex in a gap falls back to the model's own
 * material instead of picking up a neighbour's.
 */
export function planMaterialSampler(plan: PromptPlan): ((x: number, y: number, z: number) => number) | null {
  const materials = plan.materials;
  const size = plan.size;
  if (!materials || materials.length !== size ** 3) return null;
  const at = (x: number, y: number, z: number): number => x + y * size + z * size * size;
  return (x: number, y: number, z: number): number => {
    const gx = Math.max(0, Math.min(size - 1, Math.round(x * size - 0.5)));
    const gy = Math.max(0, Math.min(size - 1, Math.round(y * size - 0.5)));
    const gz = Math.max(0, Math.min(size - 1, Math.round(z * size - 0.5)));
    for (let radius = 0; radius <= 2; radius += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== radius) continue;
            const nx = gx + dx, ny = gy + dy, nz = gz + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
            const index = at(nx, ny, nz);
            if (plan.values[index] > 0.5) return materials[index];
          }
        }
      }
    }
    return 0;
  };
}

/**
 * Whether the plan cell under a point belongs to a part whose surface the prompt explicitly
 * named. Surface vertices can sit just outside the plan, so this uses the same two-cell reach as
 * the material sampler. Returns null for plans that do not carry an authored mask.
 */
export function planAuthoredSampler(plan: PromptPlan): ((x: number, y: number, z: number) => boolean) | null {
  const authored = plan.authored;
  const size = plan.size;
  if (!authored || authored.length !== size ** 3) return null;
  const at = (x: number, y: number, z: number): number => x + y * size + z * size * size;
  return (x: number, y: number, z: number): boolean => {
    const gx = Math.max(0, Math.min(size - 1, Math.round(x * size - 0.5)));
    const gy = Math.max(0, Math.min(size - 1, Math.round(y * size - 0.5)));
    const gz = Math.max(0, Math.min(size - 1, Math.round(z * size - 0.5)));
    for (let radius = 0; radius <= 2; radius += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) !== radius) continue;
            const nx = gx + dx, ny = gy + dy, nz = gz + dz;
            if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
            const index = at(nx, ny, nz);
            if (plan.values[index] > 0.5 && authored[index]) return true;
          }
        }
      }
    }
    return false;
  };
}

export function planColourSampler(plan: PromptPlan): ColourSampler | null {
  const colours = plan.colours;
  const size = plan.size;
  if (!colours || colours.length !== size ** 3 * 3) return null;
  const at = (x: number, y: number, z: number): number => x + y * size + z * size * size;
  const rgbAt = (index: number): [number, number, number] => [
    colours[index * 3] * 255,
    colours[index * 3 + 1] * 255,
    colours[index * 3 + 2] * 255,
  ];
  // A surface vertex can sit just outside the planned solid: the trained contour expands a
  // shoulder, the extractor puts a cap one cell past the plan, or a rounded part has no solid
  // sample at the exact grid coordinate. The old sampler searched two cells and then returned a
  // neutral [188, 190, 188] colour. Those vertices baked as grey faces in the final texture
  // (measured on the robot and table lamp). Propagate the nearest solid part's colour through
  // the empty cells once, so every surface point inherits the part it belongs to instead of a
  // fallback paint that is not present in the prompt.
  const nearest = new Int32Array(size ** 3).fill(-1);
  const queue: number[] = [];
  let meanR = 0, meanG = 0, meanB = 0, solid = 0;
  for (let index = 0; index < nearest.length; index += 1) {
    if (plan.values[index] <= 0.5) continue;
    nearest[index] = index;
    queue.push(index);
    meanR += colours[index * 3];
    meanG += colours[index * 3 + 1];
    meanB += colours[index * 3 + 2];
    solid += 1;
  }
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const owner = nearest[index];
    const x = index % size;
    const y = Math.floor(index / size) % size;
    const z = Math.floor(index / (size * size));
    const visit = (nx: number, ny: number, nz: number) => {
      if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) return;
      const next = at(nx, ny, nz);
      if (nearest[next] >= 0) return;
      nearest[next] = owner;
      queue.push(next);
    };
    visit(x + 1, y, z); visit(x - 1, y, z);
    visit(x, y + 1, z); visit(x, y - 1, z);
    visit(x, y, z + 1); visit(x, y, z - 1);
  }
  // A plan with no solid cells cannot be meshed; this also keeps the sampler total for callers
  // that probe empty volumes. Use the plan mean rather than the old neutral grey.
  const mean: [number, number, number] = solid
    ? [meanR / solid * 255, meanG / solid * 255, meanB / solid * 255]
    : [0, 0, 0];
  return (x: number, y: number, z: number): [number, number, number] => {
    const gx = Math.max(0, Math.min(size - 1, Math.round(x * size - 0.5)));
    const gy = Math.max(0, Math.min(size - 1, Math.round(y * size - 0.5)));
    const gz = Math.max(0, Math.min(size - 1, Math.round(z * size - 0.5)));
    const owner = nearest[at(gx, gy, gz)];
    return owner >= 0 ? rgbAt(owner) : mean;
  };
}

/**
 * Solid count and largest 6-connected component of a field. A shape that is mostly detached
 * specks is a failed prediction or a failed matte, not a subject; it must not replace the plan.
 */
function fieldSolidStats(field: Field): { solid: number; largest: number } {
  const { size, values } = field;
  const seen = new Uint8Array(values.length);
  const queue: number[] = [];
  let solid = 0;
  for (const value of values) if (value > 0.5) solid += 1;
  let largest = 0;
  for (let start = 0; start < values.length; start += 1) {
    if (values[start] <= 0.5 || seen[start]) continue;
    let count = 0;
    seen[start] = 1;
    queue.length = 0;
    queue.push(start);
    for (let head = 0; head < queue.length; head += 1) {
      const index = queue[head];
      count += 1;
      const x = index % size;
      const y = Math.floor(index / size) % size;
      const z = Math.floor(index / (size * size));
      const visit = (nx: number, ny: number, nz: number) => {
        if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) return;
        const next = nx + ny * size + nz * size * size;
        if (values[next] <= 0.5 || seen[next]) return;
        seen[next] = 1;
        queue.push(next);
      };
      visit(x + 1, y, z); visit(x - 1, y, z);
      visit(x, y + 1, z); visit(x, y - 1, z);
      visit(x, y, z + 1); visit(x, y, z - 1);
    }
    if (count > largest) largest = count;
  }
  return { solid, largest };
}

function fieldIsUsable(field: Field): boolean {
  const stats = fieldSolidStats(field);
  return stats.solid >= Math.max(128, field.values.length * 0.005)
    && stats.largest >= stats.solid * 0.55;
}

/** The front projection of a field; optionally flipped to image coordinates. */
function frontMask(values: ArrayLike<number>, size: number, flip: boolean): Uint8Array {
  const mask = new Uint8Array(size * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let solid = 0;
      for (let z = 0; z < size; z += 1) {
        if (values[x + y * size + z * size * size] > 0.5) { solid = 1; break; }
      }
      if (solid) mask[(flip ? size - 1 - y : y) * size + x] = 1;
    }
  }
  return mask;
}

function planFrontMask(plan: PromptPlan): Uint8Array {
  return frontMask(plan.values, plan.size, true);
}

/** Crop a 0/1 mask to its occupied box and resample it to a common square. */
function normalisedMask(mask: ArrayLike<number>, side: number, out = 32): Uint8Array {
  let minX = side, minY = side, maxX = -1, maxY = -1;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      if (!mask[y * side + x]) continue;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  const result = new Uint8Array(out * out);
  if (maxX < minX) return result;
  const width = maxX - minX + 1;
  const height = maxY - minY + 1;
  for (let y = 0; y < out; y += 1) {
    for (let x = 0; x < out; x += 1) {
      const sx = minX + Math.min(width - 1, Math.floor(((x + 0.5) / out) * width));
      const sy = minY + Math.min(height - 1, Math.floor(((y + 0.5) / out) * height));
      result[y * out + x] = mask[sy * side + sx] ? 1 : 0;
    }
  }
  return result;
}

function maskAgreement(left: Uint8Array, right: Uint8Array): number {
  let intersection = 0;
  let union = 0;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] && right[i]) intersection += 1;
    if (left[i] || right[i]) union += 1;
  }
  return union ? intersection / union : 0;
}

/** How much a painted front silhouette agrees with the planner's front silhouette. */
function planReferenceAgreement(plan: PromptPlan, reference: ArrayLike<number>, side: number): number {
  const planMask = normalisedMask(planFrontMask(plan), plan.size);
  const referenceMask = normalisedMask(reference, side);
  return maskAgreement(planMask, referenceMask);
}

/** How much the produced trained field agrees with the planner's front composition. */
function planShapeAgreement(learned: Field, plan: PromptPlan): number {
  if (learned.size !== plan.size) return 0;
  return maskAgreement(
    normalisedMask(frontMask(plan.values, plan.size, false), plan.size),
    normalisedMask(frontMask(learned.values, learned.size, false), learned.size),
  );
}


/**
 * The brick look is a deliberate block size, not whatever grid the field happens to use.
 *
 * The installed checkpoint may have a 16³ block head, or only the 64³ smooth head, and an image
 * or plan always arrives at 96–128³. Meshing any of those directly either wastes the budget on
 * 1/64-unit voxels or loses the whole silhouette when nearest-neighbour stepping drops it to 16.
 * Average the field down to the detail's block count first, then spend the 19k budget on that.
 */
function brickGridFor(detail: MakerDetail): number {
  return detail === "Detailed" ? 32 : detail === "Game-ready" ? 16 : 24;
}

function blockSurfaceWithinBudget(
  field: Field,
  sampler: ColourSampler,
  label: string,
  detail: MakerDetail,
  materialAt?: (x: number, y: number, z: number) => number,
): MakerResult {
  let blocks = blockOccupancy(field, brickGridFor(detail));
  for (;;) {
    try {
      return meshFromBlocks(blocks, sampler, label, materialAt ? { materialAt } : {});
    } catch (error) {
      if ((error as Error).message !== "too detailed" || blocks.size <= 12) throw error;
      blocks = blockOccupancy(blocks, Math.max(12, Math.round(blocks.size * 0.85)));
    }
  }
}

export function generateOwnModel(
  prompt: string,
  detail: string = "Balanced",
  style: ModelStyle = "smooth",
  silhouette?: ArrayLike<number>,
  imageTint?: [number, number, number] | null,
  textureInput?: ArrayLike<number>,
  hull?: ArrayLike<number>,
  imageInput?: ArrayLike<number>,
  study?: StudyApplication | null,
  /** Per-build variation seed. The app supplies a fresh one for every press. */
  variationSeed?: number,
  /** The user's own image is the shape authority, not only a colour hint. */
  referencePriority = false,
  /** A higher-resolution copy of the front mask for the silhouette volume. */
  shapeSilhouette?: ArrayLike<number>,
  shapeSilhouetteSize?: number,
  /** A painted text reference is the shape authority; legacy sketch/hull callers keep their path. */
  preferReferenceShape = false,
  /** A generated text reference asks the recognizer's plan to own composition. */
  preferPlan = false,
  /** Generated references may combine the prompt prior with their silhouette; uploaded refs do not. */
  applyCoarse = false,
  /** Optional monocular-depth relief aligned to the higher-resolution shape silhouette. */
  relief?: ArrayLike<number>,
): MakerResult {
  const buildSeed = variationSeed && Number.isFinite(variationSeed)
    ? Math.abs(Math.trunc(variationSeed)) >>> 0
    : 0;
  // A recognised subject is built from the plan's parts, the same composition the smooth path
  // uses; an unread prompt keeps the installed checkpoint's field. Both styles end in one
  // continuous surface, and the checkpoint still supplies every finish.
  const trained = isOwnModelTrained();
  if (!trained) throw new ModelNotTrainedError();
  const head = headFor(style) ?? (style === "block" ? headFor("smooth") : null);
  if (!head) throw new Error(`The installed 3D model has no ${style} shape head. Install a checkpoint that includes one.`);
  // The app side of the one frame rule (trainer/train_anywhere.py::canonical_volume, bound in
  // voxelFrame). A checkpoint that records the centred frame was trained on canonical volumes, so
  // every spatial input is mapped into that frame before the network sees it: a sketch drawn
  // anywhere, or a scene scaled differently, is the same subject. A legacy or frame-less
  // checkpoint keeps the exact previous path, byte for byte.
  const modelImageSide = active.image?.size ?? 0;
  if (frameOf(active) === FRAME_CENTRED) {
    const squareSide = (length: number): number => {
      const side = Math.round(Math.sqrt(length));
      return side >= 4 && side * side === length ? side : 0;
    };
    if (silhouette) {
      const side = squareSide(silhouette.length);
      if (side) silhouette = canonicalViews(silhouette, side);
    }
    if (shapeSilhouette) {
      const side = shapeSilhouetteSize && Number.isFinite(shapeSilhouetteSize)
        ? Math.max(8, Math.floor(shapeSilhouetteSize))
        : squareSide(shapeSilhouette.length);
      if (side) {
        shapeSilhouette = canonicalViews(shapeSilhouette, side);
        shapeSilhouetteSize = side;
      }
    }
    if (imageInput && modelImageSide) {
      const channels = active.image?.channels ?? 1;
      const sourceSide = Math.round(Math.sqrt(imageInput.length / channels));
      imageInput = sourceSide > 0 && sourceSide !== modelImageSide
        ? resampleViews(imageInput, sourceSide, channels, modelImageSide)
        : canonicalViews(imageInput, modelImageSide, channels);
    }
    if (hull) hull = canonicalVolume(hull);
  }
  // The network has one fixed image side even for legacy-frame checkpoints. The app's painter
  // and upload paths still hand it 32²/96² conditioning, so resample those before the branch
  // length check; otherwise a 64³ model sees no reference at all and falls back to text-only.
  if (imageInput && modelImageSide) {
    const channels = active.image?.channels ?? 1;
    const sourceSide = Math.round(Math.sqrt(imageInput.length / channels));
    if (sourceSide > 0 && sourceSide !== modelImageSide) {
      imageInput = resampleViews(imageInput, sourceSide, channels, modelImageSide);
    }
  }
  // A text-only build has no silhouette for the spatial branch. Let the trained text-coarse
  // branch join in rather than letting the missing reference suppress it and return an empty
  // field. Builds with a reference keep the caller's choice (uploads stay image-led).
  const hasShapeInput = Boolean(imageInput || silhouette);
  // The network's image branch has one fixed side per checkpoint. A 64³ model consumes a 64²
  // mask even when the painter, the uploader or the hull tracer still produced 32²/96².
  let networkSilhouette = silhouette;
  if (!imageInput && networkSilhouette && modelImageSide) {
    const sourceSide = Math.round(Math.sqrt(networkSilhouette.length));
    if (sourceSide > 0 && sourceSide !== modelImageSide) {
      networkSilhouette = resampleViews(networkSilhouette, sourceSide, 1, modelImageSide);
    }
  }
  const out = forward(prompt, head, imageInput ?? networkSilhouette, textureInput, applyCoarse || !hasShapeInput);
  // A colour named in the prompt is a deliberate instruction; the reference's average colour is
  // only the fallback for a prompt that does not name one. Otherwise a grey reference would turn
  // "a golden sword" white.
  const namedTint = promptTint(prompt);
  // Old checkpoints keep their exact legacy texture path. The corpus prior is opt-in metadata on
  // an export, so the frame-invariance and byte-for-byte compatibility fixtures still hold.
  const publicTint = active.texturePrior === true ? corpusTint(prompt) : null;
  // A named colour and an uploaded image are the user's instructions. The public corpus prior
  // comes after them: it is measured from the training captions, while an AI-painted reference's
  // overall tint is only one image (the caller omits that tint for generated references).
  const learnedTint = namedTint ?? imageTint ?? publicTint ?? null;
  const tintStrength = publicTint && !namedTint && !imageTint ? 0.50 : 0.65;
  const neuralSampler = out && head
    ? colourSampler(out, head, learnedTint, tintStrength)
    : null;
  const neuralGrid = head?.grid ?? 32;
  const occupancy = new Float32Array(neuralGrid ** 3);
  if (out) for (let i = 0; i < occupancy.length; i += 1) occupancy[i] = sigmoid(out[i]);
  // Re-level after smoothing: the blur dilutes a thin peak below the threshold again.
  const neural = out
    ? smoothField(cleanField({ size: neuralGrid, values: occupancy }), 1)
    : { size: neuralGrid, values: occupancy };
  // The planner still supplies anatomy for a recognised subject, but it now feeds one occupancy
  // volume sampled above the 64³ training grid. There are no separate parts in the output: the
  // union is meshed as a single surface, and the worker keeps only its dominant connected shell.
  // Both styles read the same plan. Brick used to skip it and voxelise the raw 64³ head, which
  // is why a chest arrived as floating chunks and a helmet as a noisy slab: the plan is what
  // knows the subject's parts and painted materials, and its high-resolution volume averages down
  // into clean bricks far better than a thresholded smooth field does.
  const planGrid = style === "smooth"
    ? (detail === "Detailed" ? 176 : detail === "Balanced" ? 160 : 120)
    : (detail === "Detailed" ? 128 : detail === "Balanced" ? 112 : 96);
  const plan = planPromptField(prompt, detail as MakerDetail, planGrid, {
    gridOnly: true,
    variationSeed: buildSeed,
    ...(study ? { study, description: study.study.extract } : {}),
  });
  const planMeta = plan
    ? { family: plan.family, subject: plan.subject, studied: plan.studied ?? [] }
    : null;
  const planSurface = Boolean(plan?.recognised);
  const planSampler = planSurface && plan ? planColourSampler(plan) : null;
  const planMaterial = planSurface && plan ? planMaterialSampler(plan) : null;
  // Materials the plan explicitly names stay bound to their own surface; unnamed cells keep the
  // plan's own material rather than a single body finish, because the merged volume has no seams
  // to re-detect them from later.
  const materialAt = planMaterial
    ? (x: number, y: number, z: number): number => planMaterial(x, y, z)
    : undefined;
  // A traced fallback must not inherit the neural colour head: when the trained field is empty,
  // its colour prediction is also weaker and is not translation-stable. A prompt-named tint (or a
  // neutral body colour the material bake can override) keeps the traced surface reproducible.
  const tracedSampler: ColourSampler = () => learnedTint
    ? [learnedTint[0], learnedTint[1], learnedTint[2]]
    : [188, 190, 188];
  let sampler: ColourSampler = (planSurface && planSampler) ? planSampler : neuralSampler
    ?? ((_x: number, _y: number, _z: number): [number, number, number] => [188, 190, 188]);
  const organicPlan = Boolean(planSurface && plan
    && /^(humanoid|quadruped|bird|fish|insect|tree|mushroom|rock|object|food)$/.test(plan.family));
  const meshOptions: { smooth: number; materialAt?: (x: number, y: number, z: number) => number } = {
    // High-resolution plans carry eyes, lapels and cuffs that a long relaxation pass melts
    // away. Three passes are enough to remove the extraction terraces at 144³ while the
    // curvature-adaptive weights protect the small forms.
    smooth: planSurface ? (organicPlan ? 3 : 2) : 3,
    ...(materialAt ? { materialAt } : {}),
  };
  const imageChannels = active.image?.channels ?? 1;
  const imageCells = active.image ? active.image.size ** 2 * imageChannels : 0;
  const branchInput = imageInput ?? silhouette;
  // The image branch metadata is enough to trace an uploaded outline. The neural head adds
  // surface detail, but an absent or untrained head must not make the image input disappear.
  const shapeMask = shapeSilhouette ?? silhouette;
  const shapeSide = shapeMask
    ? (shapeSilhouetteSize && Number.isFinite(shapeSilhouetteSize)
      ? Math.max(8, Math.floor(shapeSilhouetteSize))
      : Math.round(Math.sqrt(shapeMask.length)))
    : active.image?.size ?? 32;
  const hasImageBranch = Boolean(active.image && branchInput && active.image.size > 0 && branchInput.length === imageCells);
  // A user's uploaded outline must also work with a text-only checkpoint: the image branch adds
  // detail, but it was previously the only way an uploaded silhouette could shape the mesh.
  const hasShapeReference = Boolean(shapeMask && shapeSide >= 8 && shapeMask.length >= shapeSide * shapeSide);
  const usesImage = hasImageBranch || Boolean(referencePriority && hasShapeReference);
  const referenceSource = shapeMask ?? silhouette ?? branchInput;
  const reference = usesImage && referenceSource ? Array.from(referenceSource).slice(0, shapeSide * shapeSide) : undefined;
  // An uploaded image is evidence of the actual subject; a prompt archetype is a guess. When the
  // caller marks it as the priority, trace the image instead of letting the plan overrule it.
  const imageFirst = Boolean(referencePriority && usesImage && reference);
  // A recognised plan supplies the high-resolution anatomy volume. An unread subject falls back
  // to the learned field, which is also what supplies every finish. Either way, one volume in and
  // one connected surface out.
  const learnedShape = ensureSurface(neural);
  const usePlanShape = Boolean(planSurface && plan && !imageFirst);
  let field = usePlanShape && plan
    ? { size: plan.size, values: new Float32Array(plan.values) }
    : ensureSurface(learnedShape);
  let usedFrontVolume = false;
  let usedImageVolume = false;
  let usedReferenceVolume = false;
  // A reference silhouette is higher-resolution shape evidence than the 64³ checkpoint. Trace it
  // into one rounded volume for any reference-led build, not just an uploaded image, so a
  // generated or sketched outline contributes its detail without a planner assembly.
  if (reference && !imageFirst && !usePlanShape) {
    const traceTarget = detail === "Detailed" ? 144 : detail === "Balanced" ? 128 : 104;
    const traced = silhouetteDepthField(reference, shapeSide, traceTarget);
    if (traced) {
      field = traced;
      sampler = tracedSampler;
      usedFrontVolume = true;
      usedImageVolume = true;
      usedReferenceVolume = true;
    }
  }
  if (imageFirst && reference) {
    // The image path used to trace at 80³ and extract at 104–120³, so an uploaded character was
    // visibly coarser than the 144³ text path. The reference silhouette is the strongest shape
    // evidence in the product; give it the same high-resolution volume and extraction ladder.
    const imageTarget = detail === "Detailed" ? 144 : detail === "Balanced" ? 128 : 104;
    const frontVolume = silhouetteDepthField(reference, shapeSide, imageTarget, relief);
    if (frontVolume) {
      field = frontVolume;
      usedFrontVolume = true;
      usedImageVolume = true;
    }
  }
  // The front mask only constrains X/Y. When independently painted rear and side views agree
  // on a depth, promote the intersection to a solid hull while keeping the trained field's
  // surface variation inside it. This is the difference between a relief and a volume.
  let usedHull = false;
  // Only an uploaded image build carves its depth hull. A text build's trained silhouette
  // already supplies the volume, and slicing it with a noisy local hull would break it apart.
  const resizedHull = hull ? resampleMask(hull, field.size) : null;
  if (resizedHull && usedImageVolume) {
    const carved = carveWithHull(field, resizedHull);
    if (carved) {
      field = carved;
      usedHull = true;
    }
  }

  // A weak or empty prediction is a failed build, not a reason to trace a generated reference or
  // fall back to a category recipe; the caller reports it so the user can retry instead of
  // silently getting stock geometry.
  let source = field;
  // The learned field is deterministic: the same words used to return byte-identical geometry on
  // every press. Give the trained path the same per-build variation the recipes used to get,
  // while leaving an uploaded image and a carved hull alone - their shape is evidence, not a
  // guess from the seed.
  if (buildSeed > 0 && !imageFirst && !usePlanShape && !usedHull) source = varyField(field, buildSeed);
  if (!imageFirst && !usePlanShape && !fieldIsUsable(source)) {
    throw new Error("The trained 3D model returned an empty shape for this prompt. Try a clearer reference or another description.");
  }
  // Topology checks cannot see a pinhole, a floating speck or a silhouette that chews itself
  // ragged. Render the field from the six axes, repair what a person would notice, and keep the
  // repaired field only when the re-render scores at least as well. Brick builds keep their
  // deliberate blocky edges, so only smooth surfaces are reviewed this way.
  const visual = style === "smooth" ? reviewAndRepairField(source) : null;
  if (visual) source = visual.field;

  let made: MakerResult;
  if (style === "block") {
    made = blockSurfaceWithinBudget(field, sampler, prompt, detail as MakerDetail, materialAt);
  } else {
    // Every build extracts above the checkpoint's own 64³ grid so its smooth interpolation no
    // longer caps the silhouette. The temporary triangle budget is deliberately higher than
    // Studio's 19k import limit; the worker decimates the coloured surface back to the budget
    // after extraction. Uploaded image builds use the same ladder instead of the old coarse path.
    const base = source.size;
    const highRes = !usedHull || imageFirst;
    const ceiling = highRes
      ? (detail === "Detailed" ? 144 : detail === "Balanced" ? 128 : 104)
      : (detail === "Detailed" ? 120 : 104);
    const top = Math.max(32, Math.min(ceiling, highRes ? base * 2 : base + 8));
    const ladder: number[] = [];
    for (let target = top; target > 32; target -= 8) ladder.push(target);
    ladder.push(32);
    const budgets = highRes
      ? { maxTriangles: detail === "Detailed" ? 180_000 : detail === "Balanced" ? 120_000 : 80_000, largestOnly: true }
      : { maxTriangles: detail === "Detailed" ? 60_000 : 19_000 };
    let surface: MakerResult | null = null;
    for (const target of ladder.filter((value) => value > 12)) {
      try {
        surface = meshFromField(upsample(source, target), sampler, prompt, { ...meshOptions, ...budgets });
        break;
      } catch (error) {
        if ((error as Error).message !== "too detailed") throw error;
      }
    }
    made = surface ?? meshFromField(upsample(source, 24), sampler, prompt, { ...meshOptions, ...budgets });
    if (highRes) {
      made.notes.push(`One continuous surface extracted at ${made.resolution}³; every component was merged into a single shell.`);
    }
  }
  made.parts = 1;
  if (planMeta) {
    made.subject = planMeta.subject;
    made.family = planMeta.family;
    if (usePlanShape) {
      made.notes.unshift(`One continuous ${planMeta.subject.toLowerCase()} mesh from the recognised plan at ${made.resolution}³; all detail merged into one surface.`);
    } else if (usesImage) {
      made.notes.unshift(usedReferenceVolume
        ? `One continuous ${planMeta.subject.toLowerCase()} surface traced from the reference silhouette; the trained material model supplies the finish. Add right/back views to carve the depth more tightly.`
        : usedImageVolume
          ? `One continuous ${planMeta.subject.toLowerCase()} surface traced from your uploaded image; the material model supplies the finish. Add right/back views to carve the depth more tightly.`
          : `One continuous ${planMeta.subject.toLowerCase()} surface predicted from the reference silhouette; the trained colour head and material model supply the finish.`);
    } else {
      made.notes.unshift(`One continuous ${planMeta.subject.toLowerCase()} mesh from the trained StudioForge field; the trained colour head and material model supply the finish, with no assembled parts.`);
    }
  } else if (usesImage) {
    made.notes.unshift(usedFrontVolume
      ? (relief
        ? "Image-to-surface: the reference outline sets the silhouette, a local monocular-depth pass shifts the front surface inside it, and surface relaxation joins the result into one mesh."
        : "Multi-step silhouette sculpt: front outline → inward thickness map → rounded volume → surface relaxation, exported as one surface. The reference's full-colour atlas covers the result.")
      : "Shape conditioned on the reference image (front silhouette) as one continuous surface; the trained model supplies the depth and surface.");
  } else {
    made.notes.unshift("One continuous surface from the trained StudioForge field; no planner parts were assembled.");
  }
  if (usedHull) {
    made.notes.unshift(usedImageVolume
      ? "Depth constrained by your uploaded front, rear and side silhouettes; the traced image supplies the surface inside that hull."
      : "Depth constrained by the front, rear and side silhouettes; the trained field supplies the surface inside that hull.");
  }
  if (study && planMeta?.studied.length) {
    made.notes.unshift(
      `Studied ${study.study.title} on ${study.study.source} first, and applied these facts to the single surface: ${planMeta.studied.join(", ")}.`,
    );
  } else if (study) {
    made.notes.unshift(
      `Studied ${study.study.title} on ${study.study.source} first; the description named no surface-level change for this build.`,
    );
  }
  if (visual) {
    const score = (value: number): string => value.toFixed(2);
    made.visualQa = {
      score: Number(visual.after.score.toFixed(3)),
      rounds: visual.rounds,
      issues: visual.after.issues.map((issue) => ({
        kind: issue.kind, view: issue.view, severity: issue.severity, detail: issue.detail,
      })),
      fixed: [...visual.actions],
    };
    const remaining = visual.after.issues.map((issue) => `${issue.kind} (${issue.view})`);
    made.notes.unshift(visual.actions.length
      ? `Visual review: rendered ${visual.before.views.length} orthographic views at ${visual.before.side}²; ${visual.actions.join("; ")}. Re-render score ${score(visual.before.score)} → ${score(visual.after.score)} after ${visual.rounds} repair ${visual.rounds === 1 ? "round" : "rounds"}${remaining.length ? `; remaining warnings: ${remaining.join(", ")}` : ""}.`
      : remaining.length
        ? `Visual review: rendered ${visual.before.views.length} orthographic views at ${visual.before.side}²; no repairable defects, ${remaining.length} warning${remaining.length === 1 ? "" : "s"} remain (${remaining.join(", ")}; score ${score(visual.before.score)}).`
        : `Visual review: rendered ${visual.before.views.length} orthographic views at ${visual.before.side}²; silhouette is clean (score ${score(visual.before.score)}).`);
  }
  return made;
}

/**
 * Gives every build of the same prompt its own body.
 *
 * The trained field is a pure function of the prompt, so two presses returned the same silhouette
 * and the generator looked stuck. A small domain warp plus an anisotropic scale changes the
 * proportions and surface flow while keeping the subject and every connected part. The seed is
 * the build seed, so a build can be reproduced and a fresh press gets a fresh body. Uploaded
 * images and plan-guided assemblies never reach here: their shape is evidence, not a guess.
 */
function varyField(field: Field, seed: number): Field {
  const size = field.size;
  if (size < 4 || seed <= 0) return field;
  let state = seed >>> 0 || 1;
  const rnd = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const between = (low: number, high: number): number => low + rnd() * (high - low);
  // Displacement is measured in cells of the field, then converted to its unit frame. At the 32³
  // head resolution the range below moves the surface by roughly 2-5% of the model, enough to
  // read as a different body without opening seams or swallowing thin parts.
  const amplitude = between(0.6, 1.6) / size;
  const flowA = between(0.7, 1.8);
  const flowB = between(0.6, 1.6);
  const phaseA = between(0, Math.PI * 2);
  const phaseB = between(0, Math.PI * 2);
  const scaleX = between(0.96, 1.04);
  const scaleY = between(0.975, 1.025);
  const scaleZ = between(0.96, 1.04);
  const valueAt = (x: number, y: number, z: number): number => {
    const cx = Math.max(0, Math.min(size - 1, x));
    const cy = Math.max(0, Math.min(size - 1, y));
    const cz = Math.max(0, Math.min(size - 1, z));
    return field.values[cx + cy * size + cz * size * size];
  };
  // Trilinear sampling of the original occupancy at a displaced position. The warp is smooth, so
  // the extracted surface keeps its topology instead of gaining holes.
  const sample = (fx: number, fy: number, fz: number): number => {
    const x = Math.max(0, Math.min(size - 1, fx));
    const y = Math.max(0, Math.min(size - 1, fy));
    const z = Math.max(0, Math.min(size - 1, fz));
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const z0 = Math.floor(z);
    const x1 = Math.min(size - 1, x0 + 1);
    const y1 = Math.min(size - 1, y0 + 1);
    const z1 = Math.min(size - 1, z0 + 1);
    const tx = x - x0;
    const ty = y - y0;
    const tz = z - z0;
    const a = valueAt(x0, y0, z0) * (1 - tx) + valueAt(x1, y0, z0) * tx;
    const b = valueAt(x0, y1, z0) * (1 - tx) + valueAt(x1, y1, z0) * tx;
    const c = valueAt(x0, y0, z1) * (1 - tx) + valueAt(x1, y0, z1) * tx;
    const d = valueAt(x0, y1, z1) * (1 - tx) + valueAt(x1, y1, z1) * tx;
    return (a * (1 - ty) + b * ty) * (1 - tz) + (c * (1 - ty) + d * ty) * tz;
  };
  const values = new Float32Array(field.values.length);
  for (let z = 0; z < size; z += 1) {
    const nz = (z + 0.5) / size;
    for (let y = 0; y < size; y += 1) {
      const ny = (y + 0.5) / size;
      for (let x = 0; x < size; x += 1) {
        const nx = (x + 0.5) / size;
        const wx = amplitude * Math.sin((ny * flowA + phaseA) * Math.PI * 2);
        const wy = amplitude * 0.6 * Math.sin((nz * flowB + phaseB) * Math.PI * 2);
        const wz = amplitude * Math.cos((ny * flowA + phaseB) * Math.PI * 2);
        values[x + y * size + z * size * size] = sample(
          ((nx - 0.5) / scaleX + 0.5 + wx) * size - 0.5,
          ((ny - 0.5) / scaleY + 0.5 + wy) * size - 0.5,
          ((nz - 0.5) / scaleZ + 0.5 + wz) * size - 0.5,
        );
      }
    }
  }
  return { size, values };
}

/** Keep the image volume inside the multi-view hull, leaving the field's own surface variation. */
function carveWithHull(field: Field, hull: Float32Array): Field | null {
  const values = new Float32Array(field.values.length);
  let filled = 0;
  for (let i = 0; i < values.length; i += 1) {
    if (hull[i] >= 0.5) {
      values[i] = Math.max(field.values[i], 0.58);
      if (values[i] > 0.5) filled += 1;
    } else {
      values[i] = Math.min(field.values[i], 0.42);
    }
  }
  if (filled < Math.max(64, Math.floor(values.length * 0.025))) return null;
  return { size: field.size, values };
}

/** Nearest-neighbour resample of a cubic 0/1 mask onto the field's actual contour grid. */
function resampleMask(mask: ArrayLike<number>, size: number): Float32Array | null {
  const sourceSize = Math.round(Math.cbrt(mask.length));
  if (sourceSize < 2 || sourceSize ** 3 !== mask.length) return null;
  if (sourceSize === size) return Float32Array.from(mask);
  const values = new Float32Array(size ** 3);
  for (let z = 0; z < size; z += 1) {
    const sourceZ = Math.min(sourceSize - 1, Math.floor(((z + 0.5) / size) * sourceSize));
    for (let y = 0; y < size; y += 1) {
      const sourceY = Math.min(sourceSize - 1, Math.floor(((y + 0.5) / size) * sourceSize));
      for (let x = 0; x < size; x += 1) {
        const sourceX = Math.min(sourceSize - 1, Math.floor(((x + 0.5) / size) * sourceSize));
        values[x + y * size + z * size * size] = mask[sourceX + sourceY * sourceSize + sourceZ * sourceSize * sourceSize];
      }
    }
  }
  return values;
}
