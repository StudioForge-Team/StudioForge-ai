/**
 * GLB → OBJ/FBX export with the baked maps kept beside the mesh.
 *
 * The GLB is the canonical build artifact because it holds the xatlas UVs, tangents and every
 * PBR map in one file. Some Roblox and DCC workflows still want OBJ or FBX, so this module reads
 * the same GLB and writes those formats without re-projecting or re-baking anything. If a map is
 * missing in the GLB, the sidecar is missing too rather than being replaced with a fake texture.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { accessorInfo, encodePng, parseGlb, readIndex, readValue } from "./meshTexture";

export type ExportFormat = "glb" | "obj" | "fbx";

type Geometry = {
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array | null;
  indices: Uint32Array;
  material: number;
};

type MaterialMaps = {
  albedo?: string;
  normal?: string;
  orm?: string;
  emissive?: string;
};

type DecodedGlb = {
  geometry: Geometry[];
  materialNames: string[];
  materialColours: Array<[number, number, number, number]>;
  maps: MaterialMaps[];
};

function decodeGeometry(glb: Buffer): DecodedGlb {
  const { json, bin } = parseGlb(glb);
  const geometry: Geometry[] = [];
  const imageNames: string[] = [];
  const imageBytes: Buffer[] = [];
  for (const image of json.images ?? []) {
    if (typeof image.bufferView !== "number") continue;
    const view = json.bufferViews?.[image.bufferView];
    if (!view) continue;
    const start = view.byteOffset ?? 0;
    imageBytes.push(bin.subarray(start, start + view.byteLength));
    imageNames.push(image.mimeType === "image/jpeg" ? "jpg" : "png");
  }
  const imageFor = (textureIndex: number | undefined): number | undefined => {
    if (typeof textureIndex !== "number") return undefined;
    return json.textures?.[textureIndex]?.source;
  };
  const names: string[] = [];
  const colours: Array<[number, number, number, number]> = [];
  const maps: MaterialMaps[] = [];
  for (const material of json.materials ?? []) {
    names.push(material.name || "StudioForge material");
    const factor = material.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1, 1];
    colours.push([Number(factor[0] ?? 1), Number(factor[1] ?? 1), Number(factor[2] ?? 1), Number(factor[3] ?? 1)]);
    maps.push({});
  }
  // Sidecar files are named by slot, not by the GLB's image index, because an exporter may omit
  // or reorder an image. Find each slot through its material texture reference.
  const first = json.materials?.[0] ?? {};
  const slotSource = {
    albedo: imageFor(first.pbrMetallicRoughness?.baseColorTexture?.index),
    normal: imageFor(first.normalTexture?.index),
    orm: imageFor(first.pbrMetallicRoughness?.metallicRoughnessTexture?.index),
    emissive: imageFor(first.emissiveTexture?.index),
  };
  const slotBytes: Partial<Record<keyof MaterialMaps, { bytes: Buffer; ext: string }>> = {};
  for (const slot of ["albedo", "normal", "orm", "emissive"] as const) {
    const source = slotSource[slot];
    if (source === undefined || !imageBytes[source]) continue;
    slotBytes[slot] = { bytes: imageBytes[source], ext: imageNames[source] ?? "png" };
  }
  for (let meshIndex = 0; meshIndex < (json.meshes?.length ?? 0); meshIndex += 1) {
    for (const primitive of json.meshes[meshIndex].primitives ?? []) {
      const positionInfo = primitive.attributes?.POSITION !== undefined ? accessorInfo(json, bin, primitive.attributes.POSITION) : null;
      if (!positionInfo) continue;
      const count = positionInfo.accessor.count;
      const positions = new Float32Array(count * 3);
      for (let vertex = 0; vertex < count; vertex += 1) {
        for (let axis = 0; axis < 3; axis += 1) positions[vertex * 3 + axis] = readValue(bin, positionInfo, vertex, axis);
      }
      const readVec = (type: "NORMAL" | "TEXCOORD_0", width: 2 | 3): Float32Array | null => {
        const info = primitive.attributes?.[type] !== undefined ? accessorInfo(json, bin, primitive.attributes[type]) : null;
        if (!info || info.accessor.count !== count) return null;
        const out = new Float32Array(count * width);
        for (let vertex = 0; vertex < count; vertex += 1) {
          for (let channel = 0; channel < width; channel += 1) out[vertex * width + channel] = readValue(bin, info, vertex, channel);
        }
        return out;
      };
      const indexInfo = primitive.indices !== undefined ? accessorInfo(json, bin, primitive.indices) : null;
      const indices = indexInfo
        ? Uint32Array.from({ length: indexInfo.accessor.count }, (_, index) => readIndex(bin, indexInfo, index))
        : Uint32Array.from({ length: count }, (_, index) => index);
      geometry.push({
        positions,
        normals: readVec("NORMAL", 3),
        uvs: readVec("TEXCOORD_0", 2),
        indices,
        material: typeof primitive.material === "number" ? primitive.material : 0,
      });
    }
  }
  return { geometry, materialNames: names, materialColours: colours, maps };
}

function writeSidecars(glb: Buffer, targetPath: string): MaterialMaps {
  const { maps } = decodeGeometry(glb);
  const { json, bin } = parseGlb(glb);
  const base = path.basename(targetPath, path.extname(targetPath));
  const dir = path.dirname(targetPath);
  const imageFor = (textureIndex: number | undefined): number | undefined =>
    typeof textureIndex === "number" ? json.textures?.[textureIndex]?.source : undefined;
  const first = json.materials?.[0] ?? {};
  const slots: Array<[keyof MaterialMaps, number | undefined, string]> = [
    ["albedo", imageFor(first.pbrMetallicRoughness?.baseColorTexture?.index), `${base}_albedo.png`],
    ["normal", imageFor(first.normalTexture?.index), `${base}_normal.png`],
    ["orm", imageFor(first.pbrMetallicRoughness?.metallicRoughnessTexture?.index), `${base}_orm.png`],
    ["emissive", imageFor(first.emissiveTexture?.index), `${base}_emissive.png`],
  ];
  const result: MaterialMaps = maps[0] ?? {};
  for (const [slot, source, filename] of slots) {
    if (source === undefined) continue;
    const image = json.images?.[source];
    if (!image || typeof image.bufferView !== "number") continue;
    const view = json.bufferViews?.[image.bufferView];
    if (!view) continue;
    const start = view.byteOffset ?? 0;
    fs.writeFileSync(path.join(dir, filename), bin.subarray(start, start + view.byteLength));
    result[slot] = filename;
  }
  return result;
}

const fmt = (value: number): string => Number.isFinite(value) ? String(Number(value.toFixed(6))) : "0";

/** Minimal RGBA/RGB PNG reader for texture QA and the split Roblox maps. */
export function decodePng(buffer: Buffer): { width: number; height: number; channels: number; data: Buffer } | null {
  try {
    let offset = 8;
    let width = 0, height = 0, colourType = 6, bitDepth = 8;
    const idat: Buffer[] = [];
    while (offset + 8 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.toString("ascii", offset + 4, offset + 8);
      const data = buffer.subarray(offset + 8, offset + 8 + length);
      if (type === "IHDR") {
        width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colourType = data[9];
      } else if (type === "IDAT") idat.push(data);
      else if (type === "IEND") break;
      offset += 12 + length;
    }
    if (!width || !height || bitDepth !== 8 || (colourType !== 6 && colourType !== 2)) return null;
    const channels = colourType === 6 ? 4 : 3;
    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * channels;
    const data = Buffer.alloc(width * height * channels);
    let previous = Buffer.alloc(stride);
    for (let y = 0; y < height; y += 1) {
      const filter = raw[y * (stride + 1)];
      const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      const row = data.subarray(y * stride, (y + 1) * stride);
      for (let x = 0; x < stride; x += 1) {
        const left = x >= channels ? row[x - channels] : 0;
        const up = previous[x];
        const upLeft = x >= channels ? previous[x - channels] : 0;
        let value = line[x];
        if (filter === 1) value += left;
        else if (filter === 2) value += up;
        else if (filter === 3) value += (left + up) >> 1;
        else if (filter === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
          value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        row[x] = value & 255;
      }
      previous = row;
    }
    return { width, height, channels, data };
  } catch {
    return null;
  }
}

/**
 * Roblox SurfaceAppearance expects separate grayscale roughness and metalness maps; glTF uses
 * one packed ORM. These files are generated from that same baked ORM image, never re-synthesized,
 * so ColorMap/NormalMap/RoughnessMap/MetalnessMap stay aligned texel for texel.
 */
function writeRobloxMaps(glb: Buffer, targetPath: string): string[] {
  const { json, bin } = parseGlb(glb);
  const base = path.basename(targetPath, path.extname(targetPath));
  const dir = path.dirname(targetPath);
  const imageFor = (textureIndex: number | undefined): number | undefined =>
    typeof textureIndex === "number" ? json.textures?.[textureIndex]?.source : undefined;
  const material = json.materials?.[0] ?? {};
  const imageBytes = (source: number | undefined): Buffer | null => {
    if (source === undefined) return null;
    const image = json.images?.[source];
    if (!image || typeof image.bufferView !== "number") return null;
    const view = json.bufferViews?.[image.bufferView];
    if (!view) return null;
    const start = view.byteOffset ?? 0;
    return bin.subarray(start, start + view.byteLength);
  };
  const written: string[] = [];
  const copy = (source: number | undefined, name: string): void => {
    const bytes = imageBytes(source);
    if (!bytes) return;
    const target = path.join(dir, `${base}_${name}.png`);
    fs.writeFileSync(target, bytes);
    written.push(target);
  };
  copy(imageFor(material.pbrMetallicRoughness?.baseColorTexture?.index), "ColorMap");
  copy(imageFor(material.normalTexture?.index), "NormalMap");
  copy(imageFor(material.emissiveTexture?.index), "EmissiveMap");
  const ormSource = imageFor(material.pbrMetallicRoughness?.metallicRoughnessTexture?.index);
  const orm = decodePng(imageBytes(ormSource) ?? Buffer.alloc(0));
  if (orm) {
    const rough = Buffer.alloc(orm.width * orm.height * 4);
    const metal = Buffer.alloc(orm.width * orm.height * 4);
    const ao = Buffer.alloc(orm.width * orm.height * 4);
    for (let pixel = 0; pixel < orm.width * orm.height; pixel += 1) {
      const from = pixel * orm.channels;
      const to = pixel * 4;
      const red = orm.data[from];
      const green = orm.data[from + 1] ?? red;
      const blue = orm.data[from + 2] ?? red;
      rough[to] = rough[to + 1] = rough[to + 2] = green; rough[to + 3] = 255;
      metal[to] = metal[to + 1] = metal[to + 2] = blue; metal[to + 3] = 255;
      ao[to] = ao[to + 1] = ao[to + 2] = red; ao[to + 3] = 255;
    }
    for (const [name, pixels] of [["RoughnessMap", rough], ["MetalnessMap", metal], ["AOMap", ao]] as const) {
      const target = path.join(dir, `${base}_${name}.png`);
      fs.writeFileSync(target, encodePng(orm.width, orm.height, pixels, 4));
      written.push(target);
    }
  }
  return written;
}

export function exportGlb(glb: Buffer, targetPath: string): { path: string; bytes: number; sidecars: string[] } {
  fs.writeFileSync(targetPath, glb);
  return { path: targetPath, bytes: glb.length, sidecars: writeRobloxMaps(glb, targetPath) };
}

export function exportObj(glb: Buffer, targetPath: string): { path: string; bytes: number; sidecars: string[] } {
  const decoded = decodeGeometry(glb);
  const base = path.basename(targetPath, path.extname(targetPath));
  const mtlPath = path.join(path.dirname(targetPath), `${base}.mtl`);
  const maps = writeSidecars(glb, targetPath);
  const robloxMaps = writeRobloxMaps(glb, targetPath);
  const lines: string[] = [
    "# StudioForge OBJ export",
    `# xatlas UVs and baked PBR maps; ${decoded.geometry.reduce((n, g) => n + g.indices.length / 3, 0)} triangles`,
    `mtllib ${base}.mtl`,
  ];
  let vertexBase = 1;
  let uvBase = 1;
  let normalBase = 1;
  for (let part = 0; part < decoded.geometry.length; part += 1) {
    const g = decoded.geometry[part];
    const count = g.positions.length / 3;
    for (let vertex = 0; vertex < count; vertex += 1) {
      lines.push(`v ${fmt(g.positions[vertex * 3])} ${fmt(g.positions[vertex * 3 + 1])} ${fmt(g.positions[vertex * 3 + 2])}`);
    }
    if (g.uvs) {
      for (let vertex = 0; vertex < count; vertex += 1) {
        lines.push(`vt ${fmt(g.uvs[vertex * 2])} ${fmt(g.uvs[vertex * 2 + 1])}`);
      }
    }
    if (g.normals) {
      for (let vertex = 0; vertex < count; vertex += 1) {
        lines.push(`vn ${fmt(g.normals[vertex * 3])} ${fmt(g.normals[vertex * 3 + 1])} ${fmt(g.normals[vertex * 3 + 2])}`);
      }
    }
    lines.push(`g part_${part + 1}`, `usemtl ${decoded.materialNames[g.material] ?? "StudioForge"}`);
    for (let index = 0; index < g.indices.length; index += 3) {
      const corners: string[] = [];
      for (let c = 0; c < 3; c += 1) {
        const vertex = g.indices[index + c] + 1;
        const uv = g.uvs ? `/${vertex - 1 + uvBase}` : "";
        const normal = g.normals ? `/${vertex - 1 + normalBase}` : "";
        corners.push(`${vertex + vertexBase - 1}${uv}${normal}`);
      }
      lines.push(`f ${corners.join(" ")}`);
    }
    vertexBase += count;
    if (g.uvs) uvBase += count;
    if (g.normals) normalBase += count;
  }
  fs.writeFileSync(targetPath, `${lines.join("\n")}\n`);
  const mtl = [
    "# StudioForge material",
    "newmtl StudioForge",
    "Ka 1 1 1",
    "Kd 1 1 1",
    "Ks 0.2 0.2 0.2",
    "Ns 80",
    "d 1",
    "illum 2",
    maps.albedo ? `map_Kd ${maps.albedo}` : "",
    maps.normal ? `map_Bump ${maps.normal}` : "",
    maps.normal ? `norm ${maps.normal}` : "",
    // Roblox splits the packed ORM into the grayscale maps SurfaceAppearance imports. The
    // OBJ material references those same files so a DCC round-trip does not lose roughness or
    // metalness when it cannot read the packed ORM convention.
    maps.orm ? `map_Pr ${base}_RoughnessMap.png` : "",
    maps.orm ? `map_Pm ${base}_MetalnessMap.png` : "",
    maps.emissive ? `map_Ke ${maps.emissive}` : "",
    "# Roughness and metalness are in the ORM sidecar: G = roughness, B = metalness.",
  ].filter(Boolean).join("\n");
  fs.writeFileSync(mtlPath, `${mtl}\n`);
  return {
    path: targetPath,
    bytes: fs.statSync(targetPath).size,
    sidecars: [mtlPath, ...Object.values(maps).filter((value): value is string => Boolean(value)).map((name) => path.join(path.dirname(targetPath), name)), ...robloxMaps],
  };
}

function fbxArray(values: ArrayLike<number>): string {
  return `*${values.length} {\n\t\t\ta: ${Array.from(values, fmt).join(",")}\n\t\t}`;
}

export function exportFbx(glb: Buffer, targetPath: string): { path: string; bytes: number; sidecars: string[] } {
  const decoded = decodeGeometry(glb);
  const maps = writeSidecars(glb, targetPath);
  const vertices: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const polygons: number[] = [];
  // FBX ByPolygonVertex data is expanded per corner, while UVs can use IndexToDirect. Keeping a
  // separate UV index is what prevents a later primitive from reading the first one's UVs.
  const polygonNormals: number[] = [];
  const uvIndexes: number[] = [];
  for (const g of decoded.geometry) {
    const base = vertices.length / 3;
    vertices.push(...g.positions);
    if (g.normals) normals.push(...g.normals);
    if (g.uvs) uvs.push(...g.uvs);
    for (let index = 0; index < g.indices.length; index += 3) {
      const a = base + g.indices[index];
      const b = base + g.indices[index + 1];
      const c = base + g.indices[index + 2];
      polygons.push(a, b, -c - 1);
      if (g.normals) polygonNormals.push(...g.normals.slice(g.indices[index] * 3, g.indices[index] * 3 + 3));
      if (g.normals) polygonNormals.push(...g.normals.slice(g.indices[index + 1] * 3, g.indices[index + 1] * 3 + 3));
      if (g.normals) polygonNormals.push(...g.normals.slice(g.indices[index + 2] * 3, g.indices[index + 2] * 3 + 3));
      if (g.uvs) uvIndexes.push(a, b, c);
    }
  }
  const materialName = decoded.materialNames[0] ?? "StudioForge";
  const textureBlock = (id: number, name: string, file: string, property: string): string => file ? `
	Texture: ${id}, "Texture::${name}", "" {
		Type: "TextureVideoClip"
		Version: 202
		TextureName: "Texture::${name}"
		FileName: "${file.replace(/\\/g, "/")}"
		RelativeFilename: "${file}"
		Properties70: {
			P: "UseMaterial", "bool", "", "", 1
		}
	}` : "";
  const connections = [
    'C: "OO",1,2',
    'C: "OO",2,0',
    'C: "OO",3,2',
  ];
  if (maps.albedo) connections.push('C: "OP",4,3, "DiffuseColor"');
  if (maps.normal) connections.push('C: "OP",5,3, "NormalMap"');
  const fbx = `; FBX 7.4.0 project file
; StudioForge mesh export. UVs and baked maps come from the GLB atlas.
FBXHeaderExtension: {
	FBXHeaderVersion: 1003
	FBXVersion: 7400
	Creator: "StudioForge Labs"
}
GlobalSettings: {
	Version: 1000
	Properties70: {
		P: "UpAxis", "int", "Integer", "",1
		P: "UpAxisSign", "int", "Integer", "",1
		P: "FrontAxis", "int", "Integer", "",2
		P: "FrontAxisSign", "int", "Integer", "",-1
		P: "CoordAxis", "int", "Integer", "",0
		P: "CoordAxisSign", "int", "Integer", "",1
	}
}
Objects: {
	Geometry: 1, "Geometry::StudioForgeMesh", "Mesh" {
		Vertices: ${fbxArray(vertices)}
		PolygonVertexIndex: ${fbxArray(polygons)}
		GeometryVersion: 124
${polygonNormals.length ? `		LayerElementNormal: 0 {
			Version: 101
			MappingInformationType: "ByPolygonVertex"
			ReferenceInformationType: "Direct"
			Normals: ${fbxArray(polygonNormals)}
		}` : ""}
${uvs.length ? `		LayerElementUV: 0 {
			Version: 101
			Name: "UVChannel_1"
			MappingInformationType: "ByPolygonVertex"
			ReferenceInformationType: "IndexToDirect"
			UV: ${fbxArray(uvs)}
			UVIndex: ${fbxArray(uvIndexes)}
		}` : ""}
		LayerElementMaterial: 0 {
			Version: 101
			MappingInformationType: "AllSame"
			ReferenceInformationType: "IndexToDirect"
			Materials: *1 { a: 0 }
		}
		Layer: 0 {
			Version: 100
			LayerElement: { Type: "LayerElementNormal", TypedIndex: 0 }
			LayerElement: { Type: "LayerElementUV", TypedIndex: 0 }
			LayerElement: { Type: "LayerElementMaterial", TypedIndex: 0 }
		}
	}
	Model: 2, "Model::StudioForgeModel", "Mesh" {
		Version: 232
		Properties70: {
			P: "Lcl Translation", "Lcl Translation", "", "A",0,0,0
		}
		Shading: true
	}
	Material: 3, "Material::${materialName}", "" {
		Version: 102
		ShadingModel: "phong"
		MultiLayer: 0
		Properties70: {
			P: "DiffuseColor", "Color", "", "A",1,1,1
			P: "SpecularColor", "Color", "", "A",0.2,0.2,0.2
			P: "Shininess", "Number", "", "A",60
		}
	}${textureBlock(4, "albedo", maps.albedo ?? "", "DiffuseColor")}${textureBlock(5, "normal", maps.normal ?? "", "NormalMap")}
}
Connections: {
${connections.map((line) => `\t${line}`).join("\n")}
}
`;
  fs.writeFileSync(targetPath, fbx);
  return {
    path: targetPath,
    bytes: Buffer.byteLength(fbx),
    sidecars: [...Object.values(maps).filter((value): value is string => Boolean(value)).map((name) => path.join(path.dirname(targetPath), name)), ...writeRobloxMaps(glb, targetPath)],
  };
}

export function exportModel(glb: Buffer, targetPath: string, format: ExportFormat): { path: string; bytes: number; sidecars: string[] } {
  if (format === "obj") return exportObj(glb, targetPath);
  if (format === "fbx") return exportFbx(glb, targetPath);
  // The GLB is self-contained, but the Roblox SurfaceAppearance maps are still written beside
  // it; report them so the save confirmation can point at the files the user needs to import.
  return exportGlb(glb, targetPath);
}
