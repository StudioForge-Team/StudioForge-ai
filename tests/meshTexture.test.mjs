import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import { addTextureToGlb, boxAtlas, buildFrontAtlas, buildWrapAtlas, encodeTextureMaps, encodeTexturePng, estimateFrontAngle, paletteFromPrompt, projectTexture, removeImageBackground, removeWatermark, simplifyGlbToBudget, tintMesh, PROJECTED_BACK_UV_END, PROJECTED_BACK_UV_START, PROJECTED_FRONT_ATLAS_FRACTION, PROJECTED_FRONT_UV_MAX } from "../dist-electron/meshTexture.js";
import { generateSurfaceTexture } from "../dist-electron/surfaceTexture.js";

/** Builds a minimal indexed GLB for the texture-projection tests. */
function writeGlb(positions, normals, indices) {
  const pad4 = (n) => (n + 3) & ~3;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[i + axis]);
      max[axis] = Math.max(max[axis], positions[i + axis]);
    }
  }
  const posBytes = Buffer.from(positions.buffer, 0, positions.byteLength);
  const normBytes = Buffer.from(normals.buffer, 0, normals.byteLength);
  const indexBytes = Buffer.from(new Uint32Array(indices).buffer);
  const binary = Buffer.concat([
    posBytes,
    Buffer.alloc(pad4(posBytes.length) - posBytes.length),
    normBytes,
    Buffer.alloc(pad4(normBytes.length) - normBytes.length),
    indexBytes,
    Buffer.alloc(pad4(indexBytes.length) - indexBytes.length),
  ]);
  const document = {
    asset: { version: "2.0", generator: "StudioForge test mesh" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.85, 0.85, 0.87, 1], metallicFactor: 0.05, roughnessFactor: 0.72 } }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes.length, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes.length), byteLength: normBytes.length, target: 34962 },
      { buffer: 0, byteOffset: pad4(posBytes.length) + pad4(normBytes.length), byteLength: indexBytes.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5125, count: indices.length, type: "SCALAR" },
    ],
  };
  let jsonText = JSON.stringify(document);
  while (jsonText.length % 4 !== 0) jsonText += " ";
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + Buffer.byteLength(jsonText) + 8 + binary.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(Buffer.byteLength(jsonText), 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binary.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, Buffer.from(jsonText), binHeader, binary]);
}

/** A tiny triangle with per-vertex colour, enough to exercise the projection path. */
function colouredTriangle(normalZ = 1, reverse = false, uvs = null) {
  const positions = Buffer.alloc(36);
  const values = [-1, -1, 0, 1, -1, 0, 0, 1, 0];
  values.forEach((value, index) => positions.writeFloatLE(value, index * 4));
  const normals = Buffer.alloc(36);
  for (let i = 0; i < 3; i += 1) normals.writeFloatLE(normalZ, i * 12 + 8);
  const colors = Buffer.from([255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255]);
  const indices = Buffer.alloc(6);
  indices.writeUInt16LE(0, 0);
  indices.writeUInt16LE(reverse ? 2 : 1, 2);
  indices.writeUInt16LE(reverse ? 1 : 2, 4);
  const uvBuffer = uvs ? Buffer.alloc(uvs.length * 4) : null;
  if (uvBuffer && uvs) uvs.forEach((value, index) => uvBuffer.writeFloatLE(value, index * 4));
  const uvLength = uvBuffer?.length ?? 0;
  const indexOffset = 84 + uvLength;
  const bin = Buffer.concat([positions, normals, colors, ...(uvBuffer ? [uvBuffer] : []), indices, Buffer.alloc(4)]);
  const indexAccessor = uvs ? 4 : 3;
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 12 },
      ...(uvBuffer ? [{ buffer: 0, byteOffset: 84, byteLength: uvLength }] : []),
      { buffer: 0, byteOffset: indexOffset, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 2, componentType: 5121, normalized: true, count: 3, type: "VEC4" },
      ...(uvBuffer ? [{ bufferView: 3, componentType: 5126, count: 3, type: "VEC2" }] : []),
      { bufferView: uvs ? 4 : 3, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2, ...(uvBuffer ? { TEXCOORD_0: 3 } : {}) }, indices: indexAccessor, material: 0 }] }],
  };
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += " ";
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(text.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, Buffer.from(text), binHeader, bin]);
}

function readColours(glb) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
  const accessor = json.accessors[2];
  const view = json.bufferViews[accessor.bufferView];
  const start = 20 + jsonLength + 8 + (view.byteOffset ?? 0);
  return [0, 1, 2].map((vertex) => Array.from(glb.subarray(start + vertex * 4, start + vertex * 4 + 3)));
}

test("projects the source image onto front-facing vertex colours", () => {
  const image = {
    width: 2,
    height: 2,
    data: new Uint8Array([
      0, 255, 0, 255, 255, 255, 0, 255,
      255, 0, 0, 255, 0, 0, 255, 255,
    ]),
  };
  const result = projectTexture(colouredTriangle(), image);
  assert.equal(result.changed, 3);
  const [left, right, top] = readColours(result.glb);
  assert.ok(left[0] > 240 && left[1] < 10 && left[2] < 10, `bottom-left should be red, got ${left}`);
  assert.ok(right[0] < 10 && right[1] < 10 && right[2] > 240, `bottom-right should be blue, got ${right}`);
  assert.ok(top[0] > 100 && top[1] > 240 && top[2] < 10, `top should blend green/yellow, got ${top}`);
});

test("applies the modeler's PBR finish to the textured material", () => {
  const png = encodeTexturePng({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  });
  const textured = addTextureToGlb(colouredTriangle(), png, { metallic: 0.78, roughness: 0.3 });
  const jsonLength = textured.glb.readUInt32LE(12);
  const json = JSON.parse(textured.glb.toString("utf8", 20, 20 + jsonLength));
  assert.equal(json.materials[0].pbrMetallicRoughness.metallicFactor, 0.78);
  assert.equal(json.materials[0].pbrMetallicRoughness.roughnessFactor, 0.3);
});

test("embeds a tangent-space normal map alongside the base colour", () => {
  const maps = encodeTextureMaps({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  }, { columns: 64, rows: 64 });
  assert.ok(maps);
  assert.equal(maps.normal.subarray(1, 4).toString("ascii"), "PNG");
  const textured = addTextureToGlb(colouredTriangle(), maps.base, { normalPng: maps.normal, normalScale: 0.6 });
  const jsonLength = textured.glb.readUInt32LE(12);
  const json = JSON.parse(textured.glb.toString("utf8", 20, 20 + jsonLength));
  assert.equal(json.images.length, 2);
  assert.equal(json.textures.length, 2);
  assert.deepEqual(json.materials[0].normalTexture, { index: 1, scale: 0.6 });
});

