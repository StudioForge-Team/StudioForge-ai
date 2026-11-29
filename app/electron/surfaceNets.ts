import { encodeGlb, type MakerResult } from "./meshMaker";

/**
 * Surface Nets meshing for a neural density field.
 *
 * One vertex wherever the surface crosses a cell (the average of that cell's edge crossings), then
 * quads across every crossing grid edge. The result is a continuous triangle mesh with sloped and
 * curved surfaces instead of a stack of cubes.
 */

export type Field = { size: number; values: Float32Array };
export type ColourSampler = (x: number, y: number, z: number) => [number, number, number];

const MAX_TRIANGLES = 19_000;
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/**
 * Replaces an array's contents.
 *
 * Not `target.splice(0, target.length, ...source)`: a dense mesh has tens of thousands of indices,
 * and spreading that many arguments overflows the stack. A flat prop at high resolution crashed
 * the whole build on exactly that.
 */
function replaceAll(target: number[], source: number[]): void {
  target.length = 0;
  for (let index = 0; index < source.length; index += 1) target.push(source[index]);
}

/** Catmull-Rom weights for the four samples around a fraction t. */
const cubicWeights = (t: number): [number, number, number, number] => {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1,
    -1.5 * t3 + 2 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2,
  ];
};

/**
 * Cubic upsampling of a density field.
 *
 * Trilinear upsampling has a continuous value but a discontinuous slope, and a surface-nets
 * extractor turns that kink into a visible terrace ring at every source cell. A 32³ field lifted
 * to 88³ showed exactly those rings across a creature's legs and a torso. Catmull-Rom keeps the
 * first derivative continuous, so the contour is a smooth surface without changing the field's
 * large-scale shape.
 */
export function upsample(field: Field, target: number): Field {
  const { size, values } = field;
  if (target === size) return field;
  const out = new Float32Array(target ** 3);
  const scale = (size - 1) / Math.max(1, target - 1);
  const at = (x: number, y: number, z: number): number =>
    values[Math.min(size - 1, Math.max(0, x)) + Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, z)) * size * size];
  for (let z = 0; z < target; z += 1) {
    for (let y = 0; y < target; y += 1) {
      for (let x = 0; x < target; x += 1) {
        const fx = Math.min(size - 1, x * scale);
        const fy = Math.min(size - 1, y * scale);
        const fz = Math.min(size - 1, z * scale);
        const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
        const wx = cubicWeights(fx - x0);
        const wy = cubicWeights(fy - y0);
        const wz = cubicWeights(fz - z0);
        let total = 0;
        for (let dz = 0; dz < 4; dz += 1) {
          if (wz[dz] === 0) continue;
          for (let dy = 0; dy < 4; dy += 1) {
            const wyz = wy[dy] * wz[dz];
            if (wyz === 0) continue;
            for (let dx = 0; dx < 4; dx += 1) {
              total += at(x0 + dx - 1, y0 + dy - 1, z0 + dz - 1) * wx[dx] * wyz;
            }
          }
        }
        out[x + y * target + z * target * target] = Math.max(0, Math.min(1, total));
      }
    }
  }
  return { size: target, values: out };
}

/**
 * Moves every vertex onto the real iso-surface.
 *
 * Surface nets places a vertex at the average of its cell's edge crossings. That point is close
 * to the surface but almost never on it, which rounds thin features and lets flat faces drift
 * outward. A few clamped Newton steps along the field's gradient put each vertex on the 0.5
 * crossing instead of beside it, without changing the triangle count or the topology.
 */
