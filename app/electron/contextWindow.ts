/**
 * Keeps a conversation inside the model's context window.
 *
 * Providers rarely publish the window they enforce, so the app reacts to the rejection they send.
 * Recovery is progressive: first drop old turns, then shorten oversized text and images, and last
 * keep only the newest request plus the newest tool result. Each stage makes the next retry
 * smaller; the user sees a status note instead of a "conversation too long" failure.
 *
 * When the provider publishes a window, `fitConversation` runs before the request. It keeps the
 * chat together far longer: old tool results are cleared first, then old back-and-forth is
 * removed while every user request stays, and only a truly full window drops the oldest requests.
 */

/** The rejection a provider sends when the request is larger than the model's window. */
export function isContextOverflow(detail: string): boolean {
  return /context (?:length|window|size)|context_length_exceeded|too many tokens|maximum context|prompt is too long|payload_too_large|characters max|counting messages and tools|reduce the length|input length|request (?:was )?too large|maximum number of tokens|conversation is too long|message is too long|input is too long|exceeds? (?:the )?(?:model'?s )?(?:available )?(?:maximum |max )?(?:context|window)|too large for this model/i.test(
    detail,
  );
}

const NOTE = "[Context note] Older or oversized parts of this chat were shortened to fit this model's context window. Ask again for anything you still need.";
const FIT_NOTE = "[Context note] To keep this long chat inside the model's context window, older tool results and turns were compacted. Ask again for anything you still need.";
const MESSAGE_LIMITS = [24_000, 12_000, 8_000, 4_000];
const SYSTEM_LIMITS = [Infinity, Infinity, 96_000, 48_000];
/** Code and JSON use more tokens per character than prose; 3.5 is a safe planning figure. */
const CHARS_PER_TOKEN = 3.5;
/** A picture costs roughly this many tokens at the sizes the app sends. */
const IMAGE_TOKENS = 1_500;

type ChatMessage = Record<string, unknown>;

function latestUser(convo: ChatMessage[]): number {
  for (let i = convo.length - 1; i >= 0; i -= 1) {
    if (convo[i]?.role === "user") return i;
  }
  return -1;
}

/** Keep the last one or two user requests, so a correction does not erase the original ask. */
function keepFromUser(convo: ChatMessage[], count = 2): number {
  const users: number[] = [];
  for (let i = convo.length - 1; i >= 0; i -= 1) {
    if (convo[i]?.role === "user") users.push(i);
  }
  if (users.length === 0) return -1;
  return users[Math.min(count, users.length) - 1];
}

function addNote(convo: ChatMessage[]): void {
  const system = convo[0];
  if (system?.role !== "system" || typeof system.content !== "string") return;
  if (!system.content.includes("[Context note]")) system.content = `${system.content}\n\n${NOTE}`;
}

/** Remove a tool result that lost the assistant call it belongs to. */
function removeOrphanTools(convo: ChatMessage[], at: number): void {
  while (convo[at]?.role === "tool") convo.splice(at, 1);
}

/** Shorten one message's string or multimodal content to a character budget. */
function shortenContent(content: unknown, limit: number): { value: unknown; changed: boolean } {
  if (typeof content === "string") {
    if (content.length <= limit) return { value: content, changed: false };
    return {
      value: `${content.slice(0, limit)}\n\n[Content shortened to fit the model's context window.]`,
      changed: true,
    };
  }
  if (!Array.isArray(content)) return { value: content, changed: false };

  let remaining = limit;
  let changed = false;
  const parts: unknown[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== "object") {
      parts.push(raw);
      continue;
    }
    const part = raw as Record<string, unknown>;
    if (part.type === "text" && typeof part.text === "string") {
      const room = Math.max(0, remaining);
      if (part.text.length > room) {
        changed = true;
        parts.push({ ...part, text: `${part.text.slice(0, room)}${room > 0 ? "\n\n[Text shortened to fit the model's context window.]" : "[Text shortened to fit the model's context window.]"}` });
        remaining = 0;
      } else {
        parts.push(part);
        remaining -= part.text.length;
      }
      continue;
    }
    if (part.type === "image_url") {
      const image = part.image_url;
      const url = image && typeof image === "object" ? (image as Record<string, unknown>).url : undefined;
      // A data URL is charged by the model as image tokens, not characters. Keep a small URL
      // only when there is room; an oversized inline image is dropped before the retry.
      if (typeof url === "string" && url.length <= Math.min(remaining, 48_000)) {
        parts.push(part);
        remaining -= url.length;
      } else {
        changed = true;
        parts.push({ type: "text", text: "[Image omitted to fit the model's context window.]" });
      }
      continue;
    }
    parts.push(part);
  }
  return { value: parts, changed };
}

