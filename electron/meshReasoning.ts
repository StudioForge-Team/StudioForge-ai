import type { SubjectReference } from "./reference";

/**
 * The preflight pass. It does not claim to see the finished mesh; it decides whether the
 * request contains enough information to build without guessing, records the assumptions
 * that remain, and gives the UI the constraints the generation must respect.
 *
 * A local model that always answers is worse than one that knows when it has no answer.
 */

export type MeshReasoningStatus = "ready" | "needs-clarification";

export type MeshReasoning = {
  status: MeshReasoningStatus;
  confidence: number;
  evidence: string;
  assumptions: string[];
  checks: string[];
  concerns: string[];
  clarification?: string;
};

export type MeshReasoningInput = {
  prompt: string;
  subject: string;
  category: string;
  known: boolean;
  canonical: boolean;
  canonicalName?: string;
  groundedCategory: boolean;
  reference: SubjectReference | null;
  hasUploadedImage: boolean;
  style: string;
  hasColor: boolean;
  inferredColor?: string;
  fullBody: boolean;
  excluded: string[];
};

const STOP = new Set([
  "a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "by", "for", "with", "from",
  "as", "is", "are", "be", "very", "some", "make", "create", "build", "generate", "model",
  "sculpt", "please", "using", "style", "styled", "into", "that", "this", "it", "my", "your",
]);

const VAGUE = new Set([
  "it", "this", "that", "something", "anything", "stuff", "thing", "things", "object", "model",
  "mesh", "asset", "prop", "character", "creature", "art", "vibe", "vibes", "whatever", "cool",
  "cooler", "better", "nicer", "bigger", "smaller", "random", "surprise", "me", "everything",
]);

const COLOR = /\b(?:red|orange|yellow|green|blue|purple|pink|black|white|grey|gray|gold|silver|brown|tan|teal|cyan|magenta|maroon|beige|cream)\b/i;

function words(value: string): string[] {
  return value.toLowerCase().match(/[a-z0-9]+/g)?.filter((word) => word.length > 1 && !STOP.has(word)) ?? [];
}

function isVagueSubject(subject: string): boolean {
  const key = subject.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return VAGUE.has(key);
}

function looksLikeTwoSubjects(prompt: string): boolean {
  const parts = prompt.split(/\s+(?:and|plus)\s+/i);
  if (parts.length !== 2) return false;
  const first = parts[0].trim();
  const second = parts[1].trim();
  if (!/^(?:a|an|the)\s+/i.test(second)) return false;
  const left = words(first);
  const right = words(second);
  if (!left.length || !right.length) return false;
  // "a red and a blue sword" is one object with two colours, not two subjects.
  const colorsOnly = (entries: string[]) => entries.length > 0 && entries.every((entry) => COLOR.test(entry));
  if (colorsOnly(left) || colorsOnly(right)) return false;
  // Short subjects are common ("a dragon and a knight"); two fuller phrases are unambiguous.
  return left.length + right.length >= 2;
}

function styleConflict(prompt: string): boolean {
  const lowPoly = /\b(?:low[- ]?poly|lowpoly|blocky|voxel)\b/i.test(prompt);
  const realistic = /\b(?:realistic|photorealistic)\b/i.test(prompt);
  const cartoon = /\b(?:cartoon|anime|chibi)\b/i.test(prompt);
  return (lowPoly && realistic) || (cartoon && realistic);
}

function confidenceFor(input: MeshReasoningInput, blocked: boolean, conflict: boolean): number {
  if (blocked) return 0.15;
  let score = input.known
    ? 0.92
    : input.reference
      ? 0.84
      : input.hasUploadedImage
        ? 0.9
        : input.canonical
          ? 0.8
          : input.groundedCategory
            ? 0.58
            : 0.4;
  if (input.excluded.length) score += 0.02;
  if (conflict) score -= 0.08;
  return Math.round(Math.max(0.15, Math.min(0.96, score)) * 100) / 100;
}

function evidenceFor(input: MeshReasoningInput): string {
  if (input.known) return `Bundled visual knowledge for ${input.subject}.`;
  if (input.reference) return `${input.reference.source} reference: ${input.reference.title}.`;
  if (input.hasUploadedImage) return "Uploaded reference image; the image is the visual source.";
  if (input.canonical) return `Built-in anatomy profile for ${input.canonicalName ?? input.subject}.`;
  if (input.groundedCategory) return `Visual dictionary category: ${input.category}.`;
  return `Prompt-only reading of ${input.subject}; no published reference was found.`;
}

