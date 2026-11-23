import assert from "node:assert/strict";
import test from "node:test";
import { silhouetteFromImage, textureFromImage } from "../dist-electron/meshConditioning.js";

function image(width, height, paint) {
  const data = new Uint8Array(width * height * 4);
  paint((x, y) => {
    const at = (y * width + x) * 4;
    data[at] = 200;
    data[at + 1] = 30;
    data[at + 2] = 40;
    data[at + 3] = 255;
  });
  return { width, height, data };
}

test("a tall reference becomes a tall, centred silhouette", () => {
  const photo = image(64, 64, (paint) => {
    for (let y = 8; y < 48; y += 1) {
      for (let x = 26; x < 38; x += 1) paint(x, y);
    }
  });
  const conditioning = silhouetteFromImage(photo, 16);
  assert.ok(conditioning);
  assert.equal(conditioning.size, 16);
  assert.equal(conditioning.silhouette.length, 256);
  const columns = new Set();
  const rows = new Set();
  conditioning.silhouette.forEach((value, index) => {
    if (value < 0.5) return;
    columns.add(index % 16);
    rows.add(Math.floor(index / 16));
  });
  assert.ok(rows.size > columns.size * 2, `silhouette is not tall: ${columns.size} x ${rows.size}`);
  assert.ok(conditioning.tint && conditioning.tint[0] > 150 && conditioning.tint[1] < 80);
});

test("a reference also produces a compact 360° colour panorama", () => {
  const photo = image(64, 64, (paint) => {
    for (let y = 8; y < 48; y += 1) for (let x = 26; x < 38; x += 1) paint(x, y);
  });
  const texture = textureFromImage(photo, 8, 4);
  assert.equal(texture.width, 8);
  assert.equal(texture.height, 4);
  assert.equal(texture.values.length, 8 * 4 * 3);
  assert.ok(texture.values.every((value) => value >= 0 && value <= 1));
  assert.ok(texture.values[0] > texture.values[1], "the red material was not preserved");
});

test("a detached shadow does not become a second body", () => {
  const photo = image(64, 64, (paint) => {
    // The subject: a solid torso down the centre.
    for (let y = 10; y < 54; y += 1) for (let x = 24; x < 40; x += 1) paint(x, y);
    // A detached scrap near the corner, the kind a matte leaves behind.
    for (let y = 4; y < 10; y += 1) for (let x = 4; x < 10; x += 1) paint(x, y);
  });
  const conditioning = silhouetteFromImage(photo, 16);
  assert.ok(conditioning);
  // No silhouette cell should sit in the top-left quadrant where the scrap was.
  let scrap = 0;
  conditioning.silhouette.forEach((value, index) => {
    const row = Math.floor(index / 16);
    const column = index % 16;
    if (value >= 0.5 && row < 4 && column < 4) scrap += 1;
  });
  assert.equal(scrap, 0);
});

test("a full frame or a speck is not treated as a subject", () => {
  const opaque = image(32, 32, (paint) => {
    for (let y = 0; y < 32; y += 1) for (let x = 0; x < 32; x += 1) paint(x, y);
  });
  assert.equal(silhouetteFromImage(opaque, 16), null);
  assert.equal(silhouetteFromImage({ width: 32, height: 32, data: new Uint8Array(32 * 32 * 4) }, 16), null);
});