function shortenMessages(convo: ChatMessage[], limit: number): boolean {
  let changed = false;
  for (let i = 0; i < convo.length; i += 1) {
    const message = convo[i];
    if (!message || message.role === "system") continue;
    const result = shortenContent(message.content, limit);
    if (result.changed) {
      convo[i] = { ...message, content: result.value };
      changed = true;
    }
  }
  return changed;
}

function shortenSystem(convo: ChatMessage[], limit: number): boolean {
  const system = convo[0];
  if (system?.role !== "system" || typeof system.content !== "string" || system.content.length <= limit) {
    return false;
  }
  system.content = `${system.content.slice(0, limit)}\n\n[System context shortened to fit the model's context window.]`;
  return true;
}

/** Keep the newest messages after the latest user request, and never leave an orphan tool. */
function trimAfterUser(convo: ChatMessage[], lastUser: number, keep: number): boolean {
  const after = convo.length - lastUser - 1;
  if (after <= keep) return false;
  convo.splice(lastUser + 1, after - keep);
  removeOrphanTools(convo, lastUser + 1);
  return true;
}

/**
 * A rough token count for a request. Four characters per token undercounts code and JSON, so this
 * uses 3.5, adds message overhead and charges each image at a fixed token cost. Overestimating is
 * safe: the chat is compacted a little early instead of being rejected.
 */
export function estimateTokens(convo: ChatMessage[]): number {
  if (!Array.isArray(convo)) return 0;
  let tokens = 0;
  for (const message of convo) {
    tokens += 4;
    const content = message?.content;
    if (typeof content === "string") {
      tokens += content.length / CHARS_PER_TOKEN;
    } else if (Array.isArray(content)) {
      for (const raw of content) {
        if (!raw || typeof raw !== "object") continue;
        const part = raw as Record<string, unknown>;
        if (typeof part.text === "string") tokens += part.text.length / CHARS_PER_TOKEN;
        else if (part.type === "image_url") tokens += IMAGE_TOKENS;
      }
    }
    if (Array.isArray(message?.tool_calls)) {
      try {
        tokens += JSON.stringify(message.tool_calls).length / CHARS_PER_TOKEN;
      } catch {
        tokens += 200;
      }
    }
  }
  return Math.ceil(tokens);
}

/**
 * Replace an old tool result with its head and tail. The head holds the request shape, the tail
 * holds the final error or confirmation, and the middle is the part that fills the window.
 */
function compactToolResults(convo: ChatMessage[], keepRecent: number, head: number, tail = 0): boolean {
  const tools: number[] = [];
  for (let i = 1; i < convo.length; i += 1) {
    if (convo[i]?.role === "tool") tools.push(i);
  }
  const cold = tools.slice(0, Math.max(0, tools.length - keepRecent));
  let changed = false;
  for (const index of cold) {
    const message = convo[index];
    const content = message?.content;
    if (typeof content !== "string" || content.length <= head + tail + 200) continue;
    if (content.includes("the middle was removed from this older tool result")) continue;
    const keptHead = head > 0 ? content.slice(0, head) : "";
    const keptTail = tail > 0 ? content.slice(-tail) : "";
    const note = head > 0 || tail > 0
      ? `\n\n[… ${content.length.toLocaleString()} characters in full; the middle was removed from this older tool result to keep this chat long …]\n\n`
      : `[Older tool result removed to keep this chat long: ${content.length.toLocaleString()} characters.]`;
    convo[index] = { ...message, content: `${keptHead}${note}${keptTail}` };
    changed = true;
  }
  return changed;
}

/** Remove repeated old tool output: the later identical result is still in the window. */
function dedupeToolResults(convo: ChatMessage[]): boolean {
  const seen = new Map<string, number>();
  const protectFrom = Math.max(1, convo.length - 3);
  let changed = false;
  for (let i = 1; i < convo.length; i += 1) {
    const message = convo[i];
    if (message?.role !== "tool" || typeof message.content !== "string" || message.content.length < 400) continue;
    const first = seen.get(message.content);
    if (first === undefined) {
      seen.set(message.content, i);
      continue;
    }
    if (first >= protectFrom) continue;
    // Keep the newer identical result; the older copy is the one that costs space for no news.
    convo[first] = {
      ...convo[first],
      content: "[Same tool result as the later call; duplicate removed to keep this chat long.]",
    };
    seen.set(message.content, i);
    changed = true;
  }
  return changed;
}

