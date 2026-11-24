/**
 * A small, dependency-free reader for the binary glTF files this app produces.
 *
 * The viewport only needs geometry and PBR colours, not the whole glTF spec: it reads the
 * JSON and BIN chunks, pulls POSITION/NORMAL/indices out of each primitive and pairs them
 * with the material that primitive references. Anything it cannot understand is reported
 * as an error instead of drawn wrongly.
 */

export type PreviewTexture = {
  /** Index into `images`. */
  image: number;
  /** glTF normal scale or occlusion strength; ignored by other maps. */
  strength?: number;
};

export type PreviewPrimitive = {
  name: string;
  color: [number, number, number];
  emissive: [number, number, number];
  metallic: number;
  roughness: number;
  positions: Float32Array;
  normals: Float32Array;
  /** Per-vertex RGB albedo, when the mesh carries COLOR_0 instead of a material. */
  colors?: Float32Array;
  indices: Uint32Array;
  /** Texture coordinates, when the file carries a detail texture. */
  uvs?: Float32Array;
  /** Tangent basis for the normal map: xyz tangent and w handedness. */
  tangents?: Float32Array;
  /** Index into `images` for the base-colour map. */
  texture?: number;
  normalTexture?: PreviewTexture;
  occlusionTexture?: PreviewTexture;
  emissiveTexture?: PreviewTexture;
  metallicRoughnessTexture?: PreviewTexture;
};

/** An embedded image (the generator ships small PNG detail maps inside the GLB). */
export type PreviewImage = { bytes: Uint8Array; mimeType: string; wrapS?: number; wrapT?: number };

export type PreviewMesh = {
  primitives: PreviewPrimitive[];
  min: [number, number, number];
  max: [number, number, number];
  images: PreviewImage[];
};

type Accessor = {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
};

