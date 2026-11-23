import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRobloxSculpt } from "../dist-electron/robloxSculptor.js";
import { RIG_KINDS, buildRobloxRig, buildStudioRigCode, rigCompatibility } from "../dist-electron/meshRig.js";

const KNIGHT = buildRobloxSculpt({ prompt: "a brave knight in steel armor", detail: "Balanced" });
const DRAGON = buildRobloxSculpt({ prompt: "a red dragon with horns and wings", detail: "Balanced" });

test("a humanoid sculpt becomes six poseable MeshParts without losing triangles", () => {
  const rig = buildRobloxRig(KNIGHT.studio, "humanoid");
  assert.equal(rig.kind, "humanoid");
  assert.equal(rig.controller, "Humanoid");
  assert.equal(rig.root, "HumanoidRootPart");
  assert.deepEqual(rig.parts.map((part) => part.name).sort(), [
    "Head",
    "Left Arm",
    "Left Leg",
    "Right Arm",
    "Right Leg",
    "Torso",
  ]);
  assert.equal(rig.joints.length, 6);
  assert.equal(rig.joints[0].name, "RootJoint");
  assert.equal(rig.joints[0].part0, "HumanoidRootPart");
  assert.equal(rig.joints[0].part1, "Torso");
  assert.ok(rig.joints.some((joint) => joint.name === "Left Shoulder"));
  assert.ok(rig.joints.some((joint) => joint.name === "Right Hip"));

  assert.equal(rig.triangles, KNIGHT.studio.triangles);
  assert.ok(Array.isArray(KNIGHT.studio.partMaterials) && KNIGHT.studio.partMaterials.length > 0);
  assert.equal(KNIGHT.studio.vertexParts?.length, KNIGHT.studio.vertices);
  assert.equal(rig.parts.reduce((sum, part) => sum + part.triangles, 0), rig.triangles);
  for (const part of rig.parts) assert.ok(part.material && typeof part.material === "string", part.name);
  assert.equal(rig.parts.reduce((sum, part) => sum + part.cornerColors.length, 0), KNIGHT.studio.cornerColors.length);
  for (const part of rig.parts) {
    assert.equal(part.positions.length, part.vertices * 3, part.name);
    assert.equal(part.faces.length, part.triangles * 2, part.name);
    assert.equal(part.cornerColors.length, part.faces.length * 3, part.name);
    assert.ok(part.vertices > 0 && part.triangles > 0, part.name);
    assert.ok(part.size.x > 0 && part.size.y > 0 && part.size.z > 0, part.name);
    assert.ok(part.pivot.every(Number.isFinite), part.name);
    assert.ok(part.center.every(Number.isFinite), part.name);
  }
  for (const joint of rig.joints) {
    assert.ok(joint.c0.every(Number.isFinite), joint.name);
    assert.ok(joint.c1.every(Number.isFinite), joint.name);
  }
  assert.ok(
    rig.parts.some((part) => Math.hypot(...part.center) > 0.01),
    "at least one part is offset from its joint, so the C1 correction is exercised",
  );
});

test("a creature becomes an AnimationController rig with four legs and a real root", () => {
  const rig = buildRobloxRig(DRAGON.studio, "quadruped");
  assert.equal(rig.kind, "quadruped");
  assert.equal(rig.controller, "AnimationController");
  assert.equal(rig.root, "Root");
  const names = rig.parts.map((part) => part.name);
  assert.ok(names.includes("Body"));
  assert.ok(names.includes("Head"));
  for (const leg of ["Front Left Leg", "Front Right Leg", "Back Left Leg", "Back Right Leg"]) {
    assert.ok(names.includes(leg), leg);
  }
  assert.ok(rig.joints.length >= 6);
  assert.equal(rig.joints[0].part0, "Root");
  assert.equal(rig.joints[0].part1, "Body");
  assert.equal(rig.parts.reduce((sum, part) => sum + part.triangles, 0), DRAGON.studio.triangles);
  assert.ok(RIG_KINDS.includes(rig.kind));
});

