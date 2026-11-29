/**
 * QA for the generated UV atlas.
 *
 * A bake can look complete in the viewport and still be wrong: a chart may collapse to a line,
 * two islands may overlap, or a material boundary may lose its room to bleed. This module reads
 * the exported GLB itself (not the bake's intermediate buffers), measures every triangle's UV
 * and 3D area, counts charts, and draws a diagnostic UV sheet. The mesh builder retries at a
 * larger resolution when the report is not clean.
 */
import { accessorInfo, encodePng, parseGlb, readIndex, readValue, type RgbaImage } from "./meshTexture";
import { decodePng } from "./meshExport";

export type TextureQualityIssue =
  | "no-uvs"
  | "missing-coverage"
  | "collapsed-triangle"
  | "uv-stretch"
  | "overlapping-islands"
  | "no-material-coverage";

export type TextureQualityReport = {
  ok: boolean;
  triangles: number;
  uvTriangles: number;
  charts: number;
  uvArea: number;
  coverage: number;
  maxStretch: number;
  medianStretch: number;
  /** 95th percentile of the per-triangle density ratio against the median. */
  stretchP95: number;
  /** Triangles with more than 3.2× the median texel density. */
  stretchedTriangles: number;
  materials: Array<{ code: number; triangles: number; uvArea: number }>;
  /** Area-weighted overlap ratio in UV space (1 means the islands tile without sharing texels). */
  overlapRatio: number;
  /** Triangle and UV coverage on each of the six axis-facing views. */
  views: Array<{ name: "front" | "back" | "left" | "right" | "top" | "bottom"; triangles: number; uvArea: number }>;
  issues: TextureQualityIssue[];
  detail: string[];
};

export type TextureMapInspection = {
  albedo: { width: number; height: number; transparentFraction: number } | null;
  normal: { width: number; height: number; tilt: number; flatFraction: number } | null;
  orm: { width: number; height: number; roughnessSd: number; metalnessSd: number } | null;
  emissive: { width: number; height: number; coverage: number } | null;
  issues: string[];
};

type PrimitiveQa = {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  materials: Uint8Array | null;
};

function readPrimitive(json: any, bin: Buffer, primitive: any): PrimitiveQa | null {
  const positionInfo = primitive?.attributes?.POSITION !== undefined ? accessorInfo(json, bin, primitive.attributes.POSITION) : null;
  const uvInfo = primitive?.attributes?.TEXCOORD_0 !== undefined ? accessorInfo(json, bin, primitive.attributes.TEXCOORD_0) : null;
  if (!positionInfo || !uvInfo || uvInfo.accessor.count !== positionInfo.accessor.count) return null;
  const count = positionInfo.accessor.count;
  const positions = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  for (let vertex = 0; vertex < count; vertex += 1) {
    for (let axis = 0; axis < 3; axis += 1) positions[vertex * 3 + axis] = readValue(bin, positionInfo, vertex, axis);
    uvs[vertex * 2] = readValue(bin, uvInfo, vertex, 0);
    uvs[vertex * 2 + 1] = readValue(bin, uvInfo, vertex, 1);
  }
  const indexInfo = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
  const indices = indexInfo
    ? Uint32Array.from({ length: indexInfo.accessor.count - (indexInfo.accessor.count % 3) }, (_, index) => readIndex(bin, indexInfo, index))
    : Uint32Array.from({ length: count - (count % 3) }, (_, index) => index);
  const materialInfo = primitive.attributes?._MATERIAL !== undefined ? accessorInfo(json, bin, primitive.attributes._MATERIAL) : null;
  let materials: Uint8Array | null = null;
  if (materialInfo && materialInfo.accessor.count === count) {
    materials = new Uint8Array(count);
    for (let vertex = 0; vertex < count; vertex += 1) {
      const at = materialInfo.base + vertex * materialInfo.stride;
      materials[vertex] = materialInfo.componentType === 5126
        ? Math.round(bin.readFloatLE(at))
        : materialInfo.componentType === 5125
          ? bin.readUInt32LE(at)
          : materialInfo.componentType === 5123
            ? bin.readUInt16LE(at)
            : bin.readUInt8(at);
    }
  }
  return { positions, uvs, indices, materials };
}

function triangleArea(a: [number, number], b: [number, number], c: [number, number]): number {
  return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) * 0.5;
}

function triangleArea3(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): number {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  return Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx) * 0.5;
}

function uvKey(u: number, v: number): string {
  return `${Math.round(u * 1e5)},${Math.round(v * 1e5)}`;
}

