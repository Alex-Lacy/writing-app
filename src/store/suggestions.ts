// Suggestion cards: every change the AI wants to make to a story (from the Helper, suggested
// updates, auto-summary, Proofread, rewrites, the Cliché Filter) goes through here, so the
// person always sees before and after and can accept, edit, reject, or undo.
import { repo } from '../db/db';
import { uid } from '../lib/id';
import type { Chat, CodexEntry, Message, Suggestion, SummaryPart } from '../types';
import { parseTags } from '../context/codex';
import { bookFolders, inFolder, matchFolder, normFolder, removeFolder, withFolder } from '../context/folders';
import { moveMarker, parseOutline } from '../context/outline';
import { ownBook, putBook } from './codexStore';
import { markSummaryStale, saveSettings, updateChat, useStore } from './store';

const get = useStore.getState;
const set = useStore.setState;

/** What Undo needs for a folder move: where each entry was, and folders the move created. */
interface MoveUndo {
  moved: { bookId: string; entryId: string; from: string; to: string }[];
  made: { bookId: string; folder: string }[];
}

/** What Undo needs for a Codex edit or removal: the entry as it was, and the trigger words the card gave it. */
interface EntryUndo { bookId: string; entry: CodexEntry; index: number; keys?: string[] }

const sameKeys = (a: string[] = [], b: string[] = []) => a.join('\n') === b.join('\n');

/** The card's changes to the trigger words, made to the ones the entry has now. Without `was` (a card from before it was kept), nothing is taken away. */
function mergeKeys(now: string[], was: string[] | undefined, wanted: string[]): string[] {
  if (was && sameKeys(now, was)) return wanted;
  const has = (list: string[], k: string) => list.some((x) => x.toLowerCase() === k.toLowerCase());
  return [...now.filter((k) => !was || !has(was, k) || has(wanted, k)), ...wanted.filter((k) => !has(now, k) && !(was && has(was, k)))];
}

/** Suggestion target for "the story's own Codex" before that book exists. */
export const OWN_BOOK = 'own';

async function save(x: Suggestion) {
  if (x.chatId === get().currentChatId) set({ suggestions: [...get().suggestions.filter((y) => y.id !== x.id), x] });
  await repo.put('suggestions', x);
}

export async function addSuggestions(chatId: string, items: Omit<Suggestion, 'id' | 'chatId' | 'status' | 'createdAt'>[]): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  for (const it of items) {
    const x: Suggestion = { ...it, id: uid(), chatId, status: 'pending', createdAt: Date.now() };
    await save(x);
    out.push(x);
  }
  return out;
}

const chatOf = (id: string) => get().chats.find((c) => c.id === id);

async function bookId(chat: Chat, id: string) {
  return id === OWN_BOOK ? (await ownBook(chat)).id : id;
}

/** Cards being accepted or undone right now, so a double tap doesn't apply one twice. */
const busy = new Set<string>();
async function once(id: string, fn: () => Promise<void>) {
  if (busy.has(id)) return;
  busy.add(id);
  try {
    await fn();
  } finally {
    busy.delete(id);
  }
}

/** Applies a suggestion. `edited` replaces the proposed text (the person's Edit). */
export const accept = (id: string, edited?: string) => once(id, () => acceptNow(id, edited));

