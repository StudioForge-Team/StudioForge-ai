import { estimateTokens, fitBudgetTokens } from "./contextWindow";
import { forgeChatMemoryBlock } from "./forgeChatCorpus";
import { forgeChatKnowledgeBlock } from "./forgeChatTraining";
import { FORGE_LESSON_MEMORY_CHARS, FORGE_OLDER_CHAT_MEMORY_CHARS } from "./forgeChatLimits";

export type ForgePromptInput = {
  /** True only when the reader's saved profile is Forge V1.0 before its route is resolved. */
  forge: boolean;
  latestRequest: string;
  conversationContext: string;
  messages: Array<Record<string, unknown>>;
  systemCoreHead: string;
  systemTail: string;
  modelContext?: number;
  extraTokens?: number;
  /** Reply room to hold back; Forge V1.0 passes its own 4,608-token reserve. */
  reserveTokens?: number;
};

export type ForgePromptDeps = {
  lessons?: (query: string, maxChars: number, context: string) => string;
  olderChat?: (messages: Array<Record<string, unknown>>, latestRequest: string, maxChars: number) => string;
};

export type ForgePromptBlocks = {
  systemHead: string;
  memoryGuidance: string;
};

/**
 * Add Forge V1.0's local lesson recall and older-chat memory to the request. Other models get
 * neither block. Older turns are retrieved only when the full request would not fit the model's
 * published window, so a 1M route keeps the whole chat itself.
 */
export function buildForgePromptBlocks(input: ForgePromptInput, deps: ForgePromptDeps = {}): ForgePromptBlocks {
  const lessons = input.forge
    ? (deps.lessons ?? forgeChatKnowledgeBlock)(
        input.latestRequest,
        FORGE_LESSON_MEMORY_CHARS,
        input.conversationContext,
      )
    : "";
  const systemHead = lessons ? `${input.systemCoreHead}\n\n${lessons}` : input.systemCoreHead;
  const probeTokens = estimateTokens([
    { role: "system", content: `${systemHead}${input.systemTail}` },
    ...input.messages,
  ]);
  const memory = input.forge && probeTokens > fitBudgetTokens(input.modelContext, {
    extraTokens: input.extraTokens ?? 0,
    reserveTokens: input.reserveTokens,
  })
    ? (deps.olderChat ?? forgeChatMemoryBlock)(
        input.messages,
        input.latestRequest,
        FORGE_OLDER_CHAT_MEMORY_CHARS,
      )
    : "";
  return {
    systemHead,
    memoryGuidance: memory ? `\n\n${memory}` : "",
  };
}
