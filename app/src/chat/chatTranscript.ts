import { ASSISTANT_NAME } from "./assistantIdentity";

/**
 * Pure transcript helpers shared by the chat UI and its tests. Search covers answers, reasoning,
 * failures, attachment names and tool records, not only the visible answer text.
 */
export type TranscriptTool = {
  id?: string;
  name: string;
  label?: string;
  detail?: string;
};
export type TranscriptMessage = {
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  errorMessage?: string;
  image?: { name: string };
  tools?: TranscriptTool[];
};

export function messageSearchText(message: TranscriptMessage): string {
  return [
    message.content,
    message.reasoning ?? "",
    message.errorMessage ?? "",
    message.image?.name ?? "",
    ...(message.tools ?? []).map((tool) => `${tool.label ?? ""} ${tool.name} ${tool.detail ?? ""}`),
  ].join("\n").toLowerCase();
}

export type FindField = "reply" | "reasoning" | "failure" | "attachment" | "tool";

/** Anything a restored transcript can carry that a dead turn may have left open. */
export type RecoverableMessage = {
  role: "user" | "assistant";
  stopped?: boolean;
  endedAt?: number;
  tools?: Array<{ status: "running" | "ok" | "failed"; detail?: string; endedAt?: number }>;
};

/**
 * Close turns and tool runs that were still marked running when the app stopped. Cloud rows and
 * locally saved chats both go through this so a restored transcript never shows a forever spinner.
 */
export function recoverStoredMessages<T extends RecoverableMessage>(messages: T[], now = Date.now()): T[] {
  return messages.map((message, index) => {
    if (message.role !== "assistant") return message;
    const last = index === messages.length - 1;
    const interrupted = (message.tools ?? []).some((tool) => tool.status === "running") || (last && !message.endedAt);
    if (!interrupted) return message;
    return {
      ...message,
      stopped: true,
      endedAt: message.endedAt ?? now,
      tools: message.tools?.map((tool) => tool.status === "running"
        ? {
            ...tool,
            status: "failed" as const,
            detail: "The app closed before this step reported a result. Check Studio before retrying.",
            endedAt: now,
          }
        : tool),
    } as T;
  });
}

/** Sidebar filter: titles plus every searchable part of each transcript, case-insensitively. */
export function filterChats<T extends { title: string; messages: readonly TranscriptMessage[] }>(
  chats: readonly T[],
  query: string,
): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return [...chats];
  return chats.filter((chat) =>
    `${chat.title}\n${chat.messages.map(messageSearchText).join("\n")}`.toLowerCase().includes(term));
}

/** Pinned conversations stay above the rest, newest first inside each group. */
export function orderChatsByPins<T extends { id: string; updatedAt: number }>(
  chats: readonly T[],
  pinnedIds: readonly string[],
): T[] {
  const pinned = new Set(pinnedIds);
  return [...chats].sort((a, b) =>
    Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || b.updatedAt - a.updatedAt,
  );
}

/** The empty query and first-row cursor used when Esc clears the quick switcher. */
export const EMPTY_CHAT_SEARCH = { query: "", cursor: 0 } as const;

/** Keep a quick-switcher cursor inside the current result set, including after a deletion. */
export function clampChatSearchCursor(count: number, at: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(0, at), count - 1);
}

/** Arrow movement stays inside the results; it never wraps past the first or last hit. */
export function stepChatSearchCursor(count: number, at: number, delta: number): number {
  return clampChatSearchCursor(count, clampChatSearchCursor(count, at) + delta);
}

/** The row Enter opens, resolved through the same bounds rule as the visual highlight. */
export function resolveChatSearchHit<T>(hits: readonly T[], at: number): { index: number; hit: T | undefined } {
  const index = clampChatSearchCursor(hits.length, at);
  return { index, hit: hits[index] };
}