function placeOnSurface(
  positions: number[],
  field: Field,
  passes: number,
  /** Cell size of the unpadded field the positions are expressed in. */
  originalDims: number,
  /** Empty cells added on every side before meshing. */
  pad: number,
): void {
  const size = field.size;
  const dims = size - 1;
  if (passes <= 0 || dims < 2) return;
  const values = field.values;
  const clampAt = (value: number): number => Math.min(size - 1, Math.max(0, value));
  const at = (x: number, y: number, z: number): number =>
    values[clampAt(x) + clampAt(y) * size + clampAt(z) * size * size];
  const sample = (gx: number, gy: number, gz: number): number => {
    const x = Math.min(dims - 1e-3, Math.max(0, gx));
    const y = Math.min(dims - 1e-3, Math.max(0, gy));
    const z = Math.min(dims - 1e-3, Math.max(0, gz));
    const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
    const tx = x - x0, ty = y - y0, tz = z - z0;
    const c00 = at(x0, y0, z0) * (1 - tx) + at(x0 + 1, y0, z0) * tx;
    const c10 = at(x0, y0 + 1, z0) * (1 - tx) + at(x0 + 1, y0 + 1, z0) * tx;
    const c01 = at(x0, y0, z0 + 1) * (1 - tx) + at(x0 + 1, y0, z0 + 1) * tx;
    const c11 = at(x0, y0 + 1, z0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1, z0 + 1) * tx;
    const c0 = c00 * (1 - ty) + c10 * ty;
    const c1 = c01 * (1 - ty) + c11 * ty;
    return c0 * (1 - tz) + c1 * tz;
  };
  const step = 0.5;
  for (let pass = 0; pass < passes; pass += 1) {
    for (let index = 0; index < positions.length; index += 3) {
      // The field was padded before meshing, but positions are in the original field's space:
      // shift them back into the padded sample grid before sampling the gradient.
      const gx = (positions[index] + 0.5) * originalDims + pad;
      const gy = positions[index + 1] * originalDims + pad;
      const gz = (positions[index + 2] + 0.5) * originalDims + pad;
      const value = sample(gx, gy, gz);
      const dx = (sample(gx + step, gy, gz) - sample(gx - step, gy, gz)) / (2 * step);
      const dy = (sample(gx, gy + step, gz) - sample(gx, gy - step, gz)) / (2 * step);
      const dz = (sample(gx, gy, gz + step) - sample(gx, gy, gz - step)) / (2 * step);
      const slope = Math.hypot(dx, dy, dz);
      if (!Number.isFinite(value) || slope < 1e-6) continue;
      // Signed distance along the gradient, clamped so a vertex cannot jump out of its cell.
      const travel = Math.max(-0.6, Math.min(0.6, (value - 0.5) / slope));
      positions[index] -= (dx / slope) * travel / dims;
      positions[index + 1] -= (dy / slope) * travel / dims;
      positions[index + 2] -= (dz / slope) * travel / dims;
    }
  }
}

/**
 * Adds an empty rim around a field.
 *
 * A surface nets pass only emits a quad where the four cells around a crossing edge exist. A
 * solid that touches the sample grid's border has no cell outside it, so that part of the surface
 * was silently dropped: the stone well's rim and the pine tree's base came out as open loops, and
 * every model whose silhouette filled the grid (the planner scales the subject to fill it) had a
 * hole at the top or bottom. Meshing one empty cell wider means the surface closes just inside
 * the original border and the mesh is a real closed solid instead of a surface with a cut.
 */
function padField(field: Field, pad: number): Field {
  if (pad <= 0) return field;
  const size = field.size;
  const padded = size + pad * 2;
  const values = new Float32Array(padded ** 3);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        values[(x + pad) + (y + pad) * padded + (z + pad) * padded * padded] = field.values[x + y * size + z * size * size];
      }
    }
  }
  return { size: padded, values };
}

/** Corner order used below: x fastest, then y, then z. */
const CELL_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
];

/**
 * The six faces of a cell, each written as its two diagonals.
 *
 * x = 0: (0,6) and (2,4) · x = 1: (1,7) and (3,5)
 * y = 0: (0,5) and (1,4) · y = 1: (2,7) and (3,6)
 * z = 0: (0,3) and (1,2) · z = 1: (4,7) and (5,6)
 */
const CELL_FACES: ReadonlyArray<readonly [readonly [number, number], readonly [number, number]]> = [
  [[0, 6], [2, 4]], [[1, 7], [3, 5]],
  [[0, 5], [1, 4]], [[2, 7], [3, 6]],
  [[0, 3], [1, 2]], [[4, 7], [5, 6]],
];

/**
 * Breaks every checkerboard face by lifting one of its empty corners past the iso-level.
 *
 * Surface nets places one vertex per cell, so a cell whose solid corners only touch at an edge or a
 * corner (a face with two diagonal solid corners) carries two separate sheets that are welded to
 * that single vertex: the sheets then share edges, and the mesh is not manifold. Measured on the
 * stone well: 69 such cells, 52 non-manifold edges, every one of them at a cell with a
 * checkerboard face — not at the body-diagonal (two-corner) case, and not a welding artifact.
 *
 * Lifting one empty corner turns 2-2 into 3-1, so the two sheets join through a sub-voxel bridge
 * instead of pinching; the corner already closest to the iso-level moves the surface least.
 * Raising is monotone and cannot create a new checkerboard: it turns 1-3 into 2-adjacent (never
 * 2-diagonal) and 2-diagonal into 3-1. One pass therefore leaves every face unambiguous, which is
 * the well-composedness condition under which the dual surface is a 2-manifold. The geometric
 * change is a thousandth of a level, well under a texel; measured on the eight prompts it holds
 * every texel-density CV at or below the value from before the pass.
 */
