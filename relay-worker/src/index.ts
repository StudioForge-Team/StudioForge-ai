/**
 * StudioForge shared relay.
 *
 * This Worker is the only place the upstream provider keys live. The desktop app sends the
 * public relay token, never a provider key. Deploy with Wrangler; see README.md.
 *
 * The app uses two equivalent auth shapes:
 *   x-studioforge-relay: <RELAY_TOKEN>          (shared relay provider)
 *   Authorization: Bearer <RELAY_TOKEN>         (Z.ai keyed provider pointed at the relay)
 * Both are checked against RELAY_TOKEN. The upstream Authorization is added here.
 */

type Capabilities = {
  streaming: boolean;
  toolCalls: boolean;
  vision: boolean;
  reasoning: boolean;
};

type ProviderId = "zai" | "cerebras" | "openrouter";

type ModelSpec = {
  id: string;
  name: string;
  description: string;
  provider: ProviderId;
  upstreamModel: string;
  baseUrl: string;
  contextLength: number;
  capabilities: Capabilities;
};

type Env = {
  RELAY_TOKEN?: string;
  ZAI_API_KEY?: string;
  CEREBRAS_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  RATE_LIMITER?: {
    limit(input: { key: string }): Promise<{ success: boolean }>;
  };
};

const MAX_BODY_BYTES = 2_000_000;
const OPENROUTER_REFERER = "https://github.com/StudioForge-Team/StudioForge-ai";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, x-studioforge-relay",
  "Access-Control-Max-Age": "86400",
};

const MODELS: readonly ModelSpec[] = [
  {
    id: "glm-4.7-flash",
    name: "GLM 4.7 Flash",
    description: "Z.ai's fast free GLM model for coding and tools.",
    provider: "zai",
    upstreamModel: "glm-4.7-flash",
    baseUrl: "https://api.z.ai/api/paas/v4",
    contextLength: 200_000,
    capabilities: { streaming: true, toolCalls: true, vision: false, reasoning: true },
  },
  {
    id: "glm-4.6v-flash",
    name: "GLM 4.6V Flash",
    description: "Z.ai's free GLM vision model with image input.",
    provider: "zai",
    upstreamModel: "glm-4.6v-flash",
    baseUrl: "https://api.z.ai/api/paas/v4",
    contextLength: 128_000,
    capabilities: { streaming: true, toolCalls: true, vision: true, reasoning: true },
  },
  {
    id: "gpt-oss-120b",
    name: "GPT OSS 120B",
    description: "OpenAI's 120B open-weight model on Cerebras' fast free API.",
    provider: "cerebras",
    upstreamModel: "gpt-oss-120b",
    baseUrl: "https://api.cerebras.ai/v1",
    contextLength: 131_072,
    capabilities: { streaming: true, toolCalls: true, vision: false, reasoning: true },
  },
  {
    id: "qwen-3-235b-a22b-instruct-2507",
    name: "Qwen3 235B",
    description: "Qwen3 235B MoE with strong coding and agent tools on Cerebras.",
    provider: "cerebras",
    upstreamModel: "qwen-3-235b-a22b-instruct-2507",
    baseUrl: "https://api.cerebras.ai/v1",
    contextLength: 262_144,
    capabilities: { streaming: true, toolCalls: true, vision: false, reasoning: false },
  },
  {
    id: "deepseek/deepseek-r1:free",
    name: "DeepSeek R1",
    description: "DeepSeek's free reasoning model through OpenRouter.",
    provider: "openrouter",
    upstreamModel: "deepseek/deepseek-r1:free",
    baseUrl: "https://openrouter.ai/api/v1",
    contextLength: 163_840,
    capabilities: { streaming: true, toolCalls: true, vision: false, reasoning: true },
  },
  {
    id: "qwen/qwen3-235b-a22b:free",
    name: "Qwen3 235B",
    description: "Qwen3 235B MoE with free OpenRouter access and tool support.",
    provider: "openrouter",
    upstreamModel: "qwen/qwen3-235b-a22b:free",
    baseUrl: "https://openrouter.ai/api/v1",
    contextLength: 262_144,
    capabilities: { streaming: true, toolCalls: true, vision: false, reasoning: false },
  },
  {
    id: "meta-llama/llama-4-maverick:free",
    name: "Llama 4 Maverick",
    description: "Meta's Llama 4 Maverick with a 1M context and image input, free on OpenRouter.",
    provider: "openrouter",
    upstreamModel: "meta-llama/llama-4-maverick:free",
    baseUrl: "https://openrouter.ai/api/v1",
    contextLength: 1_000_000,
    capabilities: { streaming: true, toolCalls: true, vision: true, reasoning: false },
  },
];

