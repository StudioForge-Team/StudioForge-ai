import type { ChatMode } from "./modes";
import { WRITE_TOOLS } from "./studioTools";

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

export function toolAllowedInMode(name: string, mode: ChatMode): boolean {
  return mode !== "Plan" || !PLAN_BLOCKED.has(name);
}

/** Appended to the system prompt so the model states a plan instead of pretending to act. */
export function planModeGuidance(mode: ChatMode): string {
  if (mode !== "Plan") return "";
  return "\n\nPlan mode: inspect the project with read-only tools, then give a concrete plan covering the exact instances or scripts, the changes, risks and verification. Do not modify Studio, run play or input, generate assets, or claim that anything changed. Tell the user to switch to Build mode before implementation.";
}

/** The work contract for every Build turn, not a separate mode: plan, inspect, change once, verify. */
export function buildGuidance(mode: ChatMode): string {
  if (mode !== "Build") return "";
  return "\n\nBuild contract: work as a senior Roblox engineer. First write a short plan with the exact scripts, instances and checks. Inspect with read-only tools in parallel before you change anything. Make the smallest correct change, then verify it with a second tool call: read the changed instance or run a focused test. If a call fails, change the argument, tool or approach; never repeat the same call. After the build, re-read the result, fix any regression and report the evidence. If a tool result starts with [StudioForge preflight], apply the listed fix before anything else. When a copyable Roblox recipe is supplied in the system prompt, start from it and change only the names and values the request asks for. If a tool result starts with [StudioForge review], fix every listed intent issue before you call the work finished. Do not stop at a plan or at a description of work.";
}
