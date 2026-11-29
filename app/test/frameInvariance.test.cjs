const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const { SPATIAL_UNET } = require("../dist-electron/ownUnetWeights");
const { setActiveModel, generateOwnModel } = require("../dist-electron/ownVoxelModel");

const SIZE = 32;

// A snapshot of the legacy path, so a frame-less checkpoint is proven to keep one fixed model.
// The mesher has since changed twice on purpose: it stopped clipping a solid that fills its grid
// (surfaceNets.padField), which closed holes in every build, and it now bridges saddle cells
// (surfaceNets.fillSaddleFaces), which removed the last non-manifold edges. Both snapshots were
// re-taken after those changes; the sketch mask happens to contain no saddle cell, so its hash is
// unchanged, while the hull scene does.
// Re-taken after the model-quality pass gave the chair a ladder back and stretchers, and again
// after the 14,961-step public-corpus pass added short-prompt training and the texture colour
// prior. Re-taken once more for the texture fix that propagates the nearest planned part colour
// into empty plan cells, so a surface vertex can no longer inherit the old [188,190,188] fallback.
// Re-taken when the trained field became the only shape authority: a generated silhouette is no
// longer traced as a substitute, and the trained colour head supplies an unnamed surface.
// Re-taken after curvature-adaptive Taubin smoothing: the legacy hull now keeps its small
// features instead of relaxing every vertex equally, which is a deliberate mesher improvement.
// Re-taken again when uploaded-image builds moved from the 80³/104³ path to the same 128–144³
// extraction ladder as text builds and kept their depth-hull aspect ratio.
// The hash guards the legacy frame path against accidental change, not the recipe against
// deliberate ones.
const LEGACY_HULL = "aa62124567e81e385099ea8b33bfc15c7c8aa1def8538506f6ad03dd48ec0679";

const legacyModel = SPATIAL_UNET;
const centredModel = {
  ...SPATIAL_UNET,
  meta: { ...(SPATIAL_UNET.meta ?? {}), frame: "centred" },
};

function box(values, [x0, y0, z0], [x1, y1, z1]) {
  for (let z = z0; z < z1; z += 1) {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) values[x + y * SIZE + z * SIZE * SIZE] = 1;
    }
  }
  return values;
}

function sceneHull() {
  const values = new Array(SIZE ** 3).fill(0);
  box(values, [1, 1, 2], [12, 16, 10]);
  box(values, [1, 1, 2], [16, 7, 10]);
  return values;
}

function shift(values, [dx, dy, dz]) {
  const out = new Array(values.length).fill(0);
  for (let z = 0; z < SIZE; z += 1) {
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const nx = x + dx; const ny = y + dy; const nz = z + dz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= SIZE || ny >= SIZE || nz >= SIZE) continue;
        out[nx + ny * SIZE + nz * SIZE * SIZE] = values[x + y * SIZE + z * SIZE * SIZE];
      }
    }
  }
  return out;
}

function upscale(values, factor = 2) {
  const lo = [SIZE, SIZE, SIZE];
  const hi = [-1, -1, -1];
  for (let z = 0; z < SIZE; z += 1) {
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        if (values[x + y * SIZE + z * SIZE * SIZE] < 0.5) continue;
        lo[0] = Math.min(lo[0], x); lo[1] = Math.min(lo[1], y); lo[2] = Math.min(lo[2], z);
        hi[0] = Math.max(hi[0], x); hi[1] = Math.max(hi[1], y); hi[2] = Math.max(hi[2], z);
      }
    }
  }
  const out = new Array(values.length).fill(0);
  for (let z = lo[2]; z <= hi[2]; z += 1) {
    for (let y = lo[1]; y <= hi[1]; y += 1) {
      for (let x = lo[0]; x <= hi[0]; x += 1) {
        if (values[x + y * SIZE + z * SIZE * SIZE] < 0.5) continue;
        for (let dz = 0; dz < factor; dz += 1) {
          for (let dy = 0; dy < factor; dy += 1) {
            for (let dx = 0; dx < factor; dx += 1) {
              const nx = x * factor + dx; const ny = y * factor + dy; const nz = z * factor + dz;
              if (nx >= SIZE || ny >= SIZE || nz >= SIZE) continue;
              out[nx + ny * SIZE + nz * SIZE * SIZE] = 1;
            }
          }
        }
      }
    }
  }
  return out;
}

function maskAt(offsetX, offsetY) {
  const values = new Array(SIZE * SIZE).fill(0);
  for (let y = 0; y < 9; y += 1) for (let x = 0; x < 4; x += 1) values[(offsetY + y) * SIZE + offsetX + x] = 1;
  for (let y = 7; y < 9; y += 1) for (let x = 4; x < 8; x += 1) values[(offsetY + y) * SIZE + offsetX + x] = 1;
  return values;
}

