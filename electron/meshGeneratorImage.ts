import { createHash } from "node:crypto";
import { isGlb } from "./meshGeneratorPollinations";
import type { MeshBrief } from "./meshUnderstanding";
import type { SubjectReference } from "./reference";
import { addTextureToGlb, decodeImage, encodeTextureMaps, estimateFrontAngle, projectTexture, removeImageBackground, removeWatermark, simplifyGlbToBudget, storedFrontAngle, tintMesh, wantsCleanBody } from "./meshTexture";
import { chooseReference, referenceFitsBrief, scoreReference } from "./referenceChoice";

/**
 * Keyless text-to-3D: a reference image is painted from the prompt, then a public TripoSR
 * Space reconstructs a real textured mesh from that image. No API key is involved. The
 * returned GLB is normalised to Roblox studs so the viewport and Studio see the same size.
 */

const IMAGE_API = "https://image.pollinations.ai/prompt";
const SPACE = "https://werecooking2-dust3r-triposr.hf.space";
const API_PREFIX = "/gradio_api";
const MAX_GLB_BYTES = 100 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 120_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const PREPROCESS_TIMEOUT_MS = 120_000;
const GENERATE_TIMEOUT_MS = 360_000;
const RETRY_DELAYS_MS = [1_500, 3_000];

function errorDescription(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : "";
  return `${error.name}: ${error.message}${cause}`;
}

/**
 * Node reports a remote body that is cut off as `TypeError: terminated`, sometimes with a
 * socket cause. That is worth retrying; an HTTP rejection or a bad payload is not.
 */
export function isTransientConnectionError(error: unknown): boolean {
  return /terminated|fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket|network|UND_ERR|other side closed|premature close/i.test(errorDescription(error));
}

function waitForRetry(attempt: number, signal?: AbortSignal): Promise<void> {
  const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(resolve, delay);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(abortError());
    }, { once: true });
  });
}

function abortError(): Error {
  const error = new Error("Build stopped.");
  error.name = "AbortError";
  return error;
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
}

export type ImageMeshProgress = { stage: string; progress: number; message: string };

export type ReferenceChoice = {
  bytes: Buffer;
  mimeType: string;
  painted: boolean;
  compared: number;
  selected: string;
};

export type ImageMeshDependencies = {
  fetchImpl?: typeof fetch;
  onProgress?: (progress: ImageMeshProgress) => void;
  timeoutMs?: number;
  spaceUrl?: string;
  /** Stops reference painting/downloading promptly when the user stops the build. */
  signal?: AbortSignal;
  /** A reference photo to sculpt directly instead of painting one. */
  referenceImage?: { bytes: Buffer; mimeType: string };
};

type GradioFile = {
  path: string;
  url?: string;
  size?: number | null;
  orig_name?: string;
  mime_type?: string | null;
  is_stream?: boolean;
  meta?: { _type: string };
};

function report(dependencies: ImageMeshDependencies, stage: string, progress: number, message: string) {
  dependencies.onProgress?.({ stage, progress, message });
}

/** A stylised or re-coloured request needs a painted reference, not the encyclopedic photo. */
function prefersPainted(prompt: string): boolean {
  return /\b(pink|red|orange|yellow|green|blue|purple|violet|black|white|gold|silver|brown|neon|rainbow|cartoon|anime|chibi|stylized|stylised|low[- ]poly|pixel|blocky|toy|minifig|plush|abstract|surreal|cyberpunk|steampunk|realistic|photorealistic)\b/i.test(prompt);
}

async function referencePhoto(
  reference: SubjectReference | null,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; mimeType: string } | null> {
  const raw = reference?.image;
  if (!raw) return null;
  if (signal?.aborted) throw abortError();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // Only follow the public Wikimedia image host; a reference URL is not an SSRF vector.
  if (url.protocol !== "https:" || !/(^|\.)wikimedia\.org$/i.test(url.hostname)) return null;
  try {
    const response = await fetchImpl(url.toString(), {
      headers: { "User-Agent": "StudioForgeAI/0.1 (mesh reference image)", Accept: "image/jpeg,image/png,image/webp" },
      signal: requestSignal(signal, timeoutMs),
    });
    if (!response.ok) return null;
    const mimeType = (response.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim();
    if (!mimeType.startsWith("image/")) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 500 || bytes.length > 20 * 1024 * 1024) return null;
    return { bytes, mimeType };
  } catch {
    return null;
  }
}

