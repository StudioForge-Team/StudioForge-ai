import { BUSY_OR_UNAVAILABLE, FREE_MODEL_CHOICE, formatProviderWait, providerRetrySeconds } from "./providerRetry";
import { RELAY_TOKEN, RELAY_URL } from "./relay.local";

/**
 * The shared relay is an owner-run service. The desktop only needs its URL and a public app token;
 * the relay holds the owner's upstream keys. A build can bake both in here, while a development run
 * can set STUDIOFORGE_RELAY_URL. An empty URL keeps the relay out of the picker entirely.
 */
export const RELAY_PROVIDER_ID = "relay";
export const BUILT_IN_RELAY_URL = RELAY_URL && RELAY_TOKEN ? RELAY_URL : "";
const BUILT_IN_RELAY_TOKEN = RELAY_TOKEN;
/** The app's existing keyless route, used only when the shared relay is unreachable. */
export const RELAY_KEYLESS_FALLBACK = {
  providerId: "pollinations",
  model: "openai-fast",
  modelName: "openai-fast",
} as const;

export type RelayTestResult = { ok: boolean; code?: string; message: string; retrySeconds?: number };
export type RelayModelsResult =
  | { ok: true; payload: unknown }
  | { ok: false; code: string; message: string; retrySeconds?: number };

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export function cleanRelayUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (!parsed.host || parsed.username || parsed.password) return null;
    return trimmed;
  } catch {
    return null;
  }
}

/** Environment first, then a value baked into the build. Never a user-entered provider key. */
export function resolveRelayUrl(envValue?: string | null, builtIn = BUILT_IN_RELAY_URL): string | null {
  return cleanRelayUrl(envValue) ?? cleanRelayUrl(builtIn);
}

export function relayModelsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/models`;
}

export function relayChatUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

/** The relay protocol never carries an upstream key. The public app token identifies the build. */
export function relayHeaders(stream = false): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: stream ? "text/event-stream" : "application/json",
  };
  if (BUILT_IN_RELAY_TOKEN) headers["x-studioforge-relay"] = BUILT_IN_RELAY_TOKEN;
  return headers;
}

function relayReachError(baseUrl: string, err: unknown): string {
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host;
  } catch {
    /* keep the raw address */
  }
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  if (/timeout|abort/i.test(text)) return `The shared relay at ${host} did not answer in time. Try again, or use a free keyless model.`;
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|network/i.test(text)) {
    return `Can't reach the shared relay at ${host}. It may be offline; choose a free keyless model, or try again later.`;
  }
  return `The shared relay at ${host} could not be reached. Choose a free keyless model, or try again.`;
}

async function failure(res: Response, area: "models" | "chat"): Promise<{ ok: false; code: string; message: string; retrySeconds?: number }> {
  const detail = await res.text().catch(() => "");
  if (res.status === 402 || res.status === 429) {
    const retrySeconds = providerRetrySeconds(detail, res.headers.get("retry-after")) ?? 30;
    return {
      ok: false,
      code: "rate",
      retrySeconds,
      message: `The shared relay is busy. Try again in ${formatProviderWait(retrySeconds)}, or choose another model.`,
    };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      code: "auth",
      message: "The shared relay rejected the request. Try another free provider, or try again later.",
    };
  }
  if (res.status === 404) {
    return {
      ok: false,
      code: area === "models" ? "url" : "model",
      message: area === "models"
        ? "The shared relay has no model list. Choose another free model or provider."
        : "The shared relay does not serve that model. Refresh the relay model list and choose another.",
    };
  }
  if (res.status >= 500) {
    return {
      ok: false,
      code: "server",
      message: `The shared relay is ${BUSY_OR_UNAVAILABLE}. Choose ${FREE_MODEL_CHOICE}, or try again shortly.`,
    };
  }
  return {
    ok: false,
    code: "request",
    message: area === "models"
      ? "The shared relay rejected the model-list request."
      : "The shared relay rejected the request. Choose another model or start a shorter chat.",
  };
}

export async function fetchRelayModels(
  baseUrl: string,
  fetcher: FetchLike = fetch,
  timeoutMs = 20_000,
): Promise<RelayModelsResult> {
  try {
    const res = await fetcher(relayModelsUrl(baseUrl), {
      headers: relayHeaders(false),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return await failure(res, "models");
    try {
      return { ok: true, payload: await res.json() };
    } catch {
      return { ok: false, code: "empty", message: "The shared relay returned an invalid model list." };
    }
  } catch (err) {
    return { ok: false, code: "network", message: relayReachError(baseUrl, err) };
  }
}

export async function testRelayModel(
  baseUrl: string,
  model: string,
  fetcher: FetchLike = fetch,
  timeoutMs = 30_000,
): Promise<RelayTestResult> {
  try {
    const res = await fetcher(relayChatUrl(baseUrl), {
      method: "POST",
      headers: relayHeaders(false),
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with OK." }],
        max_tokens: 5,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return failure(res, "chat");
    try {
      const body = (await res.json()) as { choices?: unknown };
      if (!Array.isArray(body.choices) || body.choices.length === 0) {
        return { ok: false, code: "empty", message: "The shared relay answered without a chat choice." };
      }
    } catch {
      return { ok: false, code: "empty", message: "The shared relay answered with invalid completion data." };
    }
    return { ok: true, code: "ok", message: "Connected. The shared model answered." };
  } catch (err) {
    return { ok: false, code: "network", message: relayReachError(baseUrl, err) };
  }
}

/** The production chat request shape. No Authorization is ever added for a shared relay. */
export function relayChatRequest(
  baseUrl: string,
  body: Record<string, unknown>,
  fetcher: FetchLike = fetch,
  signal?: AbortSignal,
): Promise<Response> {
  return fetcher(relayChatUrl(baseUrl), {
    method: "POST",
    headers: relayHeaders(body.stream === true),
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
}

/** Only a transport-level failure qualifies for the keyless/web fallback. A busy 429 never does. */
export function isRelayUnreachable(err: unknown): boolean {
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /ProviderStartStall|did not start responding|fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|TimeoutError|network|Can't reach the shared relay|could not be reached|did not answer in time/i.test(text);
}

export function relayFallbackEligible(providerId: string | undefined, err: unknown): boolean {
  return providerId === RELAY_PROVIDER_ID && isRelayUnreachable(err);
}