type Gltf = {
  accessors: Accessor[];
  bufferViews: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  buffers: Array<{ byteLength: number }>;
  materials?: Array<{
    name?: string;
    pbrMetallicRoughness?: {
      baseColorFactor?: number[];
      metallicFactor?: number;
      roughnessFactor?: number;
      baseColorTexture?: { index: number; texCoord?: number };
      metallicRoughnessTexture?: { index: number; texCoord?: number };
    };
    normalTexture?: { index: number; texCoord?: number; scale?: number };
    occlusionTexture?: { index: number; texCoord?: number; strength?: number };
    emissiveFactor?: number[];
    emissiveTexture?: { index: number; texCoord?: number };
  }>;
  textures?: Array<{ sampler?: number; source?: number }>;
  samplers?: Array<{ magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string; uri?: string }>;
  meshes?: Array<{ primitives: Array<{ attributes: Record<string, number>; indices?: number; material?: number }> }>;
};

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** Decodes the base64 payload the main process sends for a built mesh. */
export function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function parseGlb(bytes: Uint8Array): PreviewMesh {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20) throw new Error("That file is too small to be a GLB mesh.");
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("That file is not a binary glTF mesh.");

  let offset = 12;
  let json: Gltf | null = null;
  let bin: Uint8Array | null = null;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > bytes.byteLength) throw new Error("That mesh file is truncated.");
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + length))) as Gltf;
    else if (type === 0x004e4942) bin = bytes.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error("That mesh file has no glTF document.");

  const data = bin ? new DataView(bin.buffer, bin.byteOffset, bin.byteLength) : null;
  const readAccessor = (index: number): { values: Float32Array; count: number; components: number } => {
    const accessor = json!.accessors[index];
    if (!accessor) throw new Error("That mesh refers to a missing accessor.");
    const components = COMPONENTS[accessor.type] ?? 1;
    const out = new Float32Array(accessor.count * components);
    if (accessor.bufferView === undefined) return { values: out, count: accessor.count, components };
    const bufferView = json!.bufferViews[accessor.bufferView];
    if (!bufferView) throw new Error("That mesh refers to a missing buffer view.");
    if (!data) throw new Error("That mesh has no binary chunk.");
    const base = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const size = { 5126: 4, 5125: 4, 5123: 2, 5121: 1 }[accessor.componentType] ?? 0;
    if (!size) throw new Error("That mesh uses an unsupported component type.");
    const stride = bufferView.byteStride ?? size * components;
    for (let i = 0; i < accessor.count; i += 1) {
      for (let c = 0; c < components; c += 1) {
        const at = base + i * stride + c * size;
        if (at + size > data.byteLength) throw new Error("That mesh reads past the end of its data.");
        out[i * components + c] =
          accessor.componentType === 5126
            ? data.getFloat32(at, true)
            : accessor.componentType === 5125
              ? data.getUint32(at, true)
              : accessor.componentType === 5123
                ? data.getUint16(at, true)
                : data.getUint8(at);
      }
    }
    return { values: out, count: accessor.count, components };
  };

  const primitives: PreviewPrimitive[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      const positionIndex = primitive.attributes.POSITION;
      if (positionIndex === undefined) continue;
      const position = readAccessor(positionIndex);
      const positions = position.values;
      if (positions.length === 0) continue;

      let normals: Float32Array;
      if (primitive.attributes.NORMAL !== undefined) {
        normals = readAccessor(primitive.attributes.NORMAL).values;
        if (normals.length !== positions.length) normals = flatNormals(positions, primitive.indices !== undefined ? readAccessor(primitive.indices).values : sequential(positions.length / 3));
      } else {
        normals = flatNormals(positions, primitive.indices !== undefined ? readAccessor(primitive.indices).values : sequential(positions.length / 3));
      }

      let indices: Uint32Array;
      if (primitive.indices !== undefined) {
        const raw = readAccessor(primitive.indices).values;
        indices = Uint32Array.from(raw);
      } else {
        indices = Uint32Array.from(sequential(positions.length / 3));
      }

      const material = primitive.material !== undefined ? json.materials?.[primitive.material] : undefined;
      // Some generative exporters put the colour map in emissiveTexture and leave a black base
      // factor beside it. Taken literally that renders black, so that texture is treated as the
      // surface colour and its flat emissive factor is dropped.
      const baseTexture = material?.pbrMetallicRoughness?.baseColorTexture;
      const emissiveTexture = material?.emissiveTexture;
      const colourTexture = baseTexture ?? emissiveTexture;
      const rawBase = material?.pbrMetallicRoughness?.baseColorFactor ?? [0.7, 0.72, 0.76, 1];
      const base = colourTexture !== undefined && rawBase[0] < 0.02 && rawBase[1] < 0.02 && rawBase[2] < 0.02
        ? [1, 1, 1, 1]
        : rawBase;
      let uvs: Float32Array | undefined;
      if (primitive.attributes.TEXCOORD_0 !== undefined) {
        const read = readAccessor(primitive.attributes.TEXCOORD_0).values;
        if (read.length === (positions.length / 3) * 2) uvs = read;
      }
      // Generative sculptors often store the albedo per vertex instead of in a material.
      let colors: Float32Array | undefined;
      if (primitive.attributes.COLOR_0 !== undefined) {
        const colorAccessor = json.accessors[primitive.attributes.COLOR_0];
        const components = COMPONENTS[colorAccessor?.type ?? "VEC3"] ?? 3;
        const read = readAccessor(primitive.attributes.COLOR_0).values;
        const vertexCount = positions.length / 3;
        if (components >= 3 && read.length === vertexCount * components) {
          const factor = colorAccessor?.componentType === 5121 ? 1 / 255 : colorAccessor?.componentType === 5123 ? 1 / 65535 : 1;
          colors = new Float32Array(vertexCount * 3);
          for (let vertex = 0; vertex < vertexCount; vertex += 1) {
            for (let channel = 0; channel < 3; channel += 1) {
              colors[vertex * 3 + channel] = read[vertex * components + channel] * factor;
            }
          }
        }
      }
      // A material's texture points at a texture, which points at an image.
      const imageOf = (ref: { index: number } | undefined): number | undefined =>
        ref !== undefined ? json.textures?.[ref.index]?.source : undefined;
      const textureRef = (ref: { index: number } | undefined, strength?: number): PreviewTexture | undefined => {
        const image = imageOf(ref);
        return image !== undefined ? { image, ...(strength !== undefined ? { strength } : {}) } : undefined;
      };
      const texture = imageOf(colourTexture);
      const normalMap = textureRef(material?.normalTexture, material?.normalTexture?.scale ?? 1);
      const occlusionMap = textureRef(material?.occlusionTexture, material?.occlusionTexture?.strength ?? 1);
      const metallicRoughnessMap = textureRef(material?.pbrMetallicRoughness?.metallicRoughnessTexture);
      // A colour map used as the emissive texture would otherwise add itself on top of the model.
      const emissiveMap = emissiveTexture !== undefined && colourTexture !== emissiveTexture
        ? textureRef(emissiveTexture)
        : undefined;
      // Keep the material's emissive factor even when an emissive map exists: the factor is the
      // multiplier for that map. Setting it to zero here made every mapped glow render black.
      const flatEmissive = material?.emissiveFactor && colourTexture !== emissiveTexture
        ? [material.emissiveFactor[0] ?? 0, material.emissiveFactor[1] ?? 0, material.emissiveFactor[2] ?? 0] as [number, number, number]
        : [0, 0, 0] as [number, number, number];
      const tangents = uvs ? makeTangents(positions, normals, uvs, indices) : undefined;
      primitives.push({
        name: material?.name ?? "part",
        color: [base[0] ?? 0.7, base[1] ?? 0.7, base[2] ?? 0.7],
        emissive: flatEmissive,
        metallic: material?.pbrMetallicRoughness?.metallicFactor ?? 0.05,
        roughness: material?.pbrMetallicRoughness?.roughnessFactor ?? 0.8,
        positions,
        normals,
        colors,
        indices,
        ...(uvs ? { uvs, tangents } : {}),
        ...(uvs && texture !== undefined ? { texture } : {}),
        ...(uvs && normalMap ? { normalTexture: normalMap } : {}),
        ...(uvs && occlusionMap ? { occlusionTexture: occlusionMap } : {}),
        ...(uvs && emissiveMap ? { emissiveTexture: emissiveMap } : {}),
        ...(uvs && metallicRoughnessMap ? { metallicRoughnessTexture: metallicRoughnessMap } : {}),
      });

      for (let i = 0; i < positions.length; i += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          const value = positions[i + axis];
          if (value < min[axis]) min[axis] = value;
          if (value > max[axis]) max[axis] = value;
        }
      }
    }
  }
  if (primitives.length === 0) throw new Error("That mesh has no geometry to show.");

  const images: PreviewImage[] = [];
  const textureByImage = new Map<number, { sampler?: number }>();
  for (const texture of json.textures ?? []) {
    if (texture.source !== undefined && !textureByImage.has(texture.source)) textureByImage.set(texture.source, texture);
  }
  for (const [index, image] of (json.images ?? []).entries()) {
    if (image.bufferView === undefined || !data) continue;
    const view = json.bufferViews[image.bufferView];
    if (!view) continue;
    const start = view.byteOffset ?? 0;
    const texture = textureByImage.get(index);
    const sampler = texture?.sampler !== undefined ? json.samplers?.[texture.sampler] : undefined;
    images.push({
      bytes: bin!.subarray(start, start + view.byteLength),
      mimeType: image.mimeType ?? "image/png",
      wrapS: sampler?.wrapS ?? 10497,
      wrapT: sampler?.wrapT ?? 10497,
    });
  }
  return { primitives, min, max, images };
}

