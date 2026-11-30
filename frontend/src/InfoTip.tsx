import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";

// A small "i" in a circle. Hover, focus or click shows the explanation; Escape or an outside click
// closes it. The popover is positioned against the viewport so scrolling panels never clip it.
export default function InfoTip({ children, label = "More information" }: { children: ReactNode; label?: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const open = hover || pinned;

  useEffect(() => {
    if (!open || !button.current) return;
    const box = button.current.getBoundingClientRect();
    const width = Math.min(320, window.innerWidth - 16);
    setPlace({
      top: box.bottom + 8,
      left: Math.max(8, Math.min(box.left - 8, window.innerWidth - width - 8)),
    });
  }, [open]);

  useEffect(() => {
    if (!pinned) return;
    const away = (event: MouseEvent) => {
      if (!button.current?.contains(event.target as Node)) setPinned(false);
    };
    const hide = () => setPinned(false);
    document.addEventListener("mousedown", away);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("scroll", hide, true);
    };
  }, [pinned]);

  return (
    <span className="info-tip" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button
        ref={button}
        type="button"
        className="info-button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => setPinned((value) => !value)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setPinned(false);
            setHover(false);
          }
        }}
      >
        <span aria-hidden="true">i</span>
      </button>
      {open && place && (
        <span role="tooltip" id={id} className="info-popover" style={{ top: place.top, left: place.left }}>
          {children}
        </span>
      )}
    </span>
  );
}
