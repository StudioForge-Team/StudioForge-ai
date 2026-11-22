import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLocalMeshGlb, buildGeneratedMeshGlb } from "../dist-electron/meshGeneratorLocal.js";

/** Splits a .glb into its JSON document and binary chunk, failing on any malformed header. */
function parseGlb(bytes) {
  assert.equal(bytes.toString("ascii", 0, 4), "glTF");
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length, "the header length must match the file");

  const jsonLength = bytes.readUInt32LE(12);
  assert.equal(bytes.readUInt32LE(16), 0x4e4f534a);
  assert.equal(jsonLength % 4, 0, "the JSON chunk is padded to four bytes");
  const json = JSON.parse(bytes.toString("utf8", 20, 20 + jsonLength));

  const binHeader = 20 + jsonLength;
  const binLength = bytes.readUInt32LE(binHeader);
  assert.equal(bytes.readUInt32LE(binHeader + 4), 0x004e4942);
  assert.equal(binLength % 4, 0, "the BIN chunk is padded to four bytes");
  const bin = bytes.subarray(binHeader + 8, binHeader + 8 + binLength);
  return { json, bin };
}

function accessorData(json, bin, index) {
  const accessor = json.accessors[index];
  const view = json.bufferViews[accessor.bufferView];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const components = { VEC3: 3, VEC2: 2, SCALAR: 1 }[accessor.type];
  if (accessor.componentType === 5126) {
    const values = new Float32Array(accessor.count * components);
    for (let i = 0; i < values.length; i += 1) values[i] = bin.readFloatLE(start + i * 4);
    return values;
  }
  if (accessor.componentType === 5125) {
    const values = new Uint32Array(accessor.count);
    for (let i = 0; i < values.length; i += 1) values[i] = bin.readUInt32LE(start + i * 4);
    return values;
  }
  throw new Error(`unexpected component type ${accessor.componentType}`);
}

test("writes a valid binary glTF with real geometry for every primitive", () => {
  const result = buildLocalMeshGlb({ prompt: "A mossy stone shrine with lanterns", detail: "Balanced" });
  assert.ok(result.glb.length > 1000);
  assert.ok(result.parts >= 3);
  assert.ok(result.triangles > 100);

  const { json, bin } = parseGlb(result.glb);
  assert.equal(json.asset.version, "2.0");
  assert.equal(json.meshes.length, 1);
  assert.equal(json.meshes[0].primitives.length, result.parts);
  assert.equal(json.materials.length, result.parts);
  assert.equal(json.bufferViews[0].buffer, 0);
  assert.equal(json.buffers[0].byteLength, bin.length);

  let triangles = 0;
  for (const primitive of json.meshes[0].primitives) {
    const positionAccessor = json.accessors[primitive.attributes.POSITION];
    const positions = accessorData(json, bin, primitive.attributes.POSITION);
    const normals = accessorData(json, bin, primitive.attributes.NORMAL);
    const indices = accessorData(json, bin, primitive.indices);

    assert.equal(positionAccessor.count * 3, positions.length);
    assert.equal(normals.length, positions.length);
    assert.equal(indices.length % 3, 0);
    assert.deepEqual(positionAccessor.min.length, 3);
    // Every vertex is finite and every index points inside the vertex buffer.
    for (const value of positions) assert.ok(Number.isFinite(value), "positions must be finite");
    for (const index of indices) assert.ok(index < positionAccessor.count, "indices must stay in range");
    for (let i = 0; i < normals.length; i += 3) {
      const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
      assert.ok(Math.abs(length - 1) < 1e-3, `normal ${i / 3} should be unit length, got ${length}`);
    }
    triangles += indices.length / 3;
  }
  assert.equal(Math.round(triangles), result.triangles);

  const colors = json.materials.map((material) => material.pbrMetallicRoughness.baseColorFactor.join(","));
  assert.ok(new Set(colors).size > 1, "parts should not all share one colour");
  assert.ok(json.materials.every((material) => material.doubleSided === false));
});

test("detail levels change the triangle budget", () => {
  const counts = ["Game-ready", "Balanced", "Detailed"].map((detail) => buildLocalMeshGlb({ prompt: "A pine tree", detail }).triangles);
  assert.ok(counts[0] < counts[1] && counts[1] < counts[2], `expected increasing detail, got ${counts.join(", ")}`);
});