/** Drop old screenshots before text: each image costs about 1,500 tokens in every request. */
function dropOldImages(convo: ChatMessage[], keepRecent: number): boolean {
  const images: Array<{ message: number; part: number }> = [];
  for (let i = 1; i < convo.length; i += 1) {
    const content = convo[i]?.content;
    if (!Array.isArray(content)) continue;
    content.forEach((raw, part) => {
      if (raw && typeof raw === "object" && (raw as Record<string, unknown>).type === "image_url") {
        images.push({ message: i, part });
      }
    });
  }
  const cold = images.slice(0, Math.max(0, images.length - keepRecent));
  let changed = false;
  for (const { message, part } of cold) {
    const content = convo[message]?.content;
    if (!Array.isArray(content)) continue;
    const next = [...content];
    next[part] = { type: "text", text: "[Earlier image removed to keep this chat long.]" };
    convo[message] = { ...convo[message], content: next };
    changed = true;
  }
  return changed;
}

/** Adjacent user turns are valid JSON, but not every host accepts them; merge the plain ones. */
function mergeAdjacentUsers(convo: ChatMessage[], start: number): boolean {
  let changed = false;
  for (let i = convo.length - 1; i > start; i -= 1) {
    const current = convo[i];
    const previous = convo[i - 1];
    if (current?.role !== "user" || previous?.role !== "user") continue;
    if (typeof current.content === "string" && typeof previous.content === "string") {
      convo[i - 1] = { ...previous, content: `${previous.content}\n\n${current.content}` };
    } else {
      const previousParts = Array.isArray(previous.content)
        ? previous.content
        : typeof previous.content === "string"
          ? [{ type: "text", text: previous.content }]
          : null;
      const currentParts = Array.isArray(current.content)
        ? current.content
        : typeof current.content === "string"
          ? [{ type: "text", text: current.content }]
          : null;
      if (!previousParts || !currentParts) continue;
      convo[i - 1] = {
        ...previous,
        content: [...previousParts, { type: "text", text: "\n\n" }, ...currentParts],
      };
    }
    convo.splice(i, 1);
    changed = true;
  }
  return changed;
}

type ToolCallNote = { name: string; summary: string };

/** A short "path=…" or "className=…" that tells the reader what a tool call was aimed at. */
function argumentSummary(raw: unknown): string {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return raw.trim().replace(/\s+/g, " ").slice(0, 80);
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return "";
  const args = value as Record<string, unknown>;
  const preferred = ["path", "scriptPath", "file", "className", "instance", "target", "script", "name", "title", "prompt", "query"];
  for (const key of preferred) {
    const candidate = args[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return `${key}=${candidate.trim().replace(/\s+/g, " ").slice(0, 80)}`;
    }
  }
  for (const [key, candidate] of Object.entries(args)) {
    if (typeof candidate === "string" && candidate.trim()) {
      return `${key}=${candidate.trim().replace(/\s+/g, " ").slice(0, 80)}`;
    }
  }
  return "";
}

/** Map each tool call id to its name and target, so a later tool result can name its work. */
function toolCallIndex(convo: ChatMessage[]): Map<string, ToolCallNote> {
  const index = new Map<string, ToolCallNote>();
  for (const message of convo) {
    if (message?.role !== "assistant" || !Array.isArray(message.tool_calls)) continue;
    for (const raw of message.tool_calls) {
      if (!raw || typeof raw !== "object") continue;
      const call = raw as Record<string, unknown>;
      const fn = call.function && typeof call.function === "object"
        ? call.function as Record<string, unknown>
        : undefined;
      const name = typeof fn?.name === "string" ? fn.name : "";
      const id = typeof call.id === "string" ? call.id : "";
      if (!name || !id) continue;
      index.set(id, { name, summary: argumentSummary(fn?.arguments) });
    }
  }
  return index;
}

/**
 * Short lines for work that is about to leave the window. A tool call keeps its name and target;
 * a tool result keeps its failure line, searched at the head and at the tail, plus a short
 * confirmation for a work tool. This is what makes a long chat remember what it built.
 */