test("adds a real UV map and an embedded base-colour texture", () => {
  const png = encodeTexturePng({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  }, { projection: "cylindrical" });
  assert.equal(png.subarray(1, 4).toString("ascii"), "PNG");
  const textured = addTextureToGlb(colouredTriangle(), png, { projection: "cylindrical" });
  assert.ok(textured.changed > 0);
  const jsonLength = textured.glb.readUInt32LE(12);
  const json = JSON.parse(textured.glb.toString("utf8", 20, 20 + jsonLength));
  const primitive = json.meshes[0].primitives[0];
  assert.equal(primitive.attributes.COLOR_0, undefined, "the texture replaces old vertex colours");
  assert.ok(primitive.attributes.TEXCOORD_0 !== undefined);
  assert.equal(json.images.length, 1);
  assert.equal(json.textures.length, 1);
  assert.equal(json.materials[0].pbrMetallicRoughness.baseColorTexture.index, 0);
  assert.deepEqual(json.materials[0].pbrMetallicRoughness.baseColorFactor, [1, 1, 1, 1]);

  const reader = glbBin(textured.glb);
  const uv = readUvs(reader, primitive);
  // A cylinder, not a flat card: the front vertex sits at the middle of the map and the two
  // sides sit a quarter-turn either way, so the image wraps rather than being stamped on.
  assert.equal(round(uv[0][0]), 0.25);
  assert.equal(round(uv[1][0]), 0.75);
  assert.equal(round(uv[2][0]), 0.5);
  assert.deepEqual(uv.map(([, v]) => round(v)), [1, 1, 0]);
});

test("keeps a full authored UV layout when applying a tiling surface map", () => {
  const png = encodeTexturePng({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  });
  const authored = [0, 0, 1, 0, 0.5, 1];
  const textured = addTextureToGlb(colouredTriangle(1, false, authored), png, {
    projection: "cylindrical",
    uvMode: "auto",
  });
  assert.equal(textured.uvs, "preserved");
  const reader = glbBin(textured.glb);
  const uv = readUvs(reader, reader.json.meshes[0].primitives[0]);
  assert.deepEqual(uv.map(([u, v]) => [round(u), round(v)]), [[0, 0], [1, 0], [0.5, 1]]);
});

test("surface maps use the AI's painted 360° views as a full-colour atlas", () => {
  const solid = (red, green, blue) => {
    const width = 32;
    const height = 32;
    const data = new Uint8Array(width * height * 4);
    for (let index = 0; index < data.length; index += 4) {
      data[index] = red;
      data[index + 1] = green;
      data[index + 2] = blue;
      data[index + 3] = 255;
    }
    return { width, height, data };
  };
  const result = generateSurfaceTexture(colouredTriangle(), "a knight holding a sword", {
    kind: "metal",
    size: 128,
    views360: {
      front: solid(190, 200, 220),
      back: solid(40, 60, 100),
      left: solid(70, 90, 130),
      right: solid(150, 160, 180),
    },
  });
  assert.equal(result.aiPainted, true);
  assert.match(result.method, /^ai-360/);
  assert.equal(result.uv, "cylindrical");
  const reader = glbBin(result.glb);
  const primitive = reader.json.meshes[0].primitives[0];
  assert.equal(primitive.attributes.COLOR_0, undefined, "the painted atlas should supply the colour");
  assert.equal(reader.json.images.length, 3, "base, normal and ORM maps were not all embedded");
  assert.equal(reader.json.materials[0].pbrMetallicRoughness.baseColorTexture.index, 0);
});

test("surface maps wrap an AI front reference when orbit views are unavailable", () => {
  const width = 32;
  const height = 32;
  const data = new Uint8Array(width * height * 4);
  for (let index = 0; index < data.length; index += 4) {
    data[index] = 180;
    data[index + 1] = 70;
    data[index + 2] = 40;
    data[index + 3] = 255;
  }
  const result = generateSurfaceTexture(colouredTriangle(), "a red fox", {
    kind: "hide",
    size: 128,
    reference: { width, height, data },
  });
  assert.equal(result.aiPainted, true);
  assert.match(result.method, /^ai-front/);
  assert.equal(result.uv, "cylindrical");
  const reader = glbBin(result.glb);
  assert.equal(reader.json.images.length, 3);
  assert.equal(reader.json.meshes[0].primitives[0].attributes.COLOR_0, undefined);

  const detail = generateSurfaceTexture(colouredTriangle(), "a red fox", {
    kind: "hide",
    size: 128,
    reference: { width, height, data },
    atlasColor: "detail",
  });
  assert.match(detail.method, /^ai-front-detail/);
  const detailReader = glbBin(detail.glb);
  assert.ok(detailReader.json.meshes[0].primitives[0].attributes.COLOR_0 !== undefined, "planned colours were replaced by the AI atlas");
});

test("surface maps keep authored UVs and otherwise generate a full unwrap", () => {
  const authored = [0, 0, 1, 0, 0.5, 1];
  const preserved = generateSurfaceTexture(colouredTriangle(1, false, authored), "a steel blade", {
    kind: "metal",
    size: 128,
  });
  assert.equal(preserved.uv, "preserved");
  const generated = generateSurfaceTexture(colouredTriangle(), "a steel blade", {
    kind: "metal",
    size: 128,
  });
  assert.equal(generated.uv, "box");
  const degenerate = generateSurfaceTexture(colouredTriangle(1, false, [0, 0, 0, 0, 0, 0]), "a steel blade", {
    kind: "metal",
    size: 128,
  });
  assert.equal(degenerate.uv, "box", "an all-zero UV layout should be replaced");
});

function glbBin(glb) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
  const binStart = 20 + jsonLength + 8;
  return { glb, json, binStart };
}

function readUvs({ glb, json, binStart }, primitive, countOverride) {
  const accessor = json.accessors[primitive.attributes.TEXCOORD_0];
  const view = json.bufferViews[accessor.bufferView];
  const start = binStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = view.byteStride ?? 8;
  const count = countOverride ?? accessor.count;
  return Array.from({ length: count }, (_, vertex) => [
    glb.readFloatLE(start + vertex * stride),
    glb.readFloatLE(start + vertex * stride + 4),
  ]);
}

function round(value) {
  return Number(value.toFixed(6));
}

