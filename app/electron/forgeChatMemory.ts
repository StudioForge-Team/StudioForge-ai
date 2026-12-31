/**
 * Forge V1.0 chat memory.
 *
 * Finishes the "learn from chat" loop: every finished chat turn can add short facts to a small
 * local memory file (a name, a preference, a project detail, a word the user taught). The facts
 * are injected into Forge V1.0's prompt as "## Forge V1.0 chat memory", so later chats can recall
 * them, and the local reasoner answers name and "about me" questions from the same block.
 * The file stays on this PC; text is redacted with the same helper as chat lessons.
 */
import fs from "node:fs";
import path from "node:path";
import { forgeDir } from "./storagePaths";
import { redactForgeChatText } from "./forgeChatCorpus";

export type ForgeChatMemoryFact = {
  text: string;
  at: number;
};

const MAX_MEMORY_FACTS = 500;
const MAX_FACT_CHARS = 240;
const WORD_FACT_RE = /^the word "[^"]+" means:/i;

const WORD_SKIP = new Set(
  "a an the it its it's this that these those they them their he him his she her hers we us our you your i me my mine thing things stuff one ones someone somebody something anyone anybody anything everyone everybody everything nothing nobody here there now then today tomorrow yesterday what which who whom whose when where why how and or of to in on at for with from by as if so not no yes ok okay is are was were be been am do does did have has had will would can could should may might must".split(" "),
);

const MEMORY_STOP = new Set(
  "the and that this with about remember forget your you are was were have has had for from not but all any can could would should what when where who why how its it's his her their our out off too very just some them they then than into over also been being does did done".split(" "),
);

function memoryDir(): string {
  return path.join(forgeDir(), "chat-training");
}

function memoryPath(): string {
  return path.join(memoryDir(), "memory.json");
}

