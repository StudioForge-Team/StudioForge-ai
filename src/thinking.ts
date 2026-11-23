// Thinking controls are driven by what the provider's model list actually says.
// OpenRouter publishes supported_efforts; Vercel publishes reasoning_options. Providers that
// publish nothing get an explicitly unverified fallback rather than invented levels.

export type ReasoningCapability = {
  supported: boolean;
  efforts?: string[];
  defaultEffort?: string;
  mandatory?: boolean;
  /** Some hosts require the assistant's reasoning text to be echoed back with tool calls. */
  preserveReasoning?: boolean;
  /** "max" is the app's top entry; the request sends the model's strongest published level. */
  maxIsMapped?: boolean;
  /** Explanation shown next to the thinking control when the generic text would be misleading. */
  note?: string;
  /** "model" means the levels come from the model maker's docs, not the live model list. */
  source?: "provider" | "model";
};

export type ThinkingOption = { value: string; label: string };

export type ThinkingView = {
  options: ThinkingOption[];
  /** Value the control should display, which may differ from the saved string. */
  value: string;
  disabled: boolean;
  /** Short, visible explanation of where the levels came from. */
  note: string;
  /** True when the provider published nothing, so the fallback levels are guesses. */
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
};

export function levelLabel(value: string): string {
  const v = value.toLowerCase();
  return LABELS[v] ?? v.charAt(0).toUpperCase() + v.slice(1);
}

/** The full ladder many gateways accept; sent as-is for providers that publish nothing. */
const FALLBACK = ["minimal", "low", "medium", "high", "xhigh", "max"];

export function thinkingView(cap: ReasoningCapability | undefined, current: string | undefined): ThinkingView {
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
    return {
      options: efforts.map((e) => ({ value: e, label: levelLabel(e) })),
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
  // Nothing published. Keep the familiar levels, but never pretend they were verified.
  return {
    options: FALLBACK.map((v) => ({ value: v, label: levelLabel(v) })),
    value: FALLBACK.includes(saved) ? saved : "medium",
    disabled: false,
    note: "This provider does not publish thinking levels. The chosen effort may be ignored.",
    unknown: true,
    automatic: false,
  };
}

/** The effort to send, or undefined when the model cannot accept a published level. */
export function effortToSend(cap: ReasoningCapability | undefined, selected: string | undefined): string | undefined {
  if (cap) {
    if (!cap.supported || !cap.efforts?.length) return undefined;
    const want = (selected ?? "").toLowerCase();
    return cap.efforts.some((e) => e.toLowerCase() === want) ? want : undefined;
  }
  // Unverified providers keep the previous behaviour: send the chosen effort and let the
  // request retry drop it if the server rejects the field.
  return selected || undefined;
}
