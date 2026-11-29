/**
 * Turns a generated .glb into the exact numbers Studio needs to rebuild it as one MeshPart.
 *
 * Studio cannot read a file from this computer, and a MeshPart normally needs an uploaded mesh
 * asset. EditableMesh + CreateMeshPartAsync does not: the geometry is sent as Luau and becomes a
 * real MeshPart inside the place, with the model's colours baked per face corner. Nothing is
 * uploaded and the 3D Importer is not involved.
 *
 * This module deliberately imports nothing from Electron so the geometry and the generated Luau
 * can be tested in Node.
 */

type RgbaImage = { width: number; height: number; data: Uint8Array };

type AccessorInfo = {
  count: number;
  components: number;
  componentType: number;
  normalized: boolean;
  base: number;
  stride: number;
  size: number;
};

/** Roblox's hard limit for a single MeshPart. */
export const MESH_IMPORT_MAX_TRIANGLES = 20_000;

export type ImportedMesh = {
  /** Flat x, y, z triples in studs, centred on X/Z with the bottom resting on y = 0. */
  positions: number[];
  /** Three vertex indices per triangle. */
  faces: number[];
  /** Palette index per face corner, in the same order as `faces`. */
  cornerPalette: number[];
  /** Unique colours as [r, g, b] bytes. */
  palette: Array<[number, number, number]>;
  size: { x: number; y: number; z: number };
  triangles: number;
  vertices: number;
  /** Whether the colours came from the model itself, its texture, or a fallback material. */
  colourSource: "vertex" | "texture" | "material" | "default";
  warnings: string[];
};

export type ImportMeshOptions = {
  /** Largest side of the finished MeshPart, in studs. Default 8. */
  maxStuds?: number;
  /** Reject anything above this many triangles. Default / hard cap is 20,000. */
  maxTriangles?: number;
  /** Decoder for the embedded base-colour image. Without it the texture is skipped. */
  decode?: (bytes: Buffer, mimeType: string) => Promise<RgbaImage | null>;
  rgba?: RgbaImage;
};

type Gltf = {
  accessors?: any[];
  bufferViews?: any[];
  meshes?: any[];
  materials?: any[];
  textures?: any[];
  images?: any[];
};

function parseGlb(glb: Buffer): { json: Gltf; bin: Buffer } {
  if (glb.length < 20 || glb.readUInt32LE(0) !== 0x46546c67) throw new Error("That file is not a binary glTF model.");
  let offset = 12;
  let json: Gltf | null = null;
  let bin: Buffer | null = null;
  while (offset + 8 <= glb.length) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > glb.length) throw new Error("That model file is truncated.");
    if (type === 0x4e4f534a) json = JSON.parse(glb.toString("utf8", start, start + length)) as Gltf;
    else if (type === 0x004e4942) bin = glb.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error("That model has no scene data.");
  if (!bin) throw new Error("That model has no geometry data.");
  return { json, bin };
}

function accessorInfo(json: Gltf, bin: Buffer, index: number): AccessorInfo | null {
  const accessor = json.accessors?.[index];
  if (!accessor || accessor.bufferView === undefined) return null;
  const view = json.bufferViews?.[accessor.bufferView];
  if (!view) return null;
  const components = accessor.type === "VEC4" ? 4 : accessor.type === "VEC3" ? 3 : accessor.type === "VEC2" ? 2 : 1;
  const size = accessor.componentType === 5126 || accessor.componentType === 5125 || accessor.componentType === 5122 ? 4
    : accessor.componentType === 5123 ? 2 : 1;
  const stride = view.byteStride ?? size * components;
  const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  if (base < 0 || base + accessor.count * stride > bin.length) return null;
  return {
    count: accessor.count,
    components,
    componentType: accessor.componentType,
    normalized: accessor.normalized === true,
    base,
    stride,
    size,
  };
}

function readRaw(bin: Buffer, info: AccessorInfo, vertex: number, channel: number): number {
  const at = info.base + vertex * info.stride + channel * info.size;
  if (at < 0 || at + info.size > bin.length) return 0;
  switch (info.componentType) {
    case 5126: return bin.readFloatLE(at);
    case 5125: return bin.readUInt32LE(at);
    case 5123: return bin.readUInt16LE(at);
    case 5121: return bin.readUInt8(at);
    case 5122: return bin.readInt16LE(at);
    case 5120: return bin.readInt8(at);
    default: return 0;
  }
}