function outcomeLines(message: ChatMessage, calls: Map<string, ToolCallNote>): string[] {
  if (message?.role === "assistant") {
    const lines: string[] = [];
    const text = typeof message.content === "string" ? message.content.trim().replace(/\s+/g, " ") : "";
    if (text) lines.push(text.slice(0, 200));
    if (Array.isArray(message.tool_calls)) {
      const seen = new Set<string>();
      for (const raw of message.tool_calls) {
        if (!raw || typeof raw !== "object") continue;
        const call = raw as Record<string, unknown>;
        const fn = call.function && typeof call.function === "object"
          ? call.function as Record<string, unknown>
          : undefined;
        const id = typeof call.id === "string" ? call.id : "";
        const note = id ? calls.get(id) : undefined;
        const name = note?.name ?? (typeof fn?.name === "string" ? fn.name : "");
        if (!name) continue;
        const summary = note?.summary || argumentSummary(fn?.arguments);
        const line = `Called ${name}${summary ? ` (${summary})` : ""}`;
        if (!seen.has(line)) {
          seen.add(line);
          lines.push(line);
        }
      }
    }
    return lines;
  }
  if (message?.role !== "tool") return [];
  const id = typeof message.tool_call_id === "string" ? message.tool_call_id : "";
  const name = calls.get(id)?.name ?? "tool";
  const content = typeof message.content === "string" ? message.content : "";
  if (!content) return [];
  // A failure may sit at the very end of a 30K result; scan both ends before giving up on it.
  const head = content.slice(0, 1_500);
  const tail = content.length > 1_500 ? content.slice(-2_500) : "";
  const failure = `${head}\n${tail}`.split("\n").find((line) => /\b(error|failed|failure|exception|traceback|assertion)\b/i.test(line));
  if (failure) return [`${name} failed: ${failure.trim().replace(/\s+/g, " ").slice(0, 160)}`];
  if (/(write|edit|insert|build|delete|rename|replace|generate|create|update|set)/i.test(name)) {
    return [`${name}: ${content.trim().replace(/\s+/g, " ").slice(0, 140)}`];
  }
  return [];
}

/**
 * Drop old assistant and tool chatter while keeping every user request word for word. This is the
 * main long-chat move: a tool loop can be thousands of messages, but the user's asks are small.
 * A short line per dropped outcome goes into the system recap, so the chat remembers its work.
 */
function trimIntermediate(convo: ChatMessage[], keepUsers: number, recap: string[], calls: Map<string, ToolCallNote>): boolean {
  const start = convo[0]?.role === "system" ? 1 : 0;
  const at = keepFromUser(convo, keepUsers);
  if (at <= start) return false;
  let changed = false;
  for (let i = at - 1; i >= start; i -= 1) {
    const message = convo[i];
    if (message?.role === "user") continue;
    recap.push(...outcomeLines(message, calls));
    convo.splice(i, 1);
    changed = true;
  }
  if (changed) mergeAdjacentUsers(convo, start);
  return changed;
}

/** Shorten old non-tool messages, leaving the newest turns untouched for the current task. */
function shortenOlder(convo: ChatMessage[], keepRecent: number, limit: number): boolean {
  const start = convo[0]?.role === "system" ? 1 : 0;
  const end = Math.max(start, convo.length - keepRecent);
  let changed = false;
  for (let i = start; i < end; i += 1) {
    const message = convo[i];
    if (!message || message.role === "system" || message.role === "tool") continue;
    const result = shortenContent(message.content, limit);
    if (result.changed) {
      convo[i] = { ...message, content: result.value };
      changed = true;
    }
  }
  return changed;
}

/**
 * Remove everything before the kept user requests and keep a short record of what was asked.
 * The record goes into the system prompt, so a very long build still remembers its first goal.
 */
function trimBeforeUser(convo: ChatMessage[], keepUsers: number, digest: string[], recap: string[], calls: Map<string, ToolCallNote>): boolean {
  const start = convo[0]?.role === "system" ? 1 : 0;
  const at = keepFromUser(convo, keepUsers);
  if (at <= start) return false;
  for (let i = start; i < at; i += 1) {
    const message = convo[i];
    if (message?.role === "user" && typeof message.content === "string") {
      const text = message.content.trim().replace(/\s+/g, " ");
      if (text) digest.push(text.slice(0, 240));
      continue;
    }
    recap.push(...outcomeLines(message, calls));
  }
  convo.splice(start, at - start);
  return true;
}

