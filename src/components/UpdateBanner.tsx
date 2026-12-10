import { useEffect, useState } from 'react';
import { useStore } from '../store/store';
import { usePrep } from '../features/importStory';
import { useExtract } from '../features/extract';

// Tells you when a newer version has been put online, so the installed app (which phones keep
// running in the background for days) can pick it up with one tap instead of closing it twice.
// The build writes version.json next to the page; we compare it with the version we're running.

const CHECK_EVERY = 30 * 60_000;
/** Not for the dev server or the single-file build opened from disk: neither has version.json. */
const enabled = !import.meta.env.DEV && (location.protocol === 'https:' || location.hostname === 'localhost');

async function latest(): Promise<string | undefined> {
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return undefined;
    return (await res.json())?.build;
  } catch {
    return undefined; // offline: try again later
  }
}

/** Has the offline copy fetch the new page and files first, so the reload can't land on the old one. */
async function refreshOfflineCopy() {
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return;
  await new Promise<void>((done) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => done();
    sw.postMessage({ type: 'refresh' }, [ch.port2]);
    setTimeout(done, 10_000);
  });
}

export function UpdateBanner() {
  const [available, setAvailable] = useState<string>();
  const [reloading, setReloading] = useState(false);
  const [hidden, setHidden] = useState<string>();
  // A reply or side job still running would be cut off by a reload, so wait for it to finish.
  // Catch-up and Codex extraction run several jobs in a row: busy between them too.
  const preparing = usePrep((s) => s.running);
  const extracting = useExtract((s) => !!s.run?.running);
  const working = useStore((s) => !!s.streamingId || s.jobs.length > 0 || !!s.waiting);
  const busy = working || preparing || extracting;

  useEffect(() => {
    if (!enabled) return;
    let last = 0;
    const check = async () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < 60_000) return;
      last = Date.now();
      const v = await latest();
      if (v && v !== __BUILD__) setAvailable(v);
    };
    void check();
    const onVisible = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    addEventListener('focus', onVisible);
    addEventListener('online', onVisible);
    const timer = setInterval(onVisible, CHECK_EVERY);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('focus', onVisible);
      removeEventListener('online', onVisible);
      clearInterval(timer);
    };
  }, []);

  if (!available || hidden === available || busy) return null;
  const reload = async () => {
    setReloading(true);
    // Unsent text in the boxes is saved as you type, so it's back after the reload. Give a box
    // that's mid-edit a moment to write, then fetch the new version and restart into it.
    (document.activeElement as HTMLElement | null)?.blur?.();
    await refreshOfflineCopy();
    location.reload();
  };
  return (
    <div className="update-banner" role="status">
      <button className="update-go" onClick={() => void reload()} disabled={reloading}>
        {reloading ? 'Updating…' : 'A new version is available. Tap to update.'}
      </button>
      {!reloading && <button className="update-later" onClick={() => setHidden(available)} title="Not now (it'll update next time the app starts)" aria-label="Not now">×</button>}
    </div>
  );
}
