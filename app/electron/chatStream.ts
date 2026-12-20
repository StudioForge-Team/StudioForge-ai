import { normalizeToolName } from "./toolCallText";

export type StreamedToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type StreamResult = {
  text: string;
  reasoning: string;
  toolCalls: StreamedToolCall[];
  /** The provider stopped at its output limit; the text is a valid partial reply. */
  truncated?: boolean;
  /** The model the provider says actually served the reply, when it reports one. */
  model?: string;
};

/** Finish reasons that mean the reply ended normally enough to use its tool calls. */
const COMPLETE_FINISH_REASONS = ["stop", "tool_calls", "function_call"];
/** Providers use either name for a normal output-limit stop. */
const TRUNCATED_FINISH_REASONS = ["length", "max_tokens"];

/** How long a provider may stay silent after the response starts before the stream is abandoned. */
export const CHAT_STREAM_IDLE_MS = 60_000;
/** How long a provider may hold a stream open without producing any reply progress. */
export const CHAT_STREAM_PROGRESS_MS = 120_000;
/**
 * After a finish reason, wait briefly for a trailing usage event and DONE, then close. Text and
 * tool calls are complete at the finish reason, so a short wait cuts tail latency with no answer loss.
 */
export const CHAT_STREAM_COMPLETION_DRAIN_MS = 1_000;

/** A provider kept the connection alive but stopped making progress on the reply. */
export class StreamStallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StreamStallError";
  }
}

/** A native tool call arrived without a usable function name, so it was never executed. */
export class IncompleteToolCallError extends Error {
  constructor(message = "The model returned an incomplete tool call. No pending tools were run.") {
    super(message);
    this.name = "IncompleteToolCallError";
  }
}

/** A round produced only hidden reasoning, or nothing visible, so the user received no answer. */
export class EmptyReplyError extends Error {
  readonly reasoningOnly: boolean;
  constructor(reasoning: string) {
    const reasoningOnly = Boolean(reasoning.trim());
    super(
      reasoningOnly
        ? "The model returned only hidden reasoning and no visible answer or tool call; nothing was run in Studio."
        : "The model returned no visible answer or tool call; nothing was run in Studio.",
    );
    this.name = "EmptyReplyError";
    this.reasoningOnly = reasoningOnly;
  }
}

/** A turn must contain either visible text or a tool call; reasoning alone is not an answer. */
export function requireVisibleReply(result: StreamResult): StreamResult {
  if (result.toolCalls.length > 0 || result.text.trim()) return result;
  throw new EmptyReplyError(result.reasoning);
}

/** Wait for one chunk, but never forever: a provider can keep a stream open with no data. */
async function readWithIdle(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (!Number.isFinite(idleMs) || idleMs <= 0) return reader.read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new StreamStallError(`The model stopped sending data for ${Math.round(idleMs / 1000)} seconds; no pending tools were run. Try again or switch to a faster model.`)),
          idleMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Parse a completed OpenAI-compatible response, used as a non-streaming recovery path. */
export function readChatCompletion(payload: any, send: (payload: object) => void, allowedTools?: Set<string>): StreamResult {
  if (payload?.error) {
    const detail = typeof payload.error === "string" ? payload.error : payload.error.message;
    throw new Error(`The model request failed${typeof detail === "string" ? `: ${detail}` : "."} No pending tools were run.`);
  }
  const choice = payload?.choices?.[0];
  if (!choice || typeof choice !== "object") {
    throw new Error("The model returned no completion choices. No pending tools were run.");
  }
  const message = choice.message ?? {};
  const text = typeof message.content === "string"
    ? message.content
    : Array.isArray(message.content)
      ? message.content.map((part: any) => typeof part?.text === "string" ? part.text : "").join("")
      : "";
  const reasoning = typeof (message.reasoning_content ?? message.reasoning) === "string"
    ? (message.reasoning_content ?? message.reasoning)
    : "";
  if (reasoning) send({ type: "reasoning", text: reasoning });
  if (text) send({ type: "delta", text });

  const toolCalls: StreamedToolCall[] = Array.isArray(message.tool_calls)
    ? message.tool_calls.map((call: any, index: number) => ({
        id: typeof call?.id === "string" ? call.id : `completion_${index}`,
        type: "function" as const,
        function: {
          name: typeof call?.function?.name === "string" ? call.function.name.trim() : "",
          arguments: typeof call?.function?.arguments === "string"
            ? call.function.arguments
            : JSON.stringify(call?.function?.arguments ?? {}),
        },
      }))
    : [];
  if (toolCalls.some((call) => !call.function.name)) {
    throw new IncompleteToolCallError();
  }
  if (choice.finish_reason === "tool_calls" && toolCalls.length === 0 && !text.trim()) {
    throw new IncompleteToolCallError("The model returned an incomplete tool call: it finished with a tool-call marker but sent no call; no pending tools were run.");
  }
  if (allowedTools) {
    for (const call of toolCalls) {
      const normalized = normalizeToolName(call.function.name, allowedTools);
      if (normalized) call.function.name = normalized;
    }
  }
  const finishReason = choice.finish_reason;
  // An output-limit stop with no tool calls is a normal partial answer, not a failed request.
  // Tool calls are still rejected because their arguments may be incomplete.
  const truncated = TRUNCATED_FINISH_REASONS.includes(finishReason) && toolCalls.length === 0;
  if (typeof finishReason === "string" && !COMPLETE_FINISH_REASONS.includes(finishReason) && !truncated) {
    throw new Error(`The model stopped with finish reason ${finishReason}. No pending tools were run.`);
  }
  if (payload?.usage) send({ type: "usage", usage: payload.usage });
  const servedModel = typeof payload?.model === "string" ? payload.model.trim() : "";
  return { text, reasoning, toolCalls, ...(truncated ? { truncated: true } : {}), ...(servedModel ? { model: servedModel } : {}) };
}

