import type { RobloxStudioMesh } from "./robloxSculptor";

/** A Luau string literal; prompts and notes are user text, so nothing is interpolated unescaped. */
function luaString(value: string): string {
  return `"${value.replace(/[\\"\u0000-\u001f\u007f]/g, (character) => {
    if (character === "\\") return "\\\\";
    if (character === '"') return '\\"';
    if (character === "\n") return "\\n";
    if (character === "\r") return "\\r";
    if (character === "\t") return "\\t";
    return `\\${character.charCodeAt(0).toString().padStart(3, "0")}`;
  })}"`;
}

const list = (values: number[]): string => values.join(", ");

/** A name Roblox will accept, independent of the user's punctuation. */
function instanceName(subject: string): string {
  const clean = subject.replace(/[^A-Za-z0-9_ ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 40);
  return `StudioForge_${clean || "Mesh"}`;
}

const MATERIALS = new Set([
  "SmoothPlastic", "Metal", "WoodPlanks", "Slate", "Glass", "Neon", "Fabric",
  "Grass", "Ice", "Water", "Marble",
]);

/**
 * Builds a Roblox-native object from the local sculptor's welded quad mesh:
 *
 *   - EditableMesh receives the shared vertices and four-corner faces
 *   - CreateMeshPartAsync turns it into one real MeshPart with baked face colours
 *   - a Tool (StarterPack + Handle + Grip), Accessory (Handle + HatAttachment) or
 *     anchored Model is wrapped around that single MeshPart
 *
 * No upload, API key, 3D Importer or folder of Parts is involved.
 */
export function buildStudioMeshCode(mesh: RobloxStudioMesh, prompt = mesh.subject): string {
  if (mesh.positions.length !== mesh.vertices * 3) {
    throw new Error("The sculptor payload has the wrong number of vertex positions.");
  }
  if (mesh.faces.length !== mesh.quads * 4) {
    throw new Error("The sculptor payload must contain four vertex indices per quad.");
  }
  if (mesh.cornerColors.length !== mesh.faces.length * 3) {
    throw new Error("The sculptor payload must contain one RGB colour per face corner.");
  }
  if (mesh.triangles > 20_000) {
    throw new Error("This mesh is above Roblox's 20,000 triangle limit.");
  }
  if (mesh.insertAs !== "tool" && mesh.insertAs !== "accessory" && mesh.insertAs !== "model") {
    throw new Error("The sculptor payload has an unknown Roblox class.");
  }

  const material = MATERIALS.has(mesh.material) ? mesh.material : "SmoothPlastic";
  const name = instanceName(mesh.subject);
  const attachments = mesh.attachments
    .map((attachment) => `{name = ${luaString(attachment.name)}, position = Vector3.new(${list(attachment.position)})}`)
    .join(", ");
  const notes = mesh.notes.map((note) => luaString(note)).join(", ");

  return `-- StudioForge Roblox sculptor: one welded EditableMesh becomes one real MeshPart,
-- wrapped as a Roblox ${mesh.insertAs}. Nothing is uploaded and no importer is used.
local AssetService = game:GetService("AssetService")
local Workspace = game:GetService("Workspace")
local StarterPack = game:GetService("StarterPack")
local Selection = game:GetService("Selection")

local folder = Workspace:FindFirstChild("GeneratedMeshes")
if folder and not folder:IsA("Folder") then
    error("Workspace.GeneratedMeshes exists but is not a Folder; nothing was changed")
end
if not folder then
    folder = Instance.new("Folder")
    folder.Name = "GeneratedMeshes"
    folder.Parent = Workspace
end

local positions = {${list(mesh.positions)}}
local faces = {${list(mesh.faces)}}
local colors = {${list(mesh.cornerColors)}}
local attachments = {${attachments}}
local notes = {${notes}}
local insertAs = "${mesh.insertAs}"
local size = Vector3.new(${mesh.size.x}, ${mesh.size.y}, ${mesh.size.z})
local baseColor = Color3.fromRGB(${mesh.color[0]}, ${mesh.color[1]}, ${mesh.color[2]})

local okMesh, editable = pcall(function()
    return AssetService:CreateEditableMesh()
end)
if not okMesh then
    error("Studio could not start EditableMesh: " .. tostring(editable) .. ". Enable Allow Mesh / Image APIs in Experience Settings, then try again.")
end

local vertices = {}
local built = 0
for i = 1, #positions, 3 do
    vertices[#vertices + 1] = editable:AddVertex(Vector3.new(positions[i], positions[i + 1], positions[i + 2]))
    built += 1
    -- Keep Studio responsive on large meshes instead of freezing the main thread.
    if built % 1200 == 0 then task.wait() end
end

local cursor = 1
local colorCursor = 1
local coloredFaces = 0
for f = 1, #faces, 4 do
    -- The sculptor payload is zero-based; Lua tables are one-based.
    -- EditableMesh:AddFace takes vertex IDs as separate arguments (v0, v1, v2, v3).
    local faceId = editable:AddFace(
        vertices[faces[f] + 1],
        vertices[faces[f + 1] + 1],
        vertices[faces[f + 2] + 1],
        vertices[faces[f + 3] + 1]
    )
    local colorIds = table.create(4)
    for k = 0, 3 do
        colorIds[k + 1] = editable:AddColor(Color3.fromRGB(colors[colorCursor], colors[colorCursor + 1], colors[colorCursor + 2]), 1)
        colorCursor += 3
    end
    -- Colours are a finishing pass: a device that rejects them still gets the real mesh.
    local colored = pcall(function()
        editable:SetFaceColors(faceId, colorIds)
    end)
    if colored then coloredFaces += 1 end
    if f % 1000 == 0 then task.wait() end
end
editable:RemoveUnused()

-- Bake the EditableMesh into static content when available. Destroying the live editable source
-- immediately after CreateMeshPartAsync can leave a MeshPart with no renderable mesh on some
-- Studio builds. Only release it after a successful bake; otherwise keep the live link alive.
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
    error("Studio could not create the MeshPart: " .. tostring(meshPart))
end
if baked then
    pcall(function() editable:Destroy() end)
end

local index
if insertAs == "tool" then
    index = #StarterPack:GetChildren() + 1
else
    index = #folder:GetChildren() + 1
end
local targetName = ${luaString(name)} .. "_" .. tostring(index)
meshPart.Name = insertAs == "model" and "Mesh" or "Handle"
meshPart.Size = size
meshPart.Transparency = 0
meshPart.Color = baseColor
meshPart.Material = Enum.Material.${material}
meshPart.RenderFidelity = Enum.RenderFidelity.Automatic
meshPart.CanTouch = true
meshPart.CanQuery = true
-- If every face colour was rejected, fall back to the average part colour.
pcall(function() meshPart.UsePartColor = coloredFaces == 0 end)
pcall(function() meshPart.DoubleSided = true end)
-- Give an emissive prop real light instead of leaving neon with no glow in a dark scene.
if material == "Neon" then
    local glow = Instance.new("PointLight")
    glow.Color = baseColor
    glow.Brightness = 1.2
    glow.Range = math.clamp(size.Y * 1.5, 6, 24)
    glow.Shadows = false
    glow.Parent = meshPart
end

local target
-- A finished prop should land on clear ground near the view, not on top of an earlier model.
-- Tools and accessories keep their local origin because they are parented, not placed in the world.
local function groundHeight(x, z)
    local params = RaycastParams.new()
    params.FilterType = Enum.RaycastFilterType.Exclude
    params.FilterDescendantsInstances = {folder}
    params.IgnoreWater = true
    local hit = Workspace:Raycast(Vector3.new(x, 512, z), Vector3.new(0, -1024, 0), params)
    return hit and hit.Position.Y or 0
end

local function isClear(cframe)
    local params = OverlapParams.new()
    params.FilterType = Enum.RaycastFilterType.Exclude
    params.FilterDescendantsInstances = {folder}
    return #Workspace:GetPartBoundsInBox(cframe, size + Vector3.new(0.6, 0.6, 0.6), params) == 0
end

local function clearWorldCFrame()
    local camera = Workspace.CurrentCamera
    local origin = Vector3.new(0, 0, 0)
    if camera then
        local look = camera.CFrame.LookVector
        origin = Vector3.new(camera.CFrame.Position.X + look.X * 12, 0, camera.CFrame.Position.Z + look.Z * 12)
    end
    local step = math.max(3, math.max(size.X, size.Z) + 2)
    for ring = 0, 10 do
        local count = math.max(1, ring * 6)
        for slot = 0, count - 1 do
            local angle = (slot / count) * math.pi * 2
            local x = origin.X + math.cos(angle) * ring * step
            local z = origin.Z + math.sin(angle) * ring * step
            local candidate = CFrame.new(x, groundHeight(x, z) + size.Y / 2 + 0.02, z)
            if isClear(candidate) then return candidate end
        end
    end
    return CFrame.new(index * (size.X + 4), size.Y / 2, 0)
end

if insertAs == "tool" then
    local tool = Instance.new("Tool")
    tool.Name = targetName
    tool.RequiresHandle = true
    tool.CanBeDropped = true
    tool.ToolTip = ${luaString(prompt)}
    tool.Grip = CFrame.new(0, -size.Y * 0.36, 0)
    meshPart.Anchored = false
    meshPart.CanCollide = false
    meshPart.Massless = false
    meshPart.CollisionFidelity = Enum.CollisionFidelity.Box
    meshPart.CFrame = CFrame.new(0, size.Y / 2, 0)
    meshPart.Parent = tool
    for _, data in ipairs(attachments) do
        local attachment = Instance.new("Attachment")
        attachment.Name = data.name
        attachment.Position = data.position
        attachment.Parent = meshPart
    end
    tool.Parent = StarterPack
    target = tool
elseif insertAs == "accessory" then
    local accessory = Instance.new("Accessory")
    accessory.Name = targetName
    accessory.AccessoryType = Enum.AccessoryType.Hat
    meshPart.Anchored = true
    meshPart.CanCollide = false
    meshPart.Massless = true
    meshPart.CollisionFidelity = Enum.CollisionFidelity.Box
    meshPart.CFrame = CFrame.new(0, size.Y / 2, 0)
    meshPart.Parent = accessory
    for _, data in ipairs(attachments) do
        local attachment = Instance.new("Attachment")
        attachment.Name = data.name
        attachment.Position = data.position
        attachment.Parent = meshPart
    end
    accessory.Parent = folder
    target = accessory
else
    local model = Instance.new("Model")
    model.Name = targetName
    meshPart.Anchored = true
    meshPart.CanCollide = true
    meshPart.CollisionFidelity = Enum.CollisionFidelity.PreciseConvexDecomposition
    meshPart.CFrame = clearWorldCFrame()
    meshPart.Parent = model
    model.PrimaryPart = meshPart
    model.Parent = folder
    target = model
end

target:SetAttribute("Prompt", ${luaString(prompt)})
target:SetAttribute("Generator", "StudioForge Roblox Sculptor")
target:SetAttribute("Subject", ${luaString(mesh.subject)})
target:SetAttribute("Category", ${luaString(mesh.category)})
target:SetAttribute("InsertAs", insertAs)
target:SetAttribute("Vertices", ${mesh.vertices})
target:SetAttribute("Quads", ${mesh.quads})
target:SetAttribute("Triangles", ${mesh.triangles})
target:SetAttribute("Studs", size)
target:SetAttribute("SurfaceMaterial", "${material}")
target:SetAttribute("Source", "Local · offline")
target:SetAttribute("AttachmentCount", #attachments)
if #notes > 0 then
    target:SetAttribute("Notes", table.concat(notes, " | "))
end

pcall(function()
    Selection:Set({target})
end)

local where = insertAs == "tool" and "StarterPack" or "Workspace.GeneratedMeshes"
return string.format(
    "Created %s in %s as a Roblox %s: %d welded vertices, %d quads, %d triangles.",
    targetName, where, target.ClassName, ${mesh.vertices}, ${mesh.quads}, ${mesh.triangles}
)
`;
}
