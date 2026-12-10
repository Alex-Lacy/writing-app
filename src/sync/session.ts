// One sync between two devices. The host (showing the code) works out what to do, shows it, and
// on Apply sends the guest what it needs. Both sides save a snapshot first, so Undo can put
// everything back.
import { repo, type BackupData } from '../db/db';
import { uid } from '../lib/id';
import { init, selectChat, useStore, writingInto } from '../store/store';
import type { Link } from './link';
import { agreedBase, hashUnit, LIB_LIST, loadUnits, manifestOf, mergeStories, plan, type Manifest, type PlanItem, type HelperUnit, type StoryUnit, type StyleUnit, type Unit } from './units';

export interface Me { deviceId: string; deviceName: string }

export async function me(): Promise<Me> {
  let deviceId = await repo.kvGet<string>('deviceId');
  if (!deviceId) {
    deviceId = uid();
    await repo.kvPut('deviceId', deviceId);
  }
  const ua = navigator.userAgent;
  const kind = /iPhone|Android.+Mobile/.test(ua) ? 'Phone' : /iPad|Android/.test(ua) ? 'Tablet' : 'Computer';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return { deviceId, deviceName: `${kind} (${browser})` };
}

const baseKey = (peer: string) => `syncBase:${peer}`;

/** A device this one has synced with by code: they can sync again with a button, through the relay. */
export interface Pair { peerId: string; peerName: string; secret: string; pairedAt: number; lastSync?: number }
export const listPairs = async () => (await repo.kvGet<Pair[]>('syncPairs')) ?? [];
export async function savePair(p: Pair) {
  const all = (await listPairs()).filter((x) => x.peerId !== p.peerId);
  await repo.kvPut('syncPairs', [...all, p]);
  pairsChanged();
}
export async function forgetPair(peerId: string) {
  await repo.kvPut('syncPairs', (await listPairs()).filter((x) => x.peerId !== peerId));
  pairsChanged();
}
export async function touchPair(peerId: string) {
  const all = await listPairs();
  await repo.kvPut('syncPairs', all.map((x) => (x.peerId === peerId ? { ...x, lastSync: Date.now() } : x)));
  pairsChanged();
}
const pairListeners = new Set<() => void>();
export const onPairsChanged = (f: () => void) => (pairListeners.add(f), () => void pairListeners.delete(f));
const pairsChanged = () => pairListeners.forEach((f) => f());

async function localManifest(): Promise<{ units: Unit[]; manifest: Manifest }> {
  const m = await me();
  const units = await loadUnits();
  const gone = (await repo.kvGet<Record<string, number>>('syncGone')) ?? {};
  const bases: Record<string, Record<string, string>> = {};
  for (const p of await listPairs()) bases[p.peerId] = (await repo.kvGet<Record<string, string>>(baseKey(p.peerId))) ?? {};
  return { units, manifest: await manifestOf(units, m.deviceId, m.deviceName, gone, bases) };
}

type Wire =
  | { type: 'hello'; manifest: Manifest; pairKey?: string }
  | { type: 'get'; ids: string[] }
  | { type: 'units'; units: Unit[] }
  | { type: 'apply'; put: Unit[]; del: { id: string; kind: Unit['kind'] }[]; counts: Counts }
  | { type: 'applied'; skipped?: number; took?: number; deleted?: number }
  | { type: 'final'; manifest: Manifest }
  | { type: 'cancel' };
const is = (t: Wire['type']) => (m: unknown) => (m as Wire).type === t;

/** A conflict's choice: keep this device's version, the other's, or both (the other's as a copy). */
export type Choice = 'here' | 'there' | 'both';

export interface Review {
  peer: string;
  /** Plan items after checking "changed on both" ones; conflicts need a choice. */
  items: (PlanItem & { merged?: Unit })[];
}

/**
 * Pairing by code: each side sends a random half, and both keep the hash of the two as the
 * secret for syncing again without a code. The code itself is short, fine for the minute it is
 * used, but too guessable to protect every later sync.
 */