export type ChatSearchMatch = "all" | "title" | "message";
export type ChatSearchHit<T> = {
  chat: T;
  match: ChatSearchMatch;
  /** The message excerpt that caused a message-only hit. */
  snippet?: string;
};

/**
 * Quick-switcher order: pins first, then title hits, then message-only hits, newest first in each
 * band. An empty query is the ordinary pinned-first list. A chat matching both title and body is a
 * title hit; the body excerpt is kept for a match hint either way.
 */
export function searchChats<
  T extends { id: string; title: string; updatedAt: number; messages: readonly TranscriptMessage[] },
>(chats: readonly T[], query: string, pinnedIds: readonly string[]): ChatSearchHit<T>[] {
  const term = query.trim().toLowerCase();
  const pinned = new Set(pinnedIds);
  const hits: ChatSearchHit<T>[] = [];
  for (const chat of chats) {
    if (!term) {
      hits.push({ chat, match: "all" });
      continue;
    }
    const body = chat.messages.map(messageSearchText).join("\n");
    const inBody = body.toLowerCase().includes(term);
    if (chat.title.toLowerCase().includes(term)) {
      hits.push({ chat, match: "title", snippet: inBody ? snippetAround(body, [term]) : undefined });
      continue;
    }
    if (!inBody) continue;
    hits.push({ chat, match: "message", snippet: snippetAround(body, [term]) });
  }
  return hits.sort((a, b) =>
    Number(pinned.has(b.chat.id)) - Number(pinned.has(a.chat.id))
    || Number(a.match === "message") - Number(b.match === "message")
    || b.chat.updatedAt - a.chat.updatedAt,
  );
}

/** Where a query hit, plus a readable excerpt, so find can reveal hidden tool and reasoning text. */
export type MessageMatch = {
  key: string;
  index: number;
  terms: string[];
  fields: FindField[];
  toolIndices: number[];
  label: string;
  snippet: string;
};

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

function snippetAround(text: string, terms: string[]): string {
  const flat = clean(text);
  const lower = flat.toLowerCase();
  const hits = terms.map((term) => lower.indexOf(term)).filter((at) => at >= 0);
  const at = hits.length > 0 ? Math.min(...hits) : 0;
  const from = Math.max(0, at - 46);
  const to = Math.min(flat.length, at + 118);
  return `${from > 0 ? "…" : ""}${flat.slice(from, to)}${to < flat.length ? "…" : ""}`;
}

/** Every message hit with the field and tool step that owns it; blank queries match nothing. */
export function findMessageMatches(messages: readonly TranscriptMessage[], query: string): MessageMatch[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  return messages.reduce<MessageMatch[]>((hits, message, index) => {
    const fields = new Set<FindField>();
    const toolIndices = new Set<number>();
    const labels: string[] = [];
    let snippetSource = "";
    const consider = (field: FindField, text: string, label: string, toolIndex?: number) => {
      const lower = text.toLowerCase();
      if (!terms.some((term) => lower.includes(term))) return;
      fields.add(field);
      if (toolIndex !== undefined) toolIndices.add(toolIndex);
      if (!labels.includes(label)) labels.push(label);
      if (!snippetSource) snippetSource = text;
    };

    consider("reply", message.content, message.role === "user" ? "your message" : "reply");
    if (message.reasoning) consider("reasoning", message.reasoning, "reasoning");
    if (message.errorMessage) consider("failure", message.errorMessage, "error");
    if (message.image?.name) consider("attachment", message.image.name, "attachment");
    (message.tools ?? []).forEach((tool, toolIndex) => {
      const text = `${tool.label ?? ""} ${tool.name} ${tool.detail ?? ""}`;
      consider("tool", text, tool.label ?? tool.name, toolIndex);
    });

    const haystack = messageSearchText(message);
    if (!terms.every((term) => haystack.includes(term))) return hits;
    const label = labels.length === 0
      ? "message"
      : labels.length === 1
        ? labels[0]
        : `${labels[0]} + ${labels.length - 1} more`;
    hits.push({
      key: `${index}:${terms.join(" ")}:${label}`,
      index,
      terms,
      fields: [...fields],
      toolIndices: [...toolIndices],
      label: `Match in ${label}`,
      snippet: snippetAround(snippetSource || message.content, terms),
    });
    return hits;
  }, []);
}