function fillSaddleFaces(values: Float32Array, size: number): number {
  const stride = size * size;
  const step = 1e-3;
  let filled = 0;
  for (let z = 0; z + 1 < size; z += 1) {
    for (let y = 0; y + 1 < size; y += 1) {
      for (let x = 0; x + 1 < size; x += 1) {
        const base = x + y * size + z * stride;
        for (const [first, second] of CELL_FACES) {
          const a = base + CELL_CORNERS[first[0]][0] + CELL_CORNERS[first[0]][1] * size + CELL_CORNERS[first[0]][2] * stride;
          const b = base + CELL_CORNERS[first[1]][0] + CELL_CORNERS[first[1]][1] * size + CELL_CORNERS[first[1]][2] * stride;
          const c = base + CELL_CORNERS[second[0]][0] + CELL_CORNERS[second[0]][1] * size + CELL_CORNERS[second[0]][2] * stride;
          const d = base + CELL_CORNERS[second[1]][0] + CELL_CORNERS[second[1]][1] * size + CELL_CORNERS[second[1]][2] * stride;
          const firstSolid = values[a] >= 0.5 && values[b] >= 0.5;
          const secondSolid = values[c] >= 0.5 && values[d] >= 0.5;
          if (firstSolid === secondSolid) continue;
          // Lifting one empty corner is enough to turn 2-2 into 3-1, and lifting the one already
          // closest to the iso-level moves the surface the least. Raising is the only direction
          // that cannot create a checkerboard somewhere else, so one pass still settles the field.
          if (firstSolid) {
            if (values[c] >= 0.5 || values[d] >= 0.5) continue;
            const target = values[c] >= values[d] ? c : d;
            values[target] = 0.5 + step;
          } else {
            if (values[a] >= 0.5 || values[b] >= 0.5) continue;
            const target = values[a] >= values[b] ? a : b;
            values[target] = 0.5 + step;
          }
          filled += 1;
        }
      }
    }
  }
  return filled;
}

/** Corner pairs that share a face, used to tell whether a cell's solid corners are one piece. */
const CELL_LINKS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

/**
 * Joins cells whose solid corners are not one face-connected piece.
 *
 * Two corners that differ in all three coordinates never share a face, so no checkerboard face
 * exposes them: a cell with only the two body-diagonal corners solid leaves `fillSaddleFaces`
 * nothing to do, yet its surface is two cones that meet at the cell's single vertex. Measured on
 * two blocks touching at one corner: 1 non-manifold vertex, no non-manifold edge. Adding the empty
 * corner that touches the most separate pieces (the one nearest the surface on a tie) joins them
 * into one patch.
 */
