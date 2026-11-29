const test = require("node:test");
const assert = require("node:assert/strict");

const { meshFromField } = require("../dist-electron/surfaceNets");
const { planPromptField, planShapes } = require("../dist-electron/meshMaker");
const { BOX_UV, boxAtlas, boxSlotUv } = require("../dist-electron/meshTexture");
const { silhouetteDepthField } = require("../dist-electron/ownVoxelModel");

/** Minimal GLB reader: positions and triangle indices of the first primitive. */
function readGeometry(glb) {
  const buffer = Buffer.from(glb);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (type === 0x4e4f534a) json = JSON.parse(buffer.toString("utf8", start, start + length));
    else if (type === 0x004e4942) bin = buffer.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  const primitive = json.meshes[0].primitives[0];
  const accessor = (index) => {
    const entry = json.accessors[index];
    const view = json.bufferViews[entry.bufferView];
    const components = entry.type === "VEC3" ? 3 : 1;
    const bytes = entry.componentType === 5126 ? 4 : 4;
    const stride = view.byteStride || components * bytes;
    const base = (view.byteOffset || 0) + (entry.byteOffset || 0);
    return {
      count: entry.count,
      components,
      read: (element, channel) => {
        const at = base + element * stride + channel * bytes;
        return entry.componentType === 5126 ? bin.readFloatLE(at) : bin.readUInt32LE(at);
      },
    };
  };
  const positions = accessor(primitive.attributes.POSITION);
  const indices = accessor(primitive.indices);
  return {
    positions: Array.from({ length: positions.count }, (_, i) => [positions.read(i, 0), positions.read(i, 1), positions.read(i, 2)]),
    indices: Array.from({ length: indices.count }, (_, i) => indices.read(i, 0)),
  };
}

/** Minimal COLOR_0 reader for the generated GLB's per-vertex palette. */
function readVertexColours(glb) {
  const buffer = Buffer.from(glb);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (type === 0x4e4f534a) json = JSON.parse(buffer.toString("utf8", start, start + length));
    else if (type === 0x004e4942) bin = buffer.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  const primitive = json.meshes[0].primitives[0];
  const entry = json.accessors[primitive.attributes.COLOR_0];
  if (!entry) return [];
  const view = json.bufferViews[entry.bufferView];
  const channels = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[entry.type];
  const bytes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[entry.componentType];
  const stride = view.byteStride || channels * bytes;
  const base = (view.byteOffset || 0) + (entry.byteOffset || 0);
  const read = (element, channel) => {
    const at = base + element * stride + channel * bytes;
    if (entry.componentType === 5126) return bin.readFloatLE(at);
    if (entry.componentType === 5125) return bin.readUInt32LE(at);
    if (entry.componentType === 5123) return bin.readUInt16LE(at);
    if (entry.componentType === 5122) return bin.readInt16LE(at);
    if (entry.componentType === 5121) return bin.readUInt8(at);
    return bin.readInt8(at);
  };
  const scale = entry.componentType === 5121 || entry.componentType === 5123 ? 1 / 255 : 1;
  return Array.from({ length: entry.count }, (_, index) =>
    Array.from({ length: Math.min(3, channels) }, (_, channel) => read(index, channel) * scale));
}

/**
 * Welded topology as a mesh tool sees it: boundary edges, non-manifold edges, and non-manifold
 * vertices. A vertex is non-manifold when its incident triangles form more than one fan, i.e. two
 * sheets meet there and share only that point.
 */
function meshTopology(glb) {
  const { positions, indices } = readGeometry(glb);
  const weld = new Map();
  const ids = [];
  for (const point of positions) {
    const key = point.map((value) => Math.round(value * 1e6)).join(":");
    if (!weld.has(key)) weld.set(key, weld.size);
    ids.push(weld.get(key));
  }
  const edges = new Map();
  const triangles = [];
  let degenerate = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [ids[indices[i]], ids[indices[i + 1]], ids[indices[i + 2]]];
    if (a === b || b === c || a === c) {
      degenerate += 1;
      continue;
    }
    const triangle = triangles.length;
    triangles.push([a, b, c]);
    for (const [u, v] of [[a, b], [b, c], [c, a]]) {
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (!edges.has(key)) edges.set(key, []);
      edges.get(key).push(triangle);
    }
  }
  let boundary = 0;
  let nonManifoldEdges = 0;
  for (const list of edges.values()) {
    if (list.length === 1) boundary += 1;
    else if (list.length > 2) nonManifoldEdges += 1;
  }

  const incident = new Map();
  triangles.forEach((triangle, index) => {
    for (const vertex of triangle) {
      if (!incident.has(vertex)) incident.set(vertex, []);
      incident.get(vertex).push(index);
    }
  });
  const links = new Map();
  for (const [key, list] of edges) {
    if (list.length !== 2) continue;
    const [u, v] = key.split(":").map(Number);
    for (const vertex of [u, v]) {
      if (!links.has(vertex)) links.set(vertex, []);
      links.get(vertex).push(list);
    }
  }
  let nonManifoldVertices = 0;
  for (const [vertex, fan] of incident) {
    const parent = new Map(fan.map((triangle) => [triangle, triangle]));
    const find = (start) => {
      let current = start;
      while (parent.get(current) !== current) current = parent.get(current);
      return current;
    };
    for (const [first, second] of links.get(vertex) ?? []) {
      const rootA = find(first);
      const rootB = find(second);
      if (rootA !== rootB) parent.set(rootA, rootB);
    }
    if (new Set(fan.map(find)).size > 1) nonManifoldVertices += 1;
  }
  return { boundary, nonManifoldEdges, nonManifoldVertices, degenerate };
}

