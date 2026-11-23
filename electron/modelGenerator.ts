export type ModelCategory = "Auto" | "House" | "Vehicle" | "Tree" | "Sword" | "Robot" | "Mushroom" | "Crate" | "Chair" | "Prop";
export type ModelDetail = "Balanced" | "Game-ready" | "Detailed";

export type ModelGenerationOptions = {
  prompt: string;
  category: ModelCategory;
  detail: ModelDetail;
  variations: number;
};

type Shape = "Block" | "Ball" | "Cylinder" | "Wedge";
type PartSpec = {
  name: string;
  shape?: Shape;
  size: [number, number, number];
  position: [number, number, number];
  color: "primary" | "secondary" | "accent" | "dark" | "light" | "natural";
  material?: "SmoothPlastic" | "WoodPlanks" | "Metal" | "Concrete" | "Neon" | "Glass";
  decorative?: boolean;
};

const PARTS: Record<Exclude<ModelCategory, "Auto">, PartSpec[]> = {
  House: [
    { name: "Foundation", size: [12, 1, 10], position: [0, -3, 0], color: "dark", material: "Concrete" },
    { name: "Back wall", size: [12, 7, 0.6], position: [0, 1, -4.7], color: "primary", material: "WoodPlanks" },
    { name: "Left wall", size: [0.6, 7, 9], position: [-5.7, 1, 0], color: "primary", material: "WoodPlanks" },
    { name: "Right wall", size: [0.6, 7, 9], position: [5.7, 1, 0], color: "primary", material: "WoodPlanks" },
    { name: "Front wall left", size: [4, 7, 0.6], position: [-4, 1, 4.7], color: "primary", material: "WoodPlanks" },
    { name: "Front wall right", size: [4, 7, 0.6], position: [4, 1, 4.7], color: "primary", material: "WoodPlanks" },
    { name: "Door", size: [2.8, 5.3, 0.35], position: [0, 0.2, 4.65], color: "secondary", material: "WoodPlanks" },
    { name: "Front window", size: [1.8, 2.1, 0.25], position: [-3.9, 2, 4.3], color: "light", material: "Glass", decorative: true },
    { name: "Roof left", shape: "Wedge", size: [6.8, 3.4, 11], position: [-3.1, 6.2, 0], color: "accent", material: "WoodPlanks" },
    { name: "Roof right", shape: "Wedge", size: [6.8, 3.4, 11], position: [3.1, 6.2, 0], color: "accent", material: "WoodPlanks" },
    { name: "Chimney", size: [1.6, 4, 1.6], position: [3.5, 7, -2], color: "dark", material: "Concrete", decorative: true },
  ],
  Vehicle: [
    { name: "Chassis", size: [10, 1.2, 4], position: [0, -0.5, 0], color: "dark", material: "Metal" },
    { name: "Body", size: [11, 1.6, 4.6], position: [0, 0.7, 0], color: "primary", material: "SmoothPlastic" },
    { name: "Hood", size: [3.5, 0.9, 4.5], position: [-3.6, 1.7, 0], color: "primary" },
    { name: "Cabin", size: [4.8, 2.5, 3.7], position: [0.8, 2.5, 0], color: "secondary", material: "SmoothPlastic" },
    { name: "Windshield", size: [0.18, 1.6, 3.1], position: [-1.45, 2.8, 0], color: "light", material: "Glass", decorative: true },
    { name: "Left front wheel", shape: "Cylinder", size: [1.1, 1.6, 1.6], position: [-3.2, -0.7, -2.45], color: "dark", material: "Metal" },
    { name: "Right front wheel", shape: "Cylinder", size: [1.1, 1.6, 1.6], position: [-3.2, -0.7, 2.45], color: "dark", material: "Metal" },
    { name: "Left rear wheel", shape: "Cylinder", size: [1.1, 1.6, 1.6], position: [3.2, -0.7, -2.45], color: "dark", material: "Metal" },
    { name: "Right rear wheel", shape: "Cylinder", size: [1.1, 1.6, 1.6], position: [3.2, -0.7, 2.45], color: "dark", material: "Metal" },
    { name: "Headlight left", shape: "Ball", size: [0.5, 0.5, 0.5], position: [-5.5, 1.1, -1.4], color: "light", material: "Neon", decorative: true },
    { name: "Headlight right", shape: "Ball", size: [0.5, 0.5, 0.5], position: [-5.5, 1.1, 1.4], color: "light", material: "Neon", decorative: true },
  ],
  Tree: [
    { name: "Trunk", shape: "Cylinder", size: [2.1, 10, 2.1], position: [0, 1, 0], color: "natural", material: "WoodPlanks" },
    { name: "Lower canopy", shape: "Ball", size: [9, 7, 8], position: [0, 7, 0], color: "primary" },
    { name: "Upper canopy", shape: "Ball", size: [6.5, 6, 6.5], position: [0, 10.3, 0], color: "secondary" },
    { name: "Canopy accent", shape: "Ball", size: [3.8, 3.2, 3.8], position: [-1.7, 12, 0.7], color: "accent", decorative: true },
    { name: "Root one", shape: "Wedge", size: [2, 1.5, 3.5], position: [1.5, -3.4, 0], color: "natural", decorative: true },
  ],
  Sword: [
    { name: "Pommel", shape: "Ball", size: [1.2, 1.2, 1.2], position: [0, -5.2, 0], color: "accent", material: "Metal" },
    { name: "Grip", size: [1.1, 4, 1.1], position: [0, -3, 0], color: "dark", material: "WoodPlanks" },
    { name: "Crossguard", size: [6, 0.8, 1.4], position: [0, -0.5, 0], color: "accent", material: "Metal" },
    { name: "Blade", shape: "Wedge", size: [3.5, 9, 1], position: [0, 4.2, 0], color: "light", material: "Metal" },
    { name: "Blade ridge", size: [0.3, 7, 0.12], position: [0, 4, -0.56], color: "secondary", material: "Metal", decorative: true },
    { name: "Grip wrap one", size: [1.18, 0.35, 1.18], position: [0, -2, 0], color: "primary", decorative: true },
    { name: "Grip wrap two", size: [1.18, 0.35, 1.18], position: [0, -3.7, 0], color: "primary", decorative: true },
  ],
  Robot: [
    { name: "Torso", size: [5, 5, 2.6], position: [0, 1, 0], color: "primary", material: "Metal" },
    { name: "Chest panel", size: [2.5, 1.6, 0.18], position: [0, 1.3, -1.4], color: "accent", material: "Neon", decorative: true },
    { name: "Head", size: [3.6, 3.2, 3], position: [0, 5.3, 0], color: "secondary", material: "Metal" },
    { name: "Left eye", shape: "Ball", size: [0.65, 0.65, 0.35], position: [-0.8, 5.6, -1.65], color: "light", material: "Neon" },
    { name: "Right eye", shape: "Ball", size: [0.65, 0.65, 0.35], position: [0.8, 5.6, -1.65], color: "light", material: "Neon" },
    { name: "Antenna", size: [0.25, 1.8, 0.25], position: [0, 7.8, 0], color: "accent", material: "Metal", decorative: true },
    { name: "Left arm", size: [1.5, 4, 1.5], position: [-3.4, 1.2, 0], color: "secondary", material: "Metal" },
    { name: "Right arm", size: [1.5, 4, 1.5], position: [3.4, 1.2, 0], color: "secondary", material: "Metal" },
    { name: "Left leg", size: [1.7, 3.4, 1.8], position: [-1.3, -3.1, 0], color: "dark", material: "Metal" },
    { name: "Right leg", size: [1.7, 3.4, 1.8], position: [1.3, -3.1, 0], color: "dark", material: "Metal" },
  ],
  Mushroom: [
    { name: "Stem", shape: "Cylinder", size: [3, 6, 3], position: [0, -1, 0], color: "light" },
    { name: "Cap", shape: "Ball", size: [10, 5, 9], position: [0, 3.7, 0], color: "primary" },
    { name: "Spot one", shape: "Ball", size: [1.6, 0.5, 1.6], position: [-2.5, 5.8, -1.4], color: "light", decorative: true },
    { name: "Spot two", shape: "Ball", size: [1.2, 0.4, 1.2], position: [2.2, 5.5, 1.3], color: "light", decorative: true },
    { name: "Spot three", shape: "Ball", size: [1.1, 0.4, 1.1], position: [0, 6, -0.7], color: "light", decorative: true },
    { name: "Base moss", shape: "Ball", size: [7, 0.7, 6], position: [0, -4, 0], color: "secondary", decorative: true },
  ],
  Crate: [
    { name: "Core", size: [7, 7, 7], position: [0, 0, 0], color: "dark", material: "WoodPlanks" },
    { name: "Front panel", size: [6.2, 5.8, 0.2], position: [0, 0, -3.62], color: "primary", material: "WoodPlanks" },
    { name: "Back panel", size: [6.2, 5.8, 0.2], position: [0, 0, 3.62], color: "primary", material: "WoodPlanks" },
    { name: "Top band", size: [7.3, 0.7, 7.3], position: [0, 3.4, 0], color: "accent", material: "Metal" },
    { name: "Bottom band", size: [7.3, 0.7, 7.3], position: [0, -3.4, 0], color: "accent", material: "Metal" },
    { name: "Lock", size: [1.2, 1.5, 0.3], position: [0, 0, -3.8], color: "light", material: "Metal", decorative: true },
  ],
  Chair: [
    { name: "Seat", size: [6, 0.8, 6], position: [0, 0, 0], color: "primary", material: "WoodPlanks" },
    { name: "Back rest", size: [6, 6, 0.8], position: [0, 3, 2.8], color: "secondary", material: "WoodPlanks" },
    { name: "Left leg", size: [0.8, 4, 0.8], position: [-2.2, -2.4, -2.2], color: "natural", material: "WoodPlanks" },
    { name: "Right leg", size: [0.8, 4, 0.8], position: [2.2, -2.4, -2.2], color: "natural", material: "WoodPlanks" },
    { name: "Left rear leg", size: [0.8, 7, 0.8], position: [-2.2, -0.9, 2.2], color: "natural", material: "WoodPlanks" },
    { name: "Right rear leg", size: [0.8, 7, 0.8], position: [2.2, -0.9, 2.2], color: "natural", material: "WoodPlanks" },
    { name: "Back detail", size: [4, 0.5, 0.4], position: [0, 3, 2.2], color: "accent", decorative: true },
  ],
  Prop: [
    { name: "Display base", size: [8, 1.2, 8], position: [0, -3.5, 0], color: "dark", material: "Concrete" },
    { name: "Main body", shape: "Ball", size: [6, 7, 5], position: [0, 1, 0], color: "primary" },
    { name: "Crown detail", shape: "Wedge", size: [3, 2.5, 3], position: [0, 5.7, 0], color: "accent", material: "Metal" },
    { name: "Front badge", size: [2.2, 1.5, 0.2], position: [0, 1, -2.6], color: "light", material: "Neon", decorative: true },
    { name: "Side detail left", shape: "Ball", size: [1.4, 1.4, 1.4], position: [-3.2, 1, 0], color: "secondary", decorative: true },
    { name: "Side detail right", shape: "Ball", size: [1.4, 1.4, 1.4], position: [3.2, 1, 0], color: "secondary", decorative: true },
  ],
};

