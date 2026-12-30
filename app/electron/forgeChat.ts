import type { ReasoningCapability } from "./modelList";
import { isConnectionFailure } from "./errorCause";
import { ProviderBusyError } from "./providerRetry";
import { isForgeChatSmallTalkQuestion } from "./forgeChatTeacher";
import { LOCAL_FORGE_CHAT_PORT, LOCAL_FORGE_STUDENT_ALIAS } from "./localForgeEngine";

/**
 * Forge V1.0's app-level identity, shared conversation voice and fully local route.
 * Forge V1.0 is our app-owned model id; the main process runs it on StudioForge's own student
 * model trained from scratch on this PC (a local Python server) and never sends a Forge chat
 * request to a free remote route. Qwen2.5 Coder 1.5B is only the trainer's Local AI teacher on a
 * separate port; it never answers Forge chat. Other chat models the user picks can still use free
 * remote routes.
 */
export const FORGE_CHAT_PROVIDER = "forge";
export const FORGE_CHAT_MODEL = "forge-ai-v1.0";
export const FORGE_CHAT_NAME = "Forge V1.0";
export const FORGE_CHAT_BASE_URL = `http://127.0.0.1:${LOCAL_FORGE_CHAT_PORT}/v1`;
/** 5M is local chat memory; the local model reads up to 16K per request. */
export const FORGE_CHAT_CONTEXT = 5_000_000;
export const FORGE_CHAT_REQUEST_CONTEXT = 16_384;
/** Tokens held back for one local reply; the rest of the 16K window holds instructions and chat. */
export const FORGE_CHAT_REPLY_RESERVE_TOKENS = 4_608;
/** Sampling for the Forge V1.0 own model: steady answers with fewer repeat loops. */
export const FORGE_CHAT_SAMPLING = {
  temperature: 0.7,
  top_p: 0.8,
  top_k: 20,
  repeat_penalty: 1.05,
  max_tokens: 3_584,
} as const;

export const FORGE_CHAT_REASONING: ReasoningCapability = {
  supported: true,
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
  defaultEffort: "high",
  source: "model",
  note: `Every level is available for ${FORGE_CHAT_NAME}. A higher level thinks longer, tries and tests more, and retries more fixes on this PC. Ultra is the top level, and Ultracode (optional, at Ultra) keeps working until a deadline you choose.`,
};

/**
 * The one local engine behind Forge V1.0. Settings name it so the engine is verifiable; its
 * provider id and URL stay implementation details and never appear in a reply.
 */
export const FORGE_TRANSPORT = {
  providerId: FORGE_CHAT_PROVIDER,
  baseUrl: FORGE_CHAT_BASE_URL,
  model: LOCAL_FORGE_STUDENT_ALIAS,
  modelName: "StudioForge own model",
  contextWindow: FORGE_CHAT_REQUEST_CONTEXT,
  // The local engine reads the chosen level from Forge's instructions; it has no separate effort
  // API field, so no invented effort is sent to the server.
  reasoning: {
    supported: true,
    source: "model" as const,
    note: "The local engine reads the chosen level from Forge's instructions: a higher level thinks longer, tries and tests more, and retries more fixes.",
  } satisfies ReasoningCapability,
};

export const CHAT_VOICE = `Forge AI voice:
- Talk like a skilled Roblox developer: direct, warm and practical.
- Match the user's language, tone and message length. Short message, short answer.
- Start with the result or next action. No filler or praise, no "as an AI".
- Use short sentences and common words. Keep the user's names exact.

How to talk:
- A greeting, thanks or casual question gets one or two natural sentences, with no tool call, code or task list unless asked.
- Do not repeat the request, narrate hidden planning, or close with filler like "Let me know if you need anything else." Ask one question only when blocked; otherwise pick a safe default and say so.
- When a step fails, say plainly what happened, then give the next step. Own a mistake in one sentence and fix it.
- Use headings, bold, lists and emoji only when they help. Keep normal replies plain.

Voice examples:
User: hey
Forge: Hey! What are we building today?
User: that didn't work
Forge: Got it. Tell me what you see or paste the error, and I'll find the real cause.`;

