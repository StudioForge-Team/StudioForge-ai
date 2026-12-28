/**
 * StudioForge Search local index: bundled Roblox/Luau reference pages plus pages read at runtime.
 * Ranking is a small local term-coverage score with title/summary boosts and trusted-source weights.
 */
import fs from "node:fs";
import path from "node:path";
import {
  canonicalKey,
  countMatches,
  escapeRegExp,
  hasTerm,
  isSafeHttpUrl,
  searchTerms,
  snippetAround,
  type SearchResultItem,
} from "./searchCore";

export type SeedDoc = {
  title: string;
  url: string;
  source: string;
  summary: string;
  text: string;
  updatedAt?: string;
};

export type IndexedDoc = SeedDoc & {
  cached?: boolean;
  fetchedAt?: number;
  _titleLower?: string;
  _summaryLower?: string;
  _textLower?: string;
};

export type IndexHit = {
  result: SearchResultItem;
  doc: IndexedDoc;
  score: number;
};

export type SearchIndexOptions = {
  cacheDir?: string;
  now?: () => number;
  cacheTtlMs?: number;
  maxCached?: number;
};

export const DEFAULT_INDEX_FILE = path.join(__dirname, "forge-search-index.json");
const CACHE_FILE = "forge-search-cache.json";
const DAY_MS = 24 * 3_600_000;

const seedCache = new Map<string, SeedDoc[]>();

/** Load the bundled seed index (or a test file). Missing or broken files give an empty index. */
export function loadSeedDocs(filePath: string = DEFAULT_INDEX_FILE): SeedDoc[] {
  const cached = seedCache.get(filePath);
  if (cached) return cached;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as { docs?: unknown };
    const docs = Array.isArray(raw.docs)
      ? raw.docs
          .filter((doc): doc is Record<string, unknown> => Boolean(doc) && typeof doc === "object")
          .map((doc) => ({
            title: String(doc.title ?? "").trim(),
            url: String(doc.url ?? "").trim(),
            source: String(doc.source ?? "StudioForge Index").trim(),
            summary: String(doc.summary ?? "").trim(),
            text: String(doc.text ?? "").trim(),
            updatedAt: doc.updatedAt ? String(doc.updatedAt) : undefined,
          }))
          .filter((doc) => doc.title && doc.url && doc.text.length > 40)
      : [];
    seedCache.set(filePath, docs);
    return docs;
  } catch {
    seedCache.set(filePath, []);
    return [];
  }
}

function prepareDoc(doc: IndexedDoc): IndexedDoc {
  const titleLower = doc.title.toLowerCase();
  const summaryLower = doc.summary.toLowerCase();
  const textLower = doc.text.toLowerCase();
  return { ...doc, _titleLower: titleLower, _summaryLower: summaryLower, _textLower: textLower };
}

function occurrences(haystack: string, term: string): number {
  // Count word-start hits in already-lowercased text, capped so long pages cannot dominate.
  if (!hasTerm(haystack, term)) return 0;
  const pattern = term.length <= 3 ? `\\b${escapeRegExp(term)}\\b` : `\\b${escapeRegExp(term)}`;
  return Math.min(6, haystack.match(new RegExp(pattern, "g"))?.length ?? 0);
}

export class SearchIndex {
  private seeds: IndexedDoc[];
  private cachedDocs: IndexedDoc[];
  private cacheFile: string;
  private now: () => number;
  private cacheTtlMs: number;
  private maxCached: number;

  constructor(seedDocs: SeedDoc[] = [], options: SearchIndexOptions = {}) {
    this.now = options.now ?? Date.now;
    this.cacheTtlMs = options.cacheTtlMs ?? 7 * DAY_MS;
    this.maxCached = options.maxCached ?? 250;
    this.cacheFile = options.cacheDir ? path.join(options.cacheDir, CACHE_FILE) : "";
    this.seeds = seedDocs.map((doc) => prepareDoc({ ...doc }));
    const seedKeys = new Set(this.seeds.map((doc) => canonicalKey(doc.url)));
    this.cachedDocs = this.loadCached().filter((doc) => !seedKeys.has(canonicalKey(doc.url)));
  }

