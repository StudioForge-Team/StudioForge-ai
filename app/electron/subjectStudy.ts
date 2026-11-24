import fs from "node:fs";
import path from "node:path";
import { researchSubject, subjectQuery, type SubjectReference } from "./reference";

/**
 * Studies the subject a prompt names before the plan is built.
 *
 * `reference.ts` already knows how to look a subject up (Wikipedia, then DuckDuckGo) and
 * remembers what it found. This module is the next step: read that description the way a
 * modeller would — which part is made of what, which part is twice the size of the body, what
 * colour it actually is — and keep the result in a study book next to the app. The planner
 * applies those facts, and every build reports back a score, which is how the book learns how
 * far to trust the research for that subject.
 *
 * Nothing here trains weights. The learning is the study book: the same subject is never
 * looked up twice, and the facts it yields are applied harder once they prove they help.
 */

export type StudySurface = "plain" | "wood" | "stone" | "metal" | "cloth" | "leaf" | "roof" | "membrane";

export type StudyMaterial = {
  /** The part the description ties the material to, or null when it is about the whole subject. */
  part: string | null;
  surface: StudySurface;
  /** The words that produced the fact, so the app can show its reasoning. */
  evidence: string;
};

export type StudyScale = {
  part: string;
  factor: number;
  /** “tall” is the vertical extent; anything else is measured on the part's own longest axis. */
  axis: "x" | "y" | "z" | "longest";
  /** The part the size is stated against (“twice the body length”), when the text names one. */
  relativeTo: string | null;
  evidence: string;
};

export type SubjectStudy = {
  /** The searchable subject this was looked up for. */
  query: string;
  title: string;
  extract: string;
  materials: StudyMaterial[];
  scales: StudyScale[];
  colours: string[];
  source: string;
  url?: string;
  studiedAt: number;
};

export type StudyLesson = {
  /** Builds this subject has been through. */
  runs: number;
  /** How strongly the studied facts are applied, 0.2..1. Learned from the build scores. */
  strength: number;
  /** Best score any build of this subject has reached. */
  bestScore: number;
  updatedAt: number;
  /** +1 while raising the strength keeps scoring better, -1 after a reversal. */
  direction?: 1 | -1;
  /** How far the next build moves the strength; shrinks when the climb turns around. */
  step?: number;
};

export type StudyBuild = {
  at: number;
  score: number;
  detail: string;
  triangles: number;
  parts: number;
  /** Facts the plan actually used, in words. */
  applied: string[];
};

export type StudyRecord = {
  study: SubjectStudy;
  lesson: StudyLesson;
  builds: StudyBuild[];
};

export type StudyBook = {
  version: 1;
  subjects: Record<string, StudyRecord>;
};

/** What the planner is given: the facts, plus how far to trust them. */
export type StudyApplication = {
  study: SubjectStudy;
  lesson: StudyLesson;
};

export type StudyDependencies = {
  /** Where the study book lives; without it nothing is remembered between prompts. */
  studyFile?: string;
  /** The reference cache from `reference.ts`. */
  cacheFile?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => number;
};

const MAX_SUBJECTS = 200;
const MAX_BUILDS = 24;
const MAX_MATERIALS = 8;
const MAX_SCALES = 4;
const MAX_COLOURS = 6;

/**
 * A fact from one page is not a blueprint. Facts start at 60% and move with the evidence: a
 * build that scores better than this subject's best raises the share, one that scores worse
 * gives some of it back to the authored recipe. The floor keeps a single bad prompt from
 * throwing the research away, and the ceiling keeps a lucky one from overrunning the recipe.
 */
export const STARTING_STRENGTH = 0.6;

export const EMPTY_LESSON: StudyLesson = {
  runs: 0,
  strength: STARTING_STRENGTH,
  bestScore: 0,
  updatedAt: 0,
  direction: 1,
  step: 0.2,
};

/** How far one build moves the strength, and the smallest step it will take. */
export const MAX_STEP = 0.2;
export const MIN_STEP = 0.05;