export const CODING_VOICE = `Coding standards:
- For a coding question, or when Studio is not connected, give working code, not only steps. Name the script type and parent before each block: Server Script in ServerScriptService; LocalScript in StarterPlayerScripts; ModuleScript in ReplicatedStorage or ServerStorage. Give one complete fenced \`\`\`lua block per script. Say if they were not run.
- When Studio is connected and the user asks for a change or game, build it in Studio with tools now. Do not answer with steps, a plan or code alone unless the user asks for them, says not to build, or Studio is not connected.
- Give each saved value one server owner: one Script or ModuleScript owns its DataStore key. PlayerRemoving saves need game:BindToClose too. A Touched reward needs a per-player debounce. Validate and rate-limit remotes.
- Verify: every helper exists, no TODO or empty handlers, every requested piece is included. Never invent an API or property. For a bug report: name the error line and cause, then the smallest complete fix and a test. For a review, put the highest-risk concrete failure first.
- End a code answer with a short test: what to click or run, and what should happen.
- Only when the user asks for a plan or for steps: give the goal, core loop, server state, first milestone and what to verify.`;

export const LOGIC_VOICE = `Logic rules:
- Name the phases and transitions before code: Waiting, Countdown, Playing, Results. Use one phase value, not separate booleans that can disagree. Countdown starts Playing; it does not end the round. Each action checks the current phase.
- One server function changes the phase and guards a second call. Reset the phase, timers, flags, health and position before the next round. Never set an end flag true and then call a function that returns when that flag is true.
- Check, then change with no yield between. Lock or debounce before any yield. Make rewards idempotent so a retry, fast double click or rejoin cannot pay twice. One guard picks one winner per round.
- Handle leaving, respawn, late join and an empty or one-player active set. Remove a leaving player, cancel their pending timer or reward, and check the count again. Every loop yields and can stop.
- Trace one full run before sending: start, action, score, win, reset, second round. Test two fast hits, leaving in each phase, all players leaving and timeout.
- Word or logic question: list facts, step through, check, answer. No script unless asked.`;

export const FORGE_CHAT_VOICE = `Forge answer rules:
- For a build request, state the server/client split before the code.
- For a plain question, explain in normal sentences; write code or a script only when the user asks for one.
- For a web search request, the app searches keyless sources (Wikipedia and DuckDuckGo) and answers with source links; do not answer a search request with Luau code.
- For a full game, build a runnable core loop first: spawn, objective, action, server reward, HUD, win or fail state and restart. Keep every script complete and wired to the others; do not stop at scenery or TODO placeholders.
- When the user points back with a short follow-up such as "fix it" or "make it mobile", use the earlier chat to name the exact script, feature and script side first.
- Reference examples are separate answers. Use the one that matches the request; do not splice a client block from another example.
- Roblox rules: for a rule question, say plainly what Roblox allows and how to do it right. When a request breaks a rule, say so in one friendly sentence, then give the closest allowed way. Never lecture, shame or repeat the warning.
- If a fact is unknown, say it. Never claim a Studio change, test or training result that did not happen.`;

export function isForgeProvider(providerId: unknown): boolean {
  return providerId === FORGE_CHAT_PROVIDER;
}

/**
 * True when a failed round was cut off by the connection, not refused by the model: a reset
 * socket, a stopped local engine ("terminated" / "other side closed") or a stream that ended
 * before its finish event. Those get one reconnect; a busy, rejected or dead model never does.
 * An HTTP status in the text means the server answered, so it is never a dropped connection.
 */
export function isInterruptedReplyError(text: string): boolean {
  const value = text ?? "";
  return isConnectionFailure(value)
    || /did not finish its non-streaming reply|The model stream failed|The (?:student|Forge V1\.0) model failed to answer|stream ended before completion|invalid streaming data/i.test(value);
}

export type ForgeChatSettings = {
  providerId?: string;
  baseUrl?: string;
  model?: string;
  modelName?: string;
  thinking?: string;
  modelReasoning?: ReasoningCapability;
  modelContext?: number;
  modelVision?: boolean;
};

/**
 * Turn a saved Forge V1.0 selection into the real request route on the own student model on this
 * PC. The visible model name stays Forge V1.0; the own-model server stays an implementation detail.
 */
export function resolveForgeChatSettings<T extends ForgeChatSettings>(settings: T): T {
  if (!isForgeProvider(settings.providerId)) return settings;
  return {
    ...settings,
    providerId: FORGE_TRANSPORT.providerId,
    baseUrl: FORGE_TRANSPORT.baseUrl,
    model: FORGE_TRANSPORT.model,
    modelName: FORGE_CHAT_NAME,
    modelReasoning: settings.modelReasoning?.supported ? settings.modelReasoning : FORGE_TRANSPORT.reasoning,
    modelContext: FORGE_TRANSPORT.contextWindow,
    modelVision: false,
  };
}

/** Forge busy always shows the same 30s card, even when the engine gives no wait value. */
export function forgeBusyError(err: ProviderBusyError): ProviderBusyError {
  if (err.retrySeconds) return err;
  return new ProviderBusyError(err.message, 30);
}

