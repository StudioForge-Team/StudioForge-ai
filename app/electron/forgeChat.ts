import type { ReasoningCapability } from "./modelList";
import { ProviderBusyError } from "./providerRetry";
import { isForgeChatSmallTalkQuestion } from "./forgeChatTeacher";
import { LOCAL_FORGE_CHAT_PORT, LOCAL_FORGE_MODEL_ALIAS } from "./localForgeEngine";

/**
 * Forge V1.0's app-level identity, shared conversation voice and fully local route.
 * Forge V1.0 is our app-owned model id; the main process runs it on the local engine on this PC
 * (Qwen2.5 Coder 1.5B through llama.cpp) and never sends a Forge chat request to a free remote
 * route. The local engine also serves the trainer's Local AI teacher. Other chat models the user
 * picks can still use free remote routes.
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
/** Sampling for the local Qwen2.5-Coder engine: steady code output with fewer repeat loops. */
export const FORGE_CHAT_SAMPLING = {
  temperature: 0.7,
  top_p: 0.8,
  top_k: 20,
  repeat_penalty: 1.05,
  max_tokens: 3_584,
} as const;

export const FORGE_CHAT_REASONING: ReasoningCapability = {
  supported: true,
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  defaultEffort: "high",
  source: "model",
  note: `Every level is available for ${FORGE_CHAT_NAME}. The local engine has no effort levels; Forge adds the chosen level to its own instructions.`,
};

/**
 * The one local engine behind Forge V1.0. Settings name it so the engine is verifiable; its
 * provider id and URL stay implementation details and never appear in a reply.
 */
export const FORGE_TRANSPORT = {
  providerId: FORGE_CHAT_PROVIDER,
  baseUrl: FORGE_CHAT_BASE_URL,
  model: LOCAL_FORGE_MODEL_ALIAS,
  modelName: "Qwen2.5 Coder 1.5B",
  contextWindow: FORGE_CHAT_REQUEST_CONTEXT,
  // The local model has no selectable levels. Forge still shows its own level list; a level the
  // model cannot honor is not sent as an invented effort.
  reasoning: {
    supported: true,
    source: "model" as const,
    note: "The local engine has no selectable effort levels; Forge adds the chosen level to its own instructions.",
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
- Trace one full run before sending: start, action, score, win, reset, second round. Test two fast hits, leaving in each phase, all players leaving and timeout.`;

export const FORGE_CHAT_VOICE = `Forge answer rules:
- For a build request, state the server/client split before the code.
- For a full game, build a runnable core loop first: spawn, objective, action, server reward, HUD, win or fail state and restart. Keep every script complete and wired to the others; do not stop at scenery or TODO placeholders.
- When the user points back with a short follow-up such as "fix it" or "make it mobile", use the earlier chat to name the exact script, feature and script side first.
- Reference examples are separate answers. Use the one that matches the request; do not splice a client block from another example.
- If a fact is unknown, say it. Never claim a Studio change, test or training result that did not happen.`;

export function isForgeProvider(providerId: unknown): boolean {
  return providerId === FORGE_CHAT_PROVIDER;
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
 * Turn a saved Forge V1.0 selection into the real request route on the local engine on this PC.
 * The visible model name stays Forge V1.0; the local engine model stays an implementation detail.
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
    medium: "Plan the work, then verify the changes that matter.",
    high: "Plan carefully, use focused checks, and review your own changes before reporting.",
    xhigh: "Plan deeply, inspect assumptions, and verify each important change before reporting.",
    max: "Use maximum care: plan, verify every important change with a tool, and review for regressions before reporting.",
  };
  const text = guidance[value];
  return text ? `\n\nForge V1.0 reasoning level: ${value}. ${text}` : "";
}

/** Add Forge's level to the system prompt without changing the saved conversation. */
export function withForgeThinking(
  messages: Array<Record<string, unknown>>,
  level: string | undefined,
): Array<Record<string, unknown>> {
  const directive = forgeThinkingDirective(level);
  if (!directive) return messages;
  if (messages[0]?.role === "system") {
    return [
      { ...messages[0], content: `${String(messages[0].content ?? "")}${directive}` },
      ...messages.slice(1),
    ];
  }
  return [{ role: "system", content: directive }, ...messages];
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
