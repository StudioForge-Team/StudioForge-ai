/**
 * StudioForge Search core helpers: query terms, URL safety, bounded fetching, HTML/Markdown
 * extraction, intent rules and sentence scoring. Pure Node code with no Electron imports.
 */
import dns from "node:dns/promises";

export type SearchIntent = "weather" | "news" | "definition" | "person" | "date" | "number" | "howto" | "comparison" | "fact";

export type SearchResultItem = {
  title: string;
  snippet: string;
  url?: string;
  siteName?: string;
  publishedAt?: string;
  provider?: string;
  fromIndex?: boolean;
  /** True for a web page kept in the private local cache (not a bundled reference page). */
  cached?: boolean;
  read?: boolean;
};

export type ExtractedPage = {
  title: string;
  siteName: string;
  description: string;
  publishedAt: string;
  text: string;
};

export type HostLookup = (hostname: string) => Promise<Array<{ address: string; family?: number }>>;

export type FetchPageOptions = {
  fetchImpl: typeof fetch;
  timeoutMs: number;
  signal?: AbortSignal;
  accept?: string;
  maxBytes?: number;
  maxRedirects?: number;
  validateUrl?: boolean;
  /** Set false only in tests that mock the network transport. */
  checkDns?: boolean;
  lookup?: HostLookup;
};

export type FetchedPage = {
  status: number;
  url: string;
  text: string;
  contentType: string;
};

const STOP_WORDS = new Set([
  "the", "a", "an", "and", "or", "of", "in", "on", "at", "for", "to", "from", "with", "about",
  "is", "are", "was", "were", "be", "been", "do", "does", "did", "has", "have", "had",
  "work", "works", "working", "explain", "describe",
  "what", "who", "when", "where", "which", "why", "how", "what's", "who's",
  "me", "my", "you", "your", "please", "tell", "show", "give", "find", "search", "look",
  "web", "internet", "online", "info", "information", "latest", "current", "today", "now", "news",
  "update", "updates",
  // Definition wording and measure words name the shape of the answer, not the subject. Keeping
  // them out of the term list lets "define serendipity" match Serendipity and "how tall is
  // Mount Everest" match the height sentence instead of a page that only repeats the question.
  "define", "defined", "definition", "definitions", "meaning", "mean", "means",
  "many", "much", "old", "tall", "deep", "fast", "far", "big", "large", "long", "high",
  "wide", "heavy", "hot", "cold", "strong", "quick", "quickly", "often",
]);

const TERM_ALIASES: Record<string, string[]> = {
  won: ["won", "win", "wins", "winning", "winner", "winners", "crowned"],
  win: ["won", "win", "wins", "winning", "winner", "winners", "crowned"],
  winner: ["winner", "winners", "won", "win", "wins", "champion", "champions", "crowned"],
  weather: ["weather", "forecast", "temperature", "rain", "snow"],
  // Superlative asks must accept the natural answer word: the tallest mountain is described as
  // the highest, the biggest country as the largest, and so on.
  tallest: ["tallest", "highest", "tall", "high"],
  highest: ["highest", "tallest", "high", "tall"],
  deepest: ["deepest", "deepest", "depth"],
  oldest: ["oldest", "earliest"],
  largest: ["largest", "biggest", "most populous"],
  biggest: ["biggest", "largest"],
  fastest: ["fastest", "quickest", "speed"],
  longest: ["longest", "length"],
  invented: ["invent"],
  inventor: ["invent"],
  invention: ["invent"],
  founded: ["found", "founded"],
  founder: ["found", "founder", "founded"],
  wrote: ["wrote", "written", "author", "writ"],
  painted: ["painted", "painter", "painting"],
  discovered: ["discover"],
  discovery: ["discover"],
};

const TRUSTED_DOMAINS: Array<[RegExp, number]> = [
  [/(^|\.)create\.roblox\.com$/i, 1.8],
  [/(^|\.)devforum\.roblox\.com$/i, 1.4],
  [/(^|\.)roblox\.com$/i, 1.3],
  [/(^|\.)wikipedia\.org$/i, 1.15],
  [/(^|\.)lua\.org$/i, 1.25],
  [/(^|\.)developer\.mozilla\.org$/i, 1.2],
  [/(^|\.)nodejs\.org$/i, 1.15],
  [/(^|\.)python\.org$/i, 1.15],
  [/(^|\.)github\.com$/i, 1.05],
  [/(^|\.)(britannica\.com|reuters\.com|apnews\.com|bbc\.com|bbc\.co\.uk|nytimes\.com)$/i, 1.15],
];

const LOW_QUALITY_DOMAIN = /(^|\.)(pinterest\.[a-z.]+|quora\.com|answers\.com|ask\.com|w3schools\.com|geeksforgeeks\.org|tutorialspoint\.com|javascripttutorial\.net|javatpoint\.com)$/i;

