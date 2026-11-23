import assert from "node:assert/strict";
import test from "node:test";
import { availableStyles, ensureSurface, generateOwnModel, isOwnModelTrained, silhouetteDepthField, subwordIds, tokenise, setActiveModel } from "../dist-electron/ownVoxelModel.js";
import { meshFromField } from "../dist-electron/surfaceNets.js";
import { paintMeshFromViews } from "../dist-electron/meshTexture.js";

/** Reads positions and indices straight from a GLB so winding and placement can be checked. */
function readGlb(glb) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
  const bin = glb.subarray(20 + jsonLength + 8);
  const primitive = json.meshes[0].primitives[0];
  const accessor = (index) => json.accessors[index];
  const base = (acc) => (json.bufferViews[acc.bufferView].byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const positionAccessor = accessor(primitive.attributes.POSITION);
  const positionBase = base(positionAccessor);
  const positions = new Float32Array(positionAccessor.count * 3);
  for (let i = 0; i < positionAccessor.count; i += 1) {
    for (let c = 0; c < 3; c += 1) positions[i * 3 + c] = bin.readFloatLE(positionBase + i * 12 + c * 4);
  }
  const indexAccessor = accessor(primitive.indices);
  const indexBase = base(indexAccessor);
  const indices = new Uint32Array(indexAccessor.count);
  for (let i = 0; i < indexAccessor.count; i += 1) {
    indices[i] = indexAccessor.componentType === 5125
      ? bin.readUInt32LE(indexBase + i * 4)
      : bin.readUInt16LE(indexBase + i * 2);
  }
  return { positions, indices };
}

/** Signed volume: positive only when the triangles wind outward. */
function signedVolume({ positions, indices }) {
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    volume += (
      positions[a] * (positions[b + 1] * positions[c + 2] - positions[b + 2] * positions[c + 1])
      - positions[a + 1] * (positions[b] * positions[c + 2] - positions[b + 2] * positions[c])
      + positions[a + 2] * (positions[b] * positions[c + 1] - positions[b + 1] * positions[c])
    ) / 6;
  }
  return volume;
}

function bounds({ positions }) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let c = 0; c < 3; c += 1) {
      low[c] = Math.min(low[c], positions[i + c]);
      high[c] = Math.max(high[c], positions[i + c]);
    }
  }
  return { low, high };
}

/** A watertight surface uses every undirected edge exactly twice locally. */
function boundaryEdges({ indices }) {
  const edges = new Map();
  for (let i = 0; i < indices.length; i += 3) {
    for (const [a, b] of [[indices[i], indices[i + 1]], [indices[i + 1], indices[i + 2]], [indices[i + 2], indices[i]]]) {
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const count of edges.values()) if (count === 1) open += 1;
  return open;
}

/** Reads COLOR_0 as normalized RGB so material survival can be checked independently of art. */
function readGlbColours(glb) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
  const bin = glb.subarray(20 + jsonLength + 8);
  const primitive = json.meshes[0].primitives[0];
  const accessor = json.accessors[primitive.attributes.COLOR_0];
  const view = json.bufferViews[accessor.bufferView];
  const components = { SCALAR: 1, VEC3: 3, VEC4: 4 }[accessor.type] ?? 3;
  const size = { 5126: 4, 5123: 2, 5121: 1 }[accessor.componentType] ?? 0;
  const stride = view.byteStride ?? size * components;
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const colours = [];
  for (let vertex = 0; vertex < accessor.count; vertex += 1) {
    const rgb = [0, 1, 2].map((channel) => {
      const at = base + vertex * stride + channel * size;
      return accessor.componentType === 5126
        ? bin.readFloatLE(at)
        : accessor.componentType === 5123 ? bin.readUInt16LE(at) / 65535 : bin.readUInt8(at) / 255;
    });
    colours.push(rgb);
  }
  return colours;
}