test("the same prompt rebuilds exactly the same file", () => {
  const prompt = "A red mushroom cottage";
  const first = buildLocalMeshGlb({ prompt, detail: "Balanced" });
  const second = buildLocalMeshGlb({ prompt, detail: "Balanced" });
  assert.deepEqual(first.glb, second.glb);
  assert.equal(first.family, "mushroom cottage");
});

test("compound prompts select the object, not a material or a setting", () => {
  assert.equal(buildLocalMeshGlb({ prompt: "A mossy stone shrine with lanterns", detail: "Balanced" }).family, "shrine");
  assert.equal(buildLocalMeshGlb({ prompt: "A wooden crate", detail: "Balanced" }).family, "crate");
  assert.equal(buildLocalMeshGlb({ prompt: "A cozy wooden house with a red roof", detail: "Balanced" }).family, "house");
  assert.equal(buildLocalMeshGlb({ prompt: "A tall pine tree", detail: "Balanced" }).family, "tree");
  assert.equal(buildLocalMeshGlb({ prompt: "A sci-fi supply crate", detail: "Balanced" }).family, "crate");
});

test("subject and specific shape guide offline geometry", () => {
  for (const [prompt, family] of [
    ["a house with lanterns and garden stones", "house"],
    ["a tree with a mushroom", "tree"],
    ["a treasure chest with iron bands", "chest"],
    ["a wooden crate with a lantern", "crate"],
  ]) {
    assert.equal(buildLocalMeshGlb({ prompt, detail: "Balanced" }).family, family, prompt);
  }
  const names = (prompt) => parseGlb(buildLocalMeshGlb({ prompt, detail: "Balanced" }).glb).json.materials.map((m) => m.name);
  assert.ok(names("a pine tree").some((name) => name.startsWith("Needles")));
  assert.ok(names("an oak tree").some((name) => name.startsWith("Canopy")));
  assert.ok(names("a treasure chest").includes("Latch"));
});

test("offline trees and compound prompts select the right geometry", () => {
  const build = (prompt) => buildLocalMeshGlb({ prompt, detail: "Balanced" });
  for (const [prompt, family] of [
    ["a house with mushrooms", "house"],
    ["a house with stone pillars", "house"],
    ["a sword with glowing gems", "sword"],
    ["pine trees", "tree"],
    ["palm trees", "tree"],
    ["mushroom cottages", "mushroom cottage"],
  ]) assert.equal(build(prompt).family, family, prompt);
  const palm = parseGlb(build("a palm tree").glb);
  assert.ok(palm.json.materials.some((material) => material.name === "Fronds"));
  assert.ok(palm.json.materials.some((material) => material.name === "Coconut1"));
  const names = parseGlb(build("pine trees").glb).json.materials.map((material) => material.name);
  assert.ok(names.some((name) => name.startsWith("Needles")));
});

test("deciduous tree branches reach from the trunk to the canopy", () => {
  const { json, bin } = parseGlb(buildLocalMeshGlb({ prompt: "a large oak tree", detail: "Balanced" }).glb);
  const primitive = json.meshes[0].primitives.find((part) => json.materials[part.material].name === "Branch1");
  assert.ok(primitive, "tree should have a branch");
  const positions = accessorData(json, bin, primitive.attributes.POSITION);
  // Each end of the cylinder has matching cap and side vertices. Its ring centres are
  // separated by the actual branch length, not the old hard-coded one-stud cylinder.
  const segments = 16;
  const center = (offset) => {
    const sum = [0, 0, 0];
    for (let i = 0; i < segments; i += 1) for (let axis = 0; axis < 3; axis += 1) sum[axis] += positions[(i * 2 + offset) * 3 + axis] / segments;
    return sum;
  };
  const a = center(0), b = center(1);
  assert.ok(Math.hypot(...a.map((v, i) => v - b[i])) > 2, "branch should reach the crown");
});

test("metal and glowing parts carry real PBR material values", () => {
  const sword = parseGlb(buildLocalMeshGlb({ prompt: "A golden sword with a ruby gem", detail: "Balanced" }).glb).json;
  assert.ok(sword.materials.some((material) => material.pbrMetallicRoughness.metallicFactor > 0.5));
  assert.ok(sword.materials.some((material) => Array.isArray(material.emissiveFactor)));

  const shrine = parseGlb(buildLocalMeshGlb({ prompt: "A shrine with glowing blue lanterns", detail: "Balanced" }).glb).json;
  assert.ok(shrine.materials.some((material) => Array.isArray(material.emissiveFactor)));
});