/* ------------------------------------------------------------------ */
/* Reading a description like a modeller                               */
/* ------------------------------------------------------------------ */

/** Materials a part can be made of, strongest and most specific first. */
const MATERIAL_WORDS: Array<{ pattern: RegExp; surface: StudySurface }> = [
  { pattern: /\b(?:thatch|thatched|straw|reeds?|shingles?|shingled)\b/i, surface: "roof" },
  { pattern: /\b(?:membrane|membranous|gossamer|translucent|see-through)\b/i, surface: "membrane" },
  { pattern: /\b(?:stone|stones|rock|granite|sandstone|limestone|masonry|brick|bricks|concrete|slate)\b/i, surface: "stone" },
  { pattern: /\b(?:wood|wooden|timber|planks?|logs?|bark|oak|cedar|pine)\b/i, surface: "wood" },
  { pattern: /\b(?:metal|metallic|steel|iron|bronze|brass|copper|aluminium|aluminum|chrome|silver)\b/i, surface: "metal" },
  { pattern: /\b(?:cloth|fabric|textile|wool|woollen|woolen|linen|silk|cotton|felt)\b/i, surface: "cloth" },
  { pattern: /\b(?:foliage|leaves|leafy|moss|mossy|grass|grassland)\b/i, surface: "leaf" },
];

/**
 * Parts a plan can name. Only the ones a description actually talks about matter; the point of
 * the list is to tie a material to the part it belongs to instead of recolouring the model.
 */
const PART_WORDS = [
  "wing", "wingtip", "fin", "flipper", "tail", "body", "thorax", "abdomen", "head", "eye", "leg",
  "antenna", "stinger", "carapace", "beak", "feather", "horn", "ear", "snout", "mane", "paw",
  "hoof", "roof", "wall", "door", "window", "chimney", "post", "ring", "rim", "bucket", "crank",
  "plank", "beam", "rafter", "floor", "pillar", "column", "step", "wheel", "tyre", "tire", "cab",
  "bonnet", "hood", "trunk", "bumper", "grille", "mirror", "seat", "blade", "grip", "guard",
  "hilt", "pommel", "shield", "handle", "shaft", "tabard", "helmet", "visor", "cape", "cloak",
  "armour", "armor", "skirt", "boot", "glove", "hand", "arm", "torso", "chest", "neck", "hair",
  "face", "branch", "leaf", "cap", "stem", "gills", "spout", "lid", "base", "bowl", "mug",
  "cabin", "hull", "mast", "sail", "deck", "keel", "fuselage", "cockpit", "windscreen",
  "turret", "barrel", "scope", "stock", "trigger", "spine", "shell", "claw", "fang",
];

/** Singular, letters-only form of a part word, so "wings", "Wing" and "wingtip" meet. */
export function normalizePart(value: string): string {
  const clean = value.toLowerCase().replace(/[^a-z]/g, "");
  if (clean.length <= 3) return clean;
  if (clean.endsWith("ies")) return `${clean.slice(0, -3)}y`;
  if (clean.endsWith("ves")) return `${clean.slice(0, -3)}f`;
  if (clean.endsWith("ss") || clean.endsWith("us")) return clean;
  return clean.endsWith("s") ? clean.slice(0, -1) : clean;
}

const COLOUR_WORDS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /\b(?:pale pink|pink)\b/i, name: "pink" },
  { pattern: /\b(?:brown|brownish|tan|fawn|chestnut)\b/i, name: "brown" },
  { pattern: /\b(?:black|blackish|dark)\b/i, name: "black" },
  { pattern: /\b(?:white|whitish|pale|cream|ivory)\b/i, name: "white" },
  { pattern: /\b(?:yellow|yellowish|golden|gold)\b/i, name: "yellow" },
  { pattern: /\b(?:orange|ginger|rust)\b/i, name: "orange" },
  { pattern: /\b(?:red|reddish|crimson|scarlet)\b/i, name: "red" },
  { pattern: /\b(?:green|greenish|olive)\b/i, name: "green" },
  { pattern: /\b(?:blue|bluish|azure)\b/i, name: "blue" },
  { pattern: /\b(?:grey|gray|greyish|grayish|silver)\b/i, name: "grey" },
  { pattern: /\b(?:purple|violet|magenta)\b/i, name: "purple" },
];

