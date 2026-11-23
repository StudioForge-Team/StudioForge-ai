import type { RobloxStudioMesh } from "./robloxSculptor";

/**
 * Turns one welded sculpt into a real segmented Roblox rig.
 *
 * A single arbitrary MeshPart cannot be posed with Motor6D joints: rotating a joint would move
 * the whole mesh. This module splits the exact sculpted quads into anatomical regions, keeps the
 * original vertex colours, and emits a part/joint payload that becomes separate MeshParts joined
 * by Motor6Ds. No geometry is invented and the triangle count does not change.
 */

export const RIG_KINDS = ["humanoid", "quadruped"] as const;
export type RigKind = (typeof RIG_KINDS)[number];

/**
 * The sculptor's own section labels are the most reliable way to distinguish a four-legged body
 * from a bird or a bipedal dinosaur. A category alone would let a two-legged creature through.
 */
export function rigCompatibility(kind: RigKind, category: string, insertAs: string, labels: string[] = []): string | null {
  if (insertAs !== "model") {
    return `The local sculptor read this as a ${insertAs}, not a whole model. Describe a character or creature with a body.`;
  }
  if (kind === "humanoid") {
    if (category !== "Character" && category !== "Robot") {
      return `The local sculptor read this as ${category || "an unknown subject"}, but a humanoid rig needs Character or Robot geometry. Describe a whole character, robot or mech.`;
    }
    return null;
  }
  if (category !== "Creature") {
    return `The local sculptor read this as ${category || "an unknown subject"}, but a quadruped rig needs Creature geometry. Describe a whole four-legged creature.`;
  }
  const legSections = new Set(
    labels
      .map((label) => label.trim().toLowerCase())
      .filter((label) => /^(front|back)leg( r)?$/.test(label)),
  );
  if (legSections.size < 4) {
    return "This creature does not have four separate front/back leg sections, so a quadruped rig would guess at its legs. Describe a four-legged creature, or build it without a rig. Birds and bipedal dinosaurs are not supported by the quadruped rig.";
  }
  return null;
}

export type RigVec3 = [number, number, number];

export type RigPart = {
  name: string;
  /** Rotation pivot in the rig's local space, in studs. */
  pivot: RigVec3;
  /** Mesh geometry relative to pivot. */
  positions: number[];
  /** Bounding-box centre relative to pivot. CreateMeshPartAsync centres the mesh on this point. */
  center: RigVec3;
  /** Four vertex indices per quad. */
  faces: number[];
  /** RGB per face corner, 0..255. */
  cornerColors: number[];
  size: { x: number; y: number; z: number };
  color: [number, number, number];
  /** Dominant Roblox material of this part's source sculpt sections. */
  material: string;
  canCollide: boolean;
  vertices: number;
  triangles: number;
};

export type RigJoint = {
  name: string;
  part0: string;
  part1: string;
  /** Offset from part0's pivot to the joint/pivot of part1. */
  c0: RigVec3;
  /** Offset from the joint to part1's bounding-box centre, so rotation stays on the joint. */
  c1: RigVec3;
};

export type RobloxRig = {
  kind: RigKind;
  root: string;
  controller: "Humanoid" | "AnimationController";
  rootPivot: RigVec3;
  parts: RigPart[];
  joints: RigJoint[];
  size: { x: number; y: number; z: number };
  material: string;
  triangles: number;
  notes: string[];
};

type Bounds = {
  min: RigVec3;
  max: RigVec3;
  center: RigVec3;
  size: RigVec3;
};

const vec = (x: number, y: number, z: number): RigVec3 => [x, y, z];
const sub = (a: RigVec3, b: RigVec3): RigVec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const round = (value: number, places = 3): number => Math.round(value * 10 ** places) / 10 ** places;
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

