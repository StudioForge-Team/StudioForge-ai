const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { spatialForward } = require("../dist-electron/ownUnetInference");
const { expectedSpatialWeightCount, parseModelFile, validateModel } = require("../dist-electron/modelFile");
const { SPATIAL_UNET } = require("../dist-electron/ownUnetWeights");
const { resampleViews } = require("../dist-electron/voxelFrame");

function empty64Model() {
  // The exported 64³ layout has exactly this many floats. Zero weights keep the fixture
  // deterministic; the test is the tensor order, shape handling and output length.
  const count = 3_116_565;
  return {
    trained: true,
    version: 8,
    arch: "spatial-unet",
    grid: 64,
    colourGrid: 32,
    hidden: 256,
    embed: 64,
    weightCount: count,
    subwords: 512,
    image: { size: 64, channels: 3 },
    heads: [{ style: "smooth", grid: 64, colourGrid: 32 }],
    vocab: ["<unk>", "a", "shape"],
    textVolume: true,
    textCoarse: true,
    weights: Buffer.alloc(count * 4).toString("base64"),
  };
}

function empty32Model() {
  const count = 1_077_237;
  return {
    trained: true, version: 7, arch: "spatial-unet", grid: 32, colourGrid: 16,
    hidden: 256, embed: 64, weightCount: count, subwords: 512,
    image: { size: 32, channels: 3 },
    heads: [{ style: "smooth", grid: 32, colourGrid: 16 }],
    vocab: ["<unk>", "a", "shape"], textVolume: false, textCoarse: true,
    weights: Buffer.alloc(count * 4).toString("base64"),
  };
}

test("a 64³ spatial model returns 64³ occupancy and 32³ colour", () => {
  const image = new Float32Array(64 * 64).fill(0);
  for (let y = 16; y < 48; y += 1) for (let x = 16; x < 48; x += 1) image[y * 64 + x] = 1;
  const out = spatialForward(empty64Model(), [1, 2], image);
  assert.equal(out.length, 64 ** 3 + 32 ** 3 * 3);
  assert.equal(out.every(Number.isFinite), true);
});

test("the 32² fallback still has its original layout", () => {
  const out = spatialForward(empty32Model(), [1, 2], new Float32Array(32 * 32).fill(0));
  assert.equal(out.length, 32 ** 3 + 16 ** 3 * 3);
});

test("the bundled model is the 64³ high-detail checkpoint", () => {
  assert.equal(SPATIAL_UNET.grid, 64);
  assert.equal(SPATIAL_UNET.colourGrid, 32);
});

test("the feature-teacher layout has the exact float count", () => {
  assert.equal(expectedSpatialWeightCount(32, true, true, true), 1_681_173);
});

test("spatial exports carry and validate the prompt residual scale", () => {
  const vocab = ["<unk>", ...Array(605).fill("x")];
  const base = { ...empty32Model(), vocab, version: 8, coarseScale: 0.9 };
  const parsed = parseModelFile(JSON.stringify(base));
  assert.equal(parsed.coarseScale, 0.9);
  assert.equal(validateModel(parsed).coarseScale, 0.9);
  const legacy = parseModelFile(JSON.stringify({ ...base, coarseScale: undefined }));
  assert.equal(legacy.coarseScale, undefined);
  assert.ok(validateModel(legacy));
  for (const bad of [0, 0.01, 2.01, "bad"]) {
    assert.throws(
      () => validateModel(parseModelFile(JSON.stringify({ ...base, coarseScale: bad }))),
      /residual scale/,
    );
  }
});

test("a real reference image skips the prompt-only feature teacher", (t) => {
  const file = path.join(__dirname, "..", "renders", "own-model-turbo.json");
  if (!fs.existsSync(file)) {
    t.skip("final candidate export not present");
    return;
  }
  const model = validateModel(parseModelFile(fs.readFileSync(file, "utf8")));
  const baseCount = expectedSpatialWeightCount(32, true, true);
  const raw = Buffer.from(model.weights, "base64");
  const stripped = {
    ...model,
    weights: raw.subarray(0, baseCount * 4).toString("base64"),
    weightCount: baseCount,
    textFeat: false,
    version: 7,
  };
  assert.ok(validateModel(stripped));
  const image = new Float32Array(32 * 32);
  for (let y = 8; y < 24; y += 1) for (let x = 8; x < 24; x += 1) image[y * 32 + x] = 1;
  const tokens = [1, 2, 3];
  const maxDiff = (a, b) => {
    let max = 0;
    for (let i = 0; i < a.length; i += 1) max = Math.max(max, Math.abs(a[i] - b[i]));
    return max;
  };
  const referenceWith = spatialForward(model, tokens, image, true);
  const referenceWithout = spatialForward(stripped, tokens, image, true);
  assert.ok(maxDiff(referenceWith, referenceWithout) < 1e-5, "real-reference builds must ignore the feature teacher");
  const textWith = spatialForward(model, tokens, undefined, true);
  const textWithout = spatialForward(stripped, tokens, undefined, true);
  assert.ok(maxDiff(textWith, textWithout) > 1e-3, "prompt-only builds must use the feature teacher");

  const scaled = { ...model, coarseScale: 0.9 };
  const promptScaled = spatialForward(scaled, tokens, undefined, true);
  assert.ok(maxDiff(textWith, promptScaled) > 1e-4, "prompt-only builds must use the exported coarse scale");
  const referenceScaled = spatialForward(scaled, tokens, image);
  const referenceBase = spatialForward(model, tokens, image);
  assert.ok(maxDiff(referenceBase, referenceScaled) < 1e-6, "reference builds must ignore the prompt residual scale");
});

test("a 32² mask is resampled to the 64² network input", () => {
  const mask = new Float32Array(32 * 32).fill(0);
  mask[8 * 32 + 8] = 1;
  const up = resampleViews(mask, 32, 1, 64);
  assert.equal(up.length, 64 * 64);
  assert.equal(up[16 * 64 + 16], 1);
  // A 2x nearest upsample expands one source cell to a 2x2 block.
  assert.equal(up.filter((value) => value > 0.5).length, 4);
});