/** The 12-second start notice for a remote provider that has not sent response headers yet. */
export const PROVIDER_WAITING_NOTICE = "Waiting for the provider to start replying… Press Stop to cancel.";
/** Forge V1.0 runs on this PC, so its wait never mentions a provider. */
export const FORGE_WAITING_NOTICE = `${FORGE_CHAT_NAME} is still thinking on this PC… Press Stop to cancel.`;
/** What the work strip says while Forge V1.0 thinks on this PC. */
export const FORGE_THINKING_NOTICE = `${FORGE_CHAT_NAME} is thinking on this PC…`;
export const FORGE_LOADING_NOTICE = `${FORGE_CHAT_NAME} is starting its own model on this PC…`;

/** The start notice for the waiting model: a remote provider, or Forge V1.0 on this PC. */
export function startWaitingNotice(providerId: unknown): string {
  return isForgeProvider(providerId) ? FORGE_WAITING_NOTICE : PROVIDER_WAITING_NOTICE;
}

/** The start-deadline error: Forge V1.0 names its own local model, never a provider. */
export function startStallMessage(providerId: unknown, timeoutMs: number): string {
  const seconds = Math.round(timeoutMs / 1000);
  return isForgeProvider(providerId)
    ? `${FORGE_CHAT_NAME} did not start replying within ${seconds} seconds on this PC. Try again.`
    : `The provider did not start responding within ${seconds} seconds. Choose another model and try again.`;
}

/** A rejected request names the local engine for Forge V1.0 and the provider for remote models. */
export function rejectedRequestMessage(providerId: unknown, status: number, detail: string): string {
  return isForgeProvider(providerId)
    ? `${FORGE_CHAT_NAME}'s local engine rejected the request (HTTP ${status}). ${detail}`.trim()
    : `The provider rejected the chat request (HTTP ${status}). ${detail}`.trim();
}

/** The recovery-timeout error: Forge V1.0 runs on this PC, so it never mentions a provider. */
export function replyTimeoutMessage(providerId: unknown): string {
  return isForgeProvider(providerId)
    ? `${FORGE_CHAT_NAME} did not finish its reply on this PC in time; no pending tools were run. Try again.`
    : "The provider did not finish its non-streaming reply in time; no pending tools were run. Retry or switch models.";
}

/**
 * True when a Forge V1.0 reply is its built-in "I have no local knowledge for this" line.
 * The app then runs StudioForge Search at once, shows the cited answer in its place and saves
 * that answer as a chat lesson, so the next time Forge V1.0 can answer it locally.
 */
export function isForgeUnseenReply(text: string | null | undefined): boolean {
  const value = text ?? "";
  return (
    /I am not sure about "[^"]+" from what I know offline/i.test(value) ||
    /I do not have a reliable answer about "[^"]+" yet/i.test(value) ||
    /I do not have a reliable script for "[^"]+" yet/i.test(value) ||
    /I do not have a reliable script for the [^"]+ part yet/i.test(value) ||
    /I do not have a complete working script for this part yet/i.test(value) ||
    /I am built for Roblox and Luau help, simple logic problems, and questions about our chat, so I do not keep a local reference entry for/i.test(value) ||
    /I do not have a local lesson or Roblox\/Lua reference entry about/i.test(value) ||
    /I do not have a local lesson or reference entry for/i.test(value) ||
    /I do not have a complete script for this request in my local lessons yet/i.test(value) ||
    /I do not have a local lesson that builds/i.test(value) ||
    /Looking up "[^"]+" in StudioForge Search\./i.test(value)
  );
}

/**
 * Turn a StudioForge Search answer into a compact chat lesson: keep the cited lead and the source
 * list, and drop the search header, the bullet list and the search-tool footer. A saved lesson is
 * replayed later as Forge V1.0's own answer, so it must read as an answer, not a search report.
 */
