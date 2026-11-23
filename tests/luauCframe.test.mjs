import { test } from "node:test";
import assert from "node:assert/strict";
import { repairLuauCframe } from "../dist-electron/luauCframe.js";
import { normalizeStudioArgs } from "../dist-electron/studioTools.js";

test("wraps Vector3 values assigned to CFrame properties", () => {
  const source = [
    "local part = Instance.new(\"Part\")",
    "part.CFrame = Vector3.new(0, 5, 0)",
    "camera.CFrame = target.Position",
  ].join("\n");
  const repaired = repairLuauCframe(source);
  assert.match(repaired, /local function __studioforge_cframe\(value\)/);
  assert.match(repaired, /part\.CFrame = __studioforge_cframe\(Vector3\.new\(0, 5, 0\)\)/);
  assert.match(repaired, /camera\.CFrame = __studioforge_cframe\(target\.Position\)/);
});

test("wraps values held in variables and pivot arguments", () => {
  const source = [
    "local target = Vector3.new(1, 2, 3)",
    "part.CFrame = target",
    "model:PivotTo(target)",
    "model:SetPrimaryPartCFrame(part.Position)",
    "motor.C0 = target",
    "motor.C1 = target",
    "tool.Grip = target",
    "model.WorldPivot = target",
    "attachment.WorldCFrame = target",
  ].join("\n");
  const repaired = repairLuauCframe(source);
  assert.match(repaired, /part\.CFrame = __studioforge_cframe\(target\)/);
  assert.match(repaired, /model:PivotTo\(__studioforge_cframe\(target\)\)/);
  assert.match(repaired, /model:SetPrimaryPartCFrame\(__studioforge_cframe\(part\.Position\)\)/);
  assert.match(repaired, /motor\.C0 = __studioforge_cframe\(target\)/);
  assert.match(repaired, /motor\.C1 = __studioforge_cframe\(target\)/);
  assert.match(repaired, /tool\.Grip = __studioforge_cframe\(target\)/);
  assert.match(repaired, /model\.WorldPivot = __studioforge_cframe\(target\)/);
  assert.match(repaired, /attachment\.WorldCFrame = __studioforge_cframe\(target\)/);
});

test("keeps genuine CFrame expressions working", () => {
  const source = "part.CFrame = CFrame.new(0, 5, 0) * CFrame.Angles(0, math.pi, 0)";
  const repaired = repairLuauCframe(source);
  assert.match(repaired, /part\.CFrame = __studioforge_cframe\(CFrame\.new\(0, 5, 0\) \* CFrame\.Angles\(0, math\.pi, 0\)\)/);
  assert.match(repaired, /if typeof\(value\) == "CFrame" then return value end/);
});

test("leaves strings and comments untouched and adds no helper when nothing changed", () => {
  const source = [
    "print(\"part.CFrame = Vector3.new(0, 1, 0)\")",
    "-- part.CFrame = Vector3.new(0, 1, 0)",
  ].join("\n");
  assert.equal(repairLuauCframe(source), source);
});

test("is idempotent and normalizes execute_luau code automatically", () => {
  const source = "part.CFrame = Vector3.new(1, 2, 3)";
  const once = repairLuauCframe(source);
  assert.equal(repairLuauCframe(once), once);

  const normalized = normalizeStudioArgs("execute_luau", {
    code: source,
    datamodel_type: "edit",
  });
  assert.equal(normalized.datamodel_type, "Edit");
  assert.match(normalized.code, /part\.CFrame = __studioforge_cframe\(Vector3\.new\(1, 2, 3\)\)/);
});
