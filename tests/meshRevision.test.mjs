import assert from "node:assert/strict";
import test from "node:test";
import { buildGeneratedMeshGlb } from "../dist-electron/meshGeneratorLocal.js";
import { scoreMeshShape } from "../dist-electron/meshRevision.js";

function mask(columns, rows) {
  const size = 32;
  const values = new Float32Array(size * size);
  for (let row = rows[0]; row < rows[1]; row += 1) {
    for (let column = columns[0]; column < columns[1]; column += 1) values[row * size + column] = 1;
  }
  return values;
}

test("a matching front silhouette scores above a mismatched one", () => {
  const built = buildGeneratedMeshGlb(
    { parts: [{ n: "body", s: "box", d: [5, 15, 5], p: [0, 7.5, 0], c: [0.6, 0.4, 0.2] }] },
    "Balanced",
  );
  const upright = scoreMeshShape(built.glb, mask([11, 21], [3, 29]), { parts: 1, triangles: built.triangles });
  const sideways = scoreMeshShape(built.glb, mask([2, 30], [14, 18]), { parts: 1, triangles: built.triangles });
  assert.ok(upright.iou > 0.35, `upright silhouette IoU was ${upright.iou}`);
  assert.ok(upright.score > sideways.score, `${upright.score} did not beat ${sideways.score}`);
});

test("without a reference the score still rewards a populated mesh", () => {
  const built = buildGeneratedMeshGlb(
    { parts: [{ n: "body", s: "sphere", d: [8, 8, 8], p: [0, 4, 0], c: [0.6, 0.4, 0.2] }] },
    "Balanced",
  );
  const score = scoreMeshShape(built.glb, null, { parts: 1, triangles: built.triangles });
  assert.ok(score.coverage > 0.1, `coverage was ${score.coverage}`);
  assert.ok(score.score > 0.25, `score was ${score.score}`);
});
