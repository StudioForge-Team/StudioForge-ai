import { useReducer } from "react";
import {
  chatSessionReducer,
  createChatSession,
  type ChatAttachment,
  type DraftSnapshot,
} from "./chatSession";

/**
 * React shell around the pure chat-session reducer. App owns the transcript; this hook owns
 * everything the composer, edit strip, kept drafts and per-chat drafts need.
 */
export function useChatSession(initialKey: string) {
  const [state, dispatch] = useReducer(chatSessionReducer, initialKey, createChatSession);

  return {
    ...state,
    setInput: (value: string) => dispatch({ type: "input", value }),
    setPendingImage: (value: ChatAttachment | null) => dispatch({ type: "attach", value }),
    acknowledgeEdit: (value: boolean) => dispatch({ type: "acknowledge", value }),
    startEdit: (index: number, content: string, image: ChatAttachment | null, streaming: boolean) =>
      dispatch({ type: "startEdit", index, content, image, streaming }),
    cancelEdit: () => dispatch({ type: "cancelEdit" }),
    clearEdit: () => dispatch({ type: "clearEdit" }),
    rememberDraft: () => dispatch({ type: "remember" }),
    switchDraft: (key: string) => dispatch({ type: "switch", key }),
    loadMission: (prompt: string) => dispatch({ type: "mission", prompt }),
    restoreKeptDraft: () => dispatch({ type: "restoreKept" }),
    pushRestore: (snapshot: DraftSnapshot) => dispatch({ type: "pushRestore", snapshot }),
    clearRestore: () => dispatch({ type: "clearRestore" }),
    finishSend: (chatId?: string, keepImage = false) => dispatch({ type: "finishSend", chatId, keepImage }),
    forgetDraft: (key: string) => dispatch({ type: "forgetDraft", key }),
  };
}

export type ChatSession = ReturnType<typeof useChatSession>;
