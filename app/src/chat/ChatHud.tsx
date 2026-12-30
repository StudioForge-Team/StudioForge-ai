import { Icon } from "../icons";
import { shortcutText } from "../shortcutText";
import { FORGE_CHAT_NAME } from "./forgeChatModel";
import type { CopyState } from "../useCopyFeedback";

type AgentState = { tone: string; label: string; title?: string };

/** Mission header for the conversation: title, live agent state, and its global actions. */
export function ChatHud({
  title,
  model,
  agentState,
  onAgentState,
  findOpen,
  empty,
  pinned,
  copyState,
  onFind,
  onCopyChat,
  onTogglePin,
  onNewChat,
}: {
  title: string;
  model: string;
  agentState: AgentState;
  /** When set, the state pill opens the Roblox Studio connection panel. */
  onAgentState?: () => void;
  findOpen: boolean;
  empty: boolean;
  pinned: boolean;
  copyState: CopyState;
  onFind: () => void;
  onCopyChat: () => void;
  onTogglePin: () => void;
  onNewChat: () => void;
}) {
  const copyLabel = copyState === "ok" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy chat";
  return (
    <div className="chat-hud">
      <div className="chat-hud-copy">
        <span className="chat-hud-kicker">{FORGE_CHAT_NAME} · {empty ? "Ready" : "Active mission"}</span>
        <h1 className="chat-hud-title" title={title}>{title}</h1>
      </div>
      <div className="chat-hud-meta">
        {onAgentState ? (
          <button
            type="button"
            className={`agent-state as-button ${agentState.tone}`}
            onClick={onAgentState}
            title={agentState.title ?? "Roblox Studio connection"}
            aria-label={`${agentState.label}. Open Roblox Studio connection.`}
            aria-haspopup="dialog"
          >
            <span className="agent-state-dot" aria-hidden="true" />
            <span className="agent-state-label">{agentState.label}</span>
          </button>
        ) : (
          <span className={`agent-state ${agentState.tone}`} role="status" aria-live="polite">
            <span className="agent-state-dot" aria-hidden="true" />
            <span className="agent-state-label">{agentState.label}</span>
          </span>
        )}
        <span className="chat-hud-model" title={model}>{model}</span>
        <span className="chat-hud-divider" aria-hidden="true" />
        <div className="hud-actions">
          <button
            type="button"
            className="btn ghost hud-btn"
            onClick={onTogglePin}
            disabled={empty}
            aria-pressed={pinned}
            title={pinned ? "Unpin this chat" : "Pin this chat"}
            aria-label={pinned ? "Unpin this chat" : "Pin this chat"}
          >
            <Icon name="pin" size={14} />
            <span>{pinned ? "Pinned" : "Pin"}</span>
          </button>
          <button
            type="button"
            className="btn ghost hud-btn"
            onClick={onFind}
            disabled={empty}
            aria-pressed={findOpen}
            title={`Find in conversation (${shortcutText("Ctrl", "F")})`}
            aria-label="Find in conversation"
          >
            <Icon name="search" size={14} />
            <span>Find</span>
          </button>
          <button
            type="button"
            className="btn ghost hud-btn"
            onClick={onCopyChat}
            disabled={empty}
            title={copyState === "ok" ? "Conversation copied" : copyState === "failed" ? "Copy failed" : "Copy this conversation as text"}
            aria-label={copyState === "ok" ? "Conversation copied" : copyState === "failed" ? "Copy conversation failed" : "Copy conversation"}
          >
            <Icon name={copyState === "ok" ? "check" : "copy"} size={14} />
            <span>{copyLabel}</span>
          </button>
          <button type="button" className="btn ghost hud-btn" onClick={onNewChat} title={`New chat (${shortcutText("Ctrl", "N")})`} aria-label="New chat">
            <Icon name="plus" size={14} />
            <span>New chat</span>
          </button>
        </div>
      </div>
    </div>
  );
}