function bounds(positions: number[]): Bounds {
  const min: RigVec3 = [Infinity, Infinity, Infinity];
  const max: RigVec3 = [-Infinity, -Infinity, -Infinity];
  for (let at = 0; at < positions.length; at += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], positions[at + axis]);
      max[axis] = Math.max(max[axis], positions[at + axis]);
    }
  }
  if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) {
    throw new Error("The mesh has no finite bounds, so it cannot be rigged.");
  }
  return {
    min,
    max,
    center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
    size: [Math.max(0.001, max[0] - min[0]), Math.max(0.001, max[1] - min[1]), Math.max(0.001, max[2] - min[2])],
  };
}

function faceCentroid(mesh: RobloxStudioMesh, face: number): RigVec3 {
  const out: RigVec3 = [0, 0, 0];
  for (let corner = 0; corner < 4; corner += 1) {
    const vertex = mesh.faces[face * 4 + corner];
    out[0] += mesh.positions[vertex * 3];
    out[1] += mesh.positions[vertex * 3 + 1];
    out[2] += mesh.positions[vertex * 3 + 2];
  }
  return [out[0] / 4, out[1] / 4, out[2] / 4];
}

type SegmentDef = {
  name: string;
  pivot: RigVec3;
  canCollide: boolean;
  required: boolean;
};

type RigLayout = {
  segments: SegmentDef[];
  root: string;
  rootPivot: RigVec3;
  controller: "Humanoid" | "AnimationController";
  classify: (point: RigVec3) => string;
  joints: Array<{ name: string; part0: string; part1: string }>;
};

function humanoidLayout(mesh: RobloxStudioMesh): RigLayout {
  const b = bounds(mesh.positions);
  const [w, h] = b.size;
  const centerZ = b.center[2];
  const nx = (x: number) => (x - b.center[0]) / w;
  const ny = (y: number) => (y - b.min[1]) / h;
  const rootPivot = vec(0, round(b.min[1] + h * 0.52), round(centerZ));
  const torso = vec(0, round(b.min[1] + h * 0.60), round(centerZ));
  const head = vec(0, round(b.min[1] + h * 0.80), round(centerZ));
  const leftArm = vec(round(-w * 0.27), round(b.min[1] + h * 0.74), round(centerZ));
  const rightArm = vec(round(w * 0.27), round(b.min[1] + h * 0.74), round(centerZ));
  const leftLeg = vec(round(-w * 0.13), round(b.min[1] + h * 0.50), round(centerZ));
  const rightLeg = vec(round(w * 0.13), round(b.min[1] + h * 0.50), round(centerZ));

  return {
    root: "HumanoidRootPart",
    rootPivot,
    controller: "Humanoid",
    classify: (point) => {
      const x = nx(point[0]);
      const y = ny(point[1]);
      if (y >= 0.78) return "Head";
      if (Math.abs(x) >= 0.24 && y >= 0.38 && y < 0.80) return x < 0 ? "Left Arm" : "Right Arm";
      if (y < 0.52 && Math.abs(x) >= 0.04) return x < 0 ? "Left Leg" : "Right Leg";
      return "Torso";
    },
    segments: [
      { name: "Torso", pivot: torso, canCollide: true, required: true },
      { name: "Head", pivot: head, canCollide: false, required: true },
      { name: "Left Arm", pivot: leftArm, canCollide: false, required: true },
      { name: "Right Arm", pivot: rightArm, canCollide: false, required: true },
      { name: "Left Leg", pivot: leftLeg, canCollide: false, required: true },
      { name: "Right Leg", pivot: rightLeg, canCollide: false, required: true },
    ],
    joints: [
      { name: "RootJoint", part0: "HumanoidRootPart", part1: "Torso" },
      { name: "Neck", part0: "Torso", part1: "Head" },
      { name: "Left Shoulder", part0: "Torso", part1: "Left Arm" },
      { name: "Right Shoulder", part0: "Torso", part1: "Right Arm" },
      { name: "Left Hip", part0: "Torso", part1: "Left Leg" },
      { name: "Right Hip", part0: "Torso", part1: "Right Leg" },
    ],
  };
}