export function imagePrompt(prompt: string, reference: SubjectReference | null, brief: MeshBrief | null = null): string {
  const title = reference?.source === "Wikipedia" && !prompt.toLowerCase().includes(reference.title.toLowerCase())
    ? ` (${reference.title})`
    : "";
  const sourceText = `${prompt} ${reference?.title ?? ""} ${reference?.extract ?? ""}`;
  // “John Pork” and “virtual influencer” pull the painter toward a human portrait. For an
  // animal-headed humanoid, describe the creature itself and explicitly reject a costume. A
  // generic pig-headed prompt must keep whatever clothing the user typed; only the named
  // character gets his canonical outfit.
  const johnPork = /\b(?:jhon|john)\s+pork\b/i.test(sourceText);
  const pigman = /\b(?:pigman|pig[- ]?man|pig[- ]?headed|pig[- ]?head|anthropomorphic pig|jhon pork|john pork)\b/i.test(sourceText);
  const subject = johnPork
    ? "John Pork, the internet pig-man character: a realistic anthropomorphic pig head with blue eyes attached to a human male body, wearing a red flannel shirt over a grey T-shirt, blue jeans and grey shoes, holding a smartphone, not a mask, not a costume, not holding a pig head, not a human with pig ears"
    : pigman
      ? `Anthropomorphic pig man character: a realistic pig head with a pig snout and pig ears attached to a human male body, no human face, fully dressed as described in this request: ${prompt}. Not a mask, not a costume, not holding a pig head, not a human with pig ears`
      : prompt;
  const displaySubject = subject.replace(/^(?:a|an|the)\s+/i, "").trim();
  const details = !brief && reference?.extract
    ? ` Subject details: ${reference.extract.replace(/\bvirtual influencer\b/gi, "character").slice(0, 180)}`
    : "";
  const humanoid = brief
    ? brief.category === "Character"
    : !!reference && /\b(?:man|woman|person|human|character)\b/i.test(sourceText);
  const creature = brief
    ? brief.category === "Creature"
    : !!reference && /\b(?:animal|creature|beast|mob)\b/i.test(sourceText);
  const quadruped = brief?.quadruped === true;
  // “A horse head sculpture” or “a fox mask” is a close-up, not a full four-legged animal.
  const portrait = !quadruped && /\b(?:head|bust|portrait|mask)\b/i.test(prompt) && !/\b(?:full[- ]body|whole body)\b/i.test(prompt);
  const presentation = portrait
    ? "Close-up head-and-neck reference, entire head in frame, clear face and ears, camera close but not cropped, not a full body, not a character sheet, no scenery, no cast shadow, plain seamless background."
    : quadruped
      ? "Full body animal reference, head to tail, all four legs visible and separated, standing square, direct side profile, entire animal in frame, camera pulled back, wide framing, not a portrait, not a bust, not cropped, no rider, no saddle, no bridle, no harness, no blanket, no cast shadow, no ground shadow, plain seamless background."
      : humanoid
        ? "Full body character reference, head to shoes, entire figure visible, camera pulled back, wide framing, not a portrait, not a bust, not cropped at the waist."
        : creature
          ? "Full body animal reference, head to tail, entire animal visible, camera pulled back, wide framing, not a portrait, not a bust, not cropped, no scenery, no cast shadow, plain seamless background."
          : "Whole object reference, complete silhouette, not cropped.";
  const category = brief?.category ?? "";
  const view = portrait
    ? "close-up head-and-neck, entire head in frame"
    : quadruped
      ? "direct side profile, all four feet flat on the ground and all four legs clearly separated"
      : humanoid
        ? "full body from head to shoes, three-quarter front view"
        : category === "Weapon"
          ? "clean side view, entire blade and handle in frame"
          : category === "Vessel"
            ? "three-quarter view with the handle and opening visible"
            : category === "Building" || category === "Vehicle"
              ? "three-quarter front view"
              : "three-quarter view";
  const designBrief = brief
    ? ` Design brief: ${brief.identity}${brief.category === "Character" ? ` ${brief.construction.slice(0, 3).join(" ")}` : ""}`
    : "";
  const finish = brief?.style && brief.style !== "clean stylized game asset" ? brief.style : "clean product photograph";
  // A short scene description is followed far more reliably than a wall of framing rules.
  // Quadrupeds get one concrete side-on full-body shot; the long reference brief made the free
  // painter return head-and-neck portraits, which TripoSR then sculpted as a bust.
  if (quadruped) {
    const concise = `A full-body ${displaySubject} standing square on all four legs, all four feet flat on the ground, direct side profile, entire animal from nose to tail in frame, all four legs clearly separated and vertical, plain seamless light grey studio background, soft even lighting, no cast shadow, single subject, no rider, no saddle, no bridle, no harness, no blanket, no text, no watermark. ${finish}, sharp focus, complete silhouette.`;
    return concise.replace(/\s+/g, " ").trim();
  }
  // A prop reference is a product photograph, not a character sheet or poster. The painter
  // follows this short framing far more reliably than a long design brief; the brief's extra
  // construction prose made it invent a scene around the object.
  if (!humanoid && !creature && !portrait) {
    const concise = `Whole object reference. A single complete ${displaySubject}${title}, ${view}, entire subject in frame, complete silhouette, not cropped, camera pulled back, wide empty margin around the entire object. One subject only, no hand, no stand, no extra objects. Neutral light grey studio background, even soft key and fill, no dramatic shadows, ${finish}, sharp focus, no text, no watermark, no logo.`;
    return concise.replace(/\s+/g, " ").trim();
  }
  const text = `${presentation} A single complete ${displaySubject}${title}.${details}${designBrief} Camera: ${view}, entire subject in frame, complete silhouette, not cropped. One subject only, no collage, no multiple panels, no side-by-side views. Neutral light grey studio background, even soft key and fill, no dramatic shadows, ${finish}, sharp focus, no text, no watermark, no logo.`.replace(/\s+/g, " ").trim();
  // The free painter follows a short scene description far more reliably than a wall of rules.
  // Keep the closing no-text/no-watermark requirements even when the prompt has to be capped.
  return text.length <= 1_800 ? text : `${text.slice(0, 1_780).replace(/\s+\S*$/, "")}.`;
}

/**
 * Produces the reference image used by both sculptors. A supplied upload is authoritative. When
 * there is no upload, the painted and researched-photo candidates are scored on a small matte
 * first; only the winner is decoded and baked at full resolution. Painted wins ties and near
 * ties, so a prompt-specific look is not replaced by a merely adequate encyclopedia photo.
 */
