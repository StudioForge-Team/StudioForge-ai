const test = require("node:test");
const assert = require("node:assert/strict");

const { spatialForward } = require("../dist-electron/ownUnetInference");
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

test("a 32² mask is resampled to the 64² network input", () => {
  const mask = new Float32Array(32 * 32).fill(0);
  mask[8 * 32 + 8] = 1;
  const up = resampleViews(mask, 32, 1, 64);
  assert.equal(up.length, 64 * 64);
  assert.equal(up[16 * 64 + 16], 1);
  // A 2x nearest upsample expands one source cell to a 2x2 block.
  assert.equal(up.filter((value) => value > 0.5).length, 4);
});