async function acceptNow(id: string, edited?: string) {
  const x = get().suggestions.find((s) => s.id === id) ?? (await repo.get('suggestions', id));
  const chat = x && chatOf(x.chatId);
  if (!x || !chat || x.status !== 'pending') return;
  const after = edited ?? x.after;
  const t = x.target;
  let undo: unknown;
  switch (t.kind) {
    case 'system':
      if ((chat.systemPrompt ?? '') !== (x.before ?? '')) return fail(x, 'the system prompt was changed after this was suggested.');
      undo = chat.systemPrompt;
      await updateChat({ systemPrompt: after, presetId: undefined }, chat.id);
      break;
    case 'tags':
      undo = chat.tags;
      // The card's text is editable: "a; b; c".
      await updateChat({ tags: parseTags(after) }, chat.id);
      break;
    case 'outline':
      if ((chat.outline?.text ?? '') !== (x.before ?? '')) return fail(x, 'the Outline was changed after this was suggested.');
      undo = chat.outline?.text ?? '';
      await updateChat({ outline: { ...chat.outline, text: after } }, chat.id);
      // A chapter with only a heading gets its scenes written out straight away.
      void import('../features/outline').then((m) => m.planNextChapter(chat.id));
      break;
    case 'outline-next': {
      const text = chat.outline?.text ?? '';
      if (parseOutline(text).current !== t.from) return fail(x, 'the Outline moved on since.');
      undo = text;
      await updateChat({ outline: { ...chat.outline, text: moveMarker(text, 1) } }, chat.id);
      break;
    }
    case 'title':
      undo = chat.title;
      await updateChat({ title: after }, chat.id);
      break;
    case 'background':
    case 'steering':
      if ((chat.writing[t.kind] ?? '') !== (x.before ?? '')) return fail(x, `the ${t.kind === 'background' ? 'Background' : 'Steering'} was changed after this was suggested.`);
      undo = chat.writing[t.kind];
      await updateChat({ writing: { ...chat.writing, enabled: true, [t.kind]: after } }, chat.id);
      break;
    case 'canon':
      if ((chat.canon?.text ?? '') !== (x.before ?? '')) return fail(x, 'the Canon updates were changed after this was suggested.');
      undo = chat.canon?.text ?? '';
      await updateChat({ canon: { ...chat.canon, text: after } }, chat.id);
      break;
    case 'roleplay': {
      const rp = chat.roleplay;
      if (!rp) return fail(x, 'Roleplay mode was never set up in this story.');
      if (JSON.stringify(rp[t.part] ?? null) !== t.was) return fail(x, `${t.part === 'player' ? 'your character was' : t.part === 'opening' ? 'the opening was' : `the ${t.part} were`} changed after this was suggested.`);
      undo = rp[t.part] ?? null;
      await updateChat({ roleplay: { ...rp, ...t.set, ...(t.part === 'opening' ? { opening: after } : {}) } }, chat.id);
      break;
    }
    case 'length':
      undo = chat.length;
      await updateChat({ length: t.value as Chat['length'] }, chat.id);
      break;
    case 'codex-add': {
      const bid = await bookId(chat, t.bookId);
      const b = get().codex.find((b) => b.id === bid);
      if (!b) return fail(x, 'that Codex book no longer exists.');
      const folder = t.entry.folder ? matchFolder(b, t.entry.folder) : '';
      const entry: CodexEntry = { ...t.entry, text: after, folder: folder || undefined };
      await putBook(withFolder({ ...b, entries: [...b.entries, entry] }, folder));
      undo = { bookId: bid, entryId: entry.id };
      break;
    }
    case 'codex-edit':
    case 'codex-remove': {
      const b = get().codex.find((b) => b.id === t.bookId);
      const old = b?.entries.find((e) => e.id === t.entryId);
      if (!b || !old) return fail(x, 'that Codex entry no longer exists.');
      if (old.text !== x.before) return fail(x, 'that Codex entry was edited after this was suggested.');
      // Only what the card is about (triggers, text); a new name, switches and priority set since stay.
      const keys = t.kind === 'codex-edit' ? mergeKeys(old.keys, t.was, t.entry.keys) : [];
      const entries = t.kind === 'codex-remove' ? b.entries.filter((e) => e.id !== t.entryId) : b.entries.map((e) => (e.id === t.entryId ? { ...e, keys, text: after } : e));
      await putBook({ ...b, entries });
      undo = { bookId: b.id, entry: old, index: b.entries.indexOf(old), keys } satisfies EntryUndo;
      break;
    }
    case 'codex-move': {
      // The card's text is the folder (Edit can change it). Entries deleted since are skipped.
      const moved: MoveUndo['moved'] = [];
      const made: MoveUndo['made'] = [];
      for (const m of t.moves) {
        const b = get().codex.find((b) => b.id === m.bookId);
        const e = b?.entries.find((e) => e.id === m.entryId);
        if (!b || !e) continue;
        const to = matchFolder(b, after);
        const had = bookFolders(b);
        const next = await putBook(withFolder({ ...b, entries: b.entries.map((x) => (x.id === e.id ? { ...x, folder: to || undefined } : x)) }, to));
        for (const f of bookFolders(next)) if (!had.includes(f)) made.push({ bookId: b.id, folder: f });
        moved.push({ bookId: b.id, entryId: e.id, from: normFolder(e.folder), to });
      }
      if (!moved.length) return fail(x, t.moves.length > 1 ? 'those Codex entries no longer exist.' : 'that Codex entry no longer exists.');
      undo = { moved, made } satisfies MoveUndo;
      break;
    }
    case 'summary': {
      const prev = chat.summary ?? [];
      const part: SummaryPart = { ...t.part, text: after };
      const replaced = new Set(t.replaces ?? []);
      // The parts this card rewrites must still be there and unchanged: a merge or an edit since
      // would otherwise leave the story covered twice, or lose that edit.
      const old = prev.filter((p) => replaced.has(p.id));
      if (old.length !== replaced.size) return fail(x, 'that summary part was merged or removed since this was suggested.');
      const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
      if (old.length && flat(old.map((p) => p.text).join(' ')) !== flat(x.before)) return fail(x, 'that summary part was edited since this was suggested.');
      if (!replaced.size && prev.some((p) => p.messageIds.some((id) => t.part.messageIds.includes(id)))) return fail(x, 'those messages are already summarised.');
      const at = prev.findIndex((p) => replaced.has(p.id));
      const kept = prev.filter((p) => !replaced.has(p.id));
      const summary = at >= 0 ? [...kept.slice(0, at), part, ...kept.slice(at)] : [...kept, part];
      // The summary goes in first: closed between the two, the app then sends a little too much,
      // rather than leaving out messages that no summary covers.
      const condensed = await sentInFull(chat.id, part.messageIds);
      undo = { summary: prev, condensed };
      await updateChat({ summary }, chat.id);
      await setCondensedIds(chat.id, condensed, true);
      break;
    }
    case 'style-add': {
      const mod = { ...t.module, text: after };
      await saveSettings({ styles: [...(get().settings.styles ?? []), mod] });
      undo = chat.styleIds;
      await updateChat({ styleIds: [...(chat.styleIds ?? []), mod.id] }, chat.id);
      break;
    }
    case 'style-edit': {
      const styles = get().settings.styles ?? [];
      const old = styles.find((m) => m.id === t.styleId);
      if (!old) return fail(x, 'that Style module no longer exists.');
      undo = old.text;
      await saveSettings({ styles: styles.map((m) => (m.id === t.styleId ? { ...m, text: after } : m)) });
      break;
    }
    case 'style-toggle': {
      undo = chat.styleIds;
      const ids = (chat.styleIds ?? []).filter((x) => x !== t.styleId);
      await updateChat({ styleIds: t.on ? [...ids, t.styleId] : ids }, chat.id);
      break;
    }
    case 'passage': {
      const m = await findMessage(t.messageId);
      const content = m?.swipes[t.swipe]?.content;
      if (!m || content === undefined) return fail(x, 'that message no longer exists.');
      const from = content.slice(t.from, t.to) === x.before ? t.from : nearest(content, x.before, t.from);
      if (from < 0) return fail(x, 'that passage was edited after this was suggested.');
      await putPassage(m, t.swipe, from, x.before.length, after);
      await shiftCards(x, from + x.before.length, after.length - x.before.length);
      // Where the new text now sits, for Undo. (No copy of the whole message: auto fixes add up.)
      await save({ ...x, target: { ...t, from, to: from + after.length }, status: 'accepted', after, undo: from });
      return;
    }
  }
  await save({ ...x, status: 'accepted', after, undo });
}