const BOILERPLATE = /\b(?:accept (?:all )?cookies|cookie policy|subscribe to (?:our|the) newsletter|sign in to (?:continue|view)|advertisement|all rights reserved|privacy policy|terms of (?:use|service)|share this (?:article|page)|follow us on|enable javascript|javascript is required|we use cookies)\b/i;

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet"];

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function searchTerms(query: string): string[] {
  const words = (query ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return [...new Set(words.filter((word) => word.length > 1 && !STOP_WORDS.has(word)))];
}

export function hasTerm(text: string, term: string): boolean {
  const lower = text.toLowerCase();
  const aliases = TERM_ALIASES[term.toLowerCase()] ?? [term.toLowerCase()];
  return aliases.some((alias) => {
    if (alias.length <= 3) return new RegExp(`\\b${escapeRegExp(alias)}\\b`, "i").test(lower);
    return new RegExp(`\\b${escapeRegExp(alias)}`, "i").test(lower);
  });
}

export function countMatches(text: string, terms: string[]): number {
  return terms.filter((term) => hasTerm(text, term)).length;
}

export function allTermsMatch(text: string, terms: string[]): boolean {
  return terms.every((term) => hasTerm(text, term));
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

export function cleanText(value: string): string {
  return decodeEntities(String(value ?? "").replace(/<[^>]*>/g, " "))
    .replace(/\[\s*(?:\d+|[a-z])\s*\]/gi, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function shortExtract(value: string, limit = 700): string {
  const text = cleanText(value);
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const boundary = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "), cut.lastIndexOf(" "));
  return `${cut.slice(0, boundary > limit * 0.55 ? boundary + 1 : limit).trim()}…`;
}

export function hostOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

/** Normalize a URL for duplicate checks and cache keys. */
export function canonicalKey(url: string | undefined): string {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, "").replace(/^m\./i, "").toLowerCase();
    let pathname = parsed.pathname.replace(/\/+$/, "");
    if (!pathname) pathname = "/";
    if (host === "devforum.roblox.com") {
      const topicId = pathname.match(/^\/t\/(?:[^/]+\/)?(\d+)$/)?.[1];
      if (topicId) pathname = `/t/${topicId}`;
    }
    const keep: string[] = [];
    parsed.searchParams.forEach((value, key) => {
      if (!/^utm_|^(?:fbclid|gclid|ref|source|mc_cid|mc_eid)$/i.test(key)) keep.push(`${key}=${value}`);
    });
    keep.sort();
    return `${host}${pathname}${keep.length ? `?${keep.join("&")}` : ""}`.toLowerCase();
  } catch {
    return url.toLowerCase().replace(/\/+$/, "");
  }
}

/** Block local, private, link-local and odd-scheme targets so search results cannot reach the PC. */
export function isSafeHttpUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "80" && url.port !== "443") return false;
  const host = url.hostname.replace(/\.$/, "").toLowerCase();
  if (!host || host === "localhost" || host.includes(":") || host.startsWith("[")) return false;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  const ip = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ip) return !isPrivateAddress(host);
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host);
}

