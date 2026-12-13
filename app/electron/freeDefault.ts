import { startingThinking } from "./reasoning";
import {
  FORGE_CHAT_BASE_URL,
  FORGE_CHAT_MODEL,
  FORGE_CHAT_NAME,
  FORGE_CHAT_PROVIDER,
  FORGE_CHAT_REASONING,
  FORGE_CHAT_REQUEST_CONTEXT,
} from "./forgeChat";

/**
 * Forge AI is the fresh-install model. It has its own app-level id and all thinking levels;
 * the main process runs it on the local engine on this PC.
 */
export type FreeDefault = {
  providerId: string;
  baseUrl: string;
  model: string;
  modelName: string;
  thinking: string;
  modelReasoning: typeof FORGE_CHAT_REASONING;
  modelContext: number;
};

export const FREE_DEFAULT: FreeDefault = {
  providerId: FORGE_CHAT_PROVIDER,
  baseUrl: FORGE_CHAT_BASE_URL,
  model: FORGE_CHAT_MODEL,
  modelName: FORGE_CHAT_NAME,
  thinking: startingThinking(FORGE_CHAT_REASONING),
  modelReasoning: {
    ...FORGE_CHAT_REASONING,
    efforts: [...(FORGE_CHAT_REASONING.efforts ?? [])],
  },
  modelContext: FORGE_CHAT_REQUEST_CONTEXT,
};

/** A fresh copy for readSettings; never hands the stored settings the constant's arrays. */
export function freeDefaults(): FreeDefault {
  return {
    ...FREE_DEFAULT,
    modelReasoning: {
      ...FREE_DEFAULT.modelReasoning,
      efforts: [...(FREE_DEFAULT.modelReasoning.efforts ?? [])],
    },
  };
}
