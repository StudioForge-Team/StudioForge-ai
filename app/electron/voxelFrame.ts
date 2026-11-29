/**
 * The app side of the one voxel-frame rule.
 *
 * The authority is `app/trainer/train_anywhere.py::canonical_volume`: the occupied box is moved to
 * the middle of the grid, its longest side is scaled to the same inner margin the corpus voxeliser
 * uses, the aspect ratio is preserved, and sampling is nearest-neighbour. Training data, focus
 * targets, held-out scoring and export all run that Python function.
 *
 * The packaged app has no Python at inference time, so this module is the same rule bound for the
 * app's input volumes and view masks - not a second design: every constant (the four-cell margin,
 * the half-cell sampling offset, numpy's round-half-to-even for the target size) is copied from
 * that function, and `test/voxelFrame.test.cjs` runs the Python function on the same inputs and
 * fails if the two outputs ever disagree. `test/frameInvariance.test.cjs` fails if a build stops
 * going through this module.
 *
 * A legacy or frame-less checkpoint predates the rule, so it must never pass through here: the
 * inference path calls these only when the installed checkpoint records the centred frame.
 */

export const FRAME_LEGACY = "legacy";
export const FRAME_CENTRED = "centred";

/** The frame a checkpoint records. Anything else (including absent) is the library's own frame. */
export function frameOf(model: { meta?: { frame?: string } } | null | undefined): string {
  return model?.meta?.frame === FRAME_CENTRED ? FRAME_CENTRED : FRAME_LEGACY;
}

/**
 * numpy's `rint`: round half to even. `Math.round(2.5)` is 3, numpy gives 2, and a one-cell
 * difference in the target size would move every sampled cell.
 */
function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  if (fraction < 0.5) return floor;
  if (fraction > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Map a cubic voxel grid into the canonical centred/scaled frame.
 *
 * Solid means `>= 0.5`, the same threshold the trainer's bool cast sees after its occupancy is
 * binarised. An empty volume stays empty. A length that is not a cube is returned unchanged so a
 * malformed input cannot crash a build.
 */
export function canonicalVolume(values: ArrayLike<number>, size?: number): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = Number(values[i]);
  const side = Math.round(Math.cbrt(values.length));
  const grid = size ?? side;
  if (!Number.isInteger(grid) || grid < 4 || grid ** 3 !== values.length) return out;

  const lo = [grid, grid, grid];
  const hi = [-1, -1, -1];
  for (let z = 0; z < grid; z += 1) {
    for (let y = 0; y < grid; y += 1) {
      for (let x = 0; x < grid; x += 1) {
        if (Number(values[x + y * grid + z * grid * grid]) < 0.5) continue;
        if (x < lo[0]) lo[0] = x;
        if (x > hi[0]) hi[0] = x;
        if (y < lo[1]) lo[1] = y;
        if (y > hi[1]) hi[1] = y;
        if (z < lo[2]) lo[2] = z;
        if (z > hi[2]) hi[2] = z;
      }
    }
  }
  out.fill(0);
  if (hi[0] < 0) return out;

  // One scale for the volume: the longest side fills the inner margin, so the aspect is kept.
  const extent = [hi[0] - lo[0] + 1, hi[1] - lo[1] + 1, hi[2] - lo[2] + 1];
  const inner = Math.max(1, grid - 4);
  const scale = inner / Math.max(extent[0], extent[1], extent[2]);
  const target = extent.map((length) => Math.max(1, roundHalfEven(length * scale)));
  const start = target.map((length) => Math.floor((grid - length) / 2));
  const source = [0, 0, 0];
  for (let tz = 0; tz < target[2]; tz += 1) {
    source[2] = lo[2] + Math.min(extent[2] - 1, Math.floor(((tz + 0.5) * extent[2]) / target[2]));
    for (let ty = 0; ty < target[1]; ty += 1) {
      source[1] = lo[1] + Math.min(extent[1] - 1, Math.floor(((ty + 0.5) * extent[1]) / target[1]));
      for (let tx = 0; tx < target[0]; tx += 1) {
        source[0] = lo[0] + Math.min(extent[0] - 1, Math.floor(((tx + 0.5) * extent[0]) / target[0]));
        const value = Number(values[source[0] + source[1] * grid + source[2] * grid * grid]);
        if (value >= 0.5) out[(start[0] + tx) + (start[1] + ty) * grid + (start[2] + tz) * grid * grid] = 1;
      }
    }
  }
  return out;
}

