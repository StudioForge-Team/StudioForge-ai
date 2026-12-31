import { isForgeChatSocialQuestion } from "./forgeChatLessonQuality";
import { SearchIndex, loadSeedDocs, type SeedDoc } from "./searchIndex";
import {
  allTermsMatch,
  canonicalKey,
  classifyIntent,
  cleanText,
  countMatches,
  decodeEntities,
  escapeRegExp,
  extractHtmlPage,
  fetchPage,
  freshnessBoost,
  hasTerm,
  hostOf,
  isBoilerplate,
  isSafeHttpUrl,
  markdownToPage,
  searchTerms,
  shortDate,
  shortExtract,
  snippetAround,
  splitSentences,
  trustBoost,
  type HostLookup,
  type SearchIntent,
  type SearchResultItem,
} from "./searchCore";

/**
 * StudioForge Search for Forge V1.0 chat.
 *
 * The app owns the search path: a bundled index of Roblox Creator Docs and the Lua manual,
 * local ranking and passage selection, a bounded page reader with SSRF blocks, numbered
 * citations and a private page cache. Live keyless sources (Bing RSS, Google News RSS,
 * Wikipedia, DuckDuckGo, Open-Meteo, Roblox DevForum, MDN) add fresh results and discovery
 * for arbitrary topics. Forge chat text never goes to a remote LLM; only the search phrase
 * goes over HTTP. All requests share one bounded deadline and no retry sleep.
 */
export type WebSearchProgress = {
  stage: "index" | "web" | "reading" | "done";
  message: string;
};

export type WebSearchDependencies = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  index?: SearchIndex;
  cacheDir?: string;
  seedDocs?: SeedDoc[];
  onProgress?: (progress: WebSearchProgress) => void;
  now?: () => number;
  /** Test seam for DNS checks on fetched result pages. */
  lookupHost?: HostLookup;
};

export type WebSearchSource =
  | "StudioForge Index"
  | "Local clock"
  | "Web cache"
  | "Bing"
  | "Google News"
  | "Wikipedia"
  | "DuckDuckGo"
  | "Open-Meteo"
  | "Roblox DevForum"
  | "MDN"
  | "Mixed"
  | "None";

export type WebResult = SearchResultItem;

export type WebSearchSummary = {
  query: string;
  summary: string;
  bullets: string[];
  results: WebResult[];
  source: WebSearchSource;
  used: string[];
  intent: SearchIntent;
  pagesRead: number;
  citations: Array<{ id: number; title: string; url?: string; siteName?: string }>;
  /** Follow-up queries that ran in the deep search pass (empty when it was skipped or not needed). */
  deepQueries: string[];
};

type Candidate = SearchResultItem & {
  text?: string;
  score: number;
  fromNewsFeed?: boolean;
};

type PageRead = {
  title: string;
  siteName: string;
  summary: string;
  publishedAt: string;
  text: string;
  finalUrl: string;
  textForCache: string;
};

type Evidence = {
  sentence: string;
  candidate: Candidate;
  score: number;
  order: number;
  sourceKey: string;
  matchedInSentence: number;
  fromTitle?: boolean;
};

const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) StudioForgeAI/0.1 (StudioForge Search)";