/**
 * Last resort: shorten the newest messages to the room left after the system prompt and the other
 * messages, then shorten the system prompt itself only when it alone eats the budget. A fixed
 * half-budget limit used to leave a long pasted script with a system prompt over the window.
 */
function shortenTail(convo: ChatMessage[], budget: number): boolean {
  const start = convo[0]?.role === "system" ? 1 : 0;
  const cost = (message: ChatMessage | undefined) => estimateTokens(message ? [message] : []);
  let changed = false;
  for (let i = convo.length - 1; i >= start && estimateTokens(convo) > budget; i -= 1) {
    const message = convo[i];
    if (!message) continue;
    const remaining = budget - (estimateTokens(convo) - cost(message));
    // Leave room for the 54-character shortening suffix and the per-message overhead.
    const room = Math.max(200, fitCharsForTokens(Math.max(32, remaining)) - 120);
    const result = shortenContent(message.content, room);
    if (result.changed && result.value !== message.content) {
      convo[i] = { ...message, content: result.value };
      changed = true;
    }
  }
  const system = convo[0];
  if (system?.role === "system" && estimateTokens(convo) > budget) {
    const remaining = budget - (estimateTokens(convo) - cost(system));
    if (remaining > 0) {
      const result = shortenContent(system.content, Math.max(200, fitCharsForTokens(remaining) - 120));
      if (result.changed && result.value !== system.content) {
        convo[0] = { ...system, content: result.value };
        changed = true;
      }
    }
  }
  return changed;
}

/** Add the compaction note once, plus a short record of the dropped asks and outcomes. */
function addFitNote(convo: ChatMessage[], digest: string[], recap: string[]): void {
  const system = convo[0];
  if (system?.role !== "system") return;
  const current = system.content;
  if (typeof current !== "string") return;
  let content = current;
  if (!content.includes("[Context note]")) content = `${content}\n\n${FIT_NOTE}`;
  if (digest.length > 0 && !content.includes("[Earlier requests]")) {
    const record = [...new Set(digest)].join(" | ").slice(0, 2_400);
    if (record) content = `${content}\n\n[Earlier requests] ${record}`;
  }
  // Roll the work record forward: a later compaction must not erase the first one.
  const marker = "\n\n[Earlier work] ";
  const at = content.indexOf(marker);
  const base = at >= 0 ? content.slice(0, at) : content;
  const previous = at >= 0 ? content.slice(at + marker.length).split(" | ") : [];
  const lines = [...new Set([...previous, ...recap])].filter(Boolean).slice(-12);
  if (lines.length > 0) content = `${base}${marker}${lines.join(" | ").slice(0, 2_800)}`;
  system.content = content;
}

export type FitOptions = {
  /** Tokens held back for the reply. Defaults to 10% of the window, between 8K and 64K. */
  reserveTokens?: number;
  /** Compact until the request fits this many tokens instead of window minus reserve. */
  targetTokens?: number;
  /** Tokens the request spends outside the messages, such as the tool schemas. */
  extraTokens?: number;
};

/** Token cost of a JSON payload such as the tool definitions sent with every request. */
export function estimateJsonTokens(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0;
  } catch {
    return 0;
  }
}

/** Character room equal to a token budget under the same estimate that fitConversation uses. */
export function fitCharsForTokens(tokens: number): number {
  return Number.isFinite(tokens) ? Math.max(0, Math.floor(tokens * CHARS_PER_TOKEN)) : 0;
}

/**
 * The message budget that fitConversation allows for a window. Callers that decide whether old
 * chat needs a memory block use this same budget, so they trigger before the real trim point.
 */
export function fitBudgetTokens(
  contextWindow: number | undefined,
  options: Pick<FitOptions, "reserveTokens" | "targetTokens" | "extraTokens"> = {},
): number {
  const window = Math.floor(Number(contextWindow));
  if (!Number.isFinite(window) || window < 4_096) return Number.POSITIVE_INFINITY;
  // Leave a tenth of the window for the reply (8K–64K), so a long reasoning answer cannot push
  // the request over the limit after the messages already fit.
  const reserve = options.reserveTokens ?? Math.min(65_536, Math.max(8_192, Math.round(window * 0.1)));
  // The budget covers the messages only; the tool schemas are charged separately.
  return Math.max(2_048, Math.floor((options.targetTokens ?? window - reserve) - (options.extraTokens ?? 0)));
}

