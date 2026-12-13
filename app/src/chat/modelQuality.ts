/**
 * The quality rules behind the one free-model directory.
 *
 * The directory only receives models a free route can actually serve. These rules decide which
 * of those are worth showing and how they are grouped: strong general models lead and everyday
 * models follow. Fast-starting flagships are kept high enough to find. Anything that is not a
 * real chat model, is too small to be useful, has no Studio tools, or is a paid placeholder never
 * reaches a row.
 *
 * Every model here comes from a free route, so a weak or unknown row cannot hide behind an
 * account or a paid plan. A few rows use a free route the app owner supplies.
 *
 * Kept in src/chat so both the renderer and the Node tests can build it without Electron.
 */

export type ModelTier = "powerful" | "standard" | "local";

export type ModelTierMeta = {
  label: string;
  hint: string;
  order: number;
};

const TIER_META: Record<ModelTier, ModelTierMeta> = {
  powerful: {
    label: "Powerful",
    hint: "The strongest free models for real work",
    order: 0,
  },
  standard: {
    label: "Standard",
    hint: "Good free models for everyday chats and quick edits",
    order: 1,
  },
  local: {
    label: "On this PC",
    hint: "Runs locally; nothing leaves this computer",
    order: 2,
  },
};

export function modelTierMeta(tier: ModelTier): ModelTierMeta {
  return TIER_META[tier];
}

/** Providers whose models run on the machine rather than through a remote free route. */
const LOCAL_PROVIDERS = new Set(["ollama", "lmstudio", "custom"]);

/** True when a provider's models run on this PC instead of through a remote free lane. */
export function isLocalProvider(providerId: string): boolean {
  return LOCAL_PROVIDERS.has(providerId);
}

/** A model identity is all these rules need, so the module stays test-buildable on its own. */
export type ModelIdentity = {
  id: string;
  free?: boolean;
  /** False when the provider says the model cannot call Studio tools. */
  toolCalls?: boolean;
};

const POWERFUL_ID = [
  /inkling-2-small/i,
  /inkling-2-mini/i,
  /minimax-m3\.1-flash/i,
  /stepfun\/step-5/i,
  /stepfun-ai\/step-5/i,
  /qwen3\.8-27b/i,
  /qwen3\.8-flash/i,
  /qwen4-35b-a3b/i,
  /qwen3\.6-27b/i,
  /qwen3\.6-35b-a3b/i,
  /reflection\/beam/i,
  /nemotron-3-ultra/i,
  /nemotron-3\.5-super/i,
  /nemotron-3\.5-lightning/i,
  /nemotron-3\.5-bolt/i,
  /muse-ember/i,
  /deepseek-(?:v[34](?:\.[0-9]+)?|r1)/i,
  /glm-5\.3/i,
  /(^|[/:_.-])gemini-(?:4|3\.8)/i,
  /gpt-oss-?120b/i,
  /(^|[/:_.-])gpt-[56](?![a-z0-9.]*mini|[a-z0-9.]*nano)/i,
  /(^|[/:_.-])claude-(?:opus|sonnet)([/:_.-]|$)/i,
  /(^|[/:_.-])(?:mistral-large|command-a|llama-?4-(?:maverick|scout)|qwen3-(?:235b|480b))([/:_.-]|$)/i,
];

/**
 * A strong general model, or a provider's flagship, earns the Powerful section. Everything else
 * that survived the free-quality filter is a Standard model: still useful, just not the first
 * pick for a real build.
 */
export function classifyModel(providerId: string, model: ModelIdentity): ModelTier {
  if (isLocalProvider(providerId)) return "local";
  if (providerId === "pollinations" && model.id.toLowerCase() === "openai-fast") return "powerful";
  return POWERFUL_ID.some((pattern) => pattern.test(model.id)) ? "powerful" : "standard";
}

/**
 * Identifiers that are not a general chat model worth handing a Studio task to. The provider
 * catalogue already drops embeddings, speech and image endpoints; these rules catch the rest of
 * the low-value free lane: tiny parameter counts, test/demo ids, specialised utilities and the
 * two free routers (which pick an unknown model rather than being one).
 */
const NOT_A_GOOD_CHAT_MODEL = [
  /(^|[/:_.-])(test|demo|dummy|debug|tiny|uncensored|nsfw|roleplay|dolphin|abliterated|base|embed|embedding|guard|moderation)([/:_.-]|$)/i,
  /(^|[/:_.-])[1-4](?:\.[0-9]+)?b([/:_.-]|$)/i,
  /(^|[/:_.-])toolcall([/:_.-]|$)/i,
  /(^|\/)(?:kilo-auto|openrouter)\/free$/i,
  // An anonymous early-access route stays out until it publishes a quality fact.
  /(^|[/:_.-])glyph-cluster([/:_.-]|$)/i,
];

