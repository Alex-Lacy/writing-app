import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction, type StoreNames } from 'idb';
import type { AppSettings, Chat, CodexBook, HelperThread, Message, ModelEntry, Preset, ProviderConfig, Suggestion } from '../types';

// All data lives in IndexedDB on the device. Phase 3 sync will layer on top of this
// (every record has an id + timestamps so it can be merged).
interface StudioDB extends DBSchema {
  kv: { key: string; value: unknown };
  providers: { key: string; value: ProviderConfig };
  models: { key: string; value: ModelEntry };
  presets: { key: string; value: Preset };
  chats: { key: string; value: Chat; indexes: { byUpdated: number } };
  messages: { key: string; value: Message; indexes: { byChat: string } };
  codex: { key: string; value: CodexBook };
  suggestions: { key: string; value: Suggestion; indexes: { byChat: string } };
  helperThreads: { key: string; value: HelperThread; indexes: { byChat: string } };
}

type Store = 'providers' | 'models' | 'presets' | 'chats' | 'messages' | 'codex' | 'suggestions' | 'helperThreads';

export interface BackupData {
  version: number;
  exportedAt: number;
  settings?: unknown;
  providers?: ProviderConfig[];
  codex?: CodexBook[];
  suggestions?: Suggestion[];
  helperThreads?: HelperThread[];
  models?: ModelEntry[];
  presets?: Preset[];
  chats?: Chat[];
  messages?: Message[];
}

type UpgradeDB = IDBPDatabase<StudioDB>;
type UpgradeTx = IDBPTransaction<StudioDB, StoreNames<StudioDB>[], 'versionchange'>;
export type Migration = (d: UpgradeDB, tx: UpgradeTx) => void;

/**
 * One step per database version, run in order from the installed version up. Never edit a
 * step once released; add a new one and the version follows. Step 0 makes version 1.
 * Phase 2 example: `(d) => { d.createObjectStore('lorebooks', { keyPath: 'id' }); }`.
 */
export const MIGRATIONS: Migration[] = [
  (d) => {
    d.createObjectStore('kv');
    d.createObjectStore('providers', { keyPath: 'id' });
    d.createObjectStore('models', { keyPath: 'key' });
    d.createObjectStore('presets', { keyPath: 'id' });
    d.createObjectStore('chats', { keyPath: 'id' }).createIndex('byUpdated', 'updatedAt');
    d.createObjectStore('messages', { keyPath: 'id' }).createIndex('byChat', 'chatId');
  },
  // v2 (Phase 2): Codex books, suggestion cards, Helper conversations.
  (d) => {
    d.createObjectStore('codex', { keyPath: 'id' });
    d.createObjectStore('suggestions', { keyPath: 'id' }).createIndex('byChat', 'chatId');
    d.createObjectStore('helperThreads', { keyPath: 'id' }).createIndex('byChat', 'chatId');
  },
];
export const DB_VERSION = MIGRATIONS.length;

/** Opens (and upgrades) a database. `steps` is only overridden by tests. */
export function openStudioDB(name = 'writing-studio', steps: Migration[] = MIGRATIONS) {
  const opened = openDB<StudioDB>(name, steps.length, {
    upgrade(d, oldVersion, _newVersion, tx) {
      for (let v = oldVersion; v < steps.length; v++) steps[v](d, tx);
    },
    // A newer version of the app, open in another tab, needs to upgrade the storage and can't
    // while this tab holds it: let go and reload into the new version (drafts are saved as typed).
    blocking() {
      void opened.then((d) => d.close());
      if (typeof location !== 'undefined') location.reload();
    },
  });
  return opened;
}

let dbp: Promise<IDBPDatabase<StudioDB>> | null = null;

export function db() {
  // A failed open isn't kept: the next call tries again (Try again on the start-up error screen).
  dbp ??= openStudioDB().catch((e) => {
    dbp = null;
    throw e;
  });
  return dbp;
}

