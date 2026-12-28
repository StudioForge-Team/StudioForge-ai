/**
 * Teacher model for Forge V1.0 chat auto-training.
 *
 * A finished chat turn is still the only source of a lesson, but a separate teacher model
 * rewrites it into a compact lesson for Forge V1.0's local lesson memory. The teacher starts on
 * Local AI (the on-PC engine, so no chat text leaves the PC). Users can switch it to Best keyless AI
 * (free online routes, so the app needs no key). Callers send redacted text only; if the chosen
 * teacher fails, the local trainer keeps the raw lesson and tries again later.
 */
import { redactForgeChatText, type ForgeChatKind } from "./forgeChatCorpus";
import { readLocalForgeEngineKey } from "./localForgeEngine";

export type ForgeChatTeacherMode = "best" | "local";
export const FORGE_CHAT_TEACHER_MODE_LABEL: Record<ForgeChatTeacherMode, string> = {
  best: "Best keyless AI",
  local: "Local AI",
};
export function normalizeForgeChatTeacherMode(value: unknown): ForgeChatTeacherMode {
  return value === "best" ? "best" : "local";
}

export type ForgeChatTeacherRoute = {
  providerId: "kilo" | "blockrun" | "local";
  baseUrl: string;
  model: string;
  name: string;
};

export const FORGE_CHAT_TEACHER_ROUTES: readonly ForgeChatTeacherRoute[] = [
  {
    providerId: "kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "nvidia/nemotron-3.5-super-vl:free",
    name: "Nemotron 3.5 Super VL",
  },
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "nvidia/nemotron-3-ultra-550b",
    name: "Nemotron 3 Ultra 550B",
  },
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "nvidia/nemotron-3.5-bolt",
    name: "Nemotron 3.5 Bolt",
  },
];

export const FORGE_CHAT_TEACHER_NAME = FORGE_CHAT_TEACHER_ROUTES[0].name;

/**
 * The on-PC teacher route: Qwen2.5 Coder 1.5B through llama.cpp on its own port (11436) with the
 * Trainer settings. It only writes and refines training lessons; it never answers Forge V1.0 chat.
 * Forge V1.0 chat runs StudioForge's own student model on port 11435.
 */
export const FORGE_CHAT_LOCAL_TEACHER_ROUTE: ForgeChatTeacherRoute = {
  providerId: "local",
  baseUrl: "http://127.0.0.1:11436/v1",
  model: "qwen2.5-coder-1.5b-instruct",
  name: "Local Qwen2.5 Coder 1.5B",
};

export function defaultForgeChatTeacherModel(mode: ForgeChatTeacherMode): string {
  return mode === "local" ? FORGE_CHAT_LOCAL_TEACHER_ROUTE.name : FORGE_CHAT_TEACHER_NAME;
}

const ROUTE_COOLDOWN_MS = 5 * 60_000;
const routeCooldownUntil = new Map<string, number>();

function routeKey(route: ForgeChatTeacherRoute): string {
  return `${route.baseUrl}|${route.model}`;
}

/** Try routes that recently worked first, so a busy free gateway is not retried for every lesson. */
function orderedRoutes(routes: readonly ForgeChatTeacherRoute[]): readonly ForgeChatTeacherRoute[] {
  const now = Date.now();
  const ready: ForgeChatTeacherRoute[] = [];
  const cooling: ForgeChatTeacherRoute[] = [];
  for (const route of routes) {
    if ((routeCooldownUntil.get(routeKey(route)) ?? 0) > now) cooling.push(route);
    else ready.push(route);
  }
  cooling.sort((a, b) => (routeCooldownUntil.get(routeKey(a)) ?? 0) - (routeCooldownUntil.get(routeKey(b)) ?? 0));
  return [...ready, ...cooling];
}

export type ForgeChatTeacherInput = {
  user: string;
  assistant: string;
  kindHint?: ForgeChatKind;
};

export type ForgeChatTeacherLesson = {
  keep: true;
  model: string;
  kind: ForgeChatKind;
  title: string;
  /** One short first-person thinking plan the student writes before its answer. */
  think: string;
  answer: string;
  tags: string[];
  /** Short second-person facts about the user that the turn stated; kept only when grounded. */
  memory?: string[];
};

export type ForgeChatTeacherResult =
  | ForgeChatTeacherLesson
  | { keep: false; model: string };