/** Connected surface patches in the exported mesh. */
function componentCount(glb) {
  const { positions, indices } = readGeometry(glb);
  const parent = new Int32Array(positions.length / 3);
  for (let vertex = 0; vertex < parent.length; vertex += 1) parent[vertex] = vertex;
  const find = (value) => {
    let root = value;
    while (parent[root] !== root) {
      parent[root] = parent[parent[root]];
      root = parent[root];
    }
    return root;
  };
  const union = (a, b) => {
    const left = find(a);
    const right = find(b);
    if (left !== right) parent[right] = left;
  };
  for (let index = 0; index < indices.length; index += 3) {
    union(indices[index], indices[index + 1]);
    union(indices[index + 1], indices[index + 2]);
  }
  const roots = new Set();
  for (let index = 0; index < indices.length; index += 1) roots.add(find(indices[index]));
  return roots.size;
}

/** Signed volume: positive means the triangles wind outward. */
function signedVolume(glb) {
  const { positions, indices } = readGeometry(glb);
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = positions[indices[i]];
    const b = positions[indices[i + 1]];
    const c = positions[indices[i + 2]];
    volume += (
      a[0] * (b[1] * c[2] - b[2] * c[1])
      - a[1] * (b[0] * c[2] - b[2] * c[0])
      + a[2] * (b[0] * c[1] - b[1] * c[0])
    ) / 6;
  }
  return volume;
}

test("a solid that fills its grid is meshed as a closed surface", () => {
  // This is the shape that used to leak: the planner scales a subject to fill its grid, so the
  // solid touches the border and surface nets dropped every quad there. The stone well's rim and
  // the pine tree's base came out as open loops.
  const size = 20;
  const values = new Float32Array(size ** 3);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        // Solid on three borders, empty on the other three: an asymmetric block.
        values[x + y * size + z * size * size] = x < size - 1 && y < size - 1 && z < size - 1 ? 0.9 : 0;
      }
    }
  }
  const result = meshFromField({ size, values }, () => [200, 180, 160], "sealed block");
  assert.ok(result.triangles > 0, "the block produced no triangles");
  assert.equal(meshTopology(result.glb).boundary, 0, "the surface still has open boundary edges");
  assert.equal(result.resolution, size, "the reported resolution should be the authored field, not the padded one");
});

test("a saddle cell joins its sheets instead of pinching them", () => {
  // Two blocks that meet along a diagonal line: the cells around that line see a face with two
  // diagonal solid corners, and a one-vertex-per-cell mesher welds the two sheets there. The stone
  // well had 69 such cells and 52 non-manifold edges, every one on a checkerboard face.
  const size = 16;
  const values = new Float32Array(size ** 3);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const near = x >= 2 && x < 8 && y >= 2 && y < 8;
        const far = x >= 8 && x < 14 && y >= 8 && y < 14;
        values[x + y * size + z * size * size] = (near || far) && z >= 2 && z < 14 ? 0.9 : 0;
      }
    }
  }
  const result = meshFromField({ size, values }, () => [200, 180, 160], "corner blocks");
  assert.ok(result.triangles > 0, "the blocks produced no triangles");
  const topology = meshTopology(result.glb);
  assert.equal(topology.boundary, 0, "the joined blocks left open boundary edges");
  assert.equal(topology.nonManifoldEdges, 0, `${topology.nonManifoldEdges} non-manifold edges remain around the shared corner`);
  assert.equal(topology.nonManifoldVertices, 0, `${topology.nonManifoldVertices} non-manifold vertices remain around the shared corner`);
  assert.ok(signedVolume(result.glb) > 0, "the joined blocks are inside out");
});

test("a corner-touching solid is joined instead of pinched", () => {
  // Two blocks that meet at one sample differ in all three axes, so no face is a checkerboard and
  // the face pass alone leaves the cell's two cones welded at its single vertex (measured: 1
  // non-manifold vertex). The cell-connectivity pass has to join them.
  const size = 16;
  const values = new Float32Array(size ** 3);
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const near = x >= 2 && x < 8 && y >= 2 && y < 8 && z >= 2 && z < 8;
        const far = x >= 8 && x < 14 && y >= 8 && y < 14 && z >= 8 && z < 14;
        values[x + y * size + z * size * size] = near || far ? 0.9 : 0;
      }
    }
  }
  const result = meshFromField({ size, values }, () => [200, 180, 160], "corner blocks");
  const topology = meshTopology(result.glb);
  assert.equal(topology.boundary, 0, "the corner blocks left open boundary edges");
  assert.equal(topology.nonManifoldEdges, 0, `${topology.nonManifoldEdges} non-manifold edges remain at the shared corner`);
  assert.equal(topology.nonManifoldVertices, 0, `${topology.nonManifoldVertices} non-manifold vertices remain at the shared corner`);
  assert.equal(topology.degenerate, 0, "the corner blocks have degenerate triangles");
  assert.ok(signedVolume(result.glb) > 0, "the corner blocks are inside out");
});

test("arbitrary fields mesh as a closed 2-manifold", () => {
  // Noise is the hardest field for surface nets: it hits every corner configuration, including the
  // six-solid cells whose two diagonal empty corners would otherwise pinch. If a future change
  // loosens the well-composedness pass, one of these seeds will catch it.
  for (const seed of [1, 7, 42]) {
    const size = 12;
    const values = new Float32Array(size ** 3);
    let state = seed >>> 0;
    for (let i = 0; i < values.length; i += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      values[i] = state / 4294967296 < 0.5 ? 0.1 : 0.9;
    }
    const result = meshFromField({ size, values }, () => [200, 180, 160], `noise ${seed}`);
    const topology = meshTopology(result.glb);
    assert.equal(topology.boundary, 0, `seed ${seed} left open boundary edges`);
    assert.equal(topology.nonManifoldEdges, 0, `seed ${seed} has ${topology.nonManifoldEdges} non-manifold edges`);
    assert.equal(topology.nonManifoldVertices, 0, `seed ${seed} has ${topology.nonManifoldVertices} non-manifold vertices`);
    assert.equal(topology.degenerate, 0, `seed ${seed} has degenerate triangles`);
    assert.ok(signedVolume(result.glb) > 0, `seed ${seed} is inside out`);
  }
});

