import type { OwnHead, OwnModel } from "./ownVoxelModel";

/**
 * Reads the files a trainer can hand back:
 *  - own-model.json written by the local trainer (JSON, two style heads)
 *  - an older external trainer export (TypeScript, one smooth head)
 * and checks the weight count matches the declared layout before anything is installed.
 */

export class ModelFileError extends Error {}

function numberField(text: string, key: string): number | null {
  const match = text.match(new RegExp(`\\b${key}\\s*:\\s*(-?[0-9]+)`));
  return match ? Number(match[1]) : null;
}

export const DEFAULT_COARSE_SCALE = 0.5;
export const COARSE_SCALE_MIN = 0.05;
export const COARSE_SCALE_MAX = 2;

export function validCoarseScale(value: unknown): boolean {
  const scale = Number(value);
  return Number.isFinite(scale) && scale >= COARSE_SCALE_MIN && scale <= COARSE_SCALE_MAX;
}

export function coarseScaleFromText(text: string): number | null {
  if (!/\bcoarseScale["']?\s*:/.test(text)) return null;
  const match = text.match(/\bcoarseScale["']?\s*:\s*(-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)/);
  return match ? Number(match[1]) : Number.NaN;
}

export function coarseScaleOf(model: { coarseScale?: unknown }): number {
  return model.coarseScale !== undefined && validCoarseScale(model.coarseScale)
    ? Number(model.coarseScale)
    : DEFAULT_COARSE_SCALE;
}

/** Pull the object literal out of `export const OWN_VOXEL_MODEL = { ... };` (or plain JSON). */
function objectText(text: string): string {
  const trimmed = text.trim();
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) throw new ModelFileError("That file does not contain a model object.");
  return trimmed.slice(start, end + 1);
}

/** Replace JSON's non-standard NaN/Infinity values without touching text inside strings. */
function sanitizeNumbers(text: string): string {
  let out = "";
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      out += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') {
      quoted = true;
      out += character;
      continue;
    }
    const rest = text.slice(index);
    const token = /^(?:NaN|-?Infinity)\b/.exec(rest)?.[0];
    if (token) {
      out += "null";
      index += token.length - 1;
    } else {
      out += character;
    }
  }
  return out;
}

function parseHeads(body: string): OwnHead[] | null {
  const match = body.match(/"heads"\s*:\s*(\[[\s\S]*?\])\s*,\s*"weights"/) ?? body.match(/\bheads\s*:\s*(\[[\s\S]*?\])/);
  if (!match) return null;
  try {
    const heads = JSON.parse(match[1].replace(/'/g, '"')) as OwnHead[];
    return Array.isArray(heads) && heads.length ? heads : null;
  } catch {
    return null;
  }
}

export function parseModelFile(text: string): OwnModel {
  const raw = objectText(text);
  let parsed: OwnModel | null = null;
  let sanitized: string | null = null;
  // A normal export is valid JSON, so never run the much more expensive character-by-character
  // NaN sanitizer over its 55 MB payload. Only older exports with bare NaN/Infinity need it.
  try {
    const json = JSON.parse(raw) as OwnModel;
    if (Array.isArray(json.vocab) && typeof json.weights === "string") parsed = json;
  } catch {
    // Try again with JSON's non-standard numeric values replaced. Never inside a string: valid
    // base64 can contain the letters "NaN".
    sanitized = sanitizeNumbers(raw);
    try {
      const json = JSON.parse(sanitized) as OwnModel;
      if (Array.isArray(json.vocab) && typeof json.weights === "string") parsed = json;
    } catch {
      // TypeScript literal: bare keys, so fall through to field extraction.
    }
  }
  const body = sanitized ?? raw;
  if (!parsed) {
    const vocabText = body.match(/\bvocab\s*:\s*(\[[\s\S]*?\])\s*(?:,|\})/);
    const weightsText = body.match(/\bweights\s*:\s*"([^"]*)"/);
    const arch = body.match(/\barch\s*:\s*["']([^"']+)["']/)?.[1];
    if (!vocabText || !weightsText) throw new ModelFileError("That file is missing its vocabulary or weights.");
    let vocab: string[];
    try {
      vocab = JSON.parse(vocabText[1].replace(/,\s*\]/, "]")) as string[];
    } catch {
      throw new ModelFileError("The vocabulary in that file could not be read.");
    }
    const image = body.match(/\bimage\s*:\s*\{\s*["']?size["']?\s*:\s*(\d+)(?:\s*,\s*["']?channels["']?\s*:\s*(\d+))?/);
    const weightCount = numberField(body, "weightCount");
    const meta: NonNullable<OwnModel["meta"]> = {};
    const steps = numberField(body, "steps");
    const scenes = numberField(body, "scenes");
    const valLoss = numberField(body, "valLoss");
    const imageIou = numberField(body, "imageIou");
    const textIou = numberField(body, "textIou");
    const modelRevision = numberField(body, "modelRevision");
    const coarseScale = coarseScaleFromText(body);
    if (steps !== null) meta.steps = steps;
    if (scenes !== null) meta.scenes = scenes;
    if (valLoss !== null) meta.valLoss = valLoss;
    if (imageIou !== null) meta.imageIou = imageIou;
    if (textIou !== null) meta.textIou = textIou;
    if (modelRevision !== null) meta.modelRevision = modelRevision;
    parsed = {
      trained: !/\btrained\s*:\s*false/.test(body),
      version: numberField(body, "version") ?? 6,
      grid: numberField(body, "grid") ?? 0,
      colourGrid: numberField(body, "colourGrid") ?? 0,
      hidden: numberField(body, "hidden") ?? 0,
      embed: numberField(body, "embed") ?? 0,
      subwords: numberField(body, "subwords") ?? 0,
      textVolume: /\btextVolume\s*:\s*true/.test(body),
      textCoarse: /\btextCoarse\s*:\s*true/.test(body),
      textFeat: /\btextFeat\s*:\s*true/.test(body),
      ...(coarseScale !== null ? { coarseScale } : {}),
      ...(weightCount !== null ? { weightCount } : {}),
      ...(image ? { image: { size: Number(image[1]), channels: image[2] ? Number(image[2]) : 1 } } : {}),
      ...(Object.keys(meta).length ? { meta } : {}),
      vocab,
      weights: weightsText[1],
      ...(arch ? { arch } : {}),
    };
  }
  if (!Array.isArray(parsed.heads) || !parsed.heads.length) {
    const heads = parseHeads(body);
    if (heads) parsed.heads = heads;
  }
  return parsed;
}

/** One head, or the legacy single smooth head derived from top-level grid fields. */
export function headsOf(model: OwnModel): OwnHead[] {
  if (Array.isArray(model.heads) && model.heads.length) return model.heads;
  return [{ style: "smooth", grid: model.grid, colourGrid: model.colourGrid }];
}

/** The spatial U-Net's token and weight contract, shared with ownUnetInference.ts. */
export const SPATIAL_VOCAB_SIZE = 606;
export const SPATIAL_EMBED = 64;
export const SPATIAL_HIDDEN = 256;

/**
 * Exact float count of one spatial checkpoint. This mirrors readTensors in ownUnetInference.ts;
 * a file whose declared count differs would decode shifted garbage at build time, so it must be
 * rejected before it can be installed. Both shipped layouts are 32³/16³ and 64³/32³.
 */
export function expectedSpatialWeightCount(grid: number, textVolume: boolean, textCoarse: boolean, textFeat = false): number {
  const side = Math.floor(grid / 8);
  const coarse = Math.floor(grid / 4);
  const block = (channels: number): number => channels * 2
    + (channels * channels * 27 + channels)
    + channels * 2
    + (channels * channels * 27 + channels)
    + (channels * 2 * SPATIAL_HIDDEN + channels * 2);
  let count = 0;
  count += SPATIAL_VOCAB_SIZE * SPATIAL_EMBED;
  count += SPATIAL_EMBED + 1;
  count += SPATIAL_HIDDEN * SPATIAL_EMBED + SPATIAL_HIDDEN;
  count += SPATIAL_HIDDEN * SPATIAL_HIDDEN + SPATIAL_HIDDEN;
  if (textVolume) {
    count += 32 * SPATIAL_HIDDEN + 32;
    count += 64 * side ** 3 * 32 + 64 * side ** 3;
  }
  if (textCoarse) {
    count += SPATIAL_HIDDEN * SPATIAL_HIDDEN + SPATIAL_HIDDEN;
    count += coarse ** 3 * SPATIAL_HIDDEN + coarse ** 3;
  }
  if (textFeat) {
    // Two 256 -> 256 -> 256 condition MLP layers and two 256 -> 256 -> 1024 spatial MLP layers.
    count += SPATIAL_HIDDEN * SPATIAL_HIDDEN + SPATIAL_HIDDEN;
    count += SPATIAL_HIDDEN * SPATIAL_HIDDEN + SPATIAL_HIDDEN;
    count += SPATIAL_HIDDEN * SPATIAL_HIDDEN + SPATIAL_HIDDEN;
    count += 64 * side ** 2 * SPATIAL_HIDDEN + 64 * side ** 2;
  }
  count += 32 * 3 * 9 + 32;
  count += 32 + 32;
  count += 64 * 32 * 9 + 64;
  count += 64 + 64;
  count += 128 * 64 * 9 + 128;
  count += 128 + 128;
  count += SPATIAL_HIDDEN * 128 + SPATIAL_HIDDEN;
  count += 64 * 128 + 64;
  count += 32 * 64 + 32;
  count += 16 * 32 + 16;
  count += 16 * 3 + 16;
  count += SPATIAL_HIDDEN * SPATIAL_HIDDEN + SPATIAL_HIDDEN;
  count += 64 * side ** 3;
  count += block(64);
  count += 64 * 32 * 64 + 32;
  count += block(32);
  count += 32 * 16 * 64 + 16;
  count += block(16);
  count += 16 * 16 * 64 + 16;
  count += block(16);
  count += 16 + 1;
  count += 3 * 16 + 3;
  return count;
}

type SpatialLayout = {
  arch?: string;
  grid: unknown;
  colourGrid: unknown;
  hidden?: unknown;
  embed?: unknown;
  subwords?: unknown;
  weightCount?: unknown;
  vocab?: unknown[];
  vocabLength?: unknown;
  image?: { size?: unknown; channels?: unknown };
  textVolume?: boolean;
  textCoarse?: boolean;
  textFeat?: boolean;
  coarseScale?: unknown;
};

/**
 * The spatial U-Net ships at two resolutions: 32³ (the scene-library checkpoint) and 64³ (the
 * high-detail checkpoint). The tensor layout is fixed by the inference, so only these exact
 * layouts are installable; a 24³ or mismatched file would fail inside spatialForward instead.
 */
export function supportsSpatialLayout(model: SpatialLayout): boolean {
  const grid = Number(model.grid);
  const colour = Number(model.colourGrid);
  const weights = Number(model.weightCount);
  if (model.arch !== "spatial-unet") return false;
  if (grid !== 32 && grid !== 64) return false;
  if (model.textFeat === true && grid !== 32) return false;
  if (model.coarseScale !== undefined && !validCoarseScale(model.coarseScale)) return false;
  if (colour !== (grid === 32 ? 16 : 32)) return false;
  if (Number(model.hidden) !== SPATIAL_HIDDEN || Number(model.embed) !== SPATIAL_EMBED) return false;
  if (Number(model.subwords) !== 512) return false;
  const vocabLength = Array.isArray(model.vocab) ? model.vocab.length : Number(model.vocabLength);
  if (vocabLength !== SPATIAL_VOCAB_SIZE) return false;
  if (!model.image || Number(model.image.size) !== grid || Number(model.image.channels ?? 1) !== 3) return false;
  if (!Number.isFinite(weights) || weights !== expectedSpatialWeightCount(
    grid, model.textVolume === true, model.textCoarse === true, model.textFeat === true,
  )) return false;
  return true;
}

export function isSupportedSpatial(model: OwnModel | null): boolean {
  return Boolean(model && supportsSpatialLayout(model));
}

/** Identifies a checkpoint's layout and training state without comparing the weight payload. */
export function modelLayoutKey(model: OwnModel | null): string {
  if (!model) return "";
  return [
    model.arch ?? "mlp",
    model.grid,
    model.colourGrid,
    model.weightCount ?? 0,
    model.image?.size ?? 0,
    model.image?.channels ?? 0,
  ].join(":");
}

export function outputSize(head: OwnHead): number {
  return head.grid ** 3 + head.colourGrid ** 3 * 3;
}

/** Checks the layout is sane and the payload is exactly as long as the layer shapes require. */
export function validateModel(model: OwnModel): OwnModel {
  const { hidden, embed } = model;
  const heads = headsOf(model);
  const sizesOk = heads.every((head) => Number.isInteger(head.grid) && head.grid >= 4
    && Number.isInteger(head.colourGrid) && head.colourGrid >= 2)
    && Number.isInteger(hidden) && hidden >= 1
    && Number.isInteger(embed) && embed >= 1
    && (!model.image || (Number.isInteger(model.image.size) && model.image.size >= 8 && model.image.size <= 128
      && (model.image.channels === undefined || (Number.isInteger(model.image.channels) && model.image.channels >= 1 && model.image.channels <= 4))))
    && (!model.texture || (Number.isInteger(model.texture.width) && model.texture.width >= 4 && model.texture.width <= 128
      && Number.isInteger(model.texture.height) && model.texture.height >= 4 && model.texture.height <= 128));
  if (!sizesOk) throw new ModelFileError("The model's layer sizes are missing or invalid.");
  if (!Array.isArray(model.vocab) || model.vocab.length < 2) throw new ModelFileError("The model has no vocabulary.");
  if (model.coarseScale !== undefined && !validCoarseScale(model.coarseScale)) {
    throw new ModelFileError("The spatial model has an invalid prompt residual scale.");
  }
  const attentionResidual = model.arch === "attn-residual";
  const spatial = model.arch === "spatial-unet";
  if (spatial && (!Number.isInteger(model.weightCount) || (model.weightCount ?? 0) <= 0)) {
    throw new ModelFileError("The spatial model is missing its weight count.");
  }
  if (spatial && (model.vocab.length !== SPATIAL_VOCAB_SIZE || model.hidden !== SPATIAL_HIDDEN || model.embed !== SPATIAL_EMBED || model.subwords !== 512)) {
    throw new ModelFileError("The spatial model uses a different vocabulary, subword or hidden layout than this build can run.");
  }
  const expected = spatial ? (model.weightCount as number) : model.vocab.length * embed
    + (attentionResidual ? embed + 1 + hidden * hidden + hidden : 0)
    + embed * hidden + hidden
    + heads.reduce((total, head) => total + hidden * outputSize(head) + outputSize(head), 0)
    + (model.image ? model.image.size ** 2 * (model.image.channels ?? 1) * hidden + hidden : 0)
    + (model.texture ? model.texture.width * model.texture.height * 3 * hidden + hidden : 0);
  const base64 = model.weights.replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]+$/.test(base64)) throw new ModelFileError("The weights are not valid base64.");
  // A base64 string one character past a group boundary decodes into shifted garbage in Node,
  // which shows up as huge values and rainbow blobs. Reject it before it can be installed.
  if (base64.length % 4 === 1) {
    throw new ModelFileError("The model weights are damaged (invalid base64 length). Import a freshly trained export.");
  }
  const floats = Math.floor((base64.length * 3) / 4 / 4);
  // The spatial decoder reads a fixed tensor sequence and rejects any extra value at build time,
  // so a ±2 float tolerance would install a model that cannot generate. Keep the tolerance only
  // for the legacy MLP layouts, whose old exports can carry trailing alignment padding.
  if ((spatial && floats !== expected) || (!spatial && Math.abs(floats - expected) > 2)) {
    throw new ModelFileError(
      spatial
        ? `The spatial weights do not match the layout (${floats.toLocaleString()} values, expected exactly ${expected.toLocaleString()}).`
        : `The weights do not match the layout (${floats.toLocaleString()} values, expected about ${expected.toLocaleString()}).`,
    );
  }
  const bytes = Buffer.from(base64, "base64");
  const aligned = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4));
  const values = new Float32Array(aligned);
  for (const value of values) {
    if (!Number.isFinite(value) || Math.abs(value) > 1e6) {
      throw new ModelFileError("The model weights contain invalid values. Import a freshly trained export.");
    }
  }
  return { ...model, heads, trained: true, version: model.version ?? 1 };
}