const keyHalf = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
async function pairKeyOf(a?: string, b?: string): Promise<string | undefined> {
  if (!a || !b) return undefined; // the other device is on an older version: keep the code
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode([a, b].sort().join(':')));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Host: swaps lists with the guest and works out the plan. `pairing`: connected with a code. */
export async function hostReview(link: Link, pairing = false): Promise<Review & { here: Unit[]; there: Map<string, Unit>; remote: Manifest; mine: Manifest; pairKey?: string }> {
  const { units, manifest } = await localManifest();
  const helloP = link.next<Extract<Wire, { type: 'hello' }>>(is('hello'));
  const half = pairing ? keyHalf() : undefined;
  await link.send({ type: 'hello', manifest, pairKey: half } satisfies Wire);
  const hello = await helloP;
  const remote = hello.manifest;
  const pairKey = await pairKeyOf(half, hello.pairKey);
  const mineBase = (await repo.kvGet<Record<string, string>>(baseKey(remote.deviceId))) ?? {};
  const base = agreedBase(mineBase, remote.bases?.[manifest.deviceId]);
  const items: Review['items'] = plan(manifest, remote, base);
  // Fetch what we may take, and both sides of anything changed on both.
  const want = items.filter((x) => x.there && (x.step === 'take' || x.step === 'check' || x.step === 'conflict')).map((x) => x.id);
  const there = new Map<string, Unit>();
  if (want.length) {
    const p = link.next<Extract<Wire, { type: 'units' }>>(is('units'), 300_000);
    await link.send({ type: 'get', ids: want } satisfies Wire);
    for (const u of (await p).units) there.set(u.id, u);
  }
  for (const x of items) {
    if (x.step !== 'check') continue;
    const a = units.find((u) => u.id === x.id);
    const b = there.get(x.id);
    const merged = a?.kind === 'story' && b?.kind === 'story' ? mergeStories(a, b) : undefined;
    if (!merged) {
      x.step = 'conflict';
      continue;
    }
    // One side only added messages: the longer one goes to both.
    const h = await hashUnit(merged);
    x.merged = merged;
    x.step = h === x.here?.hash ? 'give' : 'take';
    x.why = 'new messages on one device only';
  }
  return { peer: remote.deviceName, items, here: units, there, remote, mine: manifest, pairKey };
}

/** A copy of a unit with new ids, so both versions can be kept. */
export function copyOf(u: Unit, from: string): Unit {
  if (u.kind === 'book') return { ...u, id: uid(), book: { ...u.book, id: uid(), name: `${u.book.name} (${from})` } };
  if (u.kind === 'style') { const id = uid(); return { ...u, id, item: { ...u.item, id, name: `${u.item.name} (${from})` } }; }
  if (u.kind === 'prompt') { const id = uid(); return { kind: 'preset', id, item: { id, name: `Default system prompt (${from})`, systemPrompt: u.item.text } }; }
  if (u.kind === 'preset') { const id = uid(); return { ...u, id, item: { ...u.item, id, name: `${u.item.name} (${from})` } }; }
  if (u.kind === 'helper') { const id = uid(); return { ...u, id, item: { ...u.item, id, builtIn: undefined, name: `${u.item.name} (${from})` } }; }
  const chatId = uid();
  const bookId = u.book ? uid() : undefined;
  const ids = new Map(u.messages.map((m) => [m.id, uid()]));
  const s: StoryUnit = {
    kind: 'story',
    id: chatId,
    chat: {
      ...u.chat,
      id: chatId,
      title: `${u.chat.title} (${from})`,
      codexId: bookId,
      summary: u.chat.summary?.map((p) => ({ ...p, id: uid(), messageIds: p.messageIds.map((x) => ids.get(x) ?? x) })),
      checkedUpTo: u.chat.checkedUpTo && ids.get(u.chat.checkedUpTo),
      proofChecked: undefined,
    },
    messages: u.messages.map((m) => ({ ...m, id: ids.get(m.id)!, chatId })),
    book: u.book && { ...u.book, id: bookId!, chatId },
    threads: u.threads.map((t) => ({ ...t, id: uid(), chatId })),
  };
  return s;
}

