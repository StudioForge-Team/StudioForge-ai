import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Env = Record<string, string | undefined>;

type ModelConfig = string | {
  id?: string;
  model?: string;
  name?: string;
  streaming?: boolean;
  tools?: boolean;
  vision?: boolean;
};

type UpstreamInput = {
  name?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  models?: ModelConfig[];
};

export type RelayModel = {
  id: string;
  upstreamModel: string;
  name?: string;
  upstream: string;
  streaming: boolean;
  toolCalls: boolean;
  vision?: boolean;
};

export type RelayUpstream = {
  name: string;
  baseUrl: string;
  apiKey: string;
  models: RelayModel[];
};

export type RelayConfig = {
  upstreams: RelayUpstream[];
  models: Map<string, RelayModel>;
  rpm: number;
  tpm: number;
  rpd: number;
  trustProxy: boolean;
  timeoutMs: number;
  maxBodyBytes: number;
};

type LimitResult =
  | { ok: true }
  | { ok: false; retryAfter: number; message: string; code: "request_rate_limited" | "token_rate_limited" | "daily_rate_limited" };

type Bucket = {
  minute: number;
  requests: number;
  tokens: number;
  day: number;
  daily: number;
};

const DEFAULT_RPM = 20;
const DEFAULT_TPM = 20_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_TOKENS = 512;

function cleanBaseUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(trimmed)) return "";
  try {
    const url = new URL(trimmed);
    if (!url.host || url.username || url.password) return "";
    return trimmed;
  } catch {
    return "";
  }
}

function readInt(value: string | undefined, fallback: number, min = 0): number {
  if (value === undefined || value.trim() === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= min ? Math.floor(number) : fallback;
}

function parseModelList(raw: string | undefined): ModelConfig[] {
  const text = raw?.trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as ModelConfig[]) : [];
  } catch {
    return text.split(",").map((item) => item.trim()).filter(Boolean);
  }
}

function relayModels(
  upstreamName: string,
  inputs: ModelConfig[] | undefined,
): { models?: RelayModel[]; error?: string } {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    return { error: `Upstream "${upstreamName}" needs a models list (RELAY_MODELS or the models field).` };
  }
  const models: RelayModel[] = [];
  for (const input of inputs) {
    const entry = typeof input === "string" ? { id: input, model: input } : input;
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    const upstreamModel = typeof entry?.model === "string" && entry.model.trim() ? entry.model.trim() : id;
    if (!id) return { error: `Upstream "${upstreamName}" has a model without an id.` };
    models.push({
      id,
      upstreamModel,
      name: typeof entry?.name === "string" && entry.name.trim() ? entry.name.trim() : undefined,
      upstream: upstreamName,
      streaming: entry?.streaming !== false,
      toolCalls: entry?.tools !== false,
      ...(entry?.vision === true ? { vision: true } : {}),
    });
  }
  return { models };
}

/**
 * Read the relay's complete configuration from environment variables. The owner key is read here
 * and never written down, logged, returned by an endpoint, or forwarded from a client request.
 */