const COLOR_THEMES: Record<string, Record<PartSpec["color"], [number, number, number]>> = {
  blue: { primary: [54, 112, 202], secondary: [105, 174, 232], accent: [255, 190, 72], dark: [37, 48, 67], light: [224, 239, 255], natural: [115, 82, 54] },
  green: { primary: [65, 145, 82], secondary: [112, 190, 105], accent: [237, 191, 75], dark: [49, 61, 49], light: [225, 239, 199], natural: [111, 78, 51] },
  red: { primary: [190, 61, 61], secondary: [232, 111, 69], accent: [250, 193, 76], dark: [66, 39, 42], light: [255, 225, 197], natural: [117, 75, 52] },
  purple: { primary: [128, 82, 184], secondary: [184, 122, 213], accent: [91, 207, 205], dark: [51, 43, 68], light: [239, 225, 255], natural: [112, 79, 60] },
  pink: { primary: [218, 111, 159], secondary: [244, 160, 187], accent: [104, 204, 211], dark: [67, 47, 61], light: [255, 231, 238], natural: [130, 87, 66] },
  gold: { primary: [196, 143, 48], secondary: [235, 191, 82], accent: [82, 145, 188], dark: [62, 51, 35], light: [255, 236, 179], natural: [126, 82, 48] },
  neutral: { primary: [130, 145, 164], secondary: [184, 194, 207], accent: [92, 175, 190], dark: [52, 61, 73], light: [231, 236, 244], natural: [137, 105, 76] },
};

