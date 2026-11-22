import assert from "node:assert/strict";
import test from "node:test";
import { simplifyMeshToBudget } from "../dist-electron/meshSimplify.js";

function grid(size) {
  const positions = [];
  const indices = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) positions.push(x / (size - 1), y / (size - 1), 0);
  }
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const a = y * size + x;
      const b = a + 1;
      const c = a + size;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  return { positions, indices };
}

test("feature-preserving decimation reaches a hard triangle budget", async () => {
  const source = grid(40);
  const result = await simplifyMeshToBudget(source, 300);
  assert.ok(result.indices.length > 0);
  assert.ok(result.indices.length / 3 <= 300, `got ${result.indices.length / 3} triangles`);
  assert.equal(result.indices.length % 3, 0);
  assert.ok(result.positions.length / 3 <= source.positions.length / 3);
  assert.ok(result.positions.every(Number.isFinite));
  for (const index of result.indices) assert.ok(index < result.positions.length / 3);
});

test("a typed-array mesh keeps compact buffers through decimation", async () => {
  const source = grid(40);
  const result = await simplifyMeshToBudget(
    { positions: new Float32Array(source.positions), indices: new Uint32Array(source.indices) },
    300,
  );
  assert.ok(result.positions instanceof Float32Array);
  assert.ok(result.indices instanceof Uint32Array);
  assert.ok(result.indices.length / 3 <= 300);
  assert.ok(result.positions.every(Number.isFinite));
});

test("a mesh already under the budget is returned unchanged", async () => {
  const source = grid(8);
  assert.equal(source.indices.length / 3, 98);
  const result = await simplifyMeshToBudget(source, 300);
  assert.equal(result, source);
});
