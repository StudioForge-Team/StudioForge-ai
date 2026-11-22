import { encodeGlb, type MakerResult } from "./meshMaker";
import type { ColourSampler, Field } from "./surfaceNets";

/**
 * Brick Maker meshing: cubes, with flat runs of faces merged into large quads.
 *
 * The block head predicts a coarse occupancy grid; this turns every cell boundary into a face and
 * merges neighbours that share a plane, so a wall is one quad rather than 256. Keeps the blocky
 * look the library has while staying well under the triangle budget.
 */

const MAX_TRIANGLES = 19_000;
const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

export function meshFromBlocks(field: Field, sampler: ColourSampler, label: string): MakerResult {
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
  const cells: number[] = [];
  const dim = 1 / size;
  const palette = new Set<string>();

  // Face shade by axis direction: top brightest, bottom darkest.
  const shadeFor = (axis: number, dir: number): number => (axis === 1 ? (dir > 0 ? 1 : 0.62) : 0.82);

  for (let axis = 0; axis < 3; axis += 1) {
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    for (const dir of [1, -1]) {
      for (let slice = 0; slice < size; slice += 1) {
        const mask = new Uint8Array(size * size);
        const cell = [0, 0, 0];
        const neighbour = [0, 0, 0];
        for (let a = 0; a < size; a += 1) {
          for (let b = 0; b < size; b += 1) {
            cell[axis] = slice; cell[u] = a; cell[v] = b;
            if (!solid(cell[0], cell[1], cell[2])) continue;
            neighbour[0] = cell[0]; neighbour[1] = cell[1]; neighbour[2] = cell[2];
            neighbour[axis] += dir;
            if (solid(neighbour[0], neighbour[1], neighbour[2])) continue;
            mask[a * size + b] = 1;
          }
        }
        // Greedy rectangles across the slice.
        for (let a = 0; a < size; a += 1) {
          for (let b = 0; b < size; b += 1) {
            if (!mask[a * size + b]) continue;
            let width = 1;
            while (b + width < size && mask[a * size + b + width]) width += 1;
            let height = 1;
            outer: while (a + height < size) {
              for (let step = 0; step < width; step += 1) {
                if (!mask[(a + height) * size + b + step]) break outer;
              }
              height += 1;
            }
            for (let ha = 0; ha < height; ha += 1) {
              for (let wb = 0; wb < width; wb += 1) mask[(a + ha) * size + b + wb] = 0;
            }
            const plane = (slice + (dir > 0 ? 1 : 0)) * dim;
            const u0 = a * dim, u1 = (a + height) * dim;
            const v0 = b * dim, v1 = (b + width) * dim;
            const corner = (uu: number, vv: number): [number, number, number] => {
              const point = [0, 0, 0];
              point[axis] = plane; point[u] = uu; point[v] = vv;
              return [point[0] - 0.5, point[1], point[2] - 0.5];
            };
            const p0 = corner(u0, v0);
            const p1 = corner(u1, v0);
            const p2 = corner(u1, v1);
            const p3 = corner(u0, v1);
            const centrePoint = [0, 0, 0];
            centrePoint[axis] = plane; centrePoint[u] = (u0 + u1) / 2; centrePoint[v] = (v0 + v1) / 2;
            const rgb = sampler(centrePoint[0], centrePoint[1], centrePoint[2]);
            const shade = shadeFor(axis, dir);
            const colour: [number, number, number] = [
              clamp01((rgb[0] / 255) * shade),
              clamp01((rgb[1] / 255) * shade),
              clamp01((rgb[2] / 255) * shade),
            ];
            palette.add(`${Math.round(rgb[0] / 8)},${Math.round(rgb[1] / 8)},${Math.round(rgb[2] / 8)}`);

            const normal = [0, 0, 0];
            normal[axis] = dir;
            const base = positions.length / 3;
            for (const point of [p0, p1, p2, p3]) {
              positions.push(point[0], point[1], point[2]);
              normals.push(normal[0], normal[1], normal[2]);
              colours.push(colour[0], colour[1], colour[2]);
            }
            // Outward winding: check the quad's normal against the face direction.
            const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2];
            const bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
            const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
            const outward = nx * normal[0] + ny * normal[1] + nz * normal[2] >= 0;
            if (outward) indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
            else indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
            cells.push(1);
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
    notes: [`Brick head: ${size}³ occupancy meshed into merged cubes.`],
  };
}
