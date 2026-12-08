import type { ModelEntry } from "./modelList";

/**
 * Widens a thinking ladder where that is truthful.
 *
 * A model that publishes its own levels and can reach a high effort gets one extra "max" entry.
 * It is flagged `maxIsMapped`, and the request sends that model's highest real level instead,
 * so the app never invents a level the provider would reject.
 * Models whose highest level is medium are left alone: a Max that equals Medium would mislead.
 */
export function normalizeReasoning(models: ModelEntry[]): ModelEntry[] {
  return models.map((model) => {
    const reasoning = model.reasoning;
    if (!reasoning?.supported) return model;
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
