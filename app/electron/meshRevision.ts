/**
 * Scoring for the multi-step mesh pipeline.
 *
 * A build is not accepted just because it finished. The draft and its revision are projected
 * onto a front silhouette and compared with the reference mask; the candidate with the better
 * silhouette and structure is carried into the texture passes. With no reference, completeness
 * and projected coverage keep the comparison from rewarding an empty or flat mesh.
 */

export type ShapeScore = {
  score: number;
  iou: number;
  coverage: number;
  parts: number;
  triangles: number;
};

function glbJson(glb: Buffer): { json: any; bin: Buffer } | null {
  try {
    const jsonLength = glb.readUInt32LE(12);
    const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
    const binStart = 20 + jsonLength + 8;
    return { json, bin: glb.subarray(binStart) };
  } catch {
    return null;
  }
}

type Primitive = { positions: Float32Array; indices: Uint32Array | null };

function primitivesOf(glb: Buffer): Primitive[] {
  const parsed = glbJson(glb);
  if (!parsed) return [];
  const { json, bin } = parsed;
  const out: Primitive[] = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const positionIndex = primitive?.attributes?.POSITION;
      if (typeof positionIndex !== "number") continue;
      const accessor = json.accessors?.[positionIndex];
      const view = json.bufferViews?.[accessor?.bufferView];
      if (!accessor || !view || accessor.type !== "VEC3") continue;
      const count = Number(accessor.count);
      if (!Number.isFinite(count) || count <= 0) continue;
      const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
      const stride = view.byteStride ?? 12;
      const values = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        values[index * 3] = bin.readFloatLE(start + index * stride);
        values[index * 3 + 1] = bin.readFloatLE(start + index * stride + 4);
        values[index * 3 + 2] = bin.readFloatLE(start + index * stride + 8);
      }
      let indices: Uint32Array | null = null;
      if (typeof primitive.indices === "number") {
        const indexAccessor = json.accessors?.[primitive.indices];
        const indexView = json.bufferViews?.[indexAccessor?.bufferView];
        if (indexAccessor && indexView) {
          const indexStart = (indexView.byteOffset ?? 0) + (indexAccessor.byteOffset ?? 0);
          const indexCount = Number(indexAccessor.count);
          indices = new Uint32Array(indexCount);
          for (let index = 0; index < indexCount; index += 1) {
            indices[index] = indexAccessor.componentType === 5125
              ? bin.readUInt32LE(indexStart + index * 4)
              : indexAccessor.componentType === 5123
                ? bin.readUInt16LE(indexStart + index * 2)
                : bin.readUInt8(indexStart + index);
          }
        }
      }
      out.push({ positions: values, indices });
    }
  }
  return out;
}

