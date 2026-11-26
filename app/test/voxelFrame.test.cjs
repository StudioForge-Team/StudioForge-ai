const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const { canonicalVolume, canonicalViews, frameOf } = require("../dist-electron/voxelFrame");

const SIZE = 32;

function box(size, [x0, y0, z0], [x1, y1, z1]) {
  const values = new Array(size ** 3).fill(0);
  for (let z = z0; z < z1; z += 1) {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) values[x + y * size + z * size * size] = 1;
    }
  }
  return values;
}

function bounds(values, size) {
  const lo = [size, size, size];
  const hi = [-1, -1, -1];
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (values[x + y * size + z * size * size] < 0.5) continue;
        lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); lo[2] = Math.min(lo[2], z);
        hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); hi[2] = Math.max(hi[2], z);
      }
    }
  }
  return { lo, hi, extent: [hi[0] - lo[0] + 1, hi[1] - lo[1] + 1, hi[2] - lo[2] + 1] };
}

function shift(values, size, [dx, dy, dz]) {
  const out = new Array(values.length).fill(0);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const nx = x + dx; const ny = y + dy; const nz = z + dz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
        out[nx + ny * size + nz * size * size] = values[x + y * size + z * size * size];
      }
    }
  }
  return out;
}

/** Exact block upscale of the occupied box, placed at lo * factor like the trainer's test. */
function upscale(values, size, factor = 2) {
  const { lo, hi } = bounds(values, size);
  const out = new Array(values.length).fill(0);
  for (let z = lo[2]; z <= hi[2]; z += 1) {
    for (let y = lo[1]; y <= hi[1]; y += 1) {
      for (let x = lo[0]; x <= hi[0]; x += 1) {
        if (values[x + y * size + z * size * size] < 0.5) continue;
        for (let dz = 0; dz < factor; dz += 1) {
          for (let dy = 0; dy < factor; dy += 1) {
            for (let dx = 0; dx < factor; dx += 1) {
              const nx = x * factor + dx; const ny = y * factor + dy; const nz = z * factor + dz;
              if (nx >= size || ny >= size || nz >= size) continue;
              out[nx + ny * size + nz * size * size] = 1;
            }
          }
        }
      }
    }
  }
  return out;
}

function maskFromCells(cells) {
  const values = new Array(SIZE * SIZE).fill(0);
  for (const [x, y] of cells) values[y * SIZE + x] = 1;
  return values;
}

function sketchCells(offsetX = 0, offsetY = 0) {
  const cells = [];
  for (let y = 0; y < 9; y += 1) for (let x = 0; x < 4; x += 1) cells.push([offsetX + x, offsetY + y]);
  for (let y = 7; y < 9; y += 1) for (let x = 4; x < 8; x += 1) cells.push([offsetX + x, offsetY + y]);
  return cells;
}

function upscaleMask(mask, factor = 2) {
  const { lo, hi } = maskBounds(mask);
  const out = new Array(mask.length).fill(0);
  for (let row = lo[1]; row <= hi[1]; row += 1) {
    for (let column = lo[0]; column <= hi[0]; column += 1) {
      if (mask[row * SIZE + column] < 0.5) continue;
      for (let dy = 0; dy < factor; dy += 1) {
        for (let dx = 0; dx < factor; dx += 1) {
          const x = column * factor + dx;
          const y = row * factor + dy;
          if (x >= SIZE || y >= SIZE) continue;
          out[y * SIZE + x] = 1;
        }
      }
    }
  }
  return out;
}

function maskBounds(mask) {
  const lo = [SIZE, SIZE];
  const hi = [-1, -1];
  for (let row = 0; row < SIZE; row += 1) {
    for (let column = 0; column < SIZE; column += 1) {
      if (mask[row * SIZE + column] < 0.5) continue;
      lo[0] = Math.min(lo[0], column); lo[1] = Math.min(lo[1], row);
      hi[0] = Math.max(hi[0], column); hi[1] = Math.max(hi[1], row);
    }
  }
  return { lo, hi };
}

function sameArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

test("the canonical frame centres the occupied box and fills the trainer's inner margin", () => {
  const raw = box(SIZE, [4, 5, 6], [10, 12, 14]);
  const canon = canonicalVolume(raw);
  const { lo, hi, extent } = bounds(canon, SIZE);
  assert.equal(extent[2], 28, "longest side fills the four-cell inner margin of a 32 grid");
  // 6x7x8 keeps its aspect ratio, scaled by 28/8 = 3.5: 21, 24.5 and 28, where numpy rounds the
  // half to the even 24.
  assert.deepEqual(extent, [21, 24, 28]);
  assert.deepEqual(lo, [Math.floor((SIZE - extent[0]) / 2), Math.floor((SIZE - extent[1]) / 2), 2]);
  assert.deepEqual(hi, [lo[0] + extent[0] - 1, lo[1] + extent[1] - 1, 29]);
});

