/**
 * Providers that answer without a user key. The shared relay is added separately when the owner
 * configures one. Keep this list aligned with the renderer's keyless presets.
 */
export const CORE_KEYLESS_PROVIDERS = [
  "forge",
  "aihorde",
  "pollinations",
  "llm7",
  "kilo",
  "ovh",
  "blockrun",
  "ollama",
  "lmstudio",
] as const;

export function isCoreKeylessProvider(providerId: unknown): boolean {
  return typeof providerId === "string"
    && (CORE_KEYLESS_PROVIDERS as readonly string[]).includes(providerId);
}
