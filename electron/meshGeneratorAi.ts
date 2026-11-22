import { buildGeneratedMeshGlb, type LocalMeshDetail, type LocalMeshResult } from "./meshGeneratorLocal";
import type { SubjectReference } from "./reference";

/**
 * Turns a prompt (plus a researched reference) into a described scene of primitives.
 * The text model runs through Pollinations' keyless OpenAI-compatible endpoint; the
 * geometry itself is still built locally by buildGeneratedMeshGlb, so nothing generated
 * by the model is executed and every part is validated before it reaches the viewport.
 */

const API = "https://text.pollinations.ai/openai";
/** The fast model answers in seconds; the reasoning model can spend the whole budget thinking. */
const MODEL = "openai-fast";
const MAX_TOKENS = 4_500;
const TIMEOUT_MS = 90_000;

export type MeshDesign = {
  scene: unknown;
  built: LocalMeshResult;
  model: string;
  attempts: number;
};

export type MeshDesignDependencies = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const SYSTEM = `You are a 3D sculptor. Turn the subject into a connected scene of primitive meshes and return ONLY compact JSON:
{"parts":[{"n":"body","s":"sphere","d":[8,3,4],"p":[0,3,0],"c":[0.6,0.8,1]} , ...]}

Keys: n name, s shape, d size [width,height,depth] in studs (0.05-30), p position [x,y,z] (-30..30; y=0 is the ground, centre x/z at 0), c color [r,g,b] 0..1. Optional: rot [x,y,z] degrees, mir "x". Do not name a material or finish: the surface material is generated for this build from the subject and reference.
Shapes: box, sphere, cylinder, cone, wedge, ring, frustum, beam, capsule, profile, extrusion.
beam: from [x,y,z], to [x,y,z], radius. profile: profile [[height,radius],...] plus d, height -0.5..0.5, radius 0..0.5. extrusion: outline [[x,y],...] plus d, each coordinate -0.5..0.5.

Rules:
1. Use 14 to 20 parts. Every part must touch or overlap another; no ground plane, no text, no floating pieces. Keep JSON compact, one line, no spaces.
If a Revision brief is provided, this is a second pass: return a complete improved scene that fixes that critique, not a diff or commentary.
2. Build exactly the subject asked for, never a generic stand-in. If the prompt names an axolotl, give it a flat salamander head, four legs, a finned tail and external feathery gills; if it names a chest, give it a lid, body, metal bands and a lock.
3. Use the web reference for anatomy, proportions and colours, and include the features it describes. If the reference names a colour, use it instead of inventing one.
4. Build the whole silhouette first, then the distinctive features. Use beams for limbs/handles/cables, spheres for heads/joints/eyes, cylinders for trunks/wheels/limbs, wedges for roofs/blades/beaks, profile for curved vessels/horns, extrusion for flat fins/leaves/plates.
5. A beam MUST have from and to; an extrusion MUST have outline. If you cannot provide those, use a cylinder or wedge instead. Use mir:"x" for paired fins, legs, wings or handles instead of repeating the part.
6. Creature: real body plan and only its actual features. Object: real structure, openings and construction.
7. Roblox scale: simple readable forms, deliberate colours, no hundreds of tiny pieces.`;

function userPrompt(prompt: string, reference: SubjectReference | null, detail: LocalMeshDetail, feedback?: string): string {
  const ref = reference
    ? `Web reference (${reference.source}: ${reference.title}${reference.description ? ` — ${reference.description}` : ""}):\n${reference.extract}${reference.url ? `\nSource: ${reference.url}` : ""}`
    : "No web reference was found. Use accurate real-world knowledge of the subject.";
  return `Create a 3D model of exactly this subject: ${prompt}\n\n${ref}\n\n` +
    `Detail level: ${detail}. Use the reference's anatomy and colours. ` +
    (feedback ? `Revision brief: ${feedback}\n` : "") +
    `Return compact JSON now with 14-20 connected parts.`;
}

/**
 * Keeps every complete part from a response that was cut off mid-part by the model's
 * output limit, then closes the array. A truncated last part is dropped, not guessed at.
 */