test("a translated or exactly rescaled volume canonicalises onto the same cells", () => {
  const raw = box(SIZE, [4, 5, 6], [10, 12, 14]);
  const canon = canonicalVolume(raw);
  assert.ok(sameArray(canon, canonicalVolume(shift(raw, SIZE, [6, 7, 8]))), "translation");
  assert.ok(sameArray(canon, canonicalVolume(upscale(raw, SIZE, 2))), "exact 2x rescale");
  // Two cells of margin stay empty on every side.
  assert.equal(bounds(canon, SIZE).lo[0] >= 2, true);
});

test("an empty volume stays empty and a non-cubic input is passed through", () => {
  assert.ok(canonicalVolume(new Array(SIZE ** 3).fill(0)).every((value) => value === 0));
  const flat = [1, 0, 1, 0];
  assert.deepEqual([...canonicalVolume(flat)], flat);
});

test("the target size rounds half to even, exactly like numpy's rint", () => {
  // 8 grid -> inner 4; a 5x1x8 box gives 5 * 4/8 = 2.5, which numpy rounds to 2 (not 3).
  const raw = box(8, [1, 1, 0], [6, 2, 8]);
  const { extent } = bounds(canonicalVolume(raw, 8), 8);
  assert.deepEqual(extent, [2, 1, 4]);
});

test("view masks use the same rule, so a shifted, scaled or mirrored view lands on the same cells", () => {
  const drawn = maskFromCells(sketchCells(3, 4));
  const moved = maskFromCells(sketchCells(9, 9));
  const scaled = upscaleMask(drawn);
  const canon = canonicalViews(drawn, SIZE);
  assert.ok(sameArray(canon, canonicalViews(moved, SIZE)), "translation");
  assert.ok(sameArray(canon, canonicalViews(scaled, SIZE)), "exact 2x rescale");
  assert.equal(JSON.stringify([...canon]).includes("1"), true);

  const stack = [...drawn, ...scaled, ...drawn.map((value, index) => drawn[(SIZE - 1 - (index % SIZE)) + Math.floor(index / SIZE) * SIZE])];
  const stackViews = canonicalViews(stack, SIZE, 3);
  for (let channel = 0; channel < 3; channel += 1) {
    const plane = stackViews.slice(channel * SIZE * SIZE, (channel + 1) * SIZE * SIZE);
    assert.ok(sameArray(plane, canonicalViews(stack.slice(channel * SIZE * SIZE, (channel + 1) * SIZE * SIZE), SIZE)), `channel ${channel} framed on its own outline`);
  }
});

test("only a checkpoint that records the centred frame opts into the rule", () => {
  assert.equal(frameOf({ meta: { frame: "centred" } }), "centred");
  assert.equal(frameOf({ meta: {} }), "legacy");
  assert.equal(frameOf({}), "legacy");
  assert.equal(frameOf(null), "legacy");
  assert.equal(frameOf({ meta: { frame: "legacy" } }), "legacy");
});

function pythonPath() {
  const candidate = path.join(__dirname, "..", "trainer", "runtime", "python.exe");
  if (process.platform === "win32" && fs.existsSync(candidate)) return candidate;
  for (const name of ["python3", "python"]) {
    const probe = spawnSync(name, ["-c", "print(1)"], { encoding: "utf8" });
    if (probe.status === 0) return name;
  }
  return "";
}

test("the app binding reproduces trainer/train_anywhere.py::canonical_volume exactly", (t) => {
  const python = pythonPath();
  if (!python) {
    t.skip("no Python interpreter available to run the trainer's reference implementation");
    return;
  }
  const cases = [
    { size: 32, values: box(SIZE, [4, 5, 6], [10, 12, 14]) },
    { size: 32, values: box(SIZE, [0, 0, 0], [2, 9, 3]) },
    { size: 8, values: box(8, [1, 1, 0], [6, 2, 8]) },
  ];
  const script = [
    "import json, sys, os",
    "sys.path.insert(0, os.getcwd())",
    "import numpy as np",
    "import train_anywhere as data",
    "cases = json.load(sys.stdin)",
    "out = []",
    "for case in cases:",
    "    size = case['size']",
    "    occ = np.array(case['values'], dtype=np.uint8).reshape(size, size, size).astype(bool)",
    "    canon, _ = data.canonical_volume(occ)",
    "    out.append([int(v) for v in canon.astype(np.uint8).ravel()])",
    "json.dump(out, sys.stdout)",
  ].join("\n");
  const run = spawnSync(python, ["-c", script], {
    cwd: path.join(__dirname, "..", "trainer"),
    input: JSON.stringify(cases),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(run.status, 0, run.stderr || "the reference implementation failed to run");
  const reference = JSON.parse(run.stdout);
  cases.forEach((entry, index) => {
    const mine = [...canonicalVolume(entry.values, entry.size)];
    const theirs = reference[index];
    assert.equal(mine.length, theirs.length);
    for (let i = 0; i < mine.length; i += 1) {
      if (mine[i] !== theirs[i]) assert.fail(`case ${index} differs from the trainer at cell ${i}`);
    }
  });
});