test("different prompts give different geometry", () => {
  const tree = buildLocalMeshGlb({ prompt: "A tall pine tree", detail: "Balanced" });
  const crate = buildLocalMeshGlb({ prompt: "A wooden crate", detail: "Balanced" });
  assert.equal(tree.family, "tree");
  assert.equal(crate.family, "crate");
  assert.notDeepEqual(tree.glb.subarray(0, 400), crate.glb.subarray(0, 400));
});

test("local horses and foxes get species anatomy instead of one cat body", () => {
  const horse = buildLocalMeshGlb({ prompt: "a horse", detail: "Balanced" });
  const fox = buildLocalMeshGlb({ prompt: "a red fox", detail: "Balanced" });
  const names = (result) => parseGlb(result.glb).json.materials.map((material) => material.name);
  const horseNames = names(horse);
  assert.ok(horseNames.includes("Mane"), "horse should have a mane");
  assert.equal(horseNames.filter((name) => name.startsWith("Hoof")).length, 4, "horse should stand on four hooves");
  assert.ok(horseNames.includes("TailTuft"), "horse should have a hanging tail tuft");
  assert.ok(!horseNames.includes("ChestPatch"), "horse should not get the fox chest patch");
  const foxNames = names(fox);
  assert.ok(foxNames.includes("TailBrush"), "fox should have a brush tail");
  assert.ok(foxNames.includes("TailTip"), "fox tail should have a white tip");
  assert.ok(!foxNames.includes("TailTuft"), "fox should not get a horse tail");
  for (const result of [horse, fox]) {
    assert.ok(result.triangles <= 9800, `${result.family} must stay under Roblox's triangle cap`);
  }
});

test("subjects outside the prop library are composed from the prompt", () => {
  const mug = buildLocalMeshGlb({ prompt: "a ceramic coffee mug with a handle", detail: "Balanced" });
  const pizza = buildLocalMeshGlb({ prompt: "a pepperoni pizza", detail: "Balanced" });
  const axe = buildLocalMeshGlb({ prompt: "a woodsman axe with an oak handle", detail: "Balanced" });
  const shelf = buildLocalMeshGlb({ prompt: "a wooden bookshelf full of books", detail: "Balanced" });
  assert.equal(mug.family, "mug");
  assert.equal(pizza.family, "pizza");
  // "oak" is a tree word, but the subject of that sentence is the axe.
  assert.equal(axe.family, "axe");
  assert.equal(shelf.family, "bookshelf");
  for (const result of [mug, pizza, axe, shelf]) {
    assert.notEqual(result.family, "generic prop", "a named subject must not fall back to the display piece");
    assert.ok(result.parts >= 2, `${result.family} should be made of real parts`);
    assert.ok(result.triangles > 0 && result.triangles <= 9800);
  }
  assert.notDeepEqual(mug.glb.subarray(0, 400), pizza.glb.subarray(0, 400));
  assert.notDeepEqual(mug.glb.subarray(0, 400), axe.glb.subarray(0, 400));
});

test("a prompt's named features are attached to the composed subject", () => {
  const plain = buildLocalMeshGlb({ prompt: "a wooden crate", detail: "Balanced" });
  const wheels = buildLocalMeshGlb({ prompt: "a pull cart with wheels", detail: "Balanced" });
  const candles = buildLocalMeshGlb({ prompt: "a chocolate cake with candles", detail: "Balanced" });
  assert.ok(candles.parts > 4, "the candles should add parts to the cake");
  assert.ok(wheels.parts > 2, "the wheels should add parts to the cart");
  assert.notEqual(plain.parts, wheels.parts);
});

test("unmatched prompts are built from the subject the prompt names", () => {
  const result = buildLocalMeshGlb({ prompt: "a wobbling quantum didgeridoo of sorrow", detail: "Game-ready" });
  // The subject is the didgeridoo: it becomes a tube, and the model is named after it, instead
  // of the old fixed pedestal-and-orb display piece.
  assert.equal(result.family, "didgeridoo");
  const { json, bin } = parseGlb(result.glb);
  assert.ok(json.meshes[0].primitives.length >= 2);
  assert.ok(accessorData(json, bin, json.meshes[0].primitives[0].attributes.POSITION).length > 0);
  const names = json.materials.map((m) => m.name);
  assert.ok(!names.includes("Pedestal") && !names.includes("Crown"), "no stand-in display piece");
});