test("the Studio script turns the rig into MeshParts joined by Motor6Ds", () => {
  const rig = buildRobloxRig(KNIGHT.studio, "humanoid");
  const code = buildStudioRigCode(rig, "a brave knight in steel armor");
  assert.match(code, /AssetService:CreateEditableMesh\(\)/);
  assert.match(code, /CreateDataModelContentAsync/);
  assert.match(code, /AssetService:CreateMeshPartAsync\(meshContent\)/);
  assert.match(code, /meshPart\.Transparency = 0/);
  assert.match(code, /AddFace\(/);
  assert.doesNotMatch(code, /AddFace\(\s*\{/, "AddFace must not use the removed array signature");
  assert.match(code, /SetFaceColors/);
  assert.match(code, /material = Enum\.Material\./);
  assert.match(code, /meshPart\.Material = data\.material/);
  assert.match(code, /PointLight/);
  assert.match(code, /StudioForgePreview/);
  assert.match(code, /RunContext = Enum\.RunContext\.Client/);
  assert.match(code, /RenderStepped:Connect/);
  assert.match(code, /AnimationPreview/);
  assert.match(code, /Instance\.new\("Motor6D"\)/);
  assert.match(code, /motor\.Part0 = part0/);
  assert.match(code, /motor\.Part1 = part1/);
  assert.match(code, /motor\.C0 = CFrame\.new\(data\.c0\)/);
  assert.match(code, /motor\.C1 = CFrame\.new\(data\.c1\)/);
  assert.match(code, /center = Vector3\.new/);
  assert.match(code, /meshPart\.CFrame = CFrame\.new\(data\.pivot \+ data\.center\)/);
  assert.match(code, /local useHumanoid = true/);
  assert.match(code, /Instance\.new\("Humanoid"\)/);
  assert.match(code, /RootJoint/);
  assert.match(code, /Workspace\.GeneratedRigs/);
  assert.match(code, /model:PivotTo\(CFrame\.new/);
  assert.match(code, /root\.Anchored = true/);
  assert.doesNotMatch(code, /WedgePart/);
  assert.ok(code.includes(`"Joints", ${rig.joints.length}`));
  assert.ok(code.includes(`"Parts", ${rig.parts.length}`));
});

test("the rig kind selects the matching animation controller", () => {
  const rig = buildRobloxRig(DRAGON.studio, "quadruped");
  const code = buildStudioRigCode(rig, "a red dragon");
  assert.match(code, /local useHumanoid = false/);
  assert.match(code, /Instance\.new\("AnimationController"\)/);
  assert.match(code, /Instance\.new\("Animator"\)/);
});

test("the prompt is escaped in the generated Luau", () => {
  const rig = buildRobloxRig(KNIGHT.studio, "humanoid");
  const code = buildStudioRigCode(rig, 'a "quoted" knight\nwith \\ backslash');
  assert.ok(code.includes('a \\"quoted\\" knight\\nwith \\\\ backslash'));
  assert.doesNotMatch(code, /SetAttribute\("Prompt", "a "quoted" knight/);
});

test("a training dummy or mannequin is a humanoid subject, not a prop", () => {
  const dummy = buildRobloxSculpt({
    prompt: "A whole stylized horror training-dummy mannequin, low-poly game-ready: pale cracked porcelain-like skin, dark dried blood splatter",
    detail: "Balanced",
  });
  assert.equal(dummy.studio.category, "Character");
  assert.equal(dummy.studio.insertAs, "model");
  assert.equal(rigCompatibility("humanoid", dummy.studio.category, dummy.studio.insertAs, dummy.plan.labels), null);
});

test("compatibility rejects props and two-legged creatures instead of guessing at legs", () => {
  assert.equal(
    rigCompatibility("quadruped", "Creature", "model", ["Body", "FrontLeg", "BackLeg", "FrontLeg R", "BackLeg R"]),
    null,
  );
  assert.equal(rigCompatibility("humanoid", "Character", "model", []), null);
  assert.match(rigCompatibility("quadruped", "Creature", "model", ["Body", "Leg", "Leg R", "Wing"]), /four separate front\/back leg/);
  assert.match(rigCompatibility("quadruped", "Character", "model", []), /needs Creature geometry/);
  assert.match(rigCompatibility("humanoid", "Creature", "model", []), /needs Character or Robot/);
  assert.match(rigCompatibility("humanoid", "Weapon", "tool", []), /not a whole model/);
});

test("bad topology and broken joints are rejected before Studio is touched", () => {
  assert.throws(
    () => buildRobloxRig({ ...KNIGHT.studio, faces: KNIGHT.studio.faces.slice(1) }, "humanoid"),
    /four vertex indices/,
  );
  assert.throws(
    () => buildRobloxRig({ ...KNIGHT.studio, cornerColors: [] }, "humanoid"),
    /RGB colour/,
  );
  assert.throws(
    () => buildRobloxRig({ ...KNIGHT.studio, triangles: 20_001 }, "humanoid"),
    /20,000/,
  );
  const rig = buildRobloxRig(KNIGHT.studio, "humanoid");
  assert.throws(
    () => buildStudioRigCode({ ...rig, joints: [{ ...rig.joints[1], part1: "Missing" }] }, "broken"),
    /does not exist/,
  );
  assert.throws(
    () => buildStudioRigCode({ ...rig, triangles: 20_001 }, "broken"),
    /20,000/,
  );
});