/**
 * A remote model needs a known quality rank. Unknown and low-value free ids stay out: the picker
 * is a short list of models that are worth a Studio task, not every id a gateway can route.
 */
const MIN_REMOTE_QUALITY_RANK = 75;

/**
 * Remote rows must be free on their free lane, must look like a real chat model, must be able to
 * call Studio tools, and must rank as a strong model. A model installed on this PC is always kept:
 * the reader chose to install it, even if it is small or chat-only.
 */
export function isQualityFreeModel(providerId: string, model: ModelIdentity): boolean {
  if (isLocalProvider(providerId)) return true;
  if (model.free === false) return false;
  if (model.toolCalls === false) return false;
  const id = model.id.trim();
  if (!id) return false;
  if (NOT_A_GOOD_CHAT_MODEL.some((pattern) => pattern.test(id))) return false;
  return qualityRank(providerId, model) >= MIN_REMOTE_QUALITY_RANK;
}

/** A stable opinionated order inside a section: flagships first, everyday models after. */
const QUALITY_RANK: Array<[RegExp, number]> = [
  [/gemini-4-hydrogen/i, 115],
  [/gemini-3\.8-flash/i, 110],
  // Inkling 2 Small is strong, but a 60-second no-response probe keeps it out of the first rows.
  [/thinkingmachines\/inkling-2-small/i, 90],
  // DeepSeek V4.1 leads the independent free-model coding scores and needs no extra key.
  [/deepseek-v4\.1/i, 104],
  [/minimax-m3\.1-flash/i, 103],
  [/stepfun\/step-5/i, 102],
  [/qwen3\.8-27b/i, 101],
  [/reflection\/beam/i, 100],
  // Newer than 3.5 and stronger on agentic coding, but still below the 3.8 flagship.
  [/qwen3\.6-27b/i, 98],
  // 3.5 Super leads the older 3 Ultra, and Bolt is the fast 74B vision model below both.
  [/nemotron-3\.5-super/i, 97],
  [/nemotron-3-ultra/i, 96],
  [/nemotron-3\.5-bolt/i, 95],
  [/muse-ember/i, 94],
  [/gpt-oss-?120b/i, 93],
  // The 35B-A3B MoE is lighter than the flagships but unproven on a steady free lane.
  [/qwen3\.6-35b-a3b/i, 92],
  [/nemotron-3\.5-lightning/i, 91],
  [/gpt-oss[-:]20b/i, 76],
  [/nemotron-3-nano/i, 72],
  [/particle-1/i, 68],
  [/flint/i, 66],
  [/mistral-nemo/i, 50],
];

/**
 * Ranks for the owner-keyed free routes. They are kept separate so a newly free model on one
 * keyed service cannot change the order of the keyless directory.
 */
const PROVIDER_QUALITY_RANK: Record<string, Array<[RegExp, number]>> = {
  pollinations: [
    [/openai-fast/i, 100],
  ],
  zai: [
    [/glm-4\.7-flash/i, 86],
    [/glm-4\.6v-flash/i, 84],
  ],
  nvidia: [
    [/minimax-m3\.1-flash/i, 103],
    [/glm-5\.3-flash/i, 102],
    [/step-5-preview/i, 102],
    [/mistral-large-4/i, 101],
    // The compact Mini is fast and codes well for its size.
    [/inkling-2-mini/i, 100],
    [/nemotron-3\.5-super/i, 97],
    [/nemotron-3-ultra/i, 96],
  ],
  aihorde: [
    [/qwen4-35b-a3b/i, 103],
    [/qwen3\.8-flash/i, 99],
  ],
  relay: [
    [/deepseek\/deepseek-r1:free/i, 99],
    [/gpt-oss-120b/i, 93],
    [/qwen-3-235b-a22b-instruct-2507/i, 88],
    [/glm-4\.7-flash/i, 86],
    [/qwen\/qwen3-235b-a22b:free/i, 86],
    [/glm-4\.6v-flash/i, 84],
    [/meta-llama\/llama-4-maverick:free/i, 82],
  ],
};

export function qualityRank(providerId: string, model: ModelIdentity): number {
  const specific = PROVIDER_QUALITY_RANK[providerId]?.find(([pattern]) => pattern.test(model.id));
  if (specific) return specific[1];
  const match = QUALITY_RANK.find(([pattern]) => pattern.test(model.id));
  return match ? match[1] : 40;
}
