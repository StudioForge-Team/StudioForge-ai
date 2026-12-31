/*
 * Focused checks for word-based mesh editing (electron/meshEdit.ts).
 *
 * A small synthetic GLB is built in the test so every operation can be checked exactly. The
 * last test edits real files from trainer/ and reads them back with the importer.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { editMeshGlb, parseMeshEdit, parseGlb, MESH_EDIT_HELP } = require("../dist-electron/meshEdit.js");

// Box x [-1, 1], y [0, 3], z [-0.5, 0.5]; 8 vertices, 12 triangles, smooth normals from the centre.
const BOX = {
  positions: [
    -1, 0, -0.5, 1, 0, -0.5, 1, 0, 0.5, -1, 0, 0.5,
    -1, 3, -0.5, 1, 3, -0.5, 1, 3, 0.5, -1, 3, 0.5,
  ],
  indices: [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
    1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7,
  ],
};

function normalsFrom(positions) {
  const out = [];
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i];
    const dy = positions[i + 1] - 1.5;
    const dz = positions[i + 2];
    const len = Math.hypot(dx, dy, dz) || 1;
    out.push(dx / len, dy / len, dz / len);
  }
  return out;
}

function buildGlb(options = {}) {
  const positions = options.positions ?? BOX.positions;
  const indices = options.indices ?? BOX.indices;
  const normals = options.normals ?? normalsFrom(positions);
  const colours = options.colours === undefined ? new Array(positions.length / 3).fill(0).flatMap(() => [100, 100, 100, 255]) : options.colours;
  const useColours = options.useColours !== false;
  const chunks = [];
  const views = [];
  const accessors = [];
  const push = (buffer, target) => {
    const pad = (4 - (buffer.length % 4)) % 4;
    views.push({ buffer: 0, byteOffset: chunks.reduce((sum, entry) => sum + entry.length + ((4 - (entry.length % 4)) % 4), 0), byteLength: buffer.length, ...(target ? { target } : {}) });
    chunks.push(buffer);
  };
  const float = (values, type) => {
    const buffer = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => buffer.writeFloatLE(value, index * 4));
    push(buffer, 34962);
    accessors.push({ bufferView: views.length - 1, componentType: 5126, count: values.length / (type === "VEC3" ? 3 : 1), type });
    return accessors.length - 1;
  };
  const attributes = {
    POSITION: float(positions, "VEC3"),
    NORMAL: float(normals, "VEC3"),
  };
  if (useColours) {
    const buffer = Buffer.alloc(colours.length);
    colours.forEach((value, index) => buffer.writeUInt8(value, index));
    push(buffer, 34962);
    accessors.push({ bufferView: views.length - 1, componentType: 5121, normalized: true, count: colours.length / 4, type: "VEC4" });
    attributes.COLOR_0 = accessors.length - 1;
  }
  const indexBuffer = Buffer.alloc(indices.length * 2);
  indices.forEach((value, index) => indexBuffer.writeUInt16LE(value, index * 2));
  push(indexBuffer, 34963);
  accessors.push({ bufferView: views.length - 1, componentType: 5123, count: indices.length, type: "SCALAR" });
  const indexAccessor = accessors.length - 1;

  const binParts = chunks.map((chunk) => Buffer.concat([chunk, Buffer.alloc((4 - (chunk.length % 4)) % 4)]));
  const bin = Buffer.concat(binParts);
  const primitive = { attributes, indices: indexAccessor, mode: 4 };
  const json = {
    asset: { version: "2.0", generator: "meshEdit test" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [primitive] }],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  if (options.material) {
    json.materials = [options.material];
    primitive.material = 0;
  }
  if (options.texture) {
    json.textures = [{ source: 0 }];
    json.images = [{ mimeType: "image/png", bufferView: 0 }];
  }
  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc((4 - (jsonBytes.length % 4)) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + bin.length, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsonChunk.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHead, jsonChunk, binHead, bin]);
}

function readJson(glb) {
  const { json } = parseGlb(glb);
  return json;
}

function readFloatAccessor(glb, accessorIndex) {
  const { json, bin } = parseGlb(glb);
  const accessor = json.accessors[accessorIndex];
  const view = json.bufferViews[accessor.bufferView];
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const out = [];
  for (let i = 0; i < accessor.count * 3; i += 1) out.push(bin.readFloatLE(base + i * 4));
  return out;
}

function readIndices(glb) {
  const { json, bin } = parseGlb(glb);
  const accessor = json.accessors.find((entry) => entry.type === "SCALAR");
  const view = json.bufferViews[accessor.bufferView];
  const out = [];
  for (let i = 0; i < accessor.count; i += 1) out.push(bin.readUInt16LE((view.byteOffset ?? 0) + i * 2));
  return out;
}

test("mesh edit notes parse into clear whole-model operations", () => {
  const tallerRed = parseMeshEdit("make it 50% taller and paint it red");
  assert.deepEqual(tallerRed.ops.map((op) => op.kind), ["scale", "paint"]);
  assert.ok(Math.abs(tallerRed.ops[0].y - 1.5) < 1e-9 && tallerRed.ops[0].x === 1 && tallerRed.ops[0].z === 1);
  assert.equal(tallerRed.ops[0].label, "50% taller");
  assert.deepEqual(tallerRed.ops[1].rgb, [200, 45, 45]);
  assert.equal(tallerRed.ops[1].strength, 0.8);

  const doubled = parseMeshEdit("2x bigger");
  assert.ok(Math.abs(doubled.ops[0].x - 2) < 1e-9 && Math.abs(doubled.ops[0].y - 2) < 1e-9 && Math.abs(doubled.ops[0].z - 2) < 1e-9);
  assert.equal(doubled.ops[0].label, "100% bigger");

  const thirdThin = parseMeshEdit("make it 3x thinner");
  assert.ok(Math.abs(thirdThin.ops[0].x - 1 / 3) < 1e-9 && Math.abs(thirdThin.ops[0].y - 1) < 1e-9, "3x thinner divides the width");
  const thirdSize = parseMeshEdit("3x smaller");
  assert.ok(Math.abs(thirdSize.ops[0].x - 1 / 3) < 1e-9 && Math.abs(thirdSize.ops[0].y - 1 / 3) < 1e-9, "3x smaller divides the whole model");
  const bigRed = parseMeshEdit("make it big and red");
  assert.deepEqual(bigRed.ops.map((op) => op.kind), ["scale", "paint"], "a base size word must not vanish when a colour is also given");
  assert.ok(bigRed.ops[0].x > 1.25 && bigRed.ops[0].y > 1.25 && bigRed.ops[0].z > 1.25);
  const twoAsTall = parseMeshEdit("make it 2x as tall");
  assert.ok(Math.abs(twoAsTall.ops[0].y - 2) < 1e-9 && twoAsTall.ops[0].x === 1 && twoAsTall.ops[0].z === 1, "2x as tall scales height only");
  const doubleHeight = parseMeshEdit("double its height");
  assert.ok(Math.abs(doubleHeight.ops[0].y - 2) < 1e-9 && doubleHeight.ops[0].x === 1 && doubleHeight.ops[0].z === 1, "double its height scales height once");
  const smallWord = parseMeshEdit("make it small");
  assert.ok(Math.abs(smallWord.ops[0].x - 0.76) < 1e-9 && Math.abs(smallWord.ops[0].y - 0.76) < 1e-9, "make it small shrinks the model");
  const wideWord = parseMeshEdit("make it wide");
  assert.ok(Math.abs(wideWord.ops[0].x - 1.22) < 1e-9 && wideWord.ops[0].y === 1 && Math.abs(wideWord.ops[0].z - 1.22) < 1e-9, "make it wide scales width only");
  const twiceTall = parseMeshEdit("make it twice as tall");
  assert.ok(Math.abs(twiceTall.ops[0].y - 2) < 1e-9 && twiceTall.ops[0].x === 1);

  const combo = parseMeshEdit("make it slimmer and 20% shorter");
  assert.ok(Math.abs(combo.ops[0].x - 0.8) < 1e-9 && Math.abs(combo.ops[0].y - 0.8) < 1e-9 && Math.abs(combo.ops[0].z - 0.8) < 1e-9);
  // Slimmer (X/Z) and 20% shorter (Y) give the same 0.8 factor on every axis, so the label says so.
  assert.equal(combo.ops[0].label, "20% smaller");

  assert.deepEqual(parseMeshEdit("mirror it, smoother").ops.map((op) => op.kind), ["mirror", "smooth"]);
  assert.equal(parseMeshEdit("turn it around").ops[0].degrees, 180);
  assert.equal(parseMeshEdit("lay it down").ops[0].axis, "x");
  assert.equal(parseMeshEdit("paint it gold").ops[0].label, "painted it gold");
  assert.equal(parseMeshEdit("make it darker").ops[0].factor, 0.7);
  assert.equal(parseMeshEdit("dark blue").ops.length, 2);
  assert.equal(parseMeshEdit("set it on the ground").ops[0].kind, "ground");

  assert.throws(() => parseMeshEdit("make the wings bigger"), /whole model/i, "a part edit must never silently scale the whole model");
  assert.throws(() => parseMeshEdit("add a hat"), /add or remove parts/i);
  assert.throws(() => parseMeshEdit("do the thing"), new RegExp(MESH_EDIT_HELP.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("size, colour and bounds edits write back into the GLB", () => {
  const box = buildGlb();
  const taller = editMeshGlb(box, "make it 50% taller");
  assert.equal(taller.size.y, 4.5);
  assert.equal(taller.size.x, 2);
  assert.equal(taller.triangles, 12);
  assert.deepEqual(taller.applied, ["50% taller"]);
  const json = readJson(taller.glb);
  const positionAccessor = json.accessors.find((entry) => entry.type === "VEC3" && !entry.normalized && entry.count === 8 && entry.bufferView === 0);
  assert.ok(positionAccessor, "the position accessor is still first");
  assert.deepEqual(positionAccessor.min, [-1, 0, -0.5]);
  assert.deepEqual(positionAccessor.max, [1, 4.5, 0.5]);
  const positions = readFloatAccessor(taller.glb, 0);
  assert.ok(Math.abs(positions[13] - 4.5) < 1e-5, "top vertices moved up");

  const red = editMeshGlb(box, "paint it red");
  const redJson = readJson(red.glb);
  const colourAccessor = redJson.accessors.find((entry) => entry.type === "VEC4");
  const redBin = parseGlb(red.glb).bin;
  const colourView = redJson.bufferViews[colourAccessor.bufferView];
  const first = [0, 1, 2].map((channel) => redBin.readUInt8((colourView.byteOffset ?? 0) + channel));
  assert.deepEqual(first, [180, 56, 56], "grey 100 blended 80% toward red 200/45/45");

  const darker = editMeshGlb(box, "make it darker");
  const darkerJson = readJson(darker.glb);
  const darkerAccessor = darkerJson.accessors.find((entry) => entry.type === "VEC4");
  const darkerView = darkerJson.bufferViews[darkerAccessor.bufferView];
  assert.equal(parseGlb(darker.glb).bin.readUInt8(darkerView.byteOffset ?? 0), 70);

  const bigger = editMeshGlb(box, "make it 2x bigger");
  assert.deepEqual([bigger.size.x, bigger.size.y, bigger.size.z], [4, 6, 2]);
  const biggerJson = readJson(bigger.glb);
  const pos = biggerJson.accessors.find((entry) => entry.type === "VEC3" && entry.count === 8 && entry.bufferView === 0);
  assert.deepEqual(pos.max, [2, 6, 1]);
  assert.deepEqual(pos.min, [-2, 0, -1]);
});

test("material colour works with and without a base-colour texture", () => {
  const flat = buildGlb({ useColours: false, material: { pbrMetallicRoughness: { baseColorFactor: [0.5, 0.5, 0.5, 1], metallicFactor: 0.1, roughnessFactor: 0.8 } } });
  const painted = editMeshGlb(flat, "paint it red");
  const factor = readJson(painted.glb).materials[0].pbrMetallicRoughness.baseColorFactor;
  const target = [200 / 255, 45 / 255, 45 / 255];
  for (let channel = 0; channel < 3; channel += 1) {
    assert.ok(Math.abs(factor[channel] - (0.5 * 0.2 + target[channel] * 0.8)) < 1e-3, `channel ${channel} blended`);
  }
  assert.equal(factor[3], 1);

  const textured = buildGlb({
    useColours: false,
    texture: true,
    material: { pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], baseColorTexture: { index: 0 } } },
  });
  const tinted = editMeshGlb(textured, "paint it blue");
  const tintJson = readJson(tinted.glb);
  const tintFactor = tintJson.materials[0].pbrMetallicRoughness.baseColorFactor;
  assert.ok(Math.abs(tintFactor[0] - (0.25 + (50 / 255) * 0.75)) < 1e-3);
  assert.ok(Math.abs(tintFactor[1] - (0.25 + (90 / 255) * 0.75)) < 1e-3);
  assert.ok(Math.abs(tintFactor[2] - (0.25 + (210 / 255) * 0.75)) < 1e-3);
  assert.equal(tintJson.materials[0].pbrMetallicRoughness.baseColorTexture.index, 0, "the base-colour texture stays attached");
  assert.equal(tintJson.images.length, 1);
  assert.equal(tinted.wasTextured, true);

  const plain = buildGlb({ useColours: false });
  const madeColour = editMeshGlb(plain, "make it green");
  assert.ok(Array.isArray(readJson(madeColour.glb).materials[0].pbrMetallicRoughness.baseColorFactor));
});

test("rotation, mirror and smoothing keep the triangles valid", () => {
  const box = buildGlb();
  const turned = editMeshGlb(box, "turn it around");
  assert.deepEqual([turned.size.x, turned.size.y, turned.size.z], [2, 3, 1]);
  const turnedPositions = readFloatAccessor(turned.glb, 0);
  // Vertex 0 was (-1, 0, -0.5); a 180° turn about the centre of the box gives (1, 0, 0.5).
  assert.ok(Math.abs(turnedPositions[0] - 1) < 1e-5);
  assert.ok(Math.abs(turnedPositions[1] - 0) < 1e-5);
  assert.ok(Math.abs(turnedPositions[2] - 0.5) < 1e-5);
  const turnedNormals = readFloatAccessor(turned.glb, 1);
  assert.ok(turnedNormals[6] < 0, "a rotated normal points the other way on Z");

  const laid = editMeshGlb(box, "lay it down");
  assert.ok(Math.abs(laid.size.y - 1) < 1e-3, "laying the box down makes its depth the new height");
  assert.ok(Math.abs(laid.size.z - 3) < 1e-3, "its old height is now its depth");
  const laidJson = readJson(laid.glb);
  const laidPos = laidJson.accessors.find((entry) => entry.type === "VEC3" && entry.count === 8 && entry.bufferView === 0);
  assert.ok(Math.abs(laidPos.min[1]) < 1e-5, "a laid-down model rests on the ground");

  const mirrored = editMeshGlb(box, "mirror it");
  const original = readIndices(box);
  const flipped = readIndices(mirrored.glb);
  assert.deepEqual([flipped[1], flipped[2]], [original[2], original[1]], "mirroring reverses each triangle's winding");
  assert.deepEqual([mirrored.size.x, mirrored.size.y, mirrored.size.z], [2, 3, 1]);
  const mirroredNormals = readFloatAccessor(mirrored.glb, 1);
  const originalNormals = readFloatAccessor(box, 1);
  assert.ok(Math.abs(mirroredNormals[0] + originalNormals[0]) < 1e-4, "a mirrored normal points the other way on X");
  assert.ok(Math.abs(mirroredNormals[1] - originalNormals[1]) < 1e-4, "mirroring keeps the Y normal");

  const smoothed = editMeshGlb(box, "make it very smooth");
  assert.equal(smoothed.triangles, 12);
  assert.ok(smoothed.size.x < 2 && smoothed.size.y < 3, "smoothing pulls the corners in");
  assert.ok(smoothed.applied[0].includes("smoothed"));
  const normals = readFloatAccessor(smoothed.glb, 1);
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
    assert.ok(Math.abs(length - 1) < 1e-3, "smoothing writes unit normals");
  }

  const both = editMeshGlb(box, "make it 30% taller and red, then smoother");
  const bothOps = parseMeshEdit("make it 30% taller and red, then smoother").ops.length;
  assert.equal(bothOps, 3);
  assert.ok(both.size.y > smoothed.size.y, "the taller edit survives the smoothing pass");
  assert.match(both.summary, /30% taller/);
  assert.match(both.summary, /red/);
  assert.match(both.summary, /smoothed/);
});

test("edit notes never mutate the source buffer and reject bad files", () => {
  const box = buildGlb();
  const copy = Buffer.from(box);
  editMeshGlb(box, "make it 2x bigger");
  assert.ok(box.equals(copy), "the caller's buffer stays unchanged");
  assert.throws(() => editMeshGlb(Buffer.from("not a glb file at all"), "make it bigger"), /binary glTF/i);
  assert.throws(() => editMeshGlb(box, "remove the head"), /add or remove parts/i);
});

test("real generated models edit cleanly and still import", async () => {
  const { readGlbMesh } = require("../dist-electron/meshImport.js");
  const { glbTriangles } = require("../dist-electron/meshBuild.js");
  const file = path.join(__dirname, "..", "trainer", "model-well.glb");
  const original = fs.readFileSync(file);
  const before = glbTriangles(original);
  const edited = editMeshGlb(original, "make it 30% taller and paint it blue");
  assert.equal(edited.triangles, before);
  assert.equal(glbTriangles(edited.glb), before);
  assert.ok(edited.size.y > 0);
  const imported = await readGlbMesh(edited.glb, { maxTriangles: 200000 });
  assert.equal(imported.triangles, before);
  assert.equal(imported.colourSource, "vertex", "the painted vertex colours stay the colour source");
  assert.ok(imported.palette.some(([r, g, b]) => b > r + 25), "blue vertex colours were written");

  const texturedFile = path.join(__dirname, "..", "trainer", "texed-bee.glb");
  const texturedOriginal = fs.readFileSync(texturedFile);
  const imagesBefore = readJson(texturedOriginal).images.length;
  const gold = editMeshGlb(texturedOriginal, "make it 20% smaller and gold");
  const goldJson = readJson(gold.glb);
  assert.equal(goldJson.images.length, imagesBefore, "embedded texture maps stay embedded");
  assert.equal(glbTriangles(gold.glb), glbTriangles(texturedOriginal));
  const smoothed = editMeshGlb(gold.glb, "mirror it, smoother");
  assert.equal(glbTriangles(smoothed.glb), glbTriangles(texturedOriginal));
  assert.match(smoothed.summary, /mirrored left to right/);
});