test("compound nouns resolve to the object they end in", () => {
  const ship = buildLocalMeshGlb({ prompt: "a battle-worn spaceship", detail: "Balanced" });
  const sword = buildLocalMeshGlb({ prompt: "a glowing longsword", detail: "Balanced" });
  assert.equal(ship.family, "spaceship");
  assert.notEqual(ship.family, "generic prop");
  assert.notEqual(sword.family, "generic prop");
  assert.equal(sword.family, "longsword");
  assert.notDeepEqual(ship.glb.subarray(0, 400), sword.glb.subarray(0, 400));
});

test("AI-designed scenes produce grounded geometry without a prop recipe", () => {
  const scene = { parts: [
    { name: "body", shape: "sphere", size: [3, 2, 1], position: [2, 4, -1], color: [0.7, 0.3, 0.1] },
    { name: "antenna", shape: "cone", size: [0.3, 2, 0.3], position: [2, 6, -1], rotation: [0, 0, 20], color: [0.1, 0.2, 0.8] },
  ] };
  const result = buildGeneratedMeshGlb(scene, "Balanced");
  const { json, bin } = parseGlb(result.glb);
  assert.equal(result.family, "AI-designed prop");
  assert.equal(result.parts, 2);
  assert.deepEqual(json.materials.map((m) => m.name), ["body", "antenna"]);
  assert.ok(Math.abs(Math.min(...json.meshes[0].primitives.map((p) => json.accessors[p.attributes.POSITION].min[1]))) < 1e-5);
  for (const p of json.meshes[0].primitives) {
    const values = accessorData(json, bin, p.attributes.NORMAL);
    for (let i = 0; i < values.length; i += 3) assert.ok(Math.abs(Math.hypot(...values.slice(i, i + 3)) - 1) < 1e-4);
  }
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...scene.parts[0], shape: "script" }] }, "Balanced"), /unsupported shape/);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...scene.parts[0], size: [1, 0, 1] }] }, "Balanced"), /invalid size/);
  assert.throws(() => buildGeneratedMeshGlb({ parts: Array(33).fill(scene.parts[0]) }, "Balanced"), /32 model parts/);
});

test("AI-generated curved parts export outward-facing, nondegenerate triangles", () => {
  const base = { name: "shape", size: [1, 2, 1], position: [0, 0, 0], color: [0.4, 0.5, 0.6] };
  const shapes = [
    { ...base, shape: "box" }, { ...base, shape: "sphere" }, { ...base, shape: "cylinder" },
    { ...base, shape: "cone" }, { ...base, shape: "ring" }, { ...base, shape: "capsule" },
    { ...base, shape: "beam", from: [0, 0, 0], to: [2, 3, 1], radius: 0.2 },
    { ...base, shape: "beam", from: [0, 3, 0], to: [0, 0, 0], radius: 0.2, mirror: "x" },
  ];
  for (const shape of shapes) {
    const { json, bin } = parseGlb(buildGeneratedMeshGlb({ parts: [shape] }, "Balanced").glb);
    for (const primitive of json.meshes[0].primitives) {
      const positions = accessorData(json, bin, primitive.attributes.POSITION);
      const normals = accessorData(json, bin, primitive.attributes.NORMAL);
      const indices = accessorData(json, bin, primitive.indices);
      for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]].map(id => id * 3);
        const u = [0, 1, 2].map(k => positions[b+k] - positions[a+k]);
        const v = [0, 1, 2].map(k => positions[c+k] - positions[a+k]);
        const cross = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
        assert.ok(Math.hypot(...cross) > 1e-9, `${shape.shape} triangle ${i / 3} has area`);
        // Smooth normals vary across a face, especially on an unevenly scaled curved mesh.
        assert.ok(cross.reduce((sum, value, k) => sum + value * (normals[a+k] + normals[b+k] + normals[c+k]), 0) > 0, `${shape.shape} triangle ${i / 3} faces outward`);
      }
    }
  }
});