function colourShares(colours) {
  let warm = 0, cool = 0, red = 0, dark = 0, light = 0;
  const quantised = new Set();
  for (const [r, g, b] of colours) {
    if (r > g * 1.08 && g > b * 1.03) warm += 1;
    if (b > r * 1.08) cool += 1;
    if (r > g * 1.25 && r > b * 1.2) red += 1;
    const luminance = r * 0.2126 + g * 0.7152 + b * 0.0722;
    if (luminance < 0.12) dark += 1;
    if (luminance > 0.65) light += 1;
    quantised.add([r, g, b].map((value) => Math.round(value * 15)).join(","));
  }
  const total = Math.max(1, colours.length);
  return { total, warm: warm / total, cool: cool / total, red: red / total, dark: dark / total, light: light / total, distinct: quantised.size };
}

/** A flat opaque image lets the paint path be exercised without a reference service. */
function greyViews() {
  const width = 32, height = 32;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 150;
    data[i + 1] = 150;
    data[i + 2] = 150;
    data[i + 3] = 255;
  }
  const image = { width, height, data };
  return { front: image, back: image, left: image, right: image };
}

/** Counts connected triangle islands so a pile of separate slabs cannot pass as a body. */
function componentCount({ positions, indices }) {
  const parent = Array.from({ length: positions.length / 3 }, (_, i) => i);
  const find = (value) => {
    let root = value;
    while (parent[root] !== root) root = parent[root];
    while (parent[value] !== value) {
      const next = parent[value];
      parent[value] = root;
      value = next;
    }
    return root;
  };
  const union = (a, b) => {
    const left = find(a), right = find(b);
    if (left !== right) parent[right] = left;
  };
  for (let i = 0; i < indices.length; i += 3) {
    union(indices[i], indices[i + 1]);
    union(indices[i + 1], indices[i + 2]);
  }
  const roots = new Set();
  for (let i = 0; i < indices.length; i += 1) roots.add(find(indices[i]));
  return roots.size;
}

test("a quiet but coherent density field is re-levelled into a surface", () => {
  const size = 16;
  const values = new Float32Array(size ** 3);
  // A real prompt can peak below the 0.5 threshold; that must still become a surface.
  for (let z = 6; z < 10; z += 1) {
    for (let y = 6; y < 10; y += 1) {
      for (let x = 6; x < 10; x += 1) values[x + y * size + z * size * size] = 0.2;
    }
  }
  const field = ensureSurface({ size, values });
  const filled = [...field.values].filter((value) => value > 0.5).length;
  assert.ok(filled > 64, `only ${filled} cells survived`);
});

test("scattered specks are not inflated into a blob", () => {
  const size = 16;
  const values = new Float32Array(size ** 3);
  for (let i = 0; i < 40; i += 1) values[i * 7] = 0.2 + i * 0.002;
  const field = ensureSurface({ size, values });
  const filled = [...field.values].filter((value) => value > 0.5).length;
  assert.equal(filled, 0, `noise became ${filled} solid cells instead of being left alone`);

  // A completely flat field has no shape to recover and is left untouched too.
  const flat = ensureSurface({ size, values: new Float32Array(size ** 3) });
  assert.equal([...flat.values].filter((value) => value > 0.5).length, 0);
});

test("a front silhouette becomes a rounded volume instead of a flat card", () => {
  const side = 32;
  const reference = new Float32Array(side * side);
  // A body with a head and one thin, separate arm: broad rows must gain more depth.
  for (let row = 8; row < 29; row += 1) {
    for (let column = 8; column < 24; column += 1) reference[row * side + column] = 1;
  }
  for (let row = 1; row < 6; row += 1) {
    for (let column = 4; column < 8; column += 1) reference[row * side + column] = 1;
  }
  const field = silhouetteDepthField(reference, side, 48);
  assert.ok(field, "the silhouette did not produce a volume");
  let filled = 0;
  for (const value of field.values) if (value > 0.5) filled += 1;
  assert.ok(filled > 500, `only ${filled} cells were solid`);

  const depthAt = (x, y) => {
    let count = 0;
    for (let z = 0; z < field.size; z += 1) if (field.values[x + y * field.size + z * field.size * field.size] > 0.5) count += 1;
    return count;
  };
  assert.ok(depthAt(24, 24) > depthAt(6, 44), "the thin arm gained as much depth as the torso");
  assert.ok(depthAt(24, 24) >= 5, "the torso is still a flat card");

  const mesh = meshFromField(field, () => [200, 80, 60], "a zorblax");
  assert.ok(mesh.triangles > 100, "the volume did not mesh");
  assert.ok(mesh.vertices > 50, "the volume has no usable surface");
});

