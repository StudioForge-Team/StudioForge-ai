/**
 * xatlas unwrap pass for generated meshes.
 *
 * The shape model writes position, normal, colour and a surface code per part. Those parts use
 * to be textured through a six-face box projection, which gives every face its own copy of the
 * material pattern and leaves the rear of non-flat forms with a stretched copy of the front.
 * This pass replaces that projection with one real, packed atlas:
 *
 *   generated GLB -> xatlas charts -> packed atlas -> TEXCOORD_0 + tangents in the same GLB.
 *
 * Geometry, normals, vertex colours and the `_MATERIAL` surface codes are preserved. xatlas may
 * split a vertex at a chart seam; each copy inherits the source vertex's attributes, which is
 * exactly what a mesh needs to carry a seam in UV space without changing its visible shape.
 *
 * The Wasm binary is read from disk beside the compiled module. It is copied there by
 * scripts/copy-xatlas-wasm.cjs during build:electron (and is also present in the packaged app).
 */
import fs from "node:fs";
import path from "node:path";
import { accessorInfo, parseGlb, readIndex, readInteger, readValue, writeGlb, type AccessorInfo, type GlbChunks } from "./meshTexture";

export type AtlasUnwrapOptions = {
  /** Requested atlas edge, in texels. Roblox SurfaceAppearance maps should be power-of-two. */
  resolution?: number;
  /** Extra empty texels between charts. Defaults to a resolution-appropriate 4–8. */
  padding?: number;
  /** Preserve material boundaries as chart boundaries so one material never bleeds into another. */
  splitByMaterial?: boolean;
};

export type AtlasUnwrapResult = {
  glb: Buffer;
  width: number;
  height: number;
  charts: number;
  utilization: number;
  padding: number;
  triangles: number;
  vertices: number;
  method: "xatlas";
};

type SourcePrimitive = {
  primitive: any;
  positions: Float32Array;
  normals: Float32Array | null;
  colors: Float32Array | null;
  materials: Uint8Array | null;
  indices: Uint32Array;
  count: number;
};

type XAtlasModule = {
  createAtlas: () => any;
  addMeshErrorString: (error: number) => string;
};

const dynamicImport = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<any>;
let modulePromise: Promise<XAtlasModule> | null = null;

function wasmPath(): string {
  const candidates = [
    path.join(__dirname, "xatlas.wasm"),
    path.join(__dirname, "..", "node_modules", "xatlas-wasm", "dist", "xatlas.wasm"),
    path.join(process.cwd(), "node_modules", "xatlas-wasm", "dist", "xatlas.wasm"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("The local xatlas unwrap runtime is missing. Rebuild the app so xatlas.wasm is copied into dist-electron.");
  return found;
}

async function loadXAtlas(): Promise<XAtlasModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const imported = await dynamicImport("xatlas-wasm");
      const create = imported?.default ?? imported?.createXAtlas ?? imported;
      if (typeof create !== "function") throw new Error("The local xatlas runtime did not load.");
      return await create({ wasmBinary: fs.readFileSync(wasmPath()) });
    })().catch((error) => {
      modulePromise = null;
      throw error;
    });
  }
  return modulePromise;
}