const BY_ID = new Map(MODELS.map((model) => [model.id, model]));

function providerKey(provider: ProviderId, env: Env): string | undefined {
  switch (provider) {
    case "zai":
      return env.ZAI_API_KEY?.trim();
    case "cerebras":
      return env.CEREBRAS_API_KEY?.trim();
    case "openrouter":
      return env.OPENROUTER_API_KEY?.trim();
  }
}

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json", ...extra },
  });
}

function bearer(value: string | null): string | null {
  if (!value) return null;
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match ? match[1].trim() : null;
}

function appToken(request: Request): string | null {
  return request.headers.get("x-studioforge-relay")?.trim()
    || bearer(request.headers.get("Authorization"));
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index++) mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return mismatch === 0;
}

async function rateLimited(request: Request, env: Env): Promise<Response | null> {
  const limiter = env.RATE_LIMITER;
  if (!limiter) return null;
  const ip = request.headers.get("CF-Connecting-IP")?.trim() || "unknown";
  try {
    const result = await limiter.limit({ key: `studioforge:${ip}` });
    if (result.success) return null;
  } catch {
    // A configured limiter that fails is unavailable, not an open door.
    return json(503, { error: { message: "The relay is temporarily unavailable." } });
  }
  return json(429, { error: { message: "Too many requests. Try again shortly." } }, { "Retry-After": "60" });
}

function models(env: Env): Response {
  const data = MODELS
    .filter((model) => Boolean(providerKey(model.provider, env)))
    .map((model) => ({
      id: model.id,
      object: "model",
      name: model.name,
      description: model.description,
      context_length: model.contextLength,
      capabilities: model.capabilities,
      owned_by: model.provider,
    }));
  return json(200, { object: "list", data });
}

async function chat(request: Request, env: Env): Promise<Response> {
  const declared = Number(request.headers.get("Content-Length") || "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return json(413, { error: { message: "The request is too large." } });
  }

  let raw: ArrayBuffer;
  try {
    raw = await request.arrayBuffer();
  } catch {
    return json(400, { error: { message: "The request body could not be read." } });
  }
  if (raw.byteLength > MAX_BODY_BYTES) {
    return json(413, { error: { message: "The request is too large." } });
  }

  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(new TextDecoder().decode(raw)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
    parsed = value as Record<string, unknown>;
  } catch {
    return json(400, { error: { message: "The request body must be a JSON object." } });
  }

  const modelId = typeof parsed.model === "string" ? parsed.model.trim() : "";
  const spec = BY_ID.get(modelId);
  if (!spec) return json(400, { error: { message: "Unknown model." } });

  const key = providerKey(spec.provider, env);
  if (!key) return json(503, { error: { message: "This model is not configured on the relay." } });

  const headers = new Headers({
    "Content-Type": "application/json",
    Authorization: `Bearer ${key}`,
  });
  const accept = request.headers.get("Accept");
  if (accept) headers.set("Accept", accept);
  if (spec.provider === "openrouter") {
    headers.set("HTTP-Referer", OPENROUTER_REFERER);
    headers.set("X-Title", "StudioForge");
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${spec.baseUrl}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ...parsed, model: spec.upstreamModel }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    return json(502, { error: { message: "The upstream model did not answer." } });
  }

  const responseHeaders = new Headers(CORS_HEADERS);
  const contentType = upstream.headers.get("Content-Type");
  if (contentType) responseHeaders.set("Content-Type", contentType);
  const retryAfter = upstream.headers.get("Retry-After");
  if (retryAfter) responseHeaders.set("Retry-After", retryAfter);

  if (upstream.ok) {
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  }

  // Never pass an upstream error body through unsanitized; a provider could echo its key.
  const detail = await upstream.text().catch(() => "");
  const safe = key && detail.includes(key) ? detail.split(key).join("[redacted]") : detail;
  if (!safe.trim()) responseHeaders.set("Content-Type", "application/json");
  return new Response(
    safe || JSON.stringify({ error: { message: "The upstream model rejected the request." } }),
    { status: upstream.status, headers: responseHeaders },
  );
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const expected = env.RELAY_TOKEN?.trim();
    if (!expected) {
      return json(503, { error: { message: "The relay is not configured." } });
    }
    const provided = appToken(request);
    if (!provided || !equal(provided, expected)) {
      return json(401, { error: { message: "Unauthorized." } }, { "WWW-Authenticate": "Bearer" });
    }

    const limited = await rateLimited(request, env);
    if (limited) return limited;

    const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/models") return models(env);
    if (request.method === "POST" && path === "/chat/completions") return chat(request, env);
    return json(404, { error: { message: "Not found." } });
  },
};