export type ForgeChatTeacherOptions = {
  routes?: readonly ForgeChatTeacherRoute[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Abort the request when the user switches teacher mode or turns the chat target off. */
  signal?: AbortSignal;
  /** A second-attempt hint when the first local reply was not usable. */
  retryNote?: string;
};

export const FORGE_CHAT_LESSON_ANSWER_CHARS = 8_000;

/** Cut a lesson at a line boundary, and never leave an open code fence behind. */
export function trimForgeChatLessonText(value: string, maxChars: number): string {
  const text = value.trim();
  if (text.length <= maxChars) return text;
  let cut = text.slice(0, Math.max(0, maxChars));
  const newline = cut.lastIndexOf("\n");
  if (newline >= Math.floor(maxChars * 0.5)) cut = cut.slice(0, newline);
  const fences = [...cut.matchAll(/```/g)];
  if (fences.length % 2 === 1) {
    const last = fences[fences.length - 1];
    cut = typeof last.index === "number" ? cut.slice(0, last.index) : cut;
  }
  return cut.trimEnd();
}

/** Keep every complete code block that fits, trim prose first, then cut at a safe fence. */
export function fitForgeChatLessonText(value: string, maxChars: number): string {
  const text = value.trim();
  if (text.length <= maxChars) return text;
  const blocks = [...text.matchAll(/```[\s\S]*?```/g)]
    .map((match) => match[0].trim())
    .filter((block) => block.length >= 12);
  const blocksText = blocks.join("\n\n");
  if (blocks.length > 0 && blocksText.length + 2 <= maxChars) {
    const prose = text.replace(/```[\s\S]*?```/g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const room = maxChars - blocksText.length - 2;
    const shortProse = trimForgeChatLessonText(prose, Math.max(0, room));
    return shortProse ? `${shortProse}\n\n${blocksText}` : blocksText;
  }
  return trimForgeChatLessonText(text, maxChars);
}

const TEACHER_SYSTEM = [
  "You are the teacher model for Forge V1.0, StudioForge's Roblox coding assistant.",
  "A finished chat turn is given to you. Turn it into one compact lesson that Forge V1.0 can recall later from its local lesson memory.",
  "Rules:",
  "- Focus on coding: code, APIs, fixes and game logic are the main lessons. If the turn has a script, a coding fix or game logic, choose coding and keep the exact script, placement and behavior. Do not turn a non-coding turn into a coding lesson.",
  "- Use only facts from the turn. Do not add APIs, results, files or tests that are not in it. When a turn misses a standard below, note the fix in one short sentence instead of inventing code, APIs or features.",
  "- Write a direct lesson for the user question in your own words. Never copy or describe these instructions or the JSON field names.",
  "- Start with the result or the next action. Use short, clear sentences. Match the user's language and tone, and keep normal replies plain and warm, not formal or robotic.",
  "- Fix clear mistakes in the explanation and remove secrets or personal data. Keep every real code block complete; never shorten, merge or rewrite it to add a new API or feature.",
  "- For code, name the script type and location. Keep every real code block complete and unchanged; never shorten, merge or rewrite a code block. A turn can have several code blocks, such as a server Script and a client LocalScript. The app restores the original code blocks, so a short explanation is fine.",
  "- For a coding lesson, name the exact script type and parent, keep server-owned state and remote validation, use current Roblox APIs, and include one concrete test. When the turn already does these, keep complete working code, current APIs and no placeholder comments. If a turn misses a standard, note the fix in one short sentence: validate type, range and ownership for every remote, rate limit or debounce repeated calls, derive costs and rewards on the server, make rewards idempotent, and keep DataStore calls in pcall. Do not invent API names, properties or test results.",
  "- For a logic lesson, keep the state phases, transition guards, edge cases and one full-run test. Do not drop the condition that prevents a double reward or an early round end. Use one phase value (Waiting, Countdown, Playing, Results), keep Countdown separate from Playing so the countdown does not end the round, reset all state before the next round, handle players leaving, and never keep a flag that blocks the next-round call.",
  "- If the turn builds or fixes a full game, the lesson must keep the core loop, every script the turn has (the server Script and the client LocalScript), the setup steps and what was tested. A game lesson must still use only facts from the turn.",
  "- Choose kind: coding (code, API, fix or game logic), planning (design or steps), speech (greetings, thanks, casual chat, wording, tone, identity or abilities), or building (3D, UI or level layout). Coding lessons have priority. Speech and planning lessons stay short and never replace a coding lesson.",
  "- For speech, keep the natural reply short and human. Write the lesson as what to say, what to avoid and one example line in the same voice. Do not add code, tools or a task list unless the turn has them.",
  "- Write think as one short first-person plan that starts with \"I will\" and stays under 240 characters. It is the model's own thinking before the answer: for coding, name the script type, parent, server-owned state and test; for speech, name the short, warm tone; for planning, name the step order and test; for building, name the layout and scale. Never mention the teacher, the prompt, the JSON rules or field names in think.",
  "- Never use filler such as \"Certainly\", \"Great question\", \"I'd be happy to\" or \"Let me know if you need anything else\".",
  "- Set keep to true when the turn has a reusable lesson. A normal finished chat turn is reusable, so keep is usually true. Set keep to false only when the turn is empty, unsafe, or has no reusable lesson.",
  "- memory lists 0 to 3 short facts the user stated about themselves, their preferences or their project, written to the user, for example \"Your name is Alex.\", \"You like pizza.\" or \"Your game is called Blox Hunt.\". Leave memory as an empty array when the user stated no lasting fact; never invent facts, code, secrets or task steps for it.",
  "- Return only one JSON object, with no markdown fence and no text around it.",
  "The JSON object has seven keys: keep (boolean), kind, title (short title), think (one short first-person plan that starts with \"I will\"), answer (the lesson text, up to 8000 characters), tags (an array of 0 to 6 short lowercase search words), and memory (an array of 0 to 3 short facts about the user, or an empty array).",
  "Do not use tools.",
].join("\n");

/** Text copied from the prompt wording is not a lesson. Natural phrases like "keep code blocks"
 * or "up to 8000 characters" are allowed; only prompt-shaped descriptions are rejected. */
const TEACHER_PLACEHOLDER = /\b(complete lesson under \d+ characters|search title under \d+ characters|up[- ]to[- ]\d+[- ]short[- ]search[- ]tags?|lesson text(?:,\s*up to \d+ characters)?|short title for the lesson|short lowercase search words?|array of 0 to 6)\b/i;

export function isForgeChatPlaceholderText(value: string): boolean {
  return TEACHER_PLACEHOLDER.test(value.replace(/\s+/g, " ").trim());
}

/** Placeholder comments make a lesson teach unfinished code; explanations that warn against them stay usable. */
export function hasForgeChatPlaceholderComment(value: string): boolean {
  for (const match of value.matchAll(/--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*/g)) {
    const comment = match[0];
    if (/\b(?:do not|don't|never|avoid|instead of)\s+(?:use|write|leave|add|keep|put|include|teach|create)\b/i.test(comment)) continue;
    if (/\b(?:TODO|FIXME|placeholder)\b|would go here|\bnot implemented\b|\bfill in (?:here|later|the rest)\b/i.test(comment)) {
      return true;
    }
  }
  return false;
}

const SMALL_TALK_NICK = "(?:forge|there|today|right now|buddy|friend|everyone|mate|bro|dude|man|folks|guys)";
const SMALL_TALK_SUFFIX = `(?:[ ,!.-]+${SMALL_TALK_NICK}){0,2}`;
const SMALL_TALK_LEAD = "(?:(?:good (?:morning|afternoon|evening)|morning|hey|hi|hello|hiya|howdy|yo|sup|wass?up|ok(?:ay)?|so|quick question)(?:[ ,!.-]+(?:there|forge|buddy|friend|everyone|mate|bro|dude|man|folks|guys))?[ ,!.-]+)?";
const SMALL_TALK_MESSAGE = new RegExp(
  `^${SMALL_TALK_LEAD}(?:(?:hi|hello|hey|hiya|howdy|yo|sup|what'?s up|what up|wass?up|what'?s (?:good|new|going on|happening|cracking|poppin'?|shakin'?)|long time no see|morning|good (?:morning|afternoon|evening|night))(?:[ ,!.-]+(?:forge|there|buddy|friend|everyone|mate|bro|dude|man|folks|guys))?|(?:ok(?:ay)?|k+|cool|nice|neat|sweet|great|awesome|perfect|got it|gotcha|sure(?: thing)?|alright|aight|ight|fine|right|good|yes|yep|yup|yah|yea|yeah|bet|deal|no|nope|nah|naw|not really|idk|i dunno|dunno|hmm+|hm+|oh+|oops|whoops|my bad|same|true|fair(?: enough)?|lol|lmao|rofl|haha+|hehe+|bruh|fr|no thanks|no thank you|no worries|np|never mind|nvm|forget it|whatever|makes sense|i see|understood|agreed|exactly|good job|nice work|well done)|(?:bye|goodbye|see (?:ya|you)|later)(?:[ ,!.-]+forge)?|(?:thanks|thank you|thx|ty|cheers)(?:[ ,!.-]+(?:so much|a lot|forge))?)[!.? ]*$`,
  "i",
);
const SMALL_TALK_THANKS = /^(?:thanks|thank you|thx|ty|cheers)(?:[ ,!.-]+(?:so much|a lot|again|forge|for (?:the|your) (?:help|fix|answer|reply)|that (?:fixed|solved|did) it|that (?:worked|helped)|it works(?: now)?))*[!. ]*$/i;
const SMALL_TALK_WELLBEING = "(?:how(?:'?s| is) (?:it|things|everything|your day|your morning|your evening|life|tricks)(?: (?:been|going|goin'?|on|so far|with you|treating you|going for you)){0,3}|how (?:has|have) (?:it|things|everything|your day|your morning|your evening|life) been(?: (?:going|goin'?)(?: on)?| so far)?|how goes (?:it|things|everything|your day|your morning|your evening|life)|how(?:'?re|re) (?:you|u|ya)(?: (?:doing|doin[g]?'?|holding up|feeling))?|how (?:are|r) (?:you|u|ya)(?: (?:doing|doin[g]?'?|holding up|feeling))?|how (?:you|ya|u) (?:doin[g]?'?|been(?: (?:doing|doin[g]?'?))?|holding up|feeling)|how do you do|how do you feel|how have (?:you|u|ya) been(?: (?:doing|doin[g]?'?))?|how (?:was|has) your (?:day|morning|evening)(?: been)?|how are things|how(?:'?ya|ya) (?:doin[g]?'?|been|holding up|feeling)|hru|what(?:'?s| is) (?:up|new|good|going on|happening|cracking|poppin'?|shakin'?) with (?:you|u|ya)|(?:you|u|ya) (?:doing |feeling )?(?:good|ok|okay|alright))";
const SMALL_TALK_QUESTION = new RegExp(
  `^${SMALL_TALK_LEAD}(?:who are you|what are you(?: capable of)?|what(?:'s| is) your name|what (?:are|r) (?:you|u|ya) up to|${SMALL_TALK_WELLBEING}|what can you do(?: for me)?|what do you have at your disposal|what are your capabilities|introduce yourself|tell me about yourself|are you there|you there|can you help(?: me)?|nice to meet you)${SMALL_TALK_SUFFIX}[!.? ]*$`,
  "i",
);
const SMALL_TALK_CLAUSE_SPLIT = /(?<=[?!.])\s+|\s+(?:and|then)\s+|[\r\n]+/i;

function matchesForgeChatSmallTalk(text: string): boolean {
  return SMALL_TALK_MESSAGE.test(text) || SMALL_TALK_THANKS.test(text) || SMALL_TALK_QUESTION.test(text);
}

/** Identity, greeting, thanks or ability messages are speech, not coding tasks. */
export function isForgeChatSmallTalkQuestion(question: string): boolean {
  const clean = question.replace(/\s+/g, " ").trim();
  const followUp = clean.match(/ Follow-up: (.*)$/i);
  const text = followUp ? followUp[1].trim() : clean;
  if (matchesForgeChatSmallTalk(text)) return true;
  // Two or more short small-talk sentences ("hi, how are you? what can you do?").
  // Every part must be small talk, so a check-in followed by a task stays a task.
  const clauses = text
    .split(SMALL_TALK_CLAUSE_SPLIT)
    .map((part) => part.replace(/^[ ,!.-]+|[ ,!.-]+$/g, ""))
    .filter(Boolean);
  return clauses.length >= 2 && clauses.length <= 4 && clauses.every((part) => matchesForgeChatSmallTalk(part));
}

/** Short talk lessons stay short. A full answer needs the normal minimum. */
export const FORGE_CHAT_MIN_ANSWER_CHARS = 40;
export const FORGE_CHAT_MIN_SPEECH_CHARS = 12;
export function forgeChatMinAnswerChars(question: string): number {
  return isForgeChatSmallTalkQuestion(question) ? FORGE_CHAT_MIN_SPEECH_CHARS : FORGE_CHAT_MIN_ANSWER_CHARS;
}

/** One short first-person thinking plan for the student model, before it writes the answer. */
export const FORGE_CHAT_PLAN_CHARS = 240;

/** A clean local plan for a chat lesson when the teacher did not supply a usable one. */
export function planForgeChatLesson(question: string, kind: ForgeChatKind, answer = ""): string {
  const q = (question ?? "").replace(/\s+/g, " ").trim();
  const a = (answer ?? "").replace(/\s+/g, " ").trim();
  if (kind === "speech") {
    if (/\b(?:thanks|thank you|appreciate)\b/i.test(q)) return "I will thank the user briefly and ask what we should build next.";
    if (/\b(?:how are you|how's it going|how you doin|what's up|you good|how have you been)\b/i.test(q)) return "I will answer warmly and ask what we are building today.";
    if (/\b(?:who are you|what is your name|what can you do|introduce yourself|tell me about yourself)\b/i.test(q)) return "I will introduce myself as Forge V1.0 and offer to help with Roblox.";
    if (/\b(?:bye|goodbye|good night|see you|later)\b/i.test(q)) return "I will say goodbye warmly and invite the user back.";
    if (/\b(?:sorry|my bad|oops)\b/i.test(q)) return "I will accept the apology kindly and keep helping.";
    return "I will greet the user warmly and ask what we are building today.";
  }
  const source = `${q} ${a}`;
  if (kind === "planning") {
    if (/\b(?:tycoon|shop|economy|coins?|cash|purchase)\b/i.test(source)) return "I will name the earn and spend loop, the server-owned state, and test one purchase.";
    if (/\b(?:obby|checkpoint|stage|level)\b/i.test(source)) return "I will list the stage order, the checkpoint state, and test one full run.";
    if (/\b(?:round|arena|match)\b/i.test(source)) return "I will list the round phases, reset state between rounds, and test one full round.";
    return "I will list the steps in order, name the server-owned state, and add one clear test.";
  }
  if (kind === "building") {
    if (/\b(?:ui|gui|menu|hud|button|shop)\b/i.test(source)) return "I will plan the screen layout, check the button size and spacing, and test each click.";
    if (/\b(?:obby|level|map|stage)\b/i.test(source)) return "I will lay out the route and checkpoints, check the spacing, and test one full run.";
    if (/\b(?:tycoon|base|plot)\b/i.test(source)) return "I will lay out the plot and machines, check the scale and spacing, and test the route.";
    return "I will plan the layout, check the scale and placement, and test the main path.";
  }
  const script = /\bLocalScript\b|\bStarterPlayerScripts\b|\bPlayerGui\b/i.test(source)
    ? "a LocalScript in StarterPlayerScripts"
    : /\bModuleScript\b/i.test(source)
      ? "a ModuleScript"
      : /\bServerScriptService\b|\bServer Script\b/i.test(source)
        ? "a Script in ServerScriptService"
        : "the Luau";
  const checks: string[] = [];
  if (/\bDataStoreService\b/.test(source)) checks.push("keep saves in pcall");
  if (/\bRemoteEvent\b|:FireServer\b|:OnServerEvent\b/.test(source)) checks.push("validate remote input on the server");
  if (/\bdebounce\b|\bcooldown\b/i.test(source)) checks.push("debounce the trigger on the server");
  else if (/\bpcall\b/.test(source)) checks.push("keep error handling in pcall");
  return `I will write ${script} for this task${checks.length ? `, ${checks.slice(0, 2).join(", ")}` : ""}, and test the main path.`;
}

/** Keep a teacher plan only when it is short, clean and free of prompt echo; otherwise use the local plan. */
export function cleanForgeChatPlan(value: unknown, kind: ForgeChatKind, question = "", answer = ""): string {
  const fallback = planForgeChatLesson(question, kind, answer);
  if (typeof value !== "string") return fallback;
  let text = redactForgeChatText(value)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:thinking|thought|think|plan)\s*[:\-]\s*/i, "")
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  if (!text) return fallback;
  if (!/^I(?:'ll| will)\b/i.test(text)) {
    text = `I will ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  }
  if (text.length < 16 || text.length > FORGE_CHAT_PLAN_CHARS) return fallback;
  if (isForgeChatPlaceholderText(text) || /```|\[redacted/i.test(text)) return fallback;
  if (/\b(?:return only (?:one )?json|json object|field names?|system prompt|search words?|up to \d+ characters)\b/i.test(text)) return fallback;
  return text;
}

function looksLikeForgeChatCode(answer: string): boolean {
  return /```/.test(answer)
    || /\blocal\s+[A-Za-z_]\w*\s*=|\bfunction\s*\(|print\s*\(|Instance\.new\s*\(|GetService\s*\(|:Connect\s*\(|:FireServer\s*\(|DataStoreService|RemoteEvent|Humanoid|CFrame|Vector3|RunService|TweenService|\.Touched\b|\.Activated\b|leaderstats|\b(?:Script|LocalScript|ModuleScript|Luau)\b/.test(answer);
}

/** Pick a lesson kind from the question and answer, never from a single vague word. */
export function inferForgeChatKind(question: string, answer: string, fallback: ForgeChatKind = "planning"): ForgeChatKind {
  if (isForgeChatSmallTalkQuestion(question)) return "speech";
  if (looksLikeForgeChatCode(answer)) return "coding";
  if (/\b(say|explain|voice|tone|wording|reply|respond|greeting|introduce|thank|thanks|appreciate)\b/i.test(question)) return "speech";
  if (fallback === "speech" || fallback === "building") return fallback;
  if (fallback === "coding" && /\b(script|luau|lua|function|instance|remote|datastore|property|method|event|class|service|module|gui|ui)\b/i.test(answer)) return "coding";
  return fallback === "coding" ? "planning" : fallback;
}

export function buildForgeChatTeacherMessages(input: ForgeChatTeacherInput, retryNote = ""): Array<{ role: "system" | "user"; content: string }> {
  const user = redactForgeChatText(input.user.trim()).slice(0, 1_200);
  const assistant = fitForgeChatLessonText(
    redactForgeChatText(input.assistant.trim()),
    FORGE_CHAT_LESSON_ANSWER_CHARS,
  );
  const note = retryNote.trim() ? `\n\n${retryNote.trim()}` : "";
  return [
    { role: "system", content: TEACHER_SYSTEM },
    {
      role: "user",
      content: `Finished chat turn to turn into one lesson.\n\nUser question:\n${user}\n\nAssistant answer:\n${assistant}\n\nReturn only the JSON object.${note}`,
    },
  ];
}

function extractJsonObject(raw: string): unknown {
  let text = raw.trim();
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // Some free models add one sentence around the object. Try the first balanced object.
    for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
          if (escaped) escaped = false;
          else if (char === "\\") escaped = true;
          else if (char === '"') inString = false;
          continue;
        }
        if (char === '"') inString = true;
        else if (char === "{") depth += 1;
        else if (char === "}") {
          depth -= 1;
          if (depth === 0) {
            try {
              return JSON.parse(text.slice(start, index + 1)) as unknown;
            } catch {
              break;
            }
          }
        }
      }
    }
    throw new Error("Teacher reply was not valid JSON.");
  }
}

function cleanTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tags: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    if (isForgeChatPlaceholderText(item) || /up[- ]to[- ]\d+|short[- ]search[- ]tag|short[- ]lowercase[- ]search|search tag|\d+\s*characters/i.test(item)) continue;
    const tag = item.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= 6) break;
  }
  return tags;
}

export function parseForgeChatTeacherReply(
  raw: string,
  fallback: { title: string; kind: ForgeChatKind; question?: string },
): { keep: false } | { keep: true; kind: ForgeChatKind; title: string; think: string; answer: string; tags: string[]; memory: string[] } {
  const value = extractJsonObject(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Teacher reply was not a JSON object.");
  }
  const row = value as Record<string, unknown>;
  const rawAnswer = typeof row.answer === "string"
    ? row.answer
    : typeof row.lesson === "string"
      ? row.lesson
      : "";
  const answer = fitForgeChatLessonText(
    redactForgeChatText(rawAnswer.trim()),
    FORGE_CHAT_LESSON_ANSWER_CHARS,
  );
  const rawKind = typeof row.kind === "string" ? row.kind.trim().toLowerCase() : "";
  const question = fallback.question ?? "";
  const codeAnswer = /```/.test(answer)
    || /\b(?:local\s+[A-Za-z_]\w*\s*=|function\s*\(|Instance\.new\s*\(|[A-Za-z_]\w*\s*:\s*GetService\s*\(|:\s*Connect\s*\(|:\s*FireServer\s*\()/.test(answer);
  const kind: ForgeChatKind = isForgeChatSmallTalkQuestion(question)
    ? "speech"
    : codeAnswer && (rawKind === "planning" || rawKind === "speech" || rawKind === "building")
      ? "coding"
      : /^(coding|planning|speech|building)$/.test(rawKind)
        ? rawKind as ForgeChatKind
        : inferForgeChatKind(question, answer, fallback.kind);
  const minChars = forgeChatMinAnswerChars(question);
  // The teacher sometimes writes a complete lesson but still sets keep to false.
  // Keep a full usable answer; a bare keep=false still skips the turn.
  if (row.keep === false && (answer.length < minChars || isForgeChatPlaceholderText(answer))) {
    return { keep: false };
  }
  if (answer.length < minChars || isForgeChatPlaceholderText(answer)) {
    throw new Error("Teacher reply did not include a usable answer.");
  }
  if (((answer.match(/```/g) || []).length % 2) !== 0) {
    throw new Error("Teacher reply had an incomplete code block.");
  }
  if (hasForgeChatPlaceholderComment(answer)) {
    throw new Error("Teacher reply contained placeholder code.");
  }
  if (!/```$/.test(answer) && /(?:^|\s)(?:to|and|the|a|an|of|with|for|is|are|that|which|or|but|in|on|at|from|by|as)$/i.test(answer)) {
    throw new Error("Teacher reply ended in the middle of a sentence.");
  }
  const rawTitle = typeof row.title === "string" ? redactForgeChatText(row.title) : "";
  const usableTitle = rawTitle && !isForgeChatPlaceholderText(rawTitle) && !/^search title$/i.test(rawTitle.trim())
    ? rawTitle
    : "";
  const title = usableTitle.replace(/\s+/g, " ").trim().slice(0, 90)
    || redactForgeChatText(fallback.title).replace(/\s+/g, " ").trim().slice(0, 90);
  const memory: string[] = [];
  const rawMemory = Array.isArray(row.memory) ? row.memory : Array.isArray(row.facts) ? row.facts : [];
  for (const item of rawMemory) {
    if (typeof item !== "string") continue;
    const fact = redactForgeChatText(item).replace(/\s+/g, " ").trim();
    if (fact.length < 4 || fact.length > 240 || /```|\[redacted/i.test(fact) || isForgeChatPlaceholderText(fact)) continue;
    if (memory.includes(fact)) continue;
    memory.push(fact);
    if (memory.length >= 3) break;
  }
  const think = cleanForgeChatPlan(row.think ?? row.plan ?? row.thinking, kind, question, answer);
  return { keep: true, kind, title, think, answer, tags: cleanTags(row.tags), memory };
}

function completionText(payload: unknown): string {
  if (!payload || typeof payload !== "object") throw new Error("Teacher route returned invalid data.");
  const record = payload as Record<string, unknown>;
  if (record.error) {
    const detail = typeof record.error === "string"
      ? record.error
      : typeof (record.error as { message?: unknown }).message === "string"
        ? (record.error as { message: string }).message
        : "request failed";
    throw new Error(`Teacher request failed: ${detail}`);
  }
  const choices = record.choices;
  if (!Array.isArray(choices) || !choices.length) throw new Error("Teacher route returned no completion choices.");
  const choice = choices[0] as Record<string, unknown>;
  const message = (choice?.message ?? {}) as Record<string, unknown>;
  const content = message.content;
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    text = content
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : ""))
      .join("");
  }
  if (!text.trim()) throw new Error("Teacher route returned an empty reply.");
  return text;
}

async function postTeacherRoute(
  route: ForgeChatTeacherRoute,
  messages: Array<{ role: "system" | "user"; content: string }>,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const url = `${route.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const body: Record<string, unknown> = {
    model: route.model,
    messages,
    temperature: 0.2,
    // The local 1.5B model writes a compact JSON lesson quickly; a smaller cap keeps the CPU
    // pass short. Online routes keep the larger cap for long code lessons.
    max_tokens: route.providerId === "local" ? 1_000 : 1_400,
    stream: false,
  };
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": "StudioForge-Chat-Teacher/1.0",
  };
  // The on-PC engine requires the per-user key file; online teacher routes need no user key.
  if (route.providerId === "local") {
    const localKey = readLocalForgeEngineKey();
    if (localKey) headers.Authorization = `Bearer ${localKey}`;
  }
  const send = async (payload: Record<string, unknown>) => fetchImpl(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
  });
  // The free gateway spends hidden reasoning tokens before it writes content; the trainer
  // turns that off for concise lesson output. The local engine can enforce JSON output, with a
  // plain retry for an older engine build that does not know response_format.
  const firstPayload = route.providerId === "kilo"
    ? { ...body, reasoning_effort: "none" }
    : route.providerId === "local"
      ? { ...body, response_format: { type: "json_object" } }
      : body;
  let response = await send(firstPayload);
  if ((route.providerId === "kilo" || route.providerId === "local")
    && (response.status === 400 || response.status === 422)) {
    await response.text().catch(() => "");
    response = await send(body);
  }
  if (!response.ok) {
    await response.text().catch(() => "");
    throw new Error(`Teacher route ${route.name} returned HTTP ${response.status}.`);
  }
  try {
    return await response.json() as unknown;
  } catch {
    throw new Error(`Teacher route ${route.name} returned invalid data.`);
  }
}

/** Ask the first working teacher route for one refined lesson. Throws only after every route fails. */
export async function requestForgeChatTeacherLesson(
  input: ForgeChatTeacherInput,
  options: ForgeChatTeacherOptions = {},
): Promise<ForgeChatTeacherResult> {
  const custom = Boolean(options.routes?.length);
  const routes = custom ? options.routes! : orderedRoutes(FORGE_CHAT_TEACHER_ROUTES);
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const signal = options.signal;
  const messages = buildForgeChatTeacherMessages(input, options.retryNote);
  const fallbackTitle = input.user.trim().replace(/\s+/g, " ").slice(0, 90) || "Chat lesson";
  const fallbackKind: ForgeChatKind = input.kindHint ?? "planning";
  let lastError: unknown = new Error("No teacher route is configured.");
  for (const route of routes) {
    if (signal?.aborted) {
      lastError = new Error("Teacher request was cancelled.");
      break;
    }
    try {
      const payload = await postTeacherRoute(route, messages, fetchImpl, timeoutMs, signal);
      const parsed = parseForgeChatTeacherReply(completionText(payload), {
        title: fallbackTitle,
        kind: fallbackKind,
        question: input.user,
      });
      if (!custom) routeCooldownUntil.delete(routeKey(route));
      return parsed.keep
        ? { ...parsed, model: route.name }
        : { keep: false, model: route.name };
    } catch (error) {
      lastError = error;
      // A cancelled request is not a route outage, so it must not cool down a working route.
      if (signal?.aborted) break;
      if (!custom) routeCooldownUntil.set(routeKey(route), Date.now() + ROUTE_COOLDOWN_MS);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** A small model can return a broken or too-short reply; one fresh try usually repairs it. */
function shouldRetryLocalReply(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /valid JSON|JSON object|usable answer|empty reply|returned invalid data|incomplete code block|placeholder code|middle of a sentence/i.test(message);
}

/** Ask the on-PC engine for one refined lesson. The server and its CPU/GPU limits are managed by
 * the caller; this function only sends the redacted prompt to the local OpenAI-compatible port. */
export async function requestForgeChatLocalTeacherLesson(
  input: ForgeChatTeacherInput,
  options: Omit<ForgeChatTeacherOptions, "routes"> = {},
): Promise<ForgeChatTeacherResult> {
  let lastError: unknown = new Error("Local AI teacher returned no lesson.");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (options.signal?.aborted) throw new Error("Teacher request was cancelled.");
    try {
      return await requestForgeChatTeacherLesson(input, {
        ...options,
        routes: [FORGE_CHAT_LOCAL_TEACHER_ROUTE],
        timeoutMs: options.timeoutMs ?? 240_000,
        retryNote: attempt === 0
          ? options.retryNote
          : "Your last reply was not usable. Write the lesson answer now from the turn above. Do not copy or describe the JSON field names.",
      });
    } catch (error) {
      lastError = error;
      if (options.signal?.aborted || !shouldRetryLocalReply(error)) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