test("a v4 attention-residual model loads and generates through the new layout", () => {
  const grid = 16, colourGrid = 8, hidden = 4, embed = 2;
  const vocab = ["<unk>", "cube", "red"];
  const output = grid ** 3 + colourGrid ** 3 * 3;
  const floats = vocab.length * embed + (embed + 1) + (embed * hidden + hidden)
    + (hidden * hidden + hidden) + (hidden * output + output);
  const data = new Float32Array(floats);
  // Put a simple sphere in the smooth head's bias. This exercises the v4 layout's head offset
  // instead of relying on an empty all-zero field, which has no surface to mesh.
  const headBias = vocab.length * embed + (embed + 1) + (embed * hidden + hidden)
    + (hidden * hidden + hidden) + hidden * output;
  for (let z = 0; z < grid; z += 1) {
    for (let y = 0; y < grid; y += 1) {
      for (let x = 0; x < grid; x += 1) {
        const dx = (x + 0.5) / grid - 0.5, dy = (y + 0.5) / grid - 0.5, dz = (z + 0.5) / grid - 0.5;
        data[headBias + x + y * grid + z * grid * grid] = 1.5 - 6 * Math.hypot(dx, dy, dz);
      }
    }
  }
  const weights = Buffer.from(data.buffer).toString("base64");
  setActiveModel({ trained: true, version: 4, arch: "attn-residual", grid, colourGrid, hidden, embed, vocab, weights });
  const model = generateOwnModel("a zorblax", "Balanced", "smooth");
  assert.ok(model.glb.length > 1000, "v4 model did not produce a mesh");
  setActiveModel(null);
});

test("a v5 360° texture branch loads and generates", () => {
  const grid = 16, colourGrid = 8, hidden = 4, embed = 2;
  const textureWidth = 8, textureHeight = 4;
  const vocab = ["<unk>", "cube", "red"];
  const output = grid ** 3 + colourGrid ** 3 * 3;
  const textureCells = textureWidth * textureHeight * 3;
  const floats = vocab.length * embed + (embed + 1) + (embed * hidden + hidden)
    + (hidden * hidden + hidden) + (hidden * output + output)
    + (hidden * textureCells + hidden);
  const data = new Float32Array(floats);
  const headBias = vocab.length * embed + (embed + 1) + (embed * hidden + hidden)
    + (hidden * hidden + hidden) + hidden * output;
  for (let z = 0; z < grid; z += 1) {
    for (let y = 0; y < grid; y += 1) {
      for (let x = 0; x < grid; x += 1) {
        const dx = (x + 0.5) / grid - 0.5, dy = (y + 0.5) / grid - 0.5, dz = (z + 0.5) / grid - 0.5;
        data[headBias + x + y * grid + z * grid * grid] = 1.5 - 6 * Math.hypot(dx, dy, dz);
      }
    }
  }
  const weights = Buffer.from(data.buffer).toString("base64");
  setActiveModel({
    trained: true, version: 5, arch: "attn-residual", grid, colourGrid, hidden, embed, vocab,
    texture: { width: textureWidth, height: textureHeight }, weights,
  });
  const texture = Array(textureCells).fill(0.4);
  const model = generateOwnModel("a zorblax", "Balanced", "smooth", undefined, undefined, texture);
  assert.ok(model.glb.length > 1000, "v5 model did not produce a mesh");
  setActiveModel(null);
});

test("an install with no checkpoint still builds a planned model", () => {
  // The shipped default is a bundled trained model, so this states the untrained case: the shape
  // comes from the prompt plan alone, which is what makes training optional.
  setActiveModel({ trained: false, grid: 32, colourGrid: 16, hidden: 8, embed: 4, vocab: [], weights: "" });
  assert.equal(isOwnModelTrained(), false);
  assert.deepEqual(availableStyles(), ["smooth", "block"]);
  const dragon = generateOwnModel("a red dragon", "Detailed");
  assert.equal(dragon.subject, "Dragon");
  // The dragon now has a wider winged/horned silhouette; at 32³ the wings merge into the body,
  // so the planned surface lands around 3.8k triangles rather than the old wingless 4k+.
  assert.ok(dragon.triangles > 3_500, `the untrained build had only ${dragon.triangles} triangles`);
  assert.match(dragon.notes.join(" "), /shape planned from the prompt/i);
  setActiveModel(null);
});