function inferCategory(prompt: string): Exclude<ModelCategory, "Auto"> {
  const text = prompt.toLowerCase();
  const rules: Array<[RegExp, Exclude<ModelCategory, "Auto">]> = [
    [/\b(house|home|cottage|cabin|building|shop|hut|castle)\b/, "House"],
    [/\b(car|vehicle|truck|bus|boat|plane|aircraft|cart|racer)\b/, "Vehicle"],
    [/\b(tree|pine|oak|palm|plant|bush)\b/, "Tree"],
    [/\b(sword|blade|dagger|axe|weapon|wand)\b/, "Sword"],
    [/\b(robot|droid|android|mech)\b/, "Robot"],
    [/\b(mushroom|toadstool|fungus)\b/, "Mushroom"],
    [/\b(crate|box|chest|container|barrel)\b/, "Crate"],
    [/\b(chair|stool|seat|throne|furniture)\b/, "Chair"],
  ];
  return rules.find(([pattern]) => pattern.test(text))?.[1] ?? "Prop";
}

function chooseTheme(prompt: string) {
  const text = prompt.toLowerCase();
  const match = Object.keys(COLOR_THEMES).find((color) => new RegExp(`\\b${color}\\b`).test(text));
  if (match) return COLOR_THEMES[match];
  if (/\b(wood|wooden|timber|oak|cedar|forest|moss)\b/.test(text)) return COLOR_THEMES.green;
  return COLOR_THEMES.blue;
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

function luaValue(value: unknown): string {
  if (value === null || value === undefined) return "nil";
  if (typeof value === "string") return luaString(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Model data contains an invalid number.");
    return String(value);
  }
  if (Array.isArray(value)) return `{${value.map(luaValue).join(", ")}}`;
  if (typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).map(([key, item]) => `${key} = ${luaValue(item)}`).join(", ")}}`;
  }
  throw new Error("Model data contains an unsupported value.");
}

/** Creates a deterministic local procedural model script; no hosted AI service or API key is used. */
export function buildModelGenerationCode(options: ModelGenerationOptions): { code: string; category: Exclude<ModelCategory, "Auto">; partCount: number } {
  if (typeof options.prompt !== "string") throw new Error("Describe the model you want to create.");
  const prompt = options.prompt.trim();
  if (!prompt) throw new Error("Describe the model you want to create.");
  if (prompt.length > 800) throw new Error("Model descriptions must be 800 characters or shorter.");
  const category = options.category === "Auto" ? inferCategory(prompt) : options.category;
  if (!Object.hasOwn(PARTS, category)) throw new Error("Choose a supported model category.");
  const detail = options.detail;
  if (detail !== "Balanced" && detail !== "Game-ready" && detail !== "Detailed") {
    throw new Error("Choose a supported geometry detail level.");
  }
  const requestedVariations = Number.isFinite(options.variations) ? Math.floor(options.variations) : 1;
  const variations = Math.max(1, Math.min(3, requestedVariations));
  const preferredPalette = chooseTheme(prompt);
  const paletteList = [
    preferredPalette,
    ...Object.values(COLOR_THEMES).filter((theme) => theme !== preferredPalette).slice(0, variations - 1),
  ];
  const parts = PARTS[category].filter((part) => detail !== "Game-ready" || !part.decorative);
  const extraDetails: PartSpec[] = detail === "Detailed" ? [
    { name: "Detail pin A", shape: "Ball", size: [0.45, 0.45, 0.45], position: [-2, 0, -1], color: "accent", material: "Neon", decorative: true },
    { name: "Detail pin B", shape: "Ball", size: [0.45, 0.45, 0.45], position: [2, 0, -1], color: "accent", material: "Neon", decorative: true },
  ] : [];
  const allParts = [...parts, ...extraDetails];
  const modelName = category;
  const materialDefault = category === "House" || category === "Chair" || category === "Crate" || category === "Tree" ? "WoodPlanks" : "SmoothPlastic";
  const groundHeights: Record<Exclude<ModelCategory, "Auto">, number> = {
    House: 3.5, Vehicle: 1.3, Tree: 4.5, Sword: 5.9, Robot: 4.9, Mushroom: 4.5, Crate: 3.8, Chair: 4.5, Prop: 4.3,
  };
  const serializedParts = luaValue(allParts.map((part) => ({
    name: part.name,
    shape: part.shape ?? "Block",
    size: part.size,
    position: part.position,
    color: part.color,
    material: part.material ?? materialDefault,
  })));
  const colorPalette = luaValue(paletteList);
  const code = `-- StudioForge built-in local procedural generator (no API key or network request)
