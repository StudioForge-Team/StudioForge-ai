import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import test from "node:test";
import { generateTextureModel, normalizeTextureStyleOverride, resolveTextureStyle } from "../dist-electron/textureModel.js";

/** A tiny triangle with a material, enough to exercise the cylindrical unwrap and bake. */
function colouredTriangle() {
  const positions = Buffer.alloc(36);
  const values = [-1, -1, 0, 1, -1, 0, 0, 1, 0];
  values.forEach((value, index) => positions.writeFloatLE(value, index * 4));
  const normals = Buffer.alloc(36);
  for (let i = 0; i < 3; i += 1) normals.writeFloatLE(1, i * 12 + 8);
  const indices = Buffer.alloc(6);
  indices.writeUInt16LE(0, 0);
  indices.writeUInt16LE(1, 2);
  indices.writeUInt16LE(2, 4);
  const bin = Buffer.concat([positions, normals, indices, Buffer.alloc(4)]);
  const json = {
    asset: { version: "2.0" },
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 36 },
      { buffer: 0, byteOffset: 72, byteLength: 6 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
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

function readJson(glb) {
  const length = glb.readUInt32LE(12);
  return JSON.parse(glb.toString("utf8", 20, 20 + length));
}

const digest = (glb) => createHash("sha256").update(glb).digest("hex");

/** Reads an embedded PNG without adding an image dependency to the test suite. */
function imageBytes(glb, index) {
  const json = readJson(glb);
  const view = json.bufferViews[json.images[index].bufferView];
  const start = 20 + glb.readUInt32LE(12) + 8 + (view.byteOffset ?? 0);
  return glb.subarray(start, start + view.byteLength);
}

function readPng(bytes) {
  let at = 8;
  let width = 0, height = 0;
  const idat = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("ascii", at + 4, at + 8);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") {
      idat.push(data);
    }
    at += 12 + length;
    if (type === "IEND") break;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= 4 ? out[y * stride + x - 4] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const upperLeft = y > 0 && x >= 4 ? out[(y - 1) * stride + x - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const a = Math.abs(up - upperLeft), b = Math.abs(left - upperLeft), c = Math.abs(left + up - 2 * upperLeft);
        predictor = a <= b && a <= c ? left : b <= c ? up : upperLeft;
      }
      out[y * stride + x] = (value + predictor) & 255;
    }
  }
  return { width, height, data: out };
}

test("reads a texture prompt into a palette and a pattern", () => {
  const lava = resolveTextureStyle("molten lava with glowing cracks");
  assert.equal(lava.id, "lava");
  assert.equal(lava.pattern, "cracks");
  assert.ok(lava.colors.length >= 3);

  const candy = resolveTextureStyle("pink with gold speckles");
  assert.equal(candy.pattern, "speckles");
  assert.deepEqual(candy.colors[1], [255, 105, 180]);
  assert.deepEqual(candy.colors[2], [255, 190, 40]);
});

test("bakes base colour, normal and metallic-roughness maps onto a mesh", () => {
  const mesh = colouredTriangle();
  const result = generateTextureModel(mesh, "molten lava with glowing cracks", { size: 64 });
  assert.equal(result.glb.subarray(0, 4).toString("ascii"), "glTF");
  assert.equal(result.baseGlb, mesh);
  assert.match(result.message, /Molten lava/);

  const json = readJson(result.glb);
  assert.equal(json.images.length, 4);
  assert.equal(json.textures.length, 4);
  assert.deepEqual(json.materials[0].pbrMetallicRoughness.baseColorTexture, { index: 0 });
  assert.equal(json.materials[0].normalTexture.index, 1);
  assert.deepEqual(json.materials[0].pbrMetallicRoughness.metallicRoughnessTexture, { index: 2 });
  assert.deepEqual(json.materials[0].occlusionTexture, { index: 2, strength: 1 });
  assert.deepEqual(json.materials[0].emissiveTexture, { index: 3 });
  assert.deepEqual(json.materials[0].emissiveFactor, [1, 1, 1]);
  assert.equal(json.materials[0].pbrMetallicRoughness.metallicFactor, 1);
  assert.equal(json.materials[0].pbrMetallicRoughness.roughnessFactor, 1);
  assert.equal(json.meshes[0].primitives[0].attributes.TEXCOORD_0, 2);
});