test("tokenise lowercases, drops noise and maps unknown words to <unk>", () => {
  setActiveModel({
    trained: true,
    grid: 8,
    colourGrid: 4,
    hidden: 4,
    embed: 2,
    vocab: ["<unk>", "red", "dragon", "with", "wings"],
    weights: "AAAA",
    subwords: 0,
  });
  // One-letter words are dropped; "a" and "2" disappear, the rest map to their ids.
  assert.deepEqual(tokenise("A Red DRAGON, with 2 wings!"), [1, 2, 3, 4]);
  assert.deepEqual(tokenise(""), [0]);
  assert.ok(tokenise("word ".repeat(40)).length <= 16);
  setActiveModel(null);
});

test("unseen words get their own sub-word tokens instead of one shared <unk>", () => {
  const vocab = ["<unk>", ...Array.from({ length: 64 }, (_, i) => `#${i}`), "cube"];
  setActiveModel({ trained: true, grid: 8, colourGrid: 4, hidden: 4, embed: 2, vocab, subwords: 64, weights: "AAAA" });
  const dragon = tokenise("a dragon");
  const castle = tokenise("a castle");
  assert.notDeepEqual(dragon, castle, "different unseen words must not collapse to the same vector");
  assert.ok(dragon.every((id) => id >= 1 && id <= 64), `bucket ids out of range: ${dragon}`);
  assert.deepEqual(tokenise("a cube"), [vocab.indexOf("cube")]);
  assert.deepEqual(subwordIds("dragon", 64), subwordIds("dragon", 64));
  setActiveModel(null);
});

test("surface nets produce a closed, outward-wound surface on the floor", () => {
  const size = 24;
  const values = new Float32Array(size ** 3);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dx = x / (size - 1) - 0.5, dy = y / (size - 1) - 0.5, dz = z / (size - 1) - 0.5;
        values[x + y * size + z * size * size] = 1 - Math.hypot(dx, dy, dz) * 2.6;
      }
    }
  }
  const mesh = meshFromField({ size, values }, () => [200, 60, 60], "a red sphere");
  const decoded = readGlb(mesh.glb);
  assert.ok(mesh.triangles > 500, `expected a real surface, got ${mesh.triangles} triangles`);
  assert.equal(mesh.vertices > 0, true);
  assert.ok(mesh.glb.length > 1000);
  assert.equal(mesh.quads, mesh.triangles / 2);
  // Outward winding: a closed mesh with inward faces has negative signed volume and is culled.
  assert.ok(signedVolume(decoded) > 0, `inside-out mesh: volume ${signedVolume(decoded)}`);
  // Placement matches the block maker: longest side one unit, centred on X/Z, standing on y = 0.
  const { low, high } = bounds(decoded);
  assert.ok(high[1] > 0, "the sphere should have height");
  assert.ok(Math.abs(low[1]) < 1e-6, `model floats at y=${low[1]}`);
  assert.ok(Math.abs(high[0] + low[0]) < 1e-6, "not centred on X");
  assert.ok(Math.abs(high[2] + low[2]) < 1e-6, "not centred on Z");
  assert.ok(Math.abs(Math.max(mesh.size.x, mesh.size.y, mesh.size.z) - 1) < 0.01, `size not normalised: ${JSON.stringify(mesh.size)}`);
});

test("a recognised subject follows the planned silhouette instead of a ball", () => {
  setActiveModel(null);
  const sword = generateOwnModel("a blue sword", "Balanced", "smooth");
  const decoded = readGlb(sword.glb);
  assert.ok(signedVolume(decoded) > 0, "sword mesh is inside-out");
  // A sword is tall and thin; the trained field on its own produces a roughly spherical blob.
  assert.ok(sword.size.y > 0.75, `sword height ${JSON.stringify(sword.size)}`);
  assert.ok(sword.size.z < 0.4, `sword thickness ${JSON.stringify(sword.size)}`);
  assert.equal(sword.subject, "Sword");
  assert.match(sword.notes.join(" "), /shape planned from the prompt/i);
});