/** A flat, asymmetric card so the front-angle search has a silhouette to match. */
function lShapedCard() {
  const quads = [
    [[-1, -1], [1, -1], [1, 0], [-1, 0]],
    [[-1, 0], [0, 0], [0, 1], [-1, 1]],
  ];
  const positions = [];
  const normals = [];
  const colours = [];
  const indices = [];
  for (const quad of quads) {
    const base = positions.length / 3;
    for (const [x, y] of quad) {
      positions.push(x, y, 0);
      normals.push(0, 0, 1);
      colours.push(230, 40, 30, 255);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const positionBuffer = Buffer.from(new Float32Array(positions).buffer);
  const normalBuffer = Buffer.from(new Float32Array(normals).buffer);
  const colourBuffer = Buffer.from(Uint8Array.from(colours));
  const indexBuffer = Buffer.from(Uint16Array.from(indices).buffer);
  const bin = Buffer.concat([positionBuffer, normalBuffer, colourBuffer, indexBuffer]);
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBuffer.length },
      { buffer: 0, byteOffset: positionBuffer.length, byteLength: normalBuffer.length },
      { buffer: 0, byteOffset: positionBuffer.length + normalBuffer.length, byteLength: colourBuffer.length },
      { buffer: 0, byteOffset: positionBuffer.length + normalBuffer.length + colourBuffer.length, byteLength: indexBuffer.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: positions.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5121, normalized: true, count: positions.length / 3, type: "VEC4" },
      { bufferView: 3, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0 }] }],
  };
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += " ";
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(text.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, Buffer.from(text), binHeader, bin]);
}

/** The same card, painted into an image so the front-angle search has a reference. */
function lShapedImage() {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x / (size - 1)) * 2 - 1;
      const ny = 1 - (y / (size - 1)) * 2;
      const inCard = nx >= -1 && nx <= 1 && ny >= -1 && ny <= 1 && !(nx > 0 && ny > 0);
      const at = (y * size + x) * 4;
      if (!inCard) continue;
      data[at] = 230;
      data[at + 1] = 40;
      data[at + 2] = 30;
      data[at + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

test("finds the view the reference was taken from", () => {
  const angle = estimateFrontAngle(lShapedCard(), lShapedImage());
  assert.ok(Math.abs(Math.cos(angle) - 1) < 0.2, `the card faces +Z, got ${angle}`);
});

test("stores the front image across the projection region and carries side material onto the back", () => {
  const width = 100;
  const data = new Uint8Array(width * width * 4);
  for (let y = 0; y < width; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      data[at] = x < width / 2 ? 230 : 30;
      data[at + 1] = 30;
      data[at + 2] = x < width / 2 ? 30 : 220;
      data[at + 3] = 255;
    }
  }
  const atlas = buildFrontAtlas({ width, height: width, data }, { columns: 100, rows: 50 });
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  assert.ok(pixel(2, 25)[0] > 180, "the left edge of the photo stays on the left edge of the atlas");
  assert.ok(pixel(frontWidth - 6, 25)[2] > 180, "the right edge of the photo stays on the right side of the atlas");
  const leftBack = pixel(frontWidth + 1, 25);
  const rightBack = pixel(atlas.width - 1, 25);
  assert.ok(leftBack[0] > leftBack[2], `the left rear should continue the red side, got ${leftBack}`);
  assert.ok(rightBack[2] > rightBack[0], `the right rear should continue the blue side, got ${rightBack}`);
});

test("samples the subject crop instead of the backdrop beside a narrow subject", () => {
  // A narrow subject with a green left half and red right half. The row's material is the
  // yellow average of its two edges; sampling the full crop would paint that yellow across
  // the right side instead of bringing the red half forward.
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 28; x <= 35; x += 1) {
      const at = (y * size + x) * 4;
      const green = x <= 31;
      data[at] = green ? 0 : 255;
      data[at + 1] = green ? 255 : 0;
      data[at + 2] = 0;
      data[at + 3] = 255;
    }
  }
  const atlas = buildFrontAtlas({ width: size, height: size, data }, { columns: 100, rows: 64 });
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const [red, green, blue] = pixel(Math.round(frontWidth * 0.7), 32);
  assert.ok(red > 200 && green < 80 && blue < 80, `the row's red half should reach the atlas, got ${[red, green, blue]}`);
});

test("reduces a dense sculpt to Roblox's triangle budget", async () => {
  const side = 24;
  const positions = new Float32Array(side * side * 3);
  const normals = new Float32Array(side * side * 3);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const at = (y * side + x) * 3;
      positions[at] = x / (side - 1);
      positions[at + 1] = Math.sin(x * 0.4) * Math.cos(y * 0.4) * 0.2;
      positions[at + 2] = y / (side - 1);
      normals[at + 1] = 1;
    }
  }
  const indices = [];
  for (let y = 0; y < side - 1; y += 1) {
    for (let x = 0; x < side - 1; x += 1) {
      const a = y * side + x;
      const b = a + 1;
      const c = a + side;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const dense = writeGlb(positions, normals, indices);
  const capped = await simplifyGlbToBudget(dense, 250);
  const reader = glbBin(capped);
  const primitive = reader.json.meshes[0].primitives[0];
  const count = reader.json.accessors[primitive.indices].count;
  assert.ok(indices.length / 3 > 250);
  assert.ok(count > 0 && count / 3 <= 250, `expected <= 250 triangles, got ${count / 3}`);
  assert.equal(reader.json.accessors[primitive.attributes.POSITION].type, "VEC3");
});

test("joins the front projection to the back panel at both silhouette edges", () => {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 8; y < 56; y += 1) {
    for (let x = 8; x < 56; x += 1) {
      const at = (y * size + x) * 4;
      // A dark photo edge is what produced a hard step against the old material strip.
      data[at] = x >= 52 ? 30 : 205;
      data[at + 1] = x >= 52 ? 30 : 165;
      data[at + 2] = x >= 52 ? 30 : 20;
      data[at + 3] = 255;
    }
  }
  const atlas = buildFrontAtlas({ width: size, height: size, data }, { columns: 400, rows: 200, smoothHidden: true });
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const front = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  for (let y = 40; y < 160; y += 10) {
    const leftFront = pixel(0, y);
    const leftBack = pixel(front, y);
    const rightFront = pixel(front - 1, y);
    const rightBack = pixel(atlas.width - 1, y);
    const leftDelta = Math.max(...leftFront.map((value, channel) => Math.abs(value - leftBack[channel])));
    const rightDelta = Math.max(...rightFront.map((value, channel) => Math.abs(value - rightBack[channel])));
    assert.ok(leftDelta <= 2, `the left seam must stay continuous at row ${y}, got ${leftFront} vs ${leftBack}`);
    assert.ok(rightDelta <= 2, `the right seam must stay continuous at row ${y}, got ${rightFront} vs ${rightBack}`);
  }
  const inside = pixel(front - 40, 100);
  assert.ok(inside[0] > 180 && inside[2] < 80, `the projected photo must keep its detail inside the edge, got ${inside}`);
});

test("keeps the reference matte rim out of the side seam", () => {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 8; y <= 55; y += 1) {
    for (let x = 8; x <= 55; x += 1) {
      const at = (y * size + x) * 4;
      const rim = x === 8 || x === 55;
      data[at] = rim ? 22 : 225;
      data[at + 1] = rim ? 15 : 45;
      data[at + 2] = rim ? 12 : 30;
      data[at + 3] = 255;
    }
  }
  const atlas = buildFrontAtlas({ width: size, height: size, data }, { columns: 160, rows: 80 });
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const front = pixel(0, 40);
  const back = pixel(frontWidth, 40);
  assert.ok(front[0] > 150, `the dark matte rim must not become the seam, got ${front}`);
  assert.ok(back[0] > 150, `the back must join the interior edge, got ${back}`);
  assert.ok(Math.max(...front.map((value, channel) => Math.abs(value - back[channel]))) <= 2, `the seam must match, got ${front} vs ${back}`);
});

