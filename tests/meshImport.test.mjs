import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMeshImportCode,
  countGlbTriangles,
  meshImportName,
  readGlbMesh,
} from "../dist-electron/meshImport.js";

/** Packs a minimal binary glTF so the reader can be tested without a real generated model. */
function makeGlb(gltf, bin) {
  const json = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPadded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const binPadded = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4, 0)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonPadded.length + 8 + binPadded.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonPadded.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binPadded.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonPadded, binHeader, binPadded]);
}

function floatBuffer(values) {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
  return buffer;
}

test("a vertex-coloured triangle becomes studs, triangles and a colour palette", async () => {
  const positions = floatBuffer([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  const colours = floatBuffer([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  const glb = makeGlb(
    {
      meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 } }] }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
        { bufferView: 1, componentType: 5126, count: 3, type: "VEC3" },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.length },
        { buffer: 0, byteOffset: positions.length, byteLength: colours.length },
      ],
    },
    Buffer.concat([positions, colours]),
  );

  const mesh = await readGlbMesh(glb);
  assert.equal(mesh.triangles, 1);
  assert.equal(mesh.vertices, 3);
  assert.equal(mesh.faces.length, 3);
  assert.equal(mesh.colourSource, "vertex");
  // The largest side is normalised to 8 studs, centred on X/Z, bottom on y = 0.
  assert.deepEqual(mesh.size, { x: 8, y: 8, z: 0 });
  assert.deepEqual(mesh.positions.slice(0, 3), [-4, 0, 0]);
  assert.deepEqual(mesh.positions.slice(3, 6), [4, 0, 0]);
  assert.deepEqual(mesh.positions.slice(6, 9), [-4, 8, 0]);
  assert.equal(mesh.palette.length, 3);
  assert.deepEqual(mesh.palette[0], [255, 0, 0]);
  assert.deepEqual(mesh.cornerPalette, [0, 1, 2]);
});

test("a textured model takes its colours from the base-colour image", async () => {
  const positions = floatBuffer([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
  const uvs = floatBuffer([0, 0, 1, 0, 1, 1, 0, 1]);
  const indices = Buffer.alloc(12);
  [0, 1, 2, 0, 2, 3].forEach((value, index) => indices.writeUInt16LE(value, index * 2));
  const glb = makeGlb(
    {
      meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      textures: [{ source: 0 }],
      images: [{ bufferView: 3, mimeType: "image/png" }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 4, type: "VEC3" },
        { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
        { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: positions.length },
        { buffer: 0, byteOffset: positions.length, byteLength: uvs.length },
        { buffer: 0, byteOffset: positions.length + uvs.length, byteLength: indices.length },
        { buffer: 0, byteOffset: positions.length + uvs.length + indices.length, byteLength: 16 },
      ],
    },
    Buffer.concat([positions, uvs, indices, Buffer.alloc(16, 1)]),
  );

  // A 2x2 image: red on the left, blue on the right.
  const data = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255, 0, 0, 255, 255]);
  const mesh = await readGlbMesh(glb, { rgba: { width: 2, height: 2, data } });

  assert.equal(mesh.triangles, 2);
  assert.equal(mesh.colourSource, "texture");
  const reds = mesh.palette.filter((rgb) => rgb[0] === 255 && rgb[2] === 0).length;
  const blues = mesh.palette.filter((rgb) => rgb[2] === 255 && rgb[0] === 0).length;
  assert.equal(reds, 1);
  assert.equal(blues, 1);
  assert.equal(mesh.palette.length, 2);
});

test("a model over the MeshPart budget is refused instead of losing triangles", async () => {
  const positions = floatBuffer([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const glb = makeGlb(
    {
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }],
    },
    positions,
  );

  assert.equal(countGlbTriangles(glb), 1);
  await assert.rejects(readGlbMesh(glb, { maxTriangles: 0 }), /triangles/i);
});

test("a file that is not a binary glTF is rejected with a plain reason", async () => {
  await assert.rejects(readGlbMesh(Buffer.from("not a model at all")), /binary glTF/);
});

test("the import Luau rebuilds the mesh through EditableMesh without an upload", async () => {
  const positions = floatBuffer([0, 0, 0, 2, 0, 0, 0, 2, 0]);
  const glb = makeGlb(
    {
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }],
    },
    positions,
  );
  const mesh = await readGlbMesh(glb);
  const code = buildMeshImportCode(mesh, { name: 'Rusted "Axe"', prompt: 'A rusted "axe"' });

  assert.match(code, /AssetService:CreateEditableMesh\(\)/);
  assert.match(code, /editable:AddFace\(/);
  assert.match(code, /editable:SetFaceColors\(/);
  assert.match(code, /CreateDataModelContentAsync/);
  assert.match(code, /CreateMeshPartAsync\(meshContent\)/);
  assert.match(code, /meshPart\.Transparency = 0/);
  assert.match(code, /meshPart\.DoubleSided = true/);
  assert.match(code, /Workspace\.GeneratedMeshes/);
  assert.match(code, /StudioForge_Rusted_Axe/);
  // A flat model keeps a positive size axis, because Roblox rejects a zero-size part.
  assert.match(code, /Vector3\.new\(8, 8, 0\.05\)/);
  // User text is escaped, never interpolated raw into the script.
  assert.match(code, /A rusted \\"axe\\"/);
  // The rebuild never reaches for an uploaded asset or Studio's importer.
  assert.doesNotMatch(code, /InsertService|LoadAsset|UploadAsync/);
  assert.equal(meshImportName("Rusted Axe!"), "StudioForge_Rusted_Axe");
  assert.equal(meshImportName("***"), "StudioForge_Model");
});
