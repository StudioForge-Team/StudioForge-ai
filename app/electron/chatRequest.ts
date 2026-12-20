import type { ReasoningCapability } from "./modelList";
import { effortToSend } from "./reasoning";

/**
 * Everything that affects the JSON body of one chat request. The main process passes the same
 * conversation and settings it sends; tests can parse the result and inspect the real field.
 */
export type ChatSampling = {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  repeat_penalty?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  max_tokens?: number;
};

export type ChatRequestBody = {
  model: string;
  messages: Array<Record<string, unknown>>;
  stream: boolean;
  /** Include stream_options only when the request is streamed. */
  includeUsage?: boolean;
  /** False after a server rejected optional reasoning fields. */
  includeReasoning?: boolean;
  reasoning?: ReasoningCapability;
  thinking?: string;
  toolDefs?: Array<Record<string, unknown>>;
  /** Optional sampling controls for compatible endpoints; never replaces the route fields. */
  sampling?: ChatSampling;
};

const SAMPLING_KEYS: Array<keyof ChatSampling> = [
  "temperature", "top_p", "top_k", "repeat_penalty", "frequency_penalty", "presence_penalty", "max_tokens",
];

/**
 * The one request shape the app posts. Keeping this pure means a test exercises the field the
 * provider receives, not a separate copy of the rule.
 */
export function buildChatRequestBody(input: ChatRequestBody): string {
  const effort = input.includeReasoning === false
    ? undefined
    : effortToSend(input.reasoning, input.thinking);
  const body: Record<string, unknown> = {
    model: input.model,
    messages: input.messages,
    stream: input.stream,
    ...(input.includeUsage && input.stream ? { stream_options: { include_usage: true } } : {}),
    ...(effort ? { reasoning_effort: effort } : {}),
    ...(input.toolDefs?.length ? { tools: input.toolDefs, tool_choice: "auto" } : {}),
  };
  if (input.sampling) {
    for (const key of SAMPLING_KEYS) {
      const value = input.sampling[key];
      if (typeof value === "number" && Number.isFinite(value)) body[key] = value;
    }
  }
  return JSON.stringify(body);
}