test("projects a flat front linearly instead of squeezing it into a panorama", () => {
  const png = encodeTexturePng({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  });
  const textured = addTextureToGlb(colouredTriangle(), png, { projection: "front" });
  const reader = glbBin(textured.glb);
  const primitive = reader.json.meshes[0].primitives[0];
  const uv = readUvs(reader, primitive);
  assert.deepEqual(uv.map(([u]) => round(u)), [0, PROJECTED_FRONT_UV_MAX, round(PROJECTED_FRONT_UV_MAX * 0.5)]);
  assert.deepEqual(uv.map(([, v]) => round(v)), [1, 1, 0]);
  assert.equal(reader.json.samplers[0].wrapS, 33071);
});

test("keeps a narrow head row in global position instead of stretching it to the silhouette", () => {
  const png = encodeTexturePng({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  });
  // A trapezoid: the bottom spans the full width, the top is deliberately narrow. A row-
  // normalized projection would stretch the two top vertices to the far left and right.
  const positions = Float32Array.from([
    -1, -1, 0,
    1, -1, 0,
    0.2, 1, 0,
    -0.2, 1, 0,
  ]);
  const normals = Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = Uint16Array.from([0, 1, 2, 0, 2, 3]);
  const trapezoid = writeGlb(positions, normals, indices);
  const reader = glbBin(addTextureToGlb(trapezoid, png, { projection: "front" }).glb);
  const primitive = reader.json.meshes[0].primitives[0];
  const uv = readUvs(reader, primitive);
  assert.ok(uv.length >= 4);
  assert.ok(uv[3][0] > 0.3 && uv[3][0] < 0.45, `the left top vertex should stay near the centre, got ${uv[3][0]}`);
  assert.ok(uv[2][0] > 0.5 && uv[2][0] < 0.7, `the right top vertex should stay near the centre, got ${uv[2][0]}`);
});

test("spreads back-face vertices across a textured back panel", () => {
  const png = encodeTexturePng({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]),
  });
  const textured = addTextureToGlb(colouredTriangle(-1, true), png, { projection: "front" });
  const reader = glbBin(textured.glb);
  const primitive = reader.json.meshes[0].primitives[0];
  const uv = readUvs(reader, primitive);
  const us = uv.map(([u]) => round(u)).sort((a, b) => a - b);
  assert.deepEqual(us, [
    PROJECTED_BACK_UV_START,
    round((PROJECTED_BACK_UV_START + PROJECTED_BACK_UV_END) / 2),
    PROJECTED_BACK_UV_END,
  ]);
  assert.ok(uv.some(([u]) => u > PROJECTED_BACK_UV_START + 0.01), "the back is not collapsed to one texture column");
});

test("cleans misplaced dark body details while preserving the face and a clean back", () => {
  const size = 96;
  const data = new Uint8Array(size * size * 4);
  for (let y = 8; y <= 88; y += 1) {
    for (let x = 8; x <= 88; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = 220;
      data[at + 1] = 30;
      data[at + 2] = 20;
      data[at + 3] = 255;
    }
  }
  const paintBlack = (x0, x1, y0, y1) => {
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const at = (y * size + x) * 4;
        data[at] = 10;
        data[at + 1] = 10;
        data[at + 2] = 10;
      }
    }
  };
  // A face feature belongs on the head; a detached hand at the side belongs nowhere when the
  // sculpt's arm pose differs from the reference.
  paintBlack(42, 54, 22, 36);
  paintBlack(12, 28, 60, 78);
  const atlas = buildFrontAtlas(
    { width: size, height: size, data },
    { columns: 192, rows: 192, cleanBody: true, backBody: true },
  );
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const fromSource = (sx, sy) => {
    const x = Math.round(((sx - 8) / 80) * (frontWidth - 1));
    const y = Math.round(((sy - 8) / 80) * (atlas.height - 1));
    return Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  };
  const eye = fromSource(48, 29);
  assert.ok(Math.max(...eye) < 90, `the face eye should survive, got ${eye}`);
  const hand = fromSource(20, 70);
  assert.ok(hand[0] > 120 && hand[1] < 100, `the misplaced hand should become body colour, got ${hand}`);
  const backX = frontWidth + Math.round((atlas.width - frontWidth) / 2);
  const eyeRow = Math.round(((29 - 8) / 80) * (atlas.height - 1));
  const back = Array.from(atlas.data.subarray((eyeRow * atlas.width + backX) * 4, (eyeRow * atlas.width + backX) * 4 + 3));
  assert.ok(back[0] > 120 && back[1] < 100, `the back must not copy the eye row, got ${back}`);
});

test("fills the empty top of the reference with body colour instead of the horn rim", () => {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 24; y <= 55; y += 1) {
    for (let x = 16; x <= 47; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = 220;
      data[at + 1] = 30;
      data[at + 2] = 20;
      data[at + 3] = 255;
    }
  }
  const horn = (x0, x1) => {
    for (let y = 16; y <= 29; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const at = (y * size + x) * 4;
        data[at] = 10;
        data[at + 1] = 10;
        data[at + 2] = 10;
        data[at + 3] = 255;
      }
    }
  };
  horn(12, 19);
  horn(44, 51);
  const atlas = buildFrontAtlas({ width: size, height: size, data }, { columns: 128, rows: 128, backBody: true });
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const row = Math.round(((20 - 16) / (55 - 16)) * (atlas.height - 1));
  const pixel = (x) => Array.from(atlas.data.subarray((row * atlas.width + x) * 4, (row * atlas.width + x) * 4 + 3));
  const front = pixel(Math.round(frontWidth / 2));
  assert.ok(front[0] > 120 && front[1] < 100, `the empty crown should use body red, got ${front}`);
  const back = pixel(frontWidth + Math.round((atlas.width - frontWidth) / 2));
  assert.ok(back[0] > 120 && back[1] < 100, `the rear crown should use body red, got ${back}`);
});