test("generated wedges, rings and finishes survive the GLB export", () => {
  const scene = { parts: [
    { name: "slope", shape: "wedge", size: [4, 2, 3], position: [0, 1, 0], color: [0.5, 0.4, 0.3], material: "matte" },
    { name: "wheel", shape: "ring", size: [2, 0.4, 3], position: [0, 2, 0], color: [0.5, 0.5, 0.5], material: "metal" },
    { name: "light", shape: "sphere", size: [1, 1, 1], position: [0, 3, 0], color: [0.2, 0.7, 1], material: "glow" },
    { name: "taper", shape: "frustum", size: [2, 2, 2], position: [0, 4, 0], color: [0.4, 0.3, 0.2] },
  ] };
  const { json, bin } = parseGlb(buildGeneratedMeshGlb(scene, "Balanced").glb);
  const taper = json.meshes[0].primitives[3];
  const positions = accessorData(json, bin, taper.attributes.POSITION);
  const minY = Math.min(...Array.from(positions).filter((_, i) => i % 3 === 1));
  const maxY = Math.max(...Array.from(positions).filter((_, i) => i % 3 === 1));
  const xsAt = (y) => Array.from(positions).filter((_, i) => i % 3 === 0 && Math.abs(positions[i + 1] - y) < 1e-5);
  assert.ok(Math.max(...xsAt(minY)) > Math.max(...xsAt(maxY)), "frustum narrows toward the top");
  assert.equal(json.materials[1].pbrMetallicRoughness.metallicFactor, 0.78);
  assert.deepEqual(json.materials[2].emissiveFactor, [0.2, 0.7, 1]);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...scene.parts[0], material: "unknown" }] }, "Balanced"), /unsupported material/);
  const many = buildGeneratedMeshGlb({ parts: Array.from({ length: 32 }, (_, i) => ({ ...scene.parts[1], position: [i / 2, 0, 0] })) }, "Detailed");
  assert.equal(many.parts, 32, "the triangle budget must not silently remove parts");
  assert.ok(many.triangles <= 9800);
});

test("AI-generated beams connect endpoints and mirrored parts retain outward winding", () => {
  const beam = { name: "arm", shape: "beam", from: [0.5, 1, 0], to: [3, 4, 1], radius: 0.2, color: [0.5, 0.4, 0.3], mirror: "x" };
  const { json, bin } = parseGlb(buildGeneratedMeshGlb({ parts: [beam] }, "Balanced").glb);
  const [left, right] = json.meshes[0].primitives;
  const a = accessorData(json, bin, left.attributes.POSITION);
  const b = accessorData(json, bin, right.attributes.POSITION);
  const an = accessorData(json, bin, left.attributes.NORMAL);
  const bn = accessorData(json, bin, right.attributes.NORMAL);
  const ai = accessorData(json, bin, left.indices);
  const bi = accessorData(json, bin, right.indices);
  for (let i = 0; i < a.length; i += 3) {
    assert.ok(Math.abs(a[i] + b[i]) < 1e-5);
    assert.ok(Math.abs(a[i + 1] - b[i + 1]) < 1e-5);
    assert.ok(Math.abs(a[i + 2] - b[i + 2]) < 1e-5);
    assert.ok(Math.abs(an[i] + bn[i]) < 1e-5);
  }
  for (let i = 0; i < ai.length; i += 3) {
    assert.equal(ai[i], bi[i]);
    assert.equal(ai[i + 1], bi[i + 2]);
    assert.equal(ai[i + 2], bi[i + 1]);
  }
  const center = (offset) => [0, 1, 2].map((axis) => Array.from({ length: 16 }, (_, i) => a[(i * 2 + offset) * 3 + axis]).reduce((sum, v) => sum + v, 0) / 16);
  const start = center(0), end = center(1);
  const delta = end.map((v, axis) => v - start[axis]);
  for (let axis = 0; axis < 3; axis += 1) assert.ok(Math.abs(delta[axis] - (beam.to[axis] - beam.from[axis])) < 1e-4);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...beam, to: beam.from }] }, "Balanced"), /endpoints/);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...beam, radius: 0 }] }, "Balanced"), /radius/);
  assert.throws(() => buildGeneratedMeshGlb({ parts: Array(17).fill(beam) }, "Balanced"), /including mirrored copies/);
});

test("capsule geometry is grounded and disconnected parts are flagged", () => {
  const capsule = { name: "body", shape: "capsule", size: [2, 4, 2], position: [0, 2, 0], color: [0.3, 0.4, 0.5] };
  const detail = { name: "button", shape: "box", size: [0.5, 0.5, 0.5], position: [0, 2, 1.2], color: [1, 0, 0] };
  const floating = { ...detail, name: "floating ornament", position: [8, 7, 0] };
  const connected = buildGeneratedMeshGlb({ parts: [capsule, detail] }, "Balanced");
  assert.deepEqual(connected.warnings, []);
  assert.ok(Math.abs(connected.size.y - 4) < 0.001);
  const detached = buildGeneratedMeshGlb({ parts: [capsule, detail, floating] }, "Balanced");
  assert.equal(detached.parts, 3, "warnings do not remove intentional floating pieces");
  assert.match(detached.warnings[0], /floating ornament/);
  const { json, bin } = parseGlb(detached.glb);
  const normals = accessorData(json, bin, json.meshes[0].primitives[0].attributes.NORMAL);
  for (let i = 0; i < normals.length; i += 3) assert.ok(Math.abs(Math.hypot(...normals.slice(i, i + 3)) - 1) < 1e-4);
});

