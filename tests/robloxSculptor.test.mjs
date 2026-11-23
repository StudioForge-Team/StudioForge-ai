import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRobloxSculpt } from "../dist-electron/robloxSculptor.js";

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
  return { json, bin: bytes.subarray(binHeader + 8, binHeader + 8 + binLength) };
}

test("the planner recognises the subject and its Roblox class", () => {
  const sword = buildRobloxSculpt({ prompt: "a golden sword with a ruby gem", detail: "Balanced" });
  assert.equal(sword.stats.subject, "Golden Sword");
  assert.equal(sword.stats.category, "Weapon");
  assert.equal(sword.stats.insertAs, "tool");
  assert.equal(sword.studio.attachments[0]?.name, "Grip");
  assert.equal(sword.studio.material, "Metal");

  const dragon = buildRobloxSculpt({ prompt: "a red dragon with horns", detail: "Balanced" });
  assert.equal(dragon.stats.category, "Creature");
  assert.equal(dragon.stats.insertAs, "model");
  assert.equal(dragon.studio.attachments.length, 0);
});

test("the surface is shared-vertex quad topology inside Roblox's limit", () => {
  const { studio } = buildRobloxSculpt({ prompt: "a cozy wooden house with a red roof", detail: "Detailed" });
  assert.ok(studio.vertices > 1000);
  assert.ok(studio.quads > 1000);
  assert.equal(studio.faces.length, studio.quads * 4);
  assert.equal(studio.positions.length, studio.vertices * 3);
  assert.equal(studio.cornerColors.length, studio.faces.length * 3);
  assert.equal(studio.triangles, studio.quads * 2);
  assert.ok(studio.triangles <= 20_000);
  assert.ok(studio.triangles > 12_000, "Detailed should use most of the Roblox budget");
  assert.ok(studio.positions.every(Number.isFinite));
  assert.ok(studio.faces.every((index) => index >= 0 && index < studio.vertices));
  assert.ok(studio.cornerColors.every((value) => value >= 0 && value <= 255));
  assert.ok(studio.size.y > 0 && studio.size.x > 0 && studio.size.z > 0);
});

test("the GLB is valid and carries RGBA vertex colours plus Roblox extras", () => {
  const built = buildRobloxSculpt({ prompt: "a red mushroom cottage", detail: "Balanced" });
  const { json } = parseGlb(built.glb);
  assert.equal(json.asset.version, "2.0");
  assert.equal(json.meshes.length, 1);
  assert.equal(json.meshes[0].primitives.length, 1);
  assert.equal(json.materials.length, 1);
  assert.equal(json.accessors[0].count, built.studio.vertices);
  assert.equal(json.accessors[1].count, built.studio.vertices);
  assert.equal(json.accessors[2].componentType, 5121);
  assert.equal(json.accessors[2].type, "VEC4");
  assert.equal(json.accessors[3].count, built.studio.triangles * 3);
  assert.equal(json.extras.StudioForge.insertAs, built.stats.insertAs);
  assert.equal(json.extras.StudioForge.triangles, built.stats.triangles);
  assert.ok(json.extras.StudioForge.studs.y > 0);
});

test("Studio corner colours are the same colours as the GLB", () => {
  const built = buildRobloxSculpt({ prompt: "a red dragon with horns", detail: "Balanced" });
  const { json, bin } = parseGlb(built.glb);
  const accessor = json.accessors[2];
  const view = json.bufferViews[accessor.bufferView];
  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const corners = Math.min(120, built.studio.faces.length);
  assert.ok(corners > 0);
  for (let corner = 0; corner < corners; corner += 1) {
    const vertex = built.studio.faces[corner];
    for (let channel = 0; channel < 3; channel += 1) {
      assert.equal(
        built.studio.cornerColors[corner * 3 + channel],
        bin.readUInt8(start + vertex * 4 + channel),
        `corner ${corner} channel ${channel} must match the GLB vertex colour`,
      );
    }
  }
});

test("the same prompt and detail rebuild byte-identical output", () => {
  const prompt = "a friendly blue robot with glowing eyes";
  const a = buildRobloxSculpt({ prompt, detail: "Balanced" });
  const b = buildRobloxSculpt({ prompt, detail: "Balanced" });
  assert.deepEqual(a.glb, b.glb);
  assert.deepEqual(a.studio.positions, b.studio.positions);
  assert.deepEqual(a.studio.faces, b.studio.faces);
  assert.deepEqual(a.studio.cornerColors, b.studio.cornerColors);
});

test("detail levels trade triangles for surface resolution", () => {
  const counts = ["Game-ready", "Balanced", "Detailed"].map(
    (detail) => buildRobloxSculpt({ prompt: "a tall pine tree", detail }).stats.triangles,
  );
  assert.ok(counts[0] < counts[1] && counts[1] < counts[2], `expected increasing detail, got ${counts.join(", ")}`);
  assert.ok(counts.every((count) => count <= 20_000));
});
