/** A model entry as a provider's /models endpoint returns it. */
export type RawModel = {
  id: string;
  name?: string;
  display_name?: string;
  pricing?: Record<string, unknown>;
  capabilities?: { streaming?: boolean; toolCalls?: boolean; tools?: boolean };
  /** OpenRouter and Vercel list the request parameters each model implements. */
  supported_parameters?: unknown;
  /** Vercel's structured reasoning options (effort values). */
  reasoning_options?: unknown;
  /** OpenRouter's reasoning object. */
  reasoning?: { mandatory?: unknown; supported_efforts?: unknown; default_effort?: unknown };
  /** OpenRouter publishes whether a model takes text, image or audio input. */
  architecture?: { input_modalities?: unknown };
  tags?: unknown;
  /** LLM7 publishes an access tier; the anonymous free token reaches its turbo chat models. */
  tier?: string;
  /** LLM7 marks a model as pay-per-token only, which the keyless path cannot use. */
  usage_based_only?: boolean;
  /** Kilo marks the ids its anonymous free lane can serve. */
  isFree?: boolean;
  /** Kilo publishes whether a free route may train on the prompts it receives. */
  mayTrainOnYourPrompts?: boolean;
  /** Kilo and OpenRouter publish the model's context window directly. */
  context_length?: number;
  /** LLM7's native modality block, including whether an image may be sent. */
  modalities?: { input?: unknown };
  /** LLM7 publishes context and output limits directly. */
  context_window?: { tokens?: unknown };
  max_output_tokens?: unknown;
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
  /** True when the provider says its free route may train on the prompts it receives. */
  trainsOnPrompts?: boolean;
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
 * paid and free ids together, so showing a usage-based id under its keyless provider would
 * offer a model that always fails. Kilo likewise publishes its whole paid catalogue beside the
 * anonymous free lane. Other providers are left untouched.
 */
export function listableModels(providerId: string, raw: RawModel[]): RawModel[] {
  const chat = raw.filter(isChatModel);
  if (providerId === "llm7") {
    // LLM7 serves the anonymous lane from its turbo tier. Pro ids are published without
    // `usage_based_only`, but live requests answer 402 pro_access_required without a funded
    // account, so tier is part of the access gate here, not just a quality label.
    return chat.filter((m) => !m.usage_based_only && (m.tier === undefined || m.tier === "turbo"));
  }
  if (providerId === "kilo") {
    // Only ids marked free are served without an account; keep Kilo's own flag as the source.
    return chat.filter((m) => m.isFree === true || /:free$/i.test(m.id) || /\/free$/i.test(m.id));
  }
  return chat;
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
      : Array.isArray(m.modalities?.input)
        ? m.modalities.input.map((v) => String(v).toLowerCase())
        : undefined;
    const supported = Array.isArray(m.supported_parameters) ? m.supported_parameters : undefined;
    return {
      id: m.id,
      name: (m.name ?? m.display_name)?.trim() || undefined,
      streaming: m.capabilities?.streaming ?? m.stream ?? true,
      // LLM7 publishes its tool flag at the top level, not under capabilities. Kilo and
      // OpenRouter publish capabilities in supported_parameters, where `tools` is authoritative.
      toolCalls: m.capabilities?.toolCalls ?? m.capabilities?.tools ?? m.tools_calling
        ?? (supported ? supported.includes("tools") : true),
      free: isFreeModel(m.id, m.pricing),
      ...(modalities ? { vision: modalities.includes("image") } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(m.mayTrainOnYourPrompts === true ? { trainsOnPrompts: true } : {}),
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
