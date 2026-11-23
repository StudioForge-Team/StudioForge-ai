import assert from "node:assert/strict";
import test from "node:test";
import { buildWrapAtlas } from "../dist-electron/meshTexture.js";

test("does not copy central front artwork onto the hidden back", () => {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      const face = x >= 12 && x <= 19 && y >= 8 && y <= 23;
      data[at] = face ? 8 : 40;
      data[at + 1] = face ? 8 : 190;
      data[at + 2] = face ? 8 : 60;
      data[at + 3] = 255;
    }
  }
  const atlas = buildWrapAtlas(
    { width: size, height: size, data },
    { columns: 128, rows: 64, backBody: true },
  );
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const front = pixel(64, 32);
  assert.ok(front[0] < 40 && front[1] < 40 && front[2] < 40, `the central face belongs on the front, got ${front}`);
  for (const x of [0, 1, 126, 127]) {
    const back = pixel(x, 32);
    assert.ok(back[1] > 100, `the hidden back should use the green silhouette material, got ${back}`);
    assert.ok(back[0] < 100, `the hidden back must not repeat the dark front artwork, got ${back}`);
  }
  const backColours = new Set();
  for (let x = 0; x < 12; x += 1) {
    for (let y = 0; y < 64; y += 2) backColours.add(pixel(x, y).join(","));
  }
  assert.ok(backColours.size > 8, `the hidden back needs surface detail, got ${backColours.size} shades`);
});