export function forgeWebLessonText(answer: string | null | undefined): string {
  const body: string[] = [];
  let skipSection = false;
  for (const rawLine of (answer ?? "").replace(/\r\n/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (/^StudioForge Search results for\b/i.test(line)) continue;
    if (/^(?:Key points|Top stories):$/i.test(line)) {
      skipSection = true;
      continue;
    }
    if (/^Sources:$/i.test(line)) {
      skipSection = false;
      body.push("Sources:");
      continue;
    }
    if (/^StudioForge Search used\b/i.test(line)) continue;
    if (skipSection) continue;
    body.push(rawLine.trimEnd());
  }
  return body.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** The invalid-fallback error names the local engine for Forge V1.0, not a provider. */
export function invalidCompletionMessage(providerId: unknown): string {
  return isForgeProvider(providerId)
    ? `${FORGE_CHAT_NAME}'s local engine returned invalid completion data after a streaming failure.`
    : "The provider returned invalid completion data after a streaming failure.";
}

/** The transport may report a versioned form of its model id, but not a different family. */
export function forgeServedModelMatches(model: string | undefined): boolean {
  const actual = (model ?? "").trim().toLowerCase();
  if (!actual) return false;
  const expected = FORGE_TRANSPORT.model.toLowerCase();
  return actual === expected || actual.startsWith(`${expected}-`) || actual.startsWith(`${expected}@`);
}

/** A Forge reply is valid only when the route identifies the declared engine. */
export function forgeReplyModelMismatch(model: string | undefined): boolean {
  return !forgeServedModelMatches(model);
}

/**
 * Choose what to do with the engine the local route reports. A missing name is not proof of a
 * substitution, so accept it. A different name gets one fresh request; if it happens again, the
 * reply must not be shown as Forge AI.
 */
export function forgeEngineDecision(
  model: string | undefined,
  retried: boolean,
): "accept" | "retry" | "fallback" {
  if (!(model ?? "").trim()) return "accept";
  if (forgeServedModelMatches(model)) return "accept";
  return retried ? "fallback" : "retry";
}

/**
 * One fresh request when a named wrong engine arrives. If the retry still uses a substitute,
 * continue with that reply and tell the user, so a successful Studio step is not thrown away.
 */
export async function resolveForgeEngineReply<T extends { model?: string }>(
  first: T,
  retry: () => Promise<T>,
  beforeRetry: () => Promise<void> | void,
  onFallback: (model: string | undefined) => void,
): Promise<T> {
  if (forgeEngineDecision(first.model, false) === "accept") return first;
  await beforeRetry();
  const next = await retry();
  if (forgeEngineDecision(next.model, true) === "fallback") onFallback(next.model);
  return next;
}

/** Forge owns its effort ladder; the local transport receives this instruction when it has no levels. */
export function forgeThinkingDirective(level: string | undefined): string {
  const value = (level ?? "").toLowerCase();
  if (!value || value === "auto") return "";
  const guidance: Record<string, string> = {
    none: "Keep hidden planning short and answer directly unless a Studio tool is needed.",
    minimal: "Use the shortest safe plan; act as soon as the next step is clear.",
    low: "Use a short plan and check only what the task needs.",
    medium: "Plan the work, then run one check or test on each important change before reporting.",
    high: "Think longer: plan carefully, try the steps, run focused tests, and fix what fails before reporting.",
    xhigh: "Think much longer: explore alternatives, try them, test each important change, and retry fixes until the checks pass.",
    max: "Use maximum care and take the time you need: plan, try several approaches, test every important change with a tool, retry fixes until they pass, and review for regressions before reporting.",
    ultra: "Use the highest care and take the time you need: plan carefully, try several approaches, test every important change with a tool, retry fixes until they pass, review for regressions, and do not stop at the first working version while a clearly better one is close.",
  };
  const text = guidance[value];
  return text ? `\n\nForge V1.0 reasoning level: ${value}. ${text}` : "";
}

/**
 * Add Forge's level to the system prompt without changing the saved conversation. An optional
 * extra directive (the Ultracode deadline rules) rides directly after it on every round.
 */
export function withForgeThinking(
  messages: Array<Record<string, unknown>>,
  level: string | undefined,
  extra = "",
): Array<Record<string, unknown>> {
  const text = `${forgeThinkingDirective(level)}${extra}`;
  if (!text) return messages;
  if (messages[0]?.role === "system") {
    return [
      { ...messages[0], content: `${String(messages[0].content ?? "")}${text}` },
      ...messages.slice(1),
    ];
  }
  return [{ role: "system", content: text.replace(/^\n+/, "") }, ...messages];
}

export type TurnThinkingSettings = {
  providerId?: string;
  thinking?: string;
  modelReasoning?: ReasoningCapability;
};

/**
 * Greetings and short thanks do not need hidden reasoning when the model publishes an instant
 * level. Coding, fixes, logic and plans keep the full chosen level, so answer quality stays the same.
 * Forge V1.0 exposes every level; the level is sent as an instruction in its own prompt.
 */
export function replyThinkingForTurn(settings: TurnThinkingSettings, request: string): string | undefined {
  const thinking = settings.thinking;
  const cap = settings.modelReasoning;
  if (!cap?.supported) return thinking;
  const levels = cap.efforts ?? [];
  const hasInstant = levels.some((level) => level.toLowerCase() === "none");
  if (!hasInstant || (thinking ?? "").trim().toLowerCase() === "none") return thinking;
  return isForgeChatSmallTalkQuestion(request) ? "none" : thinking;
}
