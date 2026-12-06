/** A model entry as a provider's /models endpoint returns it. */
export type RawModel = {
  id: string;
  name?: string;
  display_name?: string;
  pricing?: Record<string, unknown>;
  capabilities?: { streaming?: boolean; toolCalls?: boolean };
  /** OpenRouter and Vercel list the request parameters each model implements. */
  supported_parameters?: unknown;
  /** Vercel's structured reasoning options (effort values). */
  reasoning_options?: unknown;
  /** OpenRouter's reasoning object. */
  reasoning?: { mandatory?: unknown; supported_efforts?: unknown; default_effort?: unknown };
  /** OpenRouter publishes whether a model takes text, image or audio input. */
  architecture?: { input_modalities?: unknown };
  tags?: unknown;
  /** LLM7 publishes an access tier; only turbo models work on the anonymous free token. */
  tier?: string;
  /** LLM7 lists audio and image endpoints in the same catalog as chat models. */
  model_type?: string;
  /** LLM7 publishes these capability flags at the top level rather than under capabilities. */
  stream?: boolean;
  tools_calling?: boolean;
};

/**
 * What the provider says about thinking for a model.
 * `efforts` exists only when the provider publishes selectable levels; without it the model
 * either reasons on its own or the provider says nothing about reasoning at all.
 */
export type ReasoningCapability = {
  supported: boolean;
  efforts?: string[];
  defaultEffort?: string;
  mandatory?: boolean;
  /** Some hosts require the assistant's reasoning text to be echoed back with tool calls. */
  preserveReasoning?: boolean;
  /** True when "max" was added by the app and must be sent as the model's highest real level. */
  maxIsMapped?: boolean;
  /** Explanation shown next to the thinking control when the generic text would be misleading. */
  note?: string;
  /** Where the levels came from: the live model list, or the model maker's documentation. */
  source?: "provider" | "model";
};

/** The model shape the window receives. */
export type ModelEntry = {
  id: string;
  name?: string;
  streaming: boolean;
  toolCalls: boolean;
  free: boolean;
  /** True only when the provider says the model accepts image input. */
  vision?: boolean;
  reasoning?: ReasoningCapability;
};

/** Read a provider catalog sent as an OpenAI envelope or as a bare array. */
export function rawModelList(payload: unknown): RawModel[] {
  if (Array.isArray(payload)) return payload as RawModel[];
  const body = payload as { data?: unknown; models?: unknown } | null;
  if (Array.isArray(body?.data)) return body.data as RawModel[];
  // Google's native model catalog uses { models: [...] }; its OpenAI-compatible view usually
  // uses { data: [...] }, but both are safe to accept.
  return Array.isArray(body?.models) ? (body.models as RawModel[]) : [];
}

/**
 * Provider catalogs mix chat models with embeddings, speech, image generators and guard models.
 * None of those endpoint families can answer a chat request, so they must never reach the picker.
 * Capability fields are authoritative when present; the id check catches catalogs that omit them.
 */
const CHAT_MODEL_TYPES = /^(chat|text|text-generation|language|completion|llm)$/i;
const NON_CHAT_ID = /(^|[/:_.-])(embed|embedding|embedqa|rerank|rerankqa|retriever|nemoretriever|moderation|safety|guard|nemoguard|whisper|transcri[a-z]*|tts|speech|audio|parakeet|canary|riva|deplot|kosmos|clip|nvclip|ocr|imagen|veo|dall-e|flux|stable-diffusion|sdxl|upscal[a-z]*|bark|musicgen|chatterbox)([/:_.-]|$)/i;

/** A model is selectable only when it is a chat model that streams its reply. */
function isChatModel(m: RawModel): boolean {
  const type = m.model_type?.trim();
  if (type && !CHAT_MODEL_TYPES.test(type)) return false;
  const streaming = m.capabilities?.streaming ?? m.stream;
  if (streaming === false) return false;
  return !NON_CHAT_ID.test(m.id);
}

/**
 * Narrow a live catalog to models the selected access path can actually use. LLM7 publishes
 * paid and free ids together, so showing a pro id under its keyless provider would offer a
 * model that always fails. Other providers are left untouched.
 */