test("bakes detailed normals, cavity occlusion and emission", () => {
  const result = generateTextureModel(colouredTriangle(), "molten lava with glowing cracks", { size: 64 });
  const normal = readPng(imageBytes(result.glb, 1));
  let tilted = 0;
  for (let at = 0; at < normal.data.length; at += 4) {
    if (Math.abs(normal.data[at] - 128) > 8 || Math.abs(normal.data[at + 1] - 128) > 8) tilted += 1;
  }
  assert.ok(tilted > normal.width * normal.height * 0.1, `normal map is nearly flat: ${tilted} tilted pixels`);

  const orm = readPng(imageBytes(result.glb, 2));
  let minOcclusion = 255, maxOcclusion = 0;
  for (let at = 0; at < orm.data.length; at += 4) {
    minOcclusion = Math.min(minOcclusion, orm.data[at]);
    maxOcclusion = Math.max(maxOcclusion, orm.data[at]);
  }
  assert.ok(maxOcclusion - minOcclusion > 40, `occlusion map is flat: ${minOcclusion}..${maxOcclusion}`);

  const emission = readPng(imageBytes(result.glb, 3));
  let brightest = 0;
  for (let at = 0; at < emission.data.length; at += 4) {
    brightest = Math.max(brightest, emission.data[at], emission.data[at + 1], emission.data[at + 2]);
  }
  assert.ok(brightest > 80, `emission map is dark: ${brightest}`);
});

test("the same prompt produces the same texture and a different prompt does not", () => {
  const mesh = colouredTriangle();
  const first = generateTextureModel(mesh, "galaxy nebula", { size: 64 });
  const second = generateTextureModel(mesh, "galaxy nebula", { size: 64 });
  const other = generateTextureModel(mesh, "pink with gold speckles", { size: 64 });
  assert.equal(digest(first.glb), digest(second.glb));
  assert.notEqual(digest(first.glb), digest(other.glb));
});

test("rejects an empty or oversized texture prompt", () => {
  const mesh = colouredTriangle();
  assert.throws(() => generateTextureModel(mesh, "   "), /Describe the texture/i);
  assert.throws(() => generateTextureModel(mesh, "x".repeat(301)), /300 characters/i);
});

test("editor overrides change the bake while keeping the original mesh", () => {
  const mesh = colouredTriangle();
  const custom = generateTextureModel(mesh, "galaxy nebula", {
    size: 64,
    style: { pattern: "checker", colors: [[12, 24, 48], [240, 160, 40]], roughness: 0.95, metallic: 0.05, relief: 0.2 },
  });
  const promptOnly = generateTextureModel(mesh, "galaxy nebula", { size: 64 });
  assert.equal(custom.baseGlb, mesh);
  assert.match(custom.method, /:custom$/);
  assert.match(custom.message, /edited/);
  assert.notEqual(digest(custom.glb), digest(promptOnly.glb));
  const customJson = readJson(custom.glb);
  assert.equal(customJson.images.length, 3);
  assert.equal(customJson.materials[0].doubleSided, true);
});

test("clamps editor values and ignores malformed overrides", () => {
  assert.deepEqual(normalizeTextureStyleOverride({ pattern: "not-a-pattern", colors: [[1, 2, 3]], roughness: 4, metallic: -2, relief: 9 }), {
    roughness: 1,
    metallic: 0,
    relief: 3,
  });
  assert.equal(normalizeTextureStyleOverride(null), undefined);
  assert.deepEqual(normalizeTextureStyleOverride({ colors: [[300, -4, 12], [1, 2, 3]] }), {
    colors: [[255, 0, 12], [1, 2, 3]],
  });
});
