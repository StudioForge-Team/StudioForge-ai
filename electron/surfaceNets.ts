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
function placeOnSurface(positions: number[], field: Field, passes: number): void {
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
      const gx = (positions[index] + 0.5) * dims;
      const gy = positions[index + 1] * dims;
      const gz = (positions[index + 2] + 0.5) * dims;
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

export function meshFromField(
  field: Field,
  sampler: ColourSampler,
  label: string,
  options: { projection?: number; materialAt?: (x: number, y: number, z: number) => number } = {},
): MakerResult {
  const size = field.size;
  const values = field.values;
  const dims = size - 1;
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
        const px = (x + sx / crossings) / dims;
        const py = (y + sy / crossings) / dims;
        const pz = (z + sz / crossings) / dims;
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
  for (const count of componentTriangles.values()) if (count > largest) largest = count;
  const minimum = Math.max(64, Math.floor(largest * 0.002));
  if (componentTriangles.size > 1) {
    const kept: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      if ((componentTriangles.get(find(indices[i])) ?? 0) >= minimum) kept.push(indices[i], indices[i + 1], indices[i + 2]);
    }
    if (kept.length >= 3) replaceAll(indices, kept);
  }
  const triangles = indices.length / 3;
  if (!triangles) throw new Error("The model's surface could not be stitched.");
  if (triangles > MAX_TRIANGLES) throw new Error("too detailed");

  // Projection happens after stitching, because a collapsed face can only be detected once the
  // triangles exist. On a thin feature two vertices can converge onto the same crossing; that
  // degenerate triangle is worse than an unprojected vertex, so the pass is all-or-nothing.
  const passes = Math.max(0, Math.round(options.projection ?? 3));
  if (passes > 0) {
    const before = positions.slice();
    placeOnSurface(positions, field, passes);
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
    resolution: size,
    parts: 0,
    notes: [`Neural field meshed as a smooth surface (${size}³ field, ${triangles.toLocaleString()} triangles).`],
  };
}
