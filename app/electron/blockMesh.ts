import { encodeGlb, type MakerResult } from "./meshMaker";
import type { ColourSampler, Field } from "./surfaceNets";

/**
 * Brick Maker meshing: a blocky occupancy grid, with runs of coplanar faces merged into large
 * quads.
 *
 * Merging is keyed by the face's material and quantised colour, not occupancy alone. A plain
 * greedy merge across a whole plane painted a chest's steel bands, lock and hinges as one sheet of
 * wood; keeping unlike faces apart preserves the parts while a wall still becomes one quad instead
 * of hundreds.
 */

const MAX_TRIANGLES = 19_000;
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/** Directional light for a flat panel: top brightest, bottom darkest, sides in between. */
function faceShade(axis: number, dir: number): number {
  if (axis === 1) return dir > 0 ? 1 : 0.62;
  return dir > 0 ? 0.86 : 0.78;
}

type Weight = { index: number; weight: number };

/** How much of every source cell falls inside each target cell along one axis. */
function axisWeights(from: number, to: number): Weight[][] {
  const table: Weight[][] = [];
  const span = from / to;
  for (let target = 0; target < to; target += 1) {
    const start = target * span;
    const end = start + span;
    const row: Weight[] = [];
    for (let source = Math.floor(start); source < Math.ceil(end); source += 1) {
      const overlap = Math.min(end, source + 1) - Math.max(start, source);
      if (overlap > 1e-9) row.push({ index: source, weight: overlap / span });
    }
    table.push(row);
  }
  return table;
}

/**
 * Area-average a volume onto a coarser grid.
 *
 * Point-sampling one cell in eight threw away most of the silhouette. Averaging keeps the outline
 * (a one-cell hole is out-voted, a thin bar keeps its share) before thresholding.
 */
function averageVolume(values: Float32Array, from: number, to: number): Float32Array {
  const wx = axisWeights(from, to);
  const wy = axisWeights(from, to);
  const wz = axisWeights(from, to);

  const xPass = new Float32Array(to * from * from);
  for (let z = 0; z < from; z += 1) {
    for (let y = 0; y < from; y += 1) {
      const row = y * from + z * from * from;
      for (let x = 0; x < to; x += 1) {
        let sum = 0;
        for (const entry of wx[x]) sum += values[entry.index + row] * entry.weight;
        xPass[x + y * to + z * to * from] = sum;
      }
    }
  }

  const yPass = new Float32Array(to * to * from);
  for (let z = 0; z < from; z += 1) {
    for (let y = 0; y < to; y += 1) {
      const entries = wy[y];
      for (let x = 0; x < to; x += 1) {
        let sum = 0;
        for (const entry of entries) sum += xPass[x + entry.index * to + z * to * from] * entry.weight;
        yPass[x + y * to + z * to * to] = sum;
      }
    }
  }

  const out = new Float32Array(to * to * to);
  for (let z = 0; z < to; z += 1) {
    for (let y = 0; y < to; y += 1) {
      for (let x = 0; x < to; x += 1) {
        let sum = 0;
        for (const entry of wz[z]) sum += yPass[x + y * to + entry.index * to * to] * entry.weight;
        out[x + y * to + z * to * to] = sum;
      }
    }
  }
  return out;
}

/**
 * Turn a density field into the occupancy grid a brick build is made of.
 *
 * A target larger than the field is ignored (there is no detail to invent). The threshold is below
 * one half on purpose: a sword's blade or a chair's leg is thinner than one brick at 16–32³, and a
 * 50% vote deletes exactly the parts that make the subject readable. A lone cell in a corner still
 * needs a quarter of its volume filled, so sensor noise cannot become a brick.
 */
export function blockOccupancy(field: Field, target: number, threshold = 0.26): Field {
  const from = field.size;
  const to = Math.max(4, Math.min(Math.floor(target), from));
  if (to === from) return field;
  const averaged = averageVolume(field.values, from, to);
  const out = new Float32Array(to ** 3);
  for (let index = 0; index < out.length; index += 1) out[index] = averaged[index] >= threshold ? 1 : 0;
  return { size: to, values: out };
}

