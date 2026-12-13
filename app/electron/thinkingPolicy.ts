import type { ReasoningCapability } from "./modelList";
import { startingThinking } from "./reasoning";

const ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"];

export type ThinkingSettings = {
  thinking?: string;
  modelReasoning?: ReasoningCapability;
};

export type ThinkingResolution = {
  thinking: string;
  changed: boolean;
};

/**
 * The one policy for a saved or newly selected model.
 *
 * A valid saved level is kept, including a deliberate lower level. Forge AI V1.0 keeps every
 * level; its request maps an unpublished level to the nearest published one. A missing level
 * starts at the strongest level the model publishes. A model without reasoning support keeps
 * the current value because no effort is sent.
 */
export function resolveThinkingLevel(settings: ThinkingSettings): ThinkingResolution {
  const cap = settings.modelReasoning;
  const current = settings.thinking?.trim().toLowerCase() ?? "";
  if (!cap?.supported) {
    return { thinking: settings.thinking?.trim() || "medium", changed: false };
  }
  // Forge AI offers every level, so a deliberate level is kept even when the provider publishes
  // only a subset; the request maps it to the nearest published level.
  if (current && ["auto", "none", ...ORDER].includes(current)) {
    return { thinking: current, changed: false };
  }
  if (!cap.efforts?.length) {
    return { thinking: "auto", changed: current !== "auto" };
  }
  return { thinking: startingThinking(cap), changed: true };
}
