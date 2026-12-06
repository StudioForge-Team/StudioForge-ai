import { useCallback, useEffect, useRef, useState } from "react";
import { copyText } from "./clipboard";

export type CopyState = "idle" | "ok" | "failed";

/**
 * One copy-confirmation lifecycle for the whole chat: invoke, show the result, then return to
 * idle after a short beat. Timers are owned here so an unmount cannot update a dead component.
 */
export function useCopyFeedback(resolveText: () => string, resetMs = 1600) {
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<number | null>(null);

  const stop = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => stop, [stop]);

  const copy = useCallback(async () => {
    const text = resolveText();
    if (!text) {
      setState("failed");
      stop();
      timer.current = window.setTimeout(() => setState("idle"), resetMs);
      return false;
    }
    const ok = await copyText(text);
    setState(ok ? "ok" : "failed");
    stop();
    timer.current = window.setTimeout(() => setState("idle"), resetMs);
    return ok;
  }, [resolveText, resetMs, stop]);

  return { state, copy };
}