test("a pale subject keeps its enclosed panels when the backdrop is removed", () => {
  const { dropPaleBackdrop, silhouetteFromImage } = require("../dist-electron/meshConditioning");
  const side = 64;
  const image = { width: side, height: side, data: new Uint8Array(side * side * 4) };
  const put = (x, y, r, g, b) => {
    const at = (y * side + x) * 4;
    image.data[at] = r; image.data[at + 1] = g; image.data[at + 2] = b; image.data[at + 3] = 255;
  };
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      put(x, y, 250, 250, 250);
      if (x >= 15 && x <= 49 && y >= 4 && y <= 60) put(x, y, 232, 226, 214);
      if (((x >= 15 && x <= 17) || (x >= 47 && x <= 49) || (y >= 4 && y <= 6) || (y >= 58 && y <= 60))
        && x >= 15 && x <= 49 && y >= 4 && y <= 60) put(x, y, 176, 152, 118);
      if (x >= 41 && x <= 43 && y >= 28 && y <= 34) put(x, y, 110, 82, 50);
    }
  }
  const matted = dropPaleBackdrop(image);
  const silhouette = silhouetteFromImage(matted, 32);
  assert.ok(silhouette, "the door silhouette disappeared with the backdrop");
  // The old global pale removal kept only the frame and handle (about 10% coverage). The door's
  // own cream interior is enclosed by the frame, so it must survive the border flood.
  assert.ok(silhouette.coverage > 0.25, `the door interior was erased (coverage ${silhouette.coverage.toFixed(3)})`);
  assert.equal(silhouette.silhouette[16 * 32 + 16], 1, "the centre of the door is empty");
});

test("a multi-view hull keeps front width and side depth instead of stretching both to the cube", () => {
  const { visualHullFromViews } = require("../dist-electron/meshConditioning");
  const size = 48;
  const rectangle = (x0, x1, y0, y1) => {
    const mask = new Array(size * size).fill(0);
    for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) mask[y * size + x] = 1;
    return mask;
  };
  // Front is 24/32 as wide as it is tall; the profile is 8/32 as deep. The old hull normalised
  // each crop to the unit cube, so these both became 48 cells and the subject turned into a
  // loaf. The shared height-normalised projection must preserve 0.75 and 0.25.
  const front = rectangle(12, 35, 8, 39);
  const right = rectangle(20, 27, 8, 39);
  const hull = visualHullFromViews({ front, right }, size);
  assert.ok(hull, "the coherent front and profile silhouettes were rejected");
  const low = [size, size, size];
  const high = [-1, -1, -1];
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (hull[x + y * size + z * size * size] < 0.5) continue;
        low[0] = Math.min(low[0], x); low[1] = Math.min(low[1], y); low[2] = Math.min(low[2], z);
        high[0] = Math.max(high[0], x); high[1] = Math.max(high[1], y); high[2] = Math.max(high[2], z);
      }
    }
  }
  const span = high.map((value, axis) => value - low[axis] + 1);
  assert.ok(Math.abs(span[0] / span[1] - 0.75) < 0.035, `front width was ${span[0]}/${span[1]}, expected about 0.75`);
  assert.ok(Math.abs(span[2] / span[1] - 0.25) < 0.035, `profile depth was ${span[2]}/${span[1]}, expected about 0.25`);
});

test("a detached reference does not become the mesh; one planned surface is exported", () => {
  const { silhouetteDepthField, generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const side = 48;
  const mask = new Uint8Array(side * side);
  // Five equal, deliberately detached blobs: no single component can carry a subject's outline.
  for (const [x0, y0] of [[4, 4], [36, 4], [20, 20], [4, 36], [36, 36]]) {
    for (let y = y0; y < y0 + 8; y += 1) for (let x = x0; x < x0 + 8; x += 1) mask[y * side + x] = 1;
  }
  assert.equal(silhouetteDepthField(mask, side, 64), null, "the tracer accepted five detached blobs");

  const mask32 = new Uint8Array(32 * 32);
  for (const [x0, y0] of [[2, 2], [24, 2], [13, 13], [2, 24], [24, 24]]) {
    for (let y = y0; y < y0 + 5; y += 1) for (let x = x0; x < x0 + 5; x += 1) mask32[y * 32 + x] = 1;
  }
  const imageInput = new Float32Array(3 * 32 * 32);
  for (let channel = 0; channel < 3; channel += 1) imageInput.set(mask32, channel * 32 * 32);
  const shape = generateOwnModel(
    "door", "Balanced", "smooth", mask32, null, undefined, undefined, imageInput,
    null, 123, false, mask, side, true, true,
  );
  assert.equal(shape.parts, 1, "the fragmented reference became separate parts");
  assert.equal(componentCount(shape.glb), 1, "the fragmented reference split the surface");
  assert.ok(shape.triangles > 1000, "the door is unexpectedly empty");
  assert.ok(shape.notes.some((note) => /One continuous door/.test(note)), shape.notes.join(" | "));
});

test("a recognised prompt with a coherent reference still exports one continuous surface", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const side = 96;
  const mask = new Uint8Array(side * side);
  // A clean, coherent reference: this is what the app paints for a text prompt. It must stay
  // metadata, not an occupancy volume that assembles a separate door frame and panel.
  for (let y = 8; y < 88; y += 1) for (let x = 20; x < 76; x += 1) mask[y * side + x] = 1;
  const mask32 = new Uint8Array(32 * 32);
  for (let y = 2; y < 30; y += 1) for (let x = 6; x < 26; x += 1) mask32[y * 32 + x] = 1;
  const imageInput = new Float32Array(3 * 32 * 32);
  for (let channel = 0; channel < 3; channel += 1) imageInput.set(mask32, channel * 32 * 32);
  const shape = generateOwnModel(
    "door", "Balanced", "smooth", mask32, null, undefined, undefined, imageInput,
    null, 123, false, mask, side, true, true,
  );
  assert.equal(shape.parts, 1, "the build still reports planner parts");
  assert.ok(shape.triangles > 1000, "the trained door is unexpectedly empty");
  assert.ok(!shape.planGuided, "the planner supplied occupancy instead of the trained field");
  assert.equal(componentCount(shape.glb), 1, "the door exported more than one connected surface");
  assert.equal(shape.subject, "Door");
  // The authored furniture recipe now owns a door, so its family is furniture;
  // the point of this test is still one continuous trained surface.
  assert.equal(shape.family, "furniture");
  assert.ok(shape.notes.some((note) => /One continuous door/.test(note)), `the note still reports parts: ${shape.notes.join(" | ")}`);
});

