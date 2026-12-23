// One tab at a time. Every tab keeps its own copy of the open story in memory and saves whole
// records, so two tabs (or the installed app and a tab, which share storage) would quietly put back
// each other's old text. The tab in use holds a Web Lock; any other says so and offers to take over.
import { useSyncExternalStore } from 'react';

const NAME = 'writing-studio-tab';
/** How long a new tab waits before saying another one is in use: after a reload the old page can take a moment to let go. */
const PATIENCE_MS = 800;
/** How long the other tab gets to save before it is taken over anyway (a phone may have frozen it). */
const HANDOVER_MS = 4000;
const WATCH_MS = 1200;

export type TabState =
  | 'checking'
  /** This tab is the one in use. */
  | 'here'
  | 'elsewhere'
  /** Waiting for the other tab to save and let go. */
  | 'taking';

let state: TabState = 'checking';
const listeners = new Set<() => void>();
const set = (s: TabState) => {
  state = s;
  for (const l of listeners) l();
};

let started = false;
let channel: BroadcastChannel | undefined;
/** The lock request this tab is waiting on or holding. */
interface Claim { abort: AbortController; held: boolean }
let current: Claim | undefined;

type Note = { type: 'take'; at: number } | { type: 'ready' };

/** 'wait' stays in line until its `abort`, 'free' takes the lock only if nobody has it, 'steal' takes it anyway. */
function request(how: 'wait' | 'free' | 'steal') {
  const mine: Claim = { abort: new AbortController(), held: false };
  current = mine;
  const options: LockOptions = how === 'steal' ? { steal: true } : how === 'free' ? { ifAvailable: true } : { signal: mine.abort.signal };
  const hold = (lock: Lock | null) => {
    if (!lock || current !== mine) return;
    mine.held = true;
    clearInterval(watcher);
    set('here');
    // Kept until the tab closes, or another tab takes it over.
    return new Promise<void>(() => {});
  };
  navigator.locks.request(NAME, options, hold).catch(() => {
    if (current !== mine) return;
    // Taken over: start afresh, so nothing here can save over what the other tab does from now on.
    if (mine.held) location.reload();
    // Locks refused altogether (a page opened from disk): work as if this were the only tab.
    else if (!mine.abort.signal.aborted) set('here');
  });
}

let watcher: ReturnType<typeof setInterval> | undefined;
/**
 * Opens this tab once the other one is closed. Only while this tab is in view, and only when the
 * lock was free twice running: a reload of the tab in use lets go of it for a moment too.
 */
function waitForClose() {
  let wasFree = false;
  watcher = setInterval(async () => {
    if (state !== 'elsewhere' || document.visibilityState !== 'visible') return void (wasFree = false);
    const { held } = await navigator.locks.query();
    const free = !held?.some((l) => l.name === NAME);
    if (free && wasFree && state === 'elsewhere') request('free');
    wasFree = free;
  }, WATCH_MS);
}

/**
 * Finds out whether this tab may be used. `letGo` finishes and saves what the tab is doing, when
 * another tab wants to take over.
 */
export function claimTab(letGo: () => Promise<void>) {
  if (started) return;
  started = true;
  if (typeof navigator === 'undefined' || !navigator.locks?.request || typeof BroadcastChannel === 'undefined') return set('here');
  channel = new BroadcastChannel(NAME);
  channel.addEventListener('message', (e: MessageEvent<Note>) => {
    if (e.data?.type !== 'take' || state !== 'here') return;
    const go = () => {
      channel?.postMessage({ type: 'ready' } satisfies Note);
      location.reload();
    };
    // Frozen until now: the other tab has long taken over, so save nothing.
    if (Date.now() - e.data.at > HANDOVER_MS) return location.reload();
    letGo().then(go, go);
  });
  request('wait');
  setTimeout(() => {
    if (state !== 'checking') return;
    current?.abort.abort();
    set('elsewhere');
    waitForClose();
  }, PATIENCE_MS);
}

/** Asks the tab in use to save and stop, then uses this one. */
export async function takeOver() {
  if (state !== 'elsewhere') return;
  set('taking');
  await new Promise<void>((done) => {
    const heard = (e: MessageEvent<Note>) => e.data?.type === 'ready' && end();
    const timer = setTimeout(() => end(), HANDOVER_MS);
    const end = () => {
      clearTimeout(timer);
      channel?.removeEventListener('message', heard);
      done();
    };
    channel?.addEventListener('message', heard);
    channel?.postMessage({ type: 'take', at: Date.now() } satisfies Note);
  });
  request('steal');
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const useTab = () => useSyncExternalStore(subscribe, () => state);