export async function reject(id: string) {
  const x = get().suggestions.find((s) => s.id === id) ?? (await repo.get('suggestions', id));
  if (x && x.status === 'pending') await save({ ...x, status: 'rejected' });
}

/** Brings a rejected suggestion back to be decided again. */
export async function unreject(id: string) {
  const x = get().suggestions.find((s) => s.id === id) ?? (await repo.get('suggestions', id));
  if (x && x.status === 'rejected' && !x.failed) await save({ ...x, status: 'pending' });
}

/** Reverses an accepted suggestion. */
export const undo = (id: string) => once(id, () => undoNow(id));

/** What the accepted card's field holds now, if someone could have typed over it since. */
function currentValue(chat: Chat, t: Suggestion['target']): string | undefined {
  switch (t.kind) {
    case 'system': return chat.systemPrompt ?? '';
    case 'title': return chat.title;
    case 'background':
    case 'steering': return chat.writing[t.kind] ?? '';
    case 'tags': return (chat.tags ?? []).join('; ');
    case 'canon': return chat.canon?.text ?? '';
    case 'outline': return chat.outline?.text ?? '';
    case 'style-edit': return get().settings.styles?.find((m) => m.id === t.styleId)?.text;
  }
  return undefined;
}

async function undoNow(id: string) {
  const x = get().suggestions.find((s) => s.id === id);
  const chat = x && chatOf(x.chatId);
  if (!x || !chat || x.status !== 'accepted') return;
  const t = x.target;
  const u = x.undo as never;
  const now = currentValue(chat, t);
  const expected = t.kind === 'tags' ? parseTags(x.after ?? '').join('; ') : (x.after ?? '');
  if (now !== undefined && now !== expected) {
    set({ error: 'Couldn’t undo: that was edited after the card was accepted. Change it by hand instead.' });
    return;
  }
  switch (t.kind) {
    case 'system':
      await updateChat({ systemPrompt: u }, chat.id);
      break;
    case 'title':
      await updateChat({ title: u }, chat.id);
      break;
    case 'outline':
      await updateChat({ outline: { ...chat.outline, text: u } }, chat.id);
      break;
    case 'outline-next':
      if (parseOutline(chat.outline?.text).current !== t.from + 1) {
        set({ error: 'Couldn’t undo: the Outline has moved since. Move the marker by hand instead.' });
        return;
      }
      await updateChat({ outline: { ...chat.outline, text: moveMarker(chat.outline?.text ?? '', -1) } }, chat.id);
      break;
    case 'background':
    case 'steering':
      await updateChat({ writing: { ...chat.writing, [t.kind]: u } }, chat.id);
      break;
    case 'canon':
      await updateChat({ canon: { ...chat.canon, text: u } }, chat.id);
      break;
    case 'roleplay': {
      const rp = chat.roleplay;
      const put = t.part === 'opening' ? x.after : t.set[t.part];
      if (!rp || JSON.stringify(rp[t.part]) !== JSON.stringify(put)) {
        set({ error: 'Couldn’t undo: that was edited after the card was accepted. Change it by hand instead.' });
        return;
      }
      await updateChat({ roleplay: { ...rp, [t.part]: u ?? undefined } }, chat.id);
      break;
    }
    case 'length':
      await updateChat({ length: u }, chat.id);
      break;
    case 'codex-add': {
      const { bookId: bid, entryId } = u as { bookId: string; entryId: string };
      const b = get().codex.find((b) => b.id === bid);
      const cur = b?.entries.find((e) => e.id === entryId);
      if (cur && (cur.text !== x.after || cur.name !== t.entry.name || !sameKeys(cur.keys, t.entry.keys))) {
        set({ error: 'Couldn’t undo: that Codex entry was edited after it was added. Delete it in the Codex if you don’t want it.' });
        return;
      }
      if (b) await putBook({ ...b, entries: b.entries.filter((e) => e.id !== entryId) });
      break;
    }
    case 'codex-edit': {
      const { bookId: bid, entry, keys } = u as EntryUndo;
      const b = get().codex.find((b) => b.id === bid);
      const cur = b?.entries.find((e) => e.id === entry.id);
      if (!b || !cur || cur.text !== x.after) {
        set({ error: `Couldn’t undo: that Codex entry was ${cur ? 'edited' : 'deleted'} after the card was accepted.${cur ? ' Change it by hand instead.' : ''}` });
        return;
      }
      // Only what the card changed goes back; a new name, switches, folder or trigger words set since stay.
      await putBook({ ...b, entries: b.entries.map((e) => (e.id === entry.id ? { ...e, text: entry.text, keys: sameKeys(cur.keys, keys ?? t.entry.keys) ? entry.keys : cur.keys } : e)) });
      break;
    }
    case 'codex-remove': {
      const { bookId: bid, entry, index } = u as EntryUndo;
      const b = get().codex.find((b) => b.id === bid);
      if (!b) break;
      const rest = b.entries.filter((e) => e.id !== entry.id);
      await putBook({ ...b, entries: [...rest.slice(0, index), entry, ...rest.slice(index)] });
      break;
    }
    case 'codex-move': {
      // Put back only entries still where the card put them; a folder the card made goes if it's left empty.
      const { moved, made } = u as MoveUndo;
      for (const m of moved) {
        const b = get().codex.find((b) => b.id === m.bookId);
        if (b) await putBook(withFolder({ ...b, entries: b.entries.map((e) => (e.id === m.entryId && normFolder(e.folder) === m.to ? { ...e, folder: m.from || undefined } : e)) }, m.from));
      }
      for (const f of [...made].reverse()) {
        const b = get().codex.find((b) => b.id === f.bookId);
        if (b && !b.entries.some((e) => inFolder(e.folder, f.folder)) && !bookFolders(b).some((x) => x.startsWith(`${f.folder}/`))) await putBook(removeFolder(b, f.folder));
      }
      break;
    }
    case 'summary': {
      // Take out only this part (putting back any it replaced); parts added since stay.
      const { summary: prev, condensed } = u as { summary: SummaryPart[]; condensed: string[] };
      const replaced = prev.filter((p) => t.replaces?.includes(p.id));
      const cur = chat.summary ?? [];
      const at = cur.findIndex((p) => p.id === t.part.id);
      const summary = at < 0 ? cur : [...cur.slice(0, at), ...replaced, ...cur.slice(at + 1)];
      await setCondensedIds(chat.id, condensed, false);
      await updateChat({ summary }, chat.id);
      break;
    }
    case 'style-add':
      await saveSettings({ styles: (get().settings.styles ?? []).filter((m) => m.id !== t.module.id) });
      await updateChat({ styleIds: u }, chat.id);
      break;
    case 'style-edit':
      await saveSettings({ styles: (get().settings.styles ?? []).map((m) => (m.id === t.styleId ? { ...m, text: u } : m)) });
      break;
    case 'tags':
      await updateChat({ tags: u }, chat.id);
      break;
    case 'style-toggle':
      await updateChat({ styleIds: u }, chat.id);
      break;
    case 'passage': {
      const m = await findMessage(t.messageId);
      const content = m?.swipes[t.swipe]?.content;
      if (!m || content === undefined) return;
      const from = content.slice(t.from, t.from + x.after.length) === x.after ? t.from : x.after ? nearest(content, x.after, t.from) : -1;
      if (from < 0) {
        set({ error: 'Couldn’t undo: that passage was edited since.' });
        return;
      }
      await putPassage(m, t.swipe, from, x.after.length, x.before);
      await shiftCards(x, from + x.after.length, x.before.length - x.after.length);
      await save({ ...x, target: { ...t, from, to: from + x.before.length }, status: 'pending', undo: undefined });
      return;
    }
  }
  await save({ ...x, status: 'pending', undo: undefined });
}

