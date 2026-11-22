import type { ModelEntry, ReasoningCapability } from "./modelList";

/**
 * Thinking levels taken from a model's own documentation.
 *
 * NVIDIA's hosted /v1/models endpoint publishes no capabilities, so these are added only where
 * the model maker or NVIDIA documents reasoning effort for the exact model id. Nothing is
 * inferred from a model's name or family.
 */
type Known = {
  id: string;
  levels: string[];
  defaultEffort?: string;
  mandatory?: boolean;
  note?: string;
  preserveReasoning?: boolean;
};

const NVIDIA: Known[] = [
  // NVIDIA's GPT-OSS model page: "adjustable reasoning effort (low, medium, high)".
  { id: "openai/gpt-oss-20b", levels: ["low", "medium", "high"], defaultEffort: "medium" },
  // StepFun documents low/medium/high for Step 5 and the model always thinks. NVIDIA's
  // hosted route streams that thinking but does not report separate reasoning-token counts.
  {
    id: "stepfun-ai/step-5-preview",
    levels: ["low", "medium", "high"],
    defaultEffort: "low",
    mandatory: true,
    preserveReasoning: true,
    note: "StepFun documents low, medium and high · thinking is always on · Low is StudioForge's faster default"
  },
];

const BY_PROVIDER: Record<string, Known[]> = { nvidia: NVIDIA };

/** The documented capability for one exact provider/model pair, or undefined when unknown. */
export function knownReasoningFor(providerId: string, modelId: string): ReasoningCapability | undefined {
  const entry = BY_PROVIDER[providerId]?.find((k) => k.id === modelId);
  if (!entry) return undefined;
  return {
    supported: true,
    ...(entry.levels.length ? { efforts: entry.levels } : {}),
    ...(entry.defaultEffort ? { defaultEffort: entry.defaultEffort } : {}),
    ...(entry.mandatory ? { mandatory: true } : {}),
    ...(entry.note ? { note: entry.note } : {}),
    ...(entry.preserveReasoning ? { preserveReasoning: true } : {}),
    source: "model",
  };
}

/** Adds documented levels to a provider's list without touching models it has no record for. */
export function applyKnownReasoning(providerId: string, models: ModelEntry[]): ModelEntry[] {
  return models.map((model) => {
    const reasoning = knownReasoningFor(providerId, model.id);
    return reasoning ? { ...model, reasoning } : model;
  });
}

/** OpenRouter accepts these six values for any model and translates them for the target. */
export const STANDARD_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * Widens the thinking ladder where that is truthful.
 *
 * - OpenRouter documents minimal through max for every routed model, so all six are offered.
 * - A model that publishes its own levels and can reach a high effort gets one extra "max" entry.
 *   It is flagged `maxIsMapped`, and the request sends that model's highest real level instead,
 *   so the app never invents a level the provider would reject.
 * - Models whose highest level is medium are left alone: a Max that equals Medium would mislead.
 */
export function normalizeReasoning(providerId: string, models: ModelEntry[]): ModelEntry[] {
  return models.map((model) => {
    const reasoning = model.reasoning;
    if (!reasoning?.supported) return model;
    if (providerId === "openrouter") {
      return {
        ...model,
        reasoning: {
          ...reasoning,
          efforts: [...STANDARD_EFFORTS],
          maxIsMapped: false,
          note: reasoning.note ?? "OpenRouter accepts minimal through max and translates the level for the routed model",
        },
      };
    }
    const efforts = reasoning.efforts;
    if (!efforts?.length || efforts.includes("max")) return model;
    if (!efforts.includes("high") && !efforts.includes("xhigh")) return model;
    return {
      ...model,
      reasoning: {
        ...reasoning,
        efforts: [...efforts, "max"],
        maxIsMapped: true,
        note: `${reasoning.note ?? "Levels reported by the provider"} · Max uses the highest published level with a deeper verification instruction`,
      },
    };
  });
}
