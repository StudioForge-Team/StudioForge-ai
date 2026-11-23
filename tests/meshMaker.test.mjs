import assert from "node:assert/strict";
import test from "node:test";
import { asksForHumanoid, makeVoxelModel, planPromptField, planShapes, surfaceCodeOf, withHumanoidIntent } from "../dist-electron/meshMaker.js";
import { readGlbMesh } from "../dist-electron/meshImport.js";

/** Reads the accessor arrays straight from a GLB so colours and normals can be inspected. */
function readGlbArrays(glb) {
  const jsonLength = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
  const bin = glb.subarray(20 + jsonLength + 8);
  const read = (index, components) => {
    const accessor = json.accessors[index];
    const view = json.bufferViews[accessor.bufferView];
    const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const stride = view.byteStride ?? components * 4;
    const out = new Float32Array(accessor.count * components);
    for (let i = 0; i < accessor.count; i += 1) {
      for (let c = 0; c < components; c += 1) out[i * components + c] = bin.readFloatLE(base + i * stride + c * 4);
    }
    return out;
  };
  const primitive = json.meshes[0].primitives[0];
  return {
    json,
    primitive,
    positions: read(primitive.attributes.POSITION, 3),
    normals: read(primitive.attributes.NORMAL, 3),
    colours: read(primitive.attributes.COLOR_0, 3),
  };
}

test("a character holding a weapon is built as the character, not the weapon", () => {
  assert.equal(makeVoxelModel("a person in golden armour with a sword").family, "humanoid");
  assert.equal(makeVoxelModel("a knight with a spear").family, "humanoid");
  assert.equal(makeVoxelModel("a rusted medieval hand axe").family, "weapon");
  assert.equal(makeVoxelModel("a friendly dog").family, "quadruped");
  assert.equal(makeVoxelModel("a brick house with a red roof").family, "building");
  assert.equal(makeVoxelModel("a wooden chair").family, "furniture");
  // An accessory after "with" must not become the subject for an unrecognised head noun.
  const teapot = planPromptField("a copper teapot with a dragon spout");
  assert.equal(teapot?.subject, "Teapot", "a vessel the dictionary knows should plan as one");
  assert.equal(makeVoxelModel("a copper teapot with a dragon spout").family, "vessel");
  // Nothing recognised still builds a deliberate object rather than failing.
  assert.equal(makeVoxelModel("a mysterious glorp").family, "object");
});

test("subjects with a body plan of their own keep their proportions", () => {
  // A bee was built as a four-legged dog, a well as a boulder and a car as a cube. Each is a
  // different plan, and the proportions are what make the result recognisable.
  const bee = makeVoxelModel("a plush bumblebee", "Detailed");
  assert.equal(bee.family, "insect");
  assert.ok(bee.size.y < bee.size.z * 0.8, `a bee is longer than it is tall: ${JSON.stringify(bee.size)}`);
  const well = makeVoxelModel("a stone well with a wooden roof", "Detailed");
  assert.equal(well.family, "building");
  assert.equal(well.subject, "Well");
  assert.ok(well.size.y > 0.85, `a well stands up: ${JSON.stringify(well.size)}`);
  const car = makeVoxelModel("a glossy grey sports car", "Detailed");
  assert.equal(car.family, "vehicle");
  assert.ok(car.size.y < car.size.z * 0.55, `a car is low and long: ${JSON.stringify(car.size)}`);
  assert.ok(car.size.x < car.size.z, `a car is longer than it is wide: ${JSON.stringify(car.size)}`);
});

test("asking for a humanoid overrides any subject family", () => {
  assert.equal(asksForHumanoid("a golden sword as a humanoid"), true);
  assert.equal(asksForHumanoid("turn a cozy cottage into a humanoid"), true);
  assert.equal(asksForHumanoid("a red dragon, human-shaped"), true);
  assert.equal(asksForHumanoid("a golden sword"), false);
  assert.equal(withHumanoidIntent("a humanoid toaster"), "a humanoid toaster");
  for (const prompt of [
    "a golden sword as a humanoid",
    "turn a cozy cottage into a humanoid",
    "a humanoid toaster",
    "a red dragon, human-shaped",
  ]) {
    assert.equal(makeVoxelModel(prompt).family, "humanoid", prompt);
  }
  assert.equal(makeVoxelModel("a golden sword").family, "weapon");
});