/** Before a sync changes anything: a copy of just the stories and books it is about to change. */
async function snapshot(peer: string, ids: string[]) {
  await repo.kvPut('syncSnapshot', { at: Date.now(), peer, ids, data: await repo.exportSome(ids) });
}

/** Puts back everything as it was before the last sync on this device. */
export async function undoLastSync() {
  const snap = await repo.kvGet<{ at: number; peer?: string; ids?: string[]; data: BackupData }>('syncSnapshot');
  if (!snap) return false;
  if (snap.ids) await repo.restoreSome(snap.ids, snap.data);
  else await repo.restoreStories(snap.data); // saved by an older version: a copy of everything
  await repo.kvPut('syncSnapshot', undefined);
  // What was put back no longer matches what the two devices agreed on: forget those, so the
  // next sync doesn't take the older copy here for a change and send it over the newer one.
  const now = new Map((await localManifest()).manifest.items.map((x) => [x.id, x.hash]));
  for (const peer of snap.peer ? [snap.peer] : (await listPairs()).map((p) => p.peerId)) {
    const base = (await repo.kvGet<Record<string, string>>(baseKey(peer))) ?? {};
    for (const [id, h] of Object.entries(base)) if (now.get(id) !== h) delete base[id];
    await repo.kvPut(baseKey(peer), base);
  }
  await reload();
  return true;
}
export const lastSnapshotAt = async () => (await repo.kvGet<{ at: number }>('syncSnapshot'))?.at;

/**
 * Ids that changed on this device since `sent` was taken (edited while the sync was being
 * reviewed, or a reply being written into it right now). Those are left for the next sync, so a
 * plan worked out earlier never overwrites them.
 */
async function changedSince(sent: Manifest, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const writing = writingInto();
  if (writing && ids.includes(writing)) out.add(writing);
  const want = new Set(ids);
  const was = new Map(sent.items.map((x) => [x.id, x.hash]));
  const now = new Map<string, string>();
  for (const u of await loadUnits()) if (want.has(u.id)) now.set(u.id, await hashUnit(u));
  for (const id of ids) if (now.get(id) !== was.get(id)) out.add(id);
  return out;
}

async function writeUnits(put: Unit[], del: { id: string; kind: Unit['kind'] }[]) {
  // Story numbers (#1, #2…) are per device: a story keeps its number here, a new one gets the next.
  const chats = await repo.all('chats');
  let top = Math.max(0, ...chats.map((c) => c.num ?? 0));
  for (const u of put) {
    if (u.kind === 'story') {
      const mine = chats.find((c) => c.id === u.id);
      await repo.replaceStory({ ...u, chat: { ...u.chat, num: mine?.num ?? ++top } });
    }
    else if (u.kind === 'book') await repo.put('codex', u.book);
    else if (u.kind === 'preset') await repo.put('presets', u.item);
  }
  for (const d of del) {
    if (d.kind === 'story') await repo.deleteChat(d.id);
    else if (d.kind === 'book') await repo.del('codex', d.id);
    else if (d.kind === 'preset') await repo.del('presets', d.id);
  }
  // Style modules and custom Helpers live in settings: replaced or removed by id.
  const lib = put.filter((u): u is StyleUnit | HelperUnit => u.kind === 'style' || u.kind === 'helper');
  const libDel = del.filter((d) => d.kind === 'style' || d.kind === 'helper');
  const prompt = put.find((u) => u.kind === 'prompt');
  if (lib.length || libDel.length || prompt) {
    const s = await repo.getSettings();
    if (s) {
      if (prompt?.kind === 'prompt') s.defaultSystemPrompt = prompt.item.text;
      for (const kind of ['style', 'helper'] as const) {
        const key = LIB_LIST[kind];
        const mine = (s[key] ?? []) as { id: string }[];
        const add = lib.filter((u) => u.kind === kind).map((u) => ({ ...u.item }));
        const drop = new Set([...libDel.filter((d) => d.kind === kind).map((d) => d.id), ...add.map((x) => x.id)]);
        if (add.length || drop.size) (s as unknown as Record<string, unknown>)[key] = [...mine.filter((x) => !drop.has(x.id)), ...add];
      }
      await repo.putSettings(s);
    }
  }
}

