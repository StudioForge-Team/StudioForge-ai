/**
 * Teacher model for Forge V1.0 chat auto-training.
 *
 * A finished chat turn is still the only source of a lesson, but a separate stronger model
 * rewrites it into a compact lesson for the small local model. Users can pick Best keyless AI
 * (free online routes, so the app needs no key) or Local AI (the on-PC engine, with no network
 * traffic). Callers send redacted text only; if the chosen teacher fails, the local trainer keeps
 * the raw lesson and tries again later.
 */
import { redactForgeChatText, type ForgeChatKind } from "./forgeChatCorpus";

export type ForgeChatTeacherMode = "best" | "local";
export const FORGE_CHAT_TEACHER_MODE_LABEL: Record<ForgeChatTeacherMode, string> = {
  best: "Best keyless AI",
  local: "Local AI",
};
export function normalizeForgeChatTeacherMode(value: unknown): ForgeChatTeacherMode {
  return value === "local" ? "local" : "best";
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
    model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    name: "Nemotron 3 Ultra 550B",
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

/** The on-PC teacher route. The local engine server runs on its own port with Trainer settings. */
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
  answer: string;
  tags: string[];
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
  "You are the teacher model for Forge V1.0, a small local Roblox coding model.",
  "A finished chat turn is given to you. Turn it into one compact lesson that the student can recall later.",
  "Rules:",
  "- Use only facts from the turn. Do not add APIs, results, files or tests that are not in it.",
  "- Write a direct lesson for the user question in your own words. Never copy or describe these instructions or the JSON field names.",
  "- Start with the result or the next action. Use short, clear sentences.",
  "- Fix clear mistakes and remove secrets or personal data.",
  "- For code, name the script type and location. Keep every real code block complete and unchanged; never shorten, merge or rewrite a code block. A turn can have several code blocks, such as a server Script and a client LocalScript. The app restores the original code blocks, so a short explanation is fine.",
  "- If the turn builds or fixes a full game, the lesson must keep the core loop, every script the turn has (the server Script and the client LocalScript), the setup steps and what was tested. A game lesson must still use only facts from the turn.",
  "- Choose kind: coding (code, API or fix), planning (design or steps), speech (wording, tone, identity or abilities), or building (3D, UI or level layout).",
  "- Set keep to true when the turn has a reusable lesson. A normal finished chat turn is reusable, so keep is usually true. Set keep to false only when the turn is empty, unsafe, or has no reusable lesson.",
  "- Return only one JSON object, with no markdown fence and no text around it.",
  "The JSON object has five keys: keep (boolean), kind, title (short title), answer (the lesson text, up to 8000 characters), and tags (an array of 0 to 6 short lowercase search words).",
  "Do not use tools.",
].join("\n");

/** Text copied from the prompt wording is not a lesson. Natural phrases like "keep code blocks"
 * or "up to 8000 characters" are allowed; only prompt-shaped descriptions are rejected. */
const TEACHER_PLACEHOLDER = /\b(complete lesson under \d+ characters|search title under \d+ characters|up[- ]to[- ]\d+[- ]short[- ]search[- ]tags?|lesson text(?:,\s*up to \d+ characters)?|short title for the lesson|short lowercase search words?|array of 0 to 6)\b/i;

export function isForgeChatPlaceholderText(value: string): boolean {
  return TEACHER_PLACEHOLDER.test(value.replace(/\s+/g, " ").trim());
}

const SMALL_TALK_QUESTION = /\b(who are you|what(?:'s| is) your name|how are you(?: doing)?|how you doin[g]?|what can you do|what do you have at your disposal|your capabilities|what are you|introduce yourself|tell me about yourself)\b/i;

/** Identity, greeting or ability questions are speech, not coding tasks. */
export function isForgeChatSmallTalkQuestion(question: string): boolean {
  return SMALL_TALK_QUESTION.test(question.replace(/\s+/g, " "));
}

function looksLikeForgeChatCode(answer: string): boolean {
  return /```/.test(answer)
    || /\blocal\s+[A-Za-z_]\w*\s*=|\bfunction\s*\(|print\s*\(|Instance\.new\s*\(|GetService\s*\(|:Connect\s*\(|:FireServer\s*\(|DataStoreService|RemoteEvent|Humanoid|CFrame|Vector3|RunService|TweenService|\.Touched\b|\.Activated\b|leaderstats|\b(?:Script|LocalScript|ModuleScript|Luau)\b/.test(answer);
}

/** Pick a lesson kind from the question and answer, never from a single vague word. */
export function inferForgeChatKind(question: string, answer: string, fallback: ForgeChatKind = "planning"): ForgeChatKind {
  if (isForgeChatSmallTalkQuestion(question)) return "speech";
  if (looksLikeForgeChatCode(answer)) return "coding";
  if (/\b(say|explain|voice|tone|wording|reply|respond|greeting|introduce)\b/i.test(question)) return "speech";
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
): { keep: false } | { keep: true; kind: ForgeChatKind; title: string; answer: string; tags: string[] } {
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
  // The small local model sometimes writes a complete lesson but still sets keep to false.
  // Keep a full usable answer; a bare keep=false still skips the turn.
  if (row.keep === false && (answer.length < 40 || isForgeChatPlaceholderText(answer))) {
    return { keep: false };
  }
  if (answer.length < 40 || isForgeChatPlaceholderText(answer)) {
    throw new Error("Teacher reply did not include a usable answer.");
  }
  if (((answer.match(/```/g) || []).length % 2) !== 0) {
    throw new Error("Teacher reply had an incomplete code block.");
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
  const rawKind = typeof row.kind === "string" ? row.kind.trim().toLowerCase() : "";
  const question = fallback.question ?? "";
  const kind: ForgeChatKind = isForgeChatSmallTalkQuestion(question)
    ? "speech"
    : /^(coding|planning|speech|building)$/.test(rawKind)
      ? rawKind as ForgeChatKind
      : inferForgeChatKind(question, answer, fallback.kind);
  return { keep: true, kind, title, answer, tags: cleanTags(row.tags) };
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
  const send = async (payload: Record<string, unknown>) => fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": "StudioForge-Chat-Teacher/1.0",
    },
    body: JSON.stringify(payload),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs),
  });
  // The free 550B gateway spends hidden reasoning tokens before it writes content; the trainer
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
  return /valid JSON|JSON object|usable answer|empty reply|returned invalid data|incomplete code block|middle of a sentence/i.test(message);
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