test("planned subjects keep extra silhouette detail instead of being upsampled from 32³", () => {
  setActiveModel(null);
  const bust = generateOwnModel("a bronze knight bust", "Balanced", "smooth");
  assert.ok(bust.resolution >= 56, `the plan was meshed at only ${bust.resolution}³`);
  assert.ok(bust.triangles > 14_000, `the bust only had ${bust.triangles} triangles`);
  const sword = generateOwnModel("a golden sword with a ruby gem", "Balanced", "smooth");
  assert.ok(sword.resolution >= 56, `the sword was meshed at only ${sword.resolution}³`);
  assert.ok(sword.triangles > 2_200, `the sword only had ${sword.triangles} triangles`);
});

test("a seated deity is planned as an upright statue instead of a flat slab", () => {
  setActiveModel(null);
  const model = generateOwnModel("a budda", "Balanced", "smooth");
  const decoded = readGlb(model.glb);
  assert.equal(model.subject, "Buddha");
  assert.equal(model.family, "humanoid");
  // Before the seated recipe existed this prompt matched no family, so the raw field answered it
  // with two flat red slabs lying on their side and a shard floating above them.
  assert.ok(model.size.y > 0.85, `statue height ${JSON.stringify(model.size)}`);
  assert.ok(model.size.y > model.size.z * 1.5, `statue is not upright: ${JSON.stringify(model.size)}`);
  assert.equal(componentCount(decoded), 1, "the statue was built as disconnected parts");
  assert.ok(signedVolume(decoded) > 0, "the statue mesh is inside out");
  assert.ok(model.triangles > 8_000, `the plan was not meshed: ${model.triangles} triangles`);
  assert.match(model.notes.join(" "), /shape planned from the prompt/i);
});

test("any subject can be generated as a connected humanoid", () => {
  setActiveModel(null);
  const model = generateOwnModel("a golden sword as a humanoid", "Balanced", "smooth");
  const decoded = readGlb(model.glb);
  assert.equal(model.family, "humanoid");
  assert.equal(model.subject, "Sword");
  assert.ok(model.size.y > model.size.x, `expected a standing figure, got ${JSON.stringify(model.size)}`);
  assert.ok(signedVolume(decoded) > 0, "the converted mesh is inside out");
  assert.equal(componentCount(decoded), 1, "the humanoid was built as disconnected body parts");
  assert.match(model.notes.join(" "), /shape planned from the prompt/i);
});

test("an accessory after 'with' cannot replace the main subject", () => {
  setActiveModel(null);
  const sword = generateOwnModel("a golden sword with a ruby gem", "Balanced", "smooth");
  assert.equal(sword.subject, "Sword");
  assert.ok(sword.size.y > 0.75, `sword height ${JSON.stringify(sword.size)}`);
  assert.ok(sword.size.z < 0.4, `sword thickness ${JSON.stringify(sword.size)}`);
});

test("a bust stops at the shoulders and stays one connected body", () => {
  setActiveModel(null);
  const bust = generateOwnModel("a rusty robot bust", "Balanced", "smooth");
  const full = generateOwnModel("a rusty robot", "Balanced", "smooth");
  const decoded = readGlb(bust.glb);
  assert.equal(bust.subject, "Robot bust");
  assert.equal(componentCount(decoded), 1, "the bust was built as disconnected body parts");
  // A bust now includes a plinth, so height is not comparable to a full figure. Its shoulders
  // are still broader than the full character's body, and it stays shallow instead of growing legs.
  assert.ok(bust.size.x > full.size.x, `bust ${JSON.stringify(bust.size)} is narrower than the full figure ${JSON.stringify(full.size)}`);
  assert.ok(bust.size.z < 0.6, `bust depth ${JSON.stringify(bust.size)}`);
});