/**
 * Replaces one embedded image without changing the mesh or its UVs. When the new PNG fits in the
 * existing image region it is overwritten in place; otherwise it is appended and the image points
 * at the new buffer view. Existing accessors keep their offsets either way. Used by the texture
 * painter.
 */
export function replaceGlbImage(bytes: Uint8Array, imageIndex: number, imageBytes: Uint8Array): Uint8Array {
  if (imageBytes.length < 8 || imageBytes[0] !== 0x89 || String.fromCharCode(...imageBytes.subarray(1, 4)) !== "PNG") {
    throw new Error("The texture editor did not produce a PNG image.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error("That mesh file is not a binary glTF mesh.");
  let offset = 12;
  let json: EditableGlb | null = null;
  let bin: Uint8Array | null = null;
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + length > bytes.byteLength) throw new Error("That mesh file is truncated.");
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + length))) as EditableGlb;
    else if (type === 0x004e4942) bin = bytes.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json || !bin) throw new Error("That mesh has no embedded texture data.");
  if (!json.images?.[imageIndex]) throw new Error("That mesh does not have the texture the editor expected.");
  if (!json.bufferViews || !json.buffers?.[0]) throw new Error("That mesh cannot accept an edited texture.");

  const target = json.images[imageIndex];
  const viewIndex = target.bufferView;
  const oldView = viewIndex === undefined ? null : json.bufferViews[viewIndex];
  const sharedView = (json.images ?? []).filter((image) => image.bufferView === viewIndex).length !== 1;
  const accessorUsesView = json.accessors?.some((accessor) => accessor.bufferView === viewIndex) ?? false;
  let nextBin: Uint8Array;
  if (oldView && oldView.buffer === 0 && viewIndex !== undefined && !sharedView && !accessorUsesView && imageBytes.byteLength <= oldView.byteLength) {
    // The common paint edit compresses smaller than the original atlas. Reuse that region so the
    // GLB does not grow by another copy of the image on every stroke.
    nextBin = new Uint8Array(bin);
    nextBin.set(imageBytes, oldView.byteOffset ?? 0);
    oldView.byteLength = imageBytes.byteLength;
    target.mimeType = "image/png";
    delete target.uri;
  } else {
    const alignedStart = (bin.byteLength + 3) & ~3;
    nextBin = new Uint8Array((alignedStart + imageBytes.byteLength + 3) & ~3);
    nextBin.set(bin);
    nextBin.set(imageBytes, alignedStart);
    json.bufferViews.push({ buffer: 0, byteOffset: alignedStart, byteLength: imageBytes.byteLength });
    target.bufferView = json.bufferViews.length - 1;
    target.mimeType = "image/png";
    delete target.uri;
  }
  json.buffers[0].byteLength = nextBin.byteLength;

  const encoded = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = (encoded.byteLength + 3) & ~3;
  const total = 12 + 8 + jsonLength + 8 + nextBin.byteLength;
  const out = new Uint8Array(total);
  const outView = new DataView(out.buffer);
  out.set([0x67, 0x6c, 0x54, 0x46], 0);
  outView.setUint32(4, 2, true);
  outView.setUint32(8, total, true);
  outView.setUint32(12, jsonLength, true);
  outView.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLength);
  out.set(encoded, 20);
  const binHeader = 20 + jsonLength;
  outView.setUint32(binHeader, nextBin.byteLength, true);
  outView.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(nextBin, binHeader + 8);
  return out;
}