local Workspace = game:GetService("Workspace")
local folder = Workspace:FindFirstChild("GeneratedModels")
if folder and not folder:IsA("Folder") then
    error("Workspace.GeneratedModels exists but is not a Folder; nothing was changed")
end
if not folder then
    folder = Instance.new("Folder")
    folder.Name = "GeneratedModels"
    folder.Parent = Workspace
end
local specs = ${serializedParts}
local palettes = ${colorPalette}
local prompt = ${luaString(prompt)}
local variations = ${variations}
local existing = #folder:GetChildren()
local createdParts = 0
for variation = 1, variations do
    local model = Instance.new("Model")
    model.Name = ${luaString(modelName)} .. "_" .. tostring(existing + variation)
    model:SetAttribute("Prompt", prompt)
    model:SetAttribute("Generator", "StudioForge Built-in Procedural")
    local colors = palettes[((existing + variation - 1) % #palettes) + 1]
    local scale = 1 + ((variation - 1) * 0.08)
    local origin = Vector3.new((existing + variation - 1) * 24, ${groundHeights[category]}, 0)
    for index, spec in ipairs(specs) do
        local part
        if spec.shape == "Wedge" then
            part = Instance.new("WedgePart")
        else
            part = Instance.new("Part")
            if spec.shape == "Ball" then part.Shape = Enum.PartType.Ball end
            if spec.shape == "Cylinder" then part.Shape = Enum.PartType.Cylinder end
        end
        part.Name = spec.name
        part.Size = Vector3.new(spec.size[1] * scale, spec.size[2] * scale, spec.size[3] * scale)
        part.Position = origin + Vector3.new(spec.position[1], spec.position[2], spec.position[3])
        part.Anchored = true
        part.TopSurface = Enum.SurfaceType.Smooth
        part.BottomSurface = Enum.SurfaceType.Smooth
        part.Material = Enum.Material[spec.material] or Enum.Material.SmoothPlastic
        local shade = colors[spec.color]
        part.Color = Color3.fromRGB(shade[1], shade[2], shade[3])
        part.Parent = model
        createdParts += 1
    end
    model.PrimaryPart = model:FindFirstChild(specs[1].name)
    model.Parent = folder
    task.wait()
end
print("StudioForge generated " .. tostring(variations) .. " " .. ${luaString(modelName)} .. " model(s) with " .. tostring(createdParts) .. " editable parts at Workspace.GeneratedModels")
return "Created " .. tostring(variations) .. " " .. ${luaString(modelName)} .. " model(s) containing " .. tostring(createdParts) .. " parts in Workspace.GeneratedModels."
`;
  return { code, category, partCount: allParts.length * variations };
}

export type ModelPreviewPart = {
  name: string;
  shape: "box" | "sphere" | "cylinder" | "wedge";
  size: [number, number, number];
  position: [number, number, number];
  /** sRGB in 0..1, the same palette the generated Parts receive. */
  color: [number, number, number];
  material: "matte" | "metal" | "glow";
};

/**
 * The same editable parts the Studio script creates, as data the app can show in its viewport.
 * One variation is previewed; the build can place up to three, spaced along X in Studio.
 */
export function buildModelPreview(options: ModelGenerationOptions): {
  category: Exclude<ModelCategory, "Auto">;
  parts: ModelPreviewPart[];
  partCount: number;
} {
  if (typeof options.prompt !== "string") throw new Error("Describe the model you want to create.");
  const prompt = options.prompt.trim();
  if (!prompt) throw new Error("Describe the model you want to create.");
  if (prompt.length > 800) throw new Error("Model descriptions must be 800 characters or shorter.");
  const category = options.category === "Auto" ? inferCategory(prompt) : options.category;
  if (!Object.hasOwn(PARTS, category)) throw new Error("Choose a supported model category.");
  if (options.detail !== "Balanced" && options.detail !== "Game-ready" && options.detail !== "Detailed") {
    throw new Error("Choose a supported geometry detail level.");
  }
  const palette = chooseTheme(prompt);
  const parts = PARTS[category].filter((item) => options.detail !== "Game-ready" || !item.decorative);
  const detailed: PartSpec[] = options.detail === "Detailed"
    ? [
        { name: "Detail pin A", shape: "Ball", size: [0.45, 0.45, 0.45], position: [-2, 0, -1], color: "accent", material: "Neon", decorative: true },
        { name: "Detail pin B", shape: "Ball", size: [0.45, 0.45, 0.45], position: [2, 0, -1], color: "accent", material: "Neon", decorative: true },
      ]
    : [];
  const allParts = [...parts, ...detailed];
  const shade = (value: PartSpec["color"]): [number, number, number] => {
    const rgb = palette[value];
    return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
  };
  return {
    category,
    partCount: allParts.length,
    parts: allParts.map((item) => ({
      name: item.name,
      shape: item.shape === "Ball" ? "sphere" : item.shape === "Cylinder" ? "cylinder" : item.shape === "Wedge" ? "wedge" : "box",
      size: item.size,
      position: item.position,
      color: shade(item.color),
      material: item.material === "Neon" ? "glow" : item.material === "Metal" ? "metal" : "matte",
    })),
  };
}