  private loadCached(): IndexedDoc[] {
    if (!this.cacheFile) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.cacheFile, "utf8")) as { docs?: unknown };
      if (!Array.isArray(raw.docs)) return [];
      const cutoff = this.now() - this.cacheTtlMs;
      return raw.docs
        .filter((doc): doc is Record<string, unknown> => Boolean(doc) && typeof doc === "object")
        .map((doc) => ({
          title: String(doc.title ?? "").trim(),
          url: String(doc.url ?? "").trim(),
          source: String(doc.source ?? "Web page").trim(),
          summary: String(doc.summary ?? "").trim(),
          text: String(doc.text ?? "").trim(),
          fetchedAt: Number(doc.fetchedAt ?? 0),
          cached: true,
        }))
        .filter((doc) => doc.title && doc.url && doc.text.length > 100 && doc.fetchedAt >= cutoff && isSafeHttpUrl(doc.url))
        .map((doc) => prepareDoc(doc))
        .sort((a, b) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0))
        .slice(0, this.maxCached);
    } catch {
      return [];
    }
  }

  private writeCache(): void {
    if (!this.cacheFile) return;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const docs = this.cachedDocs.map((doc) => ({
        title: doc.title,
        url: doc.url,
        source: doc.source,
        summary: doc.summary,
        text: doc.text.slice(0, 4200),
        fetchedAt: doc.fetchedAt ?? this.now(),
      }));
      fs.writeFileSync(this.cacheFile, JSON.stringify({ version: 1, docs }), "utf8");
    } catch {
      // A cache write failure must never break search.
    }
  }

  /** Store a read web page for later searches (bounded, private to this PC). */
  addPage(doc: SeedDoc): void {
    if (!doc.url || !isSafeHttpUrl(doc.url) || doc.text.length < 100) return;
    const key = canonicalKey(doc.url);
    if (this.seeds.some((seed) => canonicalKey(seed.url) === key)) return;
    const entry = prepareDoc({
      ...doc,
      title: doc.title.slice(0, 180),
      source: (doc.source || "Web page").slice(0, 80),
      summary: doc.summary.slice(0, 320),
      text: doc.text.slice(0, 4200),
      cached: true,
      fetchedAt: this.now(),
    });
    this.cachedDocs = [entry, ...this.cachedDocs.filter((existing) => canonicalKey(existing.url) !== key)]
      .sort((a, b) => (b.fetchedAt ?? 0) - (a.fetchedAt ?? 0))
      .slice(0, this.maxCached);
    this.writeCache();
  }

  /** Search both the bundled index and cached pages. */
  searchDetailed(query: string, limit = 6): IndexHit[] {
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const phrase = query.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    const required = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 0.6);
    const hits: IndexHit[] = [];
    for (const doc of [...this.seeds, ...this.cachedDocs]) {
      const titleLower = doc._titleLower ?? doc.title.toLowerCase();
      const summaryLower = doc._summaryLower ?? doc.summary.toLowerCase();
      const textLower = doc._textLower ?? doc.text.toLowerCase();
      let titleMatches = 0;
      let summaryMatches = 0;
      let bodyMatches = 0;
      let score = 0;
      for (const term of terms) {
        const inTitle = hasTerm(titleLower, term);
        const inSummary = hasTerm(summaryLower, term);
        const inBody = hasTerm(textLower, term);
        if (inTitle) {
          titleMatches += 1;
          score += 6 + Math.min(occurrences(titleLower, term), 3) * 0.5;
        }
        if (inSummary) {
          summaryMatches += 1;
          score += 3;
        }
        if (inBody) {
          bodyMatches += 1;
          score += 1.5 + Math.min(occurrences(textLower, term), 6) * 0.18;
        }
      }
      const coverage = countMatches(`${doc.title} ${doc.summary} ${doc.text} ${doc.source}`, terms);
      if (coverage < required) continue;
      score += (coverage / terms.length) * 4;
      if (terms.length > 1 && phrase && titleLower.includes(phrase)) score += 5;
      if (terms.length > 1 && phrase.length > 5 && `${summaryLower} ${textLower}`.includes(phrase)) score += 2;
      if (titleMatches === terms.length) score += 2.5;
      if (summaryMatches === terms.length) score += 1;
      if (bodyMatches === terms.length) score += 0.8;
      const isDocs = /roblox creator docs/i.test(doc.source);
      const isLua = /lua 5\.4/i.test(doc.source);
      score += isDocs ? 1.2 : isLua ? 0.8 : 0;
      // A page read from the live web earlier is useful context, but it is not a bundled
      // reference page: label it as a web cache hit and keep it below real index docs.
      if (doc.cached) score -= 1.5;
      const bodySnippet = snippetAround(doc.text, terms, 220);
      const snippet = doc.summary ? `${doc.summary} ${bodySnippet}`.trim() : bodySnippet;
      hits.push({
        doc,
        score,
        result: {
          title: doc.title,
          snippet: snippet || doc.summary || doc.text.slice(0, 280),
          url: doc.url,
          siteName: doc.source,
          provider: doc.cached ? "Web cache" : "StudioForge Index",
          fromIndex: !doc.cached,
          ...(doc.cached ? { cached: true } : {}),
          read: true,
        },
      });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, Math.max(1, limit));
  }

  search(query: string, limit = 6): SearchResultItem[] {
    return this.searchDetailed(query, limit).map((hit) => hit.result);
  }

  size(): number {
    return this.seeds.length + this.cachedDocs.length;
  }
}
