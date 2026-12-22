import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { importStoryFile } from '../sync/storyFile';
import { init, insertMessage, newChat, saveSettings, updateChat, useStore } from '../store/store';
import { putBook } from '../store/codexStore';
import { repo, type BackupData } from './db';

const chat = () => useStore.getState().chats.find((c) => c.id === useStore.getState().currentChatId)!;
const texts = async (id: string) => (await repo.messages(id)).map((m) => m.swipes[0].content);
/** Everything as a backup file would hold it. */
const backup = async () => JSON.parse(JSON.stringify(await repo.exportAll())) as BackupData;

beforeEach(async () => {
  await init(true);
  await newChat();
  await updateChat({ title: 'Harbour' });
  for (const t of ['One.', 'Two.', 'Three.']) await insertMessage('assistant', t);
});

describe('restoring a backup', () => {
  it('says what it will do, puts stories back exactly, and can be undone', async () => {
    const id = chat().id;
    const ids = (await repo.messages(id)).map((m) => m.id);
    await saveSettings({ globalNotes: 'Old notes' });
    const file = await backup();
    expect(await repo.planImport(file)).toMatchObject({ added: 0, back: [], same: file.chats!.length });

    // Written since: two messages, a summary of the first two, a Codex and a new story.
    await insertMessage('assistant', 'Four.');
    await insertMessage('assistant', 'Five.');
    await updateChat({ summary: [{ id: 'p', messageIds: ids.slice(0, 2), text: 'Recap.', createdAt: 1 }] });
    for (const m of (await repo.messages(id)).slice(0, 2)) await repo.put('messages', { ...m, condensed: true });
    await putBook({ id: `book-${id}`, name: 'Harbour (story)', chatId: id, entries: [], createdAt: 1, updatedAt: 1 });
    await updateChat({ codexId: `book-${id}` }, id);
    await saveSettings({ globalNotes: 'New notes' });
    const other = await newChat();

    expect((await repo.planImport(file)).back).toEqual([{ title: 'Harbour', newer: 2, changed: 2 }]);
    await repo.importAll(file);
    await init(true);
    expect(await texts(id)).toEqual(['One.', 'Two.', 'Three.']);
    expect((await repo.messages(id)).some((m) => m.condensed)).toBe(false);
    expect((await repo.all('codex')).some((b) => b.id === `book-${id}`)).toBe(false);
    expect(useStore.getState().settings.globalNotes).toBe('Old notes');
    expect(useStore.getState().chats.some((c) => c.id === other.id)).toBe(true);
    expect(await repo.lastImportAt()).toBeGreaterThan(0);

    expect(await repo.undoImport()).toBe(true);
    await init(true);
    expect(await texts(id)).toEqual(['One.', 'Two.', 'Three.', 'Four.', 'Five.']);
    expect((await repo.messages(id)).filter((m) => m.condensed)).toHaveLength(2);
    expect((await repo.all('codex')).some((b) => b.id === `book-${id}`)).toBe(true);
    expect(useStore.getState().settings.globalNotes).toBe('New notes');
    expect(await repo.undoImport()).toBe(false);
  });

  it('adds stories this device does not have, with a free number, and Undo takes them out', async () => {
    const file = await backup();
    const c = { ...file.chats![0], id: 'from-elsewhere', title: 'From elsewhere' };
    const one: BackupData = { version: 2, exportedAt: 1, chats: [c], messages: [{ ...file.messages![0], id: 'mx', chatId: c.id }] };
    expect(await repo.planImport(one)).toMatchObject({ added: 1, back: [] });
    await repo.importAll(one);
    const nums = (await repo.all('chats')).map((x) => x.num);
    expect(new Set(nums).size).toBe(nums.length);
    await repo.undoImport();
    expect(await repo.get('chats', c.id)).toBeUndefined();
    expect(await repo.messages(c.id)).toEqual([]);
  });

  it('sends messages in full again when no summary covers them', async () => {
    const id = chat().id;
    const file = await backup();
    file.messages = file.messages!.map((m) => (m.chatId === id ? { ...m, condensed: true } : m));
    await repo.importAll(file);
    expect((await repo.messages(id)).some((m) => m.condensed)).toBe(false);
    // Storage left that way by an earlier version is put right when the story opens.
    for (const m of await repo.messages(id)) await repo.put('messages', { ...m, condensed: true });
    await init(true);
    expect(useStore.getState().messages.map((m) => !!m.condensed)).toEqual([false, false, false]);
  });

  it('refuses a file that is something else', async () => {
    await expect(repo.planImport({ hello: 1 } as never)).rejects.toThrow(/isn't a Writing Studio backup/);
    await expect(repo.importAll([] as never)).rejects.toThrow(/isn't a Writing Studio backup/);
  });

  it('a story file that replaces a story can be undone too', async () => {
    const id = chat().id;
    const messages = await repo.messages(id);
    await insertMessage('assistant', 'Four.');
    await importStoryFile({ writingStudioStory: 1, exportedAt: 1, story: { kind: 'story', id, chat: chat(), messages, threads: [] } }, () => true);
    expect(await texts(id)).toHaveLength(3);
    await repo.undoImport();
    expect(await texts(id)).toHaveLength(4);
  });
});
