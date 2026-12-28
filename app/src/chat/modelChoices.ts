import { classifyModel, isLocalProvider, isQualityFreeModel, modelTierMeta, qualityRank, type ModelTier } from "./modelQuality";
import {
  FORGE_CHAT_MODEL,
  FORGE_CHAT_NAME,
  FORGE_CHAT_PROVIDER,
  FORGE_CHAT_REASONING,
  FORGE_CHAT_REQUEST_CONTEXT,
} from "./forgeChatModel";

/** Published model facts supplied by the renderer. Kept local so this module stays test-buildable. */
export type ModelFacts = {
  /** The one fact the directory shows under a model's name. */
  strengths?: string;
  /** The free route answered in under a second in a live start probe. */
  quickStart?: boolean;
};

/** The reasoning shape the catalogue returns, kept local so this module stays test-buildable. */
export type ModelReasoning = {
  supported: boolean;
  efforts?: string[];
  defaultEffort?: string;
  mandatory?: boolean;
  preserveReasoning?: boolean;
  maxIsMapped?: boolean;
  note?: string;
  source?: "provider" | "model";
};

/** The model shape the provider catalogue returns to the renderer. */
export type ListedModel = {
  id: string;
  name?: string;
  streaming: boolean;
  toolCalls: boolean;
  free?: boolean;
  vision?: boolean;
  reasoning?: ModelReasoning;
  facts?: ModelFacts;
  /** The published input window in tokens, when the provider reports it. */
  contextWindow?: number;
};

export type ModelCatalog = Readonly<Record<string, readonly ListedModel[] | undefined>>;

/** The picker's provider descriptor, with the recommendation resolved by the renderer. */
export type ModelProvider = {
  id: string;
  name: string;
  description: string;
  recommendedModel?: string;
  /** The app owner supplies this provider's free key; the reader supplies nothing. */
  keyed?: boolean;
};

export type ModelChoice = {
  key: string;
  providerId: string;
  providerName: string;
  /** The provider's name without its "(free)" or "(local)" suffix, for the row's second line. */
  providerLabel: string;
  model: ListedModel;
  label: string;
  recommended: boolean;
  tier: ModelTier;
  rank: number;
  facts?: ModelFacts;
  /** This row is the saved model, shown because its catalogue could not confirm it. */
  savedFallback?: boolean;
  /** This row uses a free route the app owner supplied. */
  appKey?: boolean;
  /** Lower-cased fields used by the directory search. */
  searchText: string;
  /** The published input window, shown on the row and used by the chat compactor. */
  contextWindow?: number;
};

export type ModelGroup = {
  tier: ModelTier;
  label: string;
  hint: string;
  choices: ModelChoice[];
};

/** A short list is easier to choose from; the saved model always stays visible. */
export const MODEL_DIRECTORY_LIMIT = 5;

/** Forge V1.0 is its own row, so the other free remote routes keep four places in the short list. */
const FORGE_ROUTE_LIMIT = MODEL_DIRECTORY_LIMIT - 1;

/** Facts for our app-owned model row; the local engine runs on this PC and sends nothing out. */
const FORGE_ROW_FACTS: ModelFacts = {
  strengths: "local AI · 16K context · runs on this PC",
};