/** True for loopback, private, link-local, multicast and unspecified addresses. */
export function isPrivateAddress(address: string): boolean {
  const raw = address.trim().toLowerCase();
  const ipv4 = raw.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((part) => part > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  if (raw.includes(":")) {
    const mapped = raw.match(/::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (raw === "::" || raw.startsWith("::")) return true;
    const first = raw.split(":")[0];
    if (/^(?:f[cd]|fe[89ab]|ff)/i.test(first)) return true;
    return false;
  }
  return true;
}

const defaultLookup: HostLookup = (hostname) => dns.lookup(hostname, { all: true, verbatim: true });

export function trustBoost(host: string): number {
  if (!host || LOW_QUALITY_DOMAIN.test(host)) return -1.2;
  for (const [pattern, boost] of TRUSTED_DOMAINS) {
    if (pattern.test(host)) return boost - 1;
  }
  return 0;
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(Math.max(10, Math.floor(timeoutMs)));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Fetch with one absolute timeout budget across redirects, DNS private-IP checks,
 * manual redirect validation and a streaming byte cap. Never throws.
 */
export async function fetchPage(url: string, options: FetchPageOptions): Promise<FetchedPage | null> {
  let current = url;
  const maxRedirects = options.maxRedirects ?? 3;
  const maxBytes = options.maxBytes ?? 450_000;
  const deadline = Date.now() + Math.max(50, options.timeoutMs);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (deadline - Date.now() <= 0) return null;
    if (options.validateUrl !== false) {
      if (!isSafeHttpUrl(current)) return null;
      if (options.checkDns !== false) {
        try {
          const hostname = new URL(current).hostname;
          const addresses = await (options.lookup ?? defaultLookup)(hostname);
          if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) return null;
        } catch {
          return null;
        }
        if (deadline - Date.now() <= 0) return null;
      }
    }
    try {
      const res = await options.fetchImpl(current, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudioForgeAI/0.1 (StudioForge Search)", Accept: options.accept ?? "*/*" },
        redirect: "manual",
        signal: requestSignal(options.signal, Math.max(10, deadline - Date.now())),
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) return null;
        current = new URL(location, current).toString();
        continue;
      }
      const contentType = res.headers.get("content-type") ?? "";
      if (!res.ok) return { status: res.status, url: current, text: "", contentType };
      const length = Number(res.headers.get("content-length") ?? 0);
      if (length > maxBytes) return { status: res.status, url: current, text: "", contentType };
      let text = "";
      const reader = res.body && typeof res.body.getReader === "function" ? res.body.getReader() : null;
      if (reader) {
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
          while (total < maxBytes) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            const room = maxBytes - total;
            const piece = value.byteLength > room ? value.slice(0, room) : value;
            chunks.push(piece);
            total += piece.byteLength;
            if (value.byteLength > room) {
              try { await reader.cancel(); } catch { /* ignore stream close errors */ }
              break;
            }
          }
        } catch {
          // Keep the bytes already read if the stream breaks.
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        text = new TextDecoder().decode(merged);
      } else {
        text = (await res.text()).slice(0, maxBytes);
      }
      return { status: res.status, url: current, text, contentType };
    } catch {
      return null;
    }
  }
  return null;
}

function metaContent(htmlText: string, key: string): string {
  const escaped = escapeRegExp(key);
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${escaped}["'][^>]*content=["']([^"']*)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']${escaped}["']`, "i"),
  ];
  for (const pattern of patterns) {
    const match = htmlText.match(pattern);
    if (match?.[1]) return cleanText(match[1]);
  }
  return "";
}

function tagText(htmlText: string, tag: string): string {
  const match = htmlText.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? cleanText(match[1]) : "";
}

/** Pull a clean title, date and readable body text out of an HTML page. */
export function extractHtmlPage(htmlText: string, url: string): ExtractedPage {
  const baseHost = hostOf(url);
  const title = metaContent(htmlText, "og:title") || tagText(htmlText, "title") || metaContent(htmlText, "twitter:title") || baseHost;
  const siteName = metaContent(htmlText, "og:site_name") || baseHost;
  const description = metaContent(htmlText, "description") || metaContent(htmlText, "og:description");
  const timeMatch = htmlText.match(/<time\b[^>]*datetime=["']([^"']+)["']/i);
  const publishedAt = metaContent(htmlText, "article:published_time") || metaContent(htmlText, "datePublished") || metaContent(htmlText, "date") || (timeMatch?.[1] ?? "");
  let body = htmlText
    // Template data attributes can hold JSON with a literal ">" inside; remove them first so
    // tag stripping cannot stop in the middle and leak the rest as answer text.
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\sdata-(?:mw|parsoid)=(['"])[\s\S]*?\1/gi, " ")
    .replace(/<(script|style|noscript|svg|iframe|template|canvas|video|audio|object|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    // MathML blocks carry raw formula JSON and tags; drop the whole block, not just the tags.
    .replace(/<(math|annotation|semantics)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const article = body.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]
    ?? body.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]
    ?? body.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1]
    ?? body;
  const cleaned = article.replace(/<(nav|header|footer|aside|form|select|button)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const blocks: string[] = [];
  for (const match of cleaned.matchAll(/<(p|h1|h2|h3|li|blockquote|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const block = cleanText(match[2]);
    if (block.length < 25 || block.length > 1200) continue;
    if (BOILERPLATE.test(block)) continue;
    const letters = (block.match(/[A-Za-z]/g) ?? []).length;
    if (letters < block.length * 0.45) continue;
    blocks.push(/[.!?:;]$/.test(block) ? block : `${block}.`);
    if (blocks.join(" ").length > 7000) break;
  }
  let text = blocks.join(" ");
  if (text.length < 100) {
    const fallback = splitSentences(cleanText(cleaned)).join(" ");
    if (fallback.length > text.length) text = fallback;
  }
  return {
    title: title.slice(0, 180),
    siteName: siteName.slice(0, 80),
    description: description.slice(0, 320),
    publishedAt,
    text: text.slice(0, 7000),
  };
}

/** Parse a Roblox Creator Docs Markdown page (YAML frontmatter plus Markdown body). */
export function markdownToPage(markdown: string, url: string): ExtractedPage {
  let meta: Record<string, string> = {};
  let body = markdown;
  const front = markdown.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (front) {
    meta = {};
    for (const line of front[1].split(/\r?\n/)) {
      const field = line.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
      if (field) meta[field[1]] = field[2].trim().replace(/^["']|["']$/g, "");
    }
    body = markdown.slice(front[0].length);
  }
  body = body
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/~~~[\s\S]*?~~~/g, "\n")
    .replace(/<Alert\b[^>]*>([\s\S]*?)<\/Alert>/gi, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/[`*_~|>]/g, " ");
  const lines = body
    .split(/\r?\n/)
    .map((line) => cleanText(line))
    .filter((line) => line.length >= 12 && !/^[-+\s:.,;]+$/.test(line));
  let text = cleanText(lines.map((line) => (/[.!?:;]$/.test(line) ? line : `${line}.`)).join(" "));
  const summary = cleanText(meta.summary ?? "");
  if (summary && !text.toLowerCase().startsWith(summary.toLowerCase().slice(0, 40))) text = `${summary} ${text}`;
  return {
    title: cleanText(meta.title || meta.name || url.split("/").pop() || "Roblox docs").slice(0, 180),
    siteName: "Roblox Creator Docs",
    description: summary.slice(0, 320),
    publishedAt: meta.last_updated ?? "",
    text: text.slice(0, 7000),
  };
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 28 && sentence.length <= 460 && !BOILERPLATE.test(sentence));
}