export function salvageScene(content: string): string | null {
  const partsKey = content.indexOf('"parts"');
  if (partsKey < 0) return null;
  const open = content.indexOf("[", partsKey);
  if (open < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let lastClosed = -1;
  for (let index = open + 1; index < content.length; index += 1) {
    const character = content[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') { inString = true; continue; }
    if (character === "{" || character === "[") depth += 1;
    else if (character === "}" || character === "]") {
      // The scan starts inside the parts array, so a complete top-level part closes at depth 1.
      if (character === "}" && depth === 1) lastClosed = index;
      depth -= 1;
    }
  }
  if (lastClosed < 0) return null;
  return `${content.slice(0, open + 1)}${content.slice(open + 1, lastClosed + 1)}]}`;
}

/** Extracts the first complete JSON object even when a model wraps it in prose or fences. */
export function parseScene(content: string): unknown {
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return a JSON scene.");
  const slice = content.slice(start, end + 1);
  const clean = (value: string) => value
    // Text models occasionally add a trailing comma, omit a comma between two array
    // numbers, or put a raw newline inside a string. Repair those local mistakes.
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/,\s*([}\]])/g, "$1")
    .replace(/(\d)\s+(-?\d)/g, "$1, $2")
    .replace(/\bNaN\b/g, "0")
    .replace(/\bundefined\b/g, "0");
  try {
    return JSON.parse(slice);
  } catch {
    try {
      return JSON.parse(clean(slice));
    } catch {
      // The free model can stop at its output limit mid-part. Keep the complete parts
      // it did finish so a useful model still reaches the viewport.
      const salvaged = salvageScene(slice);
      if (!salvaged) throw new Error("The model did not return usable JSON.");
      try {
        return JSON.parse(clean(salvaged));
      } catch {
        throw new Error("The model returned a scene that could not be read. Try again.");
      }
    }
  }
}

/** A rate-limited or rejected response should read like advice, not a raw HTTP dump. */
function responseError(status: number, detail: string): string {
  if (status === 402 || status === 429) {
    const retry = /retry after (\d+)\s*s/i.exec(detail)?.[1];
    return `The free AI designer allows one request every 30 seconds. Wait ${retry ?? 30} seconds, then press Build mesh again.`;
  }
  if (status === 401 || status === 403) return "The free AI designer rejected the request. Try again in a minute.";
  if (status === 400 && /token limit/i.test(detail)) {
    return "The AI designer ran out of room while planning this mesh. Try a simpler prompt or the Local engine.";
  }
  return `The AI designer could not answer (HTTP ${status})${detail ? `: ${detail.slice(0, 160)}` : "."}`;
}

type ScenePart = Record<string, unknown>;

const SHAPES = ["box", "sphere", "cylinder", "cone", "wedge", "ring", "frustum", "beam", "capsule", "profile", "extrusion"];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function numbers(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const clean = value.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
  return clean.length === value.length ? clean : null;
}

/** Fits a model's numbers into the builder's range instead of rejecting the whole scene. */
function fitVector(part: ScenePart, names: string[], min: number, max: number): void {
  for (const name of names) {
    const value = numbers(part[name]);
    if (value && value.length === 3) {
      part[name] = value.map((number) => clamp(number, min, max));
      return;
    }
  }
}

function fitColor(part: ScenePart): void {
  for (const name of ["color", "colour", "c"]) {
    const value = numbers(part[name]);
    if (value && value.length >= 3) {
      // Accept RGBA and 0-255 palettes as well as the 0-1 palette the prompt asks for.
      part[name] = value.slice(0, 3).map((number) => clamp(number > 1.5 ? number / 255 : number, 0, 1));
      for (const other of ["color", "colour", "c"]) if (other !== name) delete part[other];
      return;
    }
    delete part[name];
  }
  // A missing or unreadable colour must not throw away an otherwise valid part.
  delete part.color;
  delete part.colour;
  part.c = [0.65, 0.65, 0.65];
}

function fitOutline(part: ScenePart): void {
  // A fin or gill is still useful as a generic leaf when the designer forgets its outline.
  const fallback: Array<[number, number]> = [[0, -0.5], [0.35, 0], [0, 0.5], [-0.35, 0]];
  if (!Array.isArray(part.outline)) {
    part.outline = fallback;
    return;
  }
  const points: Array<[number, number]> = [];
  for (const rawPoint of part.outline) {
    const point = numbers(rawPoint);
    if (!point || point.length !== 2) continue;
    const [x, y] = point;
    const last = points[points.length - 1];
    if (last && Math.hypot(x - last[0], y - last[1]) < 1e-6) continue;
    points.push([x, y]);
  }
  if (points.length > 2 && Math.hypot(points[0][0] - points[points.length - 1][0], points[0][1] - points[points.length - 1][1]) < 1e-6) {
    points.pop();
  }
  // Drop collinear corners: the extrusion builder rejects them, and they add nothing.
  let changed = true;
  while (changed && points.length > 3) {
    changed = false;
    for (let index = 0; index < points.length; index += 1) {
      const previous = points[(index + points.length - 1) % points.length];
      const current = points[index];
      const next = points[(index + 1) % points.length];
      const cross = (current[0] - previous[0]) * (next[1] - current[1]) - (current[1] - previous[1]) * (next[0] - current[0]);
      if (Math.abs(cross) < 1e-6) {
        points.splice(index, 1);
        changed = true;
        break;
      }
    }
  }
  if (points.length < 3) {
    part.outline = fallback;
    return;
  }
  const largest = Math.max(...points.flatMap(([x, y]) => [Math.abs(x), Math.abs(y)]));
  const scale = largest > 0.49 ? 0.49 / largest : 1;
  part.outline = points.map(([x, y]) => [x * scale, y * scale]);
}