async function reload() {
  const { currentChatId: cur, settingsOpen } = useStore.getState();
  await init(true);
  useStore.setState({ settingsOpen }); // a reload isn't a first run
  const chats = useStore.getState().chats;
  const pick = chats.find((c) => c.id === cur) ?? chats[0];
  if (pick) await selectChat(pick.id, true);
}

/** Host: carries out the plan on both devices. `only` limits it to one story. */
export async function hostApply(link: Link, r: Awaited<ReturnType<typeof hostReview>>, choices: Record<string, Choice>, only?: string): Promise<string> {
  const putHere: Unit[] = [];
  const delHere: { id: string; kind: Unit['kind'] }[] = [];
  const putThere: Unit[] = [];
  const delThere: { id: string; kind: Unit['kind'] }[] = [];
  const local = (id: string) => r.here.find((u) => u.id === id);
  for (const x of r.items) {
    if (only && x.id !== only) continue;
    const mine = local(x.id);
    const theirs = r.there.get(x.id);
    const step = x.step === 'conflict' ? choices[x.id] : x.step;
    if (!step) continue;
    if (x.merged) {
      // Merged from both: the same result goes to both devices.
      putHere.push(x.merged);
      putThere.push(x.merged);
    } else if (step === 'take' || (step === 'there' && theirs)) putHere.push(theirs!);
    else if (step === 'give' || (step === 'here' && mine)) putThere.push(mine!);
    else if (step === 'delete-here' || (step === 'there' && !theirs)) delHere.push({ id: x.id, kind: x.kind });
    else if (step === 'delete-there' || (step === 'here' && !mine)) delThere.push({ id: x.id, kind: x.kind });
    else if (step === 'both') {
      if (mine && theirs) {
        // This device's version keeps the id; the other's becomes a copy, on both devices.
        const copy = copyOf(theirs, `from ${r.peer.split(' ')[0].toLowerCase()}`);
        putHere.push(copy);
        putThere.push(mine, copy);
      } else if (theirs) putHere.push(theirs); // deleted here, changed there: keep it
      else if (mine) putThere.push(mine);
    }
  }
  // Anything changed here since the review is left out on both sides, for the next sync.
  const ids = [...new Set([...putHere, ...putThere].map((u) => u.id).concat([...delHere, ...delThere].map((d) => d.id)))];
  const moved = await changedSince(r.mine, ids);
  const keep = <T extends { id: string }>(xs: T[]) => xs.filter((x) => !moved.has(x.id));
  const counts: Counts = { took: keep(putHere).length, deleted: keep(delHere).length, gave: keep(putThere).length, removed: keep(delThere).length };
  await snapshot(r.remote.deviceId, [...keep(putHere), ...keep(delHere)].map((x) => x.id));
  await writeUnits(keep(putHere), keep(delHere));
  const done = link.next<Extract<Wire, { type: 'applied' }>>(is('applied'), 300_000);
  await link.send({ type: 'apply', put: keep(putThere), del: keep(delThere), counts } satisfies Wire);
  const answer = await done;
  await finish(link, r.remote.deviceId);
  await reload();
  // What the other device actually took (it leaves out what changed there meanwhile).
  return describe({ ...counts, gave: answer.took ?? counts.gave, removed: answer.deleted ?? counts.removed, skipped: moved.size + (answer.skipped ?? 0) });
}

/** How many items each side took, from this device's point of view. */
export interface Counts { took: number; deleted: number; gave: number; removed: number; skipped?: number }