/** A clean, one-line fact sentence, or "" when the value is not a usable fact. */
export function cleanForgeChatMemoryFact(value: unknown): string {
  if (typeof value !== "string") return "";
  let text = redactForgeChatText(value).replace(/\s+/g, " ").trim();
  text = text.replace(/^[-*\u2022]\s*/, "").replace(/^["'`]+|["'`]+$/g, "").trim();
  if (text.length < 4 || text.length > MAX_FACT_CHARS) return "";
  if (/```/.test(text)) return "";
  if (/\[redacted/i.test(text)) return "";
  if (/^(?:none|n\/a|nothing|unknown|no facts?)\b/i.test(text)) return "";
  if (/\?\s*$/.test(text) && !/^the word\b/i.test(text)) return "";
  if (!/[a-z]{2}/i.test(text)) return "";
  text = text[0].toUpperCase() + text.slice(1);
  if (!/[.!?]$/.test(text)) text += ".";
  return text;
}

/** The slot a fact fills: a new name replaces the old name, a new game name replaces the old one. */
function factKey(text: string): string {
  const low = text.toLowerCase();
  const wordFact = low.match(/^the word "([^"]+)" means:/);
  if (wordFact) return `word:${wordFact[1].trim()}`;
  if (/^your name is\b/.test(low)) return "name";
  const called = low.match(/^your ([a-z][a-z ]{0,24}?) is (?:called|named)\b/);
  if (called) return `called:${called[1].trim()}`;
  const favorite = low.match(/^your favou?rite ([a-z][a-z ]{0,30}?) is\b/);
  if (favorite) return `favorite:${favorite[1].trim()}`;
  return low.replace(/[.!?]+$/, "");
}

/** Convert a user's first-person statement into a second-person fact about the user. */
export function forgeChatSecondPerson(value: string): string {
  let text = (value ?? "").trim().replace(/^["'`]+|["'`]+$/g, "");
  text = text
    .replace(/\bi['\u2019]m\b/gi, "you are")
    .replace(/\bi\s+am\b/gi, "you are")
    .replace(/\bi['\u2019]ve\b/gi, "you have")
    .replace(/\bi['\u2019]ll\b/gi, "you will")
    .replace(/\bi['\u2019]d\b/gi, "you would")
    .replace(/\bthe user['\u2019]s\b/gi, "your")
    .replace(/\bthe user\s+is\b/gi, "you are")
    .replace(/\bthe user\b/gi, "you")
    .replace(/\bwe['\u2019]re\b/gi, "you are")
    .replace(/\bwe\b/gi, "you")
    .replace(/\bour\b/gi, "your")
    .replace(/\bus\b/gi, "you")
    .replace(/\bmy\b/gi, "your")
    .replace(/\bmine\b/gi, "yours")
    .replace(/\bme\b/gi, "you")
    .replace(/\bi\b/g, "you");
  text = text.replace(/\s+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

export function readForgeChatMemory(): ForgeChatMemoryFact[] {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(fs.readFileSync(memoryPath(), "utf8")) as unknown;
  } catch {
    return [];
  }
  const raw = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { facts?: unknown }).facts)
      ? (parsed as { facts: unknown[] }).facts
      : [];
  const facts: ForgeChatMemoryFact[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const item = row as { text?: unknown; at?: unknown };
    const text = cleanForgeChatMemoryFact(item.text);
    if (!text) continue;
    const key = factKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({ text, at: typeof item.at === "number" && Number.isFinite(item.at) ? item.at : 0 });
  }
  return facts.slice(-MAX_MEMORY_FACTS);
}

function writeForgeChatMemory(facts: ForgeChatMemoryFact[]): void {
  try {
    fs.mkdirSync(memoryDir(), { recursive: true });
    const file = memoryPath();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ facts: facts.slice(-MAX_MEMORY_FACTS) }));
    fs.renameSync(tmp, file);
  } catch {
    // A read-only folder must not break the chat reply; the fact is kept for this session only.
  }
}

/** Save facts in local chat memory. A fact that fills the same slot replaces the older one. */
export function rememberForgeChatFacts(values: readonly string[]): number {
  const incoming: string[] = [];
  for (const value of values ?? []) {
    const text = cleanForgeChatMemoryFact(value);
    if (text) incoming.push(text);
  }
  if (!incoming.length) return 0;
  const facts = readForgeChatMemory();
  let added = 0;
  for (const text of incoming) {
    const key = factKey(text);
    const existing = facts.findIndex((fact) => factKey(fact.text) === key);
    if (existing >= 0) {
      if (facts[existing].text === text) continue;
      facts.splice(existing, 1);
    }
    facts.push({ text, at: Date.now() });
    added += 1;
  }
  if (added > 0) writeForgeChatMemory(facts);
  return added;
}

function memoryTokens(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[a-z0-9']{3,}/g) ?? [])]
    .filter((word) => !MEMORY_STOP.has(word));
}

/** Remove saved facts that match a forget request. Returns how many facts were removed. */
export function forgetForgeChatFacts(query: string): number {
  const clean = redactForgeChatText(query ?? "").replace(/\s+/g, " ").trim().replace(/[.?!]+$/, "");
  if (!clean) return 0;
  const facts = readForgeChatMemory();
  if (!facts.length) return 0;
  const low = clean.toLowerCase();
  const tokens = memoryTokens(clean);
  const keep = facts.filter((fact) => {
    const text = fact.text.toLowerCase();
    if (text.replace(/[.?!]+$/, "").includes(low)) return false;
    if (tokens.length) {
      const factTokens = new Set(memoryTokens(fact.text));
      if (tokens.every((token) => factTokens.has(token))) return false;
    }
    return true;
  });
  if (keep.length === facts.length) return 0;
  writeForgeChatMemory(keep);
  return facts.length - keep.length;
}

/** The prompt block Forge V1.0 sees: newest facts win when the budget is tight. */
export function forgeChatMemoryBlock(maxChars = 1_800): string {
  const facts = readForgeChatMemory();
  if (!facts.length) return "";
  const header = [
    "## Forge V1.0 chat memory",
    "Facts you learned from the user in earlier chats on this PC. Use them when they help. Never invent a fact that is not listed here.",
  ].join("\n");
  // Personal facts go first so a run of looked-up word meanings never pushes them out.
  const personal = facts.filter((fact) => !WORD_FACT_RE.test(fact.text));
  const words = facts.filter((fact) => WORD_FACT_RE.test(fact.text));
  let used = header.length;
  const take = (list: ForgeChatMemoryFact[]): string[] => {
    const picked: string[] = [];
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const line = `- ${list[index].text}`;
      if (used + line.length + 1 > maxChars) break;
      picked.unshift(line);
      used += line.length + 1;
    }
    return picked;
  };
  const lines = [...take(personal), ...take(words)];
  return lines.length ? `${header}\n${lines.join("\n")}` : "";
}

function wordTeachFrom(text: string): { word: string; meaning: string } | null {
  const clean = text.replace(/^(?:no|nah|nope|actually|well|so|remember)[,\s]+/i, "").trim();
  const match = clean.match(/^["']?([a-z][a-z'-]{1,23})["']?\s+(?:means|stands\s+for|is\s+short\s+for|is\s+defined\s+as)\s+(.{2,200})$/i);
  if (!match) return null;
  const word = match[1].toLowerCase().replace(/^['-]+|['-]+$/g, "");
  const meaning = match[2].trim().replace(/[?!]+$/g, "").replace(/\.+$/g, "").trim();
  if (word.length < 2 || WORD_SKIP.has(word) || meaning.length < 2) return null;
  if (/^(?:what|who|which|how|why|when|where|if|does|do|did|is|are|can|could|would|should)\b/i.test(meaning)) return null;
  return { word, meaning };
}

type FactStatement =
  | { kind: "remember" | "name" | "named" | "favorite" | "preference"; fact: string; value: string }
  | { kind: "word"; fact: string; word: string; meaning: string };

function statementFrom(text: string): FactStatement | null {
  const raw = (text ?? "").replace(/\s+/g, " ").trim();
  if (!raw || raw.length > 400) return null;
  const plain = raw.replace(/[.!?]+$/g, "").trim();
  if (!plain) return null;

  // "remember that ...", "note that ...", "don't forget ..."
  const remember = plain.match(/^(?:please\s+)?(?:remember|note|keep\s+in\s+mind|don'?t\s+forget)(?:\s+(?:that|this|it))?[:\s,-]+(.+)$/i);
  if (remember && !/^(?:what|when|where|who|which|how|why|if)\b/i.test(remember[1].trim())) {
    const payload = remember[1].trim();
    const taught = wordTeachFrom(payload);
    if (taught) {
      return { kind: "word", fact: `The word "${taught.word}" means: ${taught.meaning}`, word: taught.word, meaning: taught.meaning };
    }
    const fact = cleanForgeChatMemoryFact(forgeChatSecondPerson(payload));
    if (!fact) return null;
    return { kind: "remember", fact, value: fact.replace(/\.$/, "") };
  }

  // "zzzqx means hello" / "no, sus means awesome"
  const taught = wordTeachFrom(plain);
  if (taught) {
    return { kind: "word", fact: `The word "${taught.word}" means: ${taught.meaning}`, word: taught.word, meaning: taught.meaning };
  }

  // "my name is Alex", "call me Sam"
  const name = plain.match(
    /^(?:(?:hi|hey|hello|ok|okay|so)[,!.\s]+)?(?:my\s+name(?:'s|\s+is)|i(?:'m|\s+am)\s+called|call\s+me|you\s+can\s+call\s+me)\s+([A-Za-z][A-Za-z0-9 .'-]{0,39})$/i,
  );
  if (name) {
    const value = name[1].trim();
    const blocked = /^(?:a|an|the|not|just|so|very|too|really|back|later|maybe|what|who|how|why|when|where|if|please|thanks)\b/i.test(value);
    if (!blocked && !trailingRequest(value) && !/\b(?:thanks|thank you)\b/i.test(value) && value.split(/\s+/).length <= 4) {
      const fact = cleanForgeChatMemoryFact(`Your name is ${value}`);
      if (fact) return { kind: "name", fact, value };
    }
  }

  // "my game is called Blox Hunt"
  const named = plain.match(/^(?:(?:by\s+the\s+way|btw|also|so|ok|okay)[,\s]+)?(?:my|our)\s+([a-z][a-z ]{0,24}?)\s+is\s+(?:called|named)\s+(.{1,60})$/i);
  if (named) {
    const thing = named[1].trim();
    const value = named[2].trim();
    if (thing.toLowerCase() !== "name" && !/^(?:what|who|which|how|why|when|where|if)\b/i.test(value) && !trailingRequest(value)) {
      const fact = cleanForgeChatMemoryFact(`Your ${thing} is called ${value}`);
      if (fact) return { kind: "named", fact, value: `your ${thing} is called ${value}` };
    }
  }

  // "my favourite colour is blue"
  const favorite = plain.match(/^(?:(?:so|also|ok|okay)[,\s]+)?(?:my|our)\s+(favou?rite\s+[a-z][a-z ]{0,24}?)\s+is\s+(.{1,60})$/i);
  if (favorite) {
    const thing = favorite[1].trim();
    const value = favorite[2].trim();
    if (!/^(?:what|who|which|how|why|when|where|if)\b/i.test(value) && !trailingRequest(value)) {
      const fact = cleanForgeChatMemoryFact(`Your ${thing} is ${value}`);
      if (fact) return { kind: "favorite", fact, value: `your ${thing} is ${value}` };
    }
  }

  // "I like pizza", "I prefer tabs", "I don't like tabs"
  const negative = plain.match(/^i\s+(?:do\s+not|don'?t)\s+(like|enjoy)\s+(.{2,80})$/i);
  if (negative) {
    const value = negative[2].trim();
    if (acceptablePreference(value)) {
      const fact = cleanForgeChatMemoryFact(`You do not ${negative[1].toLowerCase()} ${value}`);
      if (fact) return { kind: "preference", fact, value: fact.replace(/\.$/, "") };
    }
  }
  const positive = plain.match(/^i\s+(?:(?:really|kind\s+of|kinda)\s+)?(like|love|prefer|enjoy|hate|dislike)\s+(.{2,80})$/i);
  if (positive) {
    const value = positive[2].trim();
    if (acceptablePreference(value)) {
      const fact = cleanForgeChatMemoryFact(`You ${positive[1].toLowerCase()} ${value}`);
      if (fact) return { kind: "preference", fact, value: fact.replace(/\.$/, "") };
    }
  }
  return null;
}

/** A value that runs into a request ("Blox Hunt, can you help me add coins") is not a plain fact. */
function trailingRequest(value: string): boolean {
  return /[,;?]|\b(?:please|help|can\s+you|could\s+you|can\s+we|could\s+we|i\s+need|i\s+want|how\s+do\s+i)\b/i.test(value);
}

function acceptablePreference(value: string): boolean {
  if (!value || value.split(/\s+/).length > 8) return false;
  if (/\b(?:it|that|this|those|these|them|one|ones|how|when|if|what|you|your)\b/i.test(value)) return false;
  if (/^\W|\?/.test(value)) return false;
  return true;
}

/** Facts a finished chat message states about the user, e.g. a name, a preference or a word meaning. */
export function extractForgeChatMemory(user: string): string[] {
  const statement = statementFrom(user);
  return statement ? [statement.fact] : [];
}

/** Learn from a batch of finished chat turns. Each turn is checked once; failures never throw. */
export function learnForgeChatMemoryFromTurns(turns: Array<{ user: string; assistant?: string }>): number {
  const facts: string[] = [];
  for (const turn of turns ?? []) {
    if (!turn || typeof turn.user !== "string") continue;
    facts.push(...extractForgeChatMemory(turn.user));
  }
  return facts.length ? rememberForgeChatFacts(facts) : 0;
}

function lowerFactSentence(fact: string): string {
  const text = fact.replace(/[.!?]+$/, "");
  return text ? text[0].toLowerCase() + text.slice(1) : text;
}

export type ForgeChatMemoryCommand = {
  action: "remember" | "forget" | "teach-word";
  reply: string;
  status: string;
};

/**
 * Recognize a chat memory request ("remember that ...", "my name is ...", "forget ...",
 * "X means ..."). The app saves the fact and answers at once, so the next chat can recall it.
 * Returns null for normal questions and tasks, which go to the model as usual.
 */
export function handleForgeChatMemoryCommand(text: string): ForgeChatMemoryCommand | null {
  const raw = (text ?? "").replace(/\s+/g, " ").trim();
  if (!raw || raw.length > 400) return null;

  const plain = raw.replace(/[.!?]+$/g, "").trim();
  // Only memory wording is intercepted. "delete the part" or "remove the GUI from the screen"
  // is a normal Studio task; delete/remove counts only when it names a fact or the memory.
  const forget = plain.match(
    /^(?:please\s+)?forget\s+(?:that\s+|about\s+|this\s+|the\s+fact\s+|the\s+memory\s+|my\s+)?(.+)$/i,
  );
  const removeSaved = plain.match(
    /^(?:please\s+)?(?:delete|remove|clear)\s+(?:that\s+|this\s+|the\s+|a\s+|my\s+)?(?:saved\s+)?(?:fact|memory|memory\s+fact|info|entry)(?:\s+(?:about|that|of|for|on))?\s+(.+)$/i,
  );
  const removeFromMemory = plain.match(
    /^(?:please\s+)?(?:delete|remove|clear)\s+(.+?)\s+(?:from|out\s+of)\s+(?:your|the)\s+(?:chat\s+memory|memory|saved\s+facts?|memory\s+file)$/i,
  );
  if (forget || removeSaved || removeFromMemory) {
    const target = (forget?.[1] ?? removeSaved?.[1] ?? removeFromMemory?.[1] ?? "").trim();
    const wantTarget = Boolean(target) && !/^(?:it|this|that|everything|all)$/i.test(target);
    const removed = wantTarget ? forgetForgeChatFacts(target) : 0;
    if (removed > 0) {
      return {
        action: "forget",
        reply: `Forgot it. I removed ${removed} saved ${removed === 1 ? "fact" : "facts"} from my chat memory.`,
        status: "Updating Forge V1.0 chat memory…",
      };
    }
    if (forget && wantTarget) {
      return {
        action: "forget",
        reply: `I do not have a saved fact that matches "${target}". Tell me the fact again and I will remember it.`,
        status: "Checking Forge V1.0 chat memory…",
      };
    }
    return null;
  }

  const statement = statementFrom(raw);
  if (!statement) return null;
  if (statement.kind === "word") {
    rememberForgeChatFacts([statement.fact]);
    return {
      action: "teach-word",
      reply: `Got it. "${statement.word}" means ${statement.meaning.replace(/[.]+$/, "")}. I will remember that.`,
      status: "Saving this word to Forge V1.0 chat memory…",
    };
  }
  const added = rememberForgeChatFacts([statement.fact]);
  if (statement.kind === "name") {
    return {
      action: "remember",
      reply: added > 0 ? `Got it. I will call you ${statement.value}.` : `Good to see you again, ${statement.value}.`,
      status: "Saving this to Forge V1.0 chat memory…",
    };
  }
  const shown = statement.kind === "remember" || statement.kind === "preference"
    ? lowerFactSentence(statement.fact)
    : statement.value;
  return {
    action: "remember",
    reply: added > 0 ? `Got it. I will remember: ${shown}.` : `I already remember: ${shown}.`,
    status: "Saving this to Forge V1.0 chat memory…",
  };
}

/** Add facts a teacher model distilled from a finished turn, but only facts grounded in that turn. */
export function learnForgeChatMemoryFromTeacher(facts: readonly string[], sourceText: string): number {
  const sourceTokens = new Set(memoryTokens(sourceText ?? ""));
  const accepted: string[] = [];
  for (const value of facts ?? []) {
    if (typeof value !== "string") continue;
    const fact = cleanForgeChatMemoryFact(forgeChatSecondPerson(value));
    if (!fact) continue;
    const words = memoryTokens(fact);
    if (!words.length || !words.some((word) => sourceTokens.has(word))) continue;
    accepted.push(fact);
  }
  return accepted.length ? rememberForgeChatFacts(accepted) : 0;
}

/** The word a message asks about, in the same shapes the local reasoner treats as word questions. */
export function forgeChatLookupWord(question: string): string {
  const text = (question ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:hey|hi|hello|ok|okay|so|please)[,\s]+/i, "")
    .replace(/[?!.]+$/g, "")
    .trim();
  if (!text || text.length > 60) return "";
  const patterns = [
    /^(?:what|whats|what's)\s+(?:does|do)\s+(?:the\s+word\s+|the\s+term\s+|word\s+)?["']?([a-z][a-z'-]{1,23})["']?\s+(?:mean|stand\s+for)$/i,
    /^(?:what|whats|what's)\s+(?:is|does)\s+(?:the\s+word\s+|the\s+term\s+)?["']?([a-z][a-z'-]{1,23})["']?\s+supposed\s+to\s+mean$/i,
    /^what\s+do\s+(?:you|people|we|they)\s+mean\s+by\s+["']?([a-z][a-z'-]{1,23})["']?$/i,
    /^(?:please\s+)?(?:define|define\s+the\s+word|definition\s+of|the\s+definition\s+of|meaning\s+of|the\s+meaning\s+of|what\s+is\s+the\s+meaning\s+of|what's\s+the\s+meaning\s+of|what\s+is\s+the\s+definition\s+of|what's\s+the\s+definition\s+of|explain|tell\s+me\s+about)\s+(?:the\s+word\s+|the\s+term\s+)?["']?([a-z][a-z'-]{1,23})["']?$/i,
    /^(?:what\s+(?:is|are)|what(?:'s|s))\s+(?:a\s+|an\s+|the\s+)?["']?([a-z][a-z'-]{1,23})["']?$/i,
    /^["']?([a-z][a-z'-]{1,23})["']?$/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const word = match[1].toLowerCase().replace(/^['-]+|['-]+$/g, "");
    if (word.length >= 2 && !WORD_SKIP.has(word)) return word;
  }
  return "";
}

const FORGE_MEMORY_QUESTION_RE = new RegExp(
  [
    "what(?:'s| is) my name\\b",
    "who am i\\b",
    "what (?:do|have) you (?:know|remember|recall|learned|remembered) about (?:me|us|my)\\b",
    "what have you (?:learned|remembered)\\b",
    "what do you (?:know|remember|recall)(?=\\s*\\?)",
    "do you (?:remember|know) (?:me|my|our)\\b",
    "what(?:'s| is| are) my (?:name|game|project|place|obby|map|character|avatar|studio|team|favou?rite [a-z]+|colour|color|age|birthday|goal|plan)\\b",
  ].join("|"),
  "i",
);

/** True for a recall question Forge V1.0 answers from saved chat memory, not a web search. */
export function isForgeChatMemoryQuestion(text: string): boolean {
  return FORGE_MEMORY_QUESTION_RE.test((text ?? "").replace(/\s+/g, " ").trim());
}

/**
 * True when Forge V1.0 should answer the turn locally (saved chat memory or a word entry) instead
 * of running the direct StudioForge Search branch. An unknown word then reaches the own model,
 * which replies with the seamless lookup line and lets the auto-search branch look it up.
 */
export function isForgeChatLocalQuestion(text: string): boolean {
  return isForgeChatMemoryQuestion(text) || forgeChatLookupWord(text) !== "";
}

/**
 * Save the definition StudioForge Search found for a word question, so a later definition
 * question gets the meaning at once from chat memory (even with different wording).
 */
export function rememberForgeChatWordAnswer(question: string, answer: string): string {
  const word = forgeChatLookupWord(question);
  if (!word) return "";
  const prefix = `The word "${word}" means: `;
  const budget = Math.max(40, MAX_FACT_CHARS - prefix.length - 1);
  const body = (answer ?? "").replace(/\r\n/g, "\n");
  const lead = body.split(/\n\s*\n(?:Sources:|Key points:|Top stories:)/i)[0];
  const lines = lead.split("\n").map((line) => line.trim()).filter(Boolean);
  let text = lines.find((line) => !/^StudioForge Search\b/i.test(line)) ?? "";
  text = text
    .replace(/^[-*]\s*/, "")
    .replace(/\s*\[\[\d+\]\]\([^)]*\)/g, "")
    .replace(/\s*\[\d+\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // Prefer a sentence that starts with the word, e.g. "Skibidi is a nonsense slang word...".
  // A later definition question can then use that sentence as the answer itself.
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startsWithWord = new RegExp(`(?:^|[.!?]\\s+)[\\u201c"']?${escaped}[\\u201d"']?\\s+[^.!?]{12,}`, "i").exec(text);
  if (startsWithWord) {
    const sentence = startsWithWord[0].replace(/^[.!?]\s+/, "").trim();
    if (sentence.length >= 20) text = sentence;
  }
  text = text.replace(/[.]+$/, "").trim();
  if (text.length < 8) return "";
  if (text.length > budget) {
    const cut = text.slice(0, budget);
    const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("; "), cut.lastIndexOf(", "));
    text = (stop >= 30 ? cut.slice(0, stop) : cut.slice(0, cut.lastIndexOf(" "))).replace(/[\s,;:.-]+$/, "");
  }
  const fact = cleanForgeChatMemoryFact(`${prefix}${text}`);
  if (!fact) return "";
  rememberForgeChatFacts([fact]);
  return word;
}