export function loadConfig(env: Env = process.env): { config?: RelayConfig; error?: string } {
  const rpm = readInt(env.RELAY_RPM, DEFAULT_RPM);
  const tpm = readInt(env.RELAY_TPM, DEFAULT_TPM);
  const rpd = readInt(env.RELAY_RPD, 0);
  const trustProxy = env.RELAY_TRUST_PROXY === "1" || env.RELAY_TRUST_PROXY === "true";

  let inputs: UpstreamInput[];
  const multi = env.RELAY_UPSTREAMS?.trim();
  if (multi) {
    try {
      const parsed = JSON.parse(multi) as unknown;
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return { error: "RELAY_UPSTREAMS must be a non-empty JSON array." };
      }
      inputs = parsed as UpstreamInput[];
    } catch {
      return { error: "RELAY_UPSTREAMS is not valid JSON." };
    }
  } else {
    const baseUrl = cleanBaseUrl(env.RELAY_UPSTREAM_URL);
    if (!baseUrl) {
      return { error: "Set RELAY_UPSTREAM_URL (and RELAY_UPSTREAM_KEY, RELAY_MODELS) or RELAY_UPSTREAMS." };
    }
    inputs = [{
      name: env.RELAY_UPSTREAM_NAME?.trim() || "upstream",
      baseUrl,
      apiKeyEnv: "RELAY_UPSTREAM_KEY",
      models: parseModelList(env.RELAY_MODELS),
    }];
  }

  const upstreams: RelayUpstream[] = [];
  const models = new Map<string, RelayModel>();
  for (const input of inputs) {
    const name = typeof input?.name === "string" && input.name.trim() ? input.name.trim() : `upstream-${upstreams.length + 1}`;
    const baseUrl = cleanBaseUrl(input?.baseUrl);
    if (!baseUrl) return { error: `Upstream "${name}" needs a valid http(s) baseUrl.` };
    const keyEnv = typeof input?.apiKeyEnv === "string" && input.apiKeyEnv.trim() ? input.apiKeyEnv.trim() : "RELAY_UPSTREAM_KEY";
    const apiKey = env[keyEnv]?.trim();
    if (!apiKey) return { error: `Set ${keyEnv} to the owner's free-tier upstream key.` };
    const parsed = relayModels(name, input?.models);
    if (!parsed.models) return { error: parsed.error };
    for (const model of parsed.models) {
      if (models.has(model.id)) {
        return { error: `Model id "${model.id}" is configured more than once. Give each upstream a unique id.` };
      }
      models.set(model.id, model);
    }
    upstreams.push({ name, baseUrl, apiKey, models: parsed.models });
  }

  return {
    config: {
      upstreams,
      models,
      rpm,
      tpm,
      rpd,
      trustProxy,
      timeoutMs: readInt(env.RELAY_UPSTREAM_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, 1_000),
      maxBodyBytes: readInt(env.RELAY_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES, 1_024),
    },
  };
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? "unknown";
}

function estimateTokens(body: Record<string, unknown>): number {
  let prompt = 0;
  try {
    prompt = Math.ceil(JSON.stringify(body.messages ?? "").length / 4);
  } catch {
    prompt = 1;
  }
  const requested = Number(body.max_tokens ?? body.max_completion_tokens ?? DEFAULT_MAX_TOKENS);
  const completion = Number.isFinite(requested) && requested > 0 ? Math.min(Math.ceil(requested), 4_096) : DEFAULT_MAX_TOKENS;
  return Math.max(1, prompt) + completion;
}

class IpLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly rpm: number, private readonly tpm: number, private readonly rpd: number) {}

  take(ip: string, tokens: number): LimitResult {
    const now = Date.now();
    const minute = Math.floor(now / 60_000);
    const day = Math.floor(now / 86_400_000);
    let bucket = this.buckets.get(ip);
    if (!bucket) {
      bucket = { minute, requests: 0, tokens: 0, day, daily: 0 };
      this.buckets.set(ip, bucket);
    }
    if (bucket.minute !== minute) {
      bucket.minute = minute;
      bucket.requests = 0;
      bucket.tokens = 0;
    }
    if (bucket.day !== day) {
      bucket.day = day;
      bucket.daily = 0;
    }
    const resetIn = Math.max(1, Math.ceil(((minute + 1) * 60_000 - now) / 1000));
    if (this.rpm > 0 && bucket.requests >= this.rpm) {
      return { ok: false, retryAfter: resetIn, code: "request_rate_limited", message: `This shared model received too many requests. Try again in ${resetIn} seconds.` };
    }
    if (this.tpm > 0 && bucket.tokens + tokens > this.tpm) {
      return { ok: false, retryAfter: resetIn, code: "token_rate_limited", message: `This shared model's free token budget is busy. Try again in ${resetIn} seconds.` };
    }
    if (this.rpd > 0 && bucket.daily >= this.rpd) {
      const dailyReset = Math.max(1, Math.ceil(((day + 1) * 86_400_000 - now) / 1000));
      return { ok: false, retryAfter: dailyReset, code: "daily_rate_limited", message: `This shared model's daily free limit is reached. Try again in ${dailyReset} seconds.` };
    }
    bucket.requests += 1;
    bucket.tokens += tokens;
    bucket.daily += 1;
    return { ok: true };
  }
}

