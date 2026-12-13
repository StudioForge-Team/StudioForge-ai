import { useEffect, useRef } from "react";
import { Icon } from "../icons";

/**
 * The exact ingredients of the next request, opened from the composer's context meter. The
 * popover owns its open state so an outside click or Escape always dismisses it, even though the
 * trigger sits in a flex row that reflows at narrow conversation widths.
 */
export function ContextPopover({
  summary,
  summaryTitle,
  summaryAria,
  messages,
  steps,
  tokens,
  draftLabel,
  mode,
  studioOk,
}: {
  summary: string;
  summaryTitle: string;
  summaryAria: string;
  messages: number;
  steps: number;
  tokens: number;
  draftLabel: string;
  mode: string;
  studioOk: boolean;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const close = () => {
      if (detailsRef.current?.open) detailsRef.current.open = false;
    };
    const onPointerDown = (event: PointerEvent) => {
      const el = detailsRef.current;
      if (!el?.open || !(event.target instanceof Node) || el.contains(event.target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !detailsRef.current?.open) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <details className="ctx-wrap" ref={detailsRef}>
      <summary className="muted small ctx-meter" title={summaryTitle} aria-label={summaryAria}>
        {summary}
        <Icon name="chevron-down" size={11} />
      </summary>
      <div className="ctx-pop">
        <div className="ctx-pop-title">What this request includes</div>
        <div className="ctx-pop-row"><span>Messages</span><b>{messages}</b></div>
        <div className="ctx-pop-row"><span>Step records</span><b>{steps}</b></div>
        <div className="ctx-pop-row"><span>Estimated context</span><b>≈{tokens.toLocaleString()} tokens</b></div>
        <div className="ctx-pop-row"><span>Draft</span><b>{draftLabel}</b></div>
        <div className="ctx-pop-row"><span>Mode</span><b>{mode}</b></div>
        <div className="ctx-pop-row"><span>Studio</span><b>{studioOk ? "Linked" : "Not linked"}</b></div>
        <p>Images are counted by the provider; this estimate covers text and step records. The request also carries tool instructions, so the real size is a little larger. Older tool results and turns are compacted automatically to fit the model's window.</p>
      </div>
    </details>
  );
}