export function listableModels(providerId: string, raw: RawModel[]): RawModel[] {
  // The OpenAI-compatible Gemini endpoint expects `gemini-2.5-flash`, not `models/gemini-2.5-flash`.
  const normalized = providerId === "gemini"
    ? raw.map((m) => ({ ...m, id: m.id.replace(/^models\//, "") }))
    : raw;
  const chat = normalized.filter(isChatModel);
  if (providerId !== "llm7") return chat;
  return chat.filter((m) => m.tier === "turbo");
}

/**
 * A model is free when the provider prices every published figure at zero, or when its id follows
 * the provider's own free naming (:free on OpenRouter, -free on OpenCode Zen). Providers that
 * publish no pricing and no such id are left unlabelled rather than guessed.
 */
export function isFreeModel(id: string, pricing?: Record<string, unknown>): boolean {
  if (/(^|[/:_-])free$/i.test(id)) return true;
  if (!pricing) return false;
  const figures = ["prompt", "completion", "request", "image"]
    .map((k) => pricing[k])
    .filter((v) => v !== undefined && v !== null && v !== "");
  if (figures.length === 0) return false;
  return figures.every((v) => Number(v) === 0);
}

/** Providers list efforts in their own order (often strongest first); show them weakest first. */
const EFFORT_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

function levelsFrom(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const unique = [...new Set(value.map((v) => (typeof v === "string" ? v.trim().toLowerCase() : "")).filter(Boolean))];
  const levels = unique.sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a);
    const ib = EFFORT_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return 0;
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  return levels.length > 0 ? levels : undefined;
}

/**
 * Reads only published reasoning facts. OpenRouter sends `reasoning.supported_efforts`,
 * Vercel sends `reasoning_options`, and both list `reasoning` in `supported_parameters`.
 * A provider with none of those fields gets no capability: the app must not invent levels.
 */
export function reasoningFor(m: RawModel): ReasoningCapability | undefined {
  const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : undefined;
  const tags = Array.isArray(m.tags) ? m.tags : undefined;
  const options = Array.isArray(m.reasoning_options)
    ? (m.reasoning_options as Array<{ type?: unknown; values?: unknown }>)
    : undefined;
  const optionEfforts = levelsFrom(options?.find((o) => String(o.type ?? "").toLowerCase() === "effort")?.values);
  const efforts = optionEfforts ?? levelsFrom(m.reasoning?.supported_efforts);
  const supported = !!m.reasoning || !!params?.includes("reasoning") || !!tags?.includes("reasoning") || !!optionEfforts;
  const knowsAnything = !!m.reasoning || params !== undefined || tags !== undefined || options !== undefined;
  if (!knowsAnything) return undefined;
  const rawDefault = m.reasoning?.default_effort;
  const defaultEffort = typeof rawDefault === "string" ? rawDefault.trim().toLowerCase() : undefined;
  return {
    supported,
    ...(efforts ? { efforts } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
    ...(m.reasoning?.mandatory === true ? { mandatory: true } : {}),
  };
}

/** Normalise a provider's model list. Most providers omit capabilities, so they default to supported. */
export function mapModels(raw: RawModel[]): ModelEntry[] {
  return raw.map((m) => {
    const reasoning = reasoningFor(m);
    const modalities = Array.isArray(m.architecture?.input_modalities)
      ? m.architecture.input_modalities.map((v) => String(v).toLowerCase())
      : undefined;
    return {
      id: m.id,
      name: (m.name ?? m.display_name)?.trim() || undefined,
      streaming: m.capabilities?.streaming ?? m.stream ?? true,
      toolCalls: m.capabilities?.toolCalls ?? m.tools_calling ?? true,
      free: isFreeModel(m.id, m.pricing),
      ...(modalities ? { vision: modalities.includes("image") } : {}),
      ...(reasoning ? { reasoning } : {}),
    };
  });
}

/**
 * Whether a model can be shown a picture. The provider's own answer wins; otherwise only model
 * families that are documented as image-capable are accepted, so a text-only model is never
 * handed an image it will reject.
 */
export function modelAcceptsImages(id: string, vision?: boolean): boolean {
  if (vision !== undefined) return vision;
  return /(^|[/:_-])((gpt-4o|gpt-4\.1|gpt-5|o3|o4-mini|claude-3|claude-4|claude-sonnet|claude-haiku|gemini-2|gemini-3)[a-z0-9.-]*)$/i.test(id)
    || /(-vl\b|vision|pixtral|llava|moondream|internvl|glm-4v|qwen[0-9.]*-vl)/i.test(id)
    || /(claude|gemini|gpt-4o|gpt-5)/i.test(id);
}
