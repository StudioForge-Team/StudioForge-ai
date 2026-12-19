import { useRef } from "react";

type Props = {
  width: number;
  setWidth: (w: number) => void;
  min: number;
  max: number;
};

/** Draggable divider for the chat sidebar. Arrow keys move it too, for keyboard users. */
export function Resizer({ width, setWidth, min, max }: Props) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const label = "Resize sidebar";

  return (
    <div
      className="resizer resizer-sidebar"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={`${label} — drag or use arrow keys`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, w: width };
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const dx = e.clientX - drag.current.x;
        setWidth(clamp(drag.current.w + dx));
      }}
      onPointerUp={(e) => {
        drag.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const step = e.shiftKey ? 48 : 16;
        const dir = e.key === "ArrowRight" ? 1 : -1;
        setWidth(clamp(width + dir * step));
      }}
    />
  );
}
