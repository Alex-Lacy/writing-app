// Keeping a streamed reply alive when the app goes to the background (switching apps on a phone).
//
// What browsers allow: Android Chrome keeps a hidden page's network streams running for a while
// (minutes) before freezing it; holding a Web Lock helps it count the page as busy. iOS suspends a
// hidden page's JavaScript within seconds and the open connection is usually dropped, often
// without an error until the page comes back, sometimes with a fetch that never moves again.
// Nothing a web page can do keeps it running there, so the reply picks up where it stopped as
// soon as the app is back in front.

/** Whether an error is a dropped connection (as opposed to the server answering with an error). */
export function isNetworkDrop(e: unknown): boolean {
  if ((e as Error)?.name === 'AbortError') return false;
  if (e instanceof TypeError) return true;
  const msg = (e as Error)?.message ?? '';
  return (e as Error)?.name === 'NetworkError' || /network ?error|load failed|failed to fetch|network connection was lost|connection (was )?(reset|closed|lost)|ERR_NETWORK|ERR_INTERNET_DISCONNECTED/i.test(msg);
}

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/** Resolves once the page is in front and the device is online (at once if it already is). */
export function whenForegroundAndOnline(): Promise<void> {
  if (visible() && online()) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (!visible() || !online()) return;
      document.removeEventListener('visibilitychange', check);
      removeEventListener('online', check);
      removeEventListener('pageshow', check);
      resolve();
    };
    document.addEventListener('visibilitychange', check);
    addEventListener('online', check);
    addEventListener('pageshow', check);
  });
}

/**
 * Holds a Web Lock until `release` is called, so the browser treats the page as busy and is
 * slower to freeze it in the background. Does nothing where Web Locks aren't available.
 */
export function holdBusyLock(name = 'writing-studio-generating'): () => void {
  let release = () => {};
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks?.request) return release;
  const held = new Promise<void>((r) => (release = r));
  locks.request(name, { mode: 'shared' }, () => held).catch(() => {});
  return () => release();
}

/** Hidden at least this long before a quiet stream counts as cut off on return. */
const AWAY_MS = 4000;
/** Back in front with no new text for this long: the connection is dead, so start again. */
const STALL_MS = 15000;

/** With the app in front, a reply that hasn't started in this long, or goes silent this long, is treated as cut off. */
export const FIRST_BYTE_MS = 6 * 60_000;
export const SILENT_MS = 2 * 60_000;

/**
 * Watches a stream across the app going to the background. Call `bump` whenever text arrives.
 * If the page was away for a while and, once back, nothing arrives within a few seconds, the
 * connection didn't survive (iOS often leaves it hanging): `onStall` is called once. In front, a
 * stream that doesn't start or goes silent for long counts as cut off the same way.
 */
export function watchBackground(onStall: () => void, o: { firstByteMs?: number; silentMs?: number } = {}): { bump: () => void; stop: () => void; wasHidden: () => boolean } {
  if (typeof document === 'undefined') return { bump: () => {}, stop: () => {}, wasHidden: () => false };
  let hiddenAt = document.visibilityState === 'hidden' ? Date.now() : 0;
  let everHidden = !!hiddenAt;
  let lastByte = Date.now();
  let started = false;
  let shownAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;
  // In front too: a connection can stall without closing (a proxy, a sleeping laptop's Wi-Fi).
  const firstByteMs = o.firstByteMs ?? FIRST_BYTE_MS;
  const silentMs = o.silentMs ?? SILENT_MS;
  const silence = setInterval(() => {
    if (done || document.visibilityState !== 'visible') return;
    if (Date.now() - Math.max(lastByte, shownAt) > (started ? silentMs : firstByteMs)) {
      done = true;
      onStall();
    }
  }, Math.min(10_000, silentMs / 4));
  const onChange = () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      everHidden = true;
      clearTimeout(timer);
      return;
    }
    const away = hiddenAt ? Date.now() - hiddenAt : 0;
    hiddenAt = 0;
    shownAt = Date.now();
    if (away < AWAY_MS) return;
    const since = lastByte;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!done && lastByte === since) {
        done = true;
        onStall();
      }
    }, STALL_MS);
  };
  document.addEventListener('visibilitychange', onChange);
  addEventListener('pageshow', onChange);
  return {
    bump: () => { lastByte = Date.now(); started = true; },
    /** Whether the app went to the background (or was there) at any point while watching. */
    wasHidden: () => everHidden || document.visibilityState === 'hidden',
    stop: () => {
      done = true;
      clearTimeout(timer);
      clearInterval(silence);
      document.removeEventListener('visibilitychange', onChange);
      removeEventListener('pageshow', onChange);
    },
  };
}
