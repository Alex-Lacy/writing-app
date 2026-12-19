// Codex books: every story has its own (created on first use, deleted with the chat); shared
// books live in the Library and can be attached to many chats.
import { repo } from '../db/db';
import { normFolder, removeFolder, renameFolder, withFolder } from '../context/folders';
import { uid } from '../lib/id';
import type { Chat, CodexBook, CodexEntry } from '../types';
import { updateChat, useStore } from './store';

const get = useStore.getState;
const set = useStore.setState;

export async function putBook(b: CodexBook) {
  const book = { ...b, updatedAt: Date.now() };
  set({ codex: [...get().codex.filter((x) => x.id !== b.id), book] });
  await repo.put('codex', book);
  return book;
}

const making = new Map<string, Promise<CodexBook>>();

/** The chat's own book, made on first use. */
export async function ownBook(chat: Chat): Promise<CodexBook> {
  // The story as it is now: the copy passed in may be from before its book was made.
  const cur = get().chats.find((c) => c.id === chat.id) ?? chat;
  const existing = get().codex.find((b) => b.id === cur.codexId);
  if (existing) return existing;
  // Two cards accepted at the same moment must share one new book, not make one each.
  let p = making.get(cur.id);
  if (!p) {
    p = (async () => {
      const book: CodexBook = { id: uid(), name: `${cur.title} (story)`, chatId: cur.id, entries: [], createdAt: Date.now(), updatedAt: Date.now() };
      await putBook(book);
      await updateChat({ codexId: book.id }, cur.id);
      return book;
    })().finally(() => making.delete(cur.id));
    making.set(cur.id, p);
  }
  return p;
}

export function newEntry(partial: Partial<CodexEntry> = {}): CodexEntry {
  return { id: uid(), name: partial.name ?? 'New entry', keys: partial.keys ?? [], text: partial.text ?? '', enabled: partial.enabled ?? true, alwaysOn: partial.alwaysOn, priority: partial.priority, folder: normFolder(partial.folder) || undefined };
}

export async function upsertEntry(bookId: string, entry: CodexEntry) {
  const b = get().codex.find((x) => x.id === bookId);
  if (!b) return;
  const tidy = { ...entry, folder: normFolder(entry.folder) || undefined };
  const entries = b.entries.some((e) => e.id === entry.id) ? b.entries.map((e) => (e.id === entry.id ? tidy : e)) : [...b.entries, tidy];
  await putBook(withFolder({ ...b, entries }, tidy.folder ?? ''));
}

export async function removeEntry(bookId: string, entryId: string) {
  const b = get().codex.find((x) => x.id === bookId);
  if (b) await putBook({ ...b, entries: b.entries.filter((e) => e.id !== entryId) });
}

/** Library: a new shared book. */
export async function newSharedBook(name: string, series?: string) {
  return putBook({ id: uid(), name, series, entries: [], createdAt: Date.now(), updatedAt: Date.now() });
}

/** "Make reusable": copies the story's own entries into a new shared book attached to this chat, and empties the story's book. */
export async function makeReusable(chat: Chat, name: string, series?: string) {
  const own = get().codex.find((b) => b.id === chat.codexId);
  const shared = await putBook({ id: uid(), name, series, entries: own ? structuredClone(own.entries) : [], createdAt: Date.now(), updatedAt: Date.now() });
  if (own) await putBook({ ...own, entries: [] });
  await updateChat({ sharedCodexIds: [...(chat.sharedCodexIds ?? []), shared.id] }, chat.id);
  return shared;
}

export async function deleteSharedBook(id: string) {
  void import('../sync/units').then((u) => u.noteGone(id));
  set({ codex: get().codex.filter((b) => b.id !== id) });
  await repo.del('codex', id);
  for (const c of get().chats.filter((c) => c.sharedCodexIds?.includes(id))) await updateChat({ sharedCodexIds: c.sharedCodexIds!.filter((x) => x !== id) }, c.id);
}

export async function setAttached(chat: Chat, bookId: string, on: boolean) {
  const ids = (chat.sharedCodexIds ?? []).filter((x) => x !== bookId);
  await updateChat({ sharedCodexIds: on ? [...ids, bookId] : ids }, chat.id);
}

// ---------- folders ----------

const bookOf = (id: string) => get().codex.find((x) => x.id === id);

export async function addFolder(bookId: string, folder: string) {
  const b = bookOf(bookId);
  if (b && normFolder(folder)) await putBook(withFolder(b, folder));
}

export async function renameBookFolder(bookId: string, from: string, to: string) {
  const b = bookOf(bookId);
  if (b && normFolder(to) && normFolder(to) !== normFolder(from)) await putBook(renameFolder(b, from, to));
}

/** Deletes a folder; its entries and sub-folders move up a level (nothing is deleted with it). */
export async function deleteFolder(bookId: string, folder: string) {
  const b = bookOf(bookId);
  if (b) await putBook(removeFolder(b, folder));
}

/** Moves an entry into a folder ('' for no folder). */
export async function moveEntry(bookId: string, entryId: string, folder: string) {
  const b = bookOf(bookId);
  const f = normFolder(folder);
  if (!b || !b.entries.some((e) => e.id === entryId)) return;
  await putBook(withFolder({ ...b, entries: b.entries.map((e) => (e.id === entryId ? { ...e, folder: f || undefined } : e)) }, f));
}