test("a generated model is closed and manifold", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const shape = generateOwnModel("a stone well", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  assert.ok(shape.triangles > 1000, "the model is unexpectedly empty");
  const topology = meshTopology(shape.glb);
  assert.equal(topology.degenerate, 0, "the generated model has degenerate triangles");
  assert.equal(topology.boundary, 0, "the generated model has holes");
  assert.equal(topology.nonManifoldEdges, 0, `the generated model has ${topology.nonManifoldEdges} non-manifold edges`);
  assert.equal(topology.nonManifoldVertices, 0, `the generated model has ${topology.nonManifoldVertices} non-manifold vertices`);
  assert.ok(signedVolume(shape.glb) > 0, "the generated model is inside out");
});

test("a text-only hard-surface prompt stays one learned surface", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const door = generateOwnModel("a wooden door", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  assert.ok(!door.planGuided, "the trained field was replaced by planner occupancy");
  // A door belongs to the authored furniture recipe now, not the generic panel fallback.
  assert.equal(door.family, "furniture");
  assert.equal(door.parts, 1);
  assert.equal(componentCount(door.glb), 1, "the door has more than one connected surface");
  assert.ok(door.resolution > 64, `the door was still capped at ${door.resolution}³`);
  const topology = meshTopology(door.glb);
  assert.equal(topology.boundary, 0, "the door has holes");
  assert.equal(topology.nonManifoldEdges, 0, "the door has non-manifold edges");

  const dragon = generateOwnModel("a red dragon", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  assert.ok(!dragon.planGuided, "a creature was replaced by the hard-surface planner");
  assert.equal(componentCount(dragon.glb), 1, "the dragon has more than one connected surface");
});

test("a fresh build seed gives the same prompt a different body", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const build = (seed) => generateOwnModel(
    "a red dragon", "Balanced", "smooth",
    undefined, undefined, undefined, undefined, undefined, null, seed, false,
  );
  const first = Buffer.from(build(11).glb).toString("base64");
  const same = Buffer.from(build(11).glb).toString("base64");
  const next = Buffer.from(build(22).glb).toString("base64");
  assert.equal(first, same, "a build is no longer reproducible from its seed");
  assert.notEqual(first, next, "two builds of the same prompt returned identical geometry");
});

test("the prompt's subject decides its recipe", () => {
  const plan = (prompt) => planShapes(prompt, "Balanced", { generic: true, variationSeed: 20260101 });

  // "Spaceship" used to route to the road-car recipe and come out as a pickup with wheels.
  const ship = plan("a spaceship");
  assert.ok(ship, "the spaceship has no plan");
  const shipParts = ship.shapes.map((shape) => shape.name);
  assert.ok(shipParts.includes("Hull"), "spaceship has no hull");
  assert.ok(shipParts.some((name) => /^Wing/.test(name)), "spaceship has no wings");
  assert.ok(shipParts.some((name) => /^Engine/.test(name)), "spaceship has no engines");
  assert.ok(!shipParts.some((name) => /^Wheel/.test(name)), "spaceship was built as a road car");

  // A pine is tiers of cones; the broadleaf crown recipe made it a lollipop.
  const pine = plan("a pine tree");
  assert.ok(pine, "the pine has no plan");
  assert.ok(pine.shapes.some((shape) => /^Tier/.test(shape.name)), "pine has no cone tiers");
  assert.ok(!pine.shapes.some((shape) => /^Canopy/.test(shape.name)), "pine was built as a broadleaf crown");

  // The shared mammal body has no fox features of its own: muzzle, pointed ears and brush tail.
  const fox = plan("a red fox");
  assert.ok(fox, "the fox has no plan");
  const foxParts = fox.shapes.map((shape) => shape.name);
  assert.ok(foxParts.some((name) => /^Muzzle/.test(name)), "fox has no muzzle");
  assert.ok(foxParts.some((name) => /^Ear/.test(name)), "fox has no ears");
  assert.ok(foxParts.some((name) => /^Tail/.test(name)), "fox has no tail");

  // Footwear must not use the garment mannequin branch. That bug rendered a boot as a post with a
  // waist and chest, and the batch's connected/part-count checks could not see it.
  const boot = plan("boot");
  assert.ok(boot, "the boot has no plan");
  const bootParts = boot.shapes.map((shape) => shape.name);
  assert.ok(bootParts.some((name) => /^Sole$/.test(name)), "boot has no sole");
  assert.ok(bootParts.some((name) => /^Shaft$/.test(name)), "boot has no shaft");
  assert.ok(!bootParts.some((name) => /^(StandBase|Stand|Waist|Chest)$/.test(name)), "boot was built on the mannequin stand");

  // A mug has straight walls and a rim; the old sphere branch made it read as a mushroom.
  const mug = plan("ceramic mug");
  assert.ok(mug, "the mug has no plan");
  assert.ok(mug.shapes.some((shape) => /^Rim$/.test(shape.name)), "mug has no rim");
  assert.ok(mug.shapes.some((shape) => /^Handle$/.test(shape.name)), "mug has no handle");
});