test("an image reference keeps the connected planned body instead of slicing it into slabs", () => {
  setActiveModel(null);
  const size = 32;
  const silhouette = Array(size * size).fill(0);
  for (let y = 2; y < 30; y += 1) for (let x = 10; x < 22; x += 1) silhouette[y * size + x] = 1;
  const image = [...silhouette, ...silhouette, ...silhouette];
  const texture = Array(32 * 16 * 3).fill(0.4);
  const model = generateOwnModel("a rusty robot bust", "Balanced", "smooth", silhouette, [150, 80, 50], texture, new Array(size ** 3).fill(0), image);
  const decoded = readGlb(model.glb);
  assert.equal(model.subject, "Robot bust");
  assert.equal(componentCount(decoded), 1, "the reference build was split into slabs");
  // The plinth adds height and therefore changes normalization; use width and depth to prove the
  // reference silhouette did not trim the planned shoulders away.
  assert.ok(model.size.x > 0.7, `the planned bust was trimmed by the reference silhouette: ${JSON.stringify(model.size)}`);
  assert.ok(model.size.z < 0.6, `the reference build became a slab: ${JSON.stringify(model.size)}`);
  assert.match(model.notes.join(" "), /reference image/i);
});

test("a representative prompt matrix is connected, solid and scaled", () => {
  setActiveModel(null);
  const prompts = [
    "a bronze knight bust",
    "a knight holding a sword",
    "a red dragon with horns and folded wings",
    "a red fox",
    "a golden sword with a ruby gem",
  ];
  for (const prompt of prompts) {
    const model = generateOwnModel(prompt, "Balanced", "smooth");
    const mesh = readGlb(model.glb);
    assert.equal(componentCount(mesh), 1, `${prompt} became disconnected parts`);
    const { low, high } = bounds(mesh);
    const size = [0, 1, 2].map((axis) => high[axis] - low[axis]);
    assert.ok(Math.min(...size) > 0.03, `${prompt} has a flat or zero-thickness axis: ${JSON.stringify(size)}`);
    assert.ok(Math.max(...size) <= 1.001, `${prompt} escaped normalized scale: ${JSON.stringify(size)}`);
    assert.ok(signedVolume(mesh) > 0, `${prompt} is inside out`);
    assert.ok(model.triangles > 1_000 && model.triangles <= 19_000, `${prompt} has a bad triangle count: ${model.triangles}`);
    let smallestTriangle = Infinity;
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const at = (offset) => mesh.indices[i + offset] * 3;
      const [a, b, c] = [at(0), at(1), at(2)];
      const ab = [mesh.positions[b] - mesh.positions[a], mesh.positions[b + 1] - mesh.positions[a + 1], mesh.positions[b + 2] - mesh.positions[a + 2]];
      const ac = [mesh.positions[c] - mesh.positions[a], mesh.positions[c + 1] - mesh.positions[a + 1], mesh.positions[c + 2] - mesh.positions[a + 2]];
      const area = Math.hypot(
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ) / 2;
      smallestTriangle = Math.min(smallestTriangle, area);
    }
    assert.ok(smallestTriangle > 1e-9, `${prompt} contains a degenerate triangle: ${smallestTriangle}`);
    assert.equal(readGlbColours(model.glb).length, mesh.positions.length / 3, `${prompt} lost its vertex colours`);
  }
});

test("planned materials stay distinguishable across body plans", () => {
  setActiveModel(null);
  const cases = [
    { prompt: "a bronze knight bust", check: (shares) => shares.warm > 0.3 && shares.cool > 0.2 },
    { prompt: "a knight holding a sword", check: (shares) => shares.cool > 0.6 && shares.warm > 0.03 && shares.light > 0.02 && shares.dark > 0.02 },
    { prompt: "a red dragon with horns and folded wings", check: (shares) => shares.red > 0.8 && shares.light > 0.003 },
    { prompt: "a red fox", check: (shares) => shares.red > 0.55 && shares.light > 0.005 && shares.dark > 0.003 },
    { prompt: "a golden sword with a ruby gem", check: (shares) => shares.warm > 0.6 && shares.red > 0.05 && shares.light > 0.05 },
  ];
  for (const { prompt, check } of cases) {
    const shares = colourShares(readGlbColours(generateOwnModel(prompt, "Balanced", "smooth").glb));
    assert.ok(shares.distinct >= 12, `${prompt} collapsed to ${shares.distinct} colours`);
    assert.ok(check(shares), `${prompt} lost its planned materials: ${JSON.stringify(shares)}`);
  }
});