function describe(c: Counts) {
  const n = (k: number) => `${k} stor${k === 1 ? 'y or book' : 'ies or books'}`;
  const parts = [
    c.took && `${n(c.took)} updated on this device`,
    c.deleted && `${c.deleted} deleted on this device`,
    c.gave && `${n(c.gave)} sent to the other device`,
    c.removed && `${c.removed} deleted on the other device`,
  ].filter(Boolean);
  const later = c.skipped ? ` ${c.skipped} stor${c.skipped === 1 ? 'y was' : 'ies were'} changed during the sync (or being written in), so ${c.skipped === 1 ? 'it was' : 'they were'} left as ${c.skipped === 1 ? 'it is' : 'they are'}: sync again to include ${c.skipped === 1 ? 'it' : 'them'}.` : '';
  return (parts.length ? `Done: ${parts.join(', ')}.` : c.skipped ? 'Nothing changed.' : 'Nothing to change: both devices already match.') + later;
}

/** Both sides: swap fresh lists and remember what now matches, as the base for next time. */
async function finish(link: Link, peer: string) {
  const { manifest } = await localManifest();
  const p = link.next<Extract<Wire, { type: 'final' }>>(is('final'));
  await link.send({ type: 'final', manifest } satisfies Wire);
  const remote = (await p).manifest;
  const base = (await repo.kvGet<Record<string, string>>(baseKey(peer))) ?? {};
  const theirs = new Map(remote.items.map((x) => [x.id, x.hash]));
  for (const x of manifest.items) if (theirs.get(x.id) === x.hash) base[x.id] = x.hash;
  for (const id of Object.keys(base)) if (!theirs.has(id) && !manifest.items.some((x) => x.id === id)) delete base[id];
  await repo.kvPut(baseKey(peer), base);
}

/** Guest: answers the host until the sync is done. Resolves with the summary. `pairing`: connected with a code. */
export async function guestServe(link: Link, onStatus: (s: string) => void, onPeer?: (id: string, name: string, pairKey?: string) => void, pairing = false): Promise<string> {
  const { units, manifest } = await localManifest();
  const hello = link.next<Extract<Wire, { type: 'hello' }>>(is('hello'));
  const half = pairing ? keyHalf() : undefined;
  await link.send({ type: 'hello', manifest, pairKey: half } satisfies Wire);
  const got = await hello;
  const host = got.manifest;
  onPeer?.(host.deviceId, host.deviceName, await pairKeyOf(half, got.pairKey));
  onStatus(`Connected to ${host.deviceName}. Review and apply the sync there.`);
  return new Promise((res, rej) => {
    link.onClose = (failed) => rej(failed ?? new Error('The other device closed the connection.'));
    link.listen((m) => ['get', 'apply', 'cancel'].includes((m as Wire).type), async (raw) => {
      const m = raw as Wire;
      try {
        if (m.type === 'get') await link.send({ type: 'units', units: units.filter((u) => m.ids.includes(u.id)) } satisfies Wire);
        else if (m.type === 'cancel') rej(new Error('Cancelled on the other device.'));
        else if (m.type === 'apply') {
          onStatus('Applying…');
          // Changed here since the lists were swapped (or a reply is being written into it): kept.
          const moved = await changedSince(manifest, [...m.put.map((u) => u.id), ...m.del.map((d) => d.id)]);
          const put = m.put.filter((u) => !moved.has(u.id));
          const del = m.del.filter((d) => !moved.has(d.id));
          await snapshot(host.deviceId, [...put, ...del].map((x) => x.id));
          await writeUnits(put, del);
          await link.send({ type: 'applied', skipped: moved.size, took: put.length, deleted: del.length } satisfies Wire);
          await finish(link, host.deviceId);
          await reload();
          res(describe({ took: put.length, deleted: del.length, gave: m.counts.took, removed: m.counts.deleted, skipped: moved.size }));
        }
      } catch (e) {
        rej(e as Error);
      }
    });
  });
}

export async function hostCancel(link: Link) {
  await link.send({ type: 'cancel' } satisfies Wire).catch(() => {});
}
