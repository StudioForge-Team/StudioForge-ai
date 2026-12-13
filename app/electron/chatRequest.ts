import type { ReasoningCapability } from "./modelList";
import { effortToSend } from "./reasoning";

/**
 * Everything that affects the JSON body of one chat request. The main process passes the same
 * conversation and settings it sends; tests can parse the result and inspect the real field.
 */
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
};

/**
 * The one request shape the app posts. Keeping this pure means a test exercises the field the
 * provider receives, not a separate copy of the rule.
 */
export function buildChatRequestBody(input: ChatRequestBody): string {
  const effort = input.includeReasoning === false
    ? undefined
    : effortToSend(input.reasoning, input.thinking);
  return JSON.stringify({
    model: input.model,
    messages: input.messages,
    stream: input.stream,
    ...(input.includeUsage && input.stream ? { stream_options: { include_usage: true } } : {}),
    ...(effort ? { reasoning_effort: effort } : {}),
    ...(input.toolDefs?.length ? { tools: input.toolDefs, tool_choice: "auto" } : {}),
  });
}
