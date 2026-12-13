import type { RawModel } from "./modelList";
import { RELAY_TOKEN, RELAY_URL } from "./relay.local";

/**
 * The app ships three free keyed providers: Z.ai, NVIDIA NIM and Google AI Studio. A local build
 * can use the owner's direct keys from the environment or the git-ignored electron/freeKeys.local.ts
 * file. A public build can use the owner-run shared relay for Z.ai or Gemini: the relay URL and a
 * public app token are baked in, while the real key stays on the relay. NVIDIA has no relay route,
 * so a public build must not carry its key; a direct Google key is for the personal build. Either
 * value stays in the main process; the window receives model rows, never a key.
 *
 * A direct key is XOR-obfuscated in the build. That stops casual extraction with `strings`; it
 * does NOT make the key secret from a determined user of the installer, because the app must
 * decode it. The relay token is not the Z.ai key; it only identifies an app build to the relay.
 */
const ZAI_DIRECT_URL = "https://api.z.ai/api/paas/v4";
const NVIDIA_DIRECT_URL = "https://integrate.api.nvidia.com/v1";
const GOOGLE_DIRECT_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const RELAY_READY = Boolean(RELAY_URL && RELAY_TOKEN);
const ZAI_BASE_URL = RELAY_READY ? RELAY_URL : ZAI_DIRECT_URL;
export type FreeKeyProvider = {
  id: string;
  name: string;
  baseUrl: string;
  /** Checked before the local key file, for a development run. */
  envVar: string;
  models: RawModel[];
};

