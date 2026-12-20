import type { ReasoningCapability } from "./modelList";
import { startingThinking } from "./reasoning";

const ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"];
const VALID_LEVELS = ["auto", "none", ...ORDER];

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
 * A saved level is kept only when the model publishes it, or when it is the app's mapped "max"
 * entry on a model with a high enough level. Any other saved level starts at the strongest level
 * the model publishes, so the picker, the composer and the request always agree. A model without
 * reasoning support keeps the current value because no effort is sent. A reasoning model with no
 * selectable levels keeps an explicit level or uses automatic.
 */
export function resolveThinkingLevel(settings: ThinkingSettings): ThinkingResolution {
  const cap = settings.modelReasoning;
  const current = settings.thinking?.trim().toLowerCase() ?? "";
  if (!cap?.supported) {
    return { thinking: settings.thinking?.trim() || "medium", changed: false };
  }
  if (!cap.efforts?.length) {
    if (current && VALID_LEVELS.includes(current)) return { thinking: current, changed: false };
    return { thinking: "auto", changed: true };
  }
  const levels = cap.efforts.map((level) => level.toLowerCase());
  const keepsMax = current === "max"
    && (levels.includes("max") || levels.includes("high") || levels.includes("xhigh"));
  if (current && (levels.includes(current) || keepsMax)) {
    return { thinking: current, changed: false };
  }
  return { thinking: startingThinking(cap), changed: true };
}