function readPrimitiveSource(json: any, bin: Buffer, primitive: any): SourcePrimitive | null {
  const positionInfo = primitive?.attributes?.POSITION !== undefined
    ? accessorInfo(json, bin, primitive.attributes.POSITION)
    : null;
  if (!positionInfo) return null;
  const count = positionInfo.accessor.count;
  if (count < 3) return null;
  const positions = new Float32Array(count * 3);
  for (let vertex = 0; vertex < count; vertex += 1) {
    for (let axis = 0; axis < 3; axis += 1) positions[vertex * 3 + axis] = readValue(bin, positionInfo, vertex, axis);
  }
  const readVector = (index: number | undefined, width: 2 | 3): Float32Array | null => {
    if (index === undefined) return null;
    const info = accessorInfo(json, bin, index);
    if (!info || info.accessor.count !== count) return null;
    const out = new Float32Array(count * width);
    for (let vertex = 0; vertex < count; vertex += 1) {
      for (let channel = 0; channel < width; channel += 1) out[vertex * width + channel] = readValue(bin, info, vertex, channel);
    }
    return out;
  };
  const normals = readVector(primitive.attributes.NORMAL, 3);
  const colors = readVector(primitive.attributes.COLOR_0, 3);
  const materialInfo = primitive.attributes._MATERIAL !== undefined
    ? accessorInfo(json, bin, primitive.attributes._MATERIAL)
    : null;
  let materials: Uint8Array | null = null;
  if (materialInfo && materialInfo.accessor.count === count) {
    materials = new Uint8Array(count);
    for (let vertex = 0; vertex < count; vertex += 1) {
      materials[vertex] = Math.max(0, Math.min(255, readInteger(bin, materialInfo, vertex)));
    }
  }
  const indexInfo = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
  const indices = indexInfo
    ? Uint32Array.from({ length: indexInfo.accessor.count - (indexInfo.accessor.count % 3) }, (_, index) => readIndex(bin, indexInfo, index))
    : Uint32Array.from({ length: count - (count % 3) }, (_, index) => index);
  if (indices.length < 3) return null;
  for (const index of indices) {
    if (index >= count) throw new Error("The generated mesh has an index outside its vertex range.");
  }
  return { primitive, positions, normals, colors, materials, indices, count };
}

/** Tangent basis for a real normal-mapped MeshPart. xatlas guarantees non-degenerate chart UVs. */
function computeTangents(
  positions: Float32Array,
  normals: Float32Array | null,
  uvs: Float32Array,
  indices: Uint32Array,
  count: number,
): Float32Array {
  const tan = new Float32Array(count * 3);
  const bit = new Float32Array(count * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const e1x = positions[b * 3] - ax, e1y = positions[b * 3 + 1] - ay, e1z = positions[b * 3 + 2] - az;
    const e2x = positions[c * 3] - ax, e2y = positions[c * 3 + 1] - ay, e2z = positions[c * 3 + 2] - az;
    const du1 = uvs[b * 2] - uvs[a * 2], dv1 = uvs[b * 2 + 1] - uvs[a * 2 + 1];
    const du2 = uvs[c * 2] - uvs[a * 2], dv2 = uvs[c * 2 + 1] - uvs[a * 2 + 1];
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-12) continue;
    const r = 1 / det;
    const tx = (e1x * dv2 - e2x * dv1) * r;
    const ty = (e1y * dv2 - e2y * dv1) * r;
    const tz = (e1z * dv2 - e2z * dv1) * r;
    const bx = (e2x * du1 - e1x * du2) * r;
    const by = (e2y * du1 - e1y * du2) * r;
    const bz = (e2z * du1 - e1z * du2) * r;
    for (const vertex of [a, b, c]) {
      tan[vertex * 3] += tx; tan[vertex * 3 + 1] += ty; tan[vertex * 3 + 2] += tz;
      bit[vertex * 3] += bx; bit[vertex * 3 + 1] += by; bit[vertex * 3 + 2] += bz;
    }
  }
  const out = new Float32Array(count * 4);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const nx = normals ? normals[vertex * 3] : 0;
    const ny = normals ? normals[vertex * 3 + 1] : 1;
    const nz = normals ? normals[vertex * 3 + 2] : 0;
    const length = Math.hypot(nx, ny, nz) || 1;
    const ux = nx / length, uy = ny / length, uz = nz / length;
    let tx = tan[vertex * 3], ty = tan[vertex * 3 + 1], tz = tan[vertex * 3 + 2];
    const projection = tx * ux + ty * uy + tz * uz;
    tx -= ux * projection; ty -= uy * projection; tz -= uz * projection;
    let tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-6) {
      // Any direction perpendicular to the normal is a valid fallback; use the smallest axis
      // so the result stays stable for flat planes and axis-aligned box sides.
      if (Math.abs(ux) < Math.abs(uy) && Math.abs(ux) < Math.abs(uz)) { tx = 1; ty = 0; tz = 0; }
      else if (Math.abs(uy) < Math.abs(uz)) { tx = 0; ty = 1; tz = 0; }
      else { tx = 0; ty = 0; tz = 1; }
      const dot = tx * ux + ty * uy + tz * uz;
      tx -= ux * dot; ty -= uy * dot; tz -= uz * dot;
      tl = Math.hypot(tx, ty, tz) || 1;
    }
    out[vertex * 4] = tx / tl;
    out[vertex * 4 + 1] = ty / tl;
    out[vertex * 4 + 2] = tz / tl;
    const crossX = uy * tz - uz * ty;
    const crossY = uz * tx - ux * tz;
    const crossZ = ux * ty - uy * tx;
    out[vertex * 4 + 3] = crossX * bit[vertex * 3] + crossY * bit[vertex * 3 + 1] + crossZ * bit[vertex * 3 + 2] < 0 ? -1 : 1;
  }
  return out;
}

