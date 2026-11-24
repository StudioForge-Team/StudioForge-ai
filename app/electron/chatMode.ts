import { WRITE_TOOLS } from "./studioTools";

export type ChatMode = "Build" | "Plan";

/** Side effects are never offered in Plan mode, including local asset generation and play input. */
const PLAN_BLOCKED = new Set<string>([
  ...WRITE_TOOLS,
  "start_stop_play",
  "user_mouse_input",
  "user_keyboard_input",
  "generate_3d_model",
  "generate_image",
  "generate_sound",
]);

export function normalizeChatMode(value: unknown): ChatMode {
  return value === "Plan" ? "Plan" : "Build";
}

export function toolAllowedInMode(name: string, mode: ChatMode): boolean {
  return mode !== "Plan" || !PLAN_BLOCKED.has(name);
}

/** Appended to the system prompt so the model states a plan instead of pretending to act. */
export function planModeGuidance(mode: ChatMode): string {
  if (mode !== "Plan") return "";
  return "\n\nPlan mode: inspect the project with read-only tools, then give a concrete plan covering the exact instances or scripts, the changes, risks and verification. Do not modify Studio, run play or input, generate assets, or claim that anything changed. Tell the user to switch to Build mode before implementation.";
}