test("carries the front's broad colour regions onto the back", () => {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 6; y < 58; y += 1) {
    for (let x = 8; x < 56; x += 1) {
      const at = (y * size + x) * 4;
      const left = x < 24;
      const middle = x >= 24 && x < 40;
      data[at] = left ? 235 : middle ? 30 : 20;
      data[at + 1] = left ? 120 : middle ? 190 : 80;
      data[at + 2] = left ? 25 : middle ? 45 : 225;
      data[at + 3] = 255;
    }
  }
  const atlas = buildFrontAtlas(
    { width: size, height: size, data },
    { columns: 200, rows: 100, backBody: true },
  );
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const leftBack = pixel(frontWidth + 6, 50);
  const centreBack = pixel(frontWidth + 10, 50);
  const rightBack = pixel(atlas.width - 8, 50);
  assert.ok(leftBack[2] > centreBack[2] + 5, `the mirrored blue side should reach the left rear, got ${leftBack} vs ${centreBack}`);
  assert.ok(rightBack[0] > centreBack[0] + 5, `the mirrored warm side should reach the right rear, got ${rightBack} vs ${centreBack}`);
});

test("wraps the front's torso colour around the back instead of leaving one patch", () => {
  const size = 96;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      // A large red head and legs dominate the whole image, so the old global body colour
      // painted the rear red. The green torso should still wrap around as clothing.
      const green = y >= 44 && y < 86;
      data[at] = green ? 28 : 220;
      data[at + 1] = green ? 155 : 35;
      data[at + 2] = green ? 55 : 25;
      data[at + 3] = 255;
    }
  }
  const atlas = buildFrontAtlas(
    { width: size, height: size, data },
    { columns: 240, rows: 120, backBody: true },
  );
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const backPanel = atlas.width - frontWidth;
  const torsoRow = Math.round((65 / size) * (atlas.height - 1));
  const backSamples = [0.22, 0.5, 0.78].map((across) => pixel(frontWidth + Math.round(backPanel * across), torsoRow));
  assert.ok(backSamples.some((colour) => colour[1] > colour[0] + 30), `the shirt must reach the rear, got ${JSON.stringify(backSamples)}`);
  const head = pixel(frontWidth + Math.round(backPanel * 0.5), Math.round((20 / size) * (atlas.height - 1)));
  assert.ok(head[0] > head[1] + 40, `the head rear must stay body red, got ${head}`);
});

test("keeps the unseen back clean instead of copying the eye", () => {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 4; y < 60; y += 1) {
    for (let x = 8; x < 56; x += 1) {
      const at = (y * size + x) * 4;
      if (x < 20) {
        data[at] = 225;
        data[at + 1] = 35;
        data[at + 2] = 25;
      } else if (x >= 44) {
        data[at] = 25;
        data[at + 1] = 45;
        data[at + 2] = 225;
      } else {
        data[at] = 170;
        data[at + 1] = 130;
        data[at + 2] = 80;
      }
      data[at + 3] = 255;
    }
  }
  // A black eye near the right silhouette: the old side-band copy dragged it around the back
  // as a vertical smear. The rear should keep the row's body colour instead.
  for (let y = 18; y <= 28; y += 1) {
    for (let x = 47; x <= 52; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = 8;
      data[at + 1] = 8;
      data[at + 2] = 8;
    }
  }
  const atlas = buildFrontAtlas(
    { width: size, height: size, data },
    { columns: 400, rows: 200, backBody: true, smoothHidden: true },
  );
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const leftBack = pixel(frontWidth + 1, 100);
  const rightBack = pixel(atlas.width - 2, 100);
  const centreBack = pixel(frontWidth + 18, 100);
  const innerBack = pixel(frontWidth + 8, 100);
  assert.ok(innerBack[1] > 100, `the rear body should not be a wide side gradient, got ${innerBack}`);
  assert.ok(leftBack[0] > leftBack[2], `the left rear should continue the red side, got ${leftBack}`);
  assert.ok(rightBack[2] > rightBack[0], `the right rear should continue the blue side, got ${rightBack}`);
  assert.ok(
    Math.max(...centreBack.map((value, channel) => Math.abs(value - leftBack[channel]))) > 25,
    `the centre rear is still a flat single column: ${centreBack} vs ${leftBack}`,
  );
  // The eye sits near the right silhouette, but the rear samples the row median, not that band.
  const eyeRow = Math.round((18 / 56) * 200);
  const rearAtEye = pixel(frontWidth + 18, eyeRow);
  assert.ok(rearAtEye[0] > 80 && Math.min(...rearAtEye) > 20, `the rear copied the eye: ${rearAtEye}`);
});

test("uses the generated rear view only in the unseen panel", () => {
  const size = 64;
  const frontData = new Uint8Array(size * size * 4);
  for (let y = 8; y < 56; y += 1) {
    for (let x = 8; x < 56; x += 1) {
      const at = (y * size + x) * 4;
      frontData[at] = 210;
      frontData[at + 1] = 35;
      frontData[at + 2] = 25;
      frontData[at + 3] = 255;
    }
  }
  const back = {
    width: 48,
    height: 64,
    data: new Uint8Array(48 * 64 * 4),
  };
  for (let y = 4; y < 60; y += 1) {
    for (let x = 4; x < 44; x += 1) {
      const at = (y * 48 + x) * 4;
      back.data[at] = 30;
      back.data[at + 1] = 80;
      back.data[at + 2] = 220;
      back.data[at + 3] = 255;
    }
  }
  const atlas = buildFrontAtlas({ width: size, height: size, data: frontData }, {
    columns: 200,
    rows: 100,
    backBody: true,
    backView: back,
  });
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const frontWidth = Math.round(atlas.width * PROJECTED_FRONT_ATLAS_FRACTION);
  const front = pixel(Math.round(frontWidth / 2), 50);
  const rear = pixel(frontWidth + Math.round((atlas.width - frontWidth) / 2), 50);
  assert.ok(front[0] > front[2] + 80, `the front projection must stay untouched, got ${front}`);
  assert.ok(rear[2] > rear[0] + 80, `the generated back must fill the rear panel, got ${rear}`);
});

test("splits vertices that straddle the wrap seam", () => {
  // A ring fanned from the middle, so the wrap runs continuously from front to back and the
  // triangles either side of the seam have to be split.
  const points = [[0, 0, 0]];
  for (let step = 0; step < 8; step += 1) {
    const angle = (step / 8) * Math.PI * 2;
    points.push([Math.cos(angle), 0, Math.sin(angle)]);
  }
  const positions = Buffer.alloc(points.length * 12);
  points.forEach(([x, y, z], index) => {
    positions.writeFloatLE(x, index * 12);
    positions.writeFloatLE(y, index * 12 + 4);
    positions.writeFloatLE(z, index * 12 + 8);
  });
  const indices = Buffer.alloc(8 * 6);
  for (let step = 0; step < 8; step += 1) {
    indices.writeUInt16LE(0, step * 6);
    indices.writeUInt16LE(1 + step, step * 6 + 2);
    indices.writeUInt16LE(1 + ((step + 1) % 8), step * 6 + 4);
  }
  const bin = Buffer.concat([positions, indices]);
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: points.length * 12 }, { buffer: 0, byteOffset: points.length * 12, byteLength: indices.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: points.length, type: "VEC3", min: [-1, 0, -1], max: [1, 0, 1] },
      { bufferView: 1, componentType: 5123, count: 8 * 3, type: "SCALAR" },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
  };
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += " ";
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(text.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  const glb = Buffer.concat([header, jsonHeader, Buffer.from(text), binHeader, bin]);

  const png = encodeTexturePng({
    width: 2,
    height: 2,
    data: new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]),
  }, { projection: "cylindrical" });
  const reader = glbBin(addTextureToGlb(glb, png, { projection: "cylindrical" }).glb);
  const primitive = reader.json.meshes[0].primitives[0];
  const uv = readUvs(reader, primitive);
  assert.ok(uv.length > points.length, "the seam vertices are duplicated");
  assert.ok(uv.some(([u]) => u > 1), "the duplicate wraps past the end of the atlas");
});