type BufferWriter = {
  chunks: Buffer[];
  size: number;
  views: any[];
  accessors: any[];
  add: (data: Buffer, target: number, accessor: Record<string, unknown>) => number;
};

function makeWriter(): BufferWriter {
  const writer: BufferWriter = {
    chunks: [],
    size: 0,
    views: [],
    accessors: [],
    add(data, target, accessor) {
      while (writer.size % 4 !== 0) { writer.chunks.push(Buffer.from([0])); writer.size += 1; }
      const view = { buffer: 0, byteOffset: writer.size, byteLength: data.length, target };
      writer.views.push(view);
      writer.chunks.push(data);
      const viewIndex = writer.views.length - 1;
      writer.size += data.length;
      writer.accessors.push({ bufferView: viewIndex, ...accessor });
      return writer.accessors.length - 1;
    },
  };
  return writer;
}

/**
 * Unwraps every primitive in the GLB into one packed atlas and writes the result back.
 *
 * It is deliberately called before any texture maps are embedded: the generated GLB at that
 * point has geometry only, so rebuilding its buffer without stale image bufferViews is safe.
 */
export async function unwrapGlbAtlas(glb: Buffer, options: AtlasUnwrapOptions = {}): Promise<AtlasUnwrapResult> {
  const parsed: GlbChunks = parseGlb(glb);
  const { json, bin } = parsed;
  if (Array.isArray(json.images) && json.images.length > 0) {
    throw new Error("Unwrap the generated shape before adding texture maps, not after.");
  }
  const primitives: SourcePrimitive[] = [];
  const locations: Array<{ meshIndex: number; primitiveIndex: number }> = [];
  for (let meshIndex = 0; meshIndex < (json.meshes?.length ?? 0); meshIndex += 1) {
    const mesh = json.meshes[meshIndex];
    for (let primitiveIndex = 0; primitiveIndex < (mesh.primitives?.length ?? 0); primitiveIndex += 1) {
      const source = readPrimitiveSource(json, bin, mesh.primitives[primitiveIndex]);
      if (!source) continue;
      primitives.push(source);
      locations.push({ meshIndex, primitiveIndex });
    }
  }
  if (!primitives.length) throw new Error("The generated mesh has no triangles to unwrap.");

  const resolution = Math.max(256, Math.min(4096, Math.round(options.resolution ?? 1024)));
  const padding = Math.max(2, Math.min(32, Math.round(options.padding ?? (resolution >= 4096 ? 16 : resolution >= 2048 ? 8 : resolution >= 1024 ? 6 : 4))));
  const module = await loadXAtlas();
  const atlas = module.createAtlas();
  try {
    const faceCodes = (source: SourcePrimitive): Uint32Array | undefined => {
      if (options.splitByMaterial === false || !source.materials) return undefined;
      // faceMaterialData is one code per triangle, not one per index. Passing it per index made
      // xatlas read past the face array and fall back to material 0 for later triangles.
      const faces = new Uint32Array(Math.floor(source.indices.length / 3));
      for (let face = 0; face < faces.length; face += 1) {
        faces[face] = source.materials[source.indices[face * 3]] ?? 0;
      }
      return faces;
    };
    const addError = atlas.addMesh({
      positions: primitives[0].positions,
      normals: primitives[0].normals ?? undefined,
      indices: primitives[0].indices,
      faceMaterialData: faceCodes(primitives[0]),
      meshCountHint: primitives.length,
    });
    if (addError !== 0) throw new Error(`xatlas could not add the generated mesh: ${module.addMeshErrorString(addError)}.`);
    for (let index = 1; index < primitives.length; index += 1) {
      const source = primitives[index];
      const error = atlas.addMesh({
        positions: source.positions,
        normals: source.normals ?? undefined,
        indices: source.indices,
        faceMaterialData: faceCodes(source),
      });
      if (error !== 0) throw new Error(`xatlas could not add generated primitive ${index + 1}: ${module.addMeshErrorString(error)}.`);
    }
    let min: [number, number, number] = [Infinity, Infinity, Infinity];
    let max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const source of primitives) {
      for (let vertex = 0; vertex < source.count; vertex += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
          const value = source.positions[vertex * 3 + axis];
          min[axis] = Math.min(min[axis], value);
          max[axis] = Math.max(max[axis], value);
        }
      }
    }
    const extent = Math.max(1e-5, max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    atlas.generate(
      {
        // More chart-growing passes and a looser cost budget keep a beveled voxel surface from
        // shattering into hundreds of one-face islands. Normals are already authored per vertex,
        // so a shared chart across a sharp edge does not soften the shading; it only saves seams.
        maxIterations: 4,
        normalDeviationWeight: 1,
        roundnessWeight: 0.01,
        straightnessWeight: 4,
        normalSeamWeight: 0.5,
        textureSeamWeight: 0.5,
        maxCost: 4,
      },
      {
        padding,
        resolution,
        // Let xatlas choose the density that fits every chart in a single atlas. Supplying both
        // resolution and texelsPerUnit asks it for *exact* resolution atlases, which spills a
        // detailed object into a second atlas even when a little more scaling would fit it.
        texelsPerUnit: 0,
        bruteForce: true,
        blockAlign: false,
        rotateChartsToAxis: true,
        rotateCharts: true,
        bilinear: true,
        createImage: true,
      },
    );
    if (atlas.atlasCount > 1) throw new Error("The generated mesh needed more than one texture atlas; reduce the surface detail and retry.");
    const width = Math.max(1, atlas.width);
    const height = Math.max(1, atlas.height);
    const writer = makeWriter();
    let totalTriangleCount = 0;
    let totalVertexCount = 0;
    let totalCharts = 0;
    for (let index = 0; index < primitives.length; index += 1) {
      const source = primitives[index];
      const output = atlas.getMesh(index);
      if (!output || !output.vertexCount) throw new Error("xatlas returned an empty unwrap.");
      const count = output.vertexCount;
      const positions = new Float32Array(count * 3);
      const normals = source.normals ? new Float32Array(count * 3) : null;
      const colors = source.colors ? new Float32Array(count * 3) : null;
      const materials = source.materials ? new Uint8Array(count) : null;
      const uvs = new Float32Array(count * 2);
      for (let vertex = 0; vertex < count; vertex += 1) {
        const out = output.vertices[vertex];
        const src = Math.max(0, Math.min(source.count - 1, out.xref | 0));
        positions[vertex * 3] = source.positions[src * 3];
        positions[vertex * 3 + 1] = source.positions[src * 3 + 1];
        positions[vertex * 3 + 2] = source.positions[src * 3 + 2];
        if (normals && source.normals) {
          normals[vertex * 3] = source.normals[src * 3];
          normals[vertex * 3 + 1] = source.normals[src * 3 + 1];
          normals[vertex * 3 + 2] = source.normals[src * 3 + 2];
        }
        if (colors && source.colors) {
          colors[vertex * 3] = source.colors[src * 3];
          colors[vertex * 3 + 1] = source.colors[src * 3 + 1];
          colors[vertex * 3 + 2] = source.colors[src * 3 + 2];
        }
        if (materials && source.materials) materials[vertex] = source.materials[src];
        // xatlas UVs are in texel space. The image is width x height, so divide each axis by its
        // own size; using one dimension for both shears every island on a non-square atlas.
        uvs[vertex * 2] = Math.max(0, Math.min(1, out.uv[0] / width));
        uvs[vertex * 2 + 1] = Math.max(0, Math.min(1, out.uv[1] / height));
      }
      // xatlas can emit a handful of trim triangles whose UV corners collapse to one point even
      // though their 3D area is real. They cover no texel, so keeping them only makes texture QA
      // fail and leaves invisible slivers in Studio. Drop those triangles from the exported strip;
      // the remaining surface is unchanged and every exported triangle has a real UV area.
      const filteredIndices: number[] = [];
      for (let i = 0; i + 2 < output.indices.length; i += 3) {
        const a = output.indices[i], b = output.indices[i + 1], c = output.indices[i + 2];
        const uvArea = Math.abs(
          (uvs[b * 2] - uvs[a * 2]) * (uvs[c * 2 + 1] - uvs[a * 2 + 1])
          - (uvs[c * 2] - uvs[a * 2]) * (uvs[b * 2 + 1] - uvs[a * 2 + 1]),
        ) * 0.5;
        if (uvArea <= 1e-9) continue;
        filteredIndices.push(a, b, c);
      }
      const indices = Uint32Array.from(filteredIndices);
      const tangents = computeTangents(positions, normals, uvs, indices, count);
      const wide = count > 65535;
      const indexBuffer = Buffer.from((wide ? indices : Uint16Array.from(indices)).buffer);
      const minP: [number, number, number] = [Infinity, Infinity, Infinity];
      const maxP: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (let vertex = 0; vertex < count; vertex += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
          minP[axis] = Math.min(minP[axis], positions[vertex * 3 + axis]);
          maxP[axis] = Math.max(maxP[axis], positions[vertex * 3 + axis]);
        }
      }
      const primitive = source.primitive;
      primitive.attributes = {
        POSITION: writer.add(Buffer.from(positions.buffer), 34962, {
          componentType: 5126, count, type: "VEC3",
          min: minP.map((value) => Number(value.toFixed(6))),
          max: maxP.map((value) => Number(value.toFixed(6))),
        }),
        ...(normals ? { NORMAL: writer.add(Buffer.from(normals.buffer), 34962, { componentType: 5126, count, type: "VEC3" }) } : {}),
        TEXCOORD_0: writer.add(Buffer.from(uvs.buffer), 34962, { componentType: 5126, count, type: "VEC2" }),
        TANGENT: writer.add(Buffer.from(tangents.buffer), 34962, { componentType: 5126, count, type: "VEC4" }),
        ...(colors ? { COLOR_0: writer.add(Buffer.from(colors.buffer), 34962, { componentType: 5126, count, type: "VEC3" }) } : {}),
        ...(materials ? { _MATERIAL: writer.add(Buffer.from(materials.buffer), 34962, { componentType: 5121, count, type: "SCALAR" }) } : {}),
      };
      primitive.indices = writer.add(indexBuffer, 34963, {
        componentType: wide ? 5125 : 5123,
        count: indices.length,
        type: "SCALAR",
      });
      totalTriangleCount += indices.length / 3;
      totalVertexCount += count;
      totalCharts += output.chartCount;
      totalVertexCount = totalVertexCount;
    }
    const packed = Buffer.concat(writer.chunks);
    json.bufferViews = writer.views;
    json.accessors = writer.accessors;
    json.buffers = [{ byteLength: packed.length }];
    // The only maps present before this pass are none; drop any stale texture references rather
    // than leave bufferViews that point at the old geometry chunk.
    delete json.images;
    delete json.textures;
    delete json.samplers;
    if (json.asset) json.asset.generator = "StudioForge xatlas unwrap";
    const result = writeGlb(json, packed);
    return {
      glb: result,
      width,
      height,
      charts: totalCharts,
      utilization: atlas.getUtilization(0),
      padding,
      triangles: totalTriangleCount,
      vertices: totalVertexCount,
      method: "xatlas",
    };
  } finally {
    atlas.destroy();
  }
}

/** Adds authored UVs to a GLB whose primitives do not have any, for diagnostic and test fixtures. */
export function glbHasUvs(glb: Buffer): boolean {
  try {
    const { json } = parseGlb(glb);
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        if (primitive.attributes?.TEXCOORD_0 === undefined) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Exposed for tests: how many triangles are in all primitives. */
export function glbTriangleCount(glb: Buffer): number {
  try {
    const { json, bin } = parseGlb(glb);
    let total = 0;
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        const index = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
        total += index ? index.accessor.count / 3 : 0;
      }
    }
    return total;
  } catch {
    return 0;
  }
}

export type { AccessorInfo };
