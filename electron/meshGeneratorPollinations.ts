/**
 * Real text-to-3D: Pollinations routes the prompt to a generative mesh model (Rodin 2.5) and
 * returns a textured GLB. The model actually builds the geometry and textures, so the result
 * is not assembled from templates. It works without a key; a key raises the free limits and
 * spends that account's pollen.
 */
const API = "https://gen.pollinations.ai";
export const POLLINATIONS_MESH_MODEL = "hyper3d/rodin-2.5";
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const MAX_GLB_BYTES = 100 * 1024 * 1024;

export type PollinationsProgress = { stage: string; progress: number; message: string };

export type PollinationsDependencies = {
  fetchImpl?: typeof fetch;
  onProgress?: (progress: PollinationsProgress) => void;
  /** Unused by callers, but lets a test keep the request wait bounded. */
  timeoutMs?: number;
};

function errorText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const body = value as { error?: unknown; message?: unknown; detail?: unknown };
  if (typeof body.message === "string") return body.message;
  if (typeof body.detail === "string") return body.detail;
  if (typeof body.error === "string") return body.error;
  if (body.error && typeof body.error === "object") {
    const nested = body.error as { message?: unknown };
    if (typeof nested.message === "string") return nested.message;
  }
  return "";
}

/** A GLB starts with the four ASCII bytes "glTF" and carries version 2; anything else is an error page. */
export function isGlb(bytes: Uint8Array): boolean {
  if (bytes.length < 20) return false;
  if (bytes[0] !== 0x67 || bytes[1] !== 0x6c || bytes[2] !== 0x54 || bytes[3] !== 0x46) return false;
  return bytes[4] === 2 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 0;
}

/** The stages shown while one long request runs; the percentage creeps so the bar does not sit still. */
const STAGES: Array<{ at: number; message: string }> = [
  { at: 18, message: "The 3D model is blocking out the shape…" },
  { at: 32, message: "Sculpting surfaces from the prompt…" },
  { at: 50, message: "Adding detail and projecting textures…" },
  { at: 68, message: "Finishing the mesh and checking the GLB…" },
];

export async function generatePollinationsMesh(
  input: { apiKey?: string; prompt: string; model?: string },
  dependencies: PollinationsDependencies = {},
): Promise<Buffer> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error("Describe the 3D model you want to create.");
  if (prompt.length > 1_024) throw new Error("The generative model accepts up to 1,024 characters; shorten the description.");
  const key = (input.apiKey ?? "").trim();
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const report = (stage: string, progress: number, message: string) => dependencies.onProgress?.({ stage, progress, message });
  const model = input.model ?? POLLINATIONS_MESH_MODEL;
  const url = `${API}/3d/${encodeURIComponent(prompt)}?model=${encodeURIComponent(model)}`;
  const headers: Record<string, string> = { Accept: "model/gltf-binary, application/json;q=0.8" };
  if (key) headers.Authorization = `Bearer ${key}`;

  report("start", 6, "Sending the prompt to the 3D model…");

  // One request builds the whole mesh, which takes a minute or two. A light ticker keeps the
  // progress message honest about what is happening instead of freezing at the first step.
  let tick = 0;
  const ticker = dependencies.onProgress
    ? setInterval(() => {
        const stage = STAGES[Math.min(tick, STAGES.length - 1)];
        tick += 1;
        report("generating", stage.at + Math.min(tick, 8), stage.message);
      }, 7_000)
    : null;

  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(dependencies.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error("The 3D model is taking longer than five minutes. Try again; identical prompts are cached, so a finished result is not charged twice.");
    }
    throw new Error(`Could not reach the 3D service: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (ticker) clearInterval(ticker);
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error(key
      ? "The 3D service rejected that Pollinations key. Check it at enter.pollinations.ai/keys, or remove the key to use the free pool."
      : "The 3D service needs a Pollinations API key for new prompts. Create a free key at enter.pollinations.ai/keys and paste it under Settings.");
  }
  if (response.status === 402) {
    throw new Error("This Pollinations account is out of pollen. Add pollen or remove the key to use the free pool.");
  }
  if (response.status === 429) {
    throw new Error(key
      ? "This Pollinations key is rate-limited right now. Wait a minute, then try the same prompt again."
      : "The free 3D pool is busy right now. Wait a minute and try the same prompt again, or add a Pollinations key for a larger allowance.");
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`The 3D service could not generate that model (HTTP ${response.status})${detail ? `: ${detail.slice(0, 200)}` : "."}`);
  }

  const type = (response.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("application/json") || type.includes("text/")) {
    const body = await response.json().catch(() => null);
    throw new Error(`The 3D service returned an error instead of a mesh${errorText(body) ? `: ${errorText(body)}` : "."}`);
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_GLB_BYTES) {
    throw new Error("The generated model is larger than the 100 MB limit.");
  }
  report("download", 88, "Downloading the textured GLB…");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_GLB_BYTES) throw new Error("The generated model is larger than the 100 MB limit.");
  if (!isGlb(bytes)) throw new Error("The 3D service returned data that is not a GLB mesh. Try a different prompt.");
  report("done", 100, "The textured GLB is ready to save.");
  return bytes;
}
