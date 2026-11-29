const test = require("node:test");
const assert = require("node:assert/strict");

const { buildMeshImportCode } = require("../dist-electron/meshImport");

const mesh = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  faces: [0, 1, 2],
  cornerPalette: [0, 0, 0],
  palette: [[255, 0, 0]],
  size: { x: 2, y: 3, z: 4 },
  triangles: 1,
  vertices: 3,
  colourSource: "vertex",
  warnings: [],
};

test("a chosen placement uses the model's base point and yaw", () => {
  const code = buildMeshImportCode(mesh, {
    name: "Crate",
    placement: { position: [10, 0.5, -2], rotation: 90 },
  });
  assert.match(code, /local requestedPosition = Vector3\.new\(10, 0\.5, -2\)/, "the chosen base point was not sent");
  assert.match(code, /local requestedYaw = math\.rad\(90\)/, "the chosen yaw was not sent");
  assert.match(
    code,
    /targetCFrame = CFrame\.new\(requestedPosition \+ Vector3\.new\(0, size\.Y \/ 2 \+ 0\.02, 0\)\) \* CFrame\.Angles\(0, requestedYaw, 0\)/,
    "the model was not placed on its base point",
  );
  assert.match(code, /model:SetAttribute\("Placement", requestedPosition and "Chosen" or "Automatic"\)/);
});

test("without a chosen placement Studio looks for clear ground", () => {
  const code = buildMeshImportCode(mesh, { name: "Crate" });
  assert.match(code, /local requestedPosition = nil/, "an automatic placement still sent a fixed point");
  assert.match(code, /Workspace:GetPartBoundsInBox/, "the automatic placement never tests for occupied space");
  assert.match(code, /Workspace\.CurrentCamera/, "the automatic placement ignores the current view");
  assert.match(code, /local function groundHeight\(x, z\)/, "the automatic placement does not find the ground");
});