/** Message indices that contain every whitespace-separated term; empty queries match nothing. */
export function findMessageIndices(messages: readonly TranscriptMessage[], query: string): number[] {
  return findMessageMatches(messages, query).map((match) => match.index);
}

/**
 * The exact line find must reveal. The message index alone is not enough: a new query can hit a
 * different field or tool record in the same message.
 */
export function findRevealKey(match: MessageMatch | undefined): string | null {
  return match ? `${match.index}:${match.key}` : null;
}

/** Wrap-around stepping for Enter / Shift+Enter in the find bar. */
export function stepFindPosition(count: number, at: number, delta: number): number {
  if (count <= 0) return 0;
  const base = Math.min(Math.max(0, at), count - 1);
  return (base + delta + count) % count;
}

/**
 * Merge stream text that has been received but not painted into React state yet. Persistence uses
 * this so switching chats cannot save the transcript a frame before the final words arrive.
 */
export function withPendingText<T extends { role: "user" | "assistant"; content: string; reasoning?: string }>(
  messages: T[],
  pending: { text: string; reasoning: string },
): T[] {
  if (!pending.text && !pending.reasoning) return messages;
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return messages;
  const copy = [...messages];
  copy[copy.length - 1] = {
    ...last,
    content: last.content + pending.text,
    reasoning: pending.reasoning ? (last.reasoning ?? "") + pending.reasoning : last.reasoning,
  };
  return copy;
}

export function titleFrom(text: string): string {
  const clean = text.trim().replace(/\s+/g, " ");
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean;
}

/** A stored title that no longer matches its first prompt was chosen by the reader. */
export function isAutoChatTitle(title: string, messages: readonly { role: "user" | "assistant"; content: string; image?: { name: string } }[]): boolean {
  return title === chatTitleFromMessages(messages, "New chat");
}

/** A branch keeps the source title recognizable while naming the new conversation. */
export function branchTitleFrom(original: string): string {
  return titleFrom(`Branch · ${original}`);
}

/** A chat title from its first prompt, falling back to an attachment name and then a default. */
export function chatTitleFromMessages(
  messages: readonly { role: "user" | "assistant"; content: string; image?: { name: string } }[],
  fallback: string,
): string {
  const firstUser = messages.find((message) => message.role === "user");
  return titleFrom(firstUser?.content.trim() || firstUser?.image?.name || fallback);
}

/** The plain-text attachment marker used by every copy path. */
export const imageLabel = (name: string) => `[Image: ${name}]`;

/** A plain-text copy of the conversation, for docs, bug reports and handoffs. */
export function transcriptText(messages: readonly TranscriptMessage[]): string {
  return messages.map((message) => {
    const who = message.role === "user" ? "You" : ASSISTANT_NAME;
    // An image-only prompt is a complete message; it must not be copied as a missing reply.
    const body = message.content.trim()
      || (message.role === "assistant"
        ? message.errorMessage ? `[Request failed: ${message.errorMessage}]` : "[No reply]"
        : "");
    const attachment = message.role === "user" && message.image ? imageLabel(message.image.name) : "";
    const steps = message.role === "assistant" && (message.tools?.length ?? 0) > 0
      ? `\n\n[Steps]\n${(message.tools ?? [])
        .map((tool) => `- ${tool.label ?? tool.name}:${tool.detail ? ` ${tool.detail.slice(0, 220)}` : ""}`)
        .join("\n")}`
      : "";
    const head = [attachment, body].filter(Boolean).join("\n");
    return `${who}:\n${head}${steps}`;
  }).join("\n\n");
}
