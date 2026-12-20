/** The assistant's display label and app-owned model profile. Replies run on the local engine on this PC. */
export const FORGE_CHAT_NAME = "Forge V1.0";
/** Local llama.cpp chat engine on this PC. */
export const FORGE_CHAT_BASE_URL = "http://127.0.0.1:11435/v1";
export const FORGE_CHAT_MODEL = "forge-ai-v1.0";
export const FORGE_CHAT_PROVIDER = "forge";
/** 5M is local chat memory; the local model reads up to 16K per request. */
export const FORGE_CHAT_CONTEXT = 5_000_000;
export const FORGE_CHAT_REQUEST_CONTEXT = 16_384;
/** The declared local engine behind Forge V1.0, shown so a user can verify it. */
export const FORGE_CHAT_ENGINE_NAME = "Qwen2.5 Coder 1.5B";

/** Forge V1.0 exposes every effort plus Auto; the level is sent in Forge's own instructions. */
export const FORGE_CHAT_REASONING = {
  supported: true,
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
  defaultEffort: "high",
  source: "model" as const,
  note: `Every level is available for ${FORGE_CHAT_NAME}. Forge includes the chosen level in its own instructions; the local engine runs on this PC.`,
};
