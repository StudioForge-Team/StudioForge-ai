import type { PairingState, StudioInstance, StudioTarget } from "./roblox";

/** A snapshot is always tied to the window and connection captured at turn start. */
type SnapshotBridge = {
  getState(): PairingState;
  assertTarget(target: StudioTarget): void;
  callStudioTool(name: string, args: Record<string, unknown>, signal?: AbortSignal, target?: StudioTarget): Promise<string>;
};

export class StudioSnapshotCache {
  private entry: { target: StudioTarget; at: number; text: string } | null = null;
  private generation = 0;

  constructor(private readonly ttlMs = 30_000, private readonly timeoutMs = 2_000) {}

  invalidate(): void {
    this.generation++;
    this.entry = null;
  }

  async get(bridge: SnapshotBridge, target: StudioTarget | null): Promise<string> {
    if (!target) return "";
    try {
      bridge.assertTarget(target);
    } catch {
      return "";
    }
    const state = bridge.getState();
    if (state.status !== "connected") return "";
    const cached = this.entry;
    if (cached && cached.target.id === target.id && cached.target.connection === target.connection && cached.target.selection === target.selection && Date.now() - cached.at < this.ttlMs) return cached.text;

    const generation = this.generation;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raw = "";
    try {
      raw = await Promise.race([
        bridge.callStudioTool("get_studio_state", {}, controller.signal, target),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("Studio did not answer in time"));
          }, this.timeoutMs);
        }),
      ]);
    } catch {
      // A timed-out or unavailable state request may still use the selected window's name.
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (generation !== this.generation) return "";
    try {
      bridge.assertTarget(target);
    } catch {
      return "";
    }
    const text = formatStudioState(state.instances, target.id, raw);
    this.entry = { target, at: Date.now(), text };
    return text;
  }
}

type State = { playState?: unknown; datamodelTypes?: unknown };

/**
 * One line describing what Studio has open, so the first reply is grounded in the real place
 * instead of spending a tool round asking. Unknown parts are left out rather than guessed.
 */
export function formatStudioState(instances: StudioInstance[], activeId: string | null, raw: string): string {
  const active = instances.find((i) => i.id === activeId) ?? instances[0];
  const where = active
    ? `${active.name}${active.placeId ? ` (place ${active.placeId})` : " (local place, not published)"}`
    : "";
  let state: State = {};
  try {
    state = JSON.parse(raw) as State;
  } catch {
    // Studio can reply with prose when a place is still loading; the name alone is still useful.
  }
  const play = typeof state.playState === "string" ? state.playState.trim() : "";
  const modes = Array.isArray(state.datamodelTypes)
    ? state.datamodelTypes.filter((t): t is string => typeof t === "string").slice(0, 4).join(", ")
    : "";
  return [where, play, modes && `modes ${modes}`].filter(Boolean).join(" · ");
}