/** Streaming failures that a provider's ordinary completion response can recover from. */
export async function streamWithCompletionFallback(
  streaming: () => Promise<StreamResult>,
  fallback: (streamError: unknown) => Promise<unknown>,
  send: (payload: object) => void,
  allowedTools?: Set<string>,
): Promise<StreamResult> {
  try {
    return await streaming();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Some gateways fail while emitting streaming usage metadata even though their ordinary
    // completion path is healthy. Those are transport/shape failures, not model failures.
    if (/list index out of range|index out of bounds|terminal usage|omitted terminal/i.test(message) === false) throw err;
    // The first stream may already have emitted partial text; remove it before the replacement reply.
    send({ type: "retract" });
    return readChatCompletion(await fallback(err), send, allowedTools);
  }
}

/** Parse OpenAI-compatible SSE without treating an interrupted response as a finished turn. */
export async function readChatStream(
  body: ReadableStream<Uint8Array>,
  send: (payload: object) => void,
  allowedTools?: Set<string>,
  idleMs: number = CHAT_STREAM_IDLE_MS,
  progressMs: number = CHAT_STREAM_PROGRESS_MS,
  completionDrainMs: number = CHAT_STREAM_COMPLETION_DRAIN_MS,
): Promise<StreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let reasoning = "";
  let completed = false;
  let completedAt = 0;
  let finishReason: string | null = null;
  let servedModel = "";
  let lastProgressAt = Date.now();
  // Some compatible gateways mark the stream finished on an early event, then keep sending the
  // answer. A new piece of text is real progress, so restart the short drain window.
  const noteProgress = () => {
    lastProgressAt = Date.now();
    if (completedAt) completedAt = Date.now();
  };
  const calls = new Map<number, StreamedToolCall>();
  // Some models write their thinking inside the reply as <think>…</think>. That belongs in the
  // reasoning channel, not the chat, so the tags are routed here as the text streams in.
  const THINK_TAGS: Array<{ tag: string; open: boolean }> = [
    { tag: "<think>", open: true },
    { tag: "<thinking>", open: true },
    { tag: "</think>", open: false },
    { tag: "</thinking>", open: false },
    // gpt-oss style channels: the analysis channel is reasoning; the final channel and <|end|> close it.
    { tag: "<|channel|>analysis<|message|>", open: true },
    { tag: "<|channel|>final<|message|>", open: false },
    { tag: "<|end|>", open: false },
  ];
  const MAX_TAG = Math.max(...THINK_TAGS.map((t) => t.tag.length));
  let inThink = false;
  let pending = "";
  const emit = (piece: string) => {
    if (!piece) return;
    if (inThink) {
      reasoning += piece;
      send({ type: "reasoning", text: piece });
    } else {
      text += piece;
      send({ type: "delta", text: piece });
    }
  };
  // Length of the longest tail of `s` that could be the start of a think tag, so it waits for the next chunk.
  const partialTagTail = (s: string): number => {
    const lower = s.toLowerCase();
    for (let k = Math.min(lower.length, MAX_TAG - 1); k > 0; k--) {
      const tail = lower.slice(-k);
      if (THINK_TAGS.some(({ tag }) => tag.startsWith(tail))) return k;
    }
    return 0;
  };
  const route = (chunk: string, final: boolean) => {
    let input = pending + chunk;
    pending = "";
    while (input) {
      const lower = input.toLowerCase();
      let at = -1;
      let hit: { tag: string; open: boolean } | null = null;
      for (const t of THINK_TAGS) {
        const i = lower.indexOf(t.tag);
        if (i >= 0 && (at < 0 || i < at)) {
          at = i;
          hit = t;
        }
      }
      if (at >= 0 && hit) {
        emit(input.slice(0, at));
        inThink = hit.open;
        input = input.slice(at + hit.tag.length);
        continue;
      }
      const hold = final ? 0 : partialTagTail(input);
      if (hold) pending = input.slice(input.length - hold);
      emit(input.slice(0, input.length - hold));
      input = "";
    }
  };

  const consume = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === "[DONE]") {
      completed = true;
      completedAt = completedAt || Date.now();
      return;
    }
    let event: any;
    try {
      event = JSON.parse(data);
    } catch {
      throw new Error("The model returned invalid streaming data; the response is incomplete and no pending tools were run.");
    }
    if (event?.error) {
      const detail = typeof event.error === "string" ? event.error : event.error.message;
      throw new Error(`The model stream failed${typeof detail === "string" ? `: ${detail}` : "."} No pending tools were run.`);
    }
    if (!servedModel && typeof event?.model === "string" && event.model.trim()) servedModel = event.model.trim();
    const choice = event?.choices?.[0];
    if (typeof choice?.finish_reason === "string") {
      finishReason = choice.finish_reason;
      completed = true;
      completedAt = completedAt || Date.now();
    }
    const delta = choice?.delta;
    if (typeof delta?.content === "string" && delta.content) {
      noteProgress();
      route(delta.content, false);
    }
    const thought = delta?.reasoning_content ?? delta?.reasoning;
    if (typeof thought === "string" && thought) {
      noteProgress();
      reasoning += thought;
      send({ type: "reasoning", text: thought });
    }
    if (Array.isArray(delta?.tool_calls)) {
      if (delta.tool_calls.length > 0) noteProgress();
      for (const call of delta.tool_calls) {
        if (!Number.isInteger(call.index) || call.index < 0) throw new Error("The model returned an invalid tool call; no pending tools were run.");
        const current = calls.get(call.index) ?? { id: "", type: "function" as const, function: { name: "", arguments: "" } };
        if (typeof call.id === "string" && call.id) {
          if (!current.id || call.id.startsWith(current.id)) current.id = call.id;
          else if (!current.id.startsWith(call.id)) current.id += call.id;
        }
        if (typeof call.function?.name === "string") current.function.name += call.function.name;
        if (typeof call.function?.arguments === "string") current.function.arguments += call.function.arguments;
        calls.set(call.index, current);
      }
    }
    if (event?.usage) send({ type: "usage", usage: event.usage });
  };

  try {
    for (;;) {
      // A finish reason is a complete reply. Keep a short window open for a trailing usage
      // event and [DONE], but never let a provider hold the turn open with keepalives.
      if (completedAt && Date.now() - completedAt >= completionDrainMs) break;
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        const remaining = completedAt ? Math.max(1, completionDrainMs - (Date.now() - completedAt)) : idleMs;
        chunk = await readWithIdle(reader, remaining);
      } catch (err) {
        if (completedAt) break;
        throw err;
      }
      const { done, value } = chunk;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trimEnd();
        buffer = buffer.slice(newline + 1);
        consume(line);
      }
      // A gateway can keep sending comments, blank events or usage-only chunks after the real
      // answer has stopped. Raw bytes are not progress; text, reasoning or a tool call is.
      if (!completed && Number.isFinite(progressMs) && progressMs > 0 && Date.now() - lastProgressAt >= progressMs) {
        throw new StreamStallError(
          `The model kept the stream open for ${Math.round(progressMs / 1000)} seconds without sending a reply or a tool call; no pending tools were run. Try again or switch to a faster model.`,
        );
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) consume(buffer.trimEnd());
    // Anything held back as a possible tag prefix was ordinary text after all.
    route("", true);
    if (!completed) throw new Error("The model stream ended before completion; no pending tools were run. Retry or continue the request.");
    // A channel marker can be glued onto the name; normalize only to an exact advertised tool.
    const toolCalls = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, call]) => {
        const rawName = call.function.name.replace(/<\|[\s\S]*$/, "").trim();
        const name = allowedTools ? normalizeToolName(rawName, allowedTools) ?? rawName : rawName;
        return { ...call, function: { ...call.function, name } };
      });
    if (toolCalls.some((call) => !call.function.name)) {
      throw new IncompleteToolCallError("The model returned an incomplete tool call; no pending tools were run.");
    }
    if (finishReason === "tool_calls" && toolCalls.length === 0 && !text.trim()) {
      throw new IncompleteToolCallError("The model returned an incomplete tool call: it finished with a tool-call marker but sent no call; no pending tools were run.");
    }
    // An output-limit stop is common on free models and is recoverable: return the partial
    // reply so the turn can continue it. Never execute tool calls from a truncated response.
    const truncated = typeof finishReason === "string" && TRUNCATED_FINISH_REASONS.includes(finishReason) && toolCalls.length === 0;
    if (finishReason && !COMPLETE_FINISH_REASONS.includes(finishReason) && !truncated) {
      throw new Error(`The model stopped with finish reason ${finishReason}; its response may be incomplete and no pending tools were run.`);
    }
    return { text, reasoning, toolCalls, ...(truncated ? { truncated: true } : {}), ...(servedModel ? { model: servedModel } : {}) };
  } finally {
    try {
      // A timed-out read is still pending; cancel first so releasing the lock cannot throw.
      await reader.cancel();
    } catch {
      // The stream may already be closed or errored.
    }
    reader.releaseLock();
  }
}
