import assert from "node:assert/strict";
import test from "node:test";
import { meshFromBlocks } from "../dist-electron/blockMesh.js";
import { availableStyles, generateOwnModel, setActiveModel } from "../dist-electron/ownVoxelModel.js";

function box(size, from, to) {
  const values = new Float32Array(size ** 3);
  for (let z = from; z < to; z += 1) {
    for (let y = from; y < to; y += 1) {
      for (let x = from; x < to; x += 1) values[x + y * size + z * size * size] = 1;
    }
  }
  return { size, values };
}

test("a solid cube meshes into six merged faces, not one quad per cell", () => {
  const size = 16;
  // A centred 6-cell cube, normalised to the same frame as the smooth mesher.
  const mesh = meshFromBlocks(box(size, 5, 11), () => [200, 100, 50], "a box");
  assert.equal(mesh.triangles, 12);
  assert.equal(mesh.vertices, 24);
  assert.equal(mesh.quads, 6);
  assert.ok(mesh.glb.length > 100);
  assert.ok(Math.abs(mesh.size.x - 1) < 0.01, `width ${JSON.stringify(mesh.size)}`);
  assert.ok(Math.abs(mesh.size.y - 1) < 0.01, `height ${JSON.stringify(mesh.size)}`);
});

test("an empty field is refused instead of producing an empty file", () => {
  assert.throws(() => meshFromBlocks({ size: 8, values: new Float32Array(512) }, () => [0, 0, 0], "nothing"));
});

test("styles come from the installed model's heads", () => {
  setActiveModel({
    trained: true,
    grid: 8,
    colourGrid: 4,
    hidden: 4,
    embed: 2,
    vocab: ["<unk>", "cube"],
    weights: "AAAA",
    heads: [{ style: "block", grid: 8, colourGrid: 4 }],
  });
  assert.deepEqual(availableStyles(), ["block"]);
  // A style the checkpoint has no head for is no longer an error: the prompt plan supplies the
  // shape instead, so every style still builds something deliberate.
  const smooth = generateOwnModel("a cube", "Balanced", "smooth");
  assert.ok(smooth.triangles > 100, `the plan-only fallback built ${smooth.triangles} triangles`);
  setActiveModel(null);
});
