import type { RefObject } from "react";
import { Icon } from "../icons";

/** Compact in-conversation find strip; Enter / Shift+Enter drive the same stepping as the buttons. */
export function FindBar({
  inputRef,
  query,
  position,
  count,
  onChange,
  onStep,
  onClose,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  position: number;
  count: number;
  onChange: (value: string) => void;
  onStep: (delta: number) => void;
  onClose: () => void;
}) {
  return (
    <div
      className="find-bar"
      role="search"
      aria-label="Find in conversation"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <Icon name="search" size={14} />
      <input
        ref={inputRef}
        className="find-input"
        type="search"
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") {
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          }
        }}
        placeholder="Find in conversation"
        aria-label="Find in conversation"
        autoComplete="off"
        spellCheck={false}
      />
      <span className="find-count" aria-live="polite">
        {!query.trim() ? "Search messages" : count === 0 ? "No matches" : `${position + 1} of ${count}`}
      </span>
      <div className="find-actions">
        <button type="button" className="icon-btn find-btn find-prev" onClick={() => onStep(-1)} disabled={count === 0} aria-label="Previous match" title="Previous match (Shift+Enter)">
          <Icon name="chevron-down" size={13} />
        </button>
        <button type="button" className="icon-btn find-btn" onClick={() => onStep(1)} disabled={count === 0} aria-label="Next match" title="Next match (Enter)">
          <Icon name="chevron-down" size={13} />
        </button>
        <button type="button" className="icon-btn find-btn find-close" onClick={onClose} aria-label="Close find" title="Close find (Esc)">
          <Icon name="x" size={13} />
        </button>
      </div>
    </div>
  );
}
