import { encodeGlb, type MakerResult } from "./meshMaker";
import type { ColourSampler, Field } from "./surfaceNets";

/**
 * Brick Maker meshing: one tile per exposed face of every cube.
 *
 * The old mesher merged runs of coplanar faces into large quads. That kept the triangle count
 * tiny, but it also erased the block grid: a wall, a seat or a chest lid became one flat panel,
 * which is not what a brick build is supposed to look like. Every face is now its own inset tile
 * with a recessed, darker joint behind it, so the finished surface reads as rows of cubes.
 *
 * The joint is two extra triangles per face. A face tile is 2 triangles, so a 24³ house of ~3,300
 * exposed faces lands near 13k triangles, inside the 19k budget; a finer build that does not fit
 * steps down a grid instead of dropping the block look.
 */

const MAX_TRIANGLES = 19_000;
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/** Face brightness by direction. Top brightest, underside darkest, the two side axes unequal. */
function faceShade(axis: number, dir: number): number {
  if (axis === 1) return dir > 0 ? 1 : 0.5;
  if (axis === 0) return dir > 0 ? 0.84 : 0.68;
  return dir > 0 ? 0.92 : 0.72;
}

/** Corner occlusion by neighbour count: 3 = open corner, 0 = wedged into a notch. */
const AO_SHADE = [0.55, 0.71, 0.86, 1];

/** Width of the groove between two tiles, as a fraction of one cube. */
const JOINT = 0.012;

