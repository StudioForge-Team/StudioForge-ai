/**
 * Cloud-chat decisions shared by the renderer and its tests: converting a saved cloud transcript
 * into a local one (closing anything a dead app left running) and deciding what the open
 * conversation should do after a pull. Neither helper touches React or Electron.
 */
import { recoverStoredMessages } from "./chatTranscript";

export type CloudToolLike = {
  id: string;
  name: string;
  status: "running" | "ok" | "failed";
  label?: string;
  detail?: string;
  startedAt?: number;
  endedAt?: number;
};

export type CloudMessageLike = {
  role: "user" | "assistant";
  content: string;
  error?: boolean;
  errorMessage?: string;
  stopped?: boolean;
  reasoning?: string;
  imageName?: string;
  tools?: CloudToolLike[];
  startedAt?: number;
  endedAt?: number;
};

export type CloudChatLike = {
  id: string;
  title: string;
  updatedAt: number;
  messages: CloudMessageLike[];
};

export type RestoredMessage = {
  role: "user" | "assistant";
  content: string;
  error?: boolean;
  errorMessage?: string;
  stopped?: boolean;
  reasoning?: string;
  image?: { name: string; dataUrl: string };
  tools?: CloudToolLike[];
  startedAt?: number;
  endedAt?: number;
};

export type RestoredChat = {
  id: string;
  title: string;
  updatedAt: number;
  messages: RestoredMessage[];
};

/** A cloud transcript has no attachment bytes, only the attachment's name. */
export function cloudChatToChat(chat: CloudChatLike, now = Date.now()): RestoredChat {
  return {
    id: chat.id,
    title: chat.title,
    updatedAt: chat.updatedAt,
    messages: recoverStoredMessages(
      chat.messages.map((message) => ({
        role: message.role,
        content: message.content,
        error: message.error,
        errorMessage: message.errorMessage,
        stopped: message.stopped,
        reasoning: message.reasoning,
        image: message.imageName ? { name: message.imageName, dataUrl: "" } : undefined,
        tools: message.tools?.map((tool) => ({
          id: tool.id,
          name: tool.name,
          status: tool.status,
          label: tool.label,
          detail: tool.detail,
          startedAt: tool.startedAt,
          endedAt: tool.endedAt,
        })),
        startedAt: message.startedAt,
        endedAt: message.endedAt,
      })),
      now,
    ),
  };
}

export type ChatHead = { id: string; updatedAt: number };

export type CloudAdoptionInput = {
  /** Chats on this PC before the tombstone filter, used to tell a fresh install from a new chat. */
  localChats: readonly ChatHead[];
  /** The merged list the pull produced. */
  mergedChats: readonly ChatHead[];
  currentActive: string | null;
  requestRunning: boolean;
  editing: boolean;
};

export type CloudAdoptionPlan = {
  nextActive: string | null;
  /** Replace the open transcript with the merged copy (fresh PC, deleted chat, remote update). */
  adoptMessages: boolean;
  /** The open conversation changed identity, so edit, find and the draft must switch too. */
  switchConversation: boolean;
  /** The open conversation was deleted remotely; stop its work before replacing it. */
  activeDeleted: boolean;
  /** The cloud copy of the open chat is newer and nothing local is using the transcript. */
  remoteAhead: boolean;
};

/**
 * Decide what a cloud pull does to the open conversation. A fresh PC adopts the newest cloud chat;
 * a PC already sitting in a new chat stays there; a deleted chat is replaced; a newer cloud copy
 * of the open chat refreshes the thread only when idle, never under a running turn or an edit.
 */
export function planCloudAdoption({
  localChats,
  mergedChats,
  currentActive,
  requestRunning,
  editing,
}: CloudAdoptionInput): CloudAdoptionPlan {
  const stillExists = !!currentActive && mergedChats.some((chat) => chat.id === currentActive);
  let nextActive = currentActive;
  if (!stillExists) {
    nextActive = currentActive === null && localChats.length > 0 ? null : mergedChats[0]?.id ?? null;
  }
  const localActive = currentActive ? localChats.find((chat) => chat.id === currentActive) : undefined;
  const mergedActive = nextActive ? mergedChats.find((chat) => chat.id === nextActive) : undefined;
  const remoteAhead = !!mergedActive
    && mergedActive.id === currentActive
    && mergedActive.updatedAt > (localActive?.updatedAt ?? 0)
    && !requestRunning
    && !editing;
  return {
    nextActive,
    adoptMessages: currentActive ? !stillExists || remoteAhead : nextActive !== null,
    switchConversation: nextActive !== currentActive,
    activeDeleted: !!currentActive && !stillExists,
    remoteAhead,
  };
}