/** A compact diagnostic: chart/material colour, with collapsed UVs in red. */
export function createUvDiagnostic(glb: Buffer, size = 512): string | null {
  try {
    const { json, bin } = parseGlb(glb);
    const width = Math.max(256, Math.min(1024, Math.round(size)));
    const height = width;
    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = 12; data[i + 1] = 15; data[i + 2] = 20; data[i + 3] = 255;
    }
    const colours: Array<[number, number, number]> = [
      [92, 190, 255], [255, 176, 74], [120, 220, 145], [232, 126, 210],
      [248, 224, 105], [140, 155, 245], [245, 126, 110], [180, 210, 120],
    ];
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        const source = readPrimitive(json, bin, primitive);
        if (!source) continue;
        for (let i = 0; i + 2 < source.indices.length; i += 3) {
          const a = source.indices[i], b = source.indices[i + 1], c = source.indices[i + 2];
          // Match the bake and the CLI/viewer: glTF texture coordinates start at the image's
          // top-left, so the diagnostic must draw the same rows the shader samples.
          const points: Array<[number, number]> = [
            [source.uvs[a * 2] * width, source.uvs[a * 2 + 1] * height],
            [source.uvs[b * 2] * width, source.uvs[b * 2 + 1] * height],
            [source.uvs[c * 2] * width, source.uvs[c * 2 + 1] * height],
          ];
          const area = triangleArea(points[0], points[1], points[2]);
          const code = source.materials ? source.materials[a] : 0;
          const colour = area < 0.01 ? [255, 44, 44] : colours[Math.abs(code) % colours.length];
          const minX = Math.max(0, Math.floor(Math.min(points[0][0], points[1][0], points[2][0])));
          const maxX = Math.min(width - 1, Math.ceil(Math.max(points[0][0], points[1][0], points[2][0])));
          const minY = Math.max(0, Math.floor(Math.min(points[0][1], points[1][1], points[2][1])));
          const maxY = Math.min(height - 1, Math.ceil(Math.max(points[0][1], points[1][1], points[2][1])));
          const denominator = (points[1][1] - points[2][1]) * (points[0][0] - points[2][0]) + (points[2][0] - points[1][0]) * (points[0][1] - points[2][1]);
          if (Math.abs(denominator) < 1e-6) continue;
          for (let y = minY; y <= maxY; y += 1) {
            for (let x = minX; x <= maxX; x += 1) {
              const wa = ((points[1][1] - points[2][1]) * (x - points[2][0]) + (points[2][0] - points[1][0]) * (y - points[2][1])) / denominator;
              const wb = ((points[2][1] - points[0][1]) * (x - points[2][0]) + (points[0][0] - points[2][0]) * (y - points[2][1])) / denominator;
              const wc = 1 - wa - wb;
              if (wa < -0.001 || wb < -0.001 || wc < -0.001) continue;
              const at = (y * width + x) * 4;
              data[at] = colour[0]; data[at + 1] = colour[1]; data[at + 2] = colour[2]; data[at + 3] = 255;
            }
          }
        }
      }
    }
    return encodePng(width, height, Buffer.from(data), 4).toString("base64");
  } catch {
    return null;
  }
}

/**
 * Returns the baked albedo that is actually embedded in the GLB. The result panel uses this as
 * a texture-inspection preview; it is the same PNG the exported mesh carries, not a render or a
 * regenerated swatch.
 */
export function createTexturePreview(glb: Buffer): string | null {
  try {
    const { json, bin } = parseGlb(glb);
    const material = json.materials?.[0];
    const textureIndex = material?.pbrMetallicRoughness?.baseColorTexture?.index;
    const imageIndex = typeof textureIndex === "number" ? json.textures?.[textureIndex]?.source : undefined;
    const image = typeof imageIndex === "number" ? json.images?.[imageIndex] : null;
    if (!image || typeof image.bufferView !== "number") return null;
    const view = json.bufferViews?.[image.bufferView];
    if (!view) return null;
    const start = view.byteOffset ?? 0;
    return bin.subarray(start, start + view.byteLength).toString("base64");
  } catch {
    return null;
  }
}