/** Normalised accessors carry byte/short colours; floats are already 0..1. */
function readUnit(bin: Buffer, info: AccessorInfo, vertex: number, channel: number): number {
  const raw = readRaw(bin, info, vertex, channel);
  if (!info.normalized) return raw;
  if (info.componentType === 5123) return raw / 65535;
  if (info.componentType === 5121) return raw / 255;
  if (info.componentType === 5122) return Math.max(0, raw / 32767);
  if (info.componentType === 5120) return Math.max(0, raw / 127);
  return raw;
}

function sample(image: RgbaImage, u: number, v: number): [number, number, number] {
  // A UV of exactly 1 is the far edge of the image, not a wrap back to the first texel.
  const wrap = (value: number): number => (value === 1 ? 1 : ((value % 1) + 1) % 1);
  const x = wrap(u) * (image.width - 1);
  const y = wrap(v) * (image.height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(image.width - 1, x0 + 1);
  const y1 = Math.min(image.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const out: [number, number, number] = [0, 0, 0];
  for (let channel = 0; channel < 3; channel += 1) {
    const at = (px: number, py: number) => image.data[(py * image.width + px) * 4 + channel];
    const top = at(x0, y0) * (1 - fx) + at(x1, y0) * fx;
    const bottom = at(x0, y1) * (1 - fx) + at(x1, y1) * fx;
    out[channel] = top * (1 - fy) + bottom * fy;
  }
  return out;
}

/** Triangle count from the JSON chunk alone, for deciding whether the model needs simplifying. */
export function countGlbTriangles(glb: Buffer): number {
  let rows = 0;
  try {
    const { json } = parseGlb(glb);
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        if (typeof primitive?.mode === "number" && primitive.mode !== 4) continue;
        const index = primitive?.indices;
        const count = typeof index === "number"
          ? json.accessors?.[index]?.count
          : json.accessors?.[primitive?.attributes?.POSITION ?? -1]?.count;
        if (typeof count === "number" && Number.isFinite(count)) rows += count;
      }
    }
  } catch {
    return 0;
  }
  return Math.floor(rows / 3);
}

/** The base-colour image embedded in the GLB, if it has one. */
async function baseColourImage(json: Gltf, bin: Buffer, options: ImportMeshOptions): Promise<RgbaImage | null> {
  if (options.rgba) return options.rgba;
  if (!options.decode) return null;
  for (const material of json.materials ?? []) {
    const pbr = material?.pbrMetallicRoughness;
    const textureIndex = pbr?.baseColorTexture?.index;
    if (typeof textureIndex !== "number") continue;
    const imageIndex = json.textures?.[textureIndex]?.source;
    const image = json.images?.[imageIndex];
    const view = typeof image?.bufferView === "number" ? json.bufferViews?.[image.bufferView] : undefined;
    if (!view) continue;
    const start = view.byteOffset ?? 0;
    const end = start + view.byteLength;
    if (end > bin.length) continue;
    const bytes = bin.subarray(start, end);
    const mimeType = typeof image.mimeType === "string" ? image.mimeType : "image/png";
    const decoded = await options.decode(bytes, mimeType);
    if (decoded && decoded.width > 0 && decoded.height > 0) return decoded;
  }
  return null;
}

function baseColourFactor(json: Gltf): [number, number, number] | null {
  for (const material of json.materials ?? []) {
    const factor = material?.pbrMetallicRoughness?.baseColorFactor;
    if (Array.isArray(factor) && factor.length >= 3) {
      return [
        Math.round(Math.min(1, Math.max(0, Number(factor[0]) || 0)) * 255),
        Math.round(Math.min(1, Math.max(0, Number(factor[1]) || 0)) * 255),
        Math.round(Math.min(1, Math.max(0, Number(factor[2]) || 0)) * 255),
      ];
    }
  }
  return null;
}

/**
 * Reads every triangle primitive into one indexed mesh. Positions are rescaled to studs, because
 * a generated GLB's unit is arbitrary (often a unit cube) and Studio needs a usable size.
 */
