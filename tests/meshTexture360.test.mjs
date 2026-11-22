import assert from "node:assert/strict";
import test from "node:test";
import { build360Atlas, encodeTextureMaps } from "../dist-electron/meshTexture.js";

function solid(width, height, [red, green, blue]) {
  const data = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const at = index * 4;
    data[at] = red;
    data[at + 1] = green;
    data[at + 2] = blue;
    data[at + 3] = 255;
  }
  return { width, height, data };
}

function pixel(atlas, x, y) {
  return Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
}

test("blends the four local views into one continuous 360 texture", () => {
  const size = 64;
  const atlas = build360Atlas(
    {
      front: solid(size, size, [235, 30, 25]),
      right: solid(size, size, [25, 220, 55]),
      back: solid(size, size, [235, 220, 35]),
      left: solid(size, size, [30, 55, 230]),
    },
    { columns: 400, rows: 200 },
  );
  const row = 100;
  const front = pixel(atlas, 200, row);
  const right = pixel(atlas, 300, row);
  const backLeftSeam = pixel(atlas, 0, row);
  const backRightSeam = pixel(atlas, 399, row);
  const left = pixel(atlas, 100, row);
  assert.ok(front[0] > 200 && front[1] < 60, `front should be red, got ${front}`);
  assert.ok(right[1] > 190 && right[0] < 60, `right should be green, got ${right}`);
  assert.ok(left[2] > 190 && left[0] < 60, `left should be blue, got ${left}`);
  assert.ok(backLeftSeam[0] > 200 && backLeftSeam[1] > 190, `back should be yellow, got ${backLeftSeam}`);
  const seamDelta = Math.max(...backLeftSeam.map((value, channel) => Math.abs(value - backRightSeam[channel])));
  assert.ok(seamDelta <= 4, `the wrap seam must stay continuous, got ${backLeftSeam} vs ${backRightSeam}`);
});

test("a missing side view blends the front and rear instead of leaving a stripe", () => {
  const size = 48;
  const atlas = build360Atlas(
    {
      front: solid(size, size, [235, 30, 25]),
      back: solid(size, size, [35, 55, 230]),
    },
    { columns: 240, rows: 120 },
  );
  const side = pixel(atlas, 180, 60);
  assert.ok(side[0] > 80 && side[2] > 80, `a missing side should blend both neighbours, got ${side}`);
  assert.ok(Math.abs(side[0] - side[2]) < 80, `the blend should not favour one view, got ${side}`);
});

test("encodes the 360 atlas with its matching normal map", () => {
  const size = 32;
  const maps = encodeTextureMaps(
    solid(size, size, [210, 45, 35]),
    {
      columns: 256,
      rows: 128,
      projection: "cylindrical",
      views360: {
        front: solid(size, size, [210, 45, 35]),
        back: solid(size, size, [210, 70, 40]),
        right: solid(size, size, [180, 40, 30]),
        left: solid(size, size, [180, 40, 30]),
      },
    },
  );
  assert.ok(maps);
  assert.equal(maps.base.subarray(1, 4).toString("ascii"), "PNG");
  assert.equal(maps.normal.subarray(1, 4).toString("ascii"), "PNG");
});