function fitProfile(part: ScenePart): void {
  if (!Array.isArray(part.profile)) return;
  const points: Array<[number, number]> = [];
  for (const rawPoint of part.profile) {
    const point = numbers(rawPoint);
    if (!point || point.length !== 2) continue;
    points.push([point[0], Math.abs(point[1])]);
  }
  if (points.length < 2) return;
  const heights = points.map(([height]) => height);
  const minimum = Math.min(...heights);
  const span = Math.max(...heights) - minimum;
  if (span < 1e-6) return;
  let normalized = points.map(([height, radius]) => [((height - minimum) / span) - 0.5, radius] as [number, number]);
  // The builder requires strictly rising heights; merge points at the same height.
  normalized = normalized.filter((point, index) => index === 0 || point[0] - normalized[index - 1][0] > 1e-4);
  normalized.sort((a, b) => a[0] - b[0]);
  normalized[0][0] = -0.5;
  normalized[normalized.length - 1][0] = 0.5;
  const largest = Math.max(...normalized.map(([, radius]) => radius));
  const scale = largest > 0.49 ? 0.49 / largest : 1;
  part.profile = normalized.map(([height, radius]) => [height, radius * scale]);
}

/**
 * Normalizes a scene to the builder's contract. The AI is asked to follow it, but a single
 * out-of-range corner should not throw away an otherwise good model.
 */
export function normalizeScene(raw: unknown): { parts: ScenePart[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("The model did not return a scene object.");
  const scene = raw as { parts?: unknown };
  if (!Array.isArray(scene.parts) || scene.parts.length < 1) throw new Error("The model did not return any model parts.");
  let parts = scene.parts.slice(0, 32).map((rawPart) => {
    if (!rawPart || typeof rawPart !== "object" || Array.isArray(rawPart)) return rawPart;
    const part = { ...(rawPart as ScenePart) };
    const shape = part.shape ?? part.kind ?? part.s;
    if (typeof shape === "string" && !SHAPES.includes(shape)) part.shape = "box";
    const mirror = part.mirror ?? part.mir;
    if (mirror !== undefined && mirror !== "x") { delete part.mirror; delete part.mir; }
    // Materials are generated per build, not chosen by the designer. Strip any stock finish or
    // surface key so an old model's response cannot reintroduce wood/rock/metal presets.
    delete part.material;
    delete part.mat;
    delete part.surface;
    delete part.f;
    if (shape === "beam") {
      fitVector(part, ["from", "start"], -30, 30);
      fitVector(part, ["to", "end"], -30, 30);
      if (typeof part.radius === "number" && Number.isFinite(part.radius)) part.radius = clamp(part.radius, 0.03, 15);
    } else {
      fitVector(part, ["size", "dimensions", "d"], 0.05, 30);
      fitVector(part, ["position", "pos", "p"], -30, 30);
    }
    fitColor(part);
    fitVector(part, ["rotation", "rot"], -360, 360);
    if (shape === "extrusion") fitOutline(part);
    if (shape === "profile") fitProfile(part);
    return part;
  });
  // Mirroring doubles a part on the builder; keep the total within its 32-part ceiling.
  let mirrored = 0;
  parts = parts.filter((part) => {
    const isRecord = !!part && typeof part === "object" && !Array.isArray(part);
    const record = isRecord ? part as ScenePart : null;
    const count = record && (record.mirror ?? record.mir) === "x" ? 2 : 1;
    if (mirrored + count > 32) return false;
    mirrored += count;
    return true;
  });
  return { parts: rescaleParts(parts) };
}

/**
 * The designer sometimes writes in its own small units. Bring a tiny model up to a
 * Roblox-sized prop and a giant one down, without touching models already in range.
 */
function rescaleParts(parts: ScenePart[]): ScenePart[] {
  const low: [number, number, number] = [Infinity, Infinity, Infinity];
  const high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const bounds = (center: number[], size: number[]) => {
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Math.min(low[axis], center[axis] - size[axis] / 2);
      high[axis] = Math.max(high[axis], center[axis] + size[axis] / 2);
    }
  };
  for (const part of parts) {
    if (!part || typeof part !== "object" || Array.isArray(part)) continue;
    const item = part as ScenePart;
    const shape = item.shape ?? item.kind ?? item.s;
    if (shape === "beam") {
      const from = numbers(item.from ?? item.start);
      const to = numbers(item.to ?? item.end);
      if (from && to) {
        bounds([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2], [Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1]), Math.abs(to[2] - from[2])]);
      }
      continue;
    }
    const center = numbers(item.p ?? item.position ?? item.pos) ?? [0, 0, 0];
    const size = numbers(item.d ?? item.size ?? item.dimensions) ?? [1, 1, 1];
    bounds(center, size);
  }
  if (!Number.isFinite(low[0])) return parts;
  const span = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  const factor = span < 4.5 ? 8.5 / Math.max(span, 0.1) : span > 26 ? 18 / span : 1;
  if (Math.abs(factor - 1) < 0.01) return parts;
  return parts.map((part) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return part;
    const item = { ...(part as ScenePart) };
    for (const key of ["d", "size", "dimensions"]) {
      const value = numbers(item[key]);
      if (value) item[key] = value.map((number) => number * factor);
    }
    for (const key of ["p", "position", "pos", "from", "start", "to", "end"]) {
      const value = numbers(item[key]);
      if (value) item[key] = value.map((number) => number * factor);
    }
    if (typeof item.radius === "number" && Number.isFinite(item.radius)) item.radius *= factor;
    return item;
  });
}

