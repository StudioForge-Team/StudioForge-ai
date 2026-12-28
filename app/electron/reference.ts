import fs from "node:fs";
import path from "node:path";

/**
 * Looks up what the prompt is actually describing before any geometry is built.
 * This is deliberately keyless: Wikipedia's public API for encyclopedic subjects and
 * DuckDuckGo's public results for everything else. Results are cached locally, so the app
 * remembers what it learned instead of asking the user to teach the same subject again.
 */

export type SubjectReference = {
  /** The resolved subject, e.g. "Axolotl". */
  title: string;
  /** A short factual description used to guide the mesh designer. */
  extract: string;
  description?: string;
  url?: string;
  /** A representative image, used as the photo for the true 3D sculptor. */
  image?: string;
  source: "Wikipedia" | "DuckDuckGo";
};

export type ResearchDependencies = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** A local JSON cache of subjects the app has already looked up. */
  cacheFile?: string;
  /** Stops a lookup promptly when the user stops the build. */
  signal?: AbortSignal;
};

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
}

/** Statuses worth one more try: throttling and the transient server errors Wikipedia emits. */
const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * One polite retry before a lookup gives up.
 *
 * Wikipedia answers a burst of lookups with HTTP 429 and a Retry-After header, and the old path
 * treated that as “no reference” and fell through to a source with no appearance text, which is
 * why a throttled build studied nothing. Honouring the header for a moment keeps the good source.
 */
/**
 * Wikipedia asks for several seconds between requests when it throttles; waiting less than it asks
 * for just earns another 429 and loses the whole study. One real wait per lookup is worth it — the
 * words are cached afterwards — but a second call in the same burst must not wait again.
 */
let throttledUntil = 0;

export async function politeFetch(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  let response = await fetchImpl(url, { signal: requestSignal(signal, timeoutMs), headers });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (response.ok || !RETRYABLE.has(response.status) || signal?.aborted) break;
    // Another lookup in this burst already learned we are throttled; fall through quickly.
    if (Date.now() < throttledUntil) break;
    const header = Number(response.headers.get("retry-after"));
    const wait = Number.isFinite(header) && header > 0 ? Math.min(6_000, header * 1000) : 500 * (attempt + 1);
    throttledUntil = Date.now() + wait + 2_000;
    await new Promise((resolve) => setTimeout(resolve, wait));
    response = await fetchImpl(url, { signal: requestSignal(signal, timeoutMs), headers });
  }
  if (!response.ok && RETRYABLE.has(response.status)) throttledUntil = Math.max(throttledUntil, Date.now() + 20_000);
  return response;
}

export type CachedSubjectReference = {
  query: string;
  reference: SubjectReference;
  cachedAt: number;
};

// The lead paragraph and the appearance description share this budget. At 1050 the article's
// own description was chopped off after its first sentence, which left the study with nothing to
// read; it is a reference text, not a chat message, so a little more of it is safe.
const MAX_EXTRACT = 1_400;
const MAX_CACHE_ENTRIES = 120;
const STOP_WORDS = new Set(["the", "and", "with", "for", "from", "that", "this", "into", "over", "under", "style", "styled"]);
const STYLE_WORDS = /\b(?:low[- ]?poly|lowpoly|stylized|stylised|realistic|photorealistic|cartoon|anime|chibi|pixel|pixelated|blocky|toy|minifig|plush|abstract|surreal|cyberpunk|steampunk)\b/gi;

/** The searchable subject, without prompt dressing such as “a low-poly … with …”. */
export function subjectQuery(prompt: string): string {
  const cleaned = prompt
    .replace(/\s+/g, " ")
    .replace(/^(please\s+)?(make|create|build|generate|model|sculpt)\s+(me\s+)?/i, "")
    .replace(/^(a|an|the)\s+/i, "")
    .replace(/\b(?:with|that|which|made of|built from|featuring|in the style of|wearing|holding|carrying|in a|in an|in the|on a|on an|on the)\b[\s\S]*$/i, "")
    .replace(STYLE_WORDS, " ")
    .replace(/[.,;:!?].*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean).slice(0, 8).join(" ");
  return words.slice(0, 90) || prompt.trim().slice(0, 90);
}

