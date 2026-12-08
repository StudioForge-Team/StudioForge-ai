/**
 * The quality rules behind the one free-model directory.
 *
 * The app is deliberately keyless, so the directory only receives models a free route can
 * actually serve. These rules decide which of those are worth showing and how they are grouped:
 * strong general models lead, everyday models follow, and models installed on this PC get their
 * own section. Anything that is not a real chat model, is too small to be useful, or is a paid
 * placeholder never reaches a row.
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

/** Providers whose models run on the machine rather than through a remote keyless route. */
const LOCAL_PROVIDERS = new Set(["ollama", "lmstudio", "localai", "custom"]);

/** True when a provider's models run on this PC instead of through a remote free lane. */
export function isLocalProvider(providerId: string): boolean {
  return LOCAL_PROVIDERS.has(providerId);
}

/** A model identity is all these rules need, so the module stays test-buildable on its own. */
export type ModelIdentity = {
  id: string;
  free?: boolean;
};

const POWERFUL_ID = [
  /nemotron-3-ultra/i,
  /nemotron-3\.5-super/i,
  /nemotron-3\.5-lightning/i,
  /muse-ember/i,
  /deepseek-(?:v[34]|r1)/i,
  /(^|[/:_.-])gpt-[56](?![a-z0-9.]*mini|[a-z0-9.]*nano)/i,
  /(^|[/:_.-])(?:claude-(?:opus|sonnet)|gemini-(?:2\.5|3)(?:\.[0-9]+)?-pro)([/:_.-]|$)/i,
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
  // Unproven stealth and contributor routes stay out until they publish a quality fact.
  /(^|[/:_.-])(?:glyph-cluster|beam-contributor)([/:_.-]|$)/i,
];

/**
 * Remote rows must be free on the keyless lane and must look like a real chat model. A model
 * installed on this PC is always kept: the reader chose to install it, even if it is small.
 */
export function isQualityFreeModel(providerId: string, model: ModelIdentity): boolean {
  if (isLocalProvider(providerId)) return true;
  if (model.free === false) return false;
  const id = model.id.trim();
  if (!id) return false;
  return !NOT_A_GOOD_CHAT_MODEL.some((pattern) => pattern.test(id));
}

/** A stable opinionated order inside a section: flagships first, everyday models after. */
const QUALITY_RANK: Array<[RegExp, number]> = [
  [/nemotron-3-ultra/i, 98],
  [/nemotron-3\.5-super/i, 96],
  [/muse-ember/i, 95],
  [/nemotron-3\.5-lightning/i, 91],
  [/gemma-4/i, 80],
  [/gemma4:31b/i, 78],
  [/gpt-oss:20b/i, 76],
  [/nemotron-3-nano/i, 72],
  [/particle-1/i, 68],
  [/flint/i, 66],
  [/mistral-nemo/i, 50],
];

export function qualityRank(providerId: string, model: ModelIdentity): number {
  if (providerId === "pollinations" && model.id.toLowerCase() === "openai-fast") return 100;
  const match = QUALITY_RANK.find(([pattern]) => pattern.test(model.id));
  return match ? match[1] : 40;
}