function quadrupedLayout(mesh: RobloxStudioMesh): RigLayout {
  const b = bounds(mesh.positions);
  const [w, h, d] = b.size;
  const nx = (x: number) => (x - b.center[0]) / w;
  const ny = (y: number) => (y - b.min[1]) / h;
  const nz = (z: number) => (z - b.center[2]) / d;
  const rootPivot = vec(0, round(b.min[1] + h * 0.43), round(b.center[2]));
  const body = vec(0, round(b.min[1] + h * 0.52), round(b.center[2]));
  const head = vec(0, round(b.min[1] + h * 0.68), round(b.max[2] - d * 0.12));
  const tail = vec(0, round(b.min[1] + h * 0.48), round(b.min[2] + d * 0.10));
  const frontLeft = vec(round(-w * 0.24), round(b.min[1] + h * 0.40), round(b.center[2] + d * 0.24));
  const frontRight = vec(round(w * 0.24), round(b.min[1] + h * 0.40), round(b.center[2] + d * 0.24));
  const backLeft = vec(round(-w * 0.24), round(b.min[1] + h * 0.40), round(b.center[2] - d * 0.24));
  const backRight = vec(round(w * 0.24), round(b.min[1] + h * 0.40), round(b.center[2] - d * 0.24));

  return {
    root: "Root",
    rootPivot,
    controller: "AnimationController",
    classify: (point) => {
      const x = nx(point[0]);
      const y = ny(point[1]);
      const z = nz(point[2]);
      if (y >= 0.42 && z >= 0.24) return "Head";
      if (y < 0.44) {
        if (z >= 0.02) return x < 0 ? "Front Left Leg" : "Front Right Leg";
        if (z <= -0.02) return x < 0 ? "Back Left Leg" : "Back Right Leg";
      }
      if (z <= -0.24 && y < 0.66) return "Tail";
      return "Body";
    },
    segments: [
      { name: "Body", pivot: body, canCollide: true, required: true },
      { name: "Head", pivot: head, canCollide: false, required: true },
      { name: "Tail", pivot: tail, canCollide: false, required: false },
      { name: "Front Left Leg", pivot: frontLeft, canCollide: false, required: true },
      { name: "Front Right Leg", pivot: frontRight, canCollide: false, required: true },
      { name: "Back Left Leg", pivot: backLeft, canCollide: false, required: true },
      { name: "Back Right Leg", pivot: backRight, canCollide: false, required: true },
    ],
    joints: [
      { name: "RootJoint", part0: "Root", part1: "Body" },
      { name: "Neck", part0: "Body", part1: "Head" },
      { name: "TailJoint", part0: "Body", part1: "Tail" },
      { name: "Front Left Shoulder", part0: "Body", part1: "Front Left Leg" },
      { name: "Front Right Shoulder", part0: "Body", part1: "Front Right Leg" },
      { name: "Back Left Hip", part0: "Body", part1: "Back Left Leg" },
      { name: "Back Right Hip", part0: "Body", part1: "Back Right Leg" },
    ],
  };
}