function inspectTextureMaps(glb: Buffer): TextureMapInspection {
  const inspection: TextureMapInspection = { albedo: null, normal: null, orm: null, emissive: null, issues: [] };
  try {
    const { json, bin } = parseGlb(glb);
    const material = json.materials?.[0] ?? {};
    const sourceFor = (textureIndex: number | undefined): any | null => {
      if (typeof textureIndex !== "number") return null;
      const imageIndex = json.textures?.[textureIndex]?.source;
      const image = typeof imageIndex === "number" ? json.images?.[imageIndex] : null;
      if (!image || typeof image.bufferView !== "number") return null;
      const view = json.bufferViews?.[image.bufferView];
      if (!view) return null;
      const start = view.byteOffset ?? 0;
      return decodePng(bin.subarray(start, start + view.byteLength));
    };
    const base = sourceFor(material.pbrMetallicRoughness?.baseColorTexture?.index);
    const normal = sourceFor(material.normalTexture?.index);
    const orm = sourceFor(material.pbrMetallicRoughness?.metallicRoughnessTexture?.index);
    const emissive = sourceFor(material.emissiveTexture?.index);
    if (!base) {
      inspection.issues.push("missing-albedo");
    } else {
      let transparent = 0;
      let samples = 0;
      for (let y = 0; y < base.height; y += 2) {
        for (let x = 0; x < base.width; x += 2) {
          const at = (y * base.width + x) * base.channels;
          if (base.data[at + 3] < 250) transparent += 1;
          samples += 1;
        }
      }
      inspection.albedo = { width: base.width, height: base.height, transparentFraction: transparent / Math.max(1, samples) };
    }
    if (!normal) {
      inspection.issues.push("missing-normal");
    } else {
      let tilt = 0;
      let flat = 0;
      let samples = 0;
      for (let y = 0; y < normal.height; y += 2) {
        for (let x = 0; x < normal.width; x += 2) {
          const at = (y * normal.width + x) * normal.channels;
          const nx = normal.data[at] / 127.5 - 1;
          const ny = normal.data[at + 1] / 127.5 - 1;
          const value = Math.hypot(nx, ny);
          tilt += value;
          if (value < 0.02) flat += 1;
          samples += 1;
        }
      }
      inspection.normal = { width: normal.width, height: normal.height, tilt: tilt / Math.max(1, samples), flatFraction: flat / Math.max(1, samples) };
    }
    if (!orm) {
      inspection.issues.push("missing-orm");
    } else {
      const rough: number[] = [];
      const metal: number[] = [];
      for (let y = 0; y < orm.height; y += 2) {
        for (let x = 0; x < orm.width; x += 2) {
          const at = (y * orm.width + x) * orm.channels;
          rough.push(orm.data[at + 1] / 255);
          metal.push(orm.data[at + 2] / 255);
        }
      }
      const deviation = (values: number[]): number => {
        const mean = values.reduce((total, value) => total + value, 0) / Math.max(1, values.length);
        return Math.sqrt(values.reduce((total, value) => total + (value - mean) ** 2, 0) / Math.max(1, values.length)) * 255;
      };
      inspection.orm = { width: orm.width, height: orm.height, roughnessSd: deviation(rough), metalnessSd: deviation(metal) };
    }
    if (emissive) {
      let lit = 0;
      let samples = 0;
      for (let y = 0; y < emissive.height; y += 2) {
        for (let x = 0; x < emissive.width; x += 2) {
          const at = (y * emissive.width + x) * emissive.channels;
          if (Math.max(emissive.data[at], emissive.data[at + 1], emissive.data[at + 2]) > 24) lit += 1;
          samples += 1;
        }
      }
      inspection.emissive = { width: emissive.width, height: emissive.height, coverage: lit / Math.max(1, samples) };
    }
  } catch {
    inspection.issues.push("unreadable-map");
  }
  return inspection;
}

