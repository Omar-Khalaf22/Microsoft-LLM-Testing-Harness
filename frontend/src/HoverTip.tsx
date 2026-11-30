import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

// Shows an explanation under its child (usually a button) while the pointer is over it or it has
// keyboard focus. The popover is positioned against the viewport so scrolling panels never clip it.
export default function HoverTip({ tip, children }: { tip: ReactNode; children: ReactNode }) {
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!open || !wrap.current) return;
    const box = wrap.current.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 16);
    setPlace({ top: box.bottom + 8, left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)) });
  }, [open]);

  return (
    <span
      ref={wrap}
      className="hover-tip"
      aria-describedby={open ? id : undefined}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onKeyDown={(event) => event.key === "Escape" && setOpen(false)}
    >
      {children}
      {open && place && (
        <span role="tooltip" id={id} className="info-popover" style={{ top: place.top, left: place.left }}>
          {tip}
        </span>
      )}
    </span>
  );
}