/** Number words a description uses for size, as a multiplier. */
const FACTOR_WORDS: Array<{ pattern: string; factor: number }> = [
  { pattern: "twice", factor: 2 },
  { pattern: "two times", factor: 2 },
  { pattern: "three times", factor: 3 },
  { pattern: "four times", factor: 4 },
  { pattern: "double", factor: 2 },
  { pattern: "triple", factor: 3 },
  { pattern: "half", factor: 0.5 },
  { pattern: "1\\.5\\s*(?:x|×|times)", factor: 1.5 },
  { pattern: "2\\s*(?:x|×)", factor: 2 },
  { pattern: "3\\s*(?:x|×)", factor: 3 },
];

const DIMENSION = "(long|wide|tall|high|large|big|thick|deep|broad|short)";

function factorPattern(): string {
  return FACTOR_WORDS.map((entry) => `(?:${entry.pattern})`).join("|");
}

function factorOf(text: string): number | null {
  for (const entry of FACTOR_WORDS) {
    if (new RegExp(`\\b(?:${entry.pattern})\\b`, "i").test(text)) return entry.factor;
  }
  return null;
}

/** The part word closest to an anchor, searching only inside a window. */
function closestPart(text: string, anchor: number, from: number, to: number): { part: string; index: number } | null {
  let best: { part: string; index: number; distance: number } | null = null;
  for (const word of PART_WORDS) {
    const pattern = new RegExp(`\\b${word}s?\\b`, "gi");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      if (match.index < from || match.index >= to) continue;
      const distance = Math.abs(match.index - anchor);
      if (!best || distance < best.distance) best = { part: word, index: match.index, distance };
    }
  }
  return best ? { part: best.part, index: best.index } : null;
}

/**
 * Ties a material word to the part it describes.
 *
 * English puts the material before the noun when it is an adjective (“wooden posts”) and after
 * it when it is a predicate (“the roof is made of thatch”). Reading it the wrong way round is
 * how a researched description would paint the posts' wood onto the stone ring, so the words
 * between the two decide: a copula or “made of” means the part came first.
 */
