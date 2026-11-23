import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRobloxSculpt } from "../dist-electron/robloxSculptor.js";
import { buildStudioMeshCode } from "../dist-electron/meshStudio.js";

const SWORD = buildRobloxSculpt({ prompt: "a golden sword with a ruby gem", detail: "Balanced" });
const MESH = SWORD.studio;

test("the Studio payload is welded quad topology with a colour per corner", () => {
  assert.ok(MESH.vertices > 500);
  assert.ok(MESH.quads > 0);
  assert.equal(MESH.positions.length, MESH.vertices * 3);
  assert.equal(MESH.faces.length, MESH.quads * 4);
  assert.equal(MESH.cornerColors.length, MESH.faces.length * 3);
  assert.equal(MESH.triangles, MESH.quads * 2);
  assert.ok(MESH.triangles <= 20_000);
  assert.ok(MESH.parts > 0);
  assert.equal(MESH.insertAs, "tool");
  assert.equal(MESH.attachments[0]?.name, "Grip");
});

test("the Studio script creates one EditableMesh MeshPart and never Part primitives", () => {
  const code = buildStudioMeshCode(MESH, "a golden sword with a ruby gem");
  assert.match(code, /AssetService:CreateEditableMesh\(\)/);
  assert.match(code, /CreateDataModelContentAsync/);
  assert.match(code, /CreateMeshPartAsync\(meshContent\)/);
  assert.match(code, /meshPart\.Transparency = 0/);
  assert.match(code, /AddVertex/);
  assert.match(code, /AddFace\(/);
  assert.doesNotMatch(code, /AddFace\(\s*\{/, "AddFace must not use the removed array signature");
  assert.match(code, /vertices\[faces\[f\] \+ 1\]/);
  assert.match(code, /SetFaceColors/);
  assert.match(code, /RemoveUnused/);
  assert.match(code, /meshPart\.UsePartColor/);
  assert.doesNotMatch(code, /Instance\.new\("Part"\)/);
  assert.doesNotMatch(code, /WedgePart/);
  assert.match(code, /welded vertices/);
  assert.ok(code.includes(`${MESH.vertices}, ${MESH.quads}, ${MESH.triangles}`));
});

test("a Tool lands in StarterPack with a Handle and a Grip attachment", () => {
  const code = buildStudioMeshCode(MESH, "a golden sword with a ruby gem");
  assert.match(code, /Instance\.new\("Tool"\)/);
  assert.match(code, /tool\.RequiresHandle = true/);
  assert.match(code, /tool\.Parent = StarterPack/);
  assert.match(code, /meshPart\.Name = insertAs == "model" and "Mesh" or "Handle"/);
  assert.match(code, /data\.name/);
  assert.match(code, /Grip/);
});

test("an Accessory lands with a Handle and a HatAttachment", () => {
  const accessory = {
    ...MESH,
    insertAs: "accessory",
    attachments: [{ name: "HatAttachment", position: [0, MESH.size.y * 0.45, 0] }],
  };
  const code = buildStudioMeshCode(accessory, "a golden crown");
  assert.match(code, /Instance\.new\("Accessory"\)/);
  assert.match(code, /AccessoryType = Enum\.AccessoryType\.Hat/);
  assert.match(code, /HatAttachment/);
  assert.match(code, /meshPart\.Massless = true/);
  assert.match(code, /accessory\.Parent = folder/);
});

test("a Model is anchored and gets precise collision", () => {
  const model = { ...MESH, insertAs: "model", attachments: [] };
  const code = buildStudioMeshCode(model, "a stone golem");
  assert.match(code, /Instance\.new\("Model"\)/);
  assert.match(code, /meshPart\.Anchored = true/);
  assert.match(code, /PreciseConvexDecomposition/);
  assert.match(code, /model\.PrimaryPart = meshPart/);
  assert.match(code, /Workspace\.GeneratedMeshes/);
});

test("the prompt is escaped, not interpolated as Luau", () => {
  const prompt = 'a "quoted" prompt\non two lines';
  const code = buildStudioMeshCode(MESH, prompt);
  assert.ok(code.includes('a \\"quoted\\" prompt\\non two lines'));
  assert.doesNotMatch(code, /SetAttribute\("Prompt", "a "quoted" prompt/);
});

test("invalid topology is rejected before Studio is touched", () => {
  assert.throws(() => buildStudioMeshCode({ ...MESH, faces: MESH.faces.slice(1) }, "broken"), /four vertex indices/);
  assert.throws(() => buildStudioMeshCode({ ...MESH, cornerColors: [] }, "broken"), /RGB colour/);
});