export async function readGlbMesh(glb: Buffer, options: ImportMeshOptions = {}): Promise<ImportedMesh> {
  const { json, bin } = parseGlb(glb);
  const maxStuds = Number.isFinite(options.maxStuds) && (options.maxStuds ?? 0) > 0 ? options.maxStuds! : 8;
  const maxTriangles = Math.min(MESH_IMPORT_MAX_TRIANGLES, options.maxTriangles ?? MESH_IMPORT_MAX_TRIANGLES);
  const warnings: string[] = [];

  const primitives: Array<{
    positions: AccessorInfo;
    indices: AccessorInfo | null;
    colours: AccessorInfo | null;
    uvs: AccessorInfo | null;
  }> = [];
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      // glTF mode 4 is triangles; an omitted mode means triangles.
      if (typeof primitive?.mode === "number" && primitive.mode !== 4) continue;
      const positionIndex = primitive?.attributes?.POSITION;
      if (typeof positionIndex !== "number") continue;
      const positions = accessorInfo(json, bin, positionIndex);
      if (!positions || positions.count === 0) continue;
      primitives.push({
        positions,
        indices: typeof primitive.indices === "number" ? accessorInfo(json, bin, primitive.indices) : null,
        colours: typeof primitive.attributes.COLOR_0 === "number" ? accessorInfo(json, bin, primitive.attributes.COLOR_0) : null,
        uvs: typeof primitive.attributes.TEXCOORD_0 === "number" ? accessorInfo(json, bin, primitive.attributes.TEXCOORD_0) : null,
      });
    }
  }
  if (!primitives.length) throw new Error("That model contains no triangle geometry.");

  let rawTriangles = 0;
  for (const primitive of primitives) {
    const rows = primitive.indices?.count ?? primitive.positions.count;
    rawTriangles += Math.floor(rows / 3);
  }
  if (rawTriangles > maxTriangles) {
    throw new Error(`This model has ${rawTriangles.toLocaleString()} triangles; a MeshPart holds ${maxTriangles.toLocaleString()}. Simplify it first.`);
  }

  const hasVertexColours = primitives.some((primitive) => primitive.colours !== null);
  const image = hasVertexColours ? null : await baseColourImage(json, bin, options);
  const factor = baseColourFactor(json);
  const fallback: [number, number, number] = factor ?? [178, 178, 186];
  let colourSource: ImportedMesh["colourSource"] = hasVertexColours ? "vertex" : image ? "texture" : factor ? "material" : "default";
  if (!hasVertexColours && !image) {
    warnings.push("The model has no vertex colours and no readable base-colour texture, so one material colour was used.");
  }

  const positions: number[] = [];
  const faces: number[] = [];
  const colourPerCorner: Array<[number, number, number]> = [];
  const palette: Array<[number, number, number]> = [];
  const paletteIndex = new Map<string, number>();
  const paletteFor = (rgb: [number, number, number]): number => {
    const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
    const known = paletteIndex.get(key);
    if (known !== undefined) return known;
    const index = palette.length;
    palette.push(rgb);
    paletteIndex.set(key, index);
    return index;
  };

  let texturedCorners = 0;
  for (const primitive of primitives) {
    const base = positions.length / 3;
    for (let vertex = 0; vertex < primitive.positions.count; vertex += 1) {
      positions.push(
        readRaw(bin, primitive.positions, vertex, 0),
        readRaw(bin, primitive.positions, vertex, 1),
        readRaw(bin, primitive.positions, vertex, 2),
      );
    }
    const rows = primitive.indices?.count ?? primitive.positions.count;
    for (let row = 0; row < rows; row += 1) {
      const vertex = primitive.indices
        ? Math.max(0, Math.round(readRaw(bin, primitive.indices, row, 0)))
        : row;
      if (vertex < 0 || vertex >= primitive.positions.count) continue;
      faces.push(base + vertex);

      let rgb: [number, number, number] = fallback;
      if (primitive.colours) {
        rgb = [
          Math.round(Math.min(1, Math.max(0, readUnit(bin, primitive.colours, vertex, 0))) * 255),
          Math.round(Math.min(1, Math.max(0, readUnit(bin, primitive.colours, vertex, 1))) * 255),
          Math.round(Math.min(1, Math.max(0, readUnit(bin, primitive.colours, vertex, 2))) * 255),
        ];
      } else if (image && primitive.uvs) {
        const u = readRaw(bin, primitive.uvs, vertex, 0);
        const v = readRaw(bin, primitive.uvs, vertex, 1);
        const sampled = sample(image, u, v);
        rgb = [
          Math.round(Math.min(255, Math.max(0, sampled[0]))),
          Math.round(Math.min(255, Math.max(0, sampled[1]))),
          Math.round(Math.min(255, Math.max(0, sampled[2]))),
        ];
        texturedCorners += 1;
      }
      colourPerCorner.push(rgb);
    }
  }
  // A partial drop leaves loose indices; cut the face list to whole triangles.
  const wholeTriangles = Math.floor(faces.length / 3);
  faces.length = wholeTriangles * 3;
  colourPerCorner.length = wholeTriangles * 3;
  if (wholeTriangles === 0) throw new Error("That model contains no complete triangles.");

  if (image && texturedCorners === 0) {
    colourSource = factor ? "material" : "default";
    warnings.push("The model's texture could not be matched to its vertices, so one material colour was used.");
  }

  // Normalise: largest side becomes maxStuds, centred on X/Z, bottom on y = 0.
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    minX = Math.min(minX, positions[i]); maxX = Math.max(maxX, positions[i]);
    minY = Math.min(minY, positions[i + 1]); maxY = Math.max(maxY, positions[i + 1]);
    minZ = Math.min(minZ, positions[i + 2]); maxZ = Math.max(maxZ, positions[i + 2]);
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const widest = Math.max(spanX, spanY, spanZ);
  if (!Number.isFinite(widest) || widest <= 0) throw new Error("That model's geometry is degenerate: every vertex is at one point.");
  const scale = maxStuds / widest;
  const centreX = (minX + maxX) / 2;
  const centreZ = (minZ + maxZ) / 2;
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = round((positions[i] - centreX) * scale);
    positions[i + 1] = round((positions[i + 1] - minY) * scale);
    positions[i + 2] = round((positions[i + 2] - centreZ) * scale);
  }

  const cornerPalette = colourPerCorner.map(paletteFor);
  return {
    positions,
    faces,
    cornerPalette,
    palette,
    size: { x: round(spanX * scale), y: round(spanY * scale), z: round(spanZ * scale) },
    triangles: wholeTriangles,
    vertices: positions.length / 3,
    colourSource,
    warnings,
  };
}