export async function produceReferenceImage(
  input: { prompt: string; reference?: SubjectReference | null; preferPainted?: boolean; brief?: MeshBrief | null; compare?: boolean; variationSeed?: number },
  dependencies: ImageMeshDependencies = {},
): Promise<ReferenceChoice> {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  if (dependencies.signal?.aborted) throw abortError();
  if (dependencies.referenceImage) {
    return { ...dependencies.referenceImage, painted: false, compared: 1, selected: "uploaded reference" };
  }

  if (input.compare) {
    report(dependencies, "image", 8, "Comparing available reference images…");
    const photoWork = input.reference?.image
      ? referencePhoto(input.reference, fetchImpl, dependencies.timeoutMs ?? IMAGE_TIMEOUT_MS, dependencies.signal)
      : Promise.resolve(null);
    let painted: { bytes: Buffer; mimeType: string } | null = null;
    let painterError: unknown = null;
    try {
      painted = await paintReference(input.prompt, input.reference ?? null, dependencies, input.brief ?? null, input.variationSeed);
    } catch (error) {
      if (dependencies.signal?.aborted) throw abortError();
      painterError = error;
    }
    const photo = await photoWork;
    if (dependencies.signal?.aborted) throw abortError();
    const raw = [
      painted ? { ...painted, painted: true, label: "painted reference" } : null,
      photo ? { ...photo, painted: false, label: "researched photo" } : null,
    ].filter((candidate): candidate is { bytes: Buffer; mimeType: string; painted: boolean; label: string } => candidate !== null);
    type Candidate = { bytes: Buffer; mimeType: string; painted: boolean; label: string };
    const scoreCandidate = async (candidate: Candidate): Promise<(Candidate & { score: number; fitsBrief: boolean; borderOpacity: number; coverage: number }) | null> => {
      try {
        const decoded = await decodeImage(candidate.bytes, 256);
        if (!decoded) return null;
        const matte = removeImageBackground(decoded);
        // A head-only reference would sculpt a bust; score it out so a full-body photo wins.
        const fits = referenceFitsBrief(matte, { quadruped: input.brief?.quadruped === true, prompt: input.prompt });
        const metrics = scoreReference(matte);
        return { ...candidate, score: fits ? metrics.score : 0, fitsBrief: fits, borderOpacity: metrics.borderOpacity, coverage: metrics.coverage };
      } catch {
        return null;
      }
    };
    let scored = (await Promise.all(raw.map(scoreCandidate))).filter((candidate): candidate is Candidate & { score: number; fitsBrief: boolean; borderOpacity: number; coverage: number } => candidate !== null);
    const quadrupedBust = input.brief?.quadruped === true && !scored.some((candidate) => candidate.painted && candidate.fitsBrief) && !scored.some((candidate) => !candidate.painted && candidate.fitsBrief);
    // A quadruped painter sometimes returns a head-and-neck portrait. Retry only that case; a
    // second image request for props doubled the slow path without fixing the reference quality.
    if (input.brief?.quadruped === true && painted && quadrupedBust) {
      report(dependencies, "image", 16, "The first reference was cropped; asking for a full-body view…");
      try {
        const retrySeed = ((input.variationSeed ?? Math.floor(Math.random() * 2_000_000_000)) + 7919) % 2_147_483_647;
        const retry = await paintReference(input.prompt, input.reference ?? null, dependencies, input.brief ?? null, retrySeed);
        const scoredRetry = await scoreCandidate({ ...retry, painted: true, label: "painted reference (full-body retry)" });
        if (scoredRetry) {
          raw.push({ ...retry, painted: true, label: "painted reference (full-body retry)" });
          scored.push(scoredRetry);
        }
      } catch {
        // If the painter is cooling down, keep the first reference instead of failing the build.
      }
    }
    // A plain animal prompt is better served by its purpose-painted single subject than by a
    // random encyclopedia photo (which is often two animals in a field). A bust never beats a
    // full-body reference, even when the bust has the higher generic composition score.
    const paintedWinner = scored
      .filter((candidate) => candidate.painted && candidate.fitsBrief)
      .sort((a, b) => b.score - a.score || a.borderOpacity - b.borderOpacity)[0];
    const photoWinner = scored
      .filter((candidate) => !candidate.painted && candidate.fitsBrief)
      .sort((a, b) => b.score - a.score)[0];
    const winner = input.brief?.quadruped === true
      ? (paintedWinner ?? photoWinner ?? chooseReference(scored))
      : chooseReference(scored);
    if (winner) {
      report(dependencies, "image", 20, `Compared ${raw.length} reference images; selected the ${winner.label}.`);
      return { bytes: winner.bytes, mimeType: winner.mimeType, painted: winner.painted, compared: raw.length, selected: winner.label };
    }
    if (painted) return { ...painted, painted: true, compared: raw.length, selected: "painted reference" };
    if (photo) return { ...photo, painted: false, compared: raw.length, selected: "researched photo" };
    throw painterError ?? new Error("No reference image could be prepared.");
  }

  let image: { bytes: Buffer; mimeType: string } | undefined;
  if (!input.preferPainted && input.reference?.image && !prefersPainted(input.prompt)) {
    report(dependencies, "image", 8, `Using the researched photo of ${input.reference.title}…`);
    image = await referencePhoto(input.reference, fetchImpl, dependencies.timeoutMs ?? IMAGE_TIMEOUT_MS, dependencies.signal) ?? undefined;
  }
  if (!image) {
    try {
      image = await paintReference(input.prompt, input.reference ?? null, dependencies, input.brief ?? null, input.variationSeed);
      return { ...image, painted: true, compared: 1, selected: "painted reference" };
    } catch (error) {
      const photo = input.reference ? await referencePhoto(input.reference, fetchImpl, dependencies.timeoutMs ?? IMAGE_TIMEOUT_MS, dependencies.signal) : null;
      if (!photo) throw error;
      report(dependencies, "image", 20, "The image service is busy; using the researched photo instead…");
      return { ...photo, painted: false, compared: 1, selected: "researched photo" };
    }
  }
  return { ...image, painted: false, compared: 1, selected: "researched photo" };
}

/**
 * The painter serves a cached image for an identical URL, so asking again with the same prompt
 * returned the same reference and therefore the same sculpture every time. A per-build seed
 * gives each new build its own reference. Omitting the seed keeps the old deterministic URL.
 */
