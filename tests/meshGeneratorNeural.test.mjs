import assert from "node:assert/strict";
import test from "node:test";
import { orientTripoSR, smoothSculpt, symmetrizeDepth } from "../dist-electron/meshGeneratorNeural.js";

test("modeler smoothing relaxes a contour without flattening it away", () => {
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    1, 0, 1,
    0, 0, 1,
    0.5, 0.5, 0.5,
  ]);
  const indices = [0, 2, 1, 0, 3, 2, 0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4];
  smoothSculpt(positions, indices, 1);
  assert.ok(positions[13] < 0.5, "the apex should relax toward the body");
  assert.ok(positions.every(Number.isFinite));
});

test("fills the unseen depth half from the visible half", () => {
  // One row along the view ray: the visible front shape is at x=6..8, while x=2 is the
  // decoder's guessed rear blob. The half-depth centre is x=5.
  const density = new Float32Array([0, 0, 30, 0, 0, 30, 50, 70, 90]);
  assert.equal(symmetrizeDepth(density, [9, 1, 1], 25), true);
  assert.deepEqual(Array.from(density), [0, 0, 90, 70, 50, 30, 50, 70, 90]);
  assert.equal(symmetrizeDepth(new Float32Array(9), [9, 1, 1], 25), false);
});

test("the local TripoSR basis stands the mesh up and keeps the reference on the texture front", () => {
  // Raw axes: X is the reference view, Z is up. The app and the cylindrical texture wrap
  // expect Y up and the view on +Z (where frontAngle 0 puts the middle of the image).
  const positions = new Float32Array([
    1, 0, 0,
    0, 1, 0,
    0, 0, 1,
  ]);

  orientTripoSR(positions);

  assert.deepEqual(Array.from(positions), [
    0, 0, 1,
    1, 0, 0,
    0, 1, 0,
  ]);
});
