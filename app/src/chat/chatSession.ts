/**
 * Chat session state that is not the transcript itself: the composer, its attachment, an armed
 * replacement edit, kept starter drafts, and per-conversation drafts. Kept in a pure reducer so
 * switching chats and cancelling an edit can be tested without mounting the app.
 */
export type ChatAttachment = { name: string; dataUrl: string };
export type DraftSnapshot = { text: string; image: ChatAttachment | null };
export type Draft = DraftSnapshot & { restore?: DraftSnapshot[] | null };

export type ChatSessionState = {
  input: string;
  pendingImage: ChatAttachment | null;
  /** Index of the user message being replaced, or null for a normal send. */
  editAt: number | null;
  editAcknowledged: boolean;
  /** Prompts displaced by starter briefs or a device pass, newest last. */
  missionRestore: DraftSnapshot[];
  /** The real composer contents hidden while an edit owns the composer. */
  editBackup: DraftSnapshot | null;
  draftKey: string;
  drafts: Record<string, Draft>;
};

export type ChatSessionAction =
  | { type: "input"; value: string }
  | { type: "attach"; value: ChatAttachment | null }
  | { type: "acknowledge"; value: boolean }
  | { type: "startEdit"; index: number; content: string; image: ChatAttachment | null; streaming: boolean }
  | { type: "cancelEdit" }
  | { type: "clearEdit" }
  | { type: "remember" }
  | { type: "switch"; key: string }
  | { type: "mission"; prompt: string }
  | { type: "restoreKept" }
  | { type: "pushRestore"; snapshot: DraftSnapshot }
  | { type: "clearRestore" }
  | { type: "finishSend"; chatId?: string; keepImage?: boolean }
  | { type: "forgetDraft"; key: string };

export function createChatSession(draftKey = "__new__"): ChatSessionState {
  return {
    input: "",
    pendingImage: null,
    editAt: null,
    editAcknowledged: false,
    missionRestore: [],
    editBackup: null,
    draftKey,
    drafts: {},
  };
}

function currentDraft(state: ChatSessionState): DraftSnapshot {
  if (state.editAt !== null && state.editBackup) return state.editBackup;
  return { text: state.input, image: state.pendingImage };
}

function normalizeRestore(restore: Draft["restore"]): DraftSnapshot[] {
  if (Array.isArray(restore)) return restore;
  return restore ? [restore] : [];
}

/** Copies the draft map once; reducers must never mutate the previous state. */
function withDraft(
  state: ChatSessionState,
  key: string,
  draft: Draft,
): Record<string, Draft> {
  return { ...state.drafts, [key]: draft };
}

export function chatSessionReducer(state: ChatSessionState, action: ChatSessionAction): ChatSessionState {
  switch (action.type) {
    case "input":
      return { ...state, input: action.value };

    case "attach":
      return { ...state, pendingImage: action.value };

    case "acknowledge":
      return { ...state, editAcknowledged: action.value };

    case "startEdit": {
      if (action.streaming || state.editAt !== null) return state;
      return {
        ...state,
        editBackup: { text: state.input, image: state.pendingImage },
        editAt: action.index,
        editAcknowledged: false,
        input: action.content,
        pendingImage: action.image,
        missionRestore: [],
      };
    }

    case "cancelEdit": {
      if (state.editAt === null) return state;
      return {
        ...state,
        editAt: null,
        editAcknowledged: false,
        editBackup: null,
        input: state.editBackup?.text ?? "",
        pendingImage: state.editBackup?.image ?? null,
      };
    }

    case "clearEdit":
      if (state.editAt === null && state.editBackup === null && !state.editAcknowledged) return state;
      return { ...state, editAt: null, editAcknowledged: false, editBackup: null };

    // While editing, the real draft is the pre-edit backup; saving the edited prompt here would
    // overwrite it and cancel would lose the user's actual text.
    case "remember":
      return {
        ...state,
        drafts: withDraft(state, state.draftKey, {
          ...currentDraft(state),
          restore: state.missionRestore,
        }),
      };

    case "switch": {
      const draft = state.drafts[action.key];
      return {
        ...state,
        draftKey: action.key,
        input: draft?.text ?? "",
        pendingImage: draft?.image ?? null,
        missionRestore: normalizeRestore(draft?.restore),
        editAt: null,
        editAcknowledged: false,
        editBackup: null,
      };
    }

    case "mission": {
      const snapshot = currentDraft(state);
      const hasDraft = Boolean(snapshot.text.trim() || snapshot.image);
      return {
        ...state,
        editAt: null,
        editAcknowledged: false,
        editBackup: null,
        input: action.prompt,
        pendingImage: null,
        missionRestore: hasDraft ? [...state.missionRestore, snapshot] : state.missionRestore,
      };
    }

    case "restoreKept": {
      const restore = state.missionRestore[state.missionRestore.length - 1];
      if (!restore) return state;
      return {
        ...state,
        missionRestore: state.missionRestore.slice(0, -1),
        input: restore.text,
        pendingImage: restore.image,
      };
    }

    case "pushRestore":
      return { ...state, missionRestore: [...state.missionRestore, action.snapshot] };

    case "clearRestore":
      return state.missionRestore.length === 0 ? state : { ...state, missionRestore: [] };

    case "forgetDraft": {
      if (!(action.key in state.drafts)) return state;
      const drafts = { ...state.drafts };
      delete drafts[action.key];
      return { ...state, drafts };
    }

    case "finishSend": {
      const key = action.chatId ?? state.draftKey;
      const drafts = { ...state.drafts };
      delete drafts[key];
      // Sending from a new chat moves it to a real id. The draft under the old key is the message
      // that was just sent, so leaving it behind would resurface it in the next new chat.
      if (state.draftKey !== key) delete drafts[state.draftKey];
      return {
        ...state,
        draftKey: key,
        drafts,
        input: "",
        pendingImage: action.keepImage ? state.pendingImage : null,
        editAt: null,
        editAcknowledged: false,
        editBackup: null,
        missionRestore: [],
      };
    }

    default:
      return state;
  }
}