/** Builds as much of the scene as the strict builder accepts, dropping only broken details. */
function buildTolerant(raw: unknown, detail: LocalMeshDetail): LocalMeshResult {
  const scene = normalizeScene(raw);
  let parts = scene.parts;
  const dropped: string[] = [];
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const built = buildGeneratedMeshGlb({ parts }, detail);
      if (dropped.length) {
        built.warnings = [...(built.warnings ?? []), `Skipped ${dropped.length} detail part(s) that could not be built: ${dropped.join(", ")}.`];
      }
      return built;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const index = Number(/^Part (\d+)/.exec(message)?.[1]) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= parts.length) throw error;
      const part = parts[index];
      const name = part && typeof part === "object" && !Array.isArray(part) && typeof (part as ScenePart).name === "string"
        ? String((part as ScenePart).name)
        : `Part ${index + 1}`;
      dropped.push(name.slice(0, 30));
      parts = parts.filter((_, position) => position !== index);
      if (parts.length < 3) break;
    }
  }
  throw new Error("The AI scene had too many invalid parts. Try again with a simpler description.");
}

export async function designMeshScene(
  input: { prompt: string; reference?: SubjectReference | null; detail: LocalMeshDetail; feedback?: string },
  dependencies: MeshDesignDependencies = {},
): Promise<MeshDesign> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error("Describe the 3D model you want to create.");
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const timeoutMs = dependencies.timeoutMs ?? TIMEOUT_MS;
  const messages: Array<{ role: "system" | "user"; content: string }> = [
    { role: "system", content: SYSTEM },
    { role: "user", content: userPrompt(prompt, input.reference ?? null, input.detail, input.feedback) },
  ];

  let response: Response;
  try {
    response = await fetchImpl(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: MODEL,
        messages,
        temperature: 0.5,
        max_tokens: MAX_TOKENS,
        reasoning_effort: "low",
        // JSON mode stops the model adding prose before or after the scene.
        response_format: { type: "json_object" },
      }),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error("The AI designer took too long to answer. Try again, or use the Local engine.");
    }
    throw new Error(`Could not reach the AI designer: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(responseError(response.status, detail));
  }
  const body = await response.json().catch(() => null) as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
  } | null;
  const content = body?.choices?.[0]?.message?.content;
  if (!content) throw new Error("The AI designer returned an empty answer. Try again in a minute.");

  const scene = parseScene(content);
  const built = buildTolerant(scene, input.detail);
  return { scene, built, model: body?.model || MODEL, attempts: 1 };
}