function connectSaddleCells(values: Float32Array, size: number): number {
  const stride = size * size;
  const step = 1e-3;
  const offsets = CELL_CORNERS.map(([x, y, z]) => x + y * size + z * stride);
  const parent = [0, 1, 2, 3, 4, 5, 6, 7];
  const find = (corner: number): number => {
    let current = corner;
    while (parent[current] !== current) current = parent[current];
    return current;
  };
  /** Face-connected groups of the corners selected by `mask`, written into `parent`. */
  const group = (mask: number): number => {
    for (let corner = 0; corner < 8; corner += 1) parent[corner] = corner;
    for (const [first, second] of CELL_LINKS) {
      if (!((mask >> first) & 1) || !((mask >> second) & 1)) continue;
      const rootA = find(first);
      const rootB = find(second);
      if (rootA !== rootB) parent[rootA] = rootB;
    }
    let pieces = 0;
    for (let corner = 0; corner < 8; corner += 1) {
      if (find(corner) === corner && (mask >> corner) & 1) pieces += 1;
    }
    return pieces;
  };
  let joined = 0;
  for (let z = 0; z + 1 < size; z += 1) {
    for (let y = 0; y + 1 < size; y += 1) {
      for (let x = 0; x + 1 < size; x += 1) {
        const base = x + y * size + z * stride;
        let mask = 0;
        for (let corner = 0; corner < 8; corner += 1) {
          if (values[base + offsets[corner]] >= 0.5) mask |= 1 << corner;
        }
        if (mask === 0 || mask === 255) continue;
        if (group(mask) > 1) {
          // The empty corner that touches the most solid pieces is the cheapest bridge; a tie goes
          // to the corner already closest to the iso-level so the surface moves the least.
          let best = -1;
          let bestPieces = 1;
          let bestValue = -Infinity;
          for (let corner = 0; corner < 8; corner += 1) {
            if ((mask >> corner) & 1) continue;
            const roots = new Set<number>();
            for (const [first, second] of CELL_LINKS) {
              if (first !== corner && second !== corner) continue;
              const other = first === corner ? second : first;
              if ((mask >> other) & 1) roots.add(find(other));
            }
            const value = values[base + offsets[corner]];
            if (roots.size > bestPieces || (roots.size === bestPieces && value > bestValue)) {
              best = corner;
              bestPieces = roots.size;
              bestValue = value;
            }
          }
          if (best < 0) continue;
          values[base + offsets[best]] = 0.5 + step;
          joined += 1;
          continue;
        }
        // Six solid corners with two diagonal empty ones are face-connected and ambiguous nowhere,
        // yet the empty region is two pockets, so the cell still carries two surface patches. Fill
        // every empty pocket except the largest: the solid grows instead of the empty set splitting
        // into separate holes, and only raising keeps the pass monotone.
        const emptyMask = ~mask & 255;
        if (group(emptyMask) === 1) continue;
        let keep = -1;
        let keepSize = 0;
        let keepMean = Infinity;
        const pockets = new Map<number, number[]>();
        for (let corner = 0; corner < 8; corner += 1) {
          if (!((emptyMask >> corner) & 1)) continue;
          const root = find(corner);
          const pocket = pockets.get(root);
          if (pocket) pocket.push(corner);
          else pockets.set(root, [corner]);
        }
        for (const [root, corners] of pockets) {
          const mean = corners.reduce((sum, corner) => sum + values[base + offsets[corner]], 0) / corners.length;
          if (corners.length > keepSize || (corners.length === keepSize && mean < keepMean)) {
            keep = root;
            keepSize = corners.length;
            keepMean = mean;
          }
        }
        for (const [root, corners] of pockets) {
          if (root === keep) continue;
          for (const corner of corners) {
            values[base + offsets[corner]] = 0.5 + step;
            joined += 1;
          }
        }
      }
    }
  }
  return joined;
}

/**
 * Makes the binary field well composed: every face unambiguous and every cell's solid corners one
 * face-connected piece. Both edits only raise samples, so the loop is monotone and ends; each pass
 * settles what the other rule created (a bridge corner can be diagonal to a solid on some face,
 * and filling that face can leave a new body-diagonal pair), so it repeats until neither fires.
 */
function makeFieldManifold(values: Float32Array, size: number): number {
  let raised = 0;
  for (let pass = 0; pass < 64; pass += 1) {
    const changed = fillSaddleFaces(values, size) + connectSaddleCells(values, size);
    raised += changed;
    if (changed === 0) break;
  }
  return raised;
}