test("wraps detail around the front and continues it across the back", () => {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      const inside = x >= 4 && x <= 11 && y >= 2 && y <= 13;
      if (!inside) continue;
      data[at] = 40;
      data[at + 1] = 190;
      data[at + 2] = 60;
      data[at + 3] = 255;
    }
  }
  // An eye, dead centre of the front view.
  for (let y = 6; y <= 8; y += 1) {
    for (let x = 7; x <= 8; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = 10;
      data[at + 1] = 10;
      data[at + 2] = 10;
    }
  }
  const atlas = buildWrapAtlas({ width: size, height: size, data }, { columns: 128, rows: 128 });
  assert.equal(atlas.width, 128);
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const luminance = (rgb) => rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
  let eyesOnFront = 0;
  for (let y = 32; y < 96; y += 1) if (luminance(pixel(64, y)) < 60) eyesOnFront += 1;
  let eyesOnBack = 0;
  for (let y = 0; y < 128; y += 1) if (luminance(pixel(2, y)) < 60) eyesOnBack += 1;
  assert.ok(eyesOnFront > 0, "the eye detail belongs on the front half");
  assert.equal(eyesOnBack, 0, "the back must not repeat the front detail");
  const back = pixel(2, 64);
  assert.ok(luminance(back) > 100 && back[1] > 120, `the back should continue the body colour, got ${back}`);
  for (let index = 3; index < atlas.data.length; index += 4) assert.equal(atlas.data[index], 255);
});

test("removes a flat backdrop and keeps the subject", () => {
  const data = new Uint8Array(8 * 8 * 4);
  for (let index = 0; index < 64; index += 1) {
    const at = index * 4;
    data[at] = 128;
    data[at + 1] = 128;
    data[at + 2] = 128;
    data[at + 3] = 255;
  }
  for (let y = 2; y < 6; y += 1) {
    for (let x = 2; x < 6; x += 1) {
      const at = (y * 8 + x) * 4;
      data[at] = 220;
      data[at + 1] = 40;
      data[at + 2] = 30;
    }
  }
  const subject = removeImageBackground({ width: 8, height: 8, data });
  assert.equal(subject.data[3], 0, "the border should be transparent");
  assert.equal(subject.data[(4 * 8 + 4) * 4 + 3], 255, "the subject should stay opaque");
  const png = encodeTexturePng(subject);
  assert.equal(png.subarray(1, 4).toString("ascii"), "PNG");
});

test("keeps a light subject on a flat gray backdrop", () => {
  // A cream horse on a gray studio background is only ~30 levels lighter than the backdrop.
  // The old 42-level flood treated that as background and erased the body.
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = 128;
      data[at + 1] = 128;
      data[at + 2] = 128;
      data[at + 3] = 255;
    }
  }
  for (let y = 14; y <= 50; y += 1) {
    for (let x = 18; x <= 46; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = 160;
      data[at + 1] = 152;
      data[at + 2] = 144;
    }
  }
  const matte = removeImageBackground({ width: size, height: size, data });
  const alpha = (x, y) => matte.data[(y * size + x) * 4 + 3];
  assert.equal(alpha(2, 2), 0, "the gray backdrop should be transparent");
  assert.equal(alpha(32, 32), 255, "the light subject should stay opaque");
  let opaque = 0;
  for (let index = 3; index < matte.data.length; index += 4) if (matte.data[index] >= 128) opaque += 1;
  assert.ok(opaque > size * size * 0.15, `the subject should survive, got ${opaque} opaque pixels`);
});

test("removes a smooth studio gradient instead of keeping it as subject", () => {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const shade = 160 + Math.round(80 * (1 - Math.abs((x / (size - 1)) * 2 - 1)));
      const at = (y * size + x) * 4;
      data[at] = shade;
      data[at + 1] = shade - 4;
      data[at + 2] = shade - 12;
      data[at + 3] = 255;
    }
  }
  for (let y = 24; y <= 46; y += 1) {
    for (let x = 24; x <= 40; x += 1) {
      const at = (y * size + x) * 4;
      data[at] = 45;
      data[at + 1] = 35;
      data[at + 2] = 28;
    }
  }
  const matte = removeImageBackground({ width: size, height: size, data });
  const alpha = (x, y) => matte.data[(y * size + x) * 4 + 3];
  assert.equal(alpha(2, 2), 0, "the gradient backdrop should be transparent");
  assert.equal(alpha(32, 32), 255, "the dark subject should stay opaque");
  let opaque = 0;
  for (let index = 3; index < matte.data.length; index += 4) if (matte.data[index] >= 128) opaque += 1;
  assert.ok(opaque < size * size * 0.3, `the backdrop should not remain, got ${opaque} opaque pixels`);
});

test("removes the painted-reference watermark without touching normal white detail", () => {
  const width = 100;
  const height = 100;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 92;
    data[i + 1] = 92;
    data[i + 2] = 92;
    data[i + 3] = 255;
  }
  const paint = (x0, y0, x1, y1, value) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const at = (y * width + x) * 4;
        data[at] = value;
        data[at + 1] = value;
        data[at + 2] = value;
      }
    }
  };
  paint(20, 45, 30, 55, 250);
  paint(78, 91, 94, 96, 250);
  const cleaned = removeWatermark({ width, height, data });
  const at = (x, y) => Array.from(cleaned.data.slice((y * width + x) * 4, (y * width + x) * 4 + 3));
  assert.ok(at(84, 93).every((value) => value < 180), `watermark should be filled, got ${at(84, 93)}`);
  assert.ok(at(25, 50).every((value) => value > 240), "unrelated white detail must remain");
});

test("prompt palettes produce a usable fallback texture", () => {
  const palette = paletteFromPrompt("pink scales with gold speckles");
  assert.equal(palette.pattern, "speckle");
  assert.ok(palette.base[0] > 0.9 && palette.base[1] < 0.6);
  const tinted = tintMesh(colouredTriangle(), "pink with gold speckles");
  assert.equal(tinted.changed, 3);
  assert.match(tinted.method, /^palette/);
  const [first] = readColours(tinted.glb);
  assert.ok(first[0] > first[2], `pink tint should raise red over blue, got ${first}`);
});