function parseRetrySeconds(value: string | null | undefined): number | null {
  if (!value) return null;
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.max(1, Math.ceil(Number(text)));
  const date = Date.parse(text);
  if (Number.isFinite(date)) return Math.max(1, Math.ceil((date - Date.now()) / 1000));
  return null;
}

function retrySecondsFromBody(body: string): number | null {
  const match = /"retry_after"\s*:\s*(\d+(?:\.\d+)?)/i.exec(body);
  if (match) return Math.max(1, Math.ceil(Number(match[1])));
  const prose = /retry after\s+(\d+)/i.exec(body);
  return prose ? Math.max(1, Number(prose[1])) : null;
}

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
  };
}

function sendJson(res: ServerResponse, status: number, payload: unknown, extra: Record<string, string> = {}): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    ...corsHeaders(),
    ...extra,
  });
  res.end(body);
}

function sendBusy(res: ServerResponse, retryAfter: number, message: string, code: string): void {
  sendJson(
    res,
    429,
    { error: { message, type: "rate_limit_error", code, retry_after: retryAfter } },
    { "Retry-After": String(retryAfter) },
  );
}

function readJson(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
        resolve(parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

function modelPayload(model: RelayModel): Record<string, unknown> {
  return {
    id: model.id,
    object: "model",
    created: 0,
    owned_by: "studioforge-relay",
    name: model.name ?? model.id,
    capabilities: { streaming: model.streaming, toolCalls: model.toolCalls },
    pricing: { prompt: "0", completion: "0", request: "0" },
    ...(model.vision ? { architecture: { input_modalities: ["text", "image"] } } : {}),
  };
}

function findUpstream(config: RelayConfig, model: RelayModel): RelayUpstream | undefined {
  return config.upstreams.find((upstream) => upstream.name === model.upstream);
}

function upstreamError(
  res: ServerResponse,
  status: number,
  detail: string,
  retryHeader: string | null,
): void {
  const retryAfter = parseRetrySeconds(retryHeader) ?? retrySecondsFromBody(detail) ?? 30;
  if (status === 429 || status === 402) {
    sendBusy(res, retryAfter, `This shared model is busy. Try again in ${retryAfter} seconds.`, "upstream_rate_limited");
    return;
  }
  if (status === 401 || status === 403) {
    sendJson(res, 503, {
      error: {
        message: "The shared relay's owner key was rejected. The relay owner must update it; this is not a user key.",
        type: "relay_upstream_auth",
        code: "upstream_auth",
      },
    });
    return;
  }
  if (status >= 500) {
    sendJson(res, 502, {
      error: {
        message: "The shared model's upstream is out of order. Choose another model or try again shortly.",
        type: "relay_upstream_error",
        code: "upstream_error",
      },
    });
    return;
  }
  sendJson(res, 400, {
    error: {
      message: "The shared model rejected the request. Choose another model or start a shorter chat.",
      type: "relay_upstream_request",
      code: "upstream_request",
    },
  });
}

async function handleChat(
  req: IncomingMessage,
  res: ServerResponse,
  config: RelayConfig,
  limiter: IpLimiter,
): Promise<void> {
  const body = await readJson(req, config.maxBodyBytes);
  if (!body) {
    sendJson(res, 400, { error: { message: "Send a valid JSON chat completion body.", type: "invalid_request_error", code: "invalid_json" } });
    return;
  }
  const modelId = typeof body.model === "string" ? body.model.trim() : "";
  if (!modelId) {
    sendJson(res, 400, { error: { message: "The request needs a model id from the relay model list.", type: "invalid_request_error", code: "model_required" } });
    return;
  }
  const model = config.models.get(modelId);
  if (!model) {
    sendJson(res, 404, {
      error: {
        message: `This shared relay does not serve "${modelId}". Refresh the relay model list or choose another model.`,
        type: "invalid_request_error",
        code: "model_not_found",
      },
    });
    return;
  }
  const upstream = findUpstream(config, model);
  if (!upstream) {
    sendJson(res, 503, { error: { message: "The model's upstream is not configured.", type: "relay_config_error", code: "upstream_missing" } });
    return;
  }
  const tokens = estimateTokens(body);
  const limit = limiter.take(clientIp(req, config.trustProxy), tokens);
  if (!limit.ok) {
    sendBusy(res, limit.retryAfter, limit.message, limit.code);
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  const abortOnClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on("close", abortOnClose);
  const stream = body.stream === true;
  try {
    const upstreamRes = await fetch(`${upstream.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: stream ? "text/event-stream" : "application/json",
        Authorization: `Bearer ${upstream.apiKey}`,
      },
      body: JSON.stringify({ ...body, model: model.upstreamModel }),
      signal: controller.signal,
    });
    if (!upstreamRes.ok) {
      const detail = await upstreamRes.text().catch(() => "");
      upstreamError(res, upstreamRes.status, detail, upstreamRes.headers.get("retry-after"));
      return;
    }
    if (stream) {
      if (!upstreamRes.body) {
        sendJson(res, 502, { error: { message: "The shared model returned no stream.", type: "relay_upstream_error", code: "empty_stream" } });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        ...corsHeaders(),
      });
      const reader = upstreamRes.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
      res.end();
      return;
    }
    const text = await upstreamRes.text();
    if (res.writableEnded) return;
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders() });
    res.end(text);
  } catch (err) {
    if (!res.headersSent) {
      sendJson(res, 502, {
        error: {
          message: "The shared relay could not reach its upstream. Choose another model or try again shortly.",
          type: "relay_upstream_error",
          code: "upstream_unreachable",
        },
      });
    } else if (!res.writableEnded) {
      res.end();
    }
    void err;
  } finally {
    clearTimeout(timer);
    res.off("close", abortOnClose);
  }
}

export function createRelayServer(config: RelayConfig): http.Server {
  const limiter = new IpLimiter(config.rpm, config.tpm, config.rpd);
  return http.createServer((req, res) => {
    void (async () => {
      if (req.method === "OPTIONS") {
        res.writeHead(204, corsHeaders());
        res.end();
        return;
      }
      const pathname = (() => {
        try {
          return new URL(req.url ?? "/", "http://relay").pathname.replace(/\/+$/, "") || "/";
        } catch {
          return "/";
        }
      })();
      if (req.method === "GET" && (pathname === "/health" || pathname === "/v1/health")) {
        sendJson(res, 200, {
          ok: true,
          configured: true,
          upstreams: config.upstreams.length,
          models: config.models.size,
          limits: { rpm: config.rpm, tpm: config.tpm, rpd: config.rpd },
        });
        return;
      }
      if (req.method === "GET" && (pathname === "/models" || pathname === "/v1/models")) {
        sendJson(res, 200, {
          object: "list",
          data: [...config.models.values()].map(modelPayload),
        });
        return;
      }
      if (req.method === "POST" && (pathname === "/chat/completions" || pathname === "/v1/chat/completions")) {
        await handleChat(req, res, config, limiter);
        return;
      }
      sendJson(res, 404, { error: { message: "Use /v1/models or /v1/chat/completions.", type: "invalid_request_error", code: "not_found" } });
    })().catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: { message: "The relay could not handle this request.", type: "relay_error", code: "internal_error" } });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });
}

export function startRelay(
  config: RelayConfig,
  port = 0,
  host = "127.0.0.1",
): Promise<{ server: http.Server; port: number }> {
  const server = createRelayServer(config);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address() as AddressInfo;
      resolve({ server, port: address.port });
    });
  });
}

if (require.main === module) {
  const loaded = loadConfig();
  if (!loaded.config) {
    console.error(`[relay] ${loaded.error ?? "The relay is not configured."}`);
    process.exit(1);
  }
  const port = readInt(process.env.RELAY_PORT, 8787, 1);
  const host = process.env.RELAY_HOST?.trim() || "127.0.0.1";
  void startRelay(loaded.config, port, host).then(({ server, port: actual }) => {
    console.log(`[relay] listening on http://${host}:${actual}; ${loaded.config!.models.size} models from ${loaded.config!.upstreams.length} upstream(s).`);
    const stop = () => server.close(() => process.exit(0));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}