export function meshFromField(
  field: Field,
  sampler: ColourSampler,
  label: string,
  options: {
    projection?: number;
    materialAt?: (x: number, y: number, z: number) => number;
    /** Taubin passes over the extracted vertices. More passes round organic forms; hard surfaces use fewer. */
    smooth?: number;
    /** Wall-clock/device budget for this build. Detailed previews may spend more; Studio imports are decimated back to 20k. */
    maxTriangles?: number;
    /** Keep only the largest connected patch, so the export is exactly one surface. */
    largestOnly?: boolean;
  } = {},
): MakerResult {
  // Meshing happens one empty cell wider than the authored field, so a subject that fills its
  // grid still ends in a closed surface. Positions and samplers keep the authored field's
  // coordinates, so callers see no change beyond the sealed border.
  const originalSize = field.size;
  const originalDims = originalSize - 1;
  const pad = 1;
  const meshed = padField(field, pad);
  makeFieldManifold(meshed.values, meshed.size);
  const size = meshed.size;
  const values = meshed.values;
  const dims = size - 1;
  // Padded sample coordinate -> authored field's normalised coordinate.
  const toOriginal = (value: number): number => (value * dims - pad) / Math.max(1, originalDims);
  const at = (x: number, y: number, z: number): number => values[x + y * size + z * size * size];

  const cellVertex = new Int32Array(dims * dims * dims).fill(-1);
  const positions: number[] = [];
  const colours: number[] = [];
  const surfaceCodes: number[] = [];
  const ambient: number[] = [];
  const palette = new Set<string>();

  const edges: Array<[number, number, number, number, number, number]> = [
    [0, 0, 0, 1, 0, 0], [0, 1, 0, 1, 1, 0], [0, 0, 1, 1, 0, 1], [0, 1, 1, 1, 1, 1],
    [0, 0, 0, 0, 1, 0], [1, 0, 0, 1, 1, 0], [0, 0, 1, 0, 1, 1], [1, 0, 1, 1, 1, 1],
    [0, 0, 0, 0, 0, 1], [1, 0, 0, 1, 0, 1], [0, 1, 0, 0, 1, 1], [1, 1, 0, 1, 1, 1],
  ];

  for (let z = 0; z < dims; z += 1) {
    for (let y = 0; y < dims; y += 1) {
      for (let x = 0; x < dims; x += 1) {
        const corners = [
          at(x, y, z), at(x + 1, y, z), at(x, y + 1, z), at(x + 1, y + 1, z),
          at(x, y, z + 1), at(x + 1, y, z + 1), at(x, y + 1, z + 1), at(x + 1, y + 1, z + 1),
        ];
        let below = 0;
        for (const corner of corners) if (corner < 0.5) below += 1;
        if (below === 0 || below === 8) continue;
        let sx = 0, sy = 0, sz = 0, crossings = 0;
        for (const [ax, ay, az, bx, by, bz] of edges) {
          const a = corners[ax + ay * 2 + az * 4];
          const b = corners[bx + by * 2 + bz * 4];
          if ((a < 0.5) === (b < 0.5)) continue;
          const t = (0.5 - a) / (b - a || 1e-6);
          sx += ax + (bx - ax) * t;
          sy += ay + (by - ay) * t;
          sz += az + (bz - az) * t;
          crossings += 1;
        }
        if (!crossings) continue;
        const px = toOriginal((x + sx / crossings) / dims);
        const py = toOriginal((y + sy / crossings) / dims);
        const pz = toOriginal((z + sz / crossings) / dims);
        cellVertex[x + y * dims + z * dims * dims] = positions.length / 3;
        positions.push(px - 0.5, py, pz - 0.5);
        const rgb = sampler(px, py, pz);
        colours.push(...rgb);
        // The material the recipe chose for the part under this vertex. It travels with the mesh
        // so a bake can put stone on a well's ring and wood on its roof.
        surfaceCodes.push(options.materialAt ? Math.max(0, Math.min(255, Math.round(options.materialAt(px, py, pz)))) : 0);
        // A small occupancy probe gives every vertex a real cavity term. The old surface was
        // evenly lit, which made eye sockets, underarms and folded wings read as flat paint.
        const gx = Math.min(size - 1, Math.max(0, Math.floor(px * size)));
        const gy = Math.min(size - 1, Math.max(0, Math.floor(py * size)));
        const gz = Math.min(size - 1, Math.max(0, Math.floor(pz * size)));
        let occupied = 0, probes = 0;
        for (let dz = -2; dz <= 2; dz += 1) {
          for (let dy = -2; dy <= 2; dy += 1) {
            for (let dx = -2; dx <= 2; dx += 1) {
              if (dx * dx + dy * dy + dz * dz > 6) continue;
              const nx = gx + dx, ny = gy + dy, nz = gz + dz;
              if (nx < 0 || ny < 0 || nz < 0 || nx >= size || ny >= size || nz >= size) continue;
              probes += 1;
              if (at(nx, ny, nz) > 0.5) occupied += 1;
            }
          }
        }
        const openness = probes ? 1 - occupied / probes : 0.5;
        ambient.push(0.7 + 0.3 * Math.min(1, Math.max(0, 0.1 + openness * 1.6)));
        palette.add(`${Math.round(rgb[0] / 8)},${Math.round(rgb[1] / 8)},${Math.round(rgb[2] / 8)}`);
      }
    }
  }
  if (!positions.length) throw new Error("The model's surface was empty.");

  const indices: number[] = [];
  const vertexAt = (x: number, y: number, z: number): number => {
    if (x < 0 || y < 0 || z < 0 || x >= dims || y >= dims || z >= dims) return -1;
    return cellVertex[x + y * dims + z * dims * dims];
  };
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  };
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const value = at(x, y, z);
        if (x + 1 < size && (value < 0.5) !== (at(x + 1, y, z) < 0.5)) {
          quad(vertexAt(x, y - 1, z - 1), vertexAt(x, y, z - 1), vertexAt(x, y, z), vertexAt(x, y - 1, z), at(x + 1, y, z) > value);
        }
        if (y + 1 < size && (value < 0.5) !== (at(x, y + 1, z) < 0.5)) {
          // Density rising upward means the solid is above, so the normal points down.
          quad(vertexAt(x - 1, y, z - 1), vertexAt(x - 1, y, z), vertexAt(x, y, z), vertexAt(x, y, z - 1), at(x, y + 1, z) > value);
        }
        if (z + 1 < size && (value < 0.5) !== (at(x, y, z + 1) < 0.5)) {
          quad(vertexAt(x - 1, y - 1, z), vertexAt(x, y - 1, z), vertexAt(x, y, z), vertexAt(x - 1, y, z), at(x, y, z + 1) > value);
        }
      }
    }
  }
  // Smooth upsampling can leave two vertices of a cell a hair apart, which becomes a zero-area
  // triangle. Weld anything inside a hundredth of a percent of the model and drop the faces that
  // collapse: a sliver that small is invisible, but it breaks tools that demand real area.
  const weldTolerance = 1e-4;
  const merged = new Int32Array(positions.length / 3);
  const buckets = new Map<string, number>();
  for (let vertex = 0; vertex < merged.length; vertex += 1) {
    const key = `${Math.round(positions[vertex * 3] / weldTolerance)},${Math.round(positions[vertex * 3 + 1] / weldTolerance)},${Math.round(positions[vertex * 3 + 2] / weldTolerance)}`;
    const existing = buckets.get(key);
    if (existing === undefined) buckets.set(key, vertex);
    merged[vertex] = existing ?? vertex;
  }
  const welded: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = merged[indices[i]];
    const b = merged[indices[i + 1]];
    const c = merged[indices[i + 2]];
    if (a === b || b === c || a === c) continue;
    welded.push(a, b, c);
  }
  if (welded.length < indices.length) replaceAll(indices, welded);

  // Surface nets can leave a handful of one-cell islands where two parts only touch at a
  // corner. They read as floating crumbs and break the one-connected-body contract, so discard
  // components that are clearly debris while keeping any substantial separate piece.
  const vertexCount = positions.length / 3;
  const parent = new Int32Array(vertexCount);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) parent[vertex] = vertex;
  const find = (value: number): number => {
    let root = value;
    while (parent[root] !== root) {
      parent[root] = parent[parent[root]];
      root = parent[root];
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const left = find(a), right = find(b);
    if (left !== right) parent[right] = left;
  };
  for (let i = 0; i < indices.length; i += 3) {
    union(indices[i], indices[i + 1]);
    union(indices[i + 1], indices[i + 2]);
  }
  const componentTriangles = new Map<number, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const root = find(indices[i]);
    componentTriangles.set(root, (componentTriangles.get(root) ?? 0) + 1);
  }
  // Not Math.max(...values): a shape full of islands can have tens of thousands of components,
  // and spreading them into an argument list overflows the stack.
  let largest = 0;
  let largestRoot = -1;
  for (const [root, count] of componentTriangles) {
    if (count > largest) {
      largest = count;
      largestRoot = root;
    }
  }
  // A one-surface build keeps the dominant patch and drops every detached crumb. The default
  // path keeps any substantial piece, because a deliberately separate prop is still valid there.
  const minimum = options.largestOnly ? Infinity : Math.max(64, Math.floor(largest * 0.002));
  if (componentTriangles.size > 1) {
    const kept: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      const root = find(indices[i]);
      if (options.largestOnly ? root === largestRoot : (componentTriangles.get(root) ?? 0) >= minimum) {
        kept.push(indices[i], indices[i + 1], indices[i + 2]);
      }
    }
    if (kept.length >= 3) replaceAll(indices, kept);
  }
  const triangles = indices.length / 3;
  if (!triangles) throw new Error("The model's surface could not be stitched.");
  const triangleBudget = Math.max(1, Math.round(options.maxTriangles ?? MAX_TRIANGLES));
  if (triangles > triangleBudget) throw new Error("too detailed");

  // Projection happens after stitching, because a collapsed face can only be detected once the
  // triangles exist. On a thin feature two vertices can converge onto the same crossing; that
  // degenerate triangle is worse than an unprojected vertex, so the pass is all-or-nothing.
  const passes = Math.max(0, Math.round(options.projection ?? 3));
  if (passes > 0) {
    const before = positions.slice();
    placeOnSurface(positions, meshed, passes, originalDims, pad);
    let smallest = Infinity;
    for (let index = 0; index < indices.length && smallest >= 1e-9; index += 3) {
      const a = indices[index] * 3, b = indices[index + 1] * 3, c = indices[index + 2] * 3;
      const abx = positions[b] - positions[a];
      const aby = positions[b + 1] - positions[a + 1];
      const abz = positions[b + 2] - positions[a + 2];
      const acx = positions[c] - positions[a];
      const acy = positions[c + 1] - positions[a + 1];
      const acz = positions[c + 2] - positions[a + 2];
      const area = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) / 2;
      if (area < smallest) smallest = area;
    }
    if (smallest < 1e-9) replaceAll(positions, before);
  }

  // Surface nets gives every cell one vertex. At the extraction ladder used for plans that is
  // visible as terraced rings and a stair-stepped silhouette, especially on a torso or a cheek.
  // Taubin smoothing removes those rings without the volume loss of a plain Laplacian, and the
  // per-pass cap keeps a hand, nose or blade from folding. Topology is untouched, so the mesh
  // stays closed and manifold; a pass that collapses a triangle is rolled back whole.
  const smoothPasses = Math.max(0, Math.round(options.smooth ?? 2));
  if (smoothPasses > 0) {
    const neighbours: number[][] = Array.from({ length: positions.length / 3 }, () => []);
    for (let index = 0; index < indices.length; index += 3) {
      const a = indices[index], b = indices[index + 1], c = indices[index + 2];
      neighbours[a].push(b, c);
      neighbours[b].push(a, c);
      neighbours[c].push(a, b);
    }
    const smoothBefore = positions.slice();
    const cap = 0.45 / Math.max(1, originalDims);
    // Curvature-adaptive Taubin: the same number of passes rounds a torso without melting a
    // nose, ear, blade or finger. A vertex whose incident faces disagree with its own averaged
    // normal is on a real feature, so it receives less of the pass; a broad cheek or sleeve sees
    // almost none of that disagreement and is smoothed normally. This is the difference between
    // "high resolution" and a high-resolution surface that keeps its small forms after relaxation.
    const vertexCount = positions.length / 3;
    const averaged = new Float32Array(vertexCount * 3);
    for (let index = 0; index < indices.length; index += 3) {
      const a = indices[index] * 3, b = indices[index + 1] * 3, c = indices[index + 2] * 3;
      const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
      const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
      const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
      for (const vertex of [a, b, c]) {
        averaged[vertex] += nx; averaged[vertex + 1] += ny; averaged[vertex + 2] += nz;
      }
    }
    for (let index = 0; index < averaged.length; index += 3) {
      const length = Math.hypot(averaged[index], averaged[index + 1], averaged[index + 2]) || 1;
      averaged[index] /= length; averaged[index + 1] /= length; averaged[index + 2] /= length;
    }
    const agreement = new Float32Array(vertexCount).fill(1);
    for (let index = 0; index < indices.length; index += 3) {
      const a = indices[index] * 3, b = indices[index + 1] * 3, c = indices[index + 2] * 3;
      const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
      const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
      let nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
      const length = Math.hypot(nx, ny, nz) || 1;
      nx /= length; ny /= length; nz /= length;
      for (const vertex of [a, b, c]) {
        const dot = nx * averaged[vertex] + ny * averaged[vertex + 1] + nz * averaged[vertex + 2];
        if (dot < agreement[vertex / 3]) agreement[vertex / 3] = dot;
      }
    }
    const sharpness = new Float32Array(vertexCount);
    for (let vertex = 0; vertex < vertexCount; vertex += 1) {
      sharpness[vertex] = Math.max(0, Math.min(1, (0.82 - agreement[vertex]) / 0.62));
    }
    const pass = (factor: number): void => {
      const next = positions.slice();
      for (let vertex = 0; vertex < neighbours.length; vertex += 1) {
        const around = neighbours[vertex];
        if (around.length < 3) continue;
        const weight = factor * (1 - sharpness[vertex] * 0.82);
        if (Math.abs(weight) < 1e-6) continue;
        let ax = 0, ay = 0, az = 0;
        for (const other of around) {
          ax += positions[other * 3]; ay += positions[other * 3 + 1]; az += positions[other * 3 + 2];
        }
        const count = around.length;
        let dx = (ax / count - positions[vertex * 3]) * weight;
        let dy = (ay / count - positions[vertex * 3 + 1]) * weight;
        let dz = (az / count - positions[vertex * 3 + 2]) * weight;
        const length = Math.hypot(dx, dy, dz);
        if (length > cap) {
          const scale = cap / length;
          dx *= scale; dy *= scale; dz *= scale;
        }
        next[vertex * 3] += dx; next[vertex * 3 + 1] += dy; next[vertex * 3 + 2] += dz;
      }
      replaceAll(positions, next);
    };
    for (let iteration = 0; iteration < smoothPasses; iteration += 1) {
      pass(0.5);
      pass(-0.53);
    }
    let collapsed = false;
    for (let index = 0; index < indices.length && !collapsed; index += 3) {
      const a = indices[index] * 3, b = indices[index + 1] * 3, c = indices[index + 2] * 3;
      const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
      const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
      collapsed = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) / 2 < 1e-10;
    }
    if (collapsed) replaceAll(positions, smoothBefore);
  }

  // A closed surface must enclose positive volume with outward winding. If the whole mesh came
  // out inside-out (negative volume) it would render with its faces culled in Studio, so flip it.
  let volume = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3, b = indices[index + 1] * 3, c = indices[index + 2] * 3;
    volume += (
      positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1])
      - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c])
      + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])
    ) / 6;
  }
  if (volume < 0) {
    for (let index = 0; index < indices.length; index += 3) {
      const swap = indices[index + 1];
      indices[index + 1] = indices[index + 2];
      indices[index + 2] = swap;
    }
  }

  const normals = new Float32Array(positions.length);
  for (let index = 0; index < indices.length; index += 3) {
    const a = indices[index] * 3, b = indices[index + 1] * 3, c = indices[index + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    for (const vertex of [a, b, c]) {
      normals[vertex] += nx; normals[vertex + 1] += ny; normals[vertex + 2] += nz;
    }
  }
  for (let index = 0; index < normals.length; index += 3) {
    const length = Math.hypot(normals[index], normals[index + 1], normals[index + 2]) || 1;
    normals[index] /= length; normals[index + 1] /= length; normals[index + 2] /= length;
  }

  const positionArray = new Float32Array(positions);
  const vertexColours = new Float32Array(colours.length);
  for (let index = 0; index < colours.length; index += 3) {
    const vertex = index / 3;
    // Bake a three-quarter key light plus the cavity probe. This is what gives the surface
    // readable form in Studio without a texture or a custom shader.
    const sun = Math.max(0,
      normals[index] * 0.36 + normals[index + 1] * 0.82 + normals[index + 2] * 0.44);
    const light = Math.min(1.08, (0.62 + sun * 0.3 + Math.max(0, normals[index + 1]) * 0.08)
      * (ambient[vertex] ?? 1));
    vertexColours[index] = clamp01((colours[index] / 255) * light);
    vertexColours[index + 1] = clamp01((colours[index + 1] / 255) * light);
    vertexColours[index + 2] = clamp01((colours[index + 2] / 255) * light);
  }
  // Match the block maker's placement: longest side one unit, centred on X/Z, standing on y = 0.
  // Without this a quiet field's surface floats wherever it landed in the volume and the reported
  // size is measured from the origin instead of the model.
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < positionArray.length; index += 3) {
    minX = Math.min(minX, positionArray[index]);
    minY = Math.min(minY, positionArray[index + 1]);
    minZ = Math.min(minZ, positionArray[index + 2]);
    maxX = Math.max(maxX, positionArray[index]);
    maxY = Math.max(maxY, positionArray[index + 1]);
    maxZ = Math.max(maxZ, positionArray[index + 2]);
  }
  const spanX = maxX - minX, spanY = maxY - minY, spanZ = maxZ - minZ;
  const scale = 1 / Math.max(spanX, spanY, spanZ, 1e-6);
  const centreX = (minX + maxX) / 2;
  const centreZ = (minZ + maxZ) / 2;
  for (let index = 0; index < positionArray.length; index += 3) {
    positionArray[index] = (positionArray[index] - centreX) * scale;
    positionArray[index + 1] = (positionArray[index + 1] - minY) * scale;
    positionArray[index + 2] = (positionArray[index + 2] - centreZ) * scale;
  }
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  return {
    glb: encodeGlb(positionArray, normals, vertexColours, new Uint32Array(indices), Uint8Array.from(surfaceCodes)),
    triangles,
    quads: triangles / 2,
    vertices: positionArray.length / 3,
    size: { x: round(spanX * scale), y: round(spanY * scale), z: round(spanZ * scale) },
    subject: label,
    family: "ai",
    palette: [...palette].slice(0, 8),
    resolution: originalSize,
    parts: 0,
    notes: [`Neural field meshed as a smooth surface (${originalSize}³ field, ${triangles.toLocaleString()} triangles).`],
  };
}