export async function acceptAll(chatId: string) {
  for (const x of get().suggestions.filter((s) => s.chatId === chatId && s.status === 'pending')) await accept(x.id);
}

/** Deletes handled cards beyond the newest 30, so storage doesn't grow with every reply. */
export async function tidy(chatId: string) {
  const all = chatId === get().currentChatId ? get().suggestions : await repo.byChat('suggestions', chatId);
  const gone = all.filter((s) => s.chatId === chatId && s.status !== 'pending').sort((a, b) => b.createdAt - a.createdAt).slice(30);
  if (!gone.length) return;
  for (const x of gone) await repo.del('suggestions', x.id);
  set({ suggestions: get().suggestions.filter((s) => !gone.some((g) => g.id === s.id)) });
}

async function fail(x: Suggestion, why: string) {
  await save({ ...x, status: 'rejected', failed: `Couldn’t apply: ${why}` });
}

// ---------- message helpers (the message may be in a chat that isn't open) ----------

/** The occurrence of `needle` closest to `pos`, or -1. */
export function nearest(text: string, needle: string, pos: number): number {
  if (!needle) return -1;
  let best = -1;
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) if (best < 0 || Math.abs(i - pos) < Math.abs(best - pos)) best = i;
  return best;
}

async function putPassage(m: Message, swipe: number, from: number, len: number, text: string) {
  await putMessageAnywhere({ ...m, swipes: m.swipes.map((s, i) => (i === swipe ? { ...s, content: s.content.slice(0, from) + text + s.content.slice(from + len) } : s)) });
  if (swipe === m.activeSwipe) await markSummaryStale(m.chatId, m.id);
}

