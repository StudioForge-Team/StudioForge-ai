import type { RobloxBridge, StudioTarget } from "./roblox";

/** Built-in skills exposed by Roblox Studio's MCP server. */
export const STUDIO_SKILLS = [
  { name: "rbx-docs-search", summary: "Look up official Roblox API and creator docs", short: "exact API signatures" },
  { name: "rbx-debug", summary: "Set breakpoints and inspect runtime state with the Luau debugger", short: "breakpoints, runtime state" },
  { name: "rbx-device-simulator-lua", summary: "Test UI across device sizes and orientations", short: "device-size UI tests" },
  { name: "rbx-scene-analysis", summary: "Analyze rendering, memory and unparented instances", short: "scene and memory audit" },
  { name: "rbx-perf-profiling", summary: "Profile CPU and GPU frame time with the MicroProfiler", short: "frame-time profiles" },
  { name: "rbx-unit-test", summary: "Write and run unit tests for ModuleScripts", short: "ModuleScript tests" },
] as const;

export type SkillName = (typeof STUDIO_SKILLS)[number]["name"];

const cache = new Map<string, string>();

/** A Studio skill request must not leave the chat waiting on the MCP bridge forever. */
const SKILL_LOAD_TIMEOUT_MS = 15_000;

/** Fetches one skill's full text from the connected Studio. Cached per app session. */
export async function loadSkill(bridge: RobloxBridge, name: SkillName, signal?: AbortSignal, target?: StudioTarget): Promise<string> {
  if (target) bridge.assertTarget(target);
  const hit = cache.get(name);
  if (hit) return hit;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), SKILL_LOAD_TIMEOUT_MS);
  try {
    const text = await bridge.callStudioTool(
      "skill",
      { skill_name: name },
      signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
      target,
    );
    cache.set(name, text);
    return text;
  } catch (err) {
    if (timeout.signal.aborted && !signal?.aborted) {
      throw new Error("Roblox Studio did not return the skill instructions within 15 seconds. Try again or continue without it.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Builds the instruction block for the skills that are enabled. Returns "" when none can be loaded. */
export async function skillBlock(bridge: RobloxBridge, enabled: SkillName[]): Promise<string> {
  if (enabled.length === 0) return "";
  const parts: string[] = [];
  for (const name of enabled) {
    try {
      parts.push(`## Skill: ${name}\n${await loadSkill(bridge, name)}`);
    } catch {
      // A missing skill must not block the chat. The model is told which one was skipped.
      parts.push(`## Skill: ${name}\n(Not loaded: Roblox Studio is not connected.)`);
    }
  }
  return parts.join("\n\n");
}

export function clearSkillCache() {
  cache.clear();
}
