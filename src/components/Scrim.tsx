import { useEffect, useRef, type ReactNode } from 'react';

// The dimmed area behind a window (Settings, Library, Sync…). Escape closes the window on top, and
// so does a click on the dimmed area, but only a click that also started there: selecting text or
// dragging a slider and letting go outside the window must not close it.

/** Open windows' close handlers, newest last. */
const stack: { current: () => void }[] = [];

if (typeof document !== 'undefined')
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || !stack.length) return;
    e.preventDefault();
    // In a text box, the first Escape only leaves the box, so a slip of the finger while typing
    // doesn't close the window; the next one closes it.
    const el = document.activeElement;
    if (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'file'].includes(el.type))) return el.blur();
    stack.at(-1)!.current();
  });

export function Scrim({ close, children }: { close: () => void; children: ReactNode }) {
  const latest = useRef(close);
  const downHere = useRef(false);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    stack.push(latest);
    return () => {
      const i = stack.indexOf(latest);
      if (i >= 0) stack.splice(i, 1);
    };
  }, []);
  return (
    <div
      className="modal-scrim"
      onPointerDown={(e) => { downHere.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        const ok = downHere.current && e.target === e.currentTarget;
        downHere.current = false;
        if (ok) close();
      }}
    >
      {children}
    </div>
  );
}