/**
 * The same rule for square view masks. Each view is framed by its own outline, which is how the
 * app already crops a reference before conditioning; applying the rule to every channel keeps a
 * translated, rescaled or mirrored view on the same cells as the front one.
 */
export function canonicalViews(values: ArrayLike<number>, size: number, channels = 1): Float32Array {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = Number(values[i]);
  const plane = size * size;
  if (!Number.isInteger(size) || size < 4 || !Number.isInteger(channels) || channels < 1
    || values.length !== plane * channels) return out;

  for (let channel = 0; channel < channels; channel += 1) {
    const base = channel * plane;
    const lo = [size, size];
    const hi = [-1, -1];
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        if (Number(values[base + row * size + column]) < 0.5) continue;
        if (column < lo[0]) lo[0] = column;
        if (column > hi[0]) hi[0] = column;
        if (row < lo[1]) lo[1] = row;
        if (row > hi[1]) hi[1] = row;
      }
    }
    out.fill(0, base, base + plane);
    if (hi[0] < 0) continue;
    const extent = [hi[0] - lo[0] + 1, hi[1] - lo[1] + 1];
    const inner = Math.max(1, size - 4);
    const scale = inner / Math.max(extent[0], extent[1]);
    const target = extent.map((length) => Math.max(1, roundHalfEven(length * scale)));
    const start = target.map((length) => Math.floor((size - length) / 2));
    for (let ty = 0; ty < target[1]; ty += 1) {
      const sourceRow = lo[1] + Math.min(extent[1] - 1, Math.floor(((ty + 0.5) * extent[1]) / target[1]));
      for (let tx = 0; tx < target[0]; tx += 1) {
        const sourceColumn = lo[0] + Math.min(extent[0] - 1, Math.floor(((tx + 0.5) * extent[0]) / target[0]));
        if (Number(values[base + sourceRow * size + sourceColumn]) < 0.5) continue;
        out[base + (start[1] + ty) * size + (start[0] + tx)] = 1;
      }
    }
  }
  return out;
}

/**
 * Resample square view masks (one or three channels) to another side length.
 *
 * A 64³ checkpoint consumes 64² silhouettes, while the reference painter and older
 * callers still hand the app 32² or 96² masks. Nearest-neighbour resampling preserves the
 * hard mask edges the trainer used; it does not invent new silhouette detail.
 */
export function resampleViews(
  values: ArrayLike<number>,
  size: number,
  channels: number,
  target: number,
): Float32Array {
  const out = new Float32Array(target * target * channels);
  if (!Number.isInteger(size) || size < 1 || !Number.isInteger(target) || target < 1
    || !Number.isInteger(channels) || channels < 1 || values.length !== size * size * channels) return out;
  if (size === target) {
    for (let i = 0; i < values.length; i += 1) out[i] = Number(values[i]);
    return out;
  }
  for (let channel = 0; channel < channels; channel += 1) {
    const inputBase = channel * size * size;
    const outputBase = channel * target * target;
    for (let y = 0; y < target; y += 1) {
      const sourceY = Math.min(size - 1, Math.floor(((y + 0.5) * size) / target));
      for (let x = 0; x < target; x += 1) {
        const sourceX = Math.min(size - 1, Math.floor(((x + 0.5) * size) / target));
        out[outputBase + y * target + x] = Number(values[inputBase + sourceY * size + sourceX]);
      }
    }
  }
  return out;
}