test("a prompt plan is a soft distance field at the extraction resolution", () => {
  const plan = planPromptField("a bronze knight bust", "Balanced", 48);
  assert.ok(plan, "the knight bust produced no plan");
  assert.equal(plan.size, 48);
  let soft = 0;
  for (const value of plan.values) if (value > 0.12 && value < 0.88) soft += 1;
  // A binary occupancy grid has no cells in this band; the signed-distance plan has a
  // continuous shell that surface nets can cut cleanly at any angle.
  assert.ok(soft > 100, `the plan only had ${soft} soft cells`);
});

test("a humanoid request gives the trained field a full-body plan", () => {
  const plan = planPromptField("a golden sword as a humanoid", "Balanced", 24);
  assert.ok(plan, "the humanoid request produced no plan");
  assert.equal(plan.family, "humanoid");
  assert.equal(plan.subject, "Sword");
  assert.ok(plan.parts >= 30, `the humanoid plan only had ${plan.parts} parts`);
  const model = makeVoxelModel("a golden sword as a humanoid", "Balanced");
  assert.equal(model.family, "humanoid");
  assert.equal(model.subject, "Sword");
  assert.ok(model.size.y > model.size.x, `expected a standing figure, got ${JSON.stringify(model.size)}`);
});

test("the paint covers the back and the front, not just a projection", () => {
  const model = makeVoxelModel("a red dragon with wings and horns", "Balanced");
  const { normals, colours } = readGlbArrays(model.glb);
  const front = new Set();
  const back = new Set();
  for (let vertex = 0; vertex < normals.length / 3; vertex += 1) {
    const key = [0, 1, 2].map((c) => Math.round(colours[vertex * 3 + c] * 255)).join(",");
    if (normals[vertex * 3 + 2] > 0.9) front.add(key);
    if (normals[vertex * 3 + 2] < -0.9) back.add(key);
  }
  // Both sides carry several tones, so the model is genuinely painted all the way around.
  assert.ok(front.size >= 3, `front had ${front.size} colours`);
  assert.ok(back.size >= 3, `back had ${back.size} colours`);
});

test("the model is three-dimensional, closed and inside Roblox's budget", async () => {
  for (const prompt of ["a blue sports car", "a giant mushroom", "a tree", "a person with a sword"]) {
    const model = makeVoxelModel(prompt, "Detailed");
    assert.ok(model.size.x > 0.05 && model.size.y > 0.05 && model.size.z > 0.05, `${prompt} was flat`);
    assert.ok(model.triangles <= 19_000, `${prompt} produced ${model.triangles} triangles`);
    const { json, primitive, positions } = readGlbArrays(model.glb);
    for (let at = 0; at < positions.length; at += 1) assert.ok(Number.isFinite(positions[at]), `${prompt} had a broken vertex`);
    assert.equal(json.accessors[primitive.indices].count / 3, model.triangles);
    assert.ok(model.vertices >= 4 && model.vertices % 4 === 0, "each block face owns four vertices");
    const mesh = await readGlbMesh(model.glb, { maxStuds: 8 });
    assert.equal(mesh.colourSource, "vertex");
    assert.ok(mesh.palette.length > 3);
  }
});

test("small props are recognised instead of falling back to a crate", () => {
  assert.equal(makeVoxelModel("a burning torch").subject, "Torch");
  assert.equal(makeVoxelModel("a blue potion bottle").subject, "Potion");
  assert.equal(makeVoxelModel("a round shield").subject, "Shield");
});

test("coplanar faces are merged without collapsing a quad", () => {
  const model = makeVoxelModel("a wooden treasure chest", "Detailed");
  // Per-voxel faces would be in the thousands; merging keeps a box-like prop small.
  assert.ok(model.quads < 400, `chest used ${model.quads} quads`);
  const { positions, normals } = readGlbArrays(model.glb);
  for (let v = 0; v < positions.length; v += 12) {
    const at = (i) => [positions[v + i * 3], positions[v + i * 3 + 1], positions[v + i * 3 + 2]];
    const a = at(0), b = at(1), c = at(2);
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    assert.ok(Math.hypot(cross[0], cross[1], cross[2]) > 1e-6, "a merged face collapsed to a line");
    assert.equal(Math.abs(normals[v]) + Math.abs(normals[v + 1]) + Math.abs(normals[v + 2]), 1);
  }
});