function cacheQuery(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function sameQuery(left: string, right: string): boolean {
  const a = cacheQuery(left).split(" ").filter(Boolean);
  const b = cacheQuery(right).split(" ").filter(Boolean);
  if (!a.length || a.length !== b.length) return false;
  return a.every((word, index) => word === b[index] || withinOneEdit(word, b[index]));
}

function isCachedReference(value: unknown): value is CachedSubjectReference {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CachedSubjectReference>;
  const reference = item.reference as Partial<SubjectReference> | undefined;
  return typeof item.query === "string" && typeof item.cachedAt === "number" && Number.isFinite(item.cachedAt) &&
    !!reference && typeof reference.title === "string" && typeof reference.extract === "string" &&
    (reference.source === "Wikipedia" || reference.source === "DuckDuckGo");
}

/** Reads the app's own lookup memory. A missing or damaged cache is simply empty. */
export function readReferenceCache(file: string): CachedSubjectReference[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isCachedReference).slice(0, MAX_CACHE_ENTRIES);
  } catch {
    return [];
  }
}

/** Stores a successful lookup without making the network request again next time. */
export function rememberReference(file: string, query: string, reference: SubjectReference): CachedSubjectReference[] {
  const cleanQuery = cacheQuery(query).slice(0, 120);
  const cleanReference: SubjectReference = {
    title: reference.title.trim().slice(0, 160),
    extract: shortExtract(reference.extract).slice(0, MAX_EXTRACT),
    description: reference.description?.trim().slice(0, 300),
    url: reference.url?.slice(0, 600),
    image: reference.image?.slice(0, 1_000),
    source: reference.source,
  };
  if (!cleanQuery || !cleanReference.title || !cleanReference.extract) return readReferenceCache(file);
  const cached = readReferenceCache(file);
  const existing = cached.find((entry) => sameQuery(entry.query, cleanQuery));
  // A throttled Wikipedia falls through to DuckDuckGo, whose one-line abstract often says nothing
  // about how the subject looks. That fallback must not erase the description an earlier
  // successful Wikipedia lookup stored. A real Wikipedia refresh still replaces it.
  if (existing
    && existing.reference.source === "Wikipedia"
    && cleanReference.source !== "Wikipedia"
    && looksDescriptive(existing.reference.extract)
    && !looksDescriptive(cleanReference.extract)) {
    return cached;
  }
  const entries = cached.filter((entry) => !sameQuery(entry.query, cleanQuery));
  const saved = [{ query: cleanQuery, reference: cleanReference, cachedAt: Date.now() }, ...entries]
    .slice(0, MAX_CACHE_ENTRIES);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`, "utf8");
  } catch {
    // A read-only or full disk must not stop a mesh from being built.
  }
  return saved;
}

/** Finds a cached lookup by subject, tolerating one typo per word. */
export function findCachedReference(file: string, query: string): SubjectReference | null {
  return readReferenceCache(file).find((entry) => sameQuery(entry.query, query))?.reference ?? null;
}

export function shortExtract(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_EXTRACT) return clean;
  const cut = clean.slice(0, MAX_EXTRACT);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return (sentence > 120 ? cut.slice(0, sentence + 1) : cut).trim();
}

function json<T>(value: unknown): T | null {
  return value && typeof value === "object" ? value as T : null;
}

function words(value: string): string[] {
  return (value.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length > 1 && !STOP_WORDS.has(word));
}

/** Matches a typo such as “jhon” to “john” without accepting unrelated words. */
function withinOneEdit(left: string, right: string): boolean {
  if (left === right) return true;
  if (left.length < 4 || right.length < 4) return false;
  if (left.length === right.length) {
    const differing: number[] = [];
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) differing.push(index);
      if (differing.length > 2) break;
    }
    if (differing.length === 2 && differing[0] + 1 === differing[1]) {
      const swapped = [...left];
      [swapped[differing[0]], swapped[differing[1]]] = [swapped[differing[1]], swapped[differing[0]]];
      return swapped.join("") === right;
    }
  }
  if (Math.abs(left.length - right.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (left.length > right.length) i += 1;
    else if (left.length < right.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return edits + (left.length - i) + (right.length - j) <= 1;
}

function titleMatches(query: string, title: string): boolean {
  const requested = words(query);
  const actual = words(title);
  return requested.length > 0 && requested.every((word) => actual.some((candidate) => withinOneEdit(word, candidate)));
}

/**
 * “stone wishing well” has no article of its own; “Wishing well” is the thing asked about and the
 * qualifier is only a material. A title that covers the head noun and most of the query is the
 * subject, where requiring every word finds nothing at all.
 */
function titleCovers(query: string, title: string): boolean {
  const requested = words(query);
  const actual = words(title);
  if (!requested.length) return false;
  const head = requested[requested.length - 1];
  if (!actual.some((candidate) => withinOneEdit(head, candidate))) return false;
  const covered = requested.filter((word) => actual.some((candidate) => withinOneEdit(word, candidate))).length;
  return covered >= Math.ceil(requested.length * 0.6);
}

/** A candidate title is the subject when it names it fully or at least covers its head noun. */
function titleIsSubject(query: string, title: string): boolean {
  return titleMatches(query, title) || titleCovers(query, title);
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    if (entity.startsWith("#")) {
      const hex = entity[1]?.toLowerCase() === "x";
      const code = Number.parseInt(hex ? entity.slice(2) : entity.slice(1), hex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const named: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " };
    return named[entity.toLowerCase()] ?? match;
  });
}

export function cleanHtml(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

export type WebResult = { title: string; snippet: string; url?: string };

export function resultUrl(href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    const parsed = new URL(href.startsWith("//") ? `https:${href}` : href);
    const target = parsed.searchParams.get("uddg");
    return target ? decodeURIComponent(target) : parsed.toString();
  } catch {
    return undefined;
  }
}

/** DuckDuckGo's HTML endpoint works without a key and covers subjects Wikipedia does not have. */
export function parseSearchResults(html: string): WebResult[] {
  const titles = [...html.matchAll(/<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)];
  const snippets = [...html.matchAll(/<a\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi)];
  return titles.map((match, index) => {
    const openingTag = match[0].slice(0, match[0].indexOf(">"));
    const href = /href="([^"]*)"/i.exec(openingTag)?.[1];
    return {
      title: cleanHtml(match[1]),
      snippet: cleanHtml(snippets[index]?.[1] ?? ""),
      url: resultUrl(href),
    };
  });
}

async function wikipedia(query: string, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<SubjectReference | null> {
  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=5&format=json&utf8=1`;
  const searchRes = await politeFetch(fetchImpl, searchUrl, { "User-Agent": "StudioForgeAI/0.1 (mesh reference lookup)" }, timeoutMs, signal);
  if (!searchRes.ok) return null;
  const search = json<{ query?: { search?: Array<{ title?: string }> } }>(await searchRes.json());
  // Search returns fuzzy matches. “jhon pork” once resolved to Cheese fries because the first
  // result was accepted blindly; only accept a title that actually contains the subject.
  // A disambiguation page says nothing about how the subject looks; “noob” resolves to one.
  // Skip those and let the next candidate (or the head-noun retry) answer instead.
  const title = search?.query?.search?.find((item) => typeof item.title === "string"
    && !/\(disambiguation\)/i.test(item.title)
    && titleIsSubject(query, item.title))?.title;
  if (!title) return null;

  const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
  const summaryRes = await politeFetch(fetchImpl, summaryUrl, { "User-Agent": "StudioForgeAI/0.1 (mesh reference lookup)" }, timeoutMs, signal);
  if (!summaryRes.ok) return null;
  const summary = json<{
    title?: string;
    extract?: string;
    description?: string;
    content_urls?: { desktop?: { page?: string } };
    thumbnail?: { source?: string };
    originalimage?: { source?: string };
  }>(await summaryRes.json());
  const intro = typeof summary?.extract === "string" ? summary.extract : "";
  if (!intro) return null;
  const appearance = await wikipediaAppearance(title, fetchImpl, timeoutMs, signal);
  return {
    title: summary?.title?.trim() || title,
    extract: shortExtract(appearance ? `${intro.slice(0, 700)}\nAppearance: ${appearance}` : intro),
    description: summary?.description?.trim(),
    url: summary?.content_urls?.desktop?.page,
    image: summary?.originalimage?.source ?? summary?.thumbnail?.source,
    source: "Wikipedia",
  };
}