type EditableGlb = {
  bufferViews?: Array<{ buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }>;
  buffers?: Array<{ byteLength: number }>;
  images?: Array<{ bufferView?: number; mimeType?: string; uri?: string }>;
  accessors?: Array<{ bufferView?: number }>;
  [key: string]: unknown;
};

function sequential(count: number): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = i;
  return out;
}

/**
 * Per-vertex tangents for normal mapping. The GLB does not carry TANGENT, and deriving a basis
 * from screen-space derivatives is unreliable at UV seams; building it from UV and position
 * derivatives keeps mirrored faces and the cylindrical texture seam consistent.
 */
function makeTangents(
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array,
  indices: Uint32Array,
): Float32Array {
  const count = positions.length / 3;
  const tan = new Float32Array(count * 3);
  const bitan = new Float32Array(count * 3);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i];
    const b = indices[i + 1];
    const c = indices[i + 2];
    if (a >= count || b >= count || c >= count) continue;
    const abx = positions[b * 3] - positions[a * 3];
    const aby = positions[b * 3 + 1] - positions[a * 3 + 1];
    const abz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const acx = positions[c * 3] - positions[a * 3];
    const acy = positions[c * 3 + 1] - positions[a * 3 + 1];
    const acz = positions[c * 3 + 2] - positions[a * 3 + 2];
    const du1 = uvs[b * 2] - uvs[a * 2];
    const dv1 = uvs[b * 2 + 1] - uvs[a * 2 + 1];
    const du2 = uvs[c * 2] - uvs[a * 2];
    const dv2 = uvs[c * 2 + 1] - uvs[a * 2 + 1];
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-10) continue;
    const r = 1 / det;
    const tx = (abx * dv2 - acx * dv1) * r;
    const ty = (aby * dv2 - acy * dv1) * r;
    const tz = (abz * dv2 - acz * dv1) * r;
    const bx = (acx * du1 - abx * du2) * r;
    const by = (acy * du1 - aby * du2) * r;
    const bz = (acz * du1 - abz * du2) * r;
    for (const v of [a, b, c]) {
      tan[v * 3] += tx;
      tan[v * 3 + 1] += ty;
      tan[v * 3 + 2] += tz;
      bitan[v * 3] += bx;
      bitan[v * 3 + 1] += by;
      bitan[v * 3 + 2] += bz;
    }
  }
  const out = new Float32Array(count * 4);
  for (let v = 0; v < count; v += 1) {
    const nx = normals[v * 3];
    const ny = normals[v * 3 + 1];
    const nz = normals[v * 3 + 2];
    let tx = tan[v * 3];
    let ty = tan[v * 3 + 1];
    let tz = tan[v * 3 + 2];
    const dot = tx * nx + ty * ny + tz * nz;
    tx -= nx * dot;
    ty -= ny * dot;
    tz -= nz * dot;
    const length = Math.hypot(tx, ty, tz) || 1;
    tx /= length;
    ty /= length;
    tz /= length;
    const handed = (ty * nz - tz * ny) * bitan[v * 3]
      + (tz * nx - tx * nz) * bitan[v * 3 + 1]
      + (tx * ny - ty * nx) * bitan[v * 3 + 2] < 0 ? -1 : 1;
    out[v * 4] = tx;
    out[v * 4 + 1] = ty;
    out[v * 4 + 2] = tz;
    out[v * 4 + 3] = handed;
  }
  return out;
}

/** Area-weighted per-triangle normals, for files that arrive without NORMAL data. */
function flatNormals(positions: Float32Array, indices: ArrayLike<number>): Float32Array {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const abx = positions[b] - positions[a];
    const aby = positions[b + 1] - positions[a + 1];
    const abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a];
    const acy = positions[c + 1] - positions[a + 1];
    const acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    for (const at of [a, b, c]) {
      out[at] += nx;
      out[at + 1] += ny;
      out[at + 2] += nz;
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const length = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= length;
    out[i + 1] /= length;
    out[i + 2] /= length;
  }
  return out;
}