test("custom profiles export a closed, correctly wound solid", () => {
  const item = { name: "vase", shape: "profile", size: [2, 4, 2], position: [0, 2, 0], color: [0.5, 0.3, 0.2], profile: [[-0.5, 0.2], [-0.2, 0.5], [0.2, 0.35], [0.5, 0.15]] };
  const result = buildGeneratedMeshGlb({ parts: [item] }, "Balanced");
  const { json, bin } = parseGlb(result.glb);
  const primitive = json.meshes[0].primitives[0];
  const vertices = accessorData(json, bin, primitive.attributes.POSITION);
  const normals = accessorData(json, bin, primitive.attributes.NORMAL);
  const indices = accessorData(json, bin, primitive.indices);
  const edges = new Map();
  const key = (index) => Array.from(vertices.slice(index * 3, index * 3 + 3)).map((v) => Math.abs(v) < 1e-5 ? 0 : Math.round(v * 1e5) / 1e5).join(",");
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
    const p = (id) => vertices.slice(id * 3, id * 3 + 3);
    const [pa, pb, pc] = [p(a), p(b), p(c)];
    const u = pb.map((v, k) => v - pa[k]), v = pc.map((n, k) => n - pa[k]);
    const cross = [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
    assert.ok(Math.hypot(...cross) > 1e-7, "triangle must have area");
    const n = normals.slice(a * 3, a * 3 + 3);
    assert.ok(cross.reduce((sum, value, k) => sum + value * n[k], 0) > 0, "winding matches outward normals");
    for (const [x, y] of [[a,b],[b,c],[c,a]]) { const edge = [key(x),key(y)].sort().join("|"); edges.set(edge, (edges.get(edge) ?? 0) + 1); }
  }
  assert.ok([...edges.values()].every((count) => count === 2), "all solid edges are paired");
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...item, profile: [[-0.5, 0.2], [-0.5, 0.3], [0.5, 0.1]] }] }, "Balanced"), /profile heights/);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...item, profile: [[-0.5, 0], [0.5, 0]] }] }, "Balanced"), /nonzero radius/);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...item, profile: [[-0.5, 0.8], [0.5, 0.1]] }] }, "Balanced"), /profile points/);
  const pointed = buildGeneratedMeshGlb({ parts: [{ ...item, profile: [[-0.5, 0], [0, 0.5], [0.5, 0]] }] }, "Balanced");
  const pointedGlb = parseGlb(pointed.glb);
  const coords = accessorData(pointedGlb.json, pointedGlb.bin, pointedGlb.json.meshes[0].primitives[0].attributes.POSITION);
  const faces = accessorData(pointedGlb.json, pointedGlb.bin, pointedGlb.json.meshes[0].primitives[0].indices);
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i] * 3, b = faces[i+1] * 3, c = faces[i+2] * 3;
    const u = [0,1,2].map(k => coords[b+k] - coords[a+k]), v = [0,1,2].map(k => coords[c+k] - coords[a+k]);
    assert.ok(Math.hypot(u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]) > 1e-7);
  }
});

