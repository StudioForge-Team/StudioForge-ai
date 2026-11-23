import { useRef } from "react";

type Props = {
  side: "sidebar" | "studio";
  width: number;
  setWidth: (w: number) => void;
  min: number;
  max: number;
};

/** Draggable divider between panels. Arrow keys move it too, for keyboard users. */
export function Resizer({ side, width, setWidth, min, max }: Props) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const clamp = (n: number) => Math.max(min, Math.min(max, Math.round(n)));
  const label = side === "sidebar" ? "Resize sidebar" : "Resize Studio panel";

  return (
    <div
      className={`resizer resizer-${side}`}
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
        setWidth(clamp(side === "sidebar" ? drag.current.w + dx : drag.current.w - dx));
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
        setWidth(clamp(side === "sidebar" ? width + dir * step : width - dir * step));
      }}
    />
  );
}