export function paintReferenceUrl(text: string, variationSeed?: number, quadruped = false): string {
  // A square canvas invites head-and-neck portraits. A landscape canvas keeps a quadruped's
  // whole body and separated legs in frame, which is what TripoSR needs to sculpt the animal.
  const height = quadruped ? 768 : 1024;
  const base = `${IMAGE_API}/${encodeURIComponent(text)}?width=1024&height=${height}&nologo=true&model=flux`;
  if (variationSeed === undefined) return base;
  const seed = Math.abs(Math.trunc(variationSeed)) % 2_147_483_647;
  return `${base}&seed=${seed}`;
}

async function paintReference(
  prompt: string,
  reference: SubjectReference | null,
  dependencies: ImageMeshDependencies,
  brief: MeshBrief | null = null,
  variationSeed?: number,
  overrideText?: string,
): Promise<{ bytes: Buffer; mimeType: string }> {
  if (dependencies.signal?.aborted) throw abortError();
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const text = overrideText ?? imagePrompt(prompt, reference, brief);
  // The keyless painter's free model caps around 768 px. Request its documented 1024 slot;
  // an uploaded reference can still feed the local 2K bake at up to 2048 px.
  const url = paintReferenceUrl(text, variationSeed, brief?.quadruped === true);
  report(dependencies, "image", 8, "Painting a reference image from the prompt…");
  // This reference is optional: the trained model can build from the prompt alone. A busy free
  // painter must fail in one request, not sleep through a 25-second cooldown and hold the whole
  // build at 10%.
  let lastFailure = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: { Accept: "image/jpeg,image/png,image/webp" },
        signal: requestSignal(dependencies.signal, dependencies.timeoutMs ?? IMAGE_TIMEOUT_MS),
      });
    } catch (error) {
      if (dependencies.signal?.aborted) throw abortError();
      lastFailure = errorDescription(error);
      if (attempt < 2 && isTransientConnectionError(error)) {
        report(dependencies, "image", 10 + attempt * 3, "The image connection was interrupted; retrying…");
        await waitForRetry(attempt, dependencies.signal);
        continue;
      }
      break;
    }
    if (!response.ok) {
      const type = response.headers.get("content-type") ?? "";
      const detail = type.includes("json") ? (await response.text().catch(() => "")).slice(0, 180) : "";
      const suffix = detail ? `: ${detail}` : ".";
      throw new Error(`The image service could not paint this subject (HTTP ${response.status})${suffix}`);
    }
    const mimeType = (response.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim() || "image/jpeg";
    if (!mimeType.startsWith("image/")) throw new Error("The image service returned something that is not an image.");
    let bytes: Buffer;
    try {
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (dependencies.signal?.aborted) throw abortError();
      lastFailure = errorDescription(error);
      if (attempt < 2 && isTransientConnectionError(error)) {
        report(dependencies, "image", 10 + attempt * 3, "The image connection was interrupted while receiving the picture; retrying…");
        await waitForRetry(attempt, dependencies.signal);
        continue;
      }
      break;
    }
    if (bytes.length < 500) throw new Error("The image service returned an empty reference image.");
    report(dependencies, "image", 20, "Reference image ready; uploading it for sculpture…");
    return { bytes, mimeType };
  }
  throw new Error(`The image service closed the connection before returning a reference image${lastFailure ? ` (${lastFailure.slice(0, 120)})` : ""}. Check your internet connection and try again.`);
}

/**
 * Paints one orthogonal side/back reference for the own model's multi-view hull. Tripo and
 * Meshy reconstruct from several views rather than a single front silhouette; this gives our
 * model the same depth evidence without adding another network. A failed side view is optional:
 * the caller keeps the front-conditioned build.
 */
export async function produceReferenceView(
  input: { prompt: string; view: "left" | "right" | "back"; seed?: number },
  dependencies: ImageMeshDependencies = {},
): Promise<{ bytes: Buffer; mimeType: string }> {
  const subject = input.prompt.replace(/^(?:a|an|the)\s+/i, "").replace(/[.!?]+$/, "").trim();
  const angle = input.view === "back"
    ? "straight-on rear view, showing the back of the object"
    : `orthographic ${input.view} profile view, showing the full side silhouette`;
  const text = `A single complete ${subject}, ${angle}, exactly the same design, proportions and colours as the front reference, entire subject in frame, complete silhouette, no perspective, no extra objects, plain seamless light grey studio background, even soft lighting, no cast shadow, no text, no watermark, no logo.`;
  return paintReference(input.prompt, null, dependencies, null, input.seed, text.replace(/\s+/g, " ").trim());
}

function fileData(space: string, path: string, bytes?: Buffer, mimeType?: string): GradioFile {
  return {
    path,
    url: `${space}${API_PREFIX}/file=${path}`,
    size: bytes?.length ?? null,
    orig_name: path.split("/").pop() || "subject.jpg",
    mime_type: mimeType ?? null,
    is_stream: false,
    meta: { _type: "gradio.FileData" },
  };
}

function parseSse(text: string): Array<{ event: string; data: string }> {
  const events: Array<{ event: string; data: string }> = [];
  let event = "message";
  let data: string[] = [];
  const flush = () => {
    if (!data.length) return;
    events.push({ event, data: data.join("\n") });
    event = "message";
    data = [];
  };
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) { flush(); continue; }
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
  }
  flush();
  return events;
}