/** A name Roblox accepts, whatever the user typed. */
export function meshImportName(subject: string, fallback = "Model"): string {
  const clean = subject.replace(/[^A-Za-z0-9_ ]+/g, "").trim().replace(/\s+/g, "_").slice(0, 40);
  return `StudioForge_${clean || fallback}`;
}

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

/**
 * Where the finished model should stand. The point is the middle of the model's base, not its
 * centre, so a scale change never pushes it through the floor.
 */
export type MeshImportPlacement = {
  position: [number, number, number];
  /** Yaw in degrees. Zero faces positive Z. */
  rotation?: number;
};

export type MeshImportCodeOptions = {
  name?: string;
  prompt?: string;
  /** Omitted in the app's own viewport flow, which lets Studio find a clear spot. */
  placement?: MeshImportPlacement;
};

/**
 * The Luau that rebuilds the model as one MeshPart. Colours travel as a small palette plus one
 * index per face corner, which keeps a 20,000-triangle model inside a single tool call.
 */
export function buildMeshImportCode(mesh: ImportedMesh, options: MeshImportCodeOptions = {}): string {
  const name = meshImportName(options.name ?? options.prompt ?? "Model");
  const prompt = options.prompt ?? options.name ?? "Imported model";
  const palette = mesh.palette.map((rgb) => `{${rgb[0]}, ${rgb[1]}, ${rgb[2]}}`).join(", ");
  // A perfectly flat model has a zero axis, and Roblox rejects a zero-size part.
  const axis = (value: number): number => Math.max(0.05, value);
  const size = `Vector3.new(${axis(mesh.size.x)}, ${axis(mesh.size.y)}, ${axis(mesh.size.z)})`;
  const placement = options.placement;
  const requestedPosition = placement
    ? `Vector3.new(${placement.position.map((value) => Number(value.toFixed(3))).join(", ")})`
    : "nil";
  const requestedYaw = placement ? `math.rad(${Number((placement.rotation ?? 0).toFixed(3))})` : "0";

  return `-- StudioForge mesh import: the .glb's own triangles become one real MeshPart through
-- EditableMesh. Nothing is uploaded and Studio's 3D Importer is not used.
local AssetService = game:GetService("AssetService")
local Workspace = game:GetService("Workspace")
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

local positions = {${mesh.positions.join(", ")}}
local faces = {${mesh.faces.join(", ")}}
local cornerPalette = {${mesh.cornerPalette.join(", ")}}
local palette = {${palette}}
local size = ${size}
local triangles = ${mesh.triangles}
local vertices = ${mesh.vertices}

local okMesh, editable = pcall(function()
    return AssetService:CreateEditableMesh()
end)
if not okMesh then
    error("Studio could not start EditableMesh: " .. tostring(editable) .. ". Enable Allow Mesh / Image APIs in Experience Settings, then try again.")
end

local colours = table.create(#palette)
for i, rgb in ipairs(palette) do
    colours[i] = editable:AddColor(Color3.fromRGB(rgb[1], rgb[2], rgb[3]), 1)
end

local ids = table.create(#positions // 3)
local built = 0
for i = 1, #positions, 3 do
    ids[#ids + 1] = editable:AddVertex(Vector3.new(positions[i], positions[i + 1], positions[i + 2]))
    built += 1
    if built % 1200 == 0 then task.wait() end
end

local coloured = 0
for f = 1, #faces, 3 do
    local okFace, faceId = pcall(function()
        return editable:AddFace(ids[faces[f] + 1], ids[faces[f + 1] + 1], ids[faces[f + 2] + 1])
    end)
    if okFace then
        -- Per-corner colours keep the model's painted texture instead of one flat material.
        local faceColours = {
            colours[cornerPalette[f] + 1],
            colours[cornerPalette[f + 1] + 1],
            colours[cornerPalette[f + 2] + 1],
        }
        if pcall(function() editable:SetFaceColors(faceId, faceColours) end) then coloured += 1 end
    end
    if f % 3000 == 0 then task.wait() end
end
editable:RemoveUnused()

-- Convert the live EditableMesh to static content when Studio supports it. A MeshPart linked
-- to a destroyed EditableMesh can keep a cached size but lose its renderable mesh, so only
-- release the editable source after the bake succeeds. Older Studio builds fall back to the
-- live link and keep the editable data alive for the MeshPart.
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

local index = #folder:GetChildren() + 1
local targetName = ${luaString(name)} .. "_" .. tostring(index)
local requestedPosition = ${requestedPosition}
local requestedYaw = ${requestedYaw}
meshPart.Name = "Mesh"
meshPart.Size = size
meshPart.Transparency = 0
meshPart.Anchored = true
meshPart.CanCollide = true
meshPart.CanTouch = true
meshPart.CanQuery = true
meshPart.CollisionFidelity = Enum.CollisionFidelity.PreciseConvexDecomposition
meshPart.RenderFidelity = Enum.RenderFidelity.Automatic
-- A local glTF can wind inward after coordinate conversion; double-sided keeps the whole
-- object visible without changing the source geometry.
meshPart.DoubleSided = true

-- Placement is a decision, not a grid slot. The caller can name the model's base point and
-- yaw after looking at the place. Without one, test the ground around the current view and
-- use the first clear spot instead of stacking every model on the same four-column grid.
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

local targetCFrame
if requestedPosition then
    targetCFrame = CFrame.new(requestedPosition + Vector3.new(0, size.Y / 2 + 0.02, 0)) * CFrame.Angles(0, requestedYaw, 0)
else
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
            local y = groundHeight(x, z)
            local candidate = CFrame.new(x, y + size.Y / 2 + 0.02, z)
            if isClear(candidate) then
                targetCFrame = candidate
                break
            end
        end
        if targetCFrame then break end
    end
    if not targetCFrame then
        local spacing = math.max(size.X, size.Z) + 4
        targetCFrame = CFrame.new(((index - 1) % 4) * spacing, size.Y / 2, math.floor((index - 1) / 4) * spacing)
    elseif camera then
        local toCamera = camera.CFrame.Position - targetCFrame.Position
        local yaw = math.atan2(toCamera.X, toCamera.Z)
        targetCFrame = CFrame.new(targetCFrame.Position) * CFrame.Angles(0, yaw, 0)
    end
end
meshPart.CFrame = targetCFrame
-- Face colours carry the model's paint; only fall back to the material colour if none took.
pcall(function() meshPart.UsePartColor = coloured == 0 end)

local model = Instance.new("Model")
model.Name = targetName
meshPart.Parent = model
model.PrimaryPart = meshPart
model.Parent = folder

model:SetAttribute("Prompt", ${luaString(prompt)})
model:SetAttribute("Generator", "StudioForge Local 3D")
model:SetAttribute("Source", "Local · offline")
model:SetAttribute("Triangles", triangles)
model:SetAttribute("Vertices", vertices)
model:SetAttribute("Studs", size)
model:SetAttribute("ColourSource", ${luaString(mesh.colourSource)})
model:SetAttribute("Placement", requestedPosition and "Chosen" or "Automatic")
model:SetAttribute("BasePosition", targetCFrame.Position - Vector3.new(0, size.Y / 2, 0))

pcall(function()
    Selection:Set({model})
end)

local base = targetCFrame.Position - Vector3.new(0, size.Y / 2, 0)
return string.format(
    "Imported %s into Workspace.GeneratedMeshes at (%.1f, %.1f, %.1f): %d triangles, %d vertices, %d colours.",
    targetName, base.X, base.Y, base.Z, triangles, vertices, #palette
)
`;
}
