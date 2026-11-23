import assert from "node:assert/strict";
import test from "node:test";
import { parseModelFile, shouldUpgrade, stepsOf, validateModel, validationAllows, ModelFileError } from "../dist-electron/modelFile.js";

const GRID = 8;
const COLOUR = 4;
const HIDDEN = 4;
const EMBED = 2;
const VOCAB = ["<unk>", "cube", "red"];
const OUTPUT = GRID ** 3 + COLOUR ** 3 * 3;
const FLOATS = VOCAB.length * EMBED + EMBED * HIDDEN + HIDDEN + HIDDEN * OUTPUT + OUTPUT;
const base64 = Buffer.alloc(FLOATS * 4, 0).toString("base64");

const json = JSON.stringify({ trained: true, grid: GRID, colourGrid: COLOUR, hidden: HIDDEN, embed: EMBED, vocab: VOCAB, weights: base64 });
const ts = `/**
 * comment with { braces } that must not confuse the parser
 */
export const OWN_VOXEL_MODEL = {
  trained: true,
  version: 1,
  grid: ${GRID},
  colourGrid: ${COLOUR},
  hidden: ${HIDDEN},
  embed: ${EMBED},
  vocab: ${JSON.stringify(VOCAB)},
  weights: "${base64}",
};`;

test("a trainer JSON export parses and validates", () => {
  const model = validateModel(parseModelFile(json));
  assert.equal(model.grid, GRID);
  assert.equal(model.vocab.length, 3);
  assert.equal(model.trained, true);
});

test("an older external TypeScript export parses too", () => {
  const model = validateModel(parseModelFile(ts));
  assert.equal(model.hidden, HIDDEN);
  assert.equal(model.weights.length, base64.length);
});

test("base64 weights containing the letters NaN are not rewritten", () => {
  const payload = base64.slice(0, 8) + "NaN" + base64.slice(8);
  const text = JSON.stringify({ trained: true, grid: GRID, colourGrid: COLOUR, hidden: HIDDEN, embed: EMBED, vocab: VOCAB, weights: payload });
  assert.equal(parseModelFile(text).weights, payload);
});

test("weights that do not match the declared layout are refused", () => {
  const short = JSON.stringify({ trained: true, grid: GRID, colourGrid: COLOUR, hidden: HIDDEN, embed: EMBED, vocab: VOCAB, weights: base64.slice(0, 400) });
  assert.throws(() => validateModel(parseModelFile(short)), ModelFileError);
});

test("a file that is not a model is refused with a clear message", () => {
  assert.throws(() => parseModelFile("hello"), ModelFileError);
});

test("an install only upgrades to a meaningfully newer model", () => {
  const model = (steps) => ({ grid: 8, colourGrid: 4, hidden: 4, embed: 4, vocab: ["<unk>", "cube"], weights: "AAAA", meta: { steps } });
  assert.equal(shouldUpgrade(0, 6000), true, "a fresh install adopts a trained model");
  assert.equal(shouldUpgrade(6000, 6000), false, "the same model is not re-imported");
  assert.equal(shouldUpgrade(6000, 6200), false, "small deltas are not worth swapping");
  assert.equal(shouldUpgrade(6000, 6800), true, "500+ steps newer replaces it");
  assert.equal(shouldUpgrade(6000, 0), false, "an untrained file never replaces a trained one");
  assert.equal(stepsOf(model(6000)), 6000);
  assert.equal(stepsOf(null), 0);
});

test("a missing validation loss means missing, not zero", () => {
  const current = { meta: { valLoss: null } };
  const candidate = { meta: { valLoss: 0.2276 } };
  assert.equal(validationAllows(current, candidate), true, "an unmeasured installed model must not reject a measured improvement");
  assert.equal(validationAllows({ meta: { valLoss: 0.2 } }, { meta: { valLoss: 0.201 } }), true);
  assert.equal(validationAllows({ meta: { valLoss: 0.2 } }, { meta: { valLoss: 0.21 } }), false);
});