test("human-ish plans share shaped anatomy and stay connected through every costume", () => {
  setActiveModel(null);
  const prompts = [
    "a knight holding a sword",
    "an armored warrior with a shield",
    "a wizard in a blue robe",
    "a costumed adventurer",
  ];
  for (const prompt of prompts) {
    const model = generateOwnModel(prompt, "Balanced", "smooth");
    const mesh = readGlb(model.glb);
    assert.equal(componentCount(mesh), 1, `${prompt} became disconnected parts`);
    assert.equal(boundaryEdges(mesh), 0, `${prompt} is not a closed solid`);
    assert.ok(signedVolume(mesh) > 0, `${prompt} is inside out`);
    const { low, high } = bounds(mesh);
    const size = [0, 1, 2].map((axis) => high[axis] - low[axis]);
    assert.ok(Math.min(...size) > 0.09, `${prompt} has no readable depth: ${JSON.stringify(size)}`);
    assert.ok(Math.max(...size) <= 1.001, `${prompt} escaped normalized scale: ${JSON.stringify(size)}`);
    assert.ok(model.parts >= 20, `${prompt} lost its layered anatomy: ${model.parts} parts`);
    assert.ok(model.triangles > 2_000 && model.triangles <= 19_000, `${prompt} has a bad triangle count: ${model.triangles}`);
    let smallestTriangle = Infinity;
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const at = (offset) => mesh.indices[i + offset] * 3;
      const [a, b, c] = [at(0), at(1), at(2)];
      const ab = [mesh.positions[b] - mesh.positions[a], mesh.positions[b + 1] - mesh.positions[a + 1], mesh.positions[b + 2] - mesh.positions[a + 2]];
      const ac = [mesh.positions[c] - mesh.positions[a], mesh.positions[c + 1] - mesh.positions[a + 1], mesh.positions[c + 2] - mesh.positions[a + 2]];
      const area = Math.hypot(
        ab[1] * ac[2] - ab[2] * ac[1],
        ab[2] * ac[0] - ab[0] * ac[2],
        ab[0] * ac[1] - ab[1] * ac[0],
      ) / 2;
      smallestTriangle = Math.min(smallestTriangle, area);
    }
    assert.ok(smallestTriangle > 1e-9, `${prompt} contains a degenerate triangle: ${smallestTriangle}`);
    const shares = colourShares(readGlbColours(model.glb));
    assert.ok(shares.distinct >= 10, `${prompt} lost its layered costume materials: ${JSON.stringify(shares)}`);
    assert.ok(shares.warm > 0.003, `${prompt} lost its skin or leather detail: ${JSON.stringify(shares)}`);
  }
});

test("reference paint keeps planned materials and covers every vertex", () => {
  setActiveModel(null);
  for (const prompt of ["a knight holding a sword", "a golden sword with a ruby gem"]) {
    const base = generateOwnModel(prompt, "Balanced", "smooth");
    const painted = paintMeshFromViews(base.glb, greyViews(), { baseWeight: 0.58 });
    assert.ok(painted.changed > 0, `${prompt} was not painted`);
    assert.equal(painted.changed, base.vertices, `${prompt} left visible vertices unpainted`);
    const mesh = readGlb(painted.glb);
    assert.equal(componentCount(mesh), 1, `${prompt} painting broke the connected body`);
    assert.ok(signedVolume(mesh) > 0, `${prompt} painting inverted the surface`);
    const shares = colourShares(readGlbColours(painted.glb));
    assert.ok(shares.distinct >= 6, `${prompt} paint flattened the palette to ${shares.distinct} colours`);
    if (prompt.includes("knight holding")) {
      assert.ok(shares.cool > 0.2 && shares.warm > 0.005, `${prompt} lost skin/cloth under paint: ${JSON.stringify(shares)}`);
    } else {
      assert.ok(shares.warm > 0.2 && shares.red > 0.01, `${prompt} lost gold/ruby under paint: ${JSON.stringify(shares)}`);
    }
  }
});