export function reasonAboutMesh(input: MeshReasoningInput): MeshReasoning {
  const content = words(input.prompt);
  const vague = content.length === 0 || content.every((word) => VAGUE.has(word));
  const bareVagueSubject = isVagueSubject(input.subject) && content.length <= 2;
  const unknown = !input.known && !input.reference && !input.hasUploadedImage && !input.groundedCategory;
  const notEnoughDetail = unknown && content.length < 3;
  const twoSubjects = looksLikeTwoSubjects(input.prompt);
  const blocked = vague || bareVagueSubject || notEnoughDetail || twoSubjects;
  const conflict = styleConflict(input.prompt);
  const status: MeshReasoningStatus = blocked ? "needs-clarification" : "ready";
  const confidence = confidenceFor(input, blocked, conflict);

  const assumptions = [
    input.known
      ? `Using the bundled canonical look for ${input.subject}; your prompt still wins where it adds a variant.`
      : input.canonical
        ? `Using the built-in ${input.canonicalName ?? input.subject} anatomy for the body plan.`
        : input.reference
          ? `Using ${input.reference.source} for anatomy and details; the prompt still controls pose and style.`
          : input.hasUploadedImage
            ? "The uploaded image is the primary silhouette and colour source; the text adds direction."
            : input.groundedCategory
              ? `No external reference; using the prompt and a ${input.category.toLowerCase()} structure.`
              : `No published reference for "${input.subject}"; using only the visual details in your prompt.`,
    input.style === "clean stylized game asset"
      ? "No style was specified; using a clean, game-ready finish."
      : `Style is constrained to ${input.style}.`,
    input.inferredColor
      ? `No colour was specified; using the canonical ${input.inferredColor} for this subject.`
      : input.hasColor
        ? "Colour is taken from the prompt."
        : "No colour was specified; keeping a neutral albedo so the silhouette leads.",
    input.fullBody
      ? "Using a neutral full-body pose with a readable front and back."
      : "Using a complete object silhouette from the front and side.",
  ].filter(Boolean);
  if (input.canonical && input.reference) assumptions.push(`Cross-checking the built-in anatomy against ${input.reference.source}.`);
  if (input.excluded.length) assumptions.push(`Respecting exclusions: ${input.excluded.join(", ")}.`);
  if (conflict) assumptions.push("Style conflict detected; using the first explicit style as the stronger constraint.");

  const checks = [
    `Build one ${input.subject} as a ${input.category.toLowerCase()}, not a generic stand-in.`,
    input.fullBody
      ? "Head, torso, limbs and feet connect; the face belongs on the front only."
      : "Every functional part attaches; the full silhouette reads from the front and side.",
    input.canonical ? `Use the full ${input.canonicalName ?? input.subject} body plan, not a generic animal.` : "",
    "No extra subject, scenery, display stand, text, watermark or logo.",
    "Keep the result inside the 20,000 triangle budget and the requested detail level.",
  ].filter(Boolean);
  if (input.excluded.length) checks.push(`Do not add: ${input.excluded.join(", ")}.`);
  if (conflict) checks.push(`Use ${input.style} consistently; do not mix incompatible styles.`);

  const concerns = [
    unknown ? `No published reference for "${input.subject}"; this is a low-confidence interpretation.` : "",
    !input.known && !input.reference && !input.hasUploadedImage && input.groundedCategory
      ? "No reference image; fine details are inferred from the prompt."
      : "",
    conflict ? "The prompt asks for incompatible styles." : "",
    twoSubjects ? "The prompt appears to describe more than one subject." : "",
    blocked ? "Nothing was generated because the request lacks enough visual information." : "",
  ].filter(Boolean);

  let clarification: string | undefined;
  if (vague || bareVagueSubject) {
    clarification = `I can't tell what to build from "${input.prompt}". Name the subject and one visual detail, for example "a green dragon with folded wings".`;
  } else if (twoSubjects) {
    clarification = "That describes more than one subject. Tell me which one to build, or describe how they should connect as one model.";
  } else if (notEnoughDetail) {
    clarification = `I don't know "${input.subject}" yet. Add one visual detail (shape, colour, material, limbs or accessory), or upload a reference image, so I don't guess.`;
  }

  return { status, confidence, evidence: evidenceFor(input), assumptions, checks, concerns, clarification };
}
