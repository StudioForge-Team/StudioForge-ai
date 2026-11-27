const test = require("node:test");
const assert = require("node:assert/strict");

const { meshFromField } = require("../dist-electron/surfaceNets");
const { planPromptField, planShapes } = require("../dist-electron/meshMaker");
const { BOX_UV, boxAtlas, boxSlotUv } = require("../dist-electron/meshTexture");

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

test("a fragmented reference is not traced; the planner composition supplies one connected shell", () => {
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
  assert.equal(componentCount(shape.glb), 1, "the trained field split the fragmented reference into floating shells");
  assert.ok(shape.triangles > 1000, "the trained door is unexpectedly empty");
  assert.equal(shape.planGuided, true, "a fragmented painted reference was treated as shape evidence");
  assert.ok(shape.notes.some((note) => /Shape composed from the recognised door plan/.test(note)), `the planner did not take over the fragmented reference: ${shape.notes.join(" | ")}`);
});

test("a recognised prompt with a coherent reference still reports the plan's parts", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const side = 96;
  const mask = new Uint8Array(side * side);
  // A clean, coherent reference: this is what the app paints for a text prompt. The general
  // plan/field agreement guard may still prefer the planner's five-part door, but it must keep
  // the report coherent and never lose the part plan.
  for (let y = 8; y < 88; y += 1) for (let x = 20; x < 76; x += 1) mask[y * side + x] = 1;
  const mask32 = new Uint8Array(32 * 32);
  for (let y = 2; y < 30; y += 1) for (let x = 6; x < 26; x += 1) mask32[y * 32 + x] = 1;
  const imageInput = new Float32Array(3 * 32 * 32);
  for (let channel = 0; channel < 3; channel += 1) imageInput.set(mask32, channel * 32 * 32);
  const shape = generateOwnModel(
    "door", "Balanced", "smooth", mask32, null, undefined, undefined, imageInput,
    null, 123, false, mask, side, true, true,
  );
  assert.equal(shape.parts, 5, "the prompt plan lost its part report while supplying materials");
  assert.ok(shape.triangles > 1000, "the trained door is unexpectedly empty");
  assert.equal(shape.planGuided, true, "the trained slab was allowed to overrule the planned door");
  assert.ok(shape.notes.some((note) => /Shape composed from the recognised door plan/.test(note)), `the plan did not report its composition: ${shape.notes.join(" | ")}`);
  assert.equal(shape.planReason, "planner", "a coherent reference should still be reported as planned composition, not a disagreement");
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

test("a text-only hard-surface prompt uses the planner's clean composition", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const door = generateOwnModel("a wooden door", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  assert.equal(door.planGuided, true, "the trained field was allowed to keep its ragged door slab");
  assert.equal(door.family, "panel");
  assert.equal(door.parts, 5);
  assert.ok(door.size.y > door.size.x * 1.1 && door.size.y > door.size.z * 1.1, "the planned door is not upright");
  const topology = meshTopology(door.glb);
  assert.equal(topology.boundary, 0, "the planned door has holes");
  assert.equal(topology.nonManifoldEdges, 0, "the planned door has non-manifold edges");

  // Creatures keep the learned field; the hard-surface recipes must not swallow them.
  const dragon = generateOwnModel("a red dragon", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined, null, 20260101, false);
  assert.ok(!dragon.planGuided, "a creature was replaced by the hard-surface planner");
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

test("a window frame keeps its compound subject and a disagreeing reference cannot turn it into a blob", () => {
  const plan = planShapes("window frame", "Balanced", { generic: true, variationSeed: 20260101 });
  assert.ok(plan, "window frame has no plan");
  assert.equal(plan.subject, "Window frame", "the modifier was dropped from the subject");
  assert.equal(plan.family, "frame");
  assert.equal(plan.recognised, true, "window frame fell through to the generic object plan");
  assert.equal(plan.shapes.length, 4, `window frame planned ${plan.shapes.length} parts instead of four rails`);
  assert.deepEqual(plan.shapes.map((shape) => shape.name), ["StileL", "StileR", "RailTop", "RailBottom"]);
  assert.ok(plan.shapes.every((shape) => shape.surface === "wood"), "the frame rails are not one timber finish");

  // The painter interpreted this prompt as an arched stone window. The planner knows the user asked
  // for a frame, so the general reference/plan disagreement guard must choose the frame.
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
  assert.equal(made.planGuided, true, "the disagreeing arch reference was allowed to define the shape");
  assert.equal(made.subject, "Window frame");
  assert.equal(made.family, "frame");
  assert.equal(made.parts, 4);
  assert.equal(made.planReason, "reference", "the arch reference should have triggered the painted-reference guard");
  assert.ok(made.notes.some((note) => /Shape composed from the recognised window frame plan/.test(note)), made.notes.join("\n"));

  const { positions } = readGeometry(made.glb);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of positions) for (let axis = 0; axis < 3; axis += 1) {
    min[axis] = Math.min(min[axis], point[axis]);
    max[axis] = Math.max(max[axis], point[axis]);
  }
  const size = max.map((value, axis) => value - min[axis]);
  assert.ok(size[1] > size[2] * 5, `the frame is not thin in Z: ${size.join(" × ")}`);
  assert.ok(size[0] > size[2] * 5, `the frame has no broad face: ${size.join(" × ")}`);
  assert.ok(size[1] > size[0] * 1.1, `the frame is not taller than wide: ${size.join(" × ")}`);
  assert.ok(size[2] < 0.15, `the frame is too deep for a window frame: ${size.join(" × ")}`);

  const centreX = (min[0] + max[0]) / 2;
  const centreY = (min[1] + max[1]) / 2;
  const midHeight = positions.filter(([, y]) => Math.abs(y - centreY) < size[1] * 0.06);
  const left = midHeight.filter(([x]) => x < centreX - size[0] * 0.25);
  const right = midHeight.filter(([x]) => x > centreX + size[0] * 0.25);
  const middle = midHeight.filter(([x]) => Math.abs(x - centreX) < size[0] * 0.25);
  assert.ok(left.length > 0 && right.length > 0, "the frame has no side rails");
  assert.equal(middle.length, 0, "geometry crosses the empty window opening");
  const leftInner = Math.max(...left.map(([x]) => x));
  const rightInner = Math.min(...right.map(([x]) => x));
  const openingWidth = rightInner - leftInner;
  assert.ok(openingWidth > size[0] * 0.5, `the central opening is not wide enough: ${openingWidth.toFixed(3)}`);
  const railWidth = Math.max(...left.map(([x]) => x)) - Math.min(...left.map(([x]) => x));
  assert.ok(railWidth > 0.02 && railWidth < size[0] * 0.2, `the side rail is not thin: ${railWidth.toFixed(3)}`);

  const midWidth = positions.filter(([x]) => Math.abs(x - centreX) < size[0] * 0.06);
  const top = midWidth.filter(([, y]) => y > max[1] - size[1] * 0.2);
  const bottom = midWidth.filter(([, y]) => y < min[1] + size[1] * 0.2);
  const verticalGap = midWidth.filter(([, y]) => y > min[1] + size[1] * 0.2 && y < max[1] - size[1] * 0.2);
  assert.ok(top.length > 0 && bottom.length > 0, "the frame has no top/bottom rails");
  assert.equal(verticalGap.length, 0, "geometry crosses the vertical opening");

  const colours = readVertexColours(made.glb);
  assert.equal(colours.length, positions.length, "not every vertex received a colour");
  const mean = [0, 1, 2].map((channel) => colours.reduce((sum, colour) => sum + colour[channel], 0) / colours.length);
  const spread = [0, 1, 2].map((channel) => Math.sqrt(colours.reduce((sum, colour) => sum + (colour[channel] - mean[channel]) ** 2, 0) / colours.length));
  assert.ok(Math.max(...mean) - Math.min(...mean) > 0.05, `the frame colour is grey/noise: ${mean.join(", ")}`);
  assert.ok(Math.max(...spread) < 0.08, `the frame colour is speckled: ${spread.join(", ")}`);
});

test("every furniture word has its own recipe instead of the crate or chair", () => {
  const plan = (prompt) => planShapes(prompt, "Balanced", { generic: true, variationSeed: 20260101 });
  const cases = [
    ["a wooden cabinet", /^(Body|DoorL|DoorR|Top)$/],
    ["a wooden dresser", /^(Body|Drawer1|Handle1)$/],
    ["a wooden shelf", /^(SideL|SideR|Back)$/],
    ["a wooden bench", /^(Seat|Stretcher)$/],
    ["a wooden bed", /^(Frame|Mattress|Headboard)$/],
    ["a wooden sofa", /^(Base|Back|CushionL)$/],
    ["a wooden throne", /^(Seat|Crest|SeatTrim)$/],
    ["a wooden fence", /^(PostL|Rail20)$/],
    ["a wooden sign", /^(Post|Board|LineA)$/],
    ["a wooden barrel", /^(Body|Hoop1)$/],
    ["a wooden crate", /^(Body|Lid)$/],
    ["a wooden chair", /^(Seat|BackPostL)$/],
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

test("the generated-reference plan preference applies to an unrelated subject", () => {
  const { generateOwnModel } = require("../dist-electron/ownVoxelModel");
  const made = generateOwnModel(
    "chair", "Balanced", "smooth", undefined, undefined, undefined, undefined, undefined,
    null, 20260101, false, undefined, undefined, false, true,
  );
  assert.equal(made.planGuided, true, "the chair reference did not route through the planner");
  assert.equal(made.subject, "Chair");
  assert.equal(made.family, "furniture");
  assert.equal(made.parts, 14);
  assert.ok(made.size.y > made.size.x * 1.3, `the planned chair is not upright: ${[made.size.x, made.size.y, made.size.z].join(" × ")}`);
  assert.ok(made.notes.some((note) => /recognised chair plan/.test(note)), made.notes.join("\n"));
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