/** A candidate replaces the installed model only if it is meaningfully further trained. */
export function shouldUpgrade(currentSteps: number, candidateSteps: number): boolean {
  if (!Number.isFinite(candidateSteps) || candidateSteps <= 0) return false;
  return candidateSteps >= currentSteps + 500;
}

/**
 * Training must not install a model that merely ran longer. When both exports recorded a
 * held-out score, a candidate has to match or beat the installed checkpoint; this is the guard
 * that keeps an overfit pass from silently replacing a better model.
 */
export function validationAllows(current: { meta?: { valLoss?: number; modelRevision?: number } } | null, candidate: { meta?: { valLoss?: number; modelRevision?: number } }): boolean {
  // Validation losses from different evaluation protocols are not comparable. A newer model
  // revision means the held-out split or metric changed, so it is allowed to replace an older
  // installed model even when its absolute loss is higher. This is what migrates a legacy
  // installed checkpoint to the current bundled one after an app update.
  const currentRevision = Number(current?.meta?.modelRevision ?? 0) || 0;
  const candidateRevision = Number(candidate?.meta?.modelRevision ?? 0) || 0;
  if (candidateRevision > currentRevision) return true;
  // null/undefined must mean "not measured", not zero. Number(null) is 0, which made a bundled
  // 9,750-step model look worse than an installed model that never recorded a validation loss.
  const currentValue = current?.meta?.valLoss;
  const candidateValue = candidate.meta?.valLoss;
  if (currentValue === null || currentValue === undefined || candidateValue === null || candidateValue === undefined) return true;
  const currentLoss = Number(currentValue);
  const candidateLoss = Number(candidateValue);
  if (!Number.isFinite(currentLoss) || !Number.isFinite(candidateLoss)) return true;
  return candidateLoss <= currentLoss + 0.002;
}

/** Training progress recorded inside a model file (0 when it never recorded any). */
export function stepsOf(model: OwnModel | null): number {
  const steps = Number(model?.meta?.steps ?? 0);
  return Number.isFinite(steps) ? steps : 0;
}

export function modelSummary(model: OwnModel): string {
  const styles = headsOf(model).map((head) => `${head.style} ${head.grid}³`).join(" + ");
  const image = model.image ? ` · image ${model.image.size}²${model.image.channels && model.image.channels > 1 ? `×${model.image.channels}` : ""}` : "";
  const texture = model.texture ? ` · 360° ${model.texture.width}×${model.texture.height}` : "";
  return `${styles}${image}${texture} · ${model.vocab.length.toLocaleString()} words`;
}