/**
 * The lead paragraph often omits the details a sculptor needs. Read the page's own description,
 * morphology and colour sections, then add the first sentence anywhere on the page that names a
 * colour. A study built only from a lead paragraph usually learns nothing at all, because the
 * lead is about taxonomy rather than about what the thing looks like.
 */
async function wikipediaAppearance(title: string, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&titles=${encodeURIComponent(title)}&format=json&utf8=1`;
  try {
    const response = await politeFetch(fetchImpl, url, { "User-Agent": "StudioForgeAI/0.1 (mesh reference lookup)" }, timeoutMs, signal);
    if (!response.ok) return "";
    const body = json<{ query?: { pages?: Record<string, { extract?: string }> } }>(await response.json());
    const text = Object.values(body?.query?.pages ?? {})[0]?.extract ?? "";
    if (!text) return "";
    const squashed = (value: string): string => value.replace(/\n+/g, " ").replace(/\s+/g, " ").trim();
    // Articles do not agree on the heading: Description, Coloration, Morphology, Physical
    // characteristics, Identification. Take the first few that could describe the appearance.
    const headings = [...text.matchAll(/^==+\s*([^=\n]+?)\s*==+\s*$/gm)];
    const sections = headings.map((match, index) => ({
      heading: match[1],
      body: text.slice((match.index ?? 0) + match[0].length, headings[index + 1]?.index ?? text.length),
    }));
    const wanted = /(descr|appear|characteristic|morpholog|anatom|colou?r|identif|physical|size)/i;
    const chosen = sections.filter((section) => wanted.test(section.heading)).slice(0, 3);
    const blocks = chosen.length ? chosen : [{ heading: "", body: text.slice(0, 1_600) }];
    const base = blocks
      .map((section) => squashed(section.body).slice(0, 400))
      .join(" ")
      .slice(0, 560);
    if (!base) return "";
    // Articles do not put the appearance in a predictable section: a knight's armour and a
    // mushroom's cap are each described wherever the article happens to mention them. Keep the
    // sentences that talk about a part, a material or a colour, so the study has something to
    // read even when no heading matched.
    const relevent = squashed(text)
      .split(/(?<=[.!?])\s+/)
      .filter((sentence) => sentence.length < 320 && !base.includes(sentence.slice(0, 40))
        && /\b(?:roof|wall|wing|cap|stem|gills?|helmet|visor|armou?r|shield|blade|hilt|wheel|tyre|tire|tower|door|window|chimney|legs?|body|head|tail|horns?|ears?|snout|fur|feathers?|scales?|plates?|post|ring|rim|beam|planks?|stone|brick|wood|wooden|timber|metal|steel|iron|bronze|brass|copper|cloth|fabric|leather|silk|wool|thatch|straw|gold|silver)\b/i.test(sentence))
      .slice(0, 6)
      .join(" ")
      .slice(0, 520);
    const combined = base && relevent ? `${base} ${relevent}` : relevent || base;
    const colour = squashed(text)
      .split(/(?<=[.!?])\s+/)
      .find((sentence) => /\b(pale pink|pink|brown|tan|green|grey|gray|black|white|yellow|red|blue|orange|purple|olive|gold)\b/i.test(sentence)
        && !combined.includes(sentence.slice(0, 40)));
    return shortExtract(colour ? `${combined} ${colour.slice(0, 240)}` : combined).slice(0, 900);
  } catch {
    return "";
  }
}

async function duckduckgo(query: string, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<SubjectReference | null> {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const res = await fetchImpl(url, { signal: requestSignal(signal, timeoutMs) });
  if (!res.ok) return null;
  const body = json<{ Heading?: string; AbstractText?: string; AbstractURL?: string; Image?: string }>(await res.json());
  const heading = typeof body?.Heading === "string" ? body.Heading.trim() : "";
  const extract = typeof body?.AbstractText === "string" ? shortExtract(body.AbstractText) : "";
  if (!heading || !extract || !titleIsSubject(query, heading)) return null;
  return {
    title: heading,
    extract,
    url: body?.AbstractURL,
    image: typeof body?.Image === "string" && /^https:\/\//i.test(body.Image) ? body.Image : undefined,
    source: "DuckDuckGo",
  };
}

export async function fetchSearchResults(query: string, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<WebResult[]> {
  const response = await politeFetch(
    fetchImpl,
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    { "User-Agent": "Mozilla/5.0 StudioForgeAI/0.1 (mesh reference lookup)" },
    timeoutMs,
    signal,
  );
  // 202 is DuckDuckGo's bot challenge page, which has no results in it.
  if (response.status !== 200) return [];
  return parseSearchResults(await response.text())
    .map((result) => ({ ...result, title: cleanHtml(result.title), snippet: cleanHtml(result.snippet) }));
}

/** Appearance words matter more than the headline for an image-to-3D reference. */
function appearanceScore(result: WebResult): number {
  const text = `${result.title} ${result.snippet}`;
  const appearance = /\b(?:appearance|looks?|wears|wearing|clothing|clothes|body|head|face|eyes|hair|skin|colour|color|uniform|shirt|armor|armour|fur|feathers|scales)\b/i.test(text);
  return result.snippet.length + (appearance ? 500 : 0);
}

async function duckduckgoHtml(query: string, fetchImpl: typeof fetch, timeoutMs: number, signal?: AbortSignal): Promise<SubjectReference | null> {
  const primary = await fetchSearchResults(query, fetchImpl, timeoutMs, signal);
  // Headlines often say “pig man” without saying what that means. Ask for the appearance
  // explicitly when the first page of results has no body/clothing details.
  const appearance = primary.some((result) => appearanceScore(result) >= 500)
    ? []
    : await fetchSearchResults(`${query} appearance`, fetchImpl, timeoutMs, signal);
  const results = [...primary, ...appearance]
    .filter((result) => result.title && titleIsSubject(query, result.title));
  if (!results.length) return null;
  const scored = results
    .map((result) => ({ result, score: appearanceScore(result) }))
    .sort((left, right) => right.score - left.score);
  const best = scored[0]?.result;
  if (!best) return null;
  // Do not put a meme-page headline into the painter prompt. The snippet carries the
  // appearance; the headline often pulls the image model toward a generic portrait.
  const extract = shortExtract(best.snippet || best.title);
  if (!extract) return null;
  return { title: best.title, extract, url: best.url, source: "DuckDuckGo" };
}

/**
 * Words that make a description useful to a modeller: what it is made of, what parts it has, what
 * colour it is. A one-line abstract usually has none of them.
 */
const APPEARANCE_WORDS = /\b(?:appearance|colou?r|roof|wall|wing|cap|stem|gills?|helmet|visor|armou?r|shield|blade|wheel|tyre|tire|tower|door|window|legs?|body|head|tail|horns?|ears?|snout|fur|feathers?|scales?|plates?|post|ring|rim|beam|planks?|stone|brick|wood|wooden|timber|metal|steel|iron|bronze|brass|copper|cloth|fabric|leather|silk|wool|thatch|straw|black|white|brown|grey|gray|yellow|red|green|blue|gold|silver)\b/i;

/** True when the text says something about how the subject looks, not only what it is called. */
export function looksDescriptive(text: string): boolean {
  return APPEARANCE_WORDS.test(text);
}

/** Content words in a title that the query did not ask for: “South”, “Australia”, “Du”, “Fu”. */
function extraTitleWords(query: string, title: string): number {
  const asked = words(query);
  return words(title).filter((word) => !asked.some((candidate) => withinOneEdit(word, candidate)
    || word.includes(candidate) || candidate.includes(word))).length;
}

/**
 * A qualified object name often resolves to something named after it — “stone well” is a place in
 * South Australia, “thatched cottage” is Du Fu's, and “grand piano” is a 2013 thriller film. A
 * parenthetical the reader never asked for (“(film)”, “(album)”, “(novel)”) is the strongest sign
 * that the article is about a work named after the object, not the object; two or more extra
 * title words are the second. In either case the head noun is tried instead.
 */
function tooSpecific(query: string, title: string): boolean {
  const qualifier = /\(([^)]+)\)/.exec(title)?.[1];
  if (qualifier) {
    const asked = words(query);
    const extra = words(qualifier).filter((word) => !asked.some((candidate) => withinOneEdit(word, candidate)));
    if (extra.length) return true;
  }
  return extraTitleWords(query, title) >= 2;
}

/**
 * A throttled or keyless fallback often carries a one-line abstract with no appearance in it at
 * all. Rather than build with no study, ask the HTML results for the appearance sentence and
 * append what they give — but only text that actually names a part, material or colour.
 */
async function enrichReference(
  reference: SubjectReference,
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SubjectReference> {
  if (looksDescriptive(reference.extract)) return reference;
  try {
    const results = await fetchSearchResults(`${query} appearance`, fetchImpl, timeoutMs, signal);
    const snippets = results
      .map((result) => result.snippet)
      .filter((snippet) => snippet.length > 30 && looksDescriptive(snippet))
      .slice(0, 3);
    if (!snippets.length) return reference;
    return { ...reference, extract: shortExtract(`${reference.extract} ${snippets.join(" ")}`) };
  } catch {
    return reference;
  }
}

/** Never throws: a lookup failure must not stop the model from being built. */
export async function researchSubject(prompt: string, dependencies: ResearchDependencies = {}): Promise<SubjectReference | null> {
  const query = subjectQuery(prompt);
  if (!query) return null;
  if (dependencies.cacheFile) {
    const remembered = findCachedReference(dependencies.cacheFile, query);
    if (remembered) return remembered;
  }
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const timeoutMs = dependencies.timeoutMs ?? 7_000;
  const lookups = [wikipedia, duckduckgo, duckduckgoHtml];
  const search = async (text: string): Promise<SubjectReference | null> => {
    for (const lookup of lookups) {
      if (dependencies.signal?.aborted) return null;
      try {
        const found = await (lookup as typeof wikipedia)(text, fetchImpl, timeoutMs, dependencies.signal);
        if (found) return found;
      } catch {
        if (dependencies.signal?.aborted) return null;
        // Try the next source; research is an enhancement, not a requirement.
      }
    }
    return null;
  };

  let found = await search(query);
  const head = query.split(/\s+/).filter(Boolean).pop() ?? query;
  if (head.length >= 3 && head !== query) {
    // Asking for “stone wishing well” can match nothing anywhere; the object itself is the head
    // noun. This also runs when the qualified query found a work or place named after the object,
    // which is the common case for a material + object phrase.
    if (!found || tooSpecific(query, found.title)) {
      const general = await search(head);
      // Keep the head-noun answer even when its title carries a qualifier: “Piano” is the
      // instrument, and rejecting it for a parenthetical would leave the film in place.
      if (general) found = general;
    }
  }
  if (found) found = await enrichReference(found, query, fetchImpl, timeoutMs, dependencies.signal);
  if (found && dependencies.cacheFile) rememberReference(dependencies.cacheFile, query, found);
  return found;
}