test("custom concave extrusions produce closed, outward-facing geometry", () => {
  const item = { name: "wing", shape: "extrusion", size: [4, 3, 0.2], position: [0, 2, 0], color: [0.2, 0.4, 0.8], outline: [[-0.5,-0.5],[0.5,-0.5],[0.1,0],[0.5,0.5],[-0.5,0.5]] };
  for (const outline of [item.outline, [...item.outline].reverse()]) {
    const { json, bin } = parseGlb(buildGeneratedMeshGlb({ parts: [{ ...item, outline }] }, "Balanced").glb);
    const primitive = json.meshes[0].primitives[0];
    const positions = accessorData(json, bin, primitive.attributes.POSITION);
    const normals = accessorData(json, bin, primitive.attributes.NORMAL);
    const indices = accessorData(json, bin, primitive.indices);
    const edges = new Map();
    const key = (index) => Array.from(positions.slice(index * 3, index * 3 + 3)).map(v => Math.round(v * 1e5)).join(",");
    for (let i = 0; i < indices.length; i += 3) {
      const [a,b,c] = [indices[i], indices[i+1], indices[i+2]];
      const p = id => positions.slice(id * 3, id * 3 + 3);
      const [pa,pb,pc] = [p(a),p(b),p(c)];
      const u = pb.map((v,k) => v-pa[k]), v = pc.map((n,k) => n-pa[k]);
      const cross = [u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
      assert.ok(Math.hypot(...cross) > 1e-7);
      assert.ok(cross.reduce((sum,n,k) => sum+n*normals[a*3+k],0) > 0, "winding matches normals");
      for (const [x,y] of [[a,b],[b,c],[c,a]]) { const edge = [key(x),key(y)].sort().join("|"); edges.set(edge,(edges.get(edge) ?? 0)+1); }
    }
    assert.ok([...edges.values()].every(n => n === 2), "all solid edges are paired");
  }
  for (const outline of [
    [[-0.5,-0.5],[0.5,0.5],[-0.5,0.5],[0.5,-0.5]],
    [[-0.5,-0.5],[0.5,-0.5],[0.5,-0.5],[-0.5,0.5]],
    [[-0.5,-0.5],[0,-0.5],[0.5,-0.5],[0.5,0.5],[-0.5,0.5]],
    [[-0.5,-0.5],[0.6,-0.5],[0.5,0.5]],
  ]) assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...item, outline }] }, "Balanced"), /outline/i);
});

test("surfaces carve relief and embed a detail texture", () => {
  const boulder = { name: "boulder", shape: "sphere", size: [2, 2, 2], position: [0, 1, 0], color: [0.5, 0.5, 0.5], surface: "rock" };
  const smoothResult = buildGeneratedMeshGlb({ parts: [{ ...boulder, surface: "smooth" }] }, "Balanced");
  const rockResult = buildGeneratedMeshGlb({ parts: [boulder] }, "Balanced");
  const smooth = parseGlb(smoothResult.glb);
  const rock = parseGlb(rockResult.glb);

  assert.equal(smooth.json.images, undefined, "a smooth part needs no texture image");
  assert.ok(rock.json.images.length >= 1, "a textured surface embeds its detail map");
  assert.equal(rock.json.textures.length, rock.json.images.length);
  assert.deepEqual(rock.json.samplers[0].wrapS, 10497);

  const primitive = rock.json.meshes[0].primitives[0];
  const positions = accessorData(rock.json, rock.bin, primitive.attributes.POSITION);
  const smoothPositions = accessorData(smooth.json, smooth.bin, smooth.json.meshes[0].primitives[0].attributes.POSITION);
  assert.notDeepEqual([...positions], [...smoothPositions], "the sculpt pass changes the silhouette");
  assert.ok(positions.length > smoothPositions.length, "flat-shaded relief splits vertices for faceting");

  const uvs = accessorData(rock.json, rock.bin, primitive.attributes.TEXCOORD_0);
  assert.equal(uvs.length, (positions.length / 3) * 2);
  assert.ok([...uvs].every(Number.isFinite));
  assert.ok(rock.json.materials[0].pbrMetallicRoughness.baseColorTexture, "the material references the texture");

  const image = rock.json.images[0];
  const view = rock.json.bufferViews[image.bufferView];
  const png = rock.bin.subarray(view.byteOffset, view.byteOffset + view.byteLength);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "the detail map is a real PNG");
  assert.equal(image.mimeType, "image/png");
  assert.ok(rockResult.triangles <= 9800);
  assert.deepEqual(rockResult.glb, buildGeneratedMeshGlb({ parts: [boulder] }, "Balanced").glb, "textures are deterministic");
});

test("compact keys and inferred surfaces are accepted", () => {
  const crate = { name: "crate", shape: "box", pos: [0, 1, 0], size: [2, 2, 2], rot: [0, 30, 0], color: [0.6, 0.4, 0.2], mat: "matte" };
  const { json } = parseGlb(buildGeneratedMeshGlb({ parts: [crate] }, "Balanced").glb);
  assert.equal(json.materials[0].name, "crate");
  assert.ok(json.materials[0].pbrMetallicRoughness.baseColorTexture, "a crate is inferred as wood");
  assert.equal(json.materials[0].pbrMetallicRoughness.roughnessFactor, 0.86);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...crate, surface: "glass" }] }, "Balanced"), /unsupported surface/);
  assert.throws(() => buildGeneratedMeshGlb({ parts: [{ ...crate, size: undefined }] }, "Balanced"), /invalid size/);
});

