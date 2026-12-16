import type { ReasoningCapability } from "./modelList";
import { ProviderBusyError } from "./providerRetry";

/**
 * Forge V1.0's app-level model identity. The app owns the model id, prompt and thinking policy.
 * Replies run through the small local code model on this PC. No chat request leaves the PC.
 */
export const FORGE_CHAT_PROVIDER = "forge";
export const FORGE_CHAT_MODEL = "forge-ai-v1.0";
export const FORGE_CHAT_NAME = "Forge V1.0";
export const FORGE_CHAT_BASE_URL = "http://127.0.0.1:11435/v1";
export const FORGE_CHAT_CONTEXT = 5_000_000;
export const FORGE_CHAT_REQUEST_CONTEXT = 16_384;

export const FORGE_CHAT_REASONING: ReasoningCapability = {
  supported: true,
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  defaultEffort: "high",
  source: "model",
  note: `Every level is available for ${FORGE_CHAT_NAME}. A level the local engine lacks is sent at its nearest level; Auto lets ${FORGE_CHAT_NAME} decide.`,
};

/**
 * The one local engine behind Forge V1.0. Settings names it so the engine is verifiable; its
 * provider id and URL stay implementation details and never appear in a reply.
 */
export const FORGE_TRANSPORT = {
  providerId: "forge",
  baseUrl: FORGE_CHAT_BASE_URL,
  model: "qwen2.5-coder-1.5b-instruct",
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

export const FORGE_CHAT_VOICE = `Forge AI voice:
- Talk like a skilled Roblox developer beside the user: direct, warm and practical.
- Start with the result or the next action. No corporate filler and no "as an AI".
- Use short sentences. Explain a term once when the user may not know it.

Forge answer rules:
- For a build request, state the server/client split before the code.
- For a full code answer, name the script type and its parent service. Give a complete Luau example, not a fake placeholder.
- The server owns health, currency, inventory, saves and round state. The client owns input, camera and view-only UI.
- Validate every remote argument and rate-limit repeatable actions. Never trust a client price, hit or reward.
- Use current APIs: task.wait, task.spawn, task.delay, workspace:GetServerTimeNow and server-side DataStore calls. Do not use deprecated wait, spawn or delay.
- Reference examples are separate answers. Use the one that matches the request; do not splice a client block from another example.
- Wrap a DataStore or web call in pcall. Include one test that proves the behavior.
- For a plan, give the goal, the core loop, the server state, the first milestone and what to verify.
- If a fact is unknown, say it. Never claim a Studio change, test or training result that did not happen.`;

export function isForgeProvider(providerId: unknown): boolean {
  return providerId === FORGE_CHAT_PROVIDER;
}

/** Forge busy always shows the same 30s card, even when the provider gives no wait value. */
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

/** Forge owns its effort ladder; the transport receives this instruction when it has no levels. */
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
