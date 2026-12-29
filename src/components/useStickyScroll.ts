import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Follows new content only while you're at the bottom. Scroll up and it stays put (so you can
 * read or press buttons while a reply streams); `away` then offers a jump back to the latest.
 * With `startOf` (a selector), it follows only until that element's top reaches the top of the
 * view, so a long reply is left at its beginning.
 */
export function useStickyScroll<T extends HTMLElement>(dep: unknown, startOf?: string) {
  const ref = useRef<T>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);
  const rest = useCallback((el: T) => {
    const bottom = el.scrollHeight - el.clientHeight;
    const start = startOf ? el.querySelector(startOf) : null;
    return start ? Math.min(bottom, start.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 8) : bottom;
  }, [startOf]);
  useEffect(() => {
    const el = ref.current;
    // Someone reading further down the reply isn't pulled back to its start.
    if (el && stick.current) el.scrollTop = startOf ? Math.max(el.scrollTop, rest(el)) : rest(el);
  }, [dep, rest, startOf]);
  // A side panel opening or folding re-wraps the text: stay at the latest if that's where you were.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = el.clientWidth;
    const size = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      if (stick.current) el.scrollTop = rest(el);
    });
    size.observe(el);
    return () => size.disconnect();
  }, [rest]);
  const onScroll = useCallback((e: React.UIEvent<T>) => {
    stick.current = e.currentTarget.scrollTop > rest(e.currentTarget) - 40;
    setAway(!stick.current);
  }, [rest]);
  const jump = useCallback(() => {
    const el = ref.current;
    stick.current = true;
    setAway(false);
    el?.scrollTo({ top: rest(el), behavior: 'smooth' });
  }, [rest]);
  return { ref, onScroll, away, jump };
}