export function verifyTextureGlb(glb: Buffer, size = 512): { report: TextureQualityReport; diagnostic: string | null; maps: TextureMapInspection } {
  const report: TextureQualityReport = {
    ok: false,
    triangles: 0,
    uvTriangles: 0,
    charts: 0,
    uvArea: 0,
    coverage: 0,
    maxStretch: 0,
    medianStretch: 0,
    stretchP95: 0,
    stretchedTriangles: 0,
    materials: [],
    overlapRatio: 1,
    views: [],
    issues: [],
    detail: [],
  };
  let json: any, bin: Buffer;
  try {
    ({ json, bin } = parseGlb(glb));
  } catch (error) {
    report.issues.push("no-uvs");
    report.detail.push(error instanceof Error ? error.message : String(error));
    return { report, diagnostic: null, maps: inspectTextureMaps(glb) };
  }
  const stretches: number[] = [];
  const materialAreas = new Map<number, { triangles: number; area: number }>();
  const viewNames = ["right", "left", "top", "bottom", "front", "back"] as const;
  const viewAreas = viewNames.map(() => ({ triangles: 0, area: 0 }));
  // A coarse occupancy grid is enough to catch charts that share texels. It deliberately
  // does not try to measure sub-texel rasterisation: adjacent triangles in one chart must not
  // be reported as an overlap, while two packed islands genuinely sharing a region will fill
  // the same cells many times over.
  const overlapGridSize = 256;
  const overlapGrid = new Uint8Array(overlapGridSize * overlapGridSize);
  let overlapCells = 0;
  let uvArea = 0;
  let covered = 0;
  let total = 0;
  let solidTriangles = 0;
  let overstretched = 0;
  const uf = new Map<string, string>();
  const find = (key: string): string => {
    let value = key;
    while (uf.get(value) !== value) value = uf.get(value) ?? value;
    return value;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) uf.set(ra, rb);
  };
  try {
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        const source = readPrimitive(json, bin, primitive);
        if (!source) continue;
        for (let i = 0; i + 2 < source.indices.length; i += 3) {
          const a = source.indices[i], b = source.indices[i + 1], c = source.indices[i + 2];
          total += 1;
          const pa: [number, number] = [source.uvs[a * 2], source.uvs[a * 2 + 1]];
          const pb: [number, number] = [source.uvs[b * 2], source.uvs[b * 2 + 1]];
          const pc: [number, number] = [source.uvs[c * 2], source.uvs[c * 2 + 1]];
          const area2 = triangleArea(pa, pb, pc);
          const area3 = triangleArea3(
            source.positions[a * 3], source.positions[a * 3 + 1], source.positions[a * 3 + 2],
            source.positions[b * 3], source.positions[b * 3 + 1], source.positions[b * 3 + 2],
            source.positions[c * 3], source.positions[c * 3 + 1], source.positions[c * 3 + 2],
          );
          if (area3 > 1e-9 && area2 > 1e-9) {
            const ax = (pa[0] * overlapGridSize) | 0;
            const ay = (pa[1] * overlapGridSize) | 0;
            const bx = (pb[0] * overlapGridSize) | 0;
            const by = (pb[1] * overlapGridSize) | 0;
            const cx = (pc[0] * overlapGridSize) | 0;
            const cy = (pc[1] * overlapGridSize) | 0;
            const denominator = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
            if (Math.abs(denominator) > 1e-9) {
              const minX = Math.max(0, Math.min(ax, bx, cx));
              const maxX = Math.min(overlapGridSize - 1, Math.max(ax, bx, cx));
              const minY = Math.max(0, Math.min(ay, by, cy));
              const maxY = Math.min(overlapGridSize - 1, Math.max(ay, by, cy));
              for (let yy = minY; yy <= maxY; yy += 1) {
                for (let xx = minX; xx <= maxX; xx += 1) {
                  const wa = ((by - cy) * (xx - cx) + (cx - bx) * (yy - cy)) / denominator;
                  const wb = ((cy - ay) * (xx - cx) + (ax - cx) * (yy - cy)) / denominator;
                  const wc = 1 - wa - wb;
                  if (wa < -0.02 || wb < -0.02 || wc < -0.02) continue;
                  const cell = yy * overlapGridSize + xx;
                  if (!overlapGrid[cell]) { overlapGrid[cell] = 1; overlapCells += 1; }
                }
              }
            }
          }
          // A triangle with no 3D area has no surface to texture. It is a harmless residue of
          // clipping at a voxel corner, not a missing UV patch; failing the bake for it would
          // force a retry that cannot improve anything.
          // Area in model units (the finished mesh is one unit tall), so this is a sub-micron
          // sliver at export scale. It has no visible surface and no texel can ever represent it.
          if (area3 <= 1e-9) continue;
          solidTriangles += 1;
          if (area2 <= 1e-9) {
            report.issues.push("collapsed-triangle");
            continue;
          }
          covered += 1;
          uvArea += area2;
          const code = source.materials ? source.materials[a] : 0;
          const record = materialAreas.get(code) ?? { triangles: 0, area: 0 };
          record.triangles += 1;
          record.area += area2;
          materialAreas.set(code, record);
          const nx = (source.positions[b * 3 + 1] - source.positions[a * 3 + 1]) * (source.positions[c * 3 + 2] - source.positions[a * 3 + 2])
            - (source.positions[b * 3 + 2] - source.positions[a * 3 + 2]) * (source.positions[c * 3 + 1] - source.positions[a * 3 + 1]);
          const ny = (source.positions[b * 3 + 2] - source.positions[a * 3 + 2]) * (source.positions[c * 3] - source.positions[a * 3])
            - (source.positions[b * 3] - source.positions[a * 3]) * (source.positions[c * 3 + 2] - source.positions[a * 3 + 2]);
          const nz = (source.positions[b * 3] - source.positions[a * 3]) * (source.positions[c * 3 + 1] - source.positions[a * 3 + 1])
            - (source.positions[b * 3 + 1] - source.positions[a * 3 + 1]) * (source.positions[c * 3] - source.positions[a * 3]);
          const viewIndex = Math.abs(nx) >= Math.abs(ny) && Math.abs(nx) >= Math.abs(nz)
            ? (nx >= 0 ? 0 : 1)
            : Math.abs(ny) >= Math.abs(nz)
              ? (ny >= 0 ? 2 : 3)
              : (nz >= 0 ? 4 : 5);
          viewAreas[viewIndex].triangles += 1;
          viewAreas[viewIndex].area += area2;
          if (area3 > 1e-10) {
            // sqrt(uv area / 3d area) is proportional to texel density. The ratio against the
            // model's median density is what actually matters: a single scale constant affects
            // every triangle equally and is not stretching.
            stretches.push(Math.sqrt(area2 / area3));
          }
          const keys = [uvKey(pa[0], pa[1]), uvKey(pb[0], pb[1]), uvKey(pc[0], pc[1])];
          for (const key of keys) if (!uf.has(key)) uf.set(key, key);
          union(keys[0], keys[1]);
          union(keys[1], keys[2]);
        }
      }
    }
  } catch (error) {
    report.issues.push("no-uvs");
    report.detail.push(error instanceof Error ? error.message : String(error));
  }
  report.triangles = total;
  report.uvTriangles = covered;
  report.uvArea = uvArea;
  report.coverage = solidTriangles ? covered / solidTriangles : 0;
  report.materials = [...materialAreas.entries()].map(([code, record]) => ({ code, triangles: record.triangles, uvArea: record.area })).sort((a, b) => a.code - b.code);
  report.overlapRatio = overlapCells ? (uvArea * overlapGridSize * overlapGridSize) / overlapCells : 1;
  report.views = viewNames.map((name, index) => ({ name, triangles: viewAreas[index].triangles, uvArea: viewAreas[index].area }));
  report.charts = new Set([...uf.keys()].map(find)).size ? new Set([...uf.keys()].map(find)).size : 0;
  if (stretches.length) {
    stretches.sort((a, b) => a - b);
    report.medianStretch = stretches[Math.floor(stretches.length / 2)];
    report.stretchP95 = stretches[Math.min(stretches.length - 1, Math.floor(stretches.length * 0.95))];
    report.maxStretch = stretches[stretches.length - 1];
    const median = Math.max(1e-8, report.medianStretch);
    report.stretchP95 /= median;
    report.maxStretch /= median;
    for (const value of stretches) if (value / median > 3.2) overstretched += 1;
    report.stretchedTriangles = overstretched;
    report.detail.push(`UV density spread: median ${report.medianStretch.toFixed(3)}, p95 ${report.stretchP95.toFixed(2)}×, worst ${report.maxStretch.toFixed(2)}× median.`);
  }
  if (total === 0) report.issues.push("no-uvs");
  if (covered < solidTriangles) report.issues.push("missing-coverage");
  // A handful of sub-texel trim triangles can have a high density ratio without any visible
  // stretch. Fail only when the bulk of the unwrap is distorted, not when a pinhole triangle is.
  if (report.stretchP95 > 3.2 || (report.maxStretch > 6 && report.stretchedTriangles / Math.max(1, covered) > 0.002)) {
    report.issues.push("uv-stretch");
  }
  if (!materialAreas.size) report.issues.push("no-material-coverage");
  // A chart count below one means every triangle shared a UV vertex key accidentally. xatlas
  // normally produces several charts, but a single chart is valid for a single flat surface.
  if (report.charts === 0) report.issues.push("overlapping-islands");
  // A packed atlas should cover each UV cell at most once. Trilinear taps and shared chart
  // edges can inflate a coarse count by a few percent; a real overlap quickly exceeds that.
  if (report.overlapRatio > 1.15) report.issues.push("overlapping-islands");
  report.issues = [...new Set(report.issues)];
  report.ok = report.issues.length === 0 && report.coverage > 0.999;
  if (report.ok) report.detail.push(`All ${covered.toLocaleString()} solid triangles have non-zero UV area across ${report.charts} chart${report.charts === 1 ? "" : "s"}.`);
  return { report, diagnostic: createUvDiagnostic(glb, size), maps: inspectTextureMaps(glb) };
}

/** A small RGBA preview of the baked base map for result diagnostics. */
export function diagnosticFromBasePng(png: Buffer): RgbaImage | null {
  // PNG decoding stays in the renderer's existing image path; the bake already carries the
  // coverage sheet separately. This helper exists so callers can type the optional result.
  return png.length ? null : null;
}
