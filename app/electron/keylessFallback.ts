/**
 * Independent remote chat paths can cover a provider that is queued or unreachable. Every shipped
 * provider is keyless, so remote providers cover each other. Local endpoints are deliberately
 * excluded: their prompts must never be sent to a remote service without the user choosing one.
 */
export type FallbackTarget = {
  providerId: "pollinations" | "kilo" | "llm7";
  baseUrl: string;
  model: string;
  modelName: string;
};

const KILO: FallbackTarget = {
  providerId: "kilo",
  baseUrl: "https://ai-gateway.kilo.ai/api/v1",
  model: "nvidia/nemotron-3.5-super-vl:free",
  modelName: "Nemotron 3.5 Super VL",
};

const POLLINATIONS: FallbackTarget = {
  providerId: "pollinations",
  baseUrl: "https://text.pollinations.ai/openai",
  model: "openai-fast",
  modelName: "openai-fast",
};

const LLM7: FallbackTarget = {
  providerId: "llm7",
  baseUrl: "https://api.llm7.io/v1",
  model: "gpt-oss:20b",
  modelName: "gpt-oss:20b",
};

/** Retired local runtimes are never sent to a third party automatically. Forge V1.0 runs only on
 * the local engine, so it never falls back to a remote route. */
const PRIVATE_PROVIDERS = new Set(["ollama", "lmstudio", "custom", "forge"]);

/**
 * Ordered fallback routes for a provider. A keyless provider only needs the other keyless route;
 * the shared relay can try both independent keyless services before giving up.
 */
export function providerFallbackTargets(providerId?: string): FallbackTarget[] {
  if (!providerId || PRIVATE_PROVIDERS.has(providerId)) return [];
  if (providerId === "llm7") return [POLLINATIONS, KILO];
  if (providerId === "kilo") return [LLM7, POLLINATIONS];
  if (providerId === "pollinations") return [KILO, LLM7];
  return [POLLINATIONS, KILO, LLM7];
}

export function providerFallbackFor(providerId?: string): FallbackTarget | null {
  return providerFallbackTargets(providerId)[0] ?? null;
}

const TRANSPORT_FAILURE =
  /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network|TimeoutError|ProviderStartStall|did not start responding|did not finish its non-streaming reply|stream ended before completion|socket hang up/i;

function errorText(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current; depth++) {
    if (!(current instanceof Error)) break;
    parts.push(current.message, current.name);
    const code = (current as NodeJS.ErrnoException).code;
    if (code) parts.push(code);
    current = (current as { cause?: unknown }).cause;
  }
  return parts.join(" ") || String(err);
}

/**
 * A fallback is safe only before the first round and only for a transport failure. A busy 429,
 * rejected model, or local runtime is returned to the user instead of being hidden by a model swap.
 */
export function keylessFallbackAfter(providerId: string | undefined, err: unknown): FallbackTarget | null {
  if (!providerId || PRIVATE_PROVIDERS.has(providerId)) return null;
  return TRANSPORT_FAILURE.test(errorText(err)) ? providerFallbackFor(providerId) : null;
}
