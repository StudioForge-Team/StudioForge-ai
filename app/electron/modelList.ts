/** A model entry as a provider's /models endpoint returns it. */
export type RawModel = {
  id: string;
  name?: string;
  display_name?: string;
  pricing?: Record<string, unknown>;
  capabilities?: {
    streaming?: boolean;
    toolCalls?: boolean;
    tools?: boolean;
    /** BlockRun publishes these as true, false or null (unknown). */
    vision?: boolean | null;
    reasoning?: boolean | null;
  };
  /** BlockRun marks each free row with billing_mode: "free". */
  billing_mode?: string;
  /** OpenRouter and Vercel list the request parameters each model implements. */
  supported_parameters?: unknown;
  /** Vercel's structured reasoning options (effort values). */
  reasoning_options?: unknown;
  /** OpenRouter's reasoning object. */
  reasoning?: { mandatory?: unknown; supported_efforts?: unknown; default_effort?: unknown };
  /** Kilo's gateway publishes exact effort values and client variants here. */
  opencode?: { reasoning_options?: unknown; variants?: unknown };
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
  /** Kilo, OVH, OpenRouter and Vercel publish the model's context window directly. */
  context_length?: number;
  /** LLM7's native modality block, including whether an image may be sent. */
  modalities?: { input?: unknown };
  /** LLM7 publishes context and output limits directly; some hosts send a bare number. */
  context_window?: { tokens?: unknown } | number;
  max_context_length?: number;
  max_input_tokens?: number;
  /** OpenRouter repeats the serving endpoint's context window here. */
  top_provider?: { context_length?: number };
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
  /** The published input window in tokens; undefined when the provider does not say. */
  contextWindow?: number;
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
 * OVHcloud's anonymous lane is free, but its catalogue also lists image, speech and small
 * utility models. Keep only the top-tier chat models that are useful for Studio work. The list
 * is static because OVH's own /models endpoint shares the tiny anonymous rate limit.
 */
export const OVH_MODELS: RawModel[] = [
  { id: "DeepSeek-V4.1-Flash-1017", name: "DeepSeek V4.1 Flash 1017", context_length: 1_048_576 },
  { id: "Qwen3.8-27B", name: "Qwen3.8 27B", supported_parameters: ["tools", "reasoning"], context_length: 262_144 },
  // The dense 3.6 model beats the old 397B 3.5 on every major coding benchmark.
  { id: "Qwen3.6-27B", name: "Qwen3.6 27B", context_length: 262_144 },
  // The 35B-A3B MoE activates only 3B weights, so it starts quickly and still codes well.
  { id: "qwen3.6-35b-a3b", name: "Qwen3.6 35B A3B", context_length: 262_144 },
  { id: "gpt-oss-120b", name: "GPT OSS 120B", context_length: 131_072 },
];
const OVH_TOP_MODELS = new Set(OVH_MODELS.map((model) => model.id));

/**
 * AI Horde is a volunteer queue. Its strongest chat models are listed here so the picker does not
 * spend a queue request just to discover them. The anonymous public key is not a user account.
 */
export const AIHORDE_MODELS: RawModel[] = [
  {
    id: "Qwen/Qwen4-35B-A3B",
    name: "Qwen4 35B A3B",
    context_length: 160_000,
    supported_parameters: ["tools"],
    architecture: { input_modalities: ["text", "image"] },
  },
  {
    id: "Qwen/Qwen3.8-Flash-Next",
    name: "Qwen3.8 Flash Next",
    context_length: 65_536,
    supported_parameters: ["tools"],
    architecture: { input_modalities: ["text", "image"] },
  },
];
const AIHORDE_TOP_MODELS = new Set(AIHORDE_MODELS.map((model) => model.id));

/**
 * BlockRun free lane: only these top models are strong enough for the short directory. The
 * endpoint publishes 9 free rows; Lightning and Ultra already ship through Kilo, and the nano
 * model is smaller. The four allowlisted flagships are unique to BlockRun, except Bolt, which is
 * a fast vision model with no equivalent free route.
 */
const BLOCKRUN_TOP_MODELS = new Set([
  "stepfun/step-5-preview",
  "thinkingmachines/inkling-2-small",
  "nvidia/minimax-m3.1-flash",
  "nvidia/nemotron-3.5-bolt",
]);

/**
 * Read the input window a provider publishes, in tokens. OVH lists 0 for non-chat entries and
 * some hosts use a nested { tokens } object, so anything below one short chat is ignored.
 */
export function contextWindowFor(m: RawModel): number | undefined {
  const candidates: unknown[] = [
    m.context_length,
    m.context_window,
    m.max_context_length,
    m.max_input_tokens,
    m.top_provider?.context_length,
  ];
  for (const candidate of candidates) {
    const value = candidate && typeof candidate === "object"
      ? (candidate as { tokens?: unknown }).tokens
      : candidate;
    const tokens = Number(value);
    if (Number.isFinite(tokens) && tokens >= 4_096) return Math.floor(tokens);
  }
  return undefined;
}

/**
 * A fallback window for the shipped free models, used before the picker has loaded the catalogue
 * (a saved selection can chat straight after launch). Only ids the app ships are listed here; an
 * unknown id gets no window and is never compacted on a guess.
 */
const KNOWN_CONTEXT: Record<string, Record<string, number>> = {
  llm7: { "gemma4:31b": 256_000, "gpt-oss:20b": 128_000 },
  kilo: {
    "reflection/beam-contributor": 1_048_576,
    "nvidia/nemotron-3-ultra-550b-a55b:free": 1_000_000,
    "nvidia/nemotron-3.5-super-vl:free": 1_000_000,
    "meta/muse-ember-1.1:free": 1_048_576,
    "nvidia/nemotron-3.5-lightning:free": 1_000_000,
    "google/gemma-4-31b-it:free": 262_144,
  },
  blockrun: {
    "stepfun/step-5-preview": 1_048_576,
    "thinkingmachines/inkling-2-small": 1_048_576,
    "nvidia/minimax-m3.1-flash": 1_048_576,
    "nvidia/nemotron-3.5-bolt": 131_072,
  },
};

/** The window recorded for a shipped free model, when the live catalogue has not answered yet. */
export function publishedContextWindow(providerId: string, modelId: string): number | undefined {
  const ovh = OVH_MODELS.find((model) => model.id === modelId);
  if (providerId === "ovh" && ovh) return contextWindowFor(ovh);
  const horde = AIHORDE_MODELS.find((model) => model.id === modelId);
  if (providerId === "aihorde" && horde) return contextWindowFor(horde);
  return KNOWN_CONTEXT[providerId]?.[modelId];
}

/**
 * Narrow a live catalog to models the selected access path can actually use. LLM7 publishes
 * paid and free ids together, so showing a usage-based id under its keyless provider would
 * offer a model that always fails. Kilo likewise publishes its whole paid catalogue beside the
 * anonymous free lane. OVHcloud has one anonymous lane but many non-chat or small entries.
 * Other providers are left untouched.
 */
export function listableModels(providerId: string, raw: RawModel[]): RawModel[] {
  const chat = raw.filter(isChatModel);
  if (providerId === "ovh") return chat.filter((m) => OVH_TOP_MODELS.has(m.id));
  if (providerId === "aihorde") return chat.filter((m) => AIHORDE_TOP_MODELS.has(m.id));
  if (providerId === "blockrun") {
    // Keep the free flag as the gate: the same catalog lists 85 paid models.
    return chat.filter((m) => BLOCKRUN_TOP_MODELS.has(m.id) && m.billing_mode === "free");
  }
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
 * Vercel sends `reasoning_options`, Kilo sends `opencode.reasoning_options` and variants, and
 * all list `reasoning` in `supported_parameters`. A provider with none of those fields gets no
 * capability: the app must not invent levels.
 */
export function reasoningFor(m: RawModel): ReasoningCapability | undefined {
  const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : undefined;
  const tags = Array.isArray(m.tags) ? m.tags : undefined;
  const topOptions = Array.isArray(m.reasoning_options)
    ? (m.reasoning_options as Array<{ type?: unknown; values?: unknown }>)
    : undefined;
  // Kilo publishes the same effort option list inside opencode; it is the source of its free
  // variants' exact levels (Muse Ember reaches max, Nemotron offers none/medium/high).
  const kiloOptions = Array.isArray(m.opencode?.reasoning_options)
    ? (m.opencode.reasoning_options as Array<{ type?: unknown; values?: unknown }>)
    : undefined;
  const options = topOptions ?? kiloOptions;
  const optionEfforts = levelsFrom(options?.find((o) => String(o.type ?? "").toLowerCase() === "effort")?.values);
  const kiloVariants = m.opencode?.variants && typeof m.opencode.variants === "object"
    && !Array.isArray(m.opencode.variants)
    ? Object.values(m.opencode.variants as Record<string, unknown>).map((variant) => {
        const reasoning = variant && typeof variant === "object"
          ? (variant as { reasoning?: { effort?: unknown } }).reasoning
          : undefined;
        return reasoning?.effort;
      })
    : undefined;
  const variantEfforts = levelsFrom(kiloVariants);
  const publishedEfforts = optionEfforts ?? levelsFrom(m.reasoning?.supported_efforts) ?? variantEfforts;
  const efforts = publishedEfforts;
  const providerReasoning = m.capabilities?.reasoning === true;
  const supported = providerReasoning || !!m.reasoning || !!params?.includes("reasoning") || !!tags?.includes("reasoning") || !!optionEfforts || !!variantEfforts;
  const knowsAnything = providerReasoning || !!m.reasoning || params !== undefined || tags !== undefined || options !== undefined || !!m.opencode;
  if (!knowsAnything) return undefined;
  const rawDefault = m.reasoning?.default_effort;
  const defaultEffort = typeof rawDefault === "string" ? rawDefault.trim().toLowerCase() : undefined;
  return {
    supported,
    ...(efforts ? { efforts } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
    ...(m.reasoning?.mandatory === true ? { mandatory: true } : {}),
    ...(publishedEfforts ? { source: "provider" as const } : {}),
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
    const providerVision = typeof m.capabilities?.vision === "boolean" ? m.capabilities.vision : undefined;
    const supported = Array.isArray(m.supported_parameters) ? m.supported_parameters : undefined;
    const contextWindow = contextWindowFor(m);
    return {
      id: m.id,
      name: (m.name ?? m.display_name)?.trim() || undefined,
      streaming: m.capabilities?.streaming ?? m.stream ?? true,
      // LLM7 publishes its tool flag at the top level, not under capabilities. Kilo and
      // OpenRouter publish capabilities in supported_parameters, where `tools` is authoritative.
      toolCalls: m.capabilities?.toolCalls ?? m.capabilities?.tools ?? m.tools_calling
        ?? (supported ? supported.includes("tools") : true),
      free: m.billing_mode === "free" || isFreeModel(m.id, m.pricing),
      ...(providerVision !== undefined
        ? { vision: providerVision }
        : modalities
          ? { vision: modalities.includes("image") }
          : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(m.mayTrainOnYourPrompts === true ? { trainsOnPrompts: true } : {}),
      ...(contextWindow ? { contextWindow } : {}),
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
  return /(^|[/:_-])((gpt-4o|gpt-4\.1|gpt-5|o3|o4-mini|claude-3|claude-4|claude-sonnet|claude-haiku)[a-z0-9.-]*)$/i.test(id)
    || /(-vl\b|vision|pixtral|llava|moondream|internvl|glm-4v|qwen[0-9.]*-vl)/i.test(id)
    || /(claude|gpt-4o|gpt-5)/i.test(id);
}