test("an image branch adds its weights to the expected layout", () => {
  const image = { size: 8 };
  const floats = FLOATS + image.size ** 2 * HIDDEN + HIDDEN;
  const payload = Buffer.alloc(floats * 4, 0).toString("base64");
  const text = JSON.stringify({ trained: true, version: 3, grid: GRID, colourGrid: COLOUR, hidden: HIDDEN, embed: EMBED, vocab: VOCAB, image, weights: payload });
  const model = validateModel(parseModelFile(text));
  assert.deepEqual(model.image, image);
  assert.equal(model.version, 3);
});

test("damaged weights are refused instead of becoming a rainbow blob", () => {
  const stripped = base64.replace(/=+$/, "");
  const shifted = stripped + "A".repeat((1 - stripped.length % 4 + 4) % 4 || 4);
  assert.throws(
    () => validateModel(parseModelFile(JSON.stringify({ trained: true, grid: GRID, colourGrid: COLOUR, hidden: HIDDEN, embed: EMBED, vocab: VOCAB, weights: shifted }))),
    /damaged/,
  );
  const values = new Float32Array(FLOATS);
  values[0] = 1e38;
  const huge = Buffer.from(values.buffer).toString("base64");
  assert.throws(
    () => validateModel(parseModelFile(JSON.stringify({ trained: true, grid: GRID, colourGrid: COLOUR, hidden: HIDDEN, embed: EMBED, vocab: VOCAB, weights: huge }))),
    /invalid values/,
  );
});

test("an attention-residual export accounts for its two extra layers", () => {
  const extra = (EMBED + 1) + (HIDDEN * HIDDEN + HIDDEN);
  const floats = FLOATS + extra;
  const payload = Buffer.alloc(floats * 4, 0).toString("base64");
  const text = JSON.stringify({
    trained: true, version: 4, arch: "attn-residual", grid: GRID, colourGrid: COLOUR,
    hidden: HIDDEN, embed: EMBED, vocab: VOCAB, weights: payload,
  });
  const model = validateModel(parseModelFile(text));
  assert.equal(model.arch, "attn-residual");
  assert.equal(model.version, 4);
});

test("a v4 layout missing its attention and residual weights is refused", () => {
  const text = JSON.stringify({
    trained: true, version: 4, arch: "attn-residual", grid: GRID, colourGrid: COLOUR,
    hidden: HIDDEN, embed: EMBED, vocab: VOCAB, weights: base64,
  });
  assert.throws(() => validateModel(parseModelFile(text)), ModelFileError);
});

test("a 360 texture branch is included in the declared weight layout", () => {
  const extra = (EMBED + 1) + (HIDDEN * HIDDEN + HIDDEN);
  const texture = { width: 8, height: 4 };
  const floats = FLOATS + extra + texture.width * texture.height * 3 * HIDDEN + HIDDEN;
  const payload = Buffer.alloc(floats * 4, 0).toString("base64");
  const text = JSON.stringify({
    trained: true, version: 5, arch: "attn-residual", grid: GRID, colourGrid: COLOUR,
    hidden: HIDDEN, embed: EMBED, vocab: VOCAB, texture, weights: payload,
  });
  const model = validateModel(parseModelFile(text));
  assert.deepEqual(model.texture, texture);
  assert.equal(model.version, 5);
});

test("a two-head trainer export validates both styles", () => {
  const smooth = { style: "smooth", grid: 8, colourGrid: 4 };
  const block = { style: "block", grid: 6, colourGrid: 3 };
  const out = (head) => head.grid ** 3 + head.colourGrid ** 3 * 3;
  const floats = VOCAB.length * EMBED + EMBED * HIDDEN + HIDDEN
    + (HIDDEN * out(smooth) + out(smooth)) + (HIDDEN * out(block) + out(block));
  const payload = Buffer.alloc(floats * 4, 0).toString("base64");
  const text = JSON.stringify({ trained: true, grid: 8, colourGrid: 4, hidden: HIDDEN, embed: EMBED, vocab: VOCAB, heads: [smooth, block], weights: payload });
  const model = validateModel(parseModelFile(text));
  assert.equal(model.heads.length, 2);
  assert.deepEqual(model.heads.map((head) => head.style), ["smooth", "block"]);
});
