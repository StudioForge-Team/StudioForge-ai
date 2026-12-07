/**
 * A provider can rate-limit a request with Retry-After (seconds or an HTTP date), or put the same
 * wait in a JSON body such as LLM7's `"retry_after":50`. Parse either signal once.
 *
 * The raw seconds are kept uncapped so the UI can say "about 11 hours"; providerRetryDelayMs caps
 * the actual sleep so a quota measured in hours cannot hold the whole turn open.
 */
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
    const prose = /retry after\s+(\d+)\s*(?:s|seconds?)?/i.exec(detail);
    const value = json?.[1] ?? prose?.[1];
    if (value) seconds = Number(value);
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