/** Moves the offsets of other cards for the same message text after an edit at `at`. */
async function shiftCards(x: Suggestion, at: number, delta: number) {
  if (!delta || x.target.kind !== 'passage') return;
  const t0 = x.target;
  const all = x.chatId === get().currentChatId ? get().suggestions : await repo.byChat('suggestions', x.chatId);
  for (const y of all) {
    const t = y.target;
    if (y.id === x.id || t.kind !== 'passage' || t.messageId !== t0.messageId || t.swipe !== t0.swipe || t.from < at) continue;
    await save({ ...y, target: { ...t, from: t.from + delta, to: t.to + delta } });
  }
}

async function findMessage(id: string): Promise<Message | undefined> {
  return get().messages.find((m) => m.id === id) ?? (await repo.get('messages', id));
}
async function putMessageAnywhere(m: Message) {
  set({ messages: get().messages.map((x) => (x.id === m.id ? m : x)) });
  await repo.put('messages', m);
}
/** Which of these messages aren't marked as covered by the summary yet. */
async function sentInFull(chatId: string, ids: string[]): Promise<string[]> {
  const msgs = chatId === get().currentChatId ? get().messages : await repo.messages(chatId);
  return msgs.filter((m) => ids.includes(m.id) && !m.condensed).map((m) => m.id);
}
async function setCondensedIds(chatId: string, ids: string[], on: boolean) {
  const msgs = chatId === get().currentChatId ? get().messages : await repo.messages(chatId);
  for (const m of msgs.filter((m) => ids.includes(m.id))) await putMessageAnywhere({ ...m, condensed: on });
}
