/**
 * Roblox place/model reader for Forge 3D.
 *
 * This module has no Electron dependency, so the exact parser used by the app can be
 * tested with real .rbxm / .rbxlx files. rbx-dom handles both binary and XML files and
 * exposes the same instance tree Studio uses.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type ForgePart = {
  position: [number, number, number];
  size: [number, number, number];
  rotation: [[number, number, number], [number, number, number], [number, number, number]];
  color: [number, number, number];
  shape?: string;
};

export type ForgeScene = { name: string; parts: ForgePart[] };
export type ForgeExtract = { source: string; sourceId: string; scenes: ForgeScene[]; scripts: number; truncatedScenes: number };

type InstanceView = {
  referent: string;
  parent: string;
  children: string[];
  name: string;
  className: string;
  properties: Record<string, { [key: string]: unknown }>;
};
type Dom = {
  root: () => InstanceView;
  snapshot: () => { rootRef: string; instances: InstanceView[] };
};
type RbxDomModule = {
  readBinary: (data: Uint8Array) => Dom;
  readXml: (data: Uint8Array) => Dom;
  reflection: { isA: (className: string, superclassName: string) => boolean };
};

export const MAX_FORGE_FILES = 10_000;
// A single large place can contain thousands of separate models. Keep every assembly so a
// repeated folder import can actually accumulate toward the mission's scale; the batch-level
// file cap is the only intentional limit.
const MAX_SCENES_PER_FILE = 5_000;

let parser: RbxDomModule | null = null;
function rbx(): RbxDomModule {
  if (!parser) parser = require("rbx-dom") as RbxDomModule;
  return parser;
}

function vector3(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const out = [Number(value[0]), Number(value[1]), Number(value[2])];
  return out.every(Number.isFinite) ? out as [number, number, number] : null;
}

function matrix(value: unknown): ForgePart["rotation"] {
  const identity: ForgePart["rotation"] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  if (!Array.isArray(value) || value.length < 3) return identity;
  const rows = value.slice(0, 3);
  if (!rows.every((row) => Array.isArray(row) && row.length >= 3)) return identity;
  const out = rows.map((row) => row.slice(0, 3).map(Number));
  if (!out.every((row) => row.every(Number.isFinite))) return identity;
  return out as ForgePart["rotation"];
}

function colour(properties: Record<string, { [key: string]: unknown }>): [number, number, number] {
  // Studio names the property Color; older exports can expose Color3/Color3uint8.
  const rgb = vector3(
    properties.Color?.Color3uint8
    ?? properties.Color?.Color3
    ?? properties.Color3uint8?.Color3uint8
    ?? properties.Color3?.Color3,
  );
  if (!rgb) return [0.62, 0.62, 0.62];
  // Color3uint8 is bytes; Color3 is 0..1. Both appear in real files.
  const scale = Math.max(...rgb) > 1.01 ? 255 : 1;
  return [
    Math.max(0, Math.min(1, rgb[0] / scale)),
    Math.max(0, Math.min(1, rgb[1] / scale)),
    Math.max(0, Math.min(1, rgb[2] / scale)),
  ];
}

function partFrom(view: InstanceView): ForgePart | null {
  const properties = view.properties;
  const cframe = properties.CFrame?.CFrame as { position?: unknown; orientation?: unknown } | undefined;
  const position = vector3(cframe?.position) ?? vector3(properties.Position?.Vector3);
  const size = vector3(properties.Size?.Vector3);
  if (!position || !size) return null;
  if (size.some((value) => value < 0.02 || value > 2_000)) return null;
  const transparency = Number(properties.Transparency?.number ?? properties.Transparency?.float ?? 0);
  if (transparency > 0.92) return null;
  const result: ForgePart = {
    position,
    size,
    rotation: matrix(cframe?.orientation),
    color: colour(properties),
  };
  const shape = properties.Shape?.Enum;
  if (shape !== undefined && shape !== null) result.shape = String(shape);
  return result;
}

function isPart(className: string): boolean {
  try {
    return rbx().reflection.isA(className, "BasePart");
  } catch {
    return /^(Part|WedgePart|CornerWedgePart|TrussPart|MeshPart|UnionOperation|NegativePart|CylinderPart|BallPart)$/i.test(className);
  }
}

/** The nearest Model/Tool/Accessory that owns a part, or its folder/root for loose parts. */
function assemblyOf(view: InstanceView, byRef: Map<string, InstanceView>): InstanceView {
  let current = view;
  let parent = byRef.get(current.parent);
  while (parent && parent.className !== "Workspace" && parent.className !== "DataModel") {
    // Stop at the nearest real assembly. A folder can hold a chair and a table as two
    // separate scenes; walking through it used to merge every child model into one.
    if (parent.className === "Model" || parent.className === "Tool" || parent.className === "Accessory") return parent;
    current = parent;
    parent = byRef.get(current.parent);
  }
  // Loose parts belong to their container, not to a single-part scene. A toolbox model
  // stays its own assembly because its parent is the file root, not Workspace.
  if (parent?.className === "Workspace" || parent?.className === "DataModel") {
    return current === view ? parent : current;
  }
  return current;
}