function buildPart(mesh: RobloxStudioMesh, name: string, pivot: RigVec3, canCollide: boolean, faceIds: number[]): RigPart {
  const indexByVertex = new Map<number, number>();
  const positions: number[] = [];
  const faces: number[] = [];
  const cornerColors: number[] = [];
  let colorCount = 0;
  const colorSums: [number, number, number] = [0, 0, 0];
  const materialVotes = new Map<string, number>();

  for (const face of faceIds) {
    for (let corner = 0; corner < 4; corner += 1) {
      const globalVertex = mesh.faces[face * 4 + corner];
      const sourceSection = mesh.vertexParts?.[globalVertex];
      const sourceMaterial = sourceSection === undefined ? undefined : mesh.partMaterials?.[sourceSection];
      if (sourceMaterial) materialVotes.set(sourceMaterial, (materialVotes.get(sourceMaterial) ?? 0) + 1);
      let localIndex = indexByVertex.get(globalVertex);
      if (localIndex === undefined) {
        localIndex = positions.length / 3;
        indexByVertex.set(globalVertex, localIndex);
        positions.push(
          round(mesh.positions[globalVertex * 3] - pivot[0], 4),
          round(mesh.positions[globalVertex * 3 + 1] - pivot[1], 4),
          round(mesh.positions[globalVertex * 3 + 2] - pivot[2], 4),
        );
      }
      faces.push(localIndex);
      for (let channel = 0; channel < 3; channel += 1) {
        const value = mesh.cornerColors[(face * 4 + corner) * 3 + channel];
        cornerColors.push(value);
        colorSums[channel] += value;
        colorCount += 1;
      }
    }
  }

  if (faces.length === 0) throw new Error(`${name} has no faces to rig.`);
  const local = bounds(positions);
  let material = mesh.material;
  let materialVotesBest = 0;
  for (const [candidate, votes] of materialVotes) {
    if (votes > materialVotesBest) {
      material = candidate;
      materialVotesBest = votes;
    }
  }
  return {
    name,
    pivot,
    positions,
    center: local.center.map((value) => round(value, 4)) as RigVec3,
    faces,
    cornerColors,
    size: { x: round(local.size[0]), y: round(local.size[1]), z: round(local.size[2]) },
    color: [
      Math.round(colorSums[0] / Math.max(1, colorCount)),
      Math.round(colorSums[1] / Math.max(1, colorCount)),
      Math.round(colorSums[2] / Math.max(1, colorCount)),
    ],
    material,
    canCollide,
    vertices: positions.length / 3,
    triangles: faces.length / 2,
  };
}

/**
 * Splits a sculpt into an R6-style humanoid or a quadruped rig.
 * Throws instead of producing an empty or unposable part when the silhouette lacks a region.
 */