test("carries the silhouette's side material around the back", () => {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const at = (y * size + x) * 4;
      if (x < 8) {
        data[at] = 230;
        data[at + 1] = 40;
        data[at + 2] = 30;
      } else if (x >= 24) {
        data[at] = 30;
        data[at + 1] = 40;
        data[at + 2] = 230;
      } else {
        data[at] = 40;
        data[at + 1] = 190;
        data[at + 2] = 60;
      }
      data[at + 3] = 255;
    }
  }
  const atlas = buildWrapAtlas({ width: size, height: size, data }, { columns: 128, rows: 64 });
  const pixel = (x, y) => Array.from(atlas.data.subarray((y * atlas.width + x) * 4, (y * atlas.width + x) * 4 + 3));
  const [frontR, frontG, frontB] = pixel(64, 32);
  assert.ok(frontG > frontR && frontG > frontB, `the front centre should stay green, got ${[frontR, frontG, frontB]}`);
  const [leftFrontR, , leftFrontB] = pixel(34, 32);
  assert.ok(leftFrontR > leftFrontB, "the left silhouette should sample the red side");
  const [leftBackR, , leftBackB] = pixel(30, 32);
  assert.ok(leftBackR > leftBackB, "the back-left should continue the red side band");
  const [rightFrontR, , rightFrontB] = pixel(94, 32);
  assert.ok(rightFrontB > rightFrontR, "the right silhouette should sample the blue side");
  const [rightBackR, , rightBackB] = pixel(98, 32);
  assert.ok(rightBackB > rightBackR, "the back-right should continue the blue side band");
  const [centreR, , centreB] = pixel(1, 32);
  assert.ok(centreR > 40 && centreB > 40, `the back centre should blend both side bands, got ${[centreR, centreB]}`);
});

/** Decodes the base-colour PNG the bake embeds, enough to sample a texel in a test. */
function decodePngRgba(buffer) {
  let at = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const chunks = [];
  while (at < buffer.length) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("ascii", at + 4, at + 8);
    const data = buffer.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === "IDAT") {
      chunks.push(data);
    } else if (type === "IEND") {
      break;
    }
    at += 12 + length;
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const data = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const out = new Uint8Array(stride);
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? out[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      let value = line[i];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(up - upLeft);
        const pb = Math.abs(left - upLeft);
        const pc = Math.abs(left + up - 2 * upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      out[i] = value & 255;
    }
    for (let x = 0; x < width; x += 1) {
      data[(y * width + x) * 4] = out[x * channels];
      data[(y * width + x) * 4 + 1] = out[x * channels + 1];
      data[(y * width + x) * 4 + 2] = out[x * channels + 2];
      data[(y * width + x) * 4 + 3] = channels === 4 ? out[x * channels + 3] : 255;
    }
    previous = out;
  }
  return { width, height, data };
}

/**
 * A model made of axis-aligned blocks with per-vertex surface codes. Two blocks are enough to
 * exercise the box unwrap and the multi-material bake without the prompt planner.
 */
function blocksGlb(blocks) {
  const positions = [];
  const normals = [];
  const colours = [];
  const materials = [];
  const indices = [];
  for (const block of blocks) {
    const [x0, y0, z0] = block.min;
    const [x1, y1, z1] = block.max;
    const faces = [
      { n: [1, 0, 0], corners: [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]] },
      { n: [-1, 0, 0], corners: [[x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1]] },
      { n: [0, 1, 0], corners: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]] },
      { n: [0, -1, 0], corners: [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]] },
      { n: [0, 0, 1], corners: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]] },
      { n: [0, 0, -1], corners: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]] },
    ];
    for (const face of faces) {
      const base = positions.length / 3;
      for (const corner of face.corners) {
        positions.push(...corner);
        normals.push(...face.n);
        colours.push(...block.rgb);
        materials.push(block.code);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const positionBuffer = Buffer.from(new Float32Array(positions).buffer);
  const normalBuffer = Buffer.from(new Float32Array(normals).buffer);
  const colourBuffer = Buffer.from(Uint8Array.from(colours));
  const materialBuffer = Buffer.from(Uint8Array.from(materials));
  const indexBuffer = Buffer.from(Uint16Array.from(indices).buffer);
  const colourAt = positionBuffer.length + normalBuffer.length;
  const materialAt = colourAt + colourBuffer.length;
  const indexAt = materialAt + materialBuffer.length;
  const bin = Buffer.concat([positionBuffer, normalBuffer, colourBuffer, materialBuffer, indexBuffer, Buffer.alloc(4)]);
  const axis = (which) => positions.filter((_, i) => i % 3 === which);
  const min = [Math.min(...axis(0)), Math.min(...axis(1)), Math.min(...axis(2))];
  const max = [Math.max(...axis(0)), Math.max(...axis(1)), Math.max(...axis(2))];
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBuffer.length },
      { buffer: 0, byteOffset: positionBuffer.length, byteLength: normalBuffer.length },
      { buffer: 0, byteOffset: colourAt, byteLength: colourBuffer.length },
      { buffer: 0, byteOffset: materialAt, byteLength: materialBuffer.length },
      { buffer: 0, byteOffset: indexAt, byteLength: indexBuffer.length },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: "VEC3", min, max },
      { bufferView: 1, componentType: 5126, count: positions.length / 3, type: "VEC3" },
      { bufferView: 2, componentType: 5121, count: positions.length / 3, type: "VEC3" },
      { bufferView: 3, componentType: 5121, count: positions.length / 3, type: "SCALAR" },
      { bufferView: 4, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2, _MATERIAL: 3 }, indices: 4, material: 0 }] }],
  };
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += " ";
  const header = Buffer.alloc(12);
  header.write("glTF", 0, "ascii");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + bin.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(text.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, Buffer.from(text), binHeader, bin]);
}

function readFloatAccessor(parsed, accessorIndex) {
  const { glb, json, binStart } = parsed;
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const start = binStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const parts = accessor.type === "VEC3" ? 3 : accessor.type === "VEC2" ? 2 : 1;
  return Array.from({ length: accessor.count }, (_, i) => Array.from({ length: parts }, (_, c) => glb.readFloatLE(start + (i * parts + c) * 4)));
}

function readIndexAccessor(parsed, accessorIndex) {
  const { glb, json, binStart } = parsed;
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const start = binStart + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const size = accessor.componentType === 5125 ? 4 : 2;
  const read = size === 4 ? (at) => glb.readUInt32LE(at) : (at) => glb.readUInt16LE(at);
  return Array.from({ length: accessor.count }, (_, i) => read(start + i * size));
}

