// Thinking controls follow the provider's published levels. Forge V1.0 runs on the local engine
// on this PC, exposes every level, and reads the chosen level from Forge's instructions. Remote
// models use their published levels; providers that publish nothing get a truthful static fallback.

import { effortToSend } from "../electron/reasoning";
import type { ModelReasoning } from "./chat/modelChoices";

/** One reasoning shape shared by the provider catalogue, picker and thinking controls. */
export type ReasoningCapability = ModelReasoning;

export type ThinkingOption = { value: string; label: string };

export type ThinkingView = {
  options: ThinkingOption[];
  /** Value the control should display, which may differ from the saved string. */
  value: string;
  disabled: boolean;
  /** Short, visible explanation of where the levels came from. */
  note: string;
  /** True when the provider published nothing, so no level can be sent. */
  unknown: boolean;
  /** True when the model reasons but offers no selectable level. */
  automatic: boolean;
};

const LABELS: Record<string, string> = {
  none: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
};

export function levelLabel(value: string): string {
  const v = value.toLowerCase();
  return LABELS[v] ?? v.charAt(0).toUpperCase() + v.slice(1);
}

function publishedThinkingView(cap: ReasoningCapability | undefined, current: string | undefined): ThinkingView {
  const saved = (current ?? "medium").toLowerCase();
  if (cap && !cap.supported) {
    return {
      options: [{ value: "off", label: "Off" }],
      value: "off",
      disabled: true,
      note: "This model does not advertise thinking support.",
      unknown: false,
      automatic: false,
    };
  }
  if (cap?.supported && cap.efforts?.length) {
    const efforts = cap.efforts.map((e) => e.toLowerCase());
    const preferred =
      (saved && efforts.includes(saved) ? saved : undefined) ??
      (cap.defaultEffort && efforts.includes(cap.defaultEffort.toLowerCase()) ? cap.defaultEffort.toLowerCase() : undefined) ??
      (efforts.includes("medium") ? "medium" : efforts[0]);
    // "max" may be an app-added entry that sends the model's real top level. Label it with the
    // level the request will carry, so a Build pill never claims a level the server never sees.
    const sentTop = effortToSend(cap, "max");
    return {
      options: efforts.map((e) => ({
        value: e,
        label: cap.maxIsMapped && e === "max" && sentTop && sentTop !== "max"
          ? `Max · sends ${levelLabel(sentTop)}`
          : levelLabel(e),
      })),
      value: preferred,
      disabled: false,
      note:
        cap.note ??
        (cap.source === "model"
          ? cap.mandatory
            ? "Levels from the model maker's documentation · thinking is always on"
            : "Levels from the model maker's documentation"
          : cap.mandatory
            ? "Levels reported by the provider · thinking is always on"
            : "Levels reported by the provider"),
      unknown: false,
      automatic: false,
    };
  }
  if (cap?.supported) {
    return {
      options: [{ value: "auto", label: cap.mandatory ? "Always on" : "Automatic" }],
      value: "auto",
      disabled: true,
      note:
        cap.note ??
        (cap.mandatory
          ? "This model always thinks; the provider offers no effort levels to choose."
          : "This model thinks on its own; the provider offers no effort levels to choose."),
      unknown: false,
      automatic: true,
    };
  }
  return {
    options: [{ value: "off", label: "Not published" }],
    value: "off",
    disabled: true,
    note: "This provider publishes no thinking levels, so no effort is sent.",
    unknown: true,
    automatic: false,
  };
}

export function thinkingView(
  cap: ReasoningCapability | undefined,
  current: string | undefined,
): ThinkingView {
  return publishedThinkingView(cap, current);
}

/** The level to show for a thinking view: the chosen option, or its first safe fallback. */
export function thinkingSummary(view: ThinkingView): string {
  return view.options.find((option) => option.value === view.value)?.label ?? view.options[0]?.label ?? "Off";
}