export function parseRbxFile(file: string): ForgeExtract {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 8) throw new Error("the file is empty");
  // Both formats start with "<roblox". The binary header is `<roblox!`, while XML
  // uses `<roblox ` or an XML declaration. Extension wins for a file with no header.
  const head = bytes.subarray(0, 64).toString("latin1");
  const xml = /\.(rbxlx|rbxmx)$/i.test(file) || /^\s*<\?xml|^<roblox\s/.test(head);
  const dom = xml ? rbx().readXml(bytes) : rbx().readBinary(bytes);
  const views = dom.snapshot().instances;
  const byRef = new Map(views.map((view) => [view.referent, view]));
  const groups = new Map<string, { name: string; parts: ForgePart[] }>();
  let scripts = 0;
  for (const view of views) {
    if (/^(Script|LocalScript|ModuleScript)$/.test(view.className)) scripts += 1;
    if (!isPart(view.className)) continue;
    const part = partFrom(view);
    if (!part) continue;
    const assembly = assemblyOf(view, byRef);
    const key = assembly.referent;
    const stem = path.basename(file).replace(/\.[^.]+$/, "");
    const name = assembly.className === "Workspace" || assembly.className === "DataModel"
      ? stem
      : assembly.name || stem;
    const group = groups.get(key) ?? { name, parts: [] };
    if (group.parts.length < 450) group.parts.push(part);
    groups.set(key, group);
  }
  const stem = path.basename(file).replace(/\.[^.]+$/, "");
    const assemblies = [...groups.values()].filter((group) => group.parts.length >= 3);
  const scenes = assemblies
    .slice(0, MAX_SCENES_PER_FILE)
    .map((group) => ({ name: group.name || stem, parts: group.parts }));

  if (!scenes.length) throw new Error("no assembly with at least three visible parts");
  const sourceId = crypto.createHash("sha1").update(path.resolve(file).toLowerCase()).digest("hex").slice(0, 16);
  return {
    source: path.basename(file),
    sourceId,
    scenes,
    scripts,
    truncatedScenes: Math.max(0, assemblies.length - scenes.length),
  };
}

export function collectRbxFiles(targets: string[], max = MAX_FORGE_FILES): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  const walk = (target: string, depth: number): void => {
    if (files.length >= max || depth > 5) return;
    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch {
      return;
    }
    if (stat.isDirectory()) {
      let names: string[] = [];
      try {
        names = fs.readdirSync(target).slice(0, 5_000);
      } catch {
        return;
      }
      for (const name of names) walk(path.join(target, name), depth + 1);
      return;
    }
    if (!/\.(rbxl|rbxlx|rbxm|rbxmx)$/i.test(target)) return;
    const key = path.resolve(target).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    files.push(target);
  };
  for (const target of targets) walk(target, 0);
  return files;
}