test("the same prompt always rebuilds the same model", () => {
  const first = makeVoxelModel("a mossy stone boulder", "Balanced");
  const second = makeVoxelModel("a mossy stone boulder", "Balanced");
  assert.equal(Buffer.compare(first.glb, second.glb), 0);
  assert.equal(first.family, "rock");
});

test("detail level changes the block count and empty prompts are refused", () => {
  const coarse = makeVoxelModel("a dog", "Game-ready");
  const fine = makeVoxelModel("a dog", "Detailed");
  assert.ok(fine.resolution > coarse.resolution);
  assert.ok(fine.triangles > coarse.triangles);
  assert.throws(() => makeVoxelModel("   "), /Describe/);
});

test("a compound subject carries one material per part, not one for the model", () => {
  const well = planPromptField("a stone well with a wooden roof", "Balanced", 56, { generic: false });
  assert.ok(well.materials, "a recognised subject should record per-part surface codes");
  const counts = new Map();
  for (const code of well.materials) counts.set(code, (counts.get(code) ?? 0) + 1);
  const stone = counts.get(surfaceCodeOf("stone")) ?? 0;
  const wood = counts.get(surfaceCodeOf("wood")) ?? 0;
  assert.ok(stone > 0, "the ring and posts should carry stone");
  assert.ok(wood > 0, "the roof should carry wood");
  assert.ok(stone > wood, "a stone well is mostly stone");
  // The surface codes still identify the parts, but no prompt word selects a stock material
  // family; the texture bake invents one from the build seed.
  const varied = planPromptField("a stone well with a wooden roof", "Balanced", 56, { generic: false, variationSeed: 77 });
  const same = planPromptField("a stone well with a wooden roof", "Balanced", 56, { generic: false, variationSeed: 77 });
  const other = planPromptField("a stone well with a wooden roof", "Balanced", 56, { generic: false, variationSeed: 78 });
  assert.deepEqual(Array.from(varied.values), Array.from(same.values), "one seed must reproduce one model");
  assert.notDeepEqual(Array.from(varied.values), Array.from(other.values), "a new seed must produce a new model");
});

test("the same split covers other multi-material subjects", () => {
  const cottage = planPromptField("a thatched cottage", "Balanced", 56, { generic: false });
  const cottageCodes = new Set(cottage.materials);
  assert.ok(cottageCodes.has(surfaceCodeOf("stone")), "a cottage has stone walls");
  assert.ok(cottageCodes.has(surfaceCodeOf("roof")), "its roof is its own part");
  const knight = planPromptField("a knight in plate armour", "Balanced", 56, { generic: false });
  const knightCodes = new Set(knight.materials);
  assert.ok(knightCodes.has(surfaceCodeOf("metal")), "the plate is metal");
  assert.ok(knightCodes.has(surfaceCodeOf("cloth")), "the tabard and cape are cloth, not metal");
});

test("a boat is built from a hull, a deck and a mast, not a car chassis", () => {
  const boat = planShapes("a sailing boat", "Balanced", { generic: true });
  assert.equal(boat.family, "boat");
  const names = boat.shapes.map((part) => part.name);
  for (const part of ["Hull", "Bow", "Stern", "Deck", "Mast", "Sail"]) {
    assert.ok(names.includes(part), `expected a ${part}, got ${names.join(",")}`);
  }
  assert.ok(!names.includes("Chassis") && !names.includes("WheelLBack"), "a boat must not be built from the car recipe");
  const surfaces = new Set(boat.shapes.map((part) => part.surface));
  assert.ok(surfaces.has("cloth"), "the sails are cloth");
  assert.ok(surfaces.has("wood"), "the hull is wood");
  const canoe = planShapes("a wooden canoe", "Balanced", { generic: true });
  assert.ok(canoe.shapes.some((part) => part.name === "Paddle"), "a canoe gets a paddle");
});
