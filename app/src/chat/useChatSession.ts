import { useEffect, useReducer, useRef } from "react";
import {
  chatSessionReducer,
  createChatSession,
  type ChatAttachment,
  type DraftSnapshot,
} from "./chatSession";
import {
  createComposerHistory,
  recordComposerChange,
  recordComposerReset,
  redoComposer,
  resetComposerHistory,
  undoComposer,
} from "./composerHistory";

/**
 * React shell around the pure chat-session reducer. App owns the transcript; this hook owns
 * everything the composer, edit strip, kept drafts and per-chat drafts need.
 */
export function useChatSession(initialKey: string) {
  const [state, dispatch] = useReducer(chatSessionReducer, initialKey, createChatSession);
  const history = useRef(createComposerHistory(""));
  // The value this hook last recorded itself. A reducer action that changes the input without
  // this marker is a programmatic rewrite and becomes its own undo step.
  const recorded = useRef(state.input);
  const sessionKey = `${state.draftKey}\u0000${state.editAt ?? ""}`;
  const lastSessionKey = useRef(sessionKey);

  // A different chat or edit target starts a fresh history; undoing must not cross chats.
  useEffect(() => {
    if (lastSessionKey.current === sessionKey) return;
    lastSessionKey.current = sessionKey;
    recorded.current = state.input;
    resetComposerHistory(history.current, state.input);
    // state.input is read only when the session key changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  useEffect(() => {
    if (state.input === recorded.current) return;
    recordComposerReset(history.current, state.input);
    recorded.current = state.input;
  }, [state.input]);

  return {
    ...state,
    setInput: (value: string) => {
      recordComposerChange(history.current, value);
      recorded.current = value;
      dispatch({ type: "input", value });
    },
    undoInput: () => {
      const value = undoComposer(history.current, state.input);
      if (value === null) return false;
      recorded.current = value;
      dispatch({ type: "input", value });
      return true;
    },
    redoInput: () => {
      const value = redoComposer(history.current, state.input);
      if (value === null) return false;
      recorded.current = value;
      dispatch({ type: "input", value });
      return true;
    },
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
