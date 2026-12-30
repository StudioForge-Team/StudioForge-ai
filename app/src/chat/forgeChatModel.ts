/** The assistant's display label and app-owned model profile. Replies run on our own model on this PC. */
export const FORGE_CHAT_NAME = "Forge V1.0";
/** Local server for StudioForge's own model on this PC. */
export const FORGE_CHAT_BASE_URL = "http://127.0.0.1:11435/v1";
export const FORGE_CHAT_MODEL = "forge-ai-v1.0";
export const FORGE_CHAT_PROVIDER = "forge";
/** 5M is local chat memory; the local model reads up to 16K per request. */
export const FORGE_CHAT_CONTEXT = 5_000_000;
export const FORGE_CHAT_REQUEST_CONTEXT = 16_384;
/** The declared engine behind Forge V1.0: StudioForge's own model, never Qwen. */
export const FORGE_CHAT_ENGINE_NAME = "StudioForge own model";

/** Forge V1.0 exposes every effort plus Auto; the level is sent in Forge's own instructions. */
export const FORGE_CHAT_REASONING = {
  supported: true,
  efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
  defaultEffort: "high",
  source: "model" as const,
  note: `Every level is available for ${FORGE_CHAT_NAME}. A higher level thinks longer, tries and tests more, and retries more fixes on this PC. Ultra is the top level, and Ultracode (optional, at Ultra) keeps working until a deadline you choose.`,
};