/** Runs one named Gradio endpoint and waits for its complete event. */
async function callSpace(
  space: string,
  name: string,
  data: unknown[],
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown[]> {
  let started: Response;
  try {
    started = await fetchImpl(`${space}${API_PREFIX}/call/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`The sculpture service is unreachable: ${errorDescription(error)}`);
  }
  if (!started.ok) {
    const detail = await started.text().catch(() => "");
    throw new Error(`The sculpture service rejected ${name} (HTTP ${started.status})${detail ? `: ${detail.slice(0, 160)}` : "."}`);
  }
  let startedResult: { event_id?: string };
  try {
    startedResult = await started.json() as { event_id?: string };
  } catch {
    throw new Error("The sculpture service did not return a readable job.");
  }
  const eventId = startedResult.event_id;
  if (!eventId) throw new Error("The sculpture service did not start a job.");

  let text = "";
  let lastFailure = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let stream: Response;
    try {
      stream = await fetchImpl(`${space}${API_PREFIX}/call/${name}/${eventId}`, {
        headers: { Accept: "text/event-stream" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      lastFailure = errorDescription(error);
      if (attempt < 2 && isTransientConnectionError(error)) {
        await waitForRetry(attempt);
        continue;
      }
      break;
    }
    if (!stream.ok) {
      const status = stream.status;
      await stream.text().catch(() => "");
      if (attempt < 2 && (status === 429 || status >= 500)) {
        await waitForRetry(attempt);
        continue;
      }
      break;
    }
    try {
      text = await stream.text();
    } catch (error) {
      lastFailure = errorDescription(error);
      if (attempt < 2 && isTransientConnectionError(error)) {
        await waitForRetry(attempt);
        continue;
      }
      break;
    }
    if (text.trim()) break;
    lastFailure = "The progress stream ended without any events.";
    if (attempt < 2) {
      await waitForRetry(attempt);
      continue;
    }
    break;
  }
  if (!text.trim()) {
    throw new Error(`The sculpture job's progress connection was interrupted before it returned a model${lastFailure ? ` (${lastFailure.slice(0, 120)})` : ""}. Check your internet connection and try again.`);
  }
  const events = parseSse(text);
  const failure = events.find((event) => event.event === "error");
  if (failure) {
    let message = failure.data;
    try {
      const parsed = JSON.parse(failure.data) as { error?: string; message?: string };
      message = parsed.error || parsed.message || message;
    } catch {
      // Keep the plain event text.
    }
    throw new Error(`The sculpture service failed: ${message.slice(0, 220)}`);
  }
  const complete = events.find((event) => event.event === "complete");
  if (!complete) throw new Error("The sculpture service stopped before returning a model.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(complete.data);
  } catch {
    throw new Error("The sculpture service returned an unreadable result.");
  }
  if (!Array.isArray(parsed)) throw new Error("The sculpture service returned an unexpected result.");
  return parsed;
}

/**
 * Bakes centring and Roblox scale into the GLB positions. Baking (rather than a node
 * transform) means the app's viewer and Studio's importer both see the same placement.
 */
export function normalizeGeneratedGlb(glb: Buffer, target = 8.5): { glb: Buffer; size: { x: number; y: number; z: number } } {
  if (!isGlb(glb)) throw new Error("The 3D service returned a file that is not a GLB mesh.");
  let offset = 12;
  let json: any = null;
  let bin: Buffer | null = null;
  while (offset + 8 <= glb.length) {
    const length = glb.readUInt32LE(offset);
    const type = glb.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > glb.length) throw new Error("The generated GLB is truncated.");
    if (type === 0x4e4f534a) json = JSON.parse(glb.toString("utf8", start, start + length));
    else if (type === 0x004e4942) bin = glb.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json || !bin) throw new Error("The generated GLB has no mesh data.");

  const accessors = Array.isArray(json.accessors) ? json.accessors : [];
  const views = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  const primitiveAccessors = new Set<number>();
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const index = primitive?.attributes?.POSITION;
      if (typeof index === "number") primitiveAccessors.add(index);
    }
  }
  if (!primitiveAccessors.size) throw new Error("The generated GLB has no positions.");

  const readBounds = (accessor: any): { min: number[]; max: number[] } | null => {
    if (Array.isArray(accessor?.min) && Array.isArray(accessor?.max) && accessor.min.length === 3 && accessor.max.length === 3) {
      return { min: accessor.min.map(Number), max: accessor.max.map(Number) };
    }
    if (accessor?.bufferView === undefined) return null;
    const view = views[accessor.bufferView];
    if (!view) return null;
    const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const stride = view.byteStride ?? 12;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < accessor.count; i += 1) {
      for (let c = 0; c < 3; c += 1) {
        const at = base + i * stride + c * 4;
        if (at + 4 > bin!.length) return null;
        const value = bin!.readFloatLE(at);
        min[c] = Math.min(min[c], value);
        max[c] = Math.max(max[c], value);
      }
    }
    return { min, max };
  };

  const globalMin = [Infinity, Infinity, Infinity];
  const globalMax = [-Infinity, -Infinity, -Infinity];
  const bounds = new Map<number, { min: number[]; max: number[] }>();
  for (const index of primitiveAccessors) {
    const accessor = accessors[index];
    if (!accessor || accessor.componentType !== 5126 || accessor.type !== "VEC3") {
      throw new Error("The generated GLB uses an unsupported position format.");
    }
    const box = readBounds(accessor);
    if (!box) throw new Error("The generated GLB has unreadable positions.");
    bounds.set(index, box);
    for (let axis = 0; axis < 3; axis += 1) {
      globalMin[axis] = Math.min(globalMin[axis], box.min[axis]);
      globalMax[axis] = Math.max(globalMax[axis], box.max[axis]);
    }
  }
  const span = Math.max(globalMax[0] - globalMin[0], globalMax[1] - globalMin[1], globalMax[2] - globalMin[2]);
  if (!Number.isFinite(span) || span <= 0) throw new Error("The generated mesh has no size.");
  const scale = target / span;
  const centerX = (globalMin[0] + globalMax[0]) / 2;
  const centerZ = (globalMin[2] + globalMax[2]) / 2;
  const groundY = globalMin[1];
  const moved = Buffer.from(bin);

  for (const index of primitiveAccessors) {
    const accessor = accessors[index];
    const view = views[accessor.bufferView];
    if (!view) continue;
    const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    const stride = view.byteStride ?? 12;
    const nextMin = [Infinity, Infinity, Infinity];
    const nextMax = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < accessor.count; i += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const at = base + i * stride + axis * 4;
        if (at + 4 > moved.length) throw new Error("The generated GLB reads past its mesh data.");
        const original = moved.readFloatLE(at);
        const shifted = axis === 1 ? original - groundY : original - (axis === 0 ? centerX : centerZ);
        const value = shifted * scale;
        moved.writeFloatLE(value, at);
        nextMin[axis] = Math.min(nextMin[axis], value);
        nextMax[axis] = Math.max(nextMax[axis], value);
      }
    }
    accessor.min = nextMin.map((value) => Number(value.toFixed(5)));
    accessor.max = nextMax.map((value) => Number(value.toFixed(5)));
  }

  // Roblox's importer reads a material colour but may ignore COLOR_0. Give it the average
  // sculpted colour so the MeshPart is not white when the preview is pink.
  const hasMaterial = Array.isArray(json.materials) && json.materials.length > 0;
  if (!hasMaterial) {
    let red = 0;
    let green = 0;
    let blue = 0;
    let samples = 0;
    for (const mesh of json.meshes ?? []) {
      for (const primitive of mesh.primitives ?? []) {
        const colorIndex = primitive?.attributes?.COLOR_0;
        const accessor = typeof colorIndex === "number" ? accessors[colorIndex] : undefined;
        if (!accessor || accessor.bufferView === undefined) continue;
        const view = views[accessor.bufferView];
        if (!view) continue;
        const components = accessor.type === "VEC4" ? 4 : 3;
        const size = accessor.componentType === 5121 ? 1 : accessor.componentType === 5123 ? 2 : 4;
        const factor = accessor.componentType === 5121 ? 1 / 255 : accessor.componentType === 5123 ? 1 / 65535 : 1;
        const base = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
        const stride = view.byteStride ?? size * components;
        const step = Math.max(1, Math.floor(accessor.count / 500));
        for (let i = 0; i < accessor.count; i += step) {
          for (let channel = 0; channel < 3; channel += 1) {
            const at = base + i * stride + channel * size;
            if (at + size > bin!.length) continue;
            const value = accessor.componentType === 5126
              ? bin!.readFloatLE(at)
              : accessor.componentType === 5123
                ? bin!.readUInt16LE(at)
                : bin!.readUInt8(at);
            const normalized = Math.min(1, Math.max(0, value * factor));
            if (channel === 0) red += normalized;
            else if (channel === 1) green += normalized;
            else blue += normalized;
          }
          samples += 1;
        }
      }
    }
    if (samples > 0) {
      json.materials = [{
        name: "Sculpted surface",
        pbrMetallicRoughness: {
          baseColorFactor: [Number((red / samples).toFixed(4)), Number((green / samples).toFixed(4)), Number((blue / samples).toFixed(4)), 1],
          metallicFactor: 0.05,
          roughnessFactor: 0.82,
        },
      }];
      for (const mesh of json.meshes ?? []) {
        for (const primitive of mesh.primitives ?? []) {
          if (primitive.material === undefined) primitive.material = 0;
        }
      }
    }
  }

  let jsonText = JSON.stringify(json);
  while (jsonText.length % 4 !== 0) jsonText += " ";
  const binPadded = Buffer.concat([moved, Buffer.alloc((4 - (moved.length % 4)) % 4)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonText.length + 8 + binPadded.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonText.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binPadded.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return {
    glb: Buffer.concat([header, jsonHeader, Buffer.from(jsonText, "utf8"), binHeader, binPadded]),
    size: {
      x: Number(((globalMax[0] - globalMin[0]) * scale).toFixed(3)),
      y: Number(((globalMax[1] - globalMin[1]) * scale).toFixed(3)),
      z: Number(((globalMax[2] - globalMin[2]) * scale).toFixed(3)),
    },
  };
}

/** Uploads the image and returns the background-free square the sculptor actually used. */
/**
 * The sculptor runs on a free, shared Hugging Face box that sleeps when idle. Waking it a few
 * seconds before the prompt is ready takes the cold start out of the build.
 */
let warmedAt = 0;
let warming: Promise<void> | null = null;
export function warmSculptor(spaceUrl: string = SPACE): Promise<void> {
  const space = spaceUrl.replace(/\/+$/, "");
  if (warming) return warming;
  if (Date.now() - warmedAt < 4 * 60_000) return Promise.resolve();
  warming = fetch(`${space}${API_PREFIX}/info`, { signal: AbortSignal.timeout(120_000) })
    .then(() => undefined)
    .catch(() => undefined)
    .finally(() => {
      warmedAt = Date.now();
      warming = null;
    });
  return warming;
}

/** Prepared references are reused: uploading the same image again costs a round trip for nothing. */
const preparedCache = new Map<string, { at: number; value: Promise<{ processed: GradioFile; bytes: Buffer | null }> }>();
const PREPARED_TTL_MS = 20 * 60_000;

async function prepareReference(
  space: string,
  image: { bytes: Buffer; mimeType: string },
  fetchImpl: typeof fetch,
  dependencies: ImageMeshDependencies,
  progress: { upload: number; preprocess: number } = { upload: 24, preprocess: 32 },
): Promise<{ processed: GradioFile; bytes: Promise<Buffer | null> }> {
  const key = `${space}|${createHash("sha1").update(image.bytes).digest("hex")}`;
  const cached = preparedCache.get(key);
  if (cached && Date.now() - cached.at < PREPARED_TTL_MS) {
    const value = await cached.value.catch(() => null);
    if (value) return { processed: value.processed, bytes: Promise.resolve(value.bytes) };
  }
  report(dependencies, "upload", progress.upload, "Uploading the reference to the 3D sculptor…");
  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(image.bytes)], { type: image.mimeType }), "subject.jpg");
  const uploadedResponse = await fetchImpl(`${space}${API_PREFIX}/upload`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  }).catch((error: unknown) => {
    throw new Error(`The 3D sculptor is unreachable: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!uploadedResponse.ok) throw new Error(`The 3D sculptor could not accept the reference (HTTP ${uploadedResponse.status}).`);
  let uploaded: unknown;
  try {
    uploaded = await uploadedResponse.json() as unknown;
  } catch {
    throw new Error("The 3D sculptor's upload connection was interrupted. Please try again.");
  }
  const path = Array.isArray(uploaded) ? uploaded.find((item): item is string => typeof item === "string") : undefined;
  if (!path) throw new Error("The 3D sculptor did not return an upload path.");

  report(dependencies, "preprocess", progress.preprocess, "Separating the subject from the background…");
  const preprocessed = await callSpace(space, "preprocess", [fileData(space, path, image.bytes, image.mimeType), true, 0.85], fetchImpl, PREPROCESS_TIMEOUT_MS);
  const processed = preprocessed.find((item): item is GradioFile => !!item && typeof item === "object" && typeof (item as GradioFile).path === "string");
  if (!processed) throw new Error("The 3D sculptor could not prepare the subject image.");

  // The processed image is the exact view the reconstruction used. Keeping it lets us bake
  // sharp reference colours onto the mesh instead of settling for TripoSR's soft per-vertex colour.
  const processedUrls = [
    processed.url,
    `${space}${API_PREFIX}/file=${processed.path}`,
  ].filter((value): value is string => typeof value === "string" && /^https?:\/\//i.test(value));
  // The download starts now and is only awaited after the sculpt request is in flight, so it
  // overlaps the 60-second reconstruction instead of adding to it.
  const bytes = (async (): Promise<Buffer | null> => {
    for (const processedUrl of processedUrls) {
      const processedResponse = await fetchImpl(processedUrl, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) }).catch(() => null);
      if (!processedResponse?.ok) continue;
      const downloaded = Buffer.from(await processedResponse.arrayBuffer().catch(() => new ArrayBuffer(0)));
      if (downloaded.length > 0 && downloaded.length <= 20 * 1024 * 1024) return downloaded;
    }
    return null;
  })();
  preparedCache.set(key, { at: Date.now(), value: bytes.then((value) => ({ processed, bytes: value })) });
  while (preparedCache.size > 4) {
    const oldest = preparedCache.keys().next().value;
    if (!oldest) break;
    preparedCache.delete(oldest);
  }
  return { processed, bytes };
}

/** Decodes the sculptor's own reference view and wraps it into a texture, ready to bake. */
async function bakeTextureSource(bytes: Buffer | null, cleanWatermark = false, backBody = false, cleanBody = false): Promise<{ subject: ReturnType<typeof removeImageBackground>; base: Buffer; normal: Buffer } | null> {
  if (!bytes) return null;
  const decoded = await decodeImage(bytes, 2048);
  if (!decoded) return null;
  const masked = removeImageBackground(decoded);
  const subject = cleanWatermark ? removeWatermark(masked) : masked;
  const maps = encodeTextureMaps(subject, { backBody, cleanBody, normalStrength: 0.8, projection: "cylindrical" });
  return maps ? { subject, base: maps.base, normal: maps.normal } : null;
}

export async function generateImageMesh(
  input: { prompt: string; reference?: SubjectReference | null; detail: "Balanced" | "Game-ready" | "Detailed"; brief?: MeshBrief | null; variationSeed?: number },
  dependencies: ImageMeshDependencies = {},
): Promise<{ glb: Buffer; baseGlb: Buffer; size: { x: number; y: number; z: number } }> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error("Describe the 3D model you want to create.");
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const space = (dependencies.spaceUrl ?? SPACE).replace(/\/+$/, "");
  // Start waking the sculptor before spending time on the reference image.
  void warmSculptor(space);
  const referenceChoice = dependencies.referenceImage
    ? { ...dependencies.referenceImage, painted: false, compared: 1, selected: "uploaded reference" }
    : await produceReferenceImage(
      { prompt, reference: input.reference ?? null, preferPainted: prefersPainted(prompt), brief: input.brief ?? null, compare: true, variationSeed: input.variationSeed },
      dependencies,
    );
  const image = { bytes: referenceChoice.bytes, mimeType: referenceChoice.mimeType };
  const paintedReference = referenceChoice.painted;
  const cleanBody = wantsCleanBody(`${prompt} ${input.brief?.identity ?? ""} ${input.brief?.style ?? ""} ${input.brief?.look?.join(" ") ?? ""}`);

  const prepared = await prepareReference(space, image, fetchImpl, dependencies);
  // Wrapping the text reference is local work, so it runs while the sculptor reconstructs.
  // The local path enables the body-back fill only after it has measured a tall character.
  // The cloud path cannot prove that from the reference alone, so it keeps the side wrap.
  const textureWork = prepared.bytes
    .then((bytes) => bakeTextureSource(
      bytes,
      paintedReference,
      input.brief?.quadruped === true
        || input.brief?.category === "Character"
        || input.brief?.category === "Creature",
      cleanBody,
    ))
    .catch(() => null);
  const resolution = input.detail === "Game-ready" ? 192 : input.detail === "Detailed" ? 320 : 256;
  let bytes: Buffer;
  // The reconstruction is one long remote call. Show how long it has been running so the
  // panel reads as working, not stuck, and the bar keeps moving with it.
  const startedAt = Date.now();
  report(dependencies, "sculpt", 46, `Reconstructing real topology at ${resolution} resolution…`);
  const ticker = setInterval(() => {
    const seconds = Math.round((Date.now() - startedAt) / 1_000);
    const creep = Math.min(86, 46 + Math.round(seconds * 0.55));
    report(dependencies, "sculpt", creep, `Reconstructing real topology at ${resolution} resolution… ${seconds}s`);
  }, 5_000);
  let generated: unknown[];
  try {
    generated = await callSpace(space, "generate", [prepared.processed, resolution], fetchImpl, GENERATE_TIMEOUT_MS);
  } finally {
    clearInterval(ticker);
  }
  const output = generated.find((item): item is GradioFile => !!item && typeof item === "object" && typeof (item as GradioFile).path === "string" && /\.glb$/i.test((item as GradioFile).path));
  if (!output) throw new Error("The 3D sculptor finished without returning a GLB mesh.");

  report(dependencies, "download", 90, "Downloading the sculpted GLB…");
  const fileUrl = output.url ?? `${space}${API_PREFIX}/file=${output.path}`;
  const downloaded = await fetchImpl(fileUrl, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) }).catch((error: unknown) => {
    throw new Error(`Could not download the sculpted mesh: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!downloaded.ok) throw new Error(`Could not download the sculpted mesh (HTTP ${downloaded.status}).`);
  const declared = Number(downloaded.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_GLB_BYTES) throw new Error("The sculpted mesh is larger than the 100 MB limit.");
  let downloadedBytes: Buffer;
  try {
    downloadedBytes = Buffer.from(await downloaded.arrayBuffer());
  } catch {
    throw new Error("The sculpted mesh download was interrupted before the model arrived. Please try again.");
  }
  bytes = downloadedBytes;
  if (bytes.length > MAX_GLB_BYTES) throw new Error("The sculpted mesh is larger than the 100 MB limit.");
  if (!isGlb(bytes)) throw new Error("The 3D sculptor returned a file that is not a GLB mesh.");
  const normalized = normalizeGeneratedGlb(bytes, input.detail === "Detailed" ? 10 : input.detail === "Game-ready" ? 7 : 8.5);
  // The cloud sculptor ignores triangle budgets and returns a dense reconstruction. Roblox
  // MeshParts stop at 20k, so spend that budget with feature-preserving decimation first.
  report(dependencies, "finish", 93, "Fitting the sculpt into Roblox's 20,000 triangle budget…");
  let capped = normalized;
  try {
    const simplified = await simplifyGlbToBudget(normalized.glb, 20_000);
    if (simplified !== normalized.glb) capped = { ...normalized, glb: simplified };
  } catch {
    // Keep the valid sculpt if the simplifier is unavailable; do not lose the model.
  }
  report(dependencies, "finish", 96, "Projecting the reference texture and finishing the PBR material…");
  const baked = await textureWork;
  if (baked) {
    try {
      const projected = projectTexture(capped.glb, baked.subject).glb;
      // The view the sculptor was given decides which side of the mesh the face belongs on.
      const frontAngle = estimateFrontAngle(capped.glb, baked.subject);
      const finish = input.brief?.finish;
      const textured = addTextureToGlb(projected, baked.base, {
        frontAngle,
        metallic: finish?.metallic,
        roughness: finish?.roughness,
        normalPng: baked.normal,
        normalScale: 0.35,
        projection: "cylindrical",
      });
      if (textured.changed > 0) {
        return { glb: textured.glb, baseGlb: projected, size: normalized.size };
      }
      return { glb: projected, baseGlb: projected, size: normalized.size };
    } catch {
      // A failed projection or texture bake must not lose a valid sculpt.
    }
  }
  return { glb: capped.glb, baseGlb: capped.glb, size: normalized.size };
}

/**
 * Repaints an existing sculpt without rebuilding its topology. A generated image is projected
 * when the image service is available; otherwise the prompt's material colours tint the mesh.
 */
export async function retextureImageMesh(
  input: { glb: Buffer; baseGlb?: Buffer; prompt: string; subjectPrompt?: string; reference?: SubjectReference | null; quadruped?: boolean },
  dependencies: ImageMeshDependencies = {},
): Promise<{ glb: Buffer; baseGlb: Buffer; method: string; message: string }> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error("Describe the new texture you want.");
  const base = input.baseGlb ?? input.glb;
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const space = (dependencies.spaceUrl ?? SPACE).replace(/\/+$/, "");
  const subject = input.subjectPrompt?.trim();
  const cleanBody = wantsCleanBody(`${subject ?? ""} ${prompt}`);
  const imagePromptText = subject && !prompt.toLowerCase().includes(subject.toLowerCase()) ? `${subject}, ${prompt}` : prompt;

  try {
    const image = await paintReference(imagePromptText, input.reference ?? null, dependencies);
    const prepared = await prepareReference(space, image, fetchImpl, dependencies, { upload: 42, preprocess: 52 });
    const preparedBytes = await prepared.bytes;
    if (!preparedBytes) throw new Error("The texture image could not be prepared.");
    const decoded = await decodeImage(preparedBytes, 2048);
    if (!decoded) throw new Error("The texture image could not be decoded.");
    report(dependencies, "texture", 82, "Wrapping the new texture around the existing topology…");
    const subject = removeWatermark(removeImageBackground(decoded));
    const maps = encodeTextureMaps(subject, { backBody: true, cleanBody, normalStrength: 0.8, projection: "cylindrical" });
    if (!maps) throw new Error("The texture image could not be encoded.");
    // Keep the orientation the mesh was sculpted with; only measure it when the mesh is new.
    const frontAngle = storedFrontAngle(base) ?? estimateFrontAngle(base, subject);
    const textured = addTextureToGlb(base, maps.base, { frontAngle, normalPng: maps.normal, normalScale: 0.35, projection: "cylindrical" });
    if (!textured.changed) throw new Error("This mesh has no editable surface.");
    report(dependencies, "finish", 100, "Retextured the sculpt without changing its shape.");
    return { glb: textured.glb, baseGlb: base, method: "image", message: `Retextured: ${prompt}` };
  } catch (error) {
    const tinted = tintMesh(base, prompt);
    if (!tinted.changed) throw error;
    report(dependencies, "finish", 100, "Applied the new material colours to the mesh.");
    return { glb: tinted.glb, baseGlb: base, method: tinted.method, message: `Retextured: ${prompt}` };
  }
}

