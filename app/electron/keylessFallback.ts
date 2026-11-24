/**
 * Independent remote chat paths can cover a provider that is queued or out of quota. Keyless
 * providers cover each other, and a hosted provider can fall back to the keyless path. Local and
 * custom endpoints are deliberately excluded: their prompts must never be sent to a remote service
 * without the user choosing that service.
 */
export type FallbackTarget = {
  providerId: "pollinations" | "llm7";
  baseUrl: string;
  model: string;
  modelName: string;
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

/** A local runtime or a user-owned endpoint is never sent to a third party automatically. */
const PRIVATE_PROVIDERS = new Set(["ollama", "lmstudio", "localai", "custom"]);

/**
 * Ordered fallback routes for a provider. A keyless provider only needs the other keyless route;
 * a hosted provider can try both independent keyless services before giving up.
 */
export function providerFallbackTargets(providerId?: string): FallbackTarget[] {
  if (!providerId || PRIVATE_PROVIDERS.has(providerId)) return [];
  if (providerId === "llm7") return [POLLINATIONS];
  if (providerId === "pollinations") return [LLM7];
  return [POLLINATIONS, LLM7];
}

export function providerFallbackFor(providerId?: string): FallbackTarget | null {
  return providerFallbackTargets(providerId)[0] ?? null;
}