export const FREE_KEY_PROVIDERS: readonly FreeKeyProvider[] = [
  {
    id: "zai",
    name: "Z.ai",
    baseUrl: ZAI_BASE_URL,
    envVar: RELAY_READY ? "STUDIOFORGE_RELAY_TOKEN" : "STUDIOFORGE_ZAI_KEY",
    models: [
      {
        id: "glm-4.7-flash",
        name: "GLM 4.7 Flash",
        context_length: 200_000,
        capabilities: { streaming: true, toolCalls: true, reasoning: true },
      },
      {
        id: "glm-4.6v-flash",
        name: "GLM 4.6V Flash",
        context_length: 128_000,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
    ],
  },
  {
    id: "nvidia",
    name: "NVIDIA",
    baseUrl: NVIDIA_DIRECT_URL,
    envVar: "STUDIOFORGE_NVIDIA_KEY",
    // Kimi K3.1 Pro is a free endpoint, but it did not answer a tool probe within 75 seconds,
    // so it stays out until the hosted route responds reliably. Inkling 2 Mini answered a
    // tool probe in under a second, so it ships with the flagships.
    models: [
      {
        id: "z-ai/glm-5.3-flash",
        name: "GLM 5.3 Flash",
        context_length: 1_048_576,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
      {
        id: "minimaxai/minimax-m3.1-flash",
        name: "MiniMax M3.1 Flash",
        context_length: 262_144,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
      {
        id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        name: "Nemotron 3.5 Super VL",
        context_length: 262_144,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
      {
        id: "nvidia/nemotron-3-ultra-550b-a55b",
        name: "Nemotron 3 Ultra",
        context_length: 1_048_576,
        capabilities: { streaming: true, toolCalls: true, reasoning: true },
      },
      {
        id: "stepfun-ai/step-5-preview",
        name: "Step 5 Preview",
        context_length: 1_048_576,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
      {
        id: "mistralai/mistral-large-4-1t-a52b",
        name: "Mistral Large 4",
        context_length: 262_144,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
      {
        id: "thinkingmachines/inkling-2-mini",
        name: "Inkling 2 Mini",
        context_length: 1_048_576,
        capabilities: { streaming: true, toolCalls: true, reasoning: true },
      },
    ],
  },
  {
    id: "google",
    name: "Google",
    baseUrl: GOOGLE_DIRECT_URL,
    envVar: "STUDIOFORGE_GOOGLE_KEY",
    models: [
      {
        id: "gemini-4-hydrogen",
        name: "Gemini 4 Hydrogen",
        context_length: 1_048_576,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
      {
        id: "gemini-3.8-flash",
        name: "Gemini 3.8 Flash",
        context_length: 1_048_576,
        capabilities: { streaming: true, toolCalls: true, reasoning: true, vision: true },
      },
    ],
  },
];

export type FreeKeyMap = Readonly<Record<string, string | undefined>>;

/** One complete key, or null. Keys have no spaces and fit in a small settings field. */
export function cleanFreeKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  if (key.length < 8 || key.length > 512 || /\s/.test(key)) return null;
  return key;
}

type LocalKeyModule = {
  FREE_KEYS_PAD?: unknown;
  FREE_KEYS_DATA?: unknown;
};

function objectKeys(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function decodeLocal(loaded: LocalKeyModule | undefined): Record<string, unknown> {
  if (typeof loaded?.FREE_KEYS_PAD !== "string" || typeof loaded.FREE_KEYS_DATA !== "string") return {};
  const pad = Buffer.from(loaded.FREE_KEYS_PAD, "base64");
  const data = Buffer.from(loaded.FREE_KEYS_DATA, "base64");
  if (pad.length === 0 || data.length === 0) return {};
  const clear = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) clear[i] = data[i] ^ pad[i % pad.length];
  return objectKeys(JSON.parse(clear.toString("utf8")) as unknown);
}

/** Read the optional local key module. Missing, unreadable or invalid input means no key. */
function localKeys(): Record<string, unknown> {
  try {
    return decodeLocal(require("./freeKeys.local") as LocalKeyModule | undefined);
  } catch {
    // A build with no owner key is supported.
    return {};
  }
}

let cachedKeys: Record<string, string> | null = null;

/** The keys present in this build. Cache once: both sources are fixed while the app runs. */
export function freeKeys(): Readonly<Record<string, string>> {
  if (cachedKeys) return cachedKeys;
  if (RELAY_READY) {
    // A public build must never fall back to an owner key. The worker holds the Z.ai secret.
    const environment = process.env.STUDIOFORGE_RELAY_TOKEN;
    const token = cleanFreeKey(typeof environment === "string" && environment.trim() ? environment : RELAY_TOKEN);
    cachedKeys = token ? { zai: token } : {};
    return cachedKeys;
  }
  const local = localKeys();
  const keys: Record<string, string> = {};
  for (const provider of FREE_KEY_PROVIDERS) {
    const environment = process.env[provider.envVar];
    const raw = typeof environment === "string" && environment.trim()
      ? environment
      : local[provider.id];
    const value = cleanFreeKey(raw);
    if (value) keys[provider.id] = value;
  }
  cachedKeys = keys;
  return keys;
}

export function isFreeKeyProvider(providerId: unknown): boolean {
  return typeof providerId === "string"
    && FREE_KEY_PROVIDERS.some((provider) => provider.id === providerId);
}

/** A trimmed key for one provider, or null when the build has none. */
export function freeKeyFor(providerId: string, keys: FreeKeyMap = freeKeys()): string | null {
  if (!isFreeKeyProvider(providerId)) return null;
  return cleanFreeKey(keys[providerId]);
}

/** Provider ids this build can serve, in the order the picker shows them. */
export function configuredFreeKeyProviderIds(keys: FreeKeyMap = freeKeys()): string[] {
  return FREE_KEY_PROVIDERS
    .filter((provider) => freeKeyFor(provider.id, keys) !== null)
    .map((provider) => provider.id);
}

/** The published window for a keyed model, so a saved selection can compact before a reload. */
export function keyedModelContext(providerId: string, modelId: string): number | undefined {
  const provider = FREE_KEY_PROVIDERS.find((entry) => entry.id === providerId);
  const model = provider?.models.find((entry) => entry.id === modelId);
  return typeof model?.context_length === "number" ? model.context_length : undefined;
}