export function modelChoiceKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`;
}

/** "1M context", "262K context" or "128K context" for a published token window. */
export function contextLabel(tokens: number | undefined): string {
  if (!tokens || !Number.isFinite(tokens) || tokens < 4_096) return "";
  if (tokens >= 1_000_000) return `${Math.round(tokens / 1_000_000)}M context`;
  return `${Math.round(tokens / 1_000)}K context`;
}

/** "LLM7 (free)" → "LLM7". */
export function providerLabel(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name;
}

function choiceFor(provider: ModelProvider, model: ListedModel): ModelChoice {
  const label = model.name?.trim() ?? model.id;
  const recommended = provider.recommendedModel === model.id;
  const tier = classifyModel(provider.id, model);
  const tierMeta = modelTierMeta(tier);
  const shortName = providerLabel(provider.name);
  return {
    key: modelChoiceKey(provider.id, model.id),
    providerId: provider.id,
    providerName: provider.name,
    providerLabel: shortName,
    model,
    label,
    recommended,
    tier,
    rank: qualityRank(provider.id, model),
    ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
    ...(model.facts ? { facts: model.facts } : {}),
    ...(provider.keyed ? { appKey: true } : {}),
    searchText: [
      shortName,
      provider.name,
      provider.id,
      provider.description,
      label,
      model.id,
      tierMeta.label,
      tier === "local" ? "local on this pc" : provider.keyed ? "free app key" : "free keyless",
      contextLabel(model.contextWindow),
      model.facts?.strengths ?? "",
    ].join(" ").toLowerCase(),
  };
}


/** One stable key for a model family, so two free routes cannot list the same model twice. */
export function modelFamilyKey(id: string): string {
  return id
    .toLowerCase()
    .replace(/^[^/]+\//, "")
    // NVIDIA publishes the full parameter count on the model Kilo lists without it.
    .replace(/^(nemotron-3\.5-super-vl)-\d+b-a\d+b$/i, "$1")
    .replace(/^(nemotron-3\.5-lightning)-\d+b-a\d+b$/i, "$1")
    .replace(/(?::free|\/free)$/i, "")
    .replace(/[-_.: ]?it$/i, "")
    .replace(/[^a-z0-9.]/g, "");
}

function compareChoices(
  a: ModelChoice,
  b: ModelChoice,
  current: { providerId: string; model: string },
): number {
  const byTier = modelTierMeta(a.tier).order - modelTierMeta(b.tier).order;
  if (byTier !== 0) return byTier;
  const aCurrent = a.providerId === current.providerId && a.model.id === current.model ? 1 : 0;
  const bCurrent = b.providerId === current.providerId && b.model.id === current.model ? 1 : 0;
  if (aCurrent !== bCurrent) return bCurrent - aCurrent;
  if (a.rank !== b.rank) return b.rank - a.rank;
  if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
  return a.label.localeCompare(b.label);
}

/**
 * Build the free cloud-model directory.
 *
 * Every remote provider's models are collected first, then sorted into quality sections. Inside
 * a section the active model leads, followed by the strongest free models, then the provider's
 * recommendation, then names. Retired local runtimes are kept out of this directory, and duplicate
 * families keep only the best route. The derivation is stable: opening the directory twice without
 * a catalogue change produces the same rows. With `brandForge`, our local Forge V1.0 row leads the
 * list and the free remote routes keep four places.
 */
export function buildModelChoices(
  providers: readonly ModelProvider[],
  catalog: ModelCatalog,
  current: { providerId: string; model: string },
  options?: { brandForge?: boolean },
): ModelChoice[] {
  const choices: ModelChoice[] = [];
  for (const provider of providers) {
    // The free directory is remote-only; local chat runtimes never appear here.
    if (isLocalProvider(provider.id)) continue;
    // Only real, good free chat models with Studio tools reach a row.
    const models = [...(catalog[provider.id] ?? [])]
      .filter((model) => Boolean(model.id) && isQualityFreeModel(provider.id, model));
    for (const model of models) choices.push(choiceFor(provider, model));
  }
  const sorted = choices.sort((a, b) => compareChoices(a, b, current));
  // Keep one route per family, preferring the stronger route. The directory marks a family as
  // active when its best route is shown, so a weaker saved duplicate cannot hide it.
  const families = new Map<string, ModelChoice>();
  for (const choice of sorted) {
    const family = modelFamilyKey(choice.model.id);
    const existing = families.get(family);
    if (!existing) {
      families.set(family, choice);
      continue;
    }
    // A configured owner key is the more reliable route for the same model, so it wins a tie.
    if (choice.rank > existing.rank
      || (choice.rank === existing.rank && choice.appKey === true && existing.appKey !== true)
      || (choice.rank === existing.rank && choice.appKey === existing.appKey
        && choice.recommended && !existing.recommended)) {
      families.set(family, choice);
    }
  }
  const sortedFamilies = [...families.values()].sort((a, b) => compareChoices(a, b, current));
  const currentKey = modelChoiceKey(current.providerId, current.model);
  const family = modelFamilyKey(current.model);
  const saved = sortedFamilies.find((choice) =>
    choice.key === currentKey || modelFamilyKey(choice.model.id) === family,
  );
  const limit = options?.brandForge ? FORGE_ROUTE_LIMIT : MODEL_DIRECTORY_LIMIT;
  const kept = sortedFamilies.slice(0, limit);
  if (saved && !kept.includes(saved)) kept[kept.length - 1] = saved;
  const ranked = kept.sort((a, b) => compareChoices(a, b, current));
  if (!options?.brandForge) return ranked;
  // Forge V1.0 is our own model, not a renamed third-party row. The main process runs this
  // model id on StudioForge's own model on this PC; the brand owns the name, voice and memory.
  return [
    {
      key: modelChoiceKey(FORGE_CHAT_PROVIDER, FORGE_CHAT_MODEL),
      providerId: FORGE_CHAT_PROVIDER,
      providerName: "Forge AI",
      providerLabel: "Forge AI",
      model: {
        id: FORGE_CHAT_MODEL,
        name: FORGE_CHAT_NAME,
        streaming: true,
        toolCalls: true,
        free: true,
        vision: false,
        reasoning: { ...FORGE_CHAT_REASONING, efforts: [...(FORGE_CHAT_REASONING.efforts ?? [])] },
        contextWindow: FORGE_CHAT_REQUEST_CONTEXT,
        facts: FORGE_ROW_FACTS,
      },
      label: FORGE_CHAT_NAME,
      recommended: false,
      tier: "powerful",
      rank: 1_000,
      facts: FORGE_ROW_FACTS,
      contextWindow: FORGE_CHAT_REQUEST_CONTEXT,
      searchText: "forge v1.0 forge chat forge ai v1.0 forge ai app model studioforge ai our ai own model local ai on this pc free local model trained here multi-edit internet web search powerful 5m local memory 16k request context thinking training",
    },
    ...ranked,
  ];
}

/**
 * Put the saved model back when its catalogue is unavailable, at the head of its section so a
 * failure cannot produce a second, split group for the same tier.
 */
export function insertFallbackChoice(choices: readonly ModelChoice[], fallback: ModelChoice): ModelChoice[] {
  const next = [...choices];
  if (next.some((choice) => choice.key === fallback.key)) return next;
  const order = modelTierMeta(fallback.tier).order;
  const at = next.findIndex((choice) => modelTierMeta(choice.tier).order >= order);
  if (at === -1) next.push(fallback);
  else next.splice(at, 0, fallback);
  return next;
}

/** A row for the saved model when its provider catalogue is unavailable, so selection stays visible. */
export function fallbackModelChoice(
  provider: ModelProvider,
  modelId: string,
  name?: string,
  facts?: ModelFacts,
  reasoning?: ModelReasoning,
  vision?: boolean,
  contextWindow?: number,
): ModelChoice {
  const model: ListedModel = {
    id: modelId,
    name,
    streaming: true,
    toolCalls: true,
    // The unavailable catalogue cannot confirm this id, so the UI marks the row Saved rather
    // than claiming it is a listed free model.
    ...(facts ? { facts } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(vision !== undefined ? { vision } : {}),
    ...(contextWindow ? { contextWindow } : {}),
  };
  return { ...choiceFor(provider, model), savedFallback: true };
}

/** Search matches the model, its provider, its quality section or the published description. */
export function filterModelChoices(choices: readonly ModelChoice[], query: string): ModelChoice[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...choices];
  return choices.filter((choice) => terms.every((term) => choice.searchText.includes(term)));
}

/** Contiguous quality sections: Powerful, Standard. */
export function groupModelChoices(choices: readonly ModelChoice[]): ModelGroup[] {
  const groups: ModelGroup[] = [];
  for (const choice of choices) {
    let group = groups[groups.length - 1];
    if (!group || group.tier !== choice.tier) {
      const meta = modelTierMeta(choice.tier);
      group = { tier: choice.tier, label: meta.label, hint: meta.hint, choices: [] };
      groups.push(group);
    }
    group.choices.push(choice);
  }
  return groups;
}

export function clampModelCursor(count: number, at: number): number {
  if (count <= 0) return 0;
  return Math.min(Math.max(0, at), count - 1);
}

/** Keyboard movement clamps at the first and last row instead of wrapping. */
export function stepModelCursor(count: number, at: number, delta: number): number {
  return clampModelCursor(count, clampModelCursor(count, at) + delta);
}

export function modelCursorFor(
  choices: readonly ModelChoice[],
  current: { providerId: string; model: string },
): number {
  const index = choices.findIndex((choice) => choice.key === modelChoiceKey(current.providerId, current.model));
  if (index >= 0) return index;
  // A weaker saved duplicate still points at its family's best visible route.
  const family = modelFamilyKey(current.model);
  const familyIndex = choices.findIndex((choice) => modelFamilyKey(choice.model.id) === family);
  return familyIndex >= 0 ? familyIndex : 0;
}

export function modelChoiceAt(choices: readonly ModelChoice[], at: number): ModelChoice | undefined {
  return choices[clampModelCursor(choices.length, at)];
}
