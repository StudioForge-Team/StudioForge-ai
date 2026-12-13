import { useCallback } from "react";
import { Icon } from "../icons";
import { useCopyFeedback } from "../useCopyFeedback";
import { MarkedText } from "./FindExcerpt";
import { imageLabel } from "./chatTranscript";
import type { MessageMatch } from "./chatTranscript";

export type UserMessageView = {
  content: string;
  image?: { name: string; dataUrl: string };
};

/** A sent prompt, with copy and replacement-editing actions that stay out of the reading path. */
export function UserBubble({
  message,
  onEdit,
  editing,
  index,
  highlighted,
  findMatch,
}: {
  message: UserMessageView;
  onEdit?: () => void;
  editing?: boolean;
  index: number;
  highlighted?: boolean;
  findMatch?: MessageMatch;
}) {
  const resolve = useCallback(
    () => message.content.trim() || (message.image ? imageLabel(message.image.name) : ""),
    [message.content, message.image?.name],
  );
  const { state: copied, copy } = useCopyFeedback(resolve);

  return (
    <article className={`bubble-row user ${editing ? "editing" : ""} ${findMatch ? "find-hit" : ""} ${highlighted ? "find-match" : ""}`} data-message-index={index} aria-label="Your message" aria-current={highlighted ? "true" : undefined}>
      <div className="bubble">
        {message.image && (message.image.dataUrl
          ? <img className="bubble-image" src={message.image.dataUrl} alt={message.image.name} />
          : <span className="bubble-attachment"><Icon name="image" size={13} /> {message.image.name}</span>)}
        <span className="bubble-copy"><MarkedText text={message.content} terms={findMatch?.terms ?? []} /></span>
      </div>
      <div className="bubble-actions">
        <button
          type="button"
          className="btn ghost bubble-action"
          onClick={() => void copy()}
          title={copied === "ok" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy this message"}
          aria-label={copied === "ok" ? "Message copied" : copied === "failed" ? "Copy failed" : "Copy your message"}
        >
          <Icon name={copied === "ok" ? "check" : "copy"} size={12} />
          {copied === "ok" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy"}
        </button>
        {onEdit && (
          <button
            type="button"
            className="btn ghost bubble-action"
            onClick={onEdit}
            title="Edit this message and replace the later conversation"
            aria-label="Edit your message"
          >
            <Icon name="pencil" size={12} />Edit
          </button>
        )}
        {editing && <span className="bubble-editing"><Icon name="pencil" size={11} />Editing</span>}
      </div>
    </article>
  );
}