function upscaleMask(mask, factor = 2) {
  const lo = [SIZE, SIZE];
  const hi = [-1, -1];
  for (let row = 0; row < SIZE; row += 1) {
    for (let column = 0; column < SIZE; column += 1) {
      if (mask[row * SIZE + column] < 0.5) continue;
      lo[0] = Math.min(lo[0], column); lo[1] = Math.min(lo[1], row);
      hi[0] = Math.max(hi[0], column); hi[1] = Math.max(hi[1], row);
    }
  }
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

function mirror(mask) {
  const out = [...mask];
  for (let row = 0; row < SIZE; row += 1) {
    for (let column = 0; column < SIZE; column += 1) out[row * SIZE + column] = mask[row * SIZE + (SIZE - 1 - column)];
  }
  return out;
}

function buildSketch(mask) {
  return generateOwnModel(
    "a wooden chair", "Balanced", "smooth",
    mask, undefined, undefined, undefined, [...mask, ...mask, ...mirror(mask)], null, 12345, false,
  );
}

function buildHull(hull, silhouette) {
  return generateOwnModel(
    "a zorblat monolith", "Balanced", "smooth",
    silhouette, undefined, undefined, hull, undefined, null, 12345, true,
  );
}

function digest(result) {
  return crypto.createHash("sha256").update(Buffer.from(result.glb)).digest("hex");
}

function differences(left, right) {
  const a = Buffer.from(left.glb);
  const b = Buffer.from(right.glb);
  const length = Math.min(a.length, b.length);
  let changed = Math.abs(a.length - b.length);
  for (let i = 0; i < length; i += 1) if (a[i] !== b[i]) changed += 1;
  return {
    glbBytes: changed,
    vertices: left.vertices - right.vertices,
    size: [left.size.x - right.size.x, left.size.y - right.size.y, left.size.z - right.size.z],
  };
}

test("a legacy checkpoint reproduces its trained-only hull output byte for byte", () => {
  setActiveModel(legacyModel);
  const hull = buildHull(sceneHull(), maskAt(3, 4));
  assert.equal(digest(hull), LEGACY_HULL, "legacy hull output changed");
});

test("an empty trained field fails clearly instead of substituting a silhouette", () => {
  setActiveModel(legacyModel);
  assert.throws(
    () => generateOwnModel(
      "a zorblat monolith", "Balanced", "smooth",
      maskAt(3, 4), undefined, undefined, undefined, undefined, null, 12345, false,
    ),
    /trained 3D model returned an empty shape/,
    "an empty prediction was silently replaced by a generated silhouette",
  );
});

test("a centred checkpoint builds the same model for the sketch as drawn, translated and rescaled", (t) => {
  setActiveModel(centredModel);
  const drawn = buildSketch(maskAt(3, 4));
  const translated = buildSketch(maskAt(9, 9));
  const rescaled = buildSketch(upscaleMask(maskAt(3, 4), 2));
  t.diagnostic(`sketch translated diff ${JSON.stringify(differences(drawn, translated))}`);
  t.diagnostic(`sketch rescaled   diff ${JSON.stringify(differences(drawn, rescaled))}`);
  assert.equal(digest(translated), digest(drawn), "a translated sketch changed the model");
  assert.equal(digest(rescaled), digest(drawn), "a rescaled sketch changed the model");
  assert.equal(drawn.vertices, translated.vertices);
});

test("a centred checkpoint builds the same model for a scene moved or scaled in the volume", (t) => {
  setActiveModel(centredModel);
  const base = sceneHull();
  const drawn = buildHull(base, maskAt(3, 4));
  const moved = buildHull(shift(base, [6, 4, 8]), maskAt(3, 4));
  const scaled = buildHull(upscale(base, 2), maskAt(3, 4));
  t.diagnostic(`hull translated diff ${JSON.stringify(differences(drawn, moved))}`);
  t.diagnostic(`hull rescaled   diff ${JSON.stringify(differences(drawn, scaled))}`);
  assert.equal(digest(moved), digest(drawn), "a translated scene changed the model");
  assert.equal(digest(scaled), digest(drawn), "a rescaled scene changed the model");
});

test("without the canonical frame the same inputs do move the model (the rule is what fixes it)", () => {
  setActiveModel(legacyModel);
  const base = sceneHull();
  const drawn = buildHull(base, maskAt(3, 4));
  const moved = buildHull(shift(base, [6, 4, 8]), maskAt(3, 4));
  assert.notEqual(digest(moved), digest(drawn), "the legacy path is expected to keep its frame dependence");
});