function boundingBox(all: Primitive[]): { minX: number; maxX: number; minY: number; maxY: number } | null {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const { positions } of all) {
    for (let index = 0; index < positions.length; index += 3) {
      const x = positions[index], y = positions[index + 1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? { minX, maxX, minY, maxY } : null;
}

function occupancyFromMesh(all: Primitive[], size: number): Uint8Array | null {
  const bounds = boundingBox(all);
  if (!bounds) return null;
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
  const span = Math.max(spanX, spanY);
  const originX = (bounds.minX + bounds.maxX) / 2 - span / 2;
  const originY = (bounds.minY + bounds.maxY) / 2 - span / 2;
  const mask = new Uint8Array(size * size);
  const put = (x: number, y: number) => {
    const column = Math.min(size - 1, Math.max(0, Math.floor(((x - originX) / span) * size)));
    // The reference is stored with the first row at the top; the mesh's +Y is up.
    const row = Math.min(size - 1, Math.max(0, size - 1 - Math.floor(((y - originY) / span) * size)));
    mask[row * size + column] = 1;
  };
  for (const primitive of all) {
    const { positions, indices } = primitive;
    const count = positions.length / 3;
    const triangleCount = indices ? Math.floor(indices.length / 3) : Math.floor(count / 3);
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const a = (indices ? indices[triangle * 3] : triangle * 3) * 3;
      const b = (indices ? indices[triangle * 3 + 1] : triangle * 3 + 1) * 3;
      const c = (indices ? indices[triangle * 3 + 2] : triangle * 3 + 2) * 3;
      if (a + 2 >= positions.length || b + 2 >= positions.length || c + 2 >= positions.length) continue;
      const ax = positions[a], ay = positions[a + 1];
      const bx = positions[b], by = positions[b + 1];
      const cx = positions[c], cy = positions[c + 1];
      if (![ax, ay, bx, by, cx, cy].every(Number.isFinite)) continue;
      const lowX = Math.min(ax, bx, cx), highX = Math.max(ax, bx, cx);
      const lowY = Math.min(ay, by, cy), highY = Math.max(ay, by, cy);
      const minColumn = Math.max(0, Math.floor(((lowX - originX) / span) * size));
      const maxColumn = Math.min(size - 1, Math.ceil(((highX - originX) / span) * size));
      const minRow = Math.max(0, size - 1 - Math.ceil(((highY - originY) / span) * size));
      const maxRow = Math.min(size - 1, size - 1 - Math.floor(((lowY - originY) / span) * size));
      const edge = (x1: number, y1: number, x2: number, y2: number, x: number, y: number): number =>
        (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1);
      const area = edge(ax, ay, bx, by, cx, cy);
      for (let row = minRow; row <= maxRow; row += 1) {
        for (let column = minColumn; column <= maxColumn; column += 1) {
          const x = originX + ((column + 0.5) / size) * span;
          const y = originY + ((size - row - 0.5) / size) * span;
          const inside = area === 0
            ? true
            : Math.sign(edge(ax, ay, bx, by, x, y)) === Math.sign(area)
              && Math.sign(edge(bx, by, cx, cy, x, y)) === Math.sign(area)
              && Math.sign(edge(cx, cy, ax, ay, x, y)) === Math.sign(area);
          if (inside) mask[row * size + column] = 1;
        }
      }
      put(ax, ay); put(bx, by); put(cx, cy);
    }
  }
  return mask;
}

function occupancyFromReference(reference: ArrayLike<number>, sourceSize: number, size: number): Uint8Array | null {
  const source = Math.max(1, Math.floor(sourceSize));
  let minRow = source, maxRow = -1, minColumn = source, maxColumn = -1;
  for (let row = 0; row < source; row += 1) {
    for (let column = 0; column < source; column += 1) {
      if (reference[row * source + column] < 0.5) continue;
      if (row < minRow) minRow = row;
      if (row > maxRow) maxRow = row;
      if (column < minColumn) minColumn = column;
      if (column > maxColumn) maxColumn = column;
    }
  }
  if (maxRow < minRow || maxColumn < minColumn) return null;
  const spanRow = Math.max(1, maxRow - minRow + 1);
  const spanColumn = Math.max(1, maxColumn - minColumn + 1);
  const span = Math.max(spanRow, spanColumn);
  const originRow = (minRow + maxRow + 1) / 2 - span / 2;
  const originColumn = (minColumn + maxColumn + 1) / 2 - span / 2;
  const mask = new Uint8Array(size * size);
  for (let row = 0; row < size; row += 1) {
    const sourceRow = Math.floor(originRow + ((row + 0.5) / size) * span);
    for (let column = 0; column < size; column += 1) {
      const sourceColumn = Math.floor(originColumn + ((column + 0.5) / size) * span);
      if (sourceRow < 0 || sourceColumn < 0 || sourceRow >= source || sourceColumn >= source) continue;
      if (reference[sourceRow * source + sourceColumn] >= 0.5) mask[row * size + column] = 1;
    }
  }
  return mask;
}

/**
 * Structural score used to choose between a draft and its revision. `bias` is a deliberate
 * preference (a recognised plan starts ahead) and is not enough to save a badly mismatched
 * silhouette.
 */
export function scoreMeshShape(
  glb: Buffer,
  reference?: ArrayLike<number> | null,
  options: { parts?: number; triangles?: number; bias?: number; referenceSize?: number } = {},
): ShapeScore {
  const triangles = options.triangles ?? 0;
  const parts = options.parts ?? 0;
  const bias = options.bias ?? 0;
  const grid = 24;
  const meshMask = occupancyFromMesh(primitivesOf(glb), grid);
  let coverage = 0;
  let iou = 0;
  if (meshMask) {
    for (const cell of meshMask) if (cell) coverage += 1;
    coverage /= grid * grid;
    if (reference && reference.length) {
      const referenceMask = occupancyFromReference(reference, options.referenceSize ?? Math.round(Math.sqrt(reference.length)), grid);
      if (referenceMask) {
        let intersection = 0, union = 0;
        for (let index = 0; index < meshMask.length; index += 1) {
          const a = meshMask[index] === 1;
          const b = referenceMask[index] === 1;
          if (a && b) intersection += 1;
          if (a || b) union += 1;
        }
        iou = union > 0 ? intersection / union : 0;
      }
    }
  }
  const completeness = Math.min(1, parts / 12);
  const density = Math.min(1, triangles / 2500);
  const score = reference && reference.length
    ? iou * 0.82 + completeness * 0.06 + coverage * 0.12 + bias
    : completeness * 0.45 + coverage * 0.3 + density * 0.25 + bias;
  return { score, iou, coverage, parts, triangles };
}