/** Saves everything on this device as one backup file (API keys left out). */
export async function downloadBackup() {
  const blob = new Blob([JSON.stringify(await repo.exportAll(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `writing-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export const repo = {
  async getSettings(): Promise<AppSettings | undefined> {
    return (await (await db()).get('kv', 'settings')) as AppSettings | undefined;
  },
  async putSettings(s: AppSettings) {
    await (await db()).put('kv', s, 'settings');
  },
  async all<T extends Exclude<Store, 'messages'>>(store: T): Promise<StudioDB[T]['value'][]> {
    return (await db()).getAll(store);
  },
  async put<T extends Store>(store: T, v: StudioDB[T]['value']) {
    await (await db()).put(store, v as never);
  },
  async get<T extends Store>(store: T, key: string): Promise<StudioDB[T]['value'] | undefined> {
    return (await db()).get(store, key);
  },
  async byChat<T extends 'suggestions' | 'helperThreads'>(store: T, chatId: string): Promise<StudioDB[T]['value'][]> {
    return (await db()).getAllFromIndex(store, 'byChat', chatId as never);
  },
  async del(store: Store, key: string) {
    await (await db()).delete(store, key);
  },
  async messages(chatId: string): Promise<Message[]> {
    const list = await (await db()).getAllFromIndex('messages', 'byChat', chatId);
    return list.sort((a, b) => a.order - b.order);
  },
  async deleteChat(chatId: string) {
    const d = await db();
    const tx = d.transaction(['chats', 'messages', 'suggestions', 'helperThreads', 'codex'], 'readwrite');
    const chat = await tx.objectStore('chats').get(chatId);
    const del: Promise<unknown>[] = [tx.objectStore('chats').delete(chatId)];
    for (const st of ['messages', 'suggestions', 'helperThreads'] as const)
      for (const k of await tx.objectStore(st).index('byChat').getAllKeys(chatId)) del.push(tx.objectStore(st).delete(k));
    if (chat?.codexId) del.push(tx.objectStore('codex').delete(chat.codexId));
    await Promise.all(del);
    await tx.done;
  },
  async kvGet<T>(key: string): Promise<T | undefined> {
    return (await (await db()).get('kv', key)) as T | undefined;
  },
  async kvPut(key: string, v: unknown) {
    await (await db()).put('kv', v, key);
  },
  /** Sync: replaces a story (chat, messages, own Codex, Helper conversations) with another copy, in one go. */
  async replaceStory(u: { chat: Chat; messages: Message[]; book?: CodexBook; threads: HelperThread[]; cards?: Suggestion[] }) {
    const d = await db();
    const tx = d.transaction(['chats', 'messages', 'helperThreads', 'codex', 'suggestions'], 'readwrite');
    // Waiting Helper cards come with the story; ones it no longer has were answered on the other device.
    const cards = new Set((u.cards ?? []).map((x) => x.id));
    for (const x of await tx.objectStore('suggestions').index('byChat').getAll(u.chat.id))
      if (x.status === 'pending' && x.source === 'helper' && !cards.has(x.id)) await tx.objectStore('suggestions').delete(x.id);
    for (const x of u.cards ?? []) await tx.objectStore('suggestions').put(x);
    const keep = new Set(u.messages.map((m) => m.id));
    for (const k of await tx.objectStore('messages').index('byChat').getAllKeys(u.chat.id)) if (!keep.has(k)) await tx.objectStore('messages').delete(k);
    const threads = new Set(u.threads.map((t) => t.id));
    for (const k of await tx.objectStore('helperThreads').index('byChat').getAllKeys(u.chat.id)) if (!threads.has(k)) await tx.objectStore('helperThreads').delete(k);
    await tx.objectStore('chats').put(normalizeChat(u.chat));
    for (const m of u.messages) await tx.objectStore('messages').put(m);
    for (const t of u.threads) await tx.objectStore('helperThreads').put(t);
    if (u.book) await tx.objectStore('codex').put(u.book);
    await tx.done;
  },
  /**
   * Copies of the stories and Codex books with these ids (a story with its messages, Helper
   * conversations, cards and own book), for undoing a sync without copying everything.
   */
  async exportSome(ids: string[]): Promise<BackupData> {
    const d = await db();
    const want = new Set(ids);
    const chats = (await d.getAll('chats')).filter((c) => want.has(c.id));
    const books = (await d.getAll('codex')).filter((b) => want.has(b.id) || (b.chatId && want.has(b.chatId)) || chats.some((c) => c.codexId === b.id));
    const each = async <T>(get: (id: string) => Promise<T[]>) => (await Promise.all(chats.map((c) => get(c.id)))).flat();
    return {
      version: 2,
      exportedAt: Date.now(),
      chats,
      messages: await each((id) => d.getAllFromIndex('messages', 'byChat', id)),
      codex: books,
      suggestions: await each((id) => d.getAllFromIndex('suggestions', 'byChat', id)),
      helperThreads: await each((id) => d.getAllFromIndex('helperThreads', 'byChat', id)),
    } as BackupData;
  },
  /** Undo for a sync saved with exportSome: those ids go back to how they were (gone if they were new). */
  async restoreSome(ids: string[], data: BackupData) {
    const d = await db();
    const tx = d.transaction(['chats', 'messages', 'codex', 'suggestions', 'helperThreads'], 'readwrite');
    for (const id of ids) {
      const chat = await tx.objectStore('chats').get(id);
      await tx.objectStore('chats').delete(id);
      for (const st of ['messages', 'suggestions', 'helperThreads'] as const)
        for (const k of await tx.objectStore(st).index('byChat').getAllKeys(id)) await tx.objectStore(st).delete(k);
      await tx.objectStore('codex').delete(id);
      if (chat?.codexId) await tx.objectStore('codex').delete(chat.codexId);
    }
    for (const c of data.chats ?? []) await tx.objectStore('chats').put(c);
    for (const m of data.messages ?? []) await tx.objectStore('messages').put(m);
    for (const b of data.codex ?? []) await tx.objectStore('codex').put(b);
    for (const x of data.suggestions ?? []) await tx.objectStore('suggestions').put(x);
    for (const h of data.helperThreads ?? []) await tx.objectStore('helperThreads').put(h);
    await tx.done;
  },
  /** Undo for sync: puts every story, message, Codex book and conversation back as they were. */
  async restoreStories(data: BackupData) {
    const d = await db();
    const tx = d.transaction(['chats', 'messages', 'codex', 'suggestions', 'helperThreads'], 'readwrite');
    for (const st of ['chats', 'messages', 'codex', 'suggestions', 'helperThreads'] as const) await tx.objectStore(st).clear();
    for (const c of data.chats ?? []) await tx.objectStore('chats').put(c);
    for (const m of data.messages ?? []) await tx.objectStore('messages').put(m);
    for (const b of data.codex ?? []) await tx.objectStore('codex').put(b);
    for (const x of data.suggestions ?? []) await tx.objectStore('suggestions').put(x);
    for (const h of data.helperThreads ?? []) await tx.objectStore('helperThreads').put(h);
    await tx.done;
  },
  async exportAll(): Promise<BackupData> {
    const d = await db();
    return {
      version: 2,
      exportedAt: Date.now(),
      settings: await d.get('kv', 'settings'),
      providers: (await d.getAll('providers')).map((p) => ({ ...p, apiKey: '' })),
      models: await d.getAll('models'),
      presets: await d.getAll('presets'),
      chats: await d.getAll('chats'),
      messages: await d.getAll('messages'),
      codex: await d.getAll('codex'),
      suggestions: await d.getAll('suggestions'),
      helperThreads: await d.getAll('helperThreads'),
    };
  },
  /** What restoring this backup would do here, to ask about first. */
  async planImport(data: BackupData): Promise<ImportPlan> {
    checkBackup(data);
    const d = await db();
    const out: ImportPlan = { exportedAt: data.exportedAt, added: 0, same: 0, back: [] };
    const text = (v: unknown) => JSON.stringify(v);
    const books = new Map((data.codex ?? []).map((b) => [b.id, b]));
    for (const c of data.chats!) {
      const here = await d.get('chats', c.id);
      if (!here) {
        out.added++;
        continue;
      }
      const mine = await repo.messages(c.id);
      const theirs = new Map(data.messages!.filter((m) => m.chatId === c.id).map((m) => [m.id, text(m)]));
      const newer = mine.filter((m) => !theirs.has(m.id)).length;
      const changed = mine.filter((m) => theirs.has(m.id) && theirs.get(m.id) !== text(m)).length;
      const book = here.codexId ? await d.get('codex', here.codexId) : undefined;
      const same = !newer && !changed && mine.length === theirs.size && text(normalizeChat(here)) === text(normalizeChat(c)) && text(book) === text(books.get(c.codexId ?? ''));
      if (same) out.same++;
      else out.back.push({ title: here.title, newer, changed });
    }
    return out;
  },
  /**
   * Restores a backup made by exportAll. Its stories come back exactly as they were in it (messages
   * written since go too: old and new ones side by side would be out of order, and leave the summary
   * wrong), other items with the same id are replaced, and everything else stays. What it replaces
   * is kept first, for undoImport. Imported models are attached to a provider on this device when
   * theirs isn't here (API keys are never in backups).
   */
  async importAll(data: BackupData): Promise<{ chats: number }> {
    checkBackup(data);
    const d = await db();
    const providers = await d.getAll('providers');
    const fallback = providers[0]?.id;
    const models = (data.models ?? []).flatMap((m) => {
      const providerId = providers.some((p) => p.id === m.providerId) ? m.providerId : fallback;
      return providerId ? [{ ...m, providerId, key: `${providerId}::${m.modelId}` }] : [];
    });
    const presets = data.presets ?? [];
    const ids = [...data.chats!.map((c) => c.id), ...(data.codex ?? []).map((b) => b.id)];
    await repo.keepForUndo(ids, {
      settings: await repo.getSettings(),
      models: await Promise.all(models.map(async (m) => ({ id: m.key, was: await d.get('models', m.key) }))),
      presets: await Promise.all(presets.map(async (p) => ({ id: p.id, was: await d.get('presets', p.id) }))),
    });
    const tx = d.transaction(['kv', 'models', 'presets', 'chats', 'messages', 'codex', 'suggestions', 'helperThreads'], 'readwrite');
    for (const m of models) tx.objectStore('models').put(m);
    for (const p of presets) tx.objectStore('presets').put(p);
    const inBackup = new Set(ids);
    // Story numbers are per device: a story keeps the one it has here, and no two share one.
    const here = new Map((await tx.objectStore('chats').getAll()).map((c) => [c.id, c]));
    const taken = new Set([...here.values()].map((c) => c.num));
    let top = Math.max(0, ...[...here.values(), ...data.chats!].map((c) => c.num ?? 0));
    for (const c of data.chats!) {
      for (const st of ['messages', 'suggestions', 'helperThreads'] as const)
        for (const k of await tx.objectStore(st).index('byChat').getAllKeys(c.id)) tx.objectStore(st).delete(k);
      const num = here.get(c.id)?.num ?? (c.num && !taken.has(c.num) ? c.num : ++top);
      taken.add(num);
      tx.objectStore('chats').put({ ...normalizeChat(c), num });
    }
    // A Codex of its own the story got after the backup goes back with it.
    for (const b of await tx.objectStore('codex').getAll()) if (b.chatId && inBackup.has(b.chatId) && !inBackup.has(b.id)) tx.objectStore('codex').delete(b.id);
    const chats = new Map(data.chats!.map((c) => [c.id, c]));
    const lost = new Set([...chats.values()].flatMap((c) => uncovered(c, data.messages!.filter((m) => m.chatId === c.id))));
    for (const m of data.messages!) tx.objectStore('messages').put(lost.has(m) ? { ...m, condensed: undefined } : m);
    for (const b of data.codex ?? []) tx.objectStore('codex').put(b);
    for (const x of data.suggestions ?? []) tx.objectStore('suggestions').put(x);
    for (const h of data.helperThreads ?? []) tx.objectStore('helperThreads').put(h);
    if (data.settings && typeof data.settings === 'object') {
      const cur = ((await tx.objectStore('kv').get('settings')) ?? {}) as AppSettings;
      const inc = data.settings as AppSettings;
      // Keep this device's provider choice; take the writing defaults and preferences.
      // Style modules and Helpers are merged by id (the backup's version wins), so imported chats
      // keep the modules they had switched on. Filter rules: the backup's, unless it has none.
      const byId = <T extends { id: string }>(a: T[] = [], b: T[] = []) => [...a.filter((x) => !b.some((y) => y.id === x.id)), ...b];
      tx.objectStore('kv').put({
        ...inc, ...cur,
        spend: cur.spend, // this device's own spending
        defaultWriting: normalizeWriting(inc.defaultWriting ?? cur.defaultWriting),
        defaultSystemPrompt: inc.defaultSystemPrompt ?? cur.defaultSystemPrompt,
        globalNotes: inc.globalNotes ?? cur.globalNotes,
        styles: inc.styles || cur.styles ? byId(cur.styles, inc.styles) : undefined,
        helpers: inc.helpers || cur.helpers ? byId(cur.helpers, inc.helpers) : undefined,
        filterRules: inc.filterRules || cur.filterRules,
        filterLists: inc.filterLists || cur.filterLists,
      }, 'settings');
    }
    await tx.done;
    return { chats: data.chats!.length };
  },
  /** Before an import changes anything: a copy of what it is about to replace (one, the newest). */
  async keepForUndo(ids: string[], also: Partial<Pick<ImportUndo, 'settings' | 'models' | 'presets'>> = {}) {
    await repo.kvPut(IMPORT_UNDO, { at: Date.now(), ids, data: await repo.exportSome(ids), ...also } satisfies ImportUndo);
  },
  lastImportAt: async () => (await repo.kvGet<ImportUndo>(IMPORT_UNDO))?.at,
  /** Puts back what the last import replaced, and takes out what it added. */
  async undoImport(): Promise<boolean> {
    const u = await repo.kvGet<ImportUndo>(IMPORT_UNDO);
    if (!u) return false;
    await repo.restoreSome(u.ids, u.data);
    const d = await db();
    const tx = d.transaction(['kv', 'models', 'presets'], 'readwrite');
    if (u.settings) {
      const cur = (await tx.objectStore('kv').get('settings')) as AppSettings | undefined;
      // Spending and story numbers go on from where they are now.
      tx.objectStore('kv').put({ ...u.settings, spend: cur?.spend, nextChatNum: cur?.nextChatNum }, 'settings');
    }
    for (const m of u.models ?? []) {
      if (m.was) tx.objectStore('models').put(m.was);
      else tx.objectStore('models').delete(m.id);
    }
    for (const p of u.presets ?? []) {
      if (p.was) tx.objectStore('presets').put(p.was);
      else tx.objectStore('presets').delete(p.id);
    }
    tx.objectStore('kv').delete(IMPORT_UNDO);
    await tx.done;
    return true;
  },
};

const IMPORT_UNDO = 'importSnapshot';
interface ImportUndo {
  at: number;
  ids: string[];
  data: BackupData;
  settings?: AppSettings;
  models?: { id: string; was?: ModelEntry }[];
  presets?: { id: string; was?: Preset }[];
}

export interface ImportPlan {
  exportedAt?: number;
  /** Stories this device doesn't have. */
  added: number;
  /** Stories that are just the same here. */
  same: number;
  /** Stories that go back to an earlier state: how many messages here aren't in the backup, and how many differ. */
  back: { title: string; newer: number; changed: number }[];
}

function checkBackup(data: BackupData) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.chats) || !Array.isArray(data.messages)) throw new Error("This file isn't a Writing Studio backup.");
}

/**
 * Messages marked as covered by the summary that no summary part covers. They would be shown but
 * never sent, so the model wouldn't know that stretch of the story exists.
 */
export function uncovered(chat: Chat, messages: Message[]): Message[] {
  const covered = new Set((chat.summary ?? []).flatMap((p) => p.messageIds));
  return messages.filter((m) => m.condensed && !covered.has(m.id));
}

/** Older data used NovelAI-style names (memory, authorsNote, anDepth, anRole). */
export function normalizeWriting<T>(w: T): T {
  if (!w || typeof w !== 'object') return w;
  const o = { ...(w as Record<string, unknown>) };
  const ren: [string, string][] = [['memory', 'background'], ['authorsNote', 'steering'], ['anDepth', 'steeringDepth'], ['anRole', 'steeringMode']];
  for (const [a, b] of ren) if (a in o) { if (!(b in o)) o[b] = o[a]; delete o[a]; }
  return o as T;
}
export function normalizeChat(c: Chat): Chat {
  return { ...c, writing: normalizeWriting(c.writing) };
}