function bindPart(text: string, at: number, length: number): string | null {
  const sentenceBreak = /\.\s+(?=[A-Z0-9“"'(])/;
  const after = closestPart(text, at + length, at + length, at + length + 45);
  const before = closestPart(text, at, Math.max(0, at - 45), at);
  const gapAfter = text.slice(at + length, after?.index ?? at + length);
  const gapBefore = before ? text.slice(before.index + before.part.length, at) : "";
  // A part in the next sentence is a coincidence, not the thing being described. That is how a
  // described beetle's wings became its body: the following sentence happened to start with one.
  const afterHere: { part: string } | null = after && !sentenceBreak.test(gapAfter) ? after : null;
  const beforeHere: { part: string } | null = before && !sentenceBreak.test(gapBefore) ? before : null;
  const predicate = /\b(?:is|are|was|were|made|of|from|consists?|formed)\b/i;
  // “the walls are stone” puts the part before the material; “wooden posts” puts it after. The
  // older code only asked whether the material was a predicate, so “the walls are stone and the
  // roof is made of planks” bound the stone to the roof — the one part that was not stone.
  const beforeIsPredicate = predicate.test(gapBefore);
  const afterIsPredicate = predicate.test(gapAfter);
  if (beforeHere && beforeIsPredicate && !afterIsPredicate) return beforeHere.part;
  // Without a predicate the part has to follow the material closely: “a stone wishing well … with
  // a thatched roof” is a stone *well*, and a roof forty characters away is the next clause.
  const afterNear = closestPart(text, at + length, at + length, at + length + 18);
  const nearHere = afterNear && !sentenceBreak.test(text.slice(at + length, afterNear.index)) ? afterNear : null;
  if (nearHere && !afterIsPredicate) return nearHere.part;
  if (beforeHere) return beforeHere.part;
  if (afterHere) return afterHere.part;
  return null;
}

/** Every material the description ties to a part (or to the subject as a whole). */
export function readMaterials(text: string): StudyMaterial[] {
  const facts: StudyMaterial[] = [];
  const seen = new Set<string>();
  for (const { pattern, surface } of MATERIAL_WORDS) {
    const global = new RegExp(pattern.source, "gi");
    let match: RegExpExecArray | null;
    while ((match = global.exec(text)) && facts.length < MAX_MATERIALS) {
      const part = bindPart(text, match.index, match[0].length);
      const key = `${surface}:${part ?? ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      facts.push({ part, surface, evidence: match[0].toLowerCase() });
    }
  }
  return facts;
}

/** Sizes a description states relative to the subject or its body. */
export function readScales(text: string): StudyScale[] {
  const scales: StudyScale[] = [];
  const seen = new Set<string>();
  const add = (part: string, factor: number, dimension: string, evidence: string, relativeTo: string | null = null) => {
    const key = `${normalizePart(part)}:${dimension}`;
    if (seen.has(key)) return;
    seen.add(key);
    scales.push({
      part: normalizePart(part),
      factor,
      axis: /tall|high/.test(dimension) ? "y" : "longest",
      relativeTo: relativeTo ? normalizePart(relativeTo) : null,
      evidence,
    });
  };

  // "its wingspan is twice the body length": the wingspan is the wings.
  const span = new RegExp(`\\bwingspan\\b[^.]{0,80}?\\b(${factorPattern()})\\b[^.]{0,60}?\\b(body|length|width|size)\\b`, "i").exec(text);
  if (span) {
    const factor = factorOf(span[1]);
    if (factor) add("wings", factor, "wide", span[0].trim().slice(0, 120), span[2]);
  }

  // "the tail is twice as long as the body", "the cap is twice as wide as the stem".
  const ratio = new RegExp(`\\b([a-z-]{3,})\\s+(?:is|are|being)?\\s*(?:about\\s+)?(${factorPattern()})\\s+(?:as\\s+)?${DIMENSION}s?(?:\\s+(?:as\\s+|of\\s+)?(?:the\\s+)?([a-z-]{3,}))?`, "gi");
  let match: RegExpExecArray | null;
  while ((match = ratio.exec(text)) && scales.length < MAX_SCALES) {
    const part = normalizePart(match[1]);
    if (!PART_WORDS.some((word) => normalizePart(word) === part)) continue;
    const factor = factorOf(match[2]);
    if (!factor || factor === 1) continue;
    const captured = match[4];
    const against = captured && PART_WORDS.some((word) => normalizePart(word) === normalizePart(captured)) ? captured : null;
    add(part, factor, match[3], match[0].trim().slice(0, 120), against);
  }
  return scales.slice(0, MAX_SCALES);
}

/** Colours the description names, in the order it names them. */
export function readColours(text: string): string[] {
  const found: Array<{ at: number; name: string }> = [];
  for (const { pattern, name } of COLOUR_WORDS) {
    const match = pattern.exec(text);
    if (match) found.push({ at: match.index, name });
  }
  const ordered = found.sort((left, right) => left.at - right.at).map((entry) => entry.name);
  return [...new Set(ordered)].slice(0, MAX_COLOURS);
}

/** Turns a looked-up description into the facts the planner can use. */
export function parseStudy(prompt: string, reference: SubjectReference, now = Date.now()): SubjectStudy {
  const text = `${reference.title}. ${reference.extract}`.replace(/\s+/g, " ").trim();
  return {
    query: subjectQuery(prompt) || reference.title,
    title: reference.title,
    extract: reference.extract,
    materials: readMaterials(text),
    scales: readScales(text),
    colours: readColours(text),
    source: reference.source,
    url: reference.url,
    studiedAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* The study book                                                      */
/* ------------------------------------------------------------------ */

function keyOf(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

function isStudyRecord(value: unknown): value is StudyRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<StudyRecord>;
  const study = record.study as Partial<SubjectStudy> | undefined;
  const lesson = record.lesson as Partial<StudyLesson> | undefined;
  return !!study && typeof study.title === "string" && typeof study.extract === "string"
    && Array.isArray(study.materials) && Array.isArray(study.scales)
    && !!lesson && typeof lesson.runs === "number" && typeof lesson.strength === "number"
    && Array.isArray(record.builds);
}

/** A missing or damaged book is simply empty; a bad file must not stop a build. */
export function readStudyBook(file: string): StudyBook {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!parsed || typeof parsed !== "object") return { version: 1, subjects: {} };
    const subjects = (parsed as { subjects?: unknown }).subjects;
    if (!subjects || typeof subjects !== "object") return { version: 1, subjects: {} };
    const clean: Record<string, StudyRecord> = {};
    for (const [key, value] of Object.entries(subjects as Record<string, unknown>)) {
      if (isStudyRecord(value)) clean[keyOf(key)] = value;
    }
    return { version: 1, subjects: clean };
  } catch {
    return { version: 1, subjects: {} };
  }
}

function writeStudyBook(file: string, book: StudyBook): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(book, null, 2)}\n`, "utf8");
  } catch {
    // A read-only disk means the app forgets between prompts, not that the build fails.
  }
}

/** The record for a prompt's subject, or null when it has never been studied. */
export function findStudyRecord(book: StudyBook, prompt: string): StudyRecord | null {
  const key = keyOf(subjectQuery(prompt));
  if (!key) return null;
  return book.subjects[key] ?? null;
}

/** Stores a study, keeping the lesson the subject has already earned. */
export function rememberStudy(file: string, study: SubjectStudy): StudyRecord {
  const book = readStudyBook(file);
  const key = keyOf(study.query);
  const previous = book.subjects[key];
  const record: StudyRecord = {
    study,
    lesson: previous?.lesson ?? EMPTY_LESSON,
    builds: previous?.builds ?? [],
  };
  book.subjects[key] = record;
  const keys = Object.keys(book.subjects);
  if (keys.length > MAX_SUBJECTS) {
    // Oldest first: an unstudied subject costs one lookup to learn again.
    const ordered = keys.sort((left, right) => (book.subjects[left].study.studiedAt) - (book.subjects[right].study.studiedAt));
    for (const stale of ordered.slice(0, keys.length - MAX_SUBJECTS)) delete book.subjects[stale];
  }
  writeStudyBook(file, book);
  return record;
}

/**
 * The book's half of the learning loop: a one-dimensional hill climb on how strongly the studied
 * facts are applied.
 *
 * A build that beats the subject's best keeps walking in the same direction; one that scores
 * worse turns around and takes a smaller step; a build that ties holds still. So the same prompt
 * built again is measurably better until the studied facts are applied as stated, then it stays
 * at that ceiling instead of oscillating around it. Material facts are discrete and always apply
 * in full, so the climb moves the proportions, where a strength between 0 and 1 is meaningful.
 */
export function learnFromBuild(lesson: StudyLesson, score: number, now = Date.now()): StudyLesson {
  const bounded = Math.max(0, Math.min(1, Number.isFinite(score) ? score : 0));
  const runs = lesson.runs + 1;
  const direction = lesson.direction ?? 1;
  const step = Math.min(MAX_STEP, Math.max(MIN_STEP, lesson.step ?? MAX_STEP));
  const clamp = (value: number): number => Math.round(Math.min(1, Math.max(0.2, value)) * 100) / 100;
  if (bounded > lesson.bestScore + 0.01) {
    return {
      runs,
      strength: clamp(lesson.strength + direction * step),
      bestScore: Math.round(bounded * 1000) / 1000,
      updatedAt: now,
      direction,
      step,
    };
  }
  if (bounded < lesson.bestScore - 0.01) {
    const reversed: 1 | -1 = direction === 1 ? -1 : 1;
    const smaller = Math.max(MIN_STEP, Math.round(step * 0.6 * 1000) / 1000);
    return {
      runs,
      strength: clamp(lesson.strength + reversed * smaller),
      bestScore: lesson.bestScore,
      updatedAt: now,
      direction: reversed,
      step: smaller,
    };
  }
  // A tie is the ceiling (or a build the study cannot influence): hold the strength.
  return { runs, strength: lesson.strength, bestScore: lesson.bestScore, updatedAt: now, direction, step };
}

/** Records what a build did with the study and updates how far to trust it next time. */
export function recordOutcome(
  file: string,
  prompt: string,
  build: Omit<StudyBuild, "at"> & { at?: number },
  now = Date.now(),
): StudyRecord | null {
  const book = readStudyBook(file);
  const key = keyOf(subjectQuery(prompt));
  const record = key ? book.subjects[key] : undefined;
  if (!record) return null;
  const lesson = learnFromBuild(record.lesson, build.score, now);
  const builds = [{ ...build, at: build.at ?? now }, ...record.builds].slice(0, MAX_BUILDS);
  const updated: StudyRecord = { ...record, lesson, builds };
  book.subjects[key] = updated;
  writeStudyBook(file, book);
  return updated;
}

/* ------------------------------------------------------------------ */
/* Studying a prompt                                                   */
/* ------------------------------------------------------------------ */

/** A short phrase for the progress line and the result notes. */
export function studySummary(study: SubjectStudy): string {
  const facts = [
    ...study.materials.map((fact) => `${fact.surface}${fact.part ? ` on the ${fact.part}` : ""}`),
    ...study.scales.map((scale) => `${scale.part} ×${scale.factor}`),
  ];
  if (facts.length) return facts.slice(0, 4).join(", ");
  if (study.colours.length) return study.colours.slice(0, 3).join(", ");
  // No part-level fact: the first sentence still says what the thing is, which is more useful in
  // the progress line than repeating the title.
  const first = study.extract.split(/(?<=[.!?])\s+/)[0]?.trim() ?? "";
  if (first) return first.length > 130 ? `${first.slice(0, 127)}…` : first;
  return study.title;
}

/**
 * Looks the prompt's subject up (or recalls it) and parses the description into facts.
 * Never throws: research is an enhancement, and a build without it must still happen.
 */
export async function studySubject(
  prompt: string,
  dependencies: StudyDependencies = {},
): Promise<{ record: StudyRecord; fromMemory: boolean; summary: string } | null> {
  const query = subjectQuery(prompt);
  if (!query || dependencies.signal?.aborted) return null;
  const now = dependencies.now ?? Date.now;

  if (dependencies.studyFile) {
    const book = readStudyBook(dependencies.studyFile);
    const remembered = findStudyRecord(book, prompt);
    if (remembered) {
      return { record: remembered, fromMemory: true, summary: studySummary(remembered.study) };
    }
    // “a guy in blue cloths” is not a subject, but “guy” is. A phrase inherits what the background
    // worker already learned about its head noun instead of looking the whole sentence up again.
    if (query.toLowerCase() !== prompt.trim().toLowerCase()) {
      const inherited = findStudyRecord(book, query);
      if (inherited) {
        return { record: inherited, fromMemory: true, summary: studySummary(inherited.study) };
      }
    }
  }

  let reference: SubjectReference | null = null;
  try {
    reference = await researchSubject(prompt, {
      cacheFile: dependencies.cacheFile,
      fetchImpl: dependencies.fetchImpl,
      timeoutMs: dependencies.timeoutMs,
      signal: dependencies.signal,
    });
  } catch {
    return null;
  }
  if (!reference || dependencies.signal?.aborted) return null;

  const study = parseStudy(prompt, reference, now());
  const record = dependencies.studyFile
    ? rememberStudy(dependencies.studyFile, study)
    : { study, lesson: EMPTY_LESSON, builds: [] };
  return { record, fromMemory: false, summary: studySummary(study) };
}