export function isBoilerplate(text: string): boolean {
  return BOILERPLATE.test(text);
}

export function snippetAround(text: string, terms: string[], limit = 280): string {
  const sentences = splitSentences(text);
  if (!sentences.length) return shortExtract(text, limit);
  let best = sentences[0].slice(0, limit);
  let bestScore = -1;
  for (let index = 0; index < Math.min(sentences.length, 60); index += 1) {
    const sentence = sentences[index];
    const score = countMatches(sentence, terms) * 4 + (index < 2 ? 1 : 0) - Math.max(0, sentence.length - 260) / 200;
    if (score > bestScore) {
      bestScore = score;
      best = sentence;
    }
  }
  return best.length > limit ? `${best.slice(0, limit).trim()}…` : best;
}

export function classifyIntent(query: string): SearchIntent {
  const q = (query ?? "").toLowerCase();
  // "temperature of the Sun" is a science fact, not a weather forecast; only a temperature
  // tied to a place or to now/outside asks for live weather.
  if (/\b(?:weather|forecast)\b/.test(q) || /\btemperature\s+(?:in|at|outside|today|tonight|now|right now|for)\b/.test(q)) return "weather";
  if (/\b(?:latest|news|update|updates|announced|announcement|release date|patch notes|score|schedule|trade|price|stock)\b/.test(q)) return "news";
  if (/\b(?:who is|who was|who won|who's|who invented|who discovered|who founded|who created|who wrote|who painted|who built|who made|who designed|who composed|ceo|president|founder|author|owner|winner)\b/.test(q)) return "person";
  if (/\b(?:when|what year|what date|release date|born|died)\b/.test(q)) return "date";
  if (/\b(?:how\s+(?:many|much|tall|old|deep|fast|far|big|large|long|high|wide|heavy|hot|cold|strong|often|quickly)|population|height|area|distance|depth|speed|weight|age|percent|percentage|cost|many|much)\b/.test(q)) return "number";
  if (/\b(?:how (?:do|to|can|does)|what is the best way|tutorial|example|install|setup|fix|error|not working)\b/.test(q)) return "howto";
  if (/\b(?:difference between|vs\.?|versus|compare|better than)\b/.test(q)) return "comparison";
  if (/^\s*(?:what|who)\s+(?:is|are|was|were|does|do)\b/i.test(q) || /\b(?:meaning|definition|defined as|stands for)\b/i.test(q) || /^\s*(?:define|meaning of|definition of)\b/i.test(q) || /\b(?:what|who)\s+(?:is|are|was|were)\s+the\s+(?:meaning|definition)\s+of\b/i.test(q)) return "definition";
  return "fact";
}

export function freshnessBoost(publishedAt: string | undefined, intent: SearchIntent, now: number): number {
  if (!publishedAt) return 0;
  const time = Date.parse(publishedAt);
  if (!Number.isFinite(time)) return 0;
  const hours = Math.max(0, (now - time) / 3_600_000);
  if (time - now > 36 * 3_600_000) return -0.4;
  const weight = intent === "news" ? 1 : 0.35;
  if (hours <= 24) return 1.4 * weight;
  if (hours <= 48) return 1.0 * weight;
  if (hours <= 168) return 0.6 * weight;
  if (hours <= 720) return 0.25 * weight;
  return 0;
}

export function shortDate(publishedAt: string | undefined): string {
  if (!publishedAt) return "";
  const time = Date.parse(publishedAt);
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