test("box unwrap gives a flat top the same texel density as a wall", () => {
  const slab = blocksGlb([{ min: [0, 0, 0], max: [1, 0.25, 1], code: 2, rgb: [200, 200, 200] }]);
  const png = encodeTexturePng({ width: 2, height: 2, data: new Uint8Array([200, 200, 200, 255, 200, 200, 200, 255, 200, 200, 200, 255, 200, 200, 200, 255]) });
  const textured = addTextureToGlb(slab, png, { projection: "box", uvMode: "box" });
  assert.equal(textured.uvs, "box");
  const parsed = glbBin(textured.glb);
  const primitive = parsed.json.meshes[0].primitives[0];
  const uvs = readFloatAccessor(parsed, primitive.attributes.TEXCOORD_0);
  const positions = readFloatAccessor(parsed, primitive.attributes.POSITION);
  const indices = readIndexAccessor(parsed, primitive.indices);
  let topArea = 0;
  let wallArea = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
    const uvArea = 0.5 * Math.abs((uvs[b][0] - uvs[a][0]) * (uvs[c][1] - uvs[a][1]) - (uvs[c][0] - uvs[a][0]) * (uvs[b][1] - uvs[a][1]));
    const flat = positions[a][1] === positions[b][1] && positions[b][1] === positions[c][1];
    if (flat) topArea += uvArea;
    else wallArea += uvArea;
  }
  // A cylinder projection collapses a horizontal face onto one texel row, so its UV area is
  // nearly zero. A box unwrap gives that face a full tile at the same density as the walls.
  const worldArea = 2 * 1 + 4 * 0.25;
  const uvPerWorld = (topArea + wallArea) / worldArea;
  assert.ok(topArea > 0.01, "the top face must own real atlas space");
  assert.ok(topArea / 1 > uvPerWorld * 0.6, `flat top uv area ${topArea.toFixed(5)} should match the wall density ${uvPerWorld.toFixed(5)}`);
  assert.ok(wallArea / 1 > uvPerWorld * 0.6, `wall uv area ${wallArea.toFixed(5)} should match the wall density ${uvPerWorld.toFixed(5)}`);
});

test("box atlas gives every surface code a slot of its own", () => {
  // Eight surface codes are possible, but the old layout had three slots per face and reused
  // the third for codes 3-7. Every face here deliberately carries all eight so a collision
  // would collapse two codes onto one rectangle and paint one part with another's texels.
  const faceCorners = [
    [[1, 0, 0], [1, 1, 0], [1, 0, 1]],
    [[-1, 0, 0], [-1, 0, 1], [-1, 1, 0]],
    [[0, 1, 0], [0, 1, 1], [1, 1, 0]],
    [[0, -1, 0], [1, -1, 0], [0, -1, 1]],
    [[0, 0, 1], [1, 0, 1], [0, 1, 1]],
    [[0, 0, -1], [0, 1, -1], [1, 0, -1]],
  ];
  const positions = [];
  const indices = [];
  const materials = [];
  for (const corners of faceCorners) {
    for (let code = 0; code < 8; code += 1) {
      const start = positions.length / 3;
      for (const corner of corners) positions.push(...corner);
      indices.push(start, start + 1, start + 2);
      materials.push(code, code, code);
    }
  }
  const atlas = boxAtlas(positions, indices, materials, [-1, -1, -1], [1, 1, 1]);
  for (let face = 0; face < 6; face += 1) {
    assert.equal(atlas.slots[face].size, 8, `face ${face} should hold all eight surface codes`);
    const rects = [...atlas.slots[face].values()].map((rect) => `${rect.u0.toFixed(4)}:${rect.v0.toFixed(4)}:${rect.u1.toFixed(4)}:${rect.v1.toFixed(4)}`);
    assert.equal(new Set(rects).size, 8, `face ${face} reused a material slot`);
  }
});

test("gives every part the build's own generated material instead of a stock ramp", () => {
  const glb = blocksGlb([
    { min: [0, 0, 0], max: [1, 0.3, 1], code: 2, rgb: [190, 190, 190] },
    { min: [0.3, 0.3, 0.3], max: [0.7, 0.8, 0.7], code: 1, rgb: [190, 190, 190] },
  ]);
  const baked = generateSurfaceTexture(glb, "a stone well with a wooden roof", { materialSeed: 1234, size: 192 });
  const second = generateSurfaceTexture(glb, "a stone well with a wooden roof", { materialSeed: 9876, size: 192 });
  assert.match(baked.kind, /^own-/, "the surface should be generated, not a stock material name");
  assert.notEqual(second.kind, baked.kind, "a new build seed must invent a new material");
  assert.equal(baked.uv, "box");
  const parsed = glbBin(baked.glb);
  const primitive = parsed.json.meshes[0].primitives[0];
  const uvs = readFloatAccessor(parsed, primitive.attributes.TEXCOORD_0);
  const positions = readFloatAccessor(parsed, primitive.attributes.POSITION);
  const image = parsed.json.images[0];
  const view = parsed.json.bufferViews[image.bufferView];
  const start = parsed.binStart + (view.byteOffset ?? 0);
  const decoded = decodePngRgba(parsed.glb.subarray(start, start + view.byteLength));
  assert.equal(decoded.width / decoded.height, 1.5, "the box atlas must be 3:2 so its tiles stay square");
  const sample = (u, v) => {
    const x = Math.min(decoded.width - 1, Math.max(0, Math.floor(u * decoded.width)));
    const y = Math.min(decoded.height - 1, Math.max(0, Math.floor((1 - v) * decoded.height)));
    const at = (y * decoded.width + x) * 4;
    return [decoded.data[at], decoded.data[at + 1], decoded.data[at + 2]];
  };
  // Sample the middle of a face that belongs entirely to one part: a corner vertex sits on a
  // slot boundary, where the neighbouring texel legitimately belongs to another material.
  const indices = readIndexAccessor(parsed, primitive.indices);
  let stone = null;
  let wood = null;
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    const ys = tri.map((v) => positions[v][1]);
    const us = tri.map((v) => uvs[v]);
    const centroid = [(us[0][0] + us[1][0] + us[2][0]) / 3, (us[0][1] + us[1][1] + us[2][1]) / 3];
    if (!stone && Math.max(...ys) < 0.01) stone = centroid;
    if (!wood && Math.min(...ys) > 0.79) wood = centroid;
  }
  assert.ok(stone && wood, "both parts should have a face of their own");
  const stonePixel = sample(stone[0], stone[1]);
  const woodPixel = sample(wood[0], wood[1]);
  // The two surface codes get variations of one generated material, not two stock ramps. They
  // must remain distinguishable (the old slot collision painted both with the same texels).
  assert.ok(
    woodPixel.some((channel, index) => Math.abs(channel - stonePixel[index]) > 2),
    `the roof and ring should carry different generated detail, got ${woodPixel} and ${stonePixel}`,
  );
  // Pure white is the atlas's uncovered filler.
  assert.ok(stonePixel.some((channel) => channel < 250) && woodPixel.some((channel) => channel < 250), "neither part should bake to blank white filler");
});