const CODE_CONTEXT = /\b(?:luau|lua|roblox|studio|studioforge|forge|qwen|script|function|module|remote ?event|remotefunction|datastore|gui|screen ?gui|instance|part|tween|cframe|vector3|leaderstats|pcall|debug|obby|obbie?s?|tycoon|simulator|arena|game ?logic|http ?service|http_get)\b/i;
const EXPLICIT_SEARCH = /\b(?:search (?:the )?(?:web|internet|online)|web search|look (?:it |this |that )?up(?: online| on the web)?|google|find (?:info|information|results) (?:about|on)|browse (?:the )?(?:web|internet)|check (?:the )?(?:web|internet|latest|news|current)|(?:tell|show|give) me (?:the )?(?:latest|current|news|today's)|what(?:'s| is) the latest)\b/i;
const CODING_QUESTION = /\b(?:how (?:do|can|should|would) (?:i|you|we)|write (?:a |the )?(?:code|script|function|luau|lua)|write luau|lua code|implement (?:a |the )?(?:script|function)|http ?service|http_get)\b/i;
const SELF_QUESTION = /\b(?:who are you|what are you|what can you do|what(?:'s| is) your name|what (?:are|r) (?:you|u|ya) up to|how are you|how(?:'?re|re) (?:you|u|ya)|how do you do|how(?:'?s| is) (?:it|things|everything|your day|life|tricks)(?: go(?:ing|in'?))?|how (?:you|ya|u) (?:doin[g]?'?|been|holding up|feeling)|how have (?:you|u|ya) been|how (?:was|has) your (?:day|morning|evening)|how do you feel|how are things|how goes (?:it|things)|(?:you|u|ya) (?:doing |feeling )?(?:good|ok|okay|alright)|hru|introduce yourself|(?:can|could|do) you (?:search|browse|look (?:it |things )?up))\b/i;
// Pure casual check-ins are conversation, not lookups (for example "what's new?").
const SMALL_TALK_SELF = /^(?:(?:good\s+(?:morning|afternoon|evening)|morning|hey|hi|hello|hiya|howdy|yo|sup|wass?up)(?:[ ,!.-]+(?:there|forge|buddy|friend|everyone|mate|bro|dude|man|folks|guys))?[ ,!.-]+)?(?:(?:what(?:'s| is)|how(?:'?s| is))\s+(?:it|things|everything|your\s+day|your\s+morning|your\s+evening|life|tricks)(?:\s+(?:been|going|goin'?|on|so\s+far|with\s+you|treating\s+you|going\s+for\s+you)){0,3}|how\s+(?:has|have)\s+(?:it|things|everything|your\s+day|your\s+morning|your\s+evening|life)\s+been(?:\s+(?:going|goin'?)(?:\s+on)?|\s+so\s+far)?|how\s+goes\s+(?:it|things|everything|your\s+day|your\s+morning|your\s+evening|life)|how(?:'?re|re)\s+(?:you|u|ya)(?:\s+(?:doing|doin[g]?'?|holding\s+up|feeling))?|how\s+(?:are|r)\s+(?:you|u|ya)(?:\s+(?:doing|doin[g]?'?|holding\s+up|feeling))?|how\s+(?:you|ya|u)\s+(?:doin[g]?'?|been(?:\s+(?:doing|doin[g]?'?))?|holding\s+up|feeling)|how\s+do\s+you\s+do|how\s+do\s+you\s+feel|how\s+have\s+(?:you|u|ya)\s+been(?:\s+(?:doing|doin[g]?'?))?|how\s+(?:was|has)\s+your\s+(?:day|morning|evening)(?:\s+been)?|how\s+are\s+things|how(?:'?ya|ya)\s+(?:doin[g]?'?|been|holding\s+up|feeling)|hru|(?:what(?:'s|\s+is)\s+(?:up|new|good|going\s+on|happening|cracking|poppin'?|shakin'?)|long\s+time\s+no\s+see|morning)(?:\s+with\s+(?:you|u|ya))?|(?:you|u|ya)\s+(?:doing\s+|feeling\s+)?(?:good|ok|okay|alright)|what\s+up|wass?up|hello|hi|hey|hiya|howdy|yo|sup)(?:[ ,!.-]+(?:forge|there|today|right\s+now|buddy|friend|everyone|mate|bro|dude|man|folks|guys)){0,2}[!.? ]*$/i;
const MATH_ONLY = /\b(?:how many|how much|\d+\s*[+\-*/x×]\s*\d+|what(?:'s| is) the (?:answer|result|total|sum|difference))\b/i;
const LOOKUP_QUESTION = /^\s*(?:please\s+)?(?:(?:what|who|when|where|which)\b[\s\S]{3,220}\?|how\s+(?:tall|old|big|far|fast|long|deep|high|hot|cold|many people|much does)\b[\s\S]{3,220}\?)/i;
const CURRENT_FACT = /\b(?:latest|current|today|tonight|tomorrow|yesterday|news|weather|price|stock|score|schedule|release date|20[2-9]\d|who won|how much is|how many people|population of|capital of|height of|president|ceo|open now|near me)\b/i;
const DOCS_LOOKUP = /\b(?:search|find|look up|show|check|open|read|get)\b[\s\S]{0,40}\b(?:roblox\s+(?:creator\s+)?docs?|creator\s+docs?|roblox\s+documentation|luau\s+(?:docs?|documentation)|lua\s+(?:docs?|documentation)|api\s+reference|reference\s+page|documentation)\b|\b(?:roblox|lua|luau)\s+(?:creator\s+)?(?:docs?|documentation|api reference)\b/i;
const WEATHER_QUESTION = /\b(?:weather|forecast|temperature)\b/i;
// A pure arithmetic ask ("what is 2+2", "what is 15% of 80", "12 times 8") stays on the local
// math path; sending it to a web engine returned unrelated number pages.
const ARITHMETIC_ASK = /^(?:what(?:'s| is)|calculate|compute|solve|how much is)?\s*(?:(?:\d+(?:\.\d+)?\s*[+\-*/x×÷^%]\s*)+\d*(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:%|percent)\s+of\s+\d+(?:\.\d+)?|\d+(?:\.\d+)?\s+(?:plus|minus|times|multiplied by|divided by)\s+\d+(?:\.\d+)?)\s*[?.!]*\s*$/i;
// The device already knows the date and the time in common cities, so these asks are answered
// from the real clock instead of a news search ("what day is it today" once returned a story
// about Boxing Day).
const CLOCK_ASK = /^\s*(?:what(?:'s| is)\s+(?:the\s+)?(?:time|date|day(?:\s+of\s+(?:the\s+)?week)?)\b(?!\s+(?:of|for|to|when)\b)(?:\s+is\s+it)?[^?]{0,40}|what\s+time\s+is\s+it\b[^?]{0,40}|what\s+day\s+is\s+it\b[^?]{0,40}|what\s+date\s+is\s+it\b[^?]{0,40}|what(?:'s| is)\s+today(?:'s)?\s+date\b[^?]{0,40}|(?:tell|give)\s+me\s+(?:the\s+)?(?:current\s+)?(?:time|date|day)\b[^?]{0,40}|current\s+(?:time|date|day)\b[^?]{0,40})\s*\??\s*$/i;
const CLOCK_TAIL = /\b(?:right now|at the moment|currently|now|today|tonight|please|for me|exactly)\b[?.!\s]*$/i;
const CLOCK_PLACE = /\b(?:in|at|for)\s+(?:the\s+)?([A-Za-z][A-Za-z .,'()-]{1,60})$/i;
const NON_PLACE = /^(?:it|outside|here|there|today|tonight|now|right now|this week|tomorrow|inside|at the moment|currently|the world|the time|the date|the day|this moment|my (?:timezone|time zone))$/i;
// City to IANA time zone. The list covers common asks; an unknown city still falls through
// to the live web sources.
const CITY_TIMEZONES: Record<string, string> = {
  "new york": "America/New_York", "washington": "America/New_York", "washington dc": "America/New_York",
  "boston": "America/New_York", "miami": "America/New_York", "atlanta": "America/New_York",
  "philadelphia": "America/New_York", "toronto": "America/Toronto", "chicago": "America/Chicago",
  "dallas": "America/Chicago", "houston": "America/Chicago", "mexico city": "America/Mexico_City",
  "denver": "America/Denver", "phoenix": "America/Phoenix", "los angeles": "America/Los_Angeles",
  "san francisco": "America/Los_Angeles", "seattle": "America/Los_Angeles", "las vegas": "America/Los_Angeles",
  "vancouver": "America/Vancouver", "anchorage": "America/Anchorage", "honolulu": "Pacific/Honolulu",
  "sao paulo": "America/Sao_Paulo", "buenos aires": "America/Argentina/Buenos_Aires",
  "santiago": "America/Santiago", "lima": "America/Lima", "bogota": "America/Bogota",
  "caracas": "America/Caracas", "havana": "America/Havana", "london": "Europe/London",
  "dublin": "Europe/Dublin", "paris": "Europe/Paris", "berlin": "Europe/Berlin",
  "madrid": "Europe/Madrid", "lisbon": "Europe/Lisbon", "rome": "Europe/Rome",
  "amsterdam": "Europe/Amsterdam", "brussels": "Europe/Brussels", "zurich": "Europe/Zurich",
  "vienna": "Europe/Vienna", "prague": "Europe/Prague", "warsaw": "Europe/Warsaw",
  "stockholm": "Europe/Stockholm", "oslo": "Europe/Oslo", "copenhagen": "Europe/Copenhagen",
  "helsinki": "Europe/Helsinki", "athens": "Europe/Athens", "istanbul": "Europe/Istanbul",
  "kyiv": "Europe/Kyiv", "kiev": "Europe/Kyiv", "moscow": "Europe/Moscow",
  "reykjavik": "Atlantic/Reykjavik", "cairo": "Africa/Cairo", "casablanca": "Africa/Casablanca",
  "lagos": "Africa/Lagos", "accra": "Africa/Accra", "nairobi": "Africa/Nairobi",
  "johannesburg": "Africa/Johannesburg", "addis ababa": "Africa/Addis_Ababa",
  "dubai": "Asia/Dubai", "riyadh": "Asia/Riyadh", "tehran": "Asia/Tehran",
  "jerusalem": "Asia/Jerusalem", "tel aviv": "Asia/Jerusalem", "baghdad": "Asia/Baghdad",
  "karachi": "Asia/Karachi", "mumbai": "Asia/Kolkata", "delhi": "Asia/Kolkata",
  "new delhi": "Asia/Kolkata", "kolkata": "Asia/Kolkata", "dhaka": "Asia/Dhaka",
  "kathmandu": "Asia/Kathmandu", "colombo": "Asia/Colombo", "bangkok": "Asia/Bangkok",
  "yangon": "Asia/Yangon", "hanoi": "Asia/Ho_Chi_Minh", "ho chi minh city": "Asia/Ho_Chi_Minh",
  "phnom penh": "Asia/Phnom_Penh", "singapore": "Asia/Singapore", "kuala lumpur": "Asia/Kuala_Lumpur",
  "jakarta": "Asia/Jakarta", "manila": "Asia/Manila", "hong kong": "Asia/Hong_Kong",
  "taipei": "Asia/Taipei", "beijing": "Asia/Shanghai", "shanghai": "Asia/Shanghai",
  "seoul": "Asia/Seoul", "tokyo": "Asia/Tokyo", "brisbane": "Australia/Brisbane",
  "sydney": "Australia/Sydney", "melbourne": "Australia/Melbourne", "perth": "Australia/Perth",
  "auckland": "Pacific/Auckland", "utc": "UTC", "gmt": "UTC",
};

const PROVIDER_WEIGHT: Record<string, number> = {
  "Local clock": 100,
  "Open-Meteo": 12,
  "StudioForge Index": 4.4,
  "Roblox DevForum": 2.1,
  MDN: 2.6,
  Wikipedia: 1.9,
  Bing: 1.8,
  "Google News": 1.6,
  "Web cache": 1.25,
  DuckDuckGo: 1.0,
};

const USED_ORDER = ["StudioForge Index", "Local clock", "Web cache", "Open-Meteo", "Bing", "Google News", "Wikipedia", "Roblox DevForum", "MDN", "DuckDuckGo"];
const AUTHORITATIVE_HOST = /(^|\.)(wikipedia\.org|developer\.mozilla\.org|lua\.org|create\.roblox\.com|roblox\.com|nodejs\.org|python\.org|britannica\.com|reuters\.com|apnews\.com|bbc\.com|bbc\.co\.uk|nytimes\.com)$/i;
const META_PROMO = /\b(?:welcome back|hello (?:everyone|guys|friends)|today i(?:['’]m| am|['’]ll| will) (?:be )?(?:gonna |going to )?(?:show|showing|teach|teaching)|in this (?:video|tutorial|guide)|let['’]?s get started|hope you enjoy|don['’]?t forget to (?:like|subscribe)|subscribe to my|step-by-step guide (?:on|to) how to)\b/i;

const wmoWeather: Record<number, string> = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
  45: "fog", 48: "rime fog", 51: "light drizzle", 53: "drizzle", 55: "dense drizzle",
  56: "freezing drizzle", 57: "dense freezing drizzle", 61: "slight rain", 63: "rain",
  65: "heavy rain", 66: "freezing rain", 67: "heavy freezing rain", 71: "slight snow",
  73: "snow", 75: "heavy snow", 77: "snow grains", 80: "slight rain showers",
  81: "rain showers", 82: "violent rain showers", 85: "slight snow showers",
  86: "heavy snow showers", 95: "thunderstorm", 96: "thunderstorm with hail",
  99: "thunderstorm with heavy hail",
};

const sharedIndexes = new Map<string, SearchIndex>();

function indexFor(dependencies: WebSearchDependencies, now: () => number): SearchIndex {
  if (dependencies.index) return dependencies.index;
  const key = dependencies.seedDocs ? "__custom__" : `default:${dependencies.cacheDir ?? ""}`;
  if (dependencies.seedDocs || !sharedIndexes.has(key)) {
    const index = new SearchIndex(dependencies.seedDocs ?? loadSeedDocs(), { cacheDir: dependencies.cacheDir, now });
    sharedIndexes.set(key, index);
  }
  return sharedIndexes.get(key) as SearchIndex;
}

/** Remove chat wording so search engines get a short topic or question. */
export function webSearchQuery(request: string): string {
  let text = (request ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:hey|hi|hello|ok(?:ay)?|please)[,!\s]+/i, "")
    .replace(/^what does\s+(?:the\s+word\s+)?["'`]?(.+?)["'`]?\s+mean\??$/i, "$1");
  for (let pass = 0; pass < 4; pass += 1) {
    const before = text;
    text = text
      .replace(/^(?:can you|could you|would you|will you|are you able to|please|i want you to|go and|do you know)\s+/i, "")
      .replace(/^(?:search|find|look up|show|check|open|read|get)\s+(?:me\s+)?(?:the\s+)?(?:official\s+)?(?:(?:roblox|lua|luau)\s+)?(?:creator\s+)?(?:documentation|docs?|api reference)\b(?:\s+(?:for|on|about))?\s*/i, "")
      .replace(/^(?:(?:roblox|lua|luau)\s+)?(?:creator\s+)?(?:documentation|docs?|api reference)\b\s*(?:(?:for|on|about)\s+)?/i, "")
      .replace(/^(?:search (?:the )?(?:web|internet|online)(?: for| about)?|web search(?: for| about)?|look (?:it |this |that )?up(?: online| on the web)?(?: for| about)?|google|find (?:info|information|results) (?:about|on)|browse (?:the )?(?:web|internet)(?: for| about)?|check (?:the )?(?:web|internet|latest|news|current)(?: for| about)?)\s*/i, "")
      .replace(/^(?:tell|show|give) me (?:about )?(?:the )?/i, "")
      .replace(/^(?:what|who|when|where|which)(?:'s| is| are| was| were)\s+(?:the\s+)?/i, "")
      .replace(/^(?:define|meaning of|definition of)\s+/i, "")
      .replace(/^(?:the|a|an)\s+/i, "")
      .trim();
    if (text === before) break;
  }
  return text
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[?!.]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

// Measure words that turn a question into a sharper follow-up search ("how tall is mount
// everest" → "mount everest height") so the deep search pass finds pages that state the answer.
const MEASURE_WORDS: Record<string, string> = {
  tall: "height", high: "height", deep: "depth", old: "age", far: "distance", fast: "speed",
  big: "size", large: "size", long: "length", wide: "width", heavy: "weight", hot: "temperature",
  cold: "temperature", many: "number", much: "price", cost: "price",
};

/**
 * Follow-up queries for the deep search pass. Each one keeps the subject, drops question filler
 * and adds the word the answer likely uses ("mount everest height", "france population",
 * "roblox tutorial"), so extra sources and facts turn up when the first wording is thin.
 */
export function deepSearchQueries(
  query: string,
  intent: SearchIntent = "fact",
  terms: string[] = searchTerms(query),
): string[] {
  const clean = (query ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const list = terms.filter((term) => term.length > 1);
  const subject = (list.length ? list : searchTerms(clean)).slice(0, 6).join(" ").trim() || clean;
  const lower = clean.toLowerCase();
  const variants: string[] = [];
  const add = (value: string): void => {
    const text = value.replace(/\s+/g, " ").trim();
    if (text.length < 2 || text.length > 160) return;
    const key = text.toLowerCase();
    if (key === lower || variants.some((entry) => entry.toLowerCase() === key)) return;
    variants.push(text);
  };
  const q = clean.toLowerCase();
  if (intent === "weather") return [];
  if (intent === "howto") add(`${subject} tutorial`);
  else if (intent === "comparison") add(`${subject} difference`);
  else if (intent === "news") add(`${subject} news today`);
  else if (intent === "number") {
    if (/\bhow many people\b|\bpopulation\b/.test(q)) {
      const place = list.filter((term) => !/^(?:people|live|lives|living|residents|inhabitants)$/.test(term)).join(" ");
      add(`${place || subject} population`);
    } else {
      const measure = Object.keys(MEASURE_WORDS).find((word) => new RegExp(`\\b(?:how\\s+)?${word}\\b`).test(q));
      if (measure) {
        const answerWord = MEASURE_WORDS[measure];
        const core = list.filter((term) => MEASURE_WORDS[term] !== answerWord && term !== answerWord).join(" ");
        add(`${core || subject} ${answerWord}`);
      }
    }
  } else {
    add(`${subject} wiki`);
  }
  add(subject);
  return variants.slice(0, 2);
}

type ClockQuestion = { wantTime: boolean; wantDate: boolean; place: string; zone: string };

/** Turn a place tail like "Tokyo, Japan" or "Tokyo (Japan)" into the city key used by the table. */
function normalizeClockPlace(raw: string): string {
  let place = (raw ?? "").replace(/[?.!]+$/g, "").replace(/\s+/g, " ").trim();
  place = place.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const comma = place.match(/^([^,]+),\s*(?:the\s+)?([A-Za-z .]+)$/);
  if (comma) {
    // "Washington, D.C." keeps its district; "Tokyo, Japan" drops the country name.
    place = /^(?:d\.?c\.?|district of columbia)$/i.test(comma[2].trim()) ? `${comma[1].trim()} dc` : comma[1].trim();
  }
  return place.replace(/[?.!]+$/g, "").replace(/\s+/g, " ").trim();
}

/** Display name for a clock place, keeping short forms such as "D.C." and "UTC" correct. */
function clockPlaceLabel(place: string): string {
  const key = place.toLowerCase();
  if (key === "washington dc") return "Washington, D.C.";
  if (key === "utc" || key === "gmt") return key.toUpperCase();
  if (key === "sao paulo") return "São Paulo";
  return place.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

/** Parse a clock ask ("what time is it in Tokyo", "what day is it today") and resolve its zone. */
export function clockQuestion(request: string): ClockQuestion | null {
  const text = (request ?? "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (!text || !CLOCK_ASK.test(text) || /\btime\s*zone\b/i.test(text)) return null;
  const wantTime = /\btime\b/i.test(text);
  const wantDate = /\b(?:date|day)\b/i.test(text);
  if (!wantTime && !wantDate) return null;
  let rest = text.replace(/[?.!]+$/g, "").trim();
  for (let pass = 0; pass < 3; pass += 1) {
    const next = rest.replace(CLOCK_TAIL, "").trim();
    if (next === rest) break;
    rest = next;
  }
  let place = normalizeClockPlace(rest.match(CLOCK_PLACE)?.[1] ?? "");
  if (place && NON_PLACE.test(place)) place = "";
  const key = place.toLowerCase();
  // A named place that is not in the table falls through to web search; it must never be
  // answered with the user's own local time.
  if (place && !CITY_TIMEZONES[key]) return null;
  return { wantTime, wantDate, place, zone: place ? CITY_TIMEZONES[key] : "" };
}

/** Answer a date or time ask from the real clock on this PC. Returns null when it is not a clock ask. */
export function clockAnswer(request: string, nowMs: number = Date.now()): { title: string; summary: string } | null {
  const q = clockQuestion(request);
  if (!q) return null;
  const when = new Date(nowMs);
  if (!Number.isFinite(when.getTime())) return null;
  const label = q.place ? clockPlaceLabel(q.place) : "";
  try {
    const zoneOpt = q.zone ? { timeZone: q.zone } : {};
    const dateText = new Intl.DateTimeFormat("en-US", {
      ...zoneOpt, weekday: "long", year: "numeric", month: "long", day: "numeric",
    }).format(when);
    if (q.wantTime) {
      const parts = new Intl.DateTimeFormat("en-US", { ...zoneOpt, hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(when);
      const hour = parts.find((part) => part.type === "hour")?.value ?? "";
      const minute = parts.find((part) => part.type === "minute")?.value ?? "";
      const period = (parts.find((part) => part.type === "dayPeriod")?.value ?? "").toUpperCase();
      const zoneName = q.zone
        ? new Intl.DateTimeFormat("en-US", { timeZone: q.zone, timeZoneName: "long" }).formatToParts(when).find((part) => part.type === "timeZoneName")?.value ?? ""
        : "";
      const where = label ? ` in ${label}` : "";
      const zone = zoneName ? ` (${zoneName})` : label ? "" : " your local time";
      return {
        title: label ? `Time in ${label}` : "Your local time",
        summary: `The time${where} is ${hour}:${minute} ${period}${zone} on ${dateText}.`,
      };
    }
    return {
      title: label ? `Date in ${label}` : "Today's date",
      summary: label ? `In ${label} it is ${dateText}.` : `Today is ${dateText}.`,
    };
  } catch {
    return null;
  }
}

// Questions about Forge itself (its skill, model, maker or limits) and light requests such as a
// joke are conversation, not lookups. "how smart are you" once ran a web search for "SMART".
const SELF_STRONG = /\b(?:who\s+are\s+you|what\s+are\s+you|what(?:'s|\s+is)\s+your\s+(?:name|job|purpose)|what\s+can\s+you\s+do|what\s+do\s+you\s+do[?.! ]*$|what\s+are\s+your\s+capabilities|introduce\s+yourself|tell\s+me\s+about\s+yourself|how\s+(?:smart|good|strong|powerful|intelligent|clever|old|fast|accurate|reliable|capable)\b[^?.!]{0,24}\b(?:are|r)\s+(?:you|u|ya)|(?:are|r)\s+(?:you|u|ya)\s+(?:a\s+|an\s+|really\s+|actually\s+)?(?:ai|bot|robot|human|real|alive|conscious|sentient|smart|good|any\s+good|better|the\s+best|strong|powerful|intelligent|dumb|stupid|clever)|what\s+(?:model|ai|llm|bot|kind\s+of\s+model)\b[^?.!]{0,24}\b(?:are|r)\s+(?:you|u|ya)|which\s+(?:model|ai|llm)\b[^?.!]{0,24}\b(?:are|r)\s+(?:you|u|ya)|who\s+(?:made|created|built|trained|owns|designed)\s+(?:you|u|ya)|how\s+do\s+(?:you|u)\s+work|where\s+(?:do|are)\s+(?:you|u)\s+(?:run|live|from|come\s+from)|what\s+are\s+(?:you|u)\s+made\s+of|(?:do|does)\s+(?:you|u|ya)\s+(?:have|got)\s+(?:feelings|emotions|a\s+name|a\s+body|a\s+brain)|what\s+game\s+(?:are|r)\s+(?:you|u|ya)\s+in|what\s+game\s+(?:is|are)\s+(?:this|open|current|it)|tell\s+(?:me\s+)?(?:a\s+|one\s+|another\s+)?joke|make\s+me\s+laugh)\b/i;

/** True when a Forge V1.0 turn should do a real web lookup instead of a local lesson answer. */
function isSmallTalkSelf(text: string): boolean {
  if (SELF_QUESTION.test(text) || SMALL_TALK_SELF.test(text) || SELF_STRONG.test(text)) return true;
  // Two or more short small-talk sentences ("hi, how are you? what can you do?").
  const clauses = text
    .split(/(?<=[?!.])\s+|\s+(?:and|then)\s+|[\r\n]+/i)
    .map((part) => part.replace(/^[ ,!.-]+|[ ,!.-]+$/g, ""))
    .filter(Boolean);
  return clauses.length >= 2 && clauses.length <= 4
    && clauses.every((part) => SELF_QUESTION.test(part) || SMALL_TALK_SELF.test(part));
}

/** True for clock asks that StudioForge Search should handle: known places come from the PC
 * clock, and an unknown city falls through to web sources instead of a guessed local time. */
function clockSearchAsk(text: string): boolean {
  if (clockQuestion(text) !== null) return true;
  return CLOCK_ASK.test(text) && /\bwhat\s+time\s+is\s+it\s+in\b/i.test(text) && !/\btime\s*zone\b/i.test(text);
}

export function wantsWebSearch(request: string): boolean {
  const text = (request ?? "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (isSmallTalkSelf(text)) return false;
  if (webSearchQuery(text).length < 2) return false;
  if (ARITHMETIC_ASK.test(text)) return false;
  if (clockSearchAsk(text)) return true;
  const explicit = EXPLICIT_SEARCH.test(text);
  const docs = DOCS_LOOKUP.test(text);
  const code = CODE_CONTEXT.test(text);
  if (docs && !CODING_QUESTION.test(text)) return true;
  if (explicit) return !(CODING_QUESTION.test(text) && code);
  if (MATH_ONLY.test(text)) return false;
  if (code) return false;
  return LOOKUP_QUESTION.test(text) || CURRENT_FACT.test(text);
}

// Live or explicitly requested lookups go straight to StudioForge Search. Ordinary knowledge
// questions ("what is the capital of France?", "who was Einstein", "why is the sky blue") go to
// Forge V1.0 first: its bundled lessons, encyclopedia, facts and wordbook answer locally, and only
// an honest-gap reply falls through to the automatic StudioForge Search branch.
const LIVE_FACT = /\b(?:latest|current|currently|today|tonight|tomorrow|yesterday|news|weather|forecast|price|prices|stock|stocks|share price|exchange rate|score|scores|schedule|release date|20[2-9]\d|who won|open now|near me|right now|this (?:year|month|week)|president|prime minister|ceo|mayor|governor|what(?:'s| is) new|what(?:'s| is) the (?:new|latest)|patch notes|box office)\b/i;
const LIVE_WEATHER = /\b(?:weather|forecast)\b|\btemperature\s+(?:in|at|outside|today|right now|for)\b/i;

export function wantsDirectWebSearch(request: string): boolean {
  const text = (request ?? "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (!text || isSmallTalkSelf(text)) return false;
  if (webSearchQuery(text).length < 2) return false;
  if (ARITHMETIC_ASK.test(text)) return false;
  // Date and time asks are real live lookups; StudioForge Search answers them from the PC clock,
  // and an unknown city falls through to the live web sources.
  if (clockSearchAsk(text)) return true;
  // Live asks (weather, news, prices, scores) search even when the word Roblox or Lua
  // appears, so "latest Roblox news" is not mistaken for a coding question.
  if (LIVE_WEATHER.test(text) || LIVE_FACT.test(text)) return true;
  if (!wantsWebSearch(text)) return false;
  const docs = DOCS_LOOKUP.test(text);
  if (docs && !CODING_QUESTION.test(text)) return true;
  if (EXPLICIT_SEARCH.test(text)) return true;
  return false;
}

// A build or code order (make/build/fix a thing, "how do I make X") is answered from lessons or
// honestly left as a gap; it never becomes a web lookup on its own.
const BUILD_ORDER = /^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?(?:please\s+)?(?:help\s+me\s+)?(?:make|create|build|write|add|fix|repair|implement|code|script|program|generate|draw|design|insert|rig|place|set\s+up|setup|change|update|remove|delete|spawn|teleport|kill|save|load|unlock|connect|rename|hide|rotate|resize|turn|animate)\b/i;
const HOWTO_BUILD = /^(?:how\s+(?:do|can|should|would|to)\b|i\s+(?:want|need|would\s+like)\s+to\b|i'?d\s+like\s+to\b)/i;
const BUILD_VERB = /\b(?:make|create|build|write|add|fix|repair|implement|code|script|program|set\s+up|setup|spawn|teleport|save|load|unlock|connect)\b/i;
// A general question or a short topic phrase ("capital of France", "Eiffel tower", "ocean") can be
// searched when Forge V1.0 has no local knowledge for it.
const FACTUAL_ASK = /^(?:\s*(?:is|are|was|were|does|do|did|can|could)\b|(?:.*\s)?(?:what|who|whom|whose|when|where|which|why|how|tell\s+me|explain|describe|define|meaning\s+of|history\s+of|facts\s+about|latest|news)\b)/i;
// A code or Studio trouble question ("why is my script not working?") is debugged in chat.
const CODE_TROUBLE = /\b(?:not\s+working|doesn'?t\s+work|does\s+not\s+work|won'?t\s+work|error|errors|bug|bugs|fix|fixing|broken|breaks?|breaking|nil|fail(?:s|ed|ing)?|wrong|issue|problem|crash(?:es|ed|ing)?|lag(?:gy|s|ging)?|freez(?:e|es|ing)|stuck|infinite\s+yield|attempt\s+to)\b/i;

/**
 * True when a Forge V1.0 honest-gap reply should be replaced by StudioForge Search. A greeting,
 * a question about Forge itself, a reaction, a joke or a build/code order stays in chat: "how
 * smart are you" must never become a search for "SMART", and "dang" is not a lookup. Every
 * other unseen-knowledge reply ("why is the sky blue", "what is the Eiffel Tower", "capital of
 * France", "how many people live in France", "ocean") is searched as before.
 */
// Casual chat, creative asks, opinions about Forge and small everyday tasks stay in chat even when
// Forge's answer is short or a gap; a search for "tell me a story" or "you suck" never helps.
const CASUAL_CHAT = /\b(?:tell\s+me\s+(?:a\s+story|a\s+joke|a\s+secret|something|a\s+poem|a\s+fact|a\s+fun\s+fact)|write\s+(?:me\s+)?(?:a\s+|an\s+)?(?:haiku|poem|story|song|verse|limerick|rap|dialogue)|say\s+something|sing\b|rap\b|dance\b|pretend|act\s+like|role\s*-?play|compliment|cheer\s+me\s+up|bored|i\s+love\s+you|love\s+you|you\s+suck|you\s+are\s+(?:dumb|stupid|useless|the\s+best|awesome|amazing)|you\s*'?re\s+(?:dumb|stupid|useless|trash|the\s+(?:best|worst))|youre\s+(?:dumb|stupid|useless|trash)|(?:that|this|your|the)\s+(?:answer|reply|response)\s+(?:is|was)\s+(?:wrong|incorrect|bad|stupid|dumb)|(?:that|this)\s+(?:is|was)\s+wrong|good\s+bot|study\s+tips?|game\s+name|username|user\s*name|name\s+ideas?|your\s+favorite|parameters|how\s+(?:are|do)\s+you\s+(?:different|differ|compare)|are\s+you\s+(?:as\s+)?(?:smart|better|worse)|do\s+you\s+(?:like|love|hate|sleep|eat|sing|work|think)|can\s+you\s+(?:sing|dance|draw|see)|how\s+many\s+(?:minutes|seconds|hours|days|weeks|letters|words|vowels|characters)\b|reverse\s+(?:the|this)\s+(?:word|text|sentence|phrase)\b|uppercase|lowercase|square\s+root|\bsqrt\b|is\s+\d+\s+(?:a\s+)?prime|write\s+hello[\s,]*world|how\s+(?:do|can|should)\s+i\s+(?:learn|study)|describe\s+(?:a\s+|an\s+|the\s+)?(?:boss|enemy|monster|villain)|boss\s+(?:idea|ideas|concept|design)|how\s+many\s+[a-z]+\s+in\s+\d+\s*[a-z]*|\d+(?:\.\d+)?\s*(?:c|f|k|celsius|fahrenheit|kelvin)\s+to\s+(?:c|f|k|celsius|fahrenheit|kelvin))\b/i;
// Polite lead-ins stripped before the personal-pronoun check, so "tell me about the Eiffel Tower"
// still searches while "what should I make" and "write me a story about my cat" stay in chat.
const AUTO_SEARCH_LEAD = /^(?:(?:please|hey|for\s+me)[,\s]+)*(?:(?:can|could|would)\s+you\s+)?(?:tell\s+me\s+about|tell\s+me|explain\s+about|explain|describe|define|show\s+me|look\s+up|google|search\s+(?:for\s+)?|what\s+is|what's|what\s+are|who\s+is|who\s+was|when\s+was|when\s+is|where\s+is|why\s+is|why\s+do|why\s+does|how\s+does|how\s+do|how\s+big\s+is|how\s+tall\s+is|how\s+many|how\s+much)\b\s*/i;
const PERSONAL_TOPIC = /\b(?:i|i'm|im|i've|me|my|mine|myself|you|your|you're|we|our|us|it|its|it's)\b/i;

export function wantsAutoWebSearch(request: string): boolean {
  const text = (request ?? "").replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (isSmallTalkSelf(text) || isForgeChatSocialQuestion(text)) return false;
  if (ARITHMETIC_ASK.test(text)) return false;
  if (clockSearchAsk(text)) return true;
  if (wantsWebSearch(text)) return true;
  if (CASUAL_CHAT.test(text)) return false;
  if (BUILD_ORDER.test(text)) return false;
  if (HOWTO_BUILD.test(text) && BUILD_VERB.test(text)) return false;
  if (CODE_CONTEXT.test(text) && (CODING_QUESTION.test(text) || CODE_TROUBLE.test(text))) return false;
  const words = text.split(/\s+/).filter(Boolean);
  const topicWords = webSearchQuery(text);
  if (!topicWords.length) return false;
  // A question about the user's own stuff ("why is my game slow") is not a web fact.
  // "how do you say thank you in French" is a phrase lookup, not a question about the user.
  const translateAsk = /\b(?:translate|how\s+do\s+you\s+say|how\s+to\s+say|how\s+do\s+i\s+say)\b/i.test(text);
  const topic = text.replace(AUTO_SEARCH_LEAD, "").trim();
  if (topic && PERSONAL_TOPIC.test(topic) && !translateAsk) return false;
  if (FACTUAL_ASK.test(text) || translateAsk) return true;
  // A short topic phrase with no question word ("capital of France", "ocean").
  return words.length <= 4;
}

async function fetchText(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  accept: string,
  maxBytes = 900_000,
): Promise<{ status: number; text: string; url: string; contentType: string } | null> {
  const page = await fetchPage(url, {
    fetchImpl,
    timeoutMs,
    signal,
    accept,
    validateUrl: false,
    maxRedirects: 2,
    maxBytes,
  });
  if (!page || page.status >= 400) return null;
  return page;
}

async function fetchJson<T>(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<T | null> {
  const page = await fetchText(url, fetchImpl, timeoutMs, signal, "application/json", 600_000);
  if (!page || page.status !== 200) return null;
  try {
    return JSON.parse(page.text) as T;
  } catch {
    return null;
  }
}

/** Resolve with the fallback at the deadline even if a mocked or stuck fetch ignores abort. */
function settleWithin<T>(promise: Promise<T>, fallback: T, timeoutMs: number): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: T): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => finish(fallback), Math.max(25, timeoutMs));
    promise.then((value) => finish(value), () => finish(fallback));
  });
}

function decodeXml(value: string): string {
  const cdata = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return decodeEntities(cdata.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseFeed(xml: string, provider: string): SearchResultItem[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const results: SearchResultItem[] = [];
  for (const raw of items) {
    const pick = (tag: string): string => {
      const match = raw.match(new RegExp(`<(?:[A-Za-z0-9_-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${tag}>`, "i"));
      return match ? decodeXml(match[1]) : "";
    };
    const sourceName = pick("source");
    let title = pick("title").slice(0, 200);
    if (sourceName && title.toLowerCase().endsWith(` - ${sourceName.toLowerCase()}`)) {
      title = title.slice(0, title.length - sourceName.length - 3).trim();
    }
    const snippet = shortExtract(pick("description").replace(/\[(?:\d+|[a-z])\]/gi, ""), 480);
    let url = pick("link");
    try {
      const parsed = new URL(url);
      if (/(^|\.)bing\.com$/i.test(parsed.hostname) && /apiclick/i.test(parsed.pathname)) {
        const direct = parsed.searchParams.get("url");
        if (direct && /^https?:\/\//i.test(direct)) url = direct;
      }
    } catch {
      // Keep the original link when it is not a full URL.
    }
    const publishedAt = pick("pubDate") || pick("published") || pick("updated");
    if (!title) continue;
    results.push({
      title,
      snippet,
      ...(url && /^https?:\/\//i.test(url) ? { url } : {}),
      siteName: sourceName || hostOf(url) || provider,
      ...(publishedAt ? { publishedAt } : {}),
      provider,
    });
  }
  return results;
}

async function bingRss(
  query: string,
  news: boolean,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = news
    ? `https://www.bing.com/news/search?format=RSS&q=${encodeURIComponent(query)}`
    : `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`;
  const page = await fetchText(url, fetchImpl, timeoutMs, signal, "application/rss+xml, application/xml, text/xml, */*");
  if (!page || page.status !== 200) return [];
  return parseFeed(page.text, "Bing").slice(0, 8);
}

async function googleNewsRss(
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
  const page = await fetchText(url, fetchImpl, timeoutMs, signal, "application/rss+xml, application/xml, text/xml, */*");
  if (!page || page.status !== 200) return [];
  return parseFeed(page.text, "Google News").slice(0, 8);
}

function bestSentences(extract: string, terms: string[]): string {
  const sentences = splitSentences(extract);
  if (!sentences.length) return shortExtract(extract, 500);
  const scored = sentences.map((sentence, index) => ({
    sentence,
    index,
    score: countMatches(sentence, terms) * 2 + (/\d/.test(sentence) ? 0.4 : 0) - index * 0.02,
  }));
  scored.sort((left, right) => right.score - left.score || left.index - right.index);
  const picked = scored.filter((entry) => entry.score > 0).slice(0, 2);
  const chosen = (picked.length ? picked : scored.slice(0, 1)).sort((left, right) => left.index - right.index);
  let text = "";
  for (const entry of chosen) {
    if (`${text} ${entry.sentence}`.trim().length > 650) break;
    text = `${text} ${entry.sentence}`.trim();
  }
  return text || shortExtract(sentences[0], 600);
}

async function wikipediaSummary(
  query: string,
  terms: string[],
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ item: SearchResultItem; text: string } | null> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=8&prop=extracts|info&exintro=1&explaintext=1&inprop=url&format=json&utf8=1`;
  const body = await fetchJson<{
    query?: { pages?: Record<string, { index?: number; title?: string; extract?: string; fullurl?: string; missing?: boolean }> };
  }>(url, fetchImpl, timeoutMs, signal);
  const pages = Object.values(body?.query?.pages ?? {}).filter((page) => !page.missing && page.title && page.extract);
  if (!pages.length) return null;
  pages.sort((left, right) => (left.index ?? 99) - (right.index ?? 99));
  if (terms.length) {
    const complete = pages.filter((page) => allTermsMatch(`${page.title ?? ""} ${(page.extract ?? "").slice(0, 2200)}`, terms));
    if (!complete.length) return null;
    pages.splice(0, pages.length, ...complete);
  }
  let best: { page: (typeof pages)[number]; score: number } | null = null;
  for (const page of pages) {
    const title = page.title ?? "";
    const extract = page.extract ?? "";
    let score = terms.length ? countMatches(extract.slice(0, 1800), terms) * 2 : 1;
    if (terms.length && allTermsMatch(title, terms)) score += 3;
    // A page whose first sentence is shaped like the answer ("Canberra is the capital city of
    // Australia") beats a page that only repeats the question words in its title.
    score += answerFrameBonus(extract.slice(0, 600), query);
    if (/^list of\b/i.test(title)) score -= 6;
    if (/\(disambiguation\)/i.test(title) || /\bmay refer to\b/i.test(extract.slice(0, 200))) score -= 12;
    if (!best || score > best.score) best = { page, score };
  }
  if (!best || best.score < (terms.length ? 2 : 1)) return null;
  const text = (best.page.extract ?? "").slice(0, 4000);
  const summary = bestSentences(text, terms);
  if (!summary) return null;
  return {
    item: {
      title: best.page.title ?? query,
      snippet: shortExtract(summary, 600),
      ...(best.page.fullurl ? { url: best.page.fullurl } : {}),
      siteName: "Wikipedia",
      provider: "Wikipedia",
      read: true,
    },
    text,
  };
}

async function duckduckgoInstant(
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SearchResultItem | null> {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const body = await fetchJson<{ Heading?: string; AbstractText?: string; AbstractURL?: string }>(url, fetchImpl, timeoutMs, signal);
  if (!body) return null;
  const extract = typeof body.AbstractText === "string" ? body.AbstractText.trim() : "";
  if (!extract) return null;
  const heading = typeof body.Heading === "string" && body.Heading.trim() ? body.Heading.trim() : query;
  const link = typeof body.AbstractURL === "string" && body.AbstractURL ? body.AbstractURL : "";
  return {
    title: heading,
    snippet: shortExtract(extract, 500),
    ...(link && /^https?:\/\//i.test(link) ? { url: link } : {}),
    siteName: "DuckDuckGo",
    provider: "DuckDuckGo",
  };
}

/** Parse the simple HTML result list that DuckDuckGo's no-JS endpoint returns. */
export function parseDuckDuckGoHtml(html: string): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const starts: number[] = [];
  const marker = /<a\b[^>]*class=["'][^"']*result__a\b/gi;
  let found = marker.exec(html);
  while (found && starts.length < 9) {
    starts.push(found.index);
    found = marker.exec(html);
  }
  for (let blockIndex = 0; blockIndex < Math.min(starts.length, 8); blockIndex += 1) {
    const block = html.slice(starts[blockIndex], starts[blockIndex + 1] ?? html.length);
    const link = block.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const attrs = link[1];
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    let href = decodeEntities(hrefMatch[1]);
    if (href.startsWith("//")) href = `https:${href}`;
    try {
      if (/duckduckgo\.com\/l\//i.test(href)) {
        const redirect = new URL(href, "https://duckduckgo.com").searchParams.get("uddg");
        if (redirect) href = redirect;
      }
    } catch {
      // Keep the original link when it cannot be parsed.
    }
    if (!/^https?:\/\//i.test(href)) continue;
    const title = cleanText(link[2]);
    const snippetMatch = block.match(/class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div)>/i);
    const snippet = snippetMatch ? cleanText(snippetMatch[1]) : "";
    if (!title && !snippet) continue;
    results.push({
      title: title || href,
      snippet: shortExtract(snippet, 420),
      url: href,
      siteName: hostOf(href) || "DuckDuckGo",
      provider: "DuckDuckGo",
    });
  }
  return results;
}

async function duckduckgoHtml(
  query: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const page = await fetchText(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    fetchImpl,
    timeoutMs,
    signal,
    "text/html",
    500_000,
  );
  if (!page || page.status !== 200) return [];
  return parseDuckDuckGoHtml(page.text).filter((item) => item.title || item.snippet).slice(0, 6);
}

async function devForumSearch(
  query: string,
  terms: string[],
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const asksProblem = /\b(?:error|bug|fix|not working|issue|problem|exploit|bypass|crash|broken)\b/i.test(query);
  const platformWords = new Set(["roblox", "luau", "lua", "studio", "devforum", "game", "games"]);
  const topicTerms = terms.filter((term) => !platformWords.has(term));
  const devTerms = topicTerms.length ? topicTerms : terms;
  const base = (devTerms.length ? devTerms : searchTerms(query)).slice(0, 5).join(" ");
  const devQuery = base ? `${base} in:title` : query;
  const url = `https://devforum.roblox.com/search.json?q=${encodeURIComponent(devQuery)}`;
  const body = await fetchJson<{
    topics?: Array<{ id?: number; title?: string; created_at?: string }>;
    posts?: Array<{ topic_id?: number; blurb?: string; created_at?: string }>;
  }>(url, fetchImpl, timeoutMs, signal);
  if (!body) return [];
  const topics = new Map<number, { title?: string; created_at?: string }>();
  for (const topic of body.topics ?? []) if (typeof topic.id === "number") topics.set(topic.id, topic);
  const required = devTerms.length <= 2 ? devTerms.length : Math.ceil(devTerms.length * 0.6);
  const byTopic = new Map<number, SearchResultItem>();
  for (const post of (body.posts ?? []).slice(0, 32)) {
    const id = Number(post.topic_id);
    if (!id || byTopic.has(id)) continue;
    const topic = topics.get(id);
    const title = cleanText(topic?.title ?? "").slice(0, 180);
    const blurb = cleanText(post.blurb ?? "").replace(/`[\s\S]*$/, "").trim().slice(0, 320);
    if (!title && !blurb) continue;
    if (devTerms.length && countMatches(`${title} ${blurb}`, devTerms) < required) continue;
    if (!asksProblem && /\b(?:bypass|exploit|crash|sandbox|not working|doesn['’]t work|problem|issue|error)\b/i.test(`${title} ${blurb}`)) continue;
    byTopic.set(id, {
      title: title || `Roblox DevForum topic ${id}`,
      snippet: blurb,
      url: `https://devforum.roblox.com/t/${id}`,
      siteName: "Roblox DevForum",
      ...(topic?.created_at ? { publishedAt: topic.created_at } : {}),
      provider: "Roblox DevForum",
    });
    if (byTopic.size >= 4) break;
  }
  return [...byTopic.values()];
}

async function mdnSearch(
  query: string,
  terms: string[],
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<SearchResultItem[]> {
  const url = `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(query)}&locale=en-US`;
  const body = await fetchJson<{
    documents?: Array<{ title?: string; mdn_url?: string; summary?: string; description?: string }>;
  }>(url, fetchImpl, timeoutMs, signal);
  if (!body || !Array.isArray(body.documents)) return [];
  const results: SearchResultItem[] = [];
  const required = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 0.6);
  const generic = new Set(["javascript", "js", "typescript", "html", "css", "web", "dom", "api", "node", "nodejs", "http", "browser", "mdn", "reference", "docs"]);
  const keyTerms = terms.filter((term) => !generic.has(term));
  for (const doc of body.documents.slice(0, 10)) {
    const title = cleanText(doc.title ?? "");
    const mdnUrl = typeof doc.mdn_url === "string" ? doc.mdn_url : "";
    const snippet = cleanText(doc.summary ?? doc.description ?? "");
    if (!title || !mdnUrl) continue;
    const link = `https://developer.mozilla.org${mdnUrl.startsWith("/") ? "" : "/"}${mdnUrl}`;
    const haystack = `${title} ${snippet}`;
    if (terms.length && countMatches(haystack, terms) < required) continue;
    if (keyTerms.length && !keyTerms.some((term) => hasTerm(haystack, term))) continue;
    results.push({
      title,
      snippet: shortExtract(snippet, 400),
      url: link,
      siteName: "MDN Web Docs",
      provider: "MDN",
    });
    if (results.length >= 3) break;
  }
  return results;
}

// Time words that can follow the city in a weather ask ("weather in London today"). They are
// stripped so the geocoder gets "London", not "London today".
const WEATHER_TIME_TAIL = /(?:\s+(?:right now|at the moment|currently|now|today|tonight|tomorrow(?: night)?|this (?:morning|afternoon|evening|week|weekend)|next week|please))+$/i;

function stripWeatherTime(place: string): string {
  let out = place;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = out.replace(WEATHER_TIME_TAIL, "").trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function weatherPlace(query: string): string {
  if (!WEATHER_QUESTION.test(query)) return "";
  // "temperature outside" or "temperature today" names no place: do not hand "Outside" to
  // the geocoder (it found a town in South Africa) and ask which place instead.
  if (!/\b(?:weather|forecast)\b/i.test(query) && !/\btemperature\s+(?:in|at|for|around|near)\b/i.test(query)) return "";
  const match = query.match(/\b(?:weather|forecast|temperature)\b(?:\s+(?:like|today|tonight|now|this week|right now))?(?:\s+(?:in|for|at|around|near))?\s+([A-Za-z][A-Za-z .,'-]{0,60})/i);
  let place = (match?.[1] ?? "").replace(/[?.!]+$/g, "").replace(/^the\s+/i, "").replace(/\s+/g, " ").trim();
  if (place) place = stripWeatherTime(place).replace(/^the\s+/i, "").trim();
  if (!place || place.length < 2 || NON_PLACE.test(place)) return "";
  return place;
}

async function weatherSummary(
  place: string,
  fetchImpl: typeof fetch,
  remaining: () => number,
  signal?: AbortSignal,
): Promise<{ item: SearchResultItem; summary: string } | null> {
  const geo = await fetchJson<{
    results?: Array<{ name?: string; country?: string; admin1?: string; latitude?: number; longitude?: number }>;
  }>(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1&language=en&format=json`,
    fetchImpl,
    Math.max(120, remaining()),
    signal,
  );
  const spot = geo?.results?.[0];
  if (!spot || typeof spot.latitude !== "number" || typeof spot.longitude !== "number") return null;
  if (remaining() <= 120) return null;
  const forecast = await fetchJson<{
    current?: { temperature_2m?: number; apparent_temperature?: number; weather_code?: number; wind_speed_10m?: number };
    current_units?: { temperature_2m?: string; wind_speed_10m?: string };
    daily?: { temperature_2m_max?: number[]; temperature_2m_min?: number[]; precipitation_probability_max?: number[] };
    daily_units?: { temperature_2m_max?: string };
  }>(
    `https://api.open-meteo.com/v1/forecast?latitude=${spot.latitude}&longitude=${spot.longitude}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=2&timezone=auto`,
    fetchImpl,
    Math.max(120, remaining()),
    signal,
  );
  const current = forecast?.current;
  if (!current || typeof current.temperature_2m !== "number") return null;
  const unit = forecast?.current_units?.temperature_2m ?? forecast?.daily_units?.temperature_2m_max ?? "°C";
  const windUnit = forecast?.current_units?.wind_speed_10m ?? "km/h";
  const label = [spot.name, spot.admin1 && spot.admin1 !== spot.name ? spot.admin1 : "", spot.country].filter(Boolean).join(", ");
  const condition = wmoWeather[Number(current.weather_code)] ?? "current conditions";
  const feels = typeof current.apparent_temperature === "number" ? ` (feels like ${current.apparent_temperature}${unit})` : "";
  const wind = typeof current.wind_speed_10m === "number" ? `, wind ${current.wind_speed_10m} ${windUnit}` : "";
  const high = forecast?.daily?.temperature_2m_max?.[0];
  const low = forecast?.daily?.temperature_2m_min?.[0];
  const rain = forecast?.daily?.precipitation_probability_max?.[0];
  let today = "";
  if (typeof high === "number" && typeof low === "number") {
    today = ` Today: high ${high}${unit}, low ${low}${unit}`;
    if (typeof rain === "number") today += `, ${rain}% chance of rain`;
    today += ".";
  }
  const snippet = `Current weather in ${label || place}: ${current.temperature_2m}${unit}${feels}, ${condition}${wind}.${today}`;
  return {
    item: {
      title: `Weather for ${label || place} (Open-Meteo)`,
      snippet,
      url: "https://open-meteo.com/",
      siteName: "Open-Meteo",
      provider: "Open-Meteo",
      read: true,
    },
    summary: snippet,
  };
}

function candidateKey(candidate: SearchResultItem): string {
  return canonicalKey(candidate.url) || cleanText(candidate.title).toLowerCase();
}

const WEB_GENERIC_TERMS = new Set(["javascript", "js", "typescript", "html", "css", "web", "dom", "api", "browser", "programming", "code", "example", "tutorial", "guide"]);

function scoreCandidate(candidate: Candidate, terms: string[], intent: SearchIntent, now: number): number | null {
  const title = cleanText(candidate.title);
  const snippet = cleanText(candidate.snippet ?? "");
  const titleMatched = countMatches(title, terms);
  const totalMatched = countMatches(`${title} ${snippet}`, terms);
  const required = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 0.6);
  if (terms.length && totalMatched < required) return null;
  const keyTerms = terms.filter((term) => !WEB_GENERIC_TERMS.has(term));
  if (keyTerms.length && !keyTerms.some((term) => hasTerm(`${title} ${snippet}`, term))) return null;
  // A cached page from an earlier search must cover nearly every term to come back as a
  // result; one shared word is not enough.
  if (candidate.cached && terms.length > 1 && totalMatched < Math.min(terms.length, required + 1)) return null;
  const provider = candidate.provider ?? "";
  let score = candidate.cached ? (PROVIDER_WEIGHT["Web cache"] ?? 1) : (PROVIDER_WEIGHT[provider] ?? 1);
  score += totalMatched * 2.1 + titleMatched * 1.5;
  const host = hostOf(candidate.url);
  score += trustBoost(host);
  score += freshnessBoost(candidate.publishedAt, intent, now);
  if (intent === "news" && candidate.publishedAt) score += 0.4;
  if (intent === "news" && candidate.fromNewsFeed) score += 1.6;
  if (intent === "news" && candidate.fromNewsFeed === false) score -= 0.5;
  if (/^list of\b/i.test(title)) score -= 3.5;
  if (/\(disambiguation\)/i.test(title) || /may refer to/i.test(snippet)) score -= 8;
  if (candidate.fromIndex) score += 1.2;
  if (candidate.cached) score += 0.2;
  if (intent === "howto" && /Roblox Creator Docs|Lua 5\.4|Roblox DevForum|MDN/i.test(candidate.siteName ?? "")) score += 0.8;
  if (intent === "definition" && candidate.fromIndex && titleMatched === terms.length) score += 0.6;
  return score;
}

function intentCueScore(sentence: string, intent: SearchIntent): number {
  switch (intent) {
    case "definition": {
      if (/\b(?:means|refers to|stands for|defined as|known as|is an? |is the |are an? |are the )\b/i.test(sentence)) return 2.1;
      if (/\b(?:is|are|was|were)\s+[A-Z][a-zA-Z0-9'’-]+/.test(sentence)) return 1.8;
      if (/^(?:An?|The)\s+[A-Za-z]/.test(sentence) && /\b(?:is|are|was|were|which|that|used to|provides?|allows?|lets?|enables?)\b/i.test(sentence)) return 1.9;
      if (/\b(?:that|which)\s+(?:\w+\s+){0,3}(?:kills?|killing|damages?|hurts?|defeats?|touches?|touched)\b/i.test(sentence)) return 1.6;
      return 0;
    }
    case "person": {
      let bonus = /\b(?:ceo|founder|president|chairman|winner|won|wins?|winning|defeated|captured|claimed|champion|author|director|owner|chief|lead|starring|created by|developed by|invented|inventor|discovered|founded|designed|composed|wrote|written|painted)\b/i.test(sentence) ? 1.6 : 0;
      // A biography sentence opens with the person's name (and maybe a pronunciation or birth
      // date in brackets) and then says who they are. That beats a sentence that only mentions
      // the name in passing ("Twitter under Elon Musk acquisition...").
      if (/^\s*(?:The\s+)?[A-Z][\w'’-]+(?:\s+[A-Z][\w'’-]+){0,4}\s*(?:\([^)]{0,60}\)\s*)?(?:is|was)\b/.test(sentence)) bonus += 2.2;
      else if (/\b(?:is|was)\s+(?:a|an|the)\b/i.test(sentence)) bonus += 0.7;
      return bonus;
    }
    case "date":
      return /\b(?:19|20)\d{2}\b|\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(sentence) ? 1.4 : 0;
    case "number": {
      if (!/\d/.test(sentence)) return 0;
      let bonus = 1.2;
      if (/\b\d[\d,.]*\s*(?:million|billion|trillion|thousand|percent|%|m\b|metres?|meters?|ft\b|feet|km\b|kilometres?|kilometers?|miles?|years?|yrs?|people|residents|inhabitants|kg\b|pounds?|mph|km\/h|c\b|°c|°f)\b/i.test(sentence)) bonus += 1.0;
      return bonus;
    }
    case "howto": {
      let bonus = /\b(?:use|create|add|set|connect|call|run|start|fix|check|make|open|select|insert|press|click|enable|disable|attach|parent|require|fires?|firing|invokes?|invoking|bind|assign)\b/i.test(sentence) ? 1.2 : 0;
      if (/^(?:to |first,? |then,? |next,? |use |create |add |set |open |select |insert |click |press |call |connect |make )/i.test(sentence)) bonus += 0.6;
      return bonus;
    }
    case "comparison":
      return /\b(?:difference|unlike|while|whereas|compared|versus|both|instead)\b/i.test(sentence) ? 1.2 : 0;
    default:
      return 0;
  }
}

// Wikipedia lead sentences often carry IPA and native-name notes in brackets:
// "Canberra (/ ˈkænbrə / ⓘ KAN-brə; Ngunawal: Kanbarra) is ..." → "Canberra is ...".
const PRONUNCIATION_NOTE = /\s*\([^()]*?(?:\/[^()]{0,80}\/|ⓘ|[ˈˌ]|[;,-]\s*[A-Z][a-z]+:\s)[^()]*\)/g;

function cleanEvidenceSentence(value: string): string {
  // Drop pronunciation brackets first so both the API form and plain prose get clean text.
  const stripped = value.replace(PRONUNCIATION_NOTE, " ").replace(/\s+/g, " ").trim();
  const api = stripped.match(/^Returns:\s*\([^)]*\)\s*Method:\s*([\w.:]+)\s*Signature:\s*.*?\):\s*\([^)]*\)\s+(.+)$/i);
  if (api) {
    const description = api[2].trim();
    return `${api[1]} ${description.charAt(0).toLowerCase()}${description.slice(1)}`;
  }
  const cleaned = stripped
    .replace(/^(?:Class|Service|Enum|Datatype|Library|Event|Property|Method|Callback):\s*[^.\n]{1,80}?>\s*/i, "")
    .replace(/\s+>\s+/g, " ")
    .replace(/^(?:Methods?|Events?|Properties?|Callbacks?|Functions?)\s+(?=(?:Returns:|Method:|Signature:|Property:|Event:|Callback:))/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned
    .replace(/^Returns:\s*\([^)]*\)\s*/i, "")
    .replace(/^Method:\s*(\S+)\s+Signature:\s*.*?\):\s*\([^)]*\)\s+(.+)$/i, (_, method: string, description: string) => {
      const tail = description.trim();
      return `${method} ${tail.charAt(0).toLowerCase()}${tail.slice(1)}`;
    })
    .replace(/^Signature:\s*.*?\):\s*\([^)]*\)\s*/i, "")
    .trim();
}

function overlapRatio(left: string, right: string): number {
  const leftWords = new Set(left.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const rightWords = new Set(right.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  if (!leftWords.size || !rightWords.size) return 0;
  let shared = 0;
  for (const word of leftWords) if (rightWords.has(word)) shared += 1;
  return shared / (leftWords.size + rightWords.size - shared);
}

const MEASURE_NUMBER = /\b\d[\d,]*(?:\.\d+)?\s*(?:m\b|meters?|metres?|ft\b|feet|inches?|km\b|kilomet(?:er|re)s?|miles?|mi\b|kg\b|kilograms?|grams?|pounds?|lbs?\b|mph|km\/h|m\/s|°[cf]?|degrees?|percent|%|million|billion|trillion|thousand|years?|yrs?|people|residents|inhabitants)\b/gi;

/** True when two sentences state the same measured value (8,848.86 m and 29,032 ft count as the same fact). */
function repeatsMeasure(left: string, right: string): boolean {
  const values = (text: string): number[] => (text.match(MEASURE_NUMBER) ?? [])
    .map((chunk) => Number((chunk.match(/^\d[\d,]*(?:\.\d+)?/) ?? [""])[0].replace(/,/g, "")))
    .filter((value) => Number.isFinite(value) && value > 0);
  const a = values(left);
  const b = values(right);
  if (!a.length || !b.length) return false;
  return a.some((x) => b.some((y) => Math.abs(x - y) <= Math.max(0.5, Math.max(x, y) * 0.011)));
}

const RESTATE_STOP = /^(?:the|and|for|with|that|this|from|are|was|were|has|have|had|its|their|into|over|about|which|who|what|when|where|also|than|then|been|being|will|would|can|could|should|they|them|there|here)$/;

/** True when a short sentence only repeats facts the lead sentence already states. */
function restatesLead(entry: string, lead: string): boolean {
  if (entry.length > 140) return false;
  const words = (text: string): string[] => [...new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((word) => !RESTATE_STOP.test(word)))];
  const entryWords = words(entry);
  const leadWords = new Set(words(lead));
  if (entryWords.length < 2 || leadWords.size < 2) return false;
  return entryWords.every((word) => leadWords.has(word));
}

// Junk sentences that must never become a cited answer: Wikipedia footnote lines ("I. ^ Eiffel
// Tower at Emporis."), dictionary navigation text, meta-linguistic notes ("The superlative,
// tallest mountain is often used when...") and a work title that only repeats the question
// ("How Deep Is the Ocean? is a popular song...").
const CITATION_JUNK = /(?:^|\s)(?:[IVXLC]{1,5}\.?\s*)?\^\s*|\bRetrieved\s+\d{1,2}\s+[A-Z][a-z]+\s+\d{4}\b|\bArchived from the original\b|\bISBN\s+[\d-]{10,}|\bdoi:\s*10\.\d{4,}|\bWayback Machine\b/i;
const META_LANGUAGE = /\b(?:is often used (?:when|to|for)|when what is meant|what is meant (?:is|by)|is a term (?:used|for)|usually refers to a|can be used to describe)\b/i;
const DICTIONARY_NAV = /\b(?:synonyms|pronunciation|translation),\b[^.]*\b(?:dictionary|definition)\b|\bEnglish dictionary definition of\b/i;
const WORK_TITLE = /^(?:["“'][^"”']{2,90}["”']|[^.!?]{2,90}\?)\s+(?:is|was)\s+(?:a|an|the)?\s*(?:[a-z-]+\s+){0,3}(?:song|single|album|film|movie|book|novel|poem|painting|musical|band|video\s?game)\b/i;
const CREATIVE_QUERY = /\b(?:song|single|album|film|movie|book|novel|poem|painting|musical|band|video\s?game|lyrics|plot|story)\b/i;

function junkEvidenceSentence(sentence: string, queryText: string): boolean {
  if (CITATION_JUNK.test(sentence) || META_LANGUAGE.test(sentence) || DICTIONARY_NAV.test(sentence)) return true;
  if (WORK_TITLE.test(sentence) && !CREATIVE_QUERY.test(queryText)) return true;
  return false;
}

/** Extra score for a sentence that actually measures what the question asks about. */
function measureCueScore(sentence: string, queryText: string): number {
  const q = queryText.toLowerCase();
  let bonus = 0;
  // Example sentences illustrate a point; they are rarely the answer itself.
  if (/^(?:for example|for instance|example:)/i.test(sentence)) bonus -= 1.2;
  const lengthUnit = /\b\d[\d,.]*\s*(?:m\b|metres?|meters?|ft\b|feet|km\b|kilometres?|kilometers?|miles?)\b/i;
  const heightContext = /\b(?:elevation|altitude|height|tall|high(?:est)?|above sea level|peak|summit|rises|stands|reaches|meters?|metres?|feet|ft)\b/i;
  const offTopicLength = /\b(?:away|distance|closest sea|deep(?:est)?|depth|below sea level|beneath)\b/i;
  if (/\bhow (?:tall|high)\b|\bheight\b|\belevation\b/.test(q)) {
    if (lengthUnit.test(sentence) && heightContext.test(sentence) && !offTopicLength.test(sentence)) bonus += 2.6;
  }
  if (/\bhow (?:deep|long|wide)\b|\b(?:depth|length|width)\b/.test(q)) {
    if (lengthUnit.test(sentence) && /\b(?:deep(?:est)?|depth|below sea level|trench|mariana|challenger|average)\b/i.test(sentence)) bonus += 2.6;
    else if (lengthUnit.test(sentence) && !/\b(?:away|lurking|beneath the surface)\b/i.test(sentence)) bonus += 1.2;
  }
  if (/\bhow far\b|\bdistance\b/.test(q)) {
    if (lengthUnit.test(sentence) && /\b(?:away|from (?:the )?(?:earth|sun|moon|surface)|distance|orbit|on average|km|miles|kilometres|kilometers)\b/i.test(sentence)) bonus += 2.4;
    if (/\b(?:depth|deep|magma|ocean floor beneath|would have had)\b/i.test(sentence)) bonus -= 2.8;
    if (/\baway\b|\bfrom earth\b|\bdistance\b/i.test(sentence)) bonus += 1.4;
  }
  if (/\bhow (?:old|long ago)\b|\bage\b/.test(q)) {
    if (/\b\d[\d,.]*\s*(?:billion|million|thousand)?\s*(?:years?|yrs?)\b/i.test(sentence)) bonus += 2.4;
    if (/\b(?:age|old|dated|formed)\b/i.test(sentence)) bonus += 0.8;
  }
  if (/\bhow (?:fast|quick|quickly)\b|\bspeed\b/.test(q)) {
    if (/\b\d[\d,. ]*\s*(?:km\/h|km\/s|km per (?:hour|second)|m\/s|mph|miles per hour|mach|metres per second|meters per second)\b/i.test(sentence)) bonus += 2.6;
    if (/\b(?:speed of light|vacuum|per second|speed limit)\b/i.test(sentence)) bonus += 1.2;
    if (/\b(?:speed of light in (?:a )?vacuum|in (?:a )?vacuum,? the speed of light|(?:light|it) (?:travels?|moves?) at (?:a (?:constant|speed)[^.]{0,30})?\d)/i.test(sentence)) bonus += 1.6;
  }
  if (/\btemperature\b/.test(q)) {
    if (/\b\d[\d,.]*\s*(?:°|degrees?|kelvin|k\b|celsius|fahrenheit|°c|°f)\b/i.test(sentence)) bonus += 2.4;
    else if (/\b(?:surface|core|temperature|hot|heat)\b/i.test(sentence)) bonus += 0.4;
  }
  if (/\b(?:population|how many people|number of people|how many residents|inhabitants)\b/.test(q)) {
    // A population count must be the total, not a share of people or a yearly change.
    if (/\b(?:population\s+(?:change|growth|decline|density|increase|decrease)|population\b[^.]{0,40}\b(?:grew|grow|grows|growing|declined|declines|fell|rises|rose|increased|increases|increase|decrease)|percent(?:age)? of people|% of people|lived in (?:rural|urban)|live in (?:rural|urban))\b/i.test(sentence)) bonus -= 2.8;
    if (/\b(?:has a population of|population of\b[^.]{0,24}\b(?:is|was|stands at|reached)|population (?:is|was|stands at|reached))\b/i.test(sentence)) bonus += 1.8;
    if (/\b\d[\d,.]*\s*(?:million|billion|thousand)?\s*(?:people|residents|inhabitants)\b/i.test(sentence)) bonus += 2.2;
  } else if (/\bhow many\b|\bhow much\b|\bpercent(?:age)?\b|\bnumber of\b/.test(q)) {
    if (/\b\d[\d,.]*\s*(?:million|billion|trillion|thousand|percent|%|people|residents|inhabitants)\b/i.test(sentence)) bonus += 2.0;
    else if (/\b\d[\d,.]*\b/.test(sentence)) bonus += 1.0;
  }
  if (/\bwhat is the (?:tallest|highest|deepest|largest|biggest|longest|oldest|fastest)\b/.test(q)
    && /\b\d[\d,.]*\s*(?:m\b|metres?|meters?|ft\b|feet|km\b|kilometres?|kilometers?|miles?|years?|million|billion|people)\b/i.test(sentence)) bonus += 1.6;
  return bonus;
}

/** Extra score for a sentence built like the answer to this exact question shape. */
function answerFrameBonus(sentence: string, queryText: string): number {
  const q = (queryText ?? "").toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const s = sentence.toLowerCase();
  let bonus = 0;
  const capital = q.match(/\bcapital(?:\s+city)?\s+of\s+(?:the\s+)?([a-z]+(?:\s+[a-z]+){0,3})$/);
  if (capital) {
    const owner = capital[1].replace(/\s+/g, "\\s+");
    if (new RegExp(`\\bis (?:the )?capital(?:\\s+city)?\\s+of\\s+(?:the\\s+)?${owner}\\b`).test(s)) bonus += 5.0;
    else if (new RegExp(`\\bis (?:the )?capital(?:\\s+city)?\\s+and\\s+(?:the\\s+)?(?:largest|biggest|most populous)\\s+city\\s+of\\s+(?:the\\s+)?${owner}\\b`).test(s)) bonus += 5.0;
    else if (new RegExp(`\\bcapital(?:\\s+city)?\\s+of\\s+(?:the\\s+)?${owner}\\s+is\\b`).test(s)) bonus += 4.2;
  }
  const lives = q.match(/\bhow many people (?:live|are there|are living) in (?:the )?([a-z]+(?:\s+[a-z]+){0,3})$/);
  if (lives) {
    const owner = lives[1];
    if (new RegExp(`\\b${owner}\\b`).test(s) && /\bpopulation\b/.test(s) && /\d/.test(s)) bonus += 2.4;
  }
  const invented = q.match(/\bwho (?:invented|discovered|founded|created|wrote|painted|built|made|designed|composed) (?:the )?(.+)$/);
  if (invented) {
    const object = invented[1].trim();
    if (new RegExp(`\\b${object}\\b`).test(s) && /\b(?:invent|discover|found|creat|writ|wrote|paint|built|build|made|make|design|compos)[a-z]*\b/.test(s)) bonus += 3.2;
  }
  return bonus;
}

function answerCueBonus(sentence: string, queryText: string): number {
  const q = queryText.toLowerCase();
  let bonus = 0;
  if (/\b(?:won|win|winner)\b/.test(q) && /\b(?:won|win|wins|winner|defeated|captured|claimed|took)\b[^.]{0,90}\b(?:world cup|cup|title|championship|final|match|election|medal|award)\b/i.test(sentence)) bonus += 4.0;
  bonus += measureCueScore(sentence, queryText);
  bonus += answerFrameBonus(sentence, queryText);
  return bonus;
}

function trimSentence(sentence: string, limit: number): string {
  const clean = sentence.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const dot = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return `${cut.slice(0, dot > limit * 0.55 ? dot + 1 : limit).trim()}…`;
}

function buildEvidence(candidates: Candidate[], terms: string[], intent: SearchIntent, queryText: string): Evidence[] {
  const required = terms.length <= 2 ? terms.length : Math.max(2, Math.ceil(terms.length * 0.6));
  const phrase = queryText.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const subjectTerms = terms.filter((term) => !WEB_GENERIC_TERMS.has(term));
  const evidence: Evidence[] = [];
  const seenSentences = new Set<string>();
  let order = 0;
  candidates.slice(0, 8).forEach((candidate, candidateIndex) => {
    if (candidate.provider === "Open-Meteo") return;
    const sentences: string[] = [];
    if (candidate.text) sentences.push(...splitSentences(candidate.text).slice(0, 95));
    if (candidate.snippet) {
      const snippetSentences = splitSentences(candidate.snippet);
      if (snippetSentences.length) sentences.push(...snippetSentences.slice(0, 6));
      else if (candidate.snippet.length >= 20) sentences.push(shortExtract(candidate.snippet, 420));
    }
    let localIndex = 0;
    let addedForCandidate = 0;
    for (const raw of sentences) {
      const sentence = cleanEvidenceSentence(raw.trim());
      const key = sentence.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 110);
      if (!key || seenSentences.has(key) || sentence.length < 28) continue;
      if (META_PROMO.test(sentence) || junkEvidenceSentence(sentence, queryText)) continue;
      const sentenceMatched = terms.filter((term) => hasTerm(sentence, term)).length;
      const context = `${candidate.title} ${candidate.siteName ?? ""}`;
      const effectiveMatched = terms.filter((term) => hasTerm(sentence, term) || hasTerm(context, term)).length;
      if (terms.length && effectiveMatched < required) continue;
      if (isBoilerplate(sentence)) continue;
      const host = hostOf(candidate.url);
      const authoritative = Boolean(candidate.fromIndex) || AUTHORITATIVE_HOST.test(host);
      const titleMatched = countMatches(candidate.title, terms);
      const cue = intentCueScore(sentence, intent);
      let score = sentenceMatched * 3.0 + effectiveMatched * 1.6 + titleMatched * 1.1;
      if (candidateIndex === 0) score += 0.8;
      else if (candidateIndex < 3) score += 0.3;
      score += Math.min(3, Math.max(0, candidate.score) * 0.16);
      if (localIndex === 0) score += intent === "definition" ? (authoritative ? 4.6 : 1.8) : 1.8;
      else if (localIndex < 2) score += 1.1;
      else if (localIndex < 5) score += 0.35;
      score += cue;
      if (intent === "definition" && cue === 0) score -= 2.4;
      if (intent === "number" && cue === 0) score -= 1.8;
      // A sentence that never names the subject itself (only the page title has the words) is
      // weaker than one that talks about the subject directly.
      if (sentenceMatched === 0 && !candidate.fromIndex) score -= 2.2;
      if (subjectTerms.length) {
        const inHead = subjectTerms.filter((term) => hasTerm(sentence.slice(0, 90), term)).length;
        if (inHead === subjectTerms.length) score += 2.4;
        else if (inHead >= Math.ceil(subjectTerms.length * 0.6)) score += 1.0;
      }
      if (intent === "howto" && candidate.fromIndex) score += 6.0;
      if (terms.length >= 2 && sentenceMatched === terms.length) score += 1.8;
      if (!sentence.endsWith("?")) score += answerCueBonus(sentence, queryText);
      if (/^(?:hello|hey|hi)\b/i.test(sentence)) score -= 3.0;
      if (/^(?:This|That) (?:means|is why|is because)\b/i.test(sentence)) score -= 3.6;
      if (/^(?:For the |See also\b|This article\b|Main article\b|Not to be confused\b)/i.test(sentence)) score -= 4.0;
      if (phrase.length > 5 && sentence.toLowerCase().includes(phrase)) score += 2.2;
      if (candidate.fromIndex && terms.length === 1 && candidateIndex === 0 && intent !== "howto" && /^(?:An?|The)\s+[A-Za-z]/.test(sentence) && /\b(?:is|are|which|that|used to|provides?|allows?|lets?|enables?)\b/i.test(sentence)) score += 7.5;
      if (candidate.fromIndex && terms.length && terms.every((term) => hasTerm(`${candidate.title} ${candidate.siteName ?? ""}`, term))) score += 2.4;
      if (candidate.fromIndex && terms.length && terms.every((term) => hasTerm(`${candidate.title} ${candidate.text ?? ""}`, term))) score += 1.8;
      const hostQuality = trustBoost(host);
      if (hostQuality < 0) score -= 2.8;
      else if (authoritative && !candidate.fromIndex) score += 2.6;
      if (/^list of\b/i.test(candidate.title)) score -= 2.5;
      if (sentence.endsWith("?")) score -= 6.0;
      if (sentence.length > 380) score -= 0.5;
      if (sentence.length > 260) score -= 1.0;
      if (candidate.fromIndex) score += 0.4;
      evidence.push({
        sentence,
        candidate,
        score,
        order: order++,
        sourceKey: candidateKey(candidate),
        matchedInSentence: sentenceMatched,
      });
      seenSentences.add(key);
      localIndex += 1;
      addedForCandidate += 1;
      if (localIndex >= 70) break;
    }
    if (!addedForCandidate && terms.length && countMatches(candidate.title, terms) >= required && candidate.title.length >= 20) {
      const key = candidate.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 110);
      if (!seenSentences.has(key)) {
        seenSentences.add(key);
        evidence.push({
          sentence: cleanText(candidate.title),
          candidate,
          score: countMatches(candidate.title, terms) * 3.1 + intentCueScore(candidate.title, intent) - 1.2,
          order: order++,
          sourceKey: candidateKey(candidate),
          matchedInSentence: countMatches(candidate.title, terms),
          fromTitle: true,
        });
      }
    }
  });
  // Deep search reads several sources: a sentence that another source says almost the same
  // thing about is stronger than a lone claim, so corroborated facts win the lead.
  const topEvidence = evidence.slice().sort((left, right) => right.score - left.score || left.order - right.order).slice(0, 48);
  for (const entry of topEvidence) {
    if (entry.fromTitle) continue;
    const supported = topEvidence.some((other) => other !== entry && !other.fromTitle
      && other.sourceKey !== entry.sourceKey && overlapRatio(entry.sentence, other.sentence) >= 0.42);
    if (supported) entry.score += 0.9;
  }
  evidence.sort((left, right) => right.score - left.score || left.order - right.order);
  return evidence;
}

async function readLivePage(
  candidate: Candidate,
  terms: string[],
  fetchImpl: typeof fetch,
  remaining: () => number,
  signal?: AbortSignal,
  lookup?: HostLookup,
): Promise<PageRead | null> {
  if (!candidate.url || !isSafeHttpUrl(candidate.url)) return null;
  const host = hostOf(candidate.url);
  if (host.endsWith("youtube.com") || host.endsWith("youtu.be") || /\.(?:pdf|zip|png|jpe?g|gif|mp4|mp3)(?:$|\?)/i.test(candidate.url)) return null;
  if (host === "devforum.roblox.com") {
    const id = candidate.url.match(/\/t\/(?:[^/]+\/)?(\d+)/)?.[1];
    if (!id) return null;
    try {
      const res = await fetchPage(`https://devforum.roblox.com/t/${id}.json`, {
        fetchImpl,
        timeoutMs: Math.max(120, remaining()),
        signal,
        accept: "application/json",
        validateUrl: false,
        maxBytes: 700_000,
      });
      if (!res || res.status !== 200) return null;
      const data = JSON.parse(res.text) as {
        title?: string;
        created_at?: string;
        post_stream?: { posts?: Array<{ cooked?: string }> };
      };
      const cooked = (data.post_stream?.posts ?? []).slice(0, 4).map((post) => (post.cooked ?? "").replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, " ")).join(" ");
      const text = cleanText(cooked).slice(0, 4200);
      if (text.length < 100) return null;
      if (terms.length && countMatches(`${data.title ?? ""} ${text}`, terms) === 0) return null;
      const title = cleanText(data.title ?? candidate.title) || candidate.title;
      return {
        title,
        siteName: "Roblox DevForum",
        summary: snippetAround(text, terms, 260),
        publishedAt: data.created_at ?? "",
        text,
        finalUrl: candidate.url,
        textForCache: text,
      };
    } catch {
      return null;
    }
  }
  const isDocs = host === "create.roblox.com" && candidate.url.includes("/docs");
  if (isDocs) {
    const markdownUrl = /\.md(?:$|\?)/i.test(candidate.url) ? candidate.url : `${candidate.url.replace(/\/+$/, "").replace(/[?#].*$/, "")}.md`;
    const md = await fetchPage(markdownUrl, {
      fetchImpl,
      timeoutMs: Math.max(120, remaining()),
      signal,
      accept: "text/markdown, text/plain, text/html, */*",
      maxBytes: 500_000,
      lookup,
    });
    if (md && md.status === 200 && md.text.length > 100 && !/^\s*<!doctype html/i.test(md.text)) {
      const page = markdownToPage(md.text, md.url);
      if (page.text.length >= 120) {
        return {
          title: candidate.title || page.title,
          siteName: "Roblox Creator Docs",
          summary: page.description || snippetAround(page.text, terms, 260),
          publishedAt: page.publishedAt,
          text: page.text,
          finalUrl: candidate.url,
          textForCache: page.text,
        };
      }
    }
  }
  const res = await fetchPage(candidate.url, {
    fetchImpl,
    timeoutMs: Math.max(120, remaining()),
    signal,
    accept: "text/html, application/xhtml+xml, text/plain;q=0.9, text/markdown;q=0.8",
    maxBytes: 450_000,
    lookup,
  });
  if (!res || res.status !== 200) return null;
  const type = res.contentType.toLowerCase();
  if (type && !/html|xhtml|text\/plain|text\/markdown/i.test(type)) return null;
  let title = candidate.title;
  let siteName = candidate.siteName || host;
  let summary = "";
  let publishedAt = candidate.publishedAt ?? "";
  let text = "";
  if (/html|xhtml/i.test(type) || /<html|<body|<article/i.test(res.text.slice(0, 1500))) {
    const page = extractHtmlPage(res.text, res.url);
    title = page.title && !/^(?:just a moment|access denied|attention required|404)/i.test(page.title) ? page.title : candidate.title;
    siteName = page.siteName || siteName;
    summary = page.description;
    publishedAt = page.publishedAt || publishedAt;
    text = page.text;
  } else {
    text = cleanText(res.text).slice(0, 6000);
  }
  if (text.length < 160) return null;
  if (terms.length && countMatches(`${title} ${text}`, terms) === 0) return null;
  return {
    title,
    siteName,
    summary: summary || snippetAround(text, terms, 260),
    publishedAt,
    text,
    finalUrl: res.url,
    textForCache: text,
  };
}

function emptySummary(query: string): WebSearchSummary {
  return { query, summary: "", bullets: [], results: [], source: "None", used: [], intent: "fact", pagesRead: 0, citations: [], deepQueries: [] };
}

/** Run a StudioForge Search lookup. Never throws: failures come back as an empty or partial result. */
export async function searchWeb(query: string, dependencies: WebSearchDependencies = {}): Promise<WebSearchSummary> {
  const clean = webSearchQuery(query) || (query ?? "").trim().slice(0, 180);
  if (!clean) return emptySummary("");
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const timeoutMs = Math.max(500, dependencies.timeoutMs ?? 10_000);
  const now = dependencies.now ?? Date.now;
  const started = now();
  const deadline = started + timeoutMs;
  const remaining = (): number => Math.max(200, deadline - now());
  const discoveryDeadline = started + Math.min(Math.max(300, timeoutMs * 0.45), 5_000);
  const discoveryRemaining = (): number => Math.max(200, Math.min(discoveryDeadline, deadline) - now());
  // Deep search gets its own later deadline so follow-up queries never eat the page-reading time.
  const deepDeadline = started + Math.min(Math.max(450, timeoutMs * 0.66), 7_200);
  const deepRemaining = (): number => Math.max(200, Math.min(deepDeadline, deadline) - now());
  const signal = dependencies.signal;
  const terms = searchTerms(clean);
  const intent = classifyIntent(`${query ?? ""} ${clean}`);
  // The bundled index holds Roblox Creator Docs and the Lua manual only. A general question
  // that happens to share one word with a class name ("how fast is light") must use the web,
  // not a Roblox Light page, so the index is used only for Roblox and Lua asks.
  const wantsIndex = Boolean(CODE_CONTEXT.test(clean) || /\b(?:roblox|luau|lua|studio|creator\s+docs?|api\s+reference|class|datatype|enum|service|instance)\b/i.test(clean));
  const progress = (stage: WebSearchProgress["stage"], message: string): void => {
    try { dependencies.onProgress?.({ stage, message }); } catch { /* progress must not break search */ }
  };

  // Date and time asks are answered from the real PC clock, with no network call. An unknown
  // city (no zone in the table) falls through to the live web sources below.
  const clock = clockAnswer(query, now());
  if (clock) {
    const item: SearchResultItem = {
      title: clock.title,
      snippet: clock.summary,
      siteName: "StudioForge clock",
      provider: "Local clock",
      read: true,
    };
    progress("done", `StudioForge Search: answered "${clean}" from the PC clock.`);
    return {
      query: clean,
      summary: `${clock.summary} [1]`,
      bullets: [],
      results: [item],
      source: "Local clock",
      used: ["Local clock"],
      intent: "fact",
      pagesRead: 0,
      citations: [{ id: 1, title: clock.title, siteName: "StudioForge clock" }],
      deepQueries: [],
    };
  }
  progress("index", `StudioForge Search: checking its local index for "${clean}"…`);
  const index = indexFor(dependencies, now);
  // Cached web pages stay available for every query; bundled Roblox and Lua docs only when
  // the ask is about Roblox, Lua or Studio.
  const rawIndexHits = index.searchDetailed(clean, wantsIndex ? 6 : 24);
  const indexHits = wantsIndex ? rawIndexHits : rawIndexHits.filter((hit) => hit.result.cached).slice(0, 6);

  if (intent === "weather" && !weatherPlace(clean)) {
    return {
      query: clean,
      summary: "Tell me which city or place you want the weather for.",
      bullets: [],
      results: [],
      source: "None",
      used: [],
      intent,
      pagesRead: 0,
      citations: [],
      deepQueries: [],
    };
  }
  const place = intent === "weather" ? weatherPlace(clean) : "";
  const wantsDevForum = /\b(?:remote ?event|remotefunction|datastore|script|luau|module|gui|screen ?gui|humanoid|tween|raycast|instance|cframe|vector3|part|tool|kill ?brick|touch|debounce|fire ?server|invoke ?server|sandbox|collision|animation|for loop|while loop)\b/i.test(clean)
    || (/\broblox\b/i.test(clean) && /\b(?:how|why|error|bug|fix|not working|issue|problem)\b/i.test(clean));
  const wantsMdn = !/\broblox\b/i.test(clean) && /\b(?:javascript|js|html|css|web|dom|fetch|api|node(?:\.js)?|typescript|http|browser)\b/i.test(clean);

  progress("web", `StudioForge Search: checking live web sources for "${clean}"…`);
  const taskBudget = Math.max(50, discoveryRemaining());
  const withinDiscovery = <T>(promise: Promise<T>, fallback: T): Promise<T> => settleWithin(promise, fallback, taskBudget);
  const [weatherR, bingWebR, bingNewsR, googleNewsR, wikiR, instantR, htmlR, devforumR, mdnR] = await Promise.allSettled([
    withinDiscovery(
      place ? weatherSummary(place, fetchImpl, discoveryRemaining, signal) : Promise.resolve(null),
      null as { item: SearchResultItem; summary: string } | null,
    ),
    withinDiscovery(bingRss(clean, false, fetchImpl, Math.max(50, discoveryRemaining()), signal), [] as SearchResultItem[]),
    intent === "news"
      ? withinDiscovery(bingRss(clean, true, fetchImpl, Math.max(50, discoveryRemaining()), signal), [] as SearchResultItem[])
      : Promise.resolve([] as SearchResultItem[]),
    intent === "news"
      ? withinDiscovery(googleNewsRss(clean, fetchImpl, Math.max(50, discoveryRemaining()), signal), [] as SearchResultItem[])
      : Promise.resolve([] as SearchResultItem[]),
    withinDiscovery(wikipediaSummary(clean, terms, fetchImpl, Math.max(50, discoveryRemaining()), signal), null as { item: SearchResultItem; text: string } | null),
    withinDiscovery(duckduckgoInstant(clean, fetchImpl, Math.max(50, discoveryRemaining()), signal), null as SearchResultItem | null),
    withinDiscovery(duckduckgoHtml(clean, fetchImpl, Math.max(50, discoveryRemaining()), signal), [] as SearchResultItem[]),
    wantsDevForum
      ? withinDiscovery(devForumSearch(clean, terms, fetchImpl, Math.max(50, discoveryRemaining()), signal), [] as SearchResultItem[])
      : Promise.resolve([] as SearchResultItem[]),
    wantsMdn
      ? withinDiscovery(mdnSearch(clean, terms, fetchImpl, Math.max(50, discoveryRemaining()), signal), [] as SearchResultItem[])
      : Promise.resolve([] as SearchResultItem[]),
  ]);
  const take = <T>(result: PromiseSettledResult<T>, fallback: T): T => (result.status === "fulfilled" ? result.value : fallback);
  const weather = take(weatherR, null as { item: SearchResultItem; summary: string } | null);
  const bingWeb = take(bingWebR, [] as SearchResultItem[]);
  const bingNews = take(bingNewsR, [] as SearchResultItem[]);
  const googleNews = take(googleNewsR, [] as SearchResultItem[]);
  const wiki = take(wikiR, null as { item: SearchResultItem; text: string } | null);
  const instant = take(instantR, null as SearchResultItem | null);
  const html = take(htmlR, [] as SearchResultItem[]);
  const devforum = take(devforumR, [] as SearchResultItem[]);
  const mdn = take(mdnR, [] as SearchResultItem[]);

  // Weather: a direct Open-Meteo reading leads, with no unrelated pages mixed in.
  if (weather) {
    const weatherItem: Candidate = {
      ...weather.item,
      title: cleanText(weather.item.title),
      snippet: cleanText(weather.summary),
      siteName: weather.item.siteName || "Open-Meteo",
      provider: "Open-Meteo",
      score: 100,
    };
    progress("done", `StudioForge Search: weather ready for ${clean}.`);
    return {
      query: clean,
      summary: `${weather.summary} [1]`,
      bullets: [],
      results: [{
        title: weatherItem.title,
        snippet: shortExtract(weather.summary, 520),
        ...(weatherItem.url ? { url: weatherItem.url } : {}),
        siteName: "Open-Meteo",
        provider: "Open-Meteo",
        read: true,
      }],
      source: "Open-Meteo",
      used: ["Open-Meteo"],
      intent,
      pagesRead: 0,
      citations: [{ id: 1, title: weatherItem.title, ...(weatherItem.url ? { url: weatherItem.url } : {}), siteName: "Open-Meteo" }],
      deepQueries: [],
    };
  }

  // Deep search: ask follow-up queries with the question filler removed and the answer word
  // added, then merge what they find with the first pass. It runs only while its own deadline
  // has time left, so a slow first pass never delays the reply.
  const plannedDeepQueries = deepSearchQueries(clean, intent, terms);
  const deepQueries: string[] = [];
  const deepBingWeb: SearchResultItem[] = [];
  const deepBingNews: SearchResultItem[] = [];
  const deepGoogleNews: SearchResultItem[] = [];
  const deepHtml: SearchResultItem[] = [];
  let deepWiki: { item: SearchResultItem; text: string } | null = null;
  const deepDeadlineAt = Math.min(deepDeadline, deadline);
  if (plannedDeepQueries.length && now() < deepDeadlineAt - 250) {
    deepQueries.push(...plannedDeepQueries);
    const timeout = (): number => Math.max(50, deepRemaining());
    const withinDeep = <T>(promise: Promise<T>, fallback: T): Promise<T> => settleWithin(promise, fallback, Math.max(50, deepRemaining()));
    const wantsDeepWiki = !wiki && intent !== "news";
    const wikiNull = null as { item: SearchResultItem; text: string } | null;
    const rounds = await Promise.allSettled(plannedDeepQueries.map(async (variant) => {
      const webPromise = withinDeep(bingRss(variant, false, fetchImpl, timeout(), signal), [] as SearchResultItem[]);
      const newsPromise = intent === "news"
        ? withinDeep(bingRss(variant, true, fetchImpl, timeout(), signal), [] as SearchResultItem[])
        : Promise.resolve([] as SearchResultItem[]);
      const googlePromise = intent === "news"
        ? withinDeep(googleNewsRss(variant, fetchImpl, timeout(), signal), [] as SearchResultItem[])
        : Promise.resolve([] as SearchResultItem[]);
      const htmlPromise = withinDeep(duckduckgoHtml(variant, fetchImpl, timeout(), signal), [] as SearchResultItem[]);
      const wikiPromise = wantsDeepWiki
        ? withinDeep(wikipediaSummary(variant, terms, fetchImpl, timeout(), signal), wikiNull)
        : Promise.resolve(wikiNull);
      const [webR, newsR, googleR, htmlR, wikiR] = await Promise.allSettled([
        webPromise, newsPromise, googlePromise, htmlPromise, wikiPromise,
      ]);
      return {
        web: take(webR, [] as SearchResultItem[]),
        news: take(newsR, [] as SearchResultItem[]),
        googleNews: take(googleR, [] as SearchResultItem[]),
        html: take(htmlR, [] as SearchResultItem[]),
        wiki: take(wikiR, wikiNull),
      };
    }));
    for (const round of rounds) {
      if (round.status !== "fulfilled") continue;
      deepBingWeb.push(...round.value.web);
      deepBingNews.push(...round.value.news);
      deepGoogleNews.push(...round.value.googleNews);
      deepHtml.push(...round.value.html);
      if (!deepWiki && round.value.wiki) deepWiki = round.value.wiki;
    }
  }
  const wikiFound = wiki ?? deepWiki;
  const newsItems = [...bingNews, ...deepBingNews, ...googleNews, ...deepGoogleNews];
  const hasFreshNews = intent === "news" && newsItems.length > 0;
  // The local index follows the same sharper wording, so a cached page or a Roblox doc that
  // matches the follow-up query joins the first-pass hits.
  const deepIndexHits = deepQueries.length
    ? deepQueries.flatMap((variant) => index.searchDetailed(variant, wantsIndex ? 4 : 12)
      .filter((hit) => wantsIndex || hit.result.cached)
      .slice(0, 4))
    : [];
  const rawCandidates: Candidate[] = [];
  const addRaw = (item: SearchResultItem | null | undefined, extra: Partial<Candidate> = {}): void => {
    if (!item || !item.title.trim()) return;
    rawCandidates.push({
      ...item,
      title: cleanText(item.title),
      snippet: cleanText(item.snippet ?? ""),
      siteName: item.siteName || hostOf(item.url) || item.provider || "Web",
      ...extra,
      score: extra.score ?? 0,
    });
  };

  if (!hasFreshNews) {
    for (const hit of [...indexHits, ...deepIndexHits]) addRaw(hit.result, { text: hit.doc.text, score: 0 });
    if (wikiFound) addRaw(wikiFound.item, { text: wikiFound.text });
    if (instant) addRaw(instant);
    for (const item of html) addRaw(item);
    for (const item of deepHtml) addRaw(item);
    for (const item of devforum) addRaw(item);
    for (const item of mdn) addRaw(item);
    for (const item of [...bingWeb, ...deepBingWeb]) addRaw(item, { fromNewsFeed: false });
    if (intent === "news") {
      for (const item of newsItems) addRaw(item, { fromNewsFeed: true });
    }
  } else {
    for (const item of newsItems) addRaw(item, { fromNewsFeed: true });
  }

  const scored: Candidate[] = [];
  for (const raw of rawCandidates) {
    const score = scoreCandidate(raw, terms, intent, now());
    if (score === null) continue;
    scored.push({ ...raw, score });
  }
  scored.sort((left, right) => right.score - left.score);

  const merged = new Map<string, Candidate>();
  for (const candidate of scored) {
    const key = candidateKey(candidate);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, candidate);
      continue;
    }
    const winner = existing.text && !candidate.text ? existing : candidate.text && !existing.text ? candidate : candidate.score > existing.score ? candidate : existing;
    const mergedCandidate: Candidate = {
      ...winner,
      score: Math.max(existing.score, candidate.score),
      snippet: existing.snippet.length >= candidate.snippet.length ? existing.snippet : candidate.snippet,
      text: existing.text ?? candidate.text,
      fromIndex: existing.fromIndex || candidate.fromIndex,
      read: existing.read || candidate.read,
      siteName: existing.siteName || candidate.siteName,
    };
    merged.set(key, mergedCandidate);
  }
  let ranked = [...merged.values()].sort((left, right) => right.score - left.score).slice(0, 10);

  // News: keep the answer to fresh headlines; read full pages only for other intents.
  if (intent !== "news" && now() < deadline - 400) {
    const readable = ranked
      .filter((candidate) => candidate.url && !candidate.fromIndex && !candidate.read && candidate.provider !== "Wikipedia" && candidate.provider !== "Open-Meteo" && isSafeHttpUrl(candidate.url))
      .slice(0, 4);
    if (readable.length) {
      progress("reading", `StudioForge Search: reading ${readable.length} page${readable.length === 1 ? "" : "s"} for "${clean}"…`);
      const readBudget = Math.max(50, Math.min(remaining(), 4_400));
      const reads = await Promise.allSettled(
        readable.map((candidate) => settleWithin(
          readLivePage(candidate, terms, fetchImpl, () => Math.min(remaining(), 4_400), signal, dependencies.lookupHost),
          null,
          readBudget,
        )),
      );
      reads.forEach((result, readIndex) => {
        if (result.status !== "fulfilled" || !result.value) return;
        const page = result.value;
        const candidate = readable[readIndex];
        candidate.text = page.text;
        candidate.read = true;
        if (page.title && page.title.length > 4) candidate.title = page.title.slice(0, 180);
        candidate.siteName = candidate.siteName || page.siteName;
        if (!candidate.snippet || candidate.snippet.length < 80) candidate.snippet = page.summary.slice(0, 420);
        if (page.publishedAt) candidate.publishedAt = candidate.publishedAt || page.publishedAt;
        index.addPage({
          title: candidate.title,
          url: candidate.url ?? page.finalUrl,
          source: candidate.siteName || page.siteName || hostOf(candidate.url) || "Web page",
          summary: page.summary,
          text: page.textForCache.slice(0, 4200),
        });
      });
    }
  }
  ranked = ranked.slice().sort((left, right) => right.score - left.score);
  const pagesRead = ranked.filter((candidate) => candidate.provider === "Wikipedia" && candidate.read).length + ranked.filter((candidate) => candidate.read && !candidate.fromIndex && candidate.provider !== "Wikipedia" && candidate.provider !== "Open-Meteo").length;

  const evidence = buildEvidence(ranked, terms, intent, clean);
  const lead = evidence[0] ?? null;
  const cited: Candidate[] = [];
  const citationIds = new Map<string, number>();
  const cite = (candidate: Candidate): number => {
    const key = candidateKey(candidate);
    const existing = citationIds.get(key);
    if (existing) return existing;
    cited.push(candidate);
    citationIds.set(key, cited.length);
    return cited.length;
  };

  let summary = "";
  let bullets: string[] = [];
  if (lead) {
    // News cites in display order inside the digest below; its lead sentence is cited only when
    // the digest is empty and that sentence itself is shown.
    if (intent === "news") {
      summary = trimSentence(lead.sentence, 420);
    } else {
      const leadId = cite(lead.candidate);
      summary = `${trimSentence(lead.sentence, 420)} [${leadId}]`;
    }
  } else if (ranked.length && intent !== "news") {
    // No sentence passed every quality rule, so the best page still gets one plain summary
    // line instead of a bare list of links.
    const top = ranked[0];
    const text = trimSentence(top.snippet || top.title, 320).replace(/[.…\s]+$/, "");
    if (text.length >= 20) summary = `${text}. [${cite(top)}]`;
  }

  if (intent === "news") {
    // A news answer is a short digest: each top story gets its headline, source, date and one
    // plain sentence, including the lead story, so no headline is lost behind the summary.
    const seenBullet = new Set<string>();
    const seenHeadlines: string[] = [];
    for (const candidate of ranked) {
      const key = candidateKey(candidate);
      if (seenBullet.has(key) || candidate.provider === "Open-Meteo") continue;
      const headline = trimSentence(candidate.title, 170);
      // The same story often arrives from two feeds under different links; keep one copy.
      if (seenHeadlines.some((already) => overlapRatio(headline, already) > 0.55)) continue;
      seenBullet.add(key);
      seenHeadlines.push(headline);
      const id = cite(candidate);
      const date = shortDate(candidate.publishedAt);
      const sourceLabel = candidate.siteName || hostOf(candidate.url) || "Web";
      const rawDetail = trimSentence(candidate.snippet ?? "", 180);
      const detail = rawDetail && !rawDetail.endsWith("…") && overlapRatio(rawDetail, headline) <= 0.6 ? `: ${rawDetail}` : "";
      bullets.push(`${headline} — ${sourceLabel}${date ? `, ${date}` : ""}${detail} [${id}]`);
      if (bullets.length >= 3) break;
    }
    if (!bullets.length && lead) {
      const leadId = cite(lead.candidate);
      summary = `${summary} [${leadId}]`;
    }
  } else if (lead) {
    const chosen: Evidence[] = [];
    const leadHost = hostOf(lead.candidate.url);
    const leadAuthoritative = Boolean(lead.candidate.fromIndex) || AUTHORITATIVE_HOST.test(leadHost);
    const bulletRequired = terms.length <= 2 ? Math.max(1, terms.length) : Math.max(2, Math.ceil(terms.length * 0.6));
    const maxBullets = intent === "definition" ? 1 : 2;
    for (const allowLowQuality of [false, true]) {
      if (allowLowQuality && chosen.length > 0) break;
      for (const entry of evidence.slice(1)) {
        if (entry.fromTitle || entry.sentence.endsWith("?")) continue;
        // A supporting point must still measure the same thing the question asks about, so a
        // side fact (a population growing, a nearby sea) never joins a numeric answer.
        if (intent === "number" && measureCueScore(entry.sentence, clean) <= 0) continue;
        if ((intent === "definition" || intent === "person" || intent === "date") && intentCueScore(entry.sentence, intent) <= 0) continue;
        if (entry.matchedInSentence < bulletRequired) continue;
        if (entry.score < 4.2) continue;
        if (overlapRatio(entry.sentence, lead.sentence) > 0.62) continue;
        if (restatesLead(entry.sentence, lead.sentence)) continue;
        // A second source that repeats the same measurement in other units (meters, then feet)
        // adds no new fact, so the summary says it once.
        if (repeatsMeasure(entry.sentence, lead.sentence)) continue;
        if (chosen.some((already) => repeatsMeasure(entry.sentence, already.sentence))) continue;
        const lowQuality = trustBoost(hostOf(entry.candidate.url)) < 0;
        if (!allowLowQuality && lowQuality) continue;
        const sameCandidate = entry.sourceKey === lead.sourceKey;
        const sameCandidateAllowed = Boolean(lead.candidate.fromIndex) || lead.candidate.provider === "MDN";
        if (sameCandidate && (!sameCandidateAllowed || chosen.length > 0 || entry.score < (leadAuthoritative ? 4.2 : lead.score * 0.78))) continue;
        if (!sameCandidate && chosen.some((already) => already.sourceKey === entry.sourceKey)) continue;
        if (chosen.includes(entry)) continue;
        chosen.push(entry);
        if (chosen.length >= maxBullets) break;
      }
    }
    bullets = chosen.map((entry) => `${trimSentence(entry.sentence, 320)} [${cite(entry.candidate)}]`);
  }

  const finalCandidates: Candidate[] = [...cited];
  const maxExtraSources = cited.length >= 2 ? 1 : 2;
  for (const candidate of ranked) {
    if (finalCandidates.length >= cited.length + maxExtraSources) break;
    if (!finalCandidates.some((existing) => candidateKey(existing) === candidateKey(candidate))) finalCandidates.push(candidate);
  }
  const citations = cited.map((candidate, index) => ({
    id: index + 1,
    title: candidate.title,
    ...(candidate.url ? { url: candidate.url } : {}),
    ...(candidate.siteName ? { siteName: candidate.siteName } : {}),
  }));
  const results: WebResult[] = finalCandidates.map((candidate) => ({
    title: cleanText(candidate.title),
    snippet: cleanText(candidate.snippet ?? "").slice(0, 520),
    ...(candidate.url ? { url: candidate.url } : {}),
    ...(candidate.siteName ? { siteName: candidate.siteName } : {}),
    ...(candidate.publishedAt ? { publishedAt: candidate.publishedAt } : {}),
    ...(candidate.provider ? { provider: candidate.provider } : {}),
    ...(candidate.fromIndex ? { fromIndex: true } : {}),
    ...(candidate.cached ? { cached: true } : {}),
    ...(candidate.read ? { read: true } : {}),
  }));
  const usedSet = new Set(finalCandidates.map((candidate) => candidate.provider ?? ""));
  const used = USED_ORDER.filter((label) => usedSet.has(label));
  const source: WebSearchSource = used.length > 1
    ? "Mixed"
    : ((used[0] as WebSearchSource | undefined) ?? "None");
  progress("done", `StudioForge Search: found ${results.length} source${results.length === 1 ? "" : "s"} and summarized ${pagesRead} read page${pagesRead === 1 ? "" : "s"} for "${clean}".`);
  return { query: clean, summary, bullets, results, source, used, intent, pagesRead, citations, deepQueries };
}

/**
 * Turn a StudioForge Search lookup into a short, natural answer. The reply is a summary, not a
 * list of results: one paragraph (or a short news digest for news asks) where each `[1]`-style
 * citation is a clickable link to the page that supports that sentence.
 */
export function formatWebAnswer(search: WebSearchSummary): string {
  const query = search.query || "your question";
  if (!search.results.length && !search.summary) {
    return `StudioForge Search could not find a clear web result for "${query}" just now. Check your internet connection and try again, or make the search phrase shorter.`;
  }
  const links = new Map<number, string>();
  for (const source of search.citations ?? []) {
    if (Number.isFinite(source.id) && source.url && /^https?:\/\//i.test(source.url)) links.set(source.id, source.url);
  }
  // [2] becomes [[2]](url); a citation with no page (the PC clock) stays plain text.
  const cited = (text: string): string => text
    .replace(/\s*\[(\d+)\]/g, (match, id: string) => {
      const url = links.get(Number(id));
      return url ? ` [[${id}]](${url})` : match;
    })
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
  const points = (search.bullets ?? []).map((bullet) => bullet.trim().replace(/^[-*]\s+/, "")).filter(Boolean);
  const summary = cited(search.summary ?? "");
  if (search.intent === "news" && points.length) {
    return points.map((point) => `- ${cited(point)}`).join("\n").trim();
  }
  // Fold the lead and its key points into one paragraph, so the reply reads as an answer and
  // not as a report of search results.
  const paragraph = [summary, ...points.map(cited)].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  if (paragraph) return paragraph;
  // A result without a usable sentence still gets a plain answer, never a bare link list.
  const top = search.results[0];
  const fallback = cleanText(top.title).replace(/[.…\s]+$/, "");
  const url = top.url && /^https?:\/\//i.test(top.url) ? top.url : "";
  return `${fallback}. ${url ? `[[1]](${url})` : "[1]"}`;
}