export function buildRobloxRig(mesh: RobloxStudioMesh, kind: RigKind): RobloxRig {
  if (!RIG_KINDS.includes(kind)) throw new Error("Choose humanoid or quadruped for the rig type.");
  if (mesh.vertices <= 0 || mesh.quads <= 0) throw new Error("The mesh has no geometry to rig.");
  if (mesh.faces.length !== mesh.quads * 4) throw new Error("The rig payload must contain four vertex indices per quad.");
  if (mesh.positions.length !== mesh.vertices * 3) throw new Error("The rig payload has the wrong number of vertex positions.");
  if (mesh.cornerColors.length !== mesh.faces.length * 3) throw new Error("The rig payload must contain one RGB colour per face corner.");
  if (mesh.triangles > 20_000) throw new Error("This mesh is above Roblox's 20,000 triangle limit.");

  const layout = kind === "humanoid" ? humanoidLayout(mesh) : quadrupedLayout(mesh);
  const buckets = new Map<string, number[]>();
  for (const segment of layout.segments) buckets.set(segment.name, []);
  for (let face = 0; face < mesh.quads; face += 1) {
    const name = layout.classify(faceCentroid(mesh, face));
    const bucket = buckets.get(name);
    if (bucket) bucket.push(face);
  }

  const missing = layout.segments.filter((segment) => segment.required && (buckets.get(segment.name)?.length ?? 0) === 0);
  if (missing.length > 0) {
    throw new Error(
      `This ${kind} silhouette does not have a separable ${missing.map((part) => part.name).join(", ")} region. ` +
      "Use a clearer character or creature prompt with visible limbs, or build it without a rig.",
    );
  }

  const parts = layout.segments
    .filter((segment) => (buckets.get(segment.name)?.length ?? 0) > 0)
    .map((segment) => buildPart(mesh, segment.name, segment.pivot, segment.canCollide, buckets.get(segment.name)!));
  const byName = new Map(parts.map((part) => [part.name, part]));
  const joints: RigJoint[] = layout.joints.flatMap((joint) => {
    const part0 = joint.part0 === layout.root ? null : byName.get(joint.part0);
    const part1 = byName.get(joint.part1);
    if (!part1 || (joint.part0 !== layout.root && !part0)) return [];
    const base = joint.part0 === layout.root ? layout.rootPivot : part0!.pivot;
    return [{
      name: joint.name,
      part0: joint.part0,
      part1: joint.part1,
      c0: sub(part1.pivot, base).map((value) => round(value)) as RigVec3,
      c1: part1.center,
    }];
  });

  const triangles = parts.reduce((sum, part) => sum + part.triangles, 0);
  return {
    kind,
    root: layout.root,
    controller: layout.controller,
    rootPivot: layout.rootPivot,
    parts,
    joints,
    size: mesh.size,
    material: mesh.material,
    triangles,
    notes: [
      `Split from the welded ${mesh.subject} sculpt into ${parts.length} MeshParts.`,
      `Every part keeps the original vertex colours; ${joints.length} Motor6D joints drive the pivot points.`,
      "Each part uses the dominant Roblox material of its source sculpt sections, so armor, cloth and glow details keep their distinct finish.",
      "A client-side StudioForgePreview script gives the rig a procedural idle and walk cycle without needing an uploaded animation asset.",
      kind === "humanoid"
        ? "R6-style Torso, Head, Left/Right Arm and Left/Right Leg names are used so standard Humanoid animation tracks can target the rig."
        : "Body, Head, Tail and four leg parts are joined by Motor6D joints under an AnimationController.",
      "The root is anchored so the rig stays in place; unanchor it to use the rig as a physics-driven character.",
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Studio script                                                      */
/* ------------------------------------------------------------------ */

function luaString(value: string): string {
  return `"${value.replace(/[\\\"\u0000-\u001f\u007f]/g, (character) => {
    if (character === "\\") return "\\\\";
    if (character === '"') return '\\"';
    if (character === "\n") return "\\n";
    if (character === "\r") return "\\r";
    if (character === "\t") return "\\t";
    return `\\${character.charCodeAt(0).toString().padStart(3, "0")}`;
  })}"`;
}

function luaList(values: number[]): string {
  return values.join(", ");
}

function luaVec(values: RigVec3): string {
  return `Vector3.new(${values.map((value) => round(value)).join(", ")})`;
}

function instanceName(subject: string): string {
  const clean = subject.replace(/[^A-Za-z0-9_ ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 36);
  return `StudioForge_Rig_${clean || "Character"}`;
}

const MATERIALS = new Set([
  "SmoothPlastic", "Metal", "WoodPlanks", "Slate", "Glass", "Neon", "Fabric",
  "Grass", "Ice", "Water", "Marble",
]);

/**
 * Emits Luau that creates the segmented MeshParts, wires the Motor6D joints, gives humanoids a
 * Humanoid + Animator and creatures an AnimationController + Animator, then selects the result.
 */
export function buildStudioRigCode(rig: RobloxRig, prompt = "StudioForge rig"): string {
  if (!RIG_KINDS.includes(rig.kind)) throw new Error("The rig payload has an unknown kind.");
  if (rig.parts.length < 2) throw new Error("A rig needs at least two parts.");
  if (rig.joints.length < 1) throw new Error("A rig needs at least one Motor6D joint.");
  if (rig.triangles > 20_000) throw new Error("This rig is above Roblox's 20,000 triangle limit.");
  const names = new Set([rig.root, ...rig.parts.map((part) => part.name)]);
  for (const joint of rig.joints) {
    if (!names.has(joint.part0) || !names.has(joint.part1)) {
      throw new Error(`Joint ${joint.name} points at a part that does not exist.`);
    }
  }
  const material = MATERIALS.has(rig.material) ? rig.material : "SmoothPlastic";
  const name = instanceName(prompt);
  const partData = rig.parts.map((part) => `{
        name = ${luaString(part.name)},
        pivot = ${luaVec(part.pivot)},
        center = ${luaVec(part.center)},
        size = Vector3.new(${round(part.size.x)}, ${round(part.size.y)}, ${round(part.size.z)}),
        color = Color3.fromRGB(${part.color[0]}, ${part.color[1]}, ${part.color[2]}),
        material = Enum.Material.${MATERIALS.has(part.material) ? part.material : material},
        canCollide = ${part.canCollide ? "true" : "false"},
        positions = {${luaList(part.positions)}},
        faces = {${luaList(part.faces)}},
        colors = {${luaList(part.cornerColors)}},
    }`).join(",\n");
  const jointData = rig.joints.map((joint) => `{
        name = ${luaString(joint.name)},
        part0 = ${luaString(joint.part0)},
        part1 = ${luaString(joint.part1)},
        c0 = Vector3.new(${joint.c0.map((value) => round(value)).join(", ")}),
        c1 = Vector3.new(${joint.c1.map((value) => round(value)).join(", ")}),
    }`).join(",\n");
  const useHumanoid = rig.controller === "Humanoid";

  return `-- StudioForge rig: ${rig.kind}. Segmented MeshParts with real Motor6D joints.
-- The template is generated from the same quads and corner colours as the sculpt.
local AssetService = game:GetService("AssetService")
local Workspace = game:GetService("Workspace")
local Selection = game:GetService("Selection")

local folder = Workspace:FindFirstChild("GeneratedRigs")
if folder and not folder:IsA("Folder") then
    error("Workspace.GeneratedRigs exists but is not a Folder; nothing was changed")
end
if not folder then
    folder = Instance.new("Folder")
    folder.Name = "GeneratedRigs"
    folder.Parent = Workspace
end

local partData = {
${partData}
}
local jointData = {
${jointData}
}
local rigKind = ${luaString(rig.kind)}
local rootName = ${luaString(rig.root)}
local prompt = ${luaString(prompt)}
local rootPivot = ${luaVec(rig.rootPivot)}
local rigSize = Vector3.new(${round(rig.size.x)}, ${round(rig.size.y)}, ${round(rig.size.z)})
local useHumanoid = ${useHumanoid ? "true" : "false"}

local model = Instance.new("Model")
model.Name = ${luaString(name)} .. "_" .. tostring(#folder:GetChildren() + 1)
model:SetAttribute("Generator", "StudioForge Rig")
model:SetAttribute("RigKind", rigKind)
model:SetAttribute("Prompt", prompt)
model:SetAttribute("Source", "Local · offline")
model:SetAttribute("Triangles", ${rig.triangles})
model:SetAttribute("Parts", ${rig.parts.length})
model:SetAttribute("Joints", ${rig.joints.length})
model:SetAttribute("Studs", rigSize)
model:SetAttribute("Materials", ${new Set(rig.parts.map((part) => (MATERIALS.has(part.material) ? part.material : material))).size})

-- The root is a real Part, not a MeshPart, so the Humanoid and Motor6Ds have a stable pivot.
local root = Instance.new("Part")
root.Name = rootName
root.Size = Vector3.new(2, 2, 1)
root.Transparency = 1
root.CanCollide = false
root.CanTouch = false
root.CanQuery = false
root.Massless = true
root.Anchored = true
root.CFrame = CFrame.new(rootPivot)
root.Parent = model

local partsByName = { [rootName] = root }
for _, data in ipairs(partData) do
    local okMesh, editable = pcall(function()
        return AssetService:CreateEditableMesh()
    end)
    if not okMesh then
        error("Studio could not start EditableMesh for " .. data.name .. ": " .. tostring(editable) .. ". Enable Allow Mesh / Image APIs in Experience Settings, then try again.")
    end

    local vertices = {}
    local built = 0
    for i = 1, #data.positions, 3 do
        vertices[#vertices + 1] = editable:AddVertex(Vector3.new(data.positions[i], data.positions[i + 1], data.positions[i + 2]))
        built += 1
        if built % 1200 == 0 then task.wait() end
    end

    local coloredFaces = 0
    local colorCursor = 1
    for f = 1, #data.faces, 4 do
        -- EditableMesh:AddFace takes vertex IDs as separate arguments (v0, v1, v2, v3).
        local faceId = editable:AddFace(
            vertices[data.faces[f] + 1],
            vertices[data.faces[f + 1] + 1],
            vertices[data.faces[f + 2] + 1],
            vertices[data.faces[f + 3] + 1]
        )
        local colorIds = table.create(4)
        for k = 0, 3 do
            colorIds[k + 1] = editable:AddColor(Color3.fromRGB(data.colors[colorCursor], data.colors[colorCursor + 1], data.colors[colorCursor + 2]), 1)
            colorCursor += 3
        end
        local colored = pcall(function()
            editable:SetFaceColors(faceId, colorIds)
        end)
        if colored then coloredFaces += 1 end
        if f % 1000 == 0 then task.wait() end
    end
    editable:RemoveUnused()

    -- Bake to static content before releasing the editable source. Destroying a live mesh that
    -- is still the MeshPart's render source can leave the part present but invisible.
    local meshContent = Content.fromObject(editable)
    local baked = false
    local okContent, contentResult, content = pcall(function()
        return AssetService:CreateDataModelContentAsync(Content.fromObject(editable))
    end)
    if okContent and contentResult == Enum.CreateContentResult.Success and content then
        meshContent = content
        baked = true
    end
    local okPart, meshPart = pcall(function()
        return AssetService:CreateMeshPartAsync(meshContent)
    end)
    if not okPart then
        pcall(function() editable:Destroy() end)
        error("Studio could not create the " .. data.name .. " MeshPart: " .. tostring(meshPart))
    end
    if baked then
        pcall(function() editable:Destroy() end)
    end

    meshPart.Name = data.name
    meshPart.Size = data.size
    meshPart.Transparency = 0
    -- CreateMeshPartAsync centres the mesh's bounding box on its origin. Keep the joint at the
    -- anatomical pivot by offsetting the part with C1 instead of pretending the centre is the joint.
    meshPart.CFrame = CFrame.new(data.pivot + data.center)
    meshPart.Color = data.color
    meshPart.Material = data.material
    meshPart.Anchored = false
    meshPart.CanCollide = data.canCollide
    meshPart.CanTouch = true
    meshPart.CanQuery = true
    meshPart.Massless = true
    meshPart.RenderFidelity = Enum.RenderFidelity.Automatic
    meshPart.CollisionFidelity = Enum.CollisionFidelity.Box
    pcall(function() meshPart.UsePartColor = coloredFaces == 0 end)
    pcall(function() meshPart.DoubleSided = true end)
    meshPart.Parent = model
    -- Neon sections carry their own light so a glowing visor, core or rune reads at night.
    if data.material == Enum.Material.Neon then
        local glow = Instance.new("PointLight")
        glow.Color = data.color
        glow.Brightness = 1.2
        glow.Range = math.clamp(data.size.Y * 1.4, 6, 20)
        glow.Shadows = false
        glow.Parent = meshPart
    end
    partsByName[data.name] = meshPart
    task.wait()
end

model.PrimaryPart = root
model.WorldPivot = CFrame.new(rootPivot)

if useHumanoid then
    local humanoid = Instance.new("Humanoid")
    humanoid.Name = "Humanoid"
    humanoid.DisplayDistanceType = Enum.HumanoidDisplayDistanceType.None
    humanoid.WalkSpeed = 0
    humanoid.AutoRotate = false
    humanoid.Parent = model
    local animator = Instance.new("Animator")
    animator.Parent = humanoid
else
    local controller = Instance.new("AnimationController")
    controller.Name = "AnimationController"
    controller.Parent = model
    local animator = Instance.new("Animator")
    animator.Parent = controller
end

for _, data in ipairs(jointData) do
    local part0 = partsByName[data.part0]
    local part1 = partsByName[data.part1]
    if not part0 or not part1 then
        error("Missing rig part for joint " .. data.name)
    end
    local motor = Instance.new("Motor6D")
    motor.Name = data.name
    motor.Part0 = part0
    motor.Part1 = part1
    motor.C0 = CFrame.new(data.c0)
    motor.C1 = CFrame.new(data.c1)
    motor.Parent = part0
end

local previewSource = [==[
local RunService = game:GetService("RunService")
local model = script.Parent
if not model or not model:IsA("Model") then
    return
end

local humanoid = model:FindFirstChildOfClass("Humanoid")
local root = model.PrimaryPart or model:FindFirstChild("HumanoidRootPart") or model:FindFirstChild("Root")
local motors = {}
for _, descendant in ipairs(model:GetDescendants()) do
    if descendant:IsA("Motor6D") then
        motors[descendant.Name] = { motor = descendant, base = descendant.Transform }
    end
end

local function apply(name, pitch, yaw)
    local entry = motors[name]
    if entry then
        entry.motor.Transform = entry.base * CFrame.Angles(pitch or 0, yaw or 0, 0)
    end
end

local phase = 0
local clock = 0
local connection = RunService.RenderStepped:Connect(function(dt)
    if model:GetAttribute("DisablePreviewAnimation") then
        return
    end
    clock += dt
    local moving = 0
    if humanoid and humanoid.Health > 0 then
        local travel = 0
        if root then travel = root.AssemblyLinearVelocity.Magnitude end
        moving = math.clamp(math.max(travel / 14, humanoid.MoveDirection.Magnitude * math.max(humanoid.WalkSpeed, 1) / 16), 0, 1)
    elseif root then
        moving = math.clamp(root.AssemblyLinearVelocity.Magnitude / 14, 0, 1)
    end
    phase += dt * (1.6 + moving * 7.2)
    local idle = math.sin(clock * 1.5)
    local stride = math.sin(phase) * 0.34 * moving
    local sway = math.sin(phase * 0.5) * 0.045
    if ${useHumanoid ? "true" : "false"} then
        apply("Left Shoulder", idle * 0.035 - stride, 0)
        apply("Right Shoulder", idle * 0.035 + stride, 0)
        apply("Left Hip", -idle * 0.02 + stride * 0.8, 0)
        apply("Right Hip", -idle * 0.02 - stride * 0.8, 0)
        apply("Neck", idle * 0.03, math.sin(clock * 0.45) * 0.10)
    else
        apply("Front Left Shoulder", stride * 0.85, 0)
        apply("Front Right Shoulder", -stride * 0.85, 0)
        apply("Back Left Hip", -stride * 0.85, 0)
        apply("Back Right Hip", stride * 0.85, 0)
        apply("Neck", idle * 0.04, sway)
        apply("TailJoint", 0, math.sin(clock * 1.2) * 0.16)
    end
end)

model.AncestryChanged:Connect(function(_, parent)
    if parent == nil and connection then
        connection:Disconnect()
    end
end)
]==]

local preview = Instance.new("Script")
preview.Name = "StudioForgePreview"
local previewReady = pcall(function()
    preview.RunContext = Enum.RunContext.Client
    preview.Source = previewSource
    preview.Parent = model
end)
if not previewReady then
    preview:Destroy()
end
model:SetAttribute("AnimationPreview", previewReady and "Procedural idle/walk" or "Unavailable")

local index = #folder:GetChildren() + 1
model.Parent = folder
model:PivotTo(CFrame.new(index * (rigSize.X + 8), 0, 0))
pcall(function()
    Selection:Set({model})
end)

return string.format(
    "Created %s in Workspace.GeneratedRigs as a %s rig: %d segmented MeshParts with per-part materials, %d Motor6D joints, %d triangles, and a procedural idle/walk preview. The root is anchored; unanchor it to use physics.",
    model.Name, rigKind, ${rig.parts.length}, ${rig.joints.length}, ${rig.triangles}
)
`;
}