test("a front-only reference is wrapped across every planned vertex", () => {
  setActiveModel(null);
  const base = generateOwnModel("a knight holding a sword", "Balanced", "smooth");
  const painted = paintMeshFromViews(
    base.glb,
    { front: greyViews().front },
    { baseWeight: 0.58, wrapMissingFromFront: true },
  );
  assert.ok(painted.changed > 0, "the front reference was not painted");
  assert.equal(painted.changed, base.vertices, "a front-only reference left rear/side vertices unpainted");
  const mesh = readGlb(painted.glb);
  assert.equal(componentCount(mesh), 1, "the wrapped paint broke the connected body");
  assert.ok(signedVolume(mesh) > 0, "the wrapped paint inverted the surface");
});

test("a reference silhouette keeps a thin crossguard instead of trimming it away", () => {
  setActiveModel(null);
  const silhouette = Array(32 * 32).fill(0);
  const fill = (x0, x1, y0, y1) => {
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) silhouette[y * 32 + x] = 1;
  };
  fill(14, 17, 2, 17); // blade
  fill(7, 24, 18, 20); // crossguard, only three cells tall in a 32-cell silhouette
  fill(14, 17, 21, 28); // grip
  fill(12, 19, 29, 31); // pommel
  const sword = generateOwnModel("a golden sword with a ruby gem", "Balanced", "smooth", silhouette, [220, 180, 70]);
  assert.ok(sword.size.y > 0.75, `sword height ${JSON.stringify(sword.size)}`);
  assert.ok(sword.size.x > 0.25, `the crossguard was trimmed away: ${JSON.stringify(sword.size)}`);
  assert.ok(sword.size.z < 0.4, `sword depth ${JSON.stringify(sword.size)}`);
  assert.match(sword.notes.join(" "), /reference image/i);
});

test("a subject outside every table still gets a deliberate planned object", () => {
  setActiveModel(null);
  const glorp = generateOwnModel("a mysterious glorp", "Balanced", "smooth");
  // The old contract was “no plan, keep the raw field”, which is what built the unsupported lump.
  assert.match(glorp.notes.join(" "), /shape planned from the prompt/i);
  assert.ok(glorp.parts >= 3, `expected deliberate parts, got ${glorp.parts}`);
});

test("a stock noun outside the family table still gets a planned object", () => {
  setActiveModel(null);
  const coin = generateOwnModel("a gold coin", "Balanced", "smooth");
  assert.equal(coin.subject, "Coin");
  assert.match(coin.notes.join(" "), /shape planned from the prompt/i);
  assert.ok(coin.triangles > 2_000, `the coin had only ${coin.triangles} triangles`);
});

test("an uploaded image becomes the shape authority when the caller prioritises it", () => {
  // The image branch metadata is present but the neural head is not trained. The outline must
  // still be traced, and it must beat the prompt plan when the two disagree.
  setActiveModel({
    trained: false, grid: 32, colourGrid: 16, hidden: 8, embed: 4, vocab: [], weights: "",
    image: { size: 32, channels: 3 },
  });
  const side = 32;
  const silhouette = Array(side * side).fill(0);
  // A wide, short bar against a prompt that plans a tall sword.
  for (let y = 12; y < 20; y += 1) for (let x = 3; x < 29; x += 1) silhouette[y * side + x] = 1;
  const imageInput = [...silhouette, ...silhouette, ...silhouette];
  const texture = Array(32 * 16 * 3).fill(0.4);
  const traced = generateOwnModel(
    "a golden sword with a ruby gem", "Balanced", "smooth",
    silhouette, [220, 180, 70], texture, undefined, imageInput, null, 1234, true,
  );
  const planned = generateOwnModel(
    "a golden sword with a ruby gem", "Balanced", "smooth",
    silhouette, [220, 180, 70], texture, undefined, imageInput, null, 1234, false,
  );
  assert.match(traced.notes.join(" "), /traced from your uploaded image/i);
  assert.match(planned.notes.join(" "), /shape planned from the prompt/i);
  assert.ok(traced.size.x > traced.size.y * 1.5, `the uploaded outline was not followed: ${JSON.stringify(traced.size)}`);
  assert.ok(planned.size.y > planned.size.x, `the sword plan lost its proportions: ${JSON.stringify(planned.size)}`);
  setActiveModel(null);
});