test("a compound subject stays metadata while the surface stays continuous", () => {
  const plan = planShapes("window frame", "Balanced", { generic: true, variationSeed: 20260101 });
  assert.ok(plan, "window frame has no plan");
  assert.equal(plan.subject, "Window frame", "the modifier was dropped from the subject");
  assert.equal(plan.family, "frame");
  assert.equal(plan.recognised, true, "window frame fell through to the generic object plan");

  // The painter interpreted this prompt as an arched stone window. Under the one-surface rule the
  // planner still names the subject, but it cannot replace the learned field with assembled rails.
  const side = 96;
  const arch = new Uint8Array(side * side);
  for (let y = 8; y < 88; y += 1) {
    for (let x = 10; x < 86; x += 1) {
      const nx = (x - 48) / 38;
      const ny = (y - 48) / 40;
      const radius = Math.hypot(nx, ny);
      if ((radius < 0.95 && radius > 0.55) || (ny > 0.55 && Math.abs(nx) < 0.75)) arch[y * side + x] = 1;
    }
  }
  const arch32 = new Uint8Array(32 * 32);
  for (let y = 0; y < 32; y += 1) for (let x = 0; x < 32; x += 1) {
    if (arch[Math.min(side - 1, Math.floor(((y + 0.5) / 32) * side)) * side + Math.min(side - 1, Math.floor(((x + 0.5) / 32) * side))]) arch32[y * 32 + x] = 1;
  }
  const imageInput = new Float32Array(3 * 32 * 32);
  for (let channel = 0; channel < 3; channel += 1) imageInput.set(arch32, channel * 32 * 32);
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const made = generateOwnModel(
    "window frame", "Balanced", "smooth", arch32, null, undefined, undefined, imageInput,
    null, 20260101, false, arch, side, true, true,
  );
  assert.ok(!made.planGuided, "the arch reference let the planner assemble separate rails");
  assert.equal(made.subject, "Window frame");
  assert.equal(made.family, "frame");
  assert.equal(made.parts, 1);
  assert.equal(componentCount(made.glb), 1, "the frame exported more than one connected surface");
  assert.ok(made.notes.some((note) => /One continuous window frame/.test(note)), made.notes.join("\n"));
});