/** Per-cube brightness so two neighbouring blocks never share exactly the same tone. */
function cubeTint(x: number, y: number, z: number): number {
  let hash = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647);
  hash = Math.imul(hash ^ (hash >>> 13), 1274126177);
  return 0.95 + 0.1 * (((hash ^ (hash >>> 16)) >>> 0) / 4294967296);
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
 * The old Brick ladder stepped a 128³ image volume down with nearest-neighbour `upsample`, which
 * point-samples one cell in eight and throws the rest of the silhouette away. Averaging keeps the
 * outline (a one-cell hole is out-voted, a thin bar keeps its share) before thresholding.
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
    const entries = wz[z];
    for (let y = 0; y < to; y += 1) {
      for (let x = 0; x < to; x += 1) {
        let sum = 0;
        for (const entry of entries) sum += yPass[x + y * to + entry.index * to * to] * entry.weight;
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
  options: { materialAt?: (x: number, y: number, z: number) => number; joint?: number } = {},
): MakerResult {
  const size = field.size;
  const values = field.values;
  const pad = 1;
  const side = size + pad * 2;
  const occupancy = new Uint8Array(side ** 3);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (values[x + y * size + z * size * size] > 0.5) occupancy[(x + pad) + (y + pad) * side + (z + pad) * side * side] = 1;
      }
    }
  }
  const solid = (x: number, y: number, z: number): boolean => {
    if (x < -pad || y < -pad || z < -pad || x >= size + pad || y >= size + pad || z >= size + pad) return false;
    return occupancy[(x + pad) + (y + pad) * side + (z + pad) * side * side] === 1;
  };

  const positions: number[] = [];
  const normals: number[] = [];
  const colours: number[] = [];
  const indices: number[] = [];
  const materials: number[] = [];
  const dim = 1 / size;
  const palette = new Set<string>();
  const cell: [number, number, number] = [0, 0, 0];
  const neighbour: [number, number, number] = [0, 0, 0];
  const point: [number, number, number] = [0, 0, 0];
  let faceCount = 0;

  /** Four corners, wound outward, with one colour per corner. */
  const emitQuad = (
    corners: Array<[number, number, number]>,
    quadColours: Array<[number, number, number]>,
    normal: [number, number, number],
    material: number,
  ): void => {
    const base = positions.length / 3;
    for (let corner = 0; corner < 4; corner += 1) {
      const position = corners[corner];
      positions.push(position[0], position[1], position[2]);
      normals.push(normal[0], normal[1], normal[2]);
      const colour = quadColours[corner];
      colours.push(colour[0], colour[1], colour[2]);
      materials.push(material);
    }
    const [p0, p1, , p3] = corners;
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
    const bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const outward = nx * normal[0] + ny * normal[1] + nz * normal[2] >= 0;
    if (outward) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };

  for (let axis = 0; axis < 3; axis += 1) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const dir of [1, -1]) {
      for (let slice = 0; slice < size; slice += 1) {
        for (let a = 0; a < size; a += 1) {
          for (let b = 0; b < size; b += 1) {
            cell[axis] = slice; cell[u] = a; cell[v] = b;
            if (!solid(cell[0], cell[1], cell[2])) continue;
            neighbour[0] = cell[0]; neighbour[1] = cell[1]; neighbour[2] = cell[2];
            neighbour[axis] += dir;
            if (solid(neighbour[0], neighbour[1], neighbour[2])) continue;

            // Occlusion of this face's four corners. The cell in front is empty (that is why the
            // face exists), so only its diagonal neighbours decide how dark the corner is.
            const corners: number[] = [];
            for (const [du, dv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
              const probe = (cu: number, cv: number): boolean => {
                point[0] = neighbour[0]; point[1] = neighbour[1]; point[2] = neighbour[2];
                point[u] += cu; point[v] += cv;
                return solid(point[0], point[1], point[2]);
              };
              const sideU = probe(du, 0);
              const sideV = probe(0, dv);
              const corner = probe(du, dv);
              corners.push(sideU && sideV ? 0 : 3 - (sideU ? 1 : 0) - (sideV ? 1 : 0) - (corner ? 1 : 0));
            }

            // Face centre in the sampler's 0..1 frame.
            point[axis] = (slice + (dir > 0 ? 1 : 0)) * dim;
            point[u] = (a + 0.5) * dim;
            point[v] = (b + 0.5) * dim;
            const rgb = sampler(point[0], point[1], point[2]);
            // The recipe's own surface code for this part. Without it the bake sees one material
            // for the whole build and paints a chest's steel bands and lock as more wood.
            const material = options.materialAt
              ? Math.max(0, Math.min(255, Math.round(options.materialAt(point[0], point[1], point[2]))))
              : 0;
            const tint = cubeTint(slice, a, b);
            palette.add(`${Math.round(rgb[0] / 8)},${Math.round(rgb[1] / 8)},${Math.round(rgb[2] / 8)}`);

            const normal: [number, number, number] = [0, 0, 0];
            normal[axis] = dir;
            const shade = faceShade(axis, dir) * tint;
            const baseColour: [number, number, number] = [
              clamp01((rgb[0] / 255) * shade),
              clamp01((rgb[1] / 255) * shade),
              clamp01((rgb[2] / 255) * shade),
            ];
            const tile = corners.map((ao) => {
              const light = AO_SHADE[ao];
              return [
                clamp01(baseColour[0] * light),
                clamp01(baseColour[1] * light),
                clamp01(baseColour[2] * light),
              ] as [number, number, number];
            });

            const plane = (slice + (dir > 0 ? 1 : 0)) * dim;
            const u0 = a * dim, u1 = (a + 1) * dim;
            const v0 = b * dim, v1 = (b + 1) * dim;
            const gap = dim * Math.max(0, Math.min(0.2, options.joint ?? JOINT));
            const at = (uu: number, vv: number, depth: number): [number, number, number] => {
              const out: [number, number, number] = [0, 0, 0];
              out[axis] = plane - dir * depth;
              out[u] = uu; out[v] = vv;
              return [out[0] - 0.5, out[1], out[2] - 0.5];
            };

            // The raised tile, inset on every side so the joint is visible between cubes.
            emitQuad(
              [
                at(u0 + gap, v0 + gap, 0),
                at(u1 - gap, v0 + gap, 0),
                at(u1 - gap, v1 - gap, 0),
                at(u0 + gap, v1 - gap, 0),
              ],
              tile,
              normal,
              material,
            );
            if (gap > 0) {
              // The recessed joint floor: dark, full cell size, one joint deep. Neighbouring floors
              // meet at the cell edge, so the gaps between four tiles read as one continuous grid.
              const jointColour: [number, number, number] = [
                clamp01(baseColour[0] * 0.42),
                clamp01(baseColour[1] * 0.42),
                clamp01(baseColour[2] * 0.42),
              ];
              emitQuad(
                [at(u0, v0, gap), at(u1, v0, gap), at(u1, v1, gap), at(u0, v1, gap)],
                [jointColour, jointColour, jointColour, jointColour],
                normal,
                material,
              );
            }
            faceCount += 1;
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
  return {
    glb: encodeGlb(
      new Float32Array(positions),
      new Float32Array(normals),
      new Float32Array(colours),
      new Uint32Array(indices),
      options.materialAt ? Uint8Array.from(materials) : undefined,
    ),
    triangles,
    quads: triangles / 2,
    vertices: positions.length / 3,
    size: { x: round(spanX * scale), y: round(spanY * scale), z: round(spanZ * scale) },
    subject: label,
    family: "ai",
    palette: [...palette].slice(0, 8),
    resolution: size,
    parts: 0,
    notes: [`Brick build: ${size}³ cubes, every one of ${faceCount.toLocaleString()} exposed faces a tile with a recessed joint, ${triangles.toLocaleString()} triangles.`],
  };
}
