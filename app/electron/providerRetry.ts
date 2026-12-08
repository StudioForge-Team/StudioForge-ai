/**
 * A provider can rate-limit a request with Retry-After (seconds or an HTTP date), or put the same
 * wait in a JSON body such as LLM7's `"retry_after":50`. Parse either signal once.
 *
 * The raw seconds are kept uncapped so the UI can say "about 11 hours"; providerRetryDelayMs caps
 * the actual sleep so a quota measured in hours cannot hold the whole turn open.
 */

/** The picker shows Free, On PC and Saved; model advice must use those choices. */
export const BUSY_OR_UNAVAILABLE = "busy or unavailable";
export const FREE_MODEL_CHOICE = "another free model";

export function providerRetrySeconds(
  detail: string,
  retryAfter?: string | null,
  now = Date.now(),
): number | null {
  let seconds: number | null = null;
  const header = retryAfter?.trim();
  if (header) {
    if (/^\d+(?:\.\d+)?$/.test(header)) {
      seconds = Number(header);
    } else {
      const at = Date.parse(header);
      if (Number.isFinite(at)) seconds = Math.max(0, (at - now) / 1000);
    }
  }

  if (seconds === null) {
    // JSON is checked first because a body can contain both `retry_after` and prose.
    const json = /"retry_after"\s*:\s*(\d+(?:\.\d+)?)/i.exec(detail);
    const prose = /(?:retry after|try again in|come back in)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)?\b/i.exec(detail);
    const value = json?.[1] ?? prose?.[1];
    if (value) {
      const unit = (prose?.[2] ?? "s").toLowerCase();
      const factor = unit.startsWith("d") ? 86_400 : unit.startsWith("h") ? 3_600 : unit.startsWith("m") ? 60 : 1;
      seconds = Number(value) * factor;
    }
  }

  // The older free-tier messages did not include a number. Their documented pause is 30 seconds.
  if (seconds === null && /FREE_LIMIT|free limit|one reply every/i.test(detail)) seconds = 30;

  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return null;
  return Math.ceil(seconds);
}

export function providerRetryDelayMs(
  detail: string,
  retryAfter?: string | null,
  now = Date.now(),
  capMs = 60_000,
): number | null {
  const seconds = providerRetrySeconds(detail, retryAfter, now);
  if (seconds === null) return null;
  // One extra second avoids retrying at the exact boundary, where the quota may not have reset yet.
  return Math.min((seconds + 1) * 1000, capMs);
}

/** "45 seconds", "2 minutes", "11 hours", "2 days" — used in busy and out-of-order messages. */
export function formatProviderWait(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds));
  if (total < 60) return `${total} second${total === 1 ? "" : "s"}`;
  const minutes = Math.ceil(total / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.ceil(total / 3600);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.ceil(total / 86400);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** "45s", "11h", "2d" for a compact Busy headline. */
export function formatProviderWaitShort(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds));
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.ceil(total / 60)}m`;
  if (total < 86_400) return `${Math.ceil(total / 3600)}h`;
  return `${Math.ceil(total / 86_400)}d`;
}

/** A busy model or relay with the exact wait, kept as an error the chat event can recognise. */
export class ProviderBusyError extends Error {
  readonly retrySeconds?: number;
  constructor(message: string, retrySeconds?: number) {
    super(message);
    this.name = "ProviderBusyError";
    this.retrySeconds = retrySeconds !== undefined && Number.isFinite(retrySeconds) && retrySeconds > 0
      ? Math.ceil(retrySeconds)
      : undefined;
  }
}

/** The single busy/out-of-order sentence used by chat and local verification. */
export function providerBusyMessage(name: string, retrySeconds?: number): string {
  return retrySeconds
    ? `${name} is ${BUSY_OR_UNAVAILABLE}. Try again in ${formatProviderWait(retrySeconds)}, or choose ${FREE_MODEL_CHOICE}.`
    : `${name} is ${BUSY_OR_UNAVAILABLE}. Try again in a moment, or choose ${FREE_MODEL_CHOICE}.`;
}

export type ChatErrorEvent = {
  type: "error";
  message: string;
  code?: "busy";
  retrySeconds?: number;
};

/**
 * Preserve the busy wait across IPC. A plain error keeps its existing message-only event, so no
 * other failure is relabelled as retryable.
 */
export function chatErrorEvent(err: unknown, message: string): ChatErrorEvent {
  if (!(err instanceof ProviderBusyError)) return { type: "error", message };
  return {
    type: "error",
    code: "busy",
    message,
    ...(err.retrySeconds ? { retrySeconds: err.retrySeconds } : {}),
  };
}