export function meshFromBlocks(
  field: Field,
  sampler: ColourSampler,
  label: string,
  options: { materialAt?: (x: number, y: number, z: number) => number } = {},
): MakerResult {
  const size = field.size;
  const values = field.values;
  const solid = (x: number, y: number, z: number): boolean => {
    if (x < 0 || y < 0 || z < 0 || x >= size || y >= size || z >= size) return false;
    return values[x + y * size + z * size * size] > 0.5;
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  const materials: number[] = [];
  const dim = 1 / size;
  const palette = new Set<string>();
  const point: [number, number, number] = [0, 0, 0];
  const cell: [number, number, number] = [0, 0, 0];
  const neighbour: [number, number, number] = [0, 0, 0];
  let faceCount = 0;

  for (let axis = 0; axis < 3; axis += 1) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const dir of [1, -1]) {
      for (let slice = 0; slice < size; slice += 1) {
        // A key identifies every property a face must share before it can join a panel:
        // material code plus its quantised albedo. -1 means no face here.
        const keys = new Float64Array(size * size).fill(-1);
        for (let a = 0; a < size; a += 1) {
          for (let b = 0; b < size; b += 1) {
            cell[axis] = slice; cell[u] = a; cell[v] = b;
            if (!solid(cell[0], cell[1], cell[2])) continue;
            neighbour[0] = cell[0]; neighbour[1] = cell[1]; neighbour[2] = cell[2];
            neighbour[axis] += dir;
            if (solid(neighbour[0], neighbour[1], neighbour[2])) continue;

            // Face centre in the sampler's 0..1 frame.
            point[axis] = (slice + (dir > 0 ? 1 : 0)) * dim;
            point[u] = (a + 0.5) * dim;
            point[v] = (b + 0.5) * dim;
            const rgb = sampler(point[0], point[1], point[2]);
            const material = options.materialAt
              ? Math.max(0, Math.min(255, Math.round(options.materialAt(point[0], point[1], point[2]))))
              : 0;
            const qr = Math.round(rgb[0] / 8);
            const qg = Math.round(rgb[1] / 8);
            const qb = Math.round(rgb[2] / 8);
            keys[a * size + b] = material * 16_777_216 + qr * 65_536 + qg * 256 + qb;
            palette.add(`${qr},${qg},${qb}`);
          }
        }

        // Greedy rectangles over equal keys. Width first, then as many whole rows as match.
        for (let a = 0; a < size; a += 1) {
          for (let b = 0; b < size; b += 1) {
            const key = keys[a * size + b];
            if (key < 0) continue;
            let width = 1;
            while (b + width < size && keys[a * size + b + width] === key) width += 1;
            let height = 1;
            outer: while (a + height < size) {
              for (let step = 0; step < width; step += 1) {
                if (keys[(a + height) * size + b + step] !== key) break outer;
              }
              height += 1;
            }
            for (let ha = 0; ha < height; ha += 1) {
              for (let wb = 0; wb < width; wb += 1) keys[(a + ha) * size + b + wb] = -1;
            }

            const plane = (slice + (dir > 0 ? 1 : 0)) * dim;
            const u0 = a * dim, u1 = (a + height) * dim;
            const v0 = b * dim, v1 = (b + width) * dim;
            const corner = (uu: number, vv: number): [number, number, number] => {
              const out: [number, number, number] = [0, 0, 0];
              out[axis] = plane; out[u] = uu; out[v] = vv;
              return [out[0] - 0.5, out[1], out[2] - 0.5];
            };

            // Sample once at the centre: a merged panel is one flat colour, as before.
            point[axis] = plane;
            point[u] = (u0 + u1) / 2;
            point[v] = (v0 + v1) / 2;
            const rgb = sampler(point[0], point[1], point[2]);
            const material = options.materialAt
              ? Math.max(0, Math.min(255, Math.round(options.materialAt(point[0], point[1], point[2]))))
              : 0;
            const shade = faceShade(axis, dir);
            const colour: [number, number, number] = [
              clamp01((rgb[0] / 255) * shade),
              clamp01((rgb[1] / 255) * shade),
              clamp01((rgb[2] / 255) * shade),
            ];

            const normal: [number, number, number] = [0, 0, 0];
            normal[axis] = dir;
            const p0 = corner(u0, v0);
            const p1 = corner(u1, v0);
            const p2 = corner(u1, v1);
            const p3 = corner(u0, v1);
            const base = positions.length / 3;
            for (const position of [p0, p1, p2, p3]) {
              positions.push(position[0], position[1], position[2]);
              normals.push(normal[0], normal[1], normal[2]);
              colours.push(colour[0], colour[1], colour[2]);
              materials.push(material);
            }
            const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
            const bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
            const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
            const outward = nx * normal[0] + ny * normal[1] + nz * normal[2] >= 0;
            if (outward) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
            else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
            faceCount += height * width;
          }
        }
      }
    }
  }

  const triangles = indices.length / 3;
  if (!triangles) throw new Error("The model's surface was empty.");
  if (triangles > MAX_TRIANGLES) throw new Error("too detailed");

  // Same placement convention as the smooth mesher: unit longest side, centred on X/Z, on the floor.
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let index = 0; index < positions.length; index += 3) {
    minX = Math.min(minX, positions[index]);
    minY = Math.min(minY, positions[index + 1]);
    minZ = Math.min(minZ, positions[index + 2]);
    maxX = Math.max(maxX, positions[index]);
    maxY = Math.max(maxY, positions[index + 1]);
    maxZ = Math.max(maxZ, positions[index + 2]);
  }
  const spanX = maxX - minX, spanY = maxY - minY, spanZ = maxZ - minZ;
  const scale = 1 / Math.max(spanX, spanY, spanZ, 1e-6);
  const centreX = (minX + maxX) / 2;
  const centreZ = (minZ + maxZ) / 2;
  for (let index = 0; index < positions.length; index += 3) {
    positions[index] = (positions[index] - centreX) * scale;
    positions[index + 1] = (positions[index + 1] - minY) * scale;
    positions[index + 2] = (positions[index + 2] - centreZ) * scale;
  }
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const quads = triangles / 2;
  return {
    glb: encodeGlb(
      new Float32Array(positions),
      new Float32Array(normals),
      new Float32Array(colours),
      new Uint32Array(indices),
      options.materialAt ? Uint8Array.from(materials) : undefined,
    ),
    triangles,
    quads,
    vertices: positions.length / 3,
    size: { x: round(spanX * scale), y: round(spanY * scale), z: round(spanZ * scale) },
    subject: label,
    family: "ai",
    palette: [...palette].slice(0, 8),
    resolution: size,
    parts: 0,
    notes: [`Brick build: ${size}³ cubes, ${faceCount.toLocaleString()} exposed faces merged into ${quads.toLocaleString()} flat panels.`],
  };
}
