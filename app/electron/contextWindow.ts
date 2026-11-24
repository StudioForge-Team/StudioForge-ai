/**
 * Keeps a long conversation inside the model's context window.
 *
 * Providers publish no window size, so the app reacts to the rejection they send instead of
 * guessing a number: the oldest turns are dropped and the same request is retried.
 */

/** The rejection a provider sends when the request is larger than the model's window. */
export function isContextOverflow(detail: string): boolean {
  return /context (length|window)|context_length_exceeded|too many tokens|maximum context|prompt is too long|reduce the length|input length|request too large|maximum number of tokens/i.test(
    detail,
  );
}

const NOTE = "\n\n[Context note] Older messages were trimmed to fit this model's context window. Ask again for anything you still need.";

/**
 * Drops the oldest exchange, keeping the system prompt and the newest messages.
 * A tool result is never left without the assistant call it belongs to, because providers
 * reject that shape. Returns false when there is nothing left to drop.
 */
export function trimOldest(convo: Array<Record<string, unknown>>, keepLast = 6): boolean {
  const start = convo[0]?.role === "system" ? 1 : 0;
  const end = convo.length - keepLast;
  if (end <= start) return false;
  convo.splice(start, end - start);
  // The cut can land between a tool call and its result; both sides must go together.
  while (convo[start]?.role === "tool") convo.splice(start, 1);
  const sys = convo[0];
  if (sys?.role === "system" && typeof sys.content === "string" && !sys.content.includes("[Context note]")) {
    sys.content += NOTE;
  }
  return true;
}
