import type { MeshBrief } from "./meshUnderstanding";
import type { SubjectReference } from "./reference";
import { decodeImage, removeImageBackground } from "./meshTexture";
import { chooseReference, referenceFitsBrief, scoreReference } from "./referenceChoice";

/**
 * Keyless reference painter for StudioForge's own model: a front image is painted from the
 * prompt, and optional side/back views give the own field orthogonal evidence. No API key and
 * no third-party 3D reconstruction are involved.
 */

const IMAGE_API = "https://image.pollinations.ai/prompt";
const IMAGE_TIMEOUT_MS = 120_000;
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
  // painter return head-and-neck portraits instead of a full-body animal.
  if (quadruped) {
    const concise = `A full-body ${displaySubject} standing square on all four legs, all four feet flat on the ground, direct side profile, entire animal from nose to tail in frame, all four legs clearly separated and vertical, plain seamless light grey studio background, soft even lighting, no cast shadow, single subject, no rider, no saddle, no bridle, no harness, no blanket, no text, no watermark. ${finish}, sharp focus, complete silhouette.`;
    return concise.replace(/\s+/g, " ").trim();
  }
  // A prop reference is a product photograph, not a character sheet or poster. The painter
  // follows this short framing far more reliably than a long design brief; the brief's extra
  // construction prose made it invent a scene around the object.
  if (!humanoid && !creature && !portrait) {
    // White, not grey: the border matte can remove a pure-white backdrop without eating a dark
    // subject (a black piano on a grey studio floor lost its body and kept only the keys).
    const concise = `Whole object reference. A single complete ${displaySubject}${title}, ${view}, entire subject in frame, complete silhouette, not cropped, camera pulled back, wide empty margin around the entire object. One subject only, no hand, no stand, no extra objects. Pure white seamless studio background, isolated cutout, bright high-key even lighting, no shadows, no shadow under the object, ${finish}, sharp focus, no text, no watermark, no logo.`;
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
  // whole body and separated legs in frame, which the own field needs to shape the animal.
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
 * Paints one orthogonal side/back reference for the own model's multi-view hull. Several views
 * give the field depth evidence that a single front silhouette cannot. A failed side view is
 * optional: the caller keeps the front-conditioned build.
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