test("a researched building gets a real gable too, not a flat roof slab", () => {
  const { planResearchShapes } = require("../dist-electron/researchPlan");
  const study = {
    study: {
      query: "pagoda",
      title: "Pagoda",
      extract: "A pagoda is a tiered building with walls, a door and a curved roof over each storey.",
      materials: [],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const planned = planResearchShapes("a pagoda", study, "building roof walls door", {
    pick: (items) => items[0],
  });
  assert.ok(planned, "the researched building produced no parts");
  const roof = planned.shapes.find((shape) => shape.name === "Roof");
  assert.ok(roof, `the researched building has no roof: ${planned.shapes.map((shape) => shape.name).join(", ")}`);
  const ridgeY = roof.min[1] + (roof.max[1] - roof.min[1]) * 0.82;
  assert.ok(roof.sdf([0, ridgeY, 0]) < 0, "the researched roof has no solid ridge volume");
  assert.ok(roof.sdf([roof.max[0] - 1e-4, ridgeY, 0]) > 0, "the researched roof is a flat slab");
});

test("a recognised house keeps its authored gable, chimney and recessed openings", () => {
  const plan = planShapes("a small house", "Balanced", { variationSeed: 20260101 });
  assert.ok(plan, "the house has no plan");
  assert.equal(plan.family, "building");
  const names = plan.shapes.map((shape) => shape.name);
  for (const part of ["BackWall", "FrontLeft", "FrontRight", "Lintel", "Roof", "Chimney", "Door", "WindowL", "WindowR"]) {
    assert.ok(names.includes(part), `the authored house lost its ${part}: ${names.join(", ")}`);
  }
  const surfaceOf = (part) => plan.shapes.find((shape) => shape.name === part)?.surface;
  // The front wall must be the same stone as the sides, and a window inset must carry glazing
  // into the bake instead of the generic body finish.
  assert.equal(surfaceOf("FrontLeft"), "stone");
  assert.equal(surfaceOf("FrontRight"), "stone");
  assert.equal(surfaceOf("WindowL"), "glass");
  assert.equal(surfaceOf("WindowR"), "glass");
  assert.equal(surfaceOf("Roof"), "roof");
  assert.equal(surfaceOf("Door"), "wood");
  // The mesher hides a pane that sits inside the wall's 0.06 depth. Every window must stand
  // proud of the front face (and carry stone casing) or the rendered house has blank walls.
  const wallFront = Math.max(...["FrontLeft", "FrontRight"].map((part) => plan.shapes.find((shape) => shape.name === part).max[2]));
  for (const part of ["WindowL", "WindowR"]) {
    const window = plan.shapes.find((shape) => shape.name === part);
    assert.ok(window.max[2] > wallFront, `${part} is buried inside the front wall instead of showing glazing`);
  }
  assert.ok(names.filter((name) => /^Casing/.test(name)).length >= 8, `the house has no window casing: ${names.join(", ")}`);
  assert.ok(plan.shapes.filter((shape) => /^Casing/.test(shape.name)).every((shape) => shape.surface === "stone"), "window casing lost its stone finish");

  // The gable is a triangular prism, not a box with the same footprint. Its centre must be
  // solid at a height above the eaves, while the same height near its outer edge is outside.
  const roof = plan.shapes.find((shape) => shape.name === "Roof");
  assert.ok(roof, "the house has no roof shape");
  const low = roof.min[1];
  const high = roof.max[1];
  const ridgeY = low + (high - low) * 0.82;
  assert.ok(roof.sdf([0, ridgeY, 0]) < 0, "the roof has no solid ridge volume");
  assert.ok(roof.sdf([roof.max[0] - 1e-4, ridgeY, 0]) > 0, "the roof is a flat box, not a pitched gable");
  assert.ok(roof.sdf([0, high + 0.05, 0]) > 0, "the roof extends above its ridge");
  assert.ok(roof.sdf([0, low - 0.05, 0]) > 0, "the roof extends below its eaves");
});

test("every furniture word has its own recipe instead of the crate or chair", () => {
  const plan = (prompt) => planShapes(prompt, "Balanced", { generic: true, variationSeed: 20260101 });
  const cases = [
    ["a wooden cabinet", /^(Body|DoorL|DoorR|Top)$/],
    ["a wooden dresser", /^(Body|Drawer1|Handle1)$/],
    ["a wooden shelf", /^(SideL|SideR|Back)$/],
    ["a wooden bench", /^(Seat|LegLB)$/],
    ["a wooden bed", /^(Frame|Mattress|Headboard)$/],
    ["a wooden sofa", /^(Base|Back|CushionL)$/],
    ["a wooden throne", /^(Seat|Crest|SeatTrim)$/],
    ["a wooden fence", /^(PostL|Rail20)$/],
    ["a wooden sign", /^(Post|Board|LineA)$/],
    ["a wooden barrel", /^(Body|Hoop1)$/],
    ["a wooden crate", /^(Body|Lid)$/],
    ["a wooden chair", /^(Seat|BackPostL)$/],
    ["a wooden door", /^(DoorPanel|PostL)$/],
  ];
  for (const [prompt, expected] of cases) {
    const result = plan(prompt);
    assert.ok(result, `${prompt} produced no plan`);
    assert.equal(result.family, "furniture", `${prompt} was classified as ${result.family}`);
    const names = result.shapes.map((shape) => shape.name);
    assert.ok(names.some((name) => expected.test(name)), `${prompt} has no ${expected}: ${names.join(", ")}`);
    assert.ok(!names.includes("BandTop"), `${prompt} fell back to the crate recipe: ${names.join(", ")}`);
    if (!/chair/.test(prompt)) {
      assert.ok(!names.includes("BackSlat"), `${prompt} fell back to the chair recipe: ${names.join(", ")}`);
    }
  }

  const cabinet = require("../dist-electron/meshMaker").makeVoxelModel("a wooden cabinet", "Balanced");
  assert.ok(cabinet.triangles > 0, "the cabinet build produced no triangles");
  assert.ok(cabinet.size.y > cabinet.size.x, `the cabinet is not taller than it is wide: ${JSON.stringify(cabinet.size)}`);
});

test("every build varies its look without changing the requested object", () => {
  const plan = (prompt, seed) => planShapes(prompt, "Balanced", { variationSeed: seed });
  const namesOf = (result) => result?.shapes.map((shape) => shape.name) ?? [];
  const count = (names, pattern) => names.filter((name) => pattern.test(name)).length;
  const ink = (result, name) => {
    const shape = result?.shapes.find((entry) => entry.name === name);
    return shape ? shape.paint([0, 0, 0], [0, 1, 0]).map((value) => Math.round(value)) : null;
  };
  const seeds = Array.from({ length: 16 }, (_, index) => index + 1);

  // The seed picks materials and whole-model proportions. It never changes which parts an object
  // is built from, so a chair stays the same chair and a door stays one slab in one frame.
  const expected = {
    "a wooden chair": [/^Seat$/, /^BackPost/, /^Leg/, /^Apron/, /^BackTopRail$/],
    "a wooden door": [/^DoorPanel$/, /^(PostL|PostR|Lintel|Sill)$/],
    "a small house": [/^BackWall$/, /^Roof$/, /^Door$/, /^Window/],
    "window frame": [/^(StileL|StileR|RailTop|RailBottom)$/],
    "a wooden bench": [/^Seat$/, /^Leg/, /^Stretcher$/],
    "a wooden sofa": [/^Base$/, /^Back$/, /^Arm/, /^Cushion/],
  };
  const constructions = new Map();
  for (const [prompt, parts] of Object.entries(expected)) {
    const signatures = new Set();
    for (const seed of seeds) {
      const names = namesOf(plan(prompt, seed));
      assert.ok(names.length, `${prompt} produced no plan at seed ${seed}`);
      for (const part of parts) {
        assert.ok(names.some((name) => part.test(name)), `${prompt} lost ${part} at seed ${seed}: ${names.join(", ")}`);
      }
      signatures.add(names.join("|"));
      if (prompt === "a wooden door") {
        assert.equal(count(names, /^DoorPanel$/), 1, "the door is not a single slab");
        assert.equal(count(names, /^Window|Glass/), 0, "the door became a window");
        assert.ok(!names.some((name) => /DoorR|SecondLeaf|Double/.test(name)), "the door became a double door");
      }
    }
    assert.equal(signatures.size, 1, `${prompt} changed its construction between builds`);
    constructions.set(prompt, [...signatures][0].split("|"));
  }
  assert.equal(count(constructions.get("a wooden chair"), /^Arm/), 0, "a plain chair grew armrests");
  assert.equal(count(constructions.get("a wooden chair"), /Cushion|Upholster/), 0, "a wooden chair became upholstered");
  assert.ok(!constructions.get("a small house").includes("Tower"), "the house became a tower");

  // Unspecified wood varies per build; a named colour is never overridden.
  const palettes = new Set(seeds.map((seed) => ink(plan("a wooden chair", seed), "Seat")?.join(",")));
  assert.ok(palettes.size >= 3, `the chair only has ${palettes.size} wood finishes: ${[...palettes].join(" | ")}`);
  for (const seed of seeds) {
    const red = ink(plan("a red door", seed), "DoorPanel");
    assert.ok(red[0] > 150 && red[0] > red[1] * 2 && red[0] > red[2] * 2, `a red door came out ${red}`);
  }

  // A fresh seed rebuilds the whole mesh, so two builds of one prompt are never identical.
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const build = (prompt, seed) => Buffer.from(generateOwnModel(
    prompt, "Balanced", "smooth",
    undefined, undefined, undefined, undefined, undefined, null, seed, false,
  ).glb).toString("base64");
  for (const prompt of ["a wooden chair", "a red door", "a small house"]) {
    const first = build(prompt, 11);
    const same = build(prompt, 11);
    const next = build(prompt, 22);
    assert.equal(first, same, `${prompt} is no longer reproducible from its seed`);
    assert.notEqual(first, next, `${prompt} returned identical geometry for two builds`);
  }
});

test("an unknown prop is researched into its own parts instead of a generic body", () => {
  const study = {
    study: {
      query: "umbrella",
      title: "Umbrella",
      extract: "An umbrella is a folding canopy supported by ribs and mounted on a pole. A curved handle is attached to the bottom of the shaft.",
      materials: [],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const planned = planShapes("umbrella", "Balanced", { study, variationSeed: 20260101 });
  assert.ok(planned, "the researched umbrella produced no plan");
  assert.equal(planned.family, "umbrella");
  assert.equal(planned.recognised, true);
  const names = planned.shapes.map((shape) => shape.name);
  for (const part of ["Canopy", "CanopyRim", "Rib0", "Pole", "Ferrule", "HandleGrip"]) {
    assert.ok(names.includes(part), `the umbrella has no ${part}: ${names.join(", ")}`);
  }
  assert.ok(!names.includes("Base") && !names.includes("Body"), `the umbrella fell back to the generic object: ${names.join(", ")}`);

  // The prompt alone is enough for a recognised object shape, even before research answers.
  const offline = planShapes("umbrella", "Balanced", { variationSeed: 20260101 });
  assert.ok(offline, "the umbrella needed a lookup to be planned");
  assert.equal(offline.family, "umbrella");
  assert.ok(offline.shapes.some((shape) => shape.name === "Canopy"));

  const made = require("../dist-electron/meshMaker").makeVoxelModel("umbrella", "Balanced");
  assert.ok(made.triangles > 0, "the umbrella build produced no triangles");
  assert.ok(made.size.x > made.size.y * 0.55, `the umbrella canopy is too narrow: ${JSON.stringify(made.size)}`);
});

test("an unrecognised noun with no researched structure gets no generic body plan", () => {
  const planned = planShapes("a flibbertigibbet", "Balanced", { generic: true, variationSeed: 20260101 });
  assert.equal(planned, null, "the unknown noun still received a default object plan");
});

test("research composes an object from the parts its description names", () => {
  const study = {
    study: {
      query: "telescope",
      title: "Telescope",
      extract: "A telescope is an optical instrument using lenses and curved mirrors. It has a long tube mounted on a tripod, with a lens at the front of the tube.",
      materials: [],
      scales: [],
      colours: [],
      source: "Wikipedia",
      studiedAt: 0,
    },
    lesson: { runs: 0, strength: 0.6, bestScore: 0, updatedAt: 0 },
  };
  const planned = planShapes("telescope", "Balanced", { study, variationSeed: 20260101 });
  assert.ok(planned, "the researched telescope produced no plan");
  assert.equal(planned.family, "object");
  const names = planned.shapes.map((shape) => shape.name);
  assert.ok(names.includes("Tube"), `the telescope has no tube: ${names.join(", ")}`);
  assert.ok(names.includes("Lens"), `the telescope has no lens: ${names.join(", ")}`);
  assert.ok(names.some((name) => /^TripodLeg/.test(name)), `the telescope has no tripod: ${names.join(", ")}`);
  assert.ok(!names.includes("Base") && !names.includes("Body"), `the telescope fell back to the generic object: ${names.join(", ")}`);

  const unknown = planShapes("telescope", "Balanced", { variationSeed: 20260101 });
  assert.equal(unknown, null, "the unread telescope still received a default plan");
});

test("a generated reference never routes a subject through the planner", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const made = generateOwnModel(
    "chair", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined,
    null, 20260101, false, undefined, undefined, false, true,
  );
  assert.ok(!made.planGuided, "the chair reference routed through the planner");
  assert.equal(made.subject, "Chair");
  assert.equal(made.family, "furniture");
  assert.equal(made.parts, 1);
  assert.equal(componentCount(made.glb), 1, "the chair exported more than one surface");
  assert.ok(made.notes.some((note) => /One continuous chair mesh/.test(note)), made.notes.join("\n"));
});

test("a spaceship is one connected body", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const shape = generateOwnModel("a spaceship", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  assert.equal(componentCount(shape.glb), 1, "the hull, wings and landing skids came apart");
});

test("every solid plan cell carries a colour", () => {
  const plan = planPromptField("a stone well", "Balanced", 40, { generic: true, variationSeed: 7 });
  assert.ok(plan, "no plan was built");
  let solid = 0;
  let unpainted = 0;
  for (let index = 0; index < plan.values.length; index += 1) {
    if (plan.values[index] <= 0.5) continue;
    solid += 1;
    const r = plan.colours[index * 3];
    const g = plan.colours[index * 3 + 1];
    const b = plan.colours[index * 3 + 2];
    if (r === 0 && g === 0 && b === 0) unpainted += 1;
  }
  assert.ok(solid > 1000, "the plan is unexpectedly empty");
  assert.equal(unpainted, 0, `${unpainted} of ${solid} solid plan cells have no colour; the bake would read them as black`);
});

test("monocular relief moves the cross-section inside the same silhouette", () => {
  // The mask owns the outline; a depth map may only push the front/back surface around. A flat
  // low map and a flat high map must produce the same X/Y mask with a different Z centre of mass.
  const side = 16;
  const mask = new Float32Array(side * side);
  for (let row = 2; row < 14; row += 1) {
    for (let column = 2; column < 14; column += 1) {
      if ((column - 7.5) ** 2 + (row - 7.5) ** 2 <= 25) mask[row * side + column] = 1;
    }
  }
  const flat = silhouetteDepthField(mask, side, 32, new Float32Array(side * side).fill(0));
  const near = silhouetteDepthField(mask, side, 32, new Float32Array(side * side).fill(1));
  assert.ok(flat && near, "the silhouette did not produce a field");
  const centreOfMass = (field) => {
    let sum = 0;
    let count = 0;
    for (let z = 0; z < field.size; z += 1) {
      for (let y = 0; y < field.size; y += 1) {
        for (let x = 0; x < field.size; x += 1) {
          if (field.values[x + y * field.size + z * field.size * field.size] <= 0.5) continue;
          sum += z + 0.5;
          count += 1;
        }
      }
    }
    assert.ok(count > 300, "the relief field is unexpectedly empty");
    return sum / count;
  };
  const flatZ = centreOfMass(flat);
  const nearZ = centreOfMass(near);
  assert.ok(nearZ > flatZ + 1, `relief did not shift the volume (${flatZ.toFixed(2)} → ${nearZ.toFixed(2)})`);
});

test("face tiles pack each material's slot instead of wasting the tile on squares", () => {
  // Two quads on the +Y face, each with its own surface code, each half the face wide and a fifth
  // deep. The old fixed grid gave every material a 128 px square inside a 256 px half-tile, using
  // half the tile at best; packing lets both slots keep their shape.
  const positions = [];
  const indices = [];
  const materials = [];
  const addQuad = (x0, x1, z0, z1, code) => {
    const base = positions.length / 3;
    positions.push(x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z1);
    materials.push(code, code, code, code);
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };
  addQuad(0, 0.5, 0, 0.2, 1);
  addQuad(0.5, 1, 0, 0.2, 2);
  const atlas = boxAtlas(positions, indices, Uint8Array.from(materials), [0, 0, 0], [1, 1, 0.2]);
  const slots = atlas.slots[2];
  assert.equal(slots.size, 2, "both materials should own a slot on the +Y face");

  const tileW = 1 / BOX_UV.columns;
  const tileH = 1 / BOX_UV.rows;
  const tile = { u0: (2 % BOX_UV.columns) * tileW, u1: (2 % BOX_UV.columns + 1) * tileW, v0: 0, v1: tileH };
  let area = 0;
  const rects = [...slots.values()];
  for (const rect of rects) {
    assert.ok(rect.u0 >= tile.u0 - 1e-9 && rect.u1 <= tile.u1 + 1e-9, "a slot leaves its face tile in u");
    assert.ok(rect.v0 >= tile.v0 - 1e-9 && rect.v1 <= tile.v1 + 1e-9, "a slot leaves its face tile in v");
    area += (rect.u1 - rect.u0) * (rect.v1 - rect.v0);
  }
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const overlapU = Math.min(rects[i].u1, rects[j].u1) - Math.max(rects[i].u0, rects[j].u0);
      const overlapV = Math.min(rects[i].v1, rects[j].v1) - Math.max(rects[i].v0, rects[j].v0);
      assert.ok(overlapU <= 1e-9 || overlapV <= 1e-9, "two material slots overlap");
    }
  }
  const tileArea = (tile.u1 - tile.u0) * (tile.v1 - tile.v0);
  assert.ok(area / tileArea > 0.5, `slots only use ${(area / tileArea).toFixed(2)} of the tile`);

  // The UV writer and the bake share this rect, so a bounds corner must land on the slot corner.
  const rect = rects[0];
  const uv = boxSlotUv(0.25, 0, 0.1, 2, rect, atlas.centre, atlas.extent);
  assert.ok(uv[0] >= rect.u0 - 1e-9 && uv[0] <= rect.u1 + 1e-9, "the projected point is outside its slot in u");
  assert.ok(uv[1] >= rect.v0 - 1e-9 && uv[1] <= rect.v1 + 1e-9, "the projected point is outside its slot in v");
});
