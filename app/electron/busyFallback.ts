/**
 * A small, ordered list of free routes that are usually less busy than the flagship the reader
 * picked. When a model answers 429/402, the chat switches to one of these for the rest of the
 * reply instead of holding the turn open for a long quota window.
 *
 * The order is deliberate:
 * 1. A different provider than the busy one, so one gateway's limit cannot block the reply.
 * 2. BlockRun first: its free lane borrows capacity, so it answers when another gateway is full.
 *    The notice names the actual model if BlockRun substitutes one.
 * 3. Kilo's fast Nemotron Lightning next; it is small, quick and has a 1M window.
 * 4. OVHcloud after that: its endpoint is dedicated, but its anonymous cap is 2 requests a minute,
 *    which a long tool loop can reach.
 * 5. LLM7 and the heavier flagships last.
 *
 * Only free routes are listed. Lightning and Ultra on BlockRun are alternate routes for models
 * the picker already shows through Kilo, so they do not add duplicate rows. No provider publishes
 * live busy data; this order is a tested heuristic, not a guarantee.
 */

export type QuietModel = {
  providerId: string;
  baseUrl: string;
  model: string;
  modelName: string;
  /** The published input window, used by the compactor after a switch. */
  contextWindow: number;
  /** The provider documents training on free prompts; the switch notice must say so. */
  trainsOnPrompts?: boolean;
};

export const QUIET_MODELS: QuietModel[] = [
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "stepfun/step-5-preview",
    modelName: "Step 5 Preview",
    contextWindow: 1_048_576,
    trainsOnPrompts: true,
  },
  {
    providerId: "kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "nvidia/nemotron-3.5-lightning:free",
    modelName: "Nemotron 3.5 Lightning",
    contextWindow: 1_000_000,
    trainsOnPrompts: true,
  },
  {
    providerId: "ovh",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    model: "DeepSeek-V4.1-Flash-1017",
    modelName: "DeepSeek V4.1 Flash",
    contextWindow: 1_048_576,
  },
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "nvidia/nemotron-3.5-bolt",
    modelName: "Nemotron 3.5 Bolt",
    contextWindow: 131_072,
    trainsOnPrompts: true,
  },
  {
    providerId: "kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "nvidia/nemotron-3.5-super-vl:free",
    modelName: "Nemotron 3.5 Super VL",
    contextWindow: 1_000_000,
    trainsOnPrompts: true,
  },
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "nvidia/nemotron-3.5-lightning",
    modelName: "Nemotron 3.5 Lightning (BlockRun)",
    contextWindow: 1_000_000,
    trainsOnPrompts: true,
  },
  {
    providerId: "ovh",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    model: "Qwen3.8-27B",
    modelName: "Qwen3.8 27B",
    contextWindow: 262_144,
  },
  {
    providerId: "kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "meta/muse-ember-1.1:free",
    modelName: "Muse Ember 1.1",
    contextWindow: 1_048_576,
    trainsOnPrompts: true,
  },
  {
    providerId: "llm7",
    baseUrl: "https://api.llm7.io/v1",
    model: "gemma4:31b",
    modelName: "Gemma 4 31B",
    contextWindow: 256_000,
  },
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "thinkingmachines/inkling-2-small",
    modelName: "Inkling 2 Small",
    contextWindow: 1_048_576,
    trainsOnPrompts: true,
  },
  {
    providerId: "ovh",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    model: "Qwen3.6-27B",
    modelName: "Qwen3.6 27B",
    contextWindow: 262_144,
  },
  {
    providerId: "kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "reflection/beam-contributor",
    modelName: "Beam 1.0 Contributor",
    contextWindow: 1_048_576,
    trainsOnPrompts: true,
  },
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "nvidia/minimax-m3.1-flash",
    modelName: "MiniMax M3.1 Flash",
    contextWindow: 1_048_576,
    trainsOnPrompts: true,
  },
  {
    providerId: "kilo",
    baseUrl: "https://ai-gateway.kilo.ai/api/v1",
    model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    modelName: "Nemotron 3 Ultra",
    contextWindow: 1_000_000,
    trainsOnPrompts: true,
  },
  {
    providerId: "blockrun",
    baseUrl: "https://blockrun.ai/api/v1",
    model: "nvidia/nemotron-3-ultra-550b",
    modelName: "Nemotron 3 Ultra (BlockRun)",
    contextWindow: 1_000_000,
    trainsOnPrompts: true,
  },
];

/** One key per route, so the same model on two providers is not treated as one. */
export function modelKey(providerId: string, model: string): string {
  return `${providerId}\u0000${model}`;
}

/** Routes that answered busy recently. The map lives for this app run only. */
const busyUntil = new Map<string, number>();

/**
 * Remember a busy route. A short provider cooldown is honoured; an hour-long quota is capped at
 * ten minutes so a later attempt is still possible without restarting the app.
 */
export function markModelBusy(
  providerId: string,
  model: string,
  retrySeconds?: number,
  now = Date.now(),
): void {
  const seconds = typeof retrySeconds === "number" && Number.isFinite(retrySeconds) && retrySeconds > 0
    ? retrySeconds
    : 120;
  const ttl = Math.min(10 * 60_000, Math.max(30_000, seconds * 1_000));
  busyUntil.set(modelKey(providerId, model), now + ttl);
}

export function isModelBusy(providerId: string, model: string, now = Date.now()): boolean {
  const until = busyUntil.get(modelKey(providerId, model));
  return until !== undefined && until > now;
}

/** Tests only: clear remembered busy routes. */
export function resetBusyState(): void {
  busyUntil.clear();
}

/**
 * The next quiet free route. It never returns the current route or one already tried in this
 * turn, and it skips routes that recently answered busy. A different provider wins over another
 * route on the same gateway, because one gateway's limit usually applies to all of its models.
 */
export function quietFallbackFor(
  currentProviderId: string,
  currentModel: string,
  tried: ReadonlySet<string> = new Set<string>(),
  now = Date.now(),
): QuietModel | null {
  const candidates = QUIET_MODELS.filter((candidate) => {
    if (candidate.providerId === currentProviderId && candidate.model === currentModel) return false;
    if (tried.has(modelKey(candidate.providerId, candidate.model))) return false;
    return !isModelBusy(candidate.providerId, candidate.model, now);
  });
  return candidates.find((candidate) => candidate.providerId !== currentProviderId)
    ?? candidates[0]
    ?? null;
}
