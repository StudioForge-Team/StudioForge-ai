import { classifyModel, isQualityFreeModel, modelTierMeta, qualityRank, type ModelTier } from "./modelQuality";

/** Published model facts supplied by the renderer. Kept local so this module stays test-buildable. */
export type ModelFacts = {
  /** The one fact the directory shows under a model's name. */
  strengths?: string;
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
  /** The provider says its free route may train on the prompts it receives. */
  trainsOnPrompts?: boolean;
};

export type ModelCatalog = Readonly<Record<string, readonly ListedModel[] | undefined>>;

/** The picker's provider descriptor, with the recommendation resolved by the renderer. */
export type ModelProvider = {
  id: string;
  name: string;
  description: string;
  recommendedModel?: string;
  /** The provider's free lane may train on prompts; used when its catalogue cannot be read. */
  trainsOnPrompts?: boolean;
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
  /** Lower-cased fields used by the directory search. */
  searchText: string;
};

export type ModelGroup = {
  tier: ModelTier;
  label: string;
  hint: string;
  choices: ModelChoice[];
};

export function modelChoiceKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`;
}

/** "LLM7 (free)" → "LLM7"; "Ollama (local, free)" → "Ollama". */
export function providerLabel(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name;
}

function choiceFor(provider: ModelProvider, model: ListedModel): ModelChoice {
  const label = model.name?.trim() || model.id;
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
    ...(model.facts ? { facts: model.facts } : {}),
    searchText: [
      shortName,
      provider.name,
      provider.id,
      provider.description,
      label,
      model.id,
      tierMeta.label,
      tier === "local" ? "local on this pc" : "free keyless",
      model.trainsOnPrompts ? "may train on prompts" : "",
      model.facts?.strengths ?? "",
    ].join(" ").toLowerCase(),
  };
}

/**
 * Build the Freebuff-style free-model directory.
 *
 * Every provider's models are collected first, then sorted into quality sections. Inside a
 * section the active model leads, followed by the strongest free models, then the provider's
 * recommendation, then names. The derivation is stable: opening the directory twice without a
 * catalogue change produces the same rows.
 */
export function buildModelChoices(
  providers: readonly ModelProvider[],
  catalog: ModelCatalog,
  current: { providerId: string; model: string },
): ModelChoice[] {
  const choices: ModelChoice[] = [];
  for (const provider of providers) {
    // Only real, good free chat models reach a row. Local runtimes keep their installed models.
    const models = [...(catalog[provider.id] ?? [])]
      .filter((model) => Boolean(model.id) && isQualityFreeModel(provider.id, model));
    for (const model of models) choices.push(choiceFor(provider, model));
  }
  return choices.sort((a, b) => {
    const byTier = modelTierMeta(a.tier).order - modelTierMeta(b.tier).order;
    if (byTier !== 0) return byTier;
    const aCurrent = a.providerId === current.providerId && a.model.id === current.model ? 1 : 0;
    const bCurrent = b.providerId === current.providerId && b.model.id === current.model ? 1 : 0;
    if (aCurrent !== bCurrent) return bCurrent - aCurrent;
    if (a.rank !== b.rank) return b.rank - a.rank;
    if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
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
    ...(provider.trainsOnPrompts ? { trainsOnPrompts: true } : {}),
  };
  return { ...choiceFor(provider, model), savedFallback: true };
}

/** Search matches the model, its provider, its quality section or the published description. */
export function filterModelChoices(choices: readonly ModelChoice[], query: string): ModelChoice[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...choices];
  return choices.filter((choice) => terms.every((term) => choice.searchText.includes(term)));
}

/** Contiguous quality sections: Powerful, Standard, On this PC. */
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
  return index >= 0 ? index : 0;
}

export function modelChoiceAt(choices: readonly ModelChoice[], at: number): ModelChoice | undefined {
  return choices[clampModelCursor(choices.length, at)];
}
