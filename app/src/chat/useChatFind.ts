import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { findMessageMatches, findRevealKey, stepFindPosition, type TranscriptMessage } from "./chatTranscript";

/**
 * Find-in-conversation owns its query, position and scrolling. App only supplies the transcript
 * and the scroll container; the strip renders this state, so behavior has one home.
 */
export function useChatFind(messages: readonly TranscriptMessage[], threadRef: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const matches = open ? findMessageMatches(messages, query) : [];
  const position = matches.length === 0 ? -1 : Math.min(at, matches.length - 1);
  const current = position >= 0 ? matches[position] : undefined;
  const currentIndex = current?.index;
  // A new query can hit a different field or tool step in the same message; the key changes then
  // even when the message index does not, so the effect must watch it to reveal the new line.
  const revealKey = findRevealKey(current);

  const openFind = useCallback(() => {
    if (messages.length === 0) return;
    setOpen(true);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [messages.length]);

  const closeFind = useCallback(() => {
    setOpen(false);
    setQuery("");
    setAt(0);
  }, []);

  const changeQuery = useCallback((value: string) => {
    setQuery(value);
    setAt(0);
  }, []);

  const step = useCallback((delta: number) => {
    if (matches.length === 0) return;
    setAt((previous) => stepFindPosition(matches.length, previous, delta));
  }, [matches.length]);

  useEffect(() => {
    if (!open || currentIndex === undefined) return;
    // The matching turn expands its work group in its own effect; wait two frames so the found
    // line is laid out before centring it. Respect reduced-motion readers.
    let frame = 0;
    let cancelled = false;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (cancelled) return;
        const row = threadRef.current?.querySelector(`[data-message-index="${currentIndex}"]`);
        // Reveal the evidence line itself (not just the tall row around it), so a hit in a
        // collapsed tool record is visible with its term marked.
        const target = row?.querySelector(".find-evidence") ?? row;
        target?.scrollIntoView({
          block: "center",
          behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [currentIndex, revealKey, open, threadRef]);

  return {
    open,
    query,
    position,
    matches,
    current,
    currentIndex,
    inputRef,
    openFind,
    closeFind,
    changeQuery,
    step,
  };
}