test("creature prompts are sculpted from a body plan rather than a prop template", () => {
  const cases = [
    ["a blue mechanical hummingbird", "hummingbird"],
    ["a red dragon with horns", "dragon"],
    ["a friendly fox", "fox"],
    ["a great white shark", "shark"],
    ["a stone armored knight", "knight"],
    ["a small owl", "owl"],
  ];
  for (const [prompt, family] of cases) {
    const result = buildLocalMeshGlb({ prompt, detail: "Balanced" });
    assert.equal(result.family, family, prompt);
    assert.ok(result.parts >= 8, `${prompt}: expected a complete anatomy, got ${result.parts} sections`);
    assert.ok(result.triangles > 1000, `${prompt}: expected sculpted geometry`);
    const { json, bin } = parseGlb(result.glb);
    const names = json.materials.map((material) => material.name);
    assert.ok(names.includes("Body"), `${prompt}: a body is required`);
    assert.equal(new Set(names).size, names.length, `${prompt}: every section keeps its own material`);
    for (const primitive of json.meshes[0].primitives) {
      const positions = accessorData(json, bin, primitive.attributes.POSITION);
      const indices = accessorData(json, bin, primitive.indices);
      assert.ok([...positions].every(Number.isFinite), `${prompt}: positions must be finite`);
      assert.ok(indices.length > 0 && indices.length % 3 === 0, `${prompt}: complete triangles`);
      assert.ok([...indices].every((index) => index >= 0 && index < positions.length / 3), `${prompt}: indices stay in range`);
    }
  }
});

test("features named in the prompt change the creature's anatomy", () => {
  const sections = (prompt) => parseGlb(buildLocalMeshGlb({ prompt, detail: "Balanced" }).glb).json.materials.map((material) => material.name);
  const dragon = sections("a red dragon");
  assert.ok(dragon.some((name) => name.startsWith("Wing")), "a dragon gets wings");
  assert.ok(dragon.some((name) => name.startsWith("Horn")), "a dragon gets horns");
  assert.ok(sections("a white unicorn").some((name) => name.startsWith("Horn")), "a unicorn gets its horn");
  const knight = sections("an armored knight");
  assert.ok(knight.includes("ChestPlate") && knight.includes("Helmet"), "armour becomes plates");
  const wizard = sections("a wizard holding a staff");
  assert.ok(wizard.includes("HatCone"), "a wizard gets the hat");
  assert.ok(wizard.includes("StaffGem"), "the named staff is built");
  const knightWithSword = sections("a knight holding a sword");
  assert.ok(knightWithSword.includes("SwordBlade"), "the named sword is built");
  assert.ok(sections("a flying eagle").some((name) => name.startsWith("Wing")), "a flying bird spreads its wings");
});

test("named animals get anatomy instead of the composer's bare block", () => {
  const animals = {
    "an axolotl": "axolotl",
    "a snake": "snake",
    "a scorpion": "scorpion",
    "an octopus": "octopus",
    "a panda": "panda",
    "a flamingo": "flamingo",
  };
  for (const [prompt, family] of Object.entries(animals)) {
    const result = buildLocalMeshGlb({ prompt, detail: "Balanced" });
    assert.equal(result.family, family);
    assert.ok(result.parts >= 8, `${family} should be built from anatomy, not one block`);
    assert.ok(result.triangles > 1000, `${family} should carry real surface detail`);
  }
  // Legless, eight-legged and tentacled animals must not share one silhouette.
  const footprints = ["a snake", "a spider", "an octopus"].map((prompt) =>
    buildLocalMeshGlb({ prompt, detail: "Balanced" }).size.x.toFixed(2),
  );
  assert.ok(new Set(footprints).size >= 2, "different body plans should not share a footprint");
});

test("rejects impossible input before building anything", () => {
  assert.throws(() => buildLocalMeshGlb({ prompt: "   ", detail: "Balanced" }), /Describe the 3D model/);
  assert.throws(() => buildLocalMeshGlb({ prompt: "x".repeat(801), detail: "Balanced" }), /800 characters/);
  assert.throws(() => buildLocalMeshGlb({ prompt: "tree", detail: "Ultra" }), /supported mesh detail/);
});