/**
 * Fit one request inside a published context window. Returns false when the request already fits
 * or the window is unknown. The system prompt is preserved; the newest turns are protected until
 * every cheaper cut has been made. Safe to call before every round: it does nothing when it fits.
 */
export function fitConversation(
  convo: ChatMessage[],
  contextWindow: number | undefined,
  options: FitOptions = {},
): boolean {
  if (!Array.isArray(convo) || convo.length < 2) return false;
  const window = Math.floor(Number(contextWindow));
  if (!Number.isFinite(window) || window < 4_096) return false;
  const budget = fitBudgetTokens(window, options);
  if (estimateTokens(convo) <= budget) return false;

  const digest: string[] = [];
  const recap: string[] = [];
  const calls = toolCallIndex(convo);
  let changed = false;
  const steps: Array<() => boolean> = [
    () => dedupeToolResults(convo),
    () => compactToolResults(convo, 6, 20_000, 2_000),
    () => dropOldImages(convo, 4),
    () => trimIntermediate(convo, 6, recap, calls),
    () => compactToolResults(convo, 4, 8_000, 1_500),
    () => shortenOlder(convo, 8, 32_000),
    () => trimIntermediate(convo, 4, recap, calls),
    () => trimBeforeUser(convo, 4, digest, recap, calls),
    () => compactToolResults(convo, 2, 2_000, 1_000),
    () => shortenOlder(convo, 4, 12_000),
    () => trimBeforeUser(convo, 2, digest, recap, calls),
    () => compactToolResults(convo, 1, 500, 500),
    () => shortenSystem(convo, 96_000),
    () => shortenSystem(convo, 48_000),
  ];
  for (const step of steps) {
    if (estimateTokens(convo) <= budget) break;
    changed = step() || changed;
  }
  if (changed) addFitNote(convo, digest, recap);
  // The note and the digest cost tokens too. Trim the newest messages, and the system prompt when
  // it is the culprit, until the fitted request really is inside the budget.
  for (let pass = 0; pass < 3 && estimateTokens(convo) > budget; pass += 1) {
    if (!shortenTail(convo, budget)) break;
    changed = true;
  }
  return changed;
}

/**
 * Make one progressive cut. `level` is the retry stage: old context, oversized parts, the system
 * prompt, then everything except the newest request and tool result. Returns false when this
 * stage had nothing left to change, so the caller can try the next stage.
 */
export function shrinkConversation(convo: ChatMessage[], level = 0): boolean {
  if (!Array.isArray(convo) || convo.length === 0) return false;
  const start = convo[0]?.role === "system" ? 1 : 0;
  const limit = MESSAGE_LIMITS[Math.min(Math.max(level, 0), MESSAGE_LIMITS.length - 1)];
  let changed = false;

  if (level <= 0) {
    const firstKeptUser = keepFromUser(convo, 2);
    // Keep the last two user requests when possible: a tool-loop correction must not erase the
    // original request. Everything before them is older conversation and can go first.
    if (firstKeptUser > start) {
      convo.splice(start, firstKeptUser - start);
      changed = true;
    }
  }
  if (level >= MESSAGE_LIMITS.length) return false;

  if (level >= 2) changed = shortenSystem(convo, SYSTEM_LIMITS[level]) || changed;
  changed = shortenMessages(convo, limit) || changed;

  const user = latestUser(convo);
  if (user >= 0) {
    const tailIsTool = convo[convo.length - 1]?.role === "tool";
    const keepAfter = level <= 0
      ? Number.POSITIVE_INFINITY
      : level === 1
        ? 4
        : level === 2
          ? 2
          : tailIsTool
            ? 2
            : 1;
    if (Number.isFinite(keepAfter)) changed = trimAfterUser(convo, user, keepAfter) || changed;
    if (level >= MESSAGE_LIMITS.length - 1) {
      // The final stage keeps only the newest request and the newest result. If the result is a
      // tool message, its assistant call must stay with it or the provider rejects the shape.
      const tail = convo[convo.length - 1];
      const keep = tail?.role === "tool" ? 2 : 1;
      const startOfTail = Math.max(user + 1, convo.length - keep);
      if (startOfTail > user + 1) {
        convo.splice(user + 1, startOfTail - (user + 1));
        changed = true;
      }
      removeOrphanTools(convo, user + 1);
    }
  }

  if (changed) addNote(convo);
  return changed;
}
