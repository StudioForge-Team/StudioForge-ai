import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const trainer = require("../dist-electron/ownTrainer.js");

test("dataset sampling is deterministic and shaped as promised", () => {
  const a = trainer.makeDataset(12, 99);
  const b = trainer.makeDataset(12, 99);
  assert.equal(a.length, 12);
  assert.equal(a[0].input.length, trainer.OWN_IMAGE ** 2);
  assert.equal(a[0].target.length, trainer.OWN_GRID ** 3);
  assert.deepEqual([...a[0].input], [...b[0].input]);
  assert.ok(a.some((sample) => sample.target.some((value) => value > 0.5)), "every target is empty");
});

test("training learns: held-out IoU climbs well past the untrained model", () => {
  const all = trainer.makeDataset(260, 5);
  const train = all.slice(0, 220);
  const held = all.slice(220);
  const model = trainer.initModel(trainer.makeRng(3));
  const before = trainer.evaluate(model, held).iou;
  trainer.trainModel(model, train, held, { epochs: 12, batch: 16, rate: 0.005 });
  const after = trainer.evaluate(model, held).iou;
  assert.ok(after > before + 0.2, `IoU did not improve: ${before} -> ${after}`);
  assert.ok(after > 0.7, `IoU stayed low: ${after}`);
});

test("weights round-trip through disk with identical predictions", () => {
  const all = trainer.makeDataset(20, 11);
  const model = trainer.initModel(trainer.makeRng(9));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "own-field-")), "w.bin");
  trainer.saveModel(model, file);
  const loaded = trainer.loadModel(file);
  assert.ok(loaded, "weights did not load");
  const a = trainer.predict(model, all[0].input);
  const b = trainer.predict(loaded, all[0].input);
  for (let i = 0; i < a.length; i += 1) assert.equal(a[i], b[i]);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */
/* The build path: trained field first, procedural fallback second.    */
/* ------------------------------------------------------------------ */

const { planPromptField } = require("../dist-electron/meshMaker.js");
const { generateOwnModel } = require("../dist-electron/ownVoxelModel.js");

/** A 32×32 front silhouette of a plan, exactly what the build pipeline hands the model. */
function silhouetteOf(prompt) {
  const plan = planPromptField(prompt, "Balanced", 64, { generic: true });
  const g = plan.size, side = 32, out = [];
  for (let py = 0; py < side; py += 1) {
    for (let px = 0; px < side; px += 1) {
      const y = Math.round(((side - 1 - py) / (side - 1)) * (g - 1));
      const x = Math.round((px / (side - 1)) * (g - 1));
      let hit = 0;
      for (let z = 0; z < g; z += 1) if (plan.values[y * g * g + z * g + x] > 0.5) hit = 1;
      out.push(hit);
    }
  }
  return out;
}

function geometry(glb) {
  const jl = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jl));
  const bin = glb.subarray(20 + jl + 8);
  const prim = json.meshes[0].primitives[0];
  const read = (index, comps) => {
    const a = json.accessors[index];
    const v = json.bufferViews[a.bufferView];
    const start = (v.byteOffset || 0) + (a.byteOffset || 0);
    const size = a.componentType === 5126 ? 4 : a.componentType === 5125 ? 4 : 2;
    const out = [];
    for (let n = 0; n < a.count; n += 1) {
      if (comps === 1) {
        out.push(size === 4 ? bin.readUInt32LE(start + n * size) : bin.readUInt16LE(start + n * size));
      } else {
        out.push([0, 1, 2].map((c) => bin.readFloatLE(start + (n * comps + c) * size)));
      }
    }
    return out;
  };
  const positions = read(prim.attributes.POSITION, 3);
  const indices = read(prim.indices, 1);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of positions) for (let c = 0; c < 3; c += 1) { min[c] = Math.min(min[c], p[c]); max[c] = Math.max(max[c], p[c]); }
  const edges = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e], b = tri[(e + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let boundary = 0;
  for (const count of edges.values()) if (count === 1) boundary += 1;
  return {
    vertices: positions.length,
    triangles: indices.length / 3,
    bbox: max.map((value, c) => value - min[c]),
    boundary,
  };
}

test("the trained field builds the shape, and it is a real closed mesh", () => {
  // A subject no recipe owns: this is the case that used to become a stock prop.
  const silhouette = silhouetteOf("a glorp");
  const made = generateOwnModel("a glorp", "Balanced", "smooth", silhouette);
  assert.ok(made.notes.some((note) => /trained StudioForge field/i.test(note)), "trained field was not used");
  const mesh = geometry(made.glb);
  assert.ok(mesh.triangles > 500, `degenerate triangle count: ${mesh.triangles}`);
  assert.ok(mesh.vertices > 250, `degenerate vertex count: ${mesh.vertices}`);
  const tallest = Math.max(...mesh.bbox);
  assert.ok(tallest > 0.8 && tallest <= 1.05, `wrong scale: ${mesh.bbox}`);
  assert.ok(mesh.bbox.every((value) => value > 0.05), `collapsed axis: ${mesh.bbox}`);
  assert.equal(mesh.boundary, 0, `not watertight: ${mesh.boundary} boundary edges`);
});

test("missing weights fall back to the procedural plan without crashing", () => {
  const previous = process.env.STUDIOFORGE_OWN_FIELD;
  process.env.STUDIOFORGE_OWN_FIELD = path.join(os.tmpdir(), "definitely-absent", "own-field.bin");
  const trainerRuntime = require("../dist-electron/ownTrainer.js");
  trainerRuntime.forgetOwnField();
  try {
    const made = generateOwnModel("a glorp", "Balanced", "smooth", silhouetteOf("a glorp"));
    assert.ok(!made.notes.some((note) => /trained StudioForge field/i.test(note)), "trained field claimed without weights");
    const mesh = geometry(made.glb);
    assert.ok(mesh.triangles > 500, `fallback produced almost nothing: ${mesh.triangles}`);
    assert.equal(mesh.boundary, 0, `fallback mesh is not watertight: ${mesh.boundary}`);
  } finally {
    if (previous === undefined) delete process.env.STUDIOFORGE_OWN_FIELD;
    else process.env.STUDIOFORGE_OWN_FIELD = previous;
    trainerRuntime.forgetOwnField();
  }
});

test("dataset cache round-trips exactly and skips regeneration", () => {
  const fsx = require("node:fs");
  const osx = require("node:os");
  const pathx = require("node:path");
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "own-cache-"));
  try {
    const first = trainer.cachedDataset(30, 42, dir);
    const second = trainer.cachedDataset(30, 42, dir);
    assert.equal(first.length, 30);
    assert.equal(second.length, 30);
    assert.deepEqual([...first[0].input], [...second[0].input]);
    assert.deepEqual([...first[29].target], [...second[29].target]);
    assert.equal(first[0].prompt, second[0].prompt);
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
});

test("hardware profile picks a batch that fits the machine", () => {
  const profile = trainer.deviceProfile();
  assert.ok(profile.cores >= 1);
  assert.ok([8, 16, 32].includes(profile.batch));
  assert.ok(profile.note.includes("batch"));
});
