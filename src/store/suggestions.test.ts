import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { codexBlocks, matchKey, scanText, tagsBlocks, triggeredEntries } from '../context/codex';
import { compactThread, splitReply } from '../features/helper';
import { keepWordsFor, mergePlan, nextStretch } from '../features/summary';
import { toSuggestions } from '../features/updates';
import type { CodexEntry, Message } from '../types';
import { ownBook, putBook } from './codexStore';
import { newChat, updateChat, useStore } from './store';
import { accept, addSuggestions, OWN_BOOK, reject, undo } from './suggestions';

const entry = (p: Partial<CodexEntry>): CodexEntry => ({ id: p.name ?? 'x', name: 'x', keys: [], text: 't', enabled: true, ...p });

beforeEach(async () => {
  useStore.setState({ ready: true, chats: [], codex: [], suggestions: [], messages: [], currentChatId: undefined });
  await newChat();
});
const chat = () => useStore.getState().chats[0];

describe('Codex triggers', () => {
  it('matches whole words case-insensitively, and regex keys', () => {
    expect(matchKey(entry({ keys: ['Rell'] }), 'captain rell waved')).toBe('Rell');
    expect(matchKey(entry({ keys: ['Rell'] }), 'Farrelly')).toBeUndefined();
    expect(matchKey(entry({ keys: ['/kess?ler/i'] }), 'the Kesler crates')).toBe('/kess?ler/i');
    expect(matchKey(entry({ keys: ['Zoë'] }), 'and Zoë said')).toBe('Zoë');
  });
  it('scans more short messages, and what the next reply is asked to write about', () => {
    const short = ['Rell came in.', ...Array.from({ length: 8 }, (_, i) => `Line ${i}.`)];
    expect(scanText(short)).toContain('Rell');
    const long = ['Rell came in.', ...Array.from({ length: 4 }, () => 'word '.repeat(500))];
    expect(scanText(long)).not.toContain('Rell');
    expect(scanText(long, ['Mara arrives at the docks.', undefined])).toContain('Mara');
  });
  it('keeps always-on and higher-priority entries within the budget', () => {
    const book = { id: 'b', name: 'B', entries: [entry({ name: 'a', keys: ['a'], text: 'x'.repeat(300) }), entry({ name: 'b', keys: ['b'], priority: 5, text: 'x'.repeat(300) }), entry({ name: 'c', alwaysOn: true, text: 'short' })], createdAt: 0, updatedAt: 0 };
    const { hits, dropped } = triggeredEntries([book], 'a b', 120);
    expect(hits.map((h) => h.entry.name)).toEqual(['b', 'c']);
    expect(dropped.map((h) => h.entry.name)).toEqual(['a']);
    expect(codexBlocks(hits)[0].label).toBe('b (b)');
  });
});

describe('suggestions', () => {
  it('turns a Helper move into one card per folder, and accepts and undoes it', async () => {
    const book = await ownBook(chat());
    await putBook({ ...book, folders: ['Characters'], entries: [entry({ name: 'Mara' }), entry({ name: 'Rell', folder: 'Characters' }), entry({ name: 'Docks' })] });
    const cards = toSuggestions(chat(), [
      { type: 'codex-move', entries: ['Mara', 'Rell', 'Nobody'], folder: 'characters' },
      { type: 'codex-move', entry: 'Docks', folder: 'World/Places' },
    ], 'helper');
    // Rell is already there and Nobody doesn't exist.
    expect(cards.map((c) => [c.target.kind, c.before, c.after])).toEqual([['codex-move', 'Mara (no folder)', 'characters'], ['codex-move', 'Docks (no folder)', 'World/Places']]);
    const [a, b] = await addSuggestions(chat().id, cards);
    const now = () => useStore.getState().codex.find((x) => x.id === book.id)!;
    await accept(a.id);
    await accept(b.id);
    expect(now().entries.map((e) => [e.name, e.folder])).toEqual([['Mara', 'Characters'], ['Rell', 'Characters'], ['Docks', 'World/Places']]);
    expect(now().folders).toEqual(['Characters', 'World', 'World/Places']);
    await undo(b.id);
    await undo(a.id);
    expect(now().entries.map((e) => e.folder)).toEqual([undefined, 'Characters', undefined]);
    // The folder the move made goes again; the one that was already there stays.
    expect(now().folders).toEqual(['Characters']);
  });
  it('files a new entry in the folder the Helper named', async () => {
    const [x] = await addSuggestions(chat().id, toSuggestions(chat(), [{ type: 'codex-add', name: 'Pip', text: 'A boy', folder: 'Characters/Minor' }], 'helper'));
    await accept(x.id);
    const book = useStore.getState().codex.find((b) => b.id === chat().codexId)!;
    expect(book.entries[0].folder).toBe('Characters/Minor');
    expect(book.folders).toEqual(['Characters', 'Characters/Minor']);
  });
  it('accepts and undoes a Background change', async () => {
    const [x] = await addSuggestions(chat().id, [{ source: 'helper', target: { kind: 'background' }, before: '', after: 'New world' }]);
    await accept(x.id);
    expect(chat().writing.background).toBe('New world');
    expect(chat().writing.enabled).toBe(true);
    await undo(x.id);
    expect(chat().writing.background).toBe('');
  });
  it('turns a Helper canon change into a card that accepts and undoes, keeping the switch', async () => {
    await updateChat({ canon: { text: 'Old note', off: true } });
    const cards = toSuggestions(chat(), [{ type: 'canon', text: 'Emilia: knows her past.' }], 'helper');
    expect(cards.map((c) => [c.target.kind, c.before, c.after])).toEqual([['canon', 'Old note', 'Emilia: knows her past.']]);
    const [x] = await addSuggestions(chat().id, cards);
    await accept(x.id);
    expect(chat().canon).toEqual({ text: 'Emilia: knows her past.', off: true });
    await undo(x.id);
    expect(chat().canon?.text).toBe('Old note');
  });
  it('turns a Helper summary edit into a card that replaces that part, and undo puts it back', async () => {
    await updateChat({ summary: [{ id: 'p1', messageIds: ['m1'], text: 'Emilia had silver hair.', createdAt: 0 }, { id: 'p2', messageIds: ['m2'], text: 'They reached the beach.', createdAt: 0 }] });
    const cards = toSuggestions(chat(), [{ type: 'summary-edit', part: 1, text: 'Emilia had pink hair.' }, { type: 'summary-edit', part: 9, text: 'x' }], 'helper');
    expect(cards).toHaveLength(1);
    const [x] = await addSuggestions(chat().id, cards);
    await accept(x.id);
    expect(chat().summary?.map((p) => [p.messageIds[0], p.text])).toEqual([['m1', 'Emilia had pink hair.'], ['m2', 'They reached the beach.']]);
    await undo(x.id);
    expect(chat().summary?.map((p) => p.text)).toEqual(['Emilia had silver hair.', 'They reached the beach.']);
  });
  it('refuses a summary edit whose part was merged or edited since, instead of covering the story twice', async () => {
    await updateChat({ summary: [{ id: 'p1', messageIds: ['m1'], text: 'Emilia had silver hair.', createdAt: 0 }, { id: 'p2', messageIds: ['m2'], text: 'They reached the beach.', createdAt: 0 }] });
    const [x, y] = await addSuggestions(chat().id, toSuggestions(chat(), [{ type: 'summary-edit', part: 1, text: 'Emilia had pink hair.' }, { type: 'summary-edit', part: 2, text: 'They reached the cliffs.' }], 'helper'));
    // Merged away meanwhile.
    await updateChat({ summary: [{ id: 'M', messageIds: ['m1'], text: 'Merged.', merged: true, createdAt: 0 }, chat().summary![1]] });
    await accept(x.id);
    expect(useStore.getState().suggestions.find((s) => s.id === x.id)!.failed).toMatch(/merged or removed/);
    // Edited by hand meanwhile.
    await updateChat({ summary: [chat().summary![0], { ...chat().summary![1], text: 'They reached the beach at night.' }] });
    await accept(y.id);
    expect(useStore.getState().suggestions.find((s) => s.id === y.id)!.failed).toMatch(/edited since/);
    expect(chat().summary!.map((p) => p.text)).toEqual(['Merged.', 'They reached the beach at night.']);
  });
  it('says which Helper proposals it could not turn into cards, and takes more than eight', () => {
    const skipped: string[] = [];
    const many = Array.from({ length: 12 }, (_, i) => ({ type: 'codex-add', name: `N${i}`, text: 't' }));
    const cards = toSuggestions(chat(), [{ type: 'codex-edit', entry: 'Nobody', text: 'x' }, { type: 'style-on', style: 'Missing' }, ...many] as never, 'helper', { limit: 40, skipped });
    expect(cards).toHaveLength(12);
    expect(skipped.join(' | ')).toMatch(/"Nobody", which isn't in the Codex \| .*"Missing"/);
    const few: string[] = [];
    expect(toSuggestions(chat(), many as never, 'updates', { skipped: few })).toHaveLength(8);
    expect(few[0]).toMatch(/4 more suggestions/);
  });
  it('creates the story Codex on the first accepted entry, and undo removes the entry', async () => {
    const e = entry({ id: 'e1', name: 'Rell', keys: ['Rell'], text: 'old' });
    const [x] = await addSuggestions(chat().id, [{ source: 'updates', target: { kind: 'codex-add', bookId: OWN_BOOK, entry: e }, before: '', after: 'Harbour captain' }]);
    await accept(x.id, 'Edited text');
    const book = useStore.getState().codex.find((b) => b.id === chat().codexId)!;
    expect(book.entries).toEqual([{ ...e, text: 'Edited text' }]);
    await undo(x.id);
    expect(useStore.getState().codex.find((b) => b.id === chat().codexId)!.entries).toEqual([]);
  });
  it('undo refuses when the field was edited after accepting', async () => {
    const [x] = await addSuggestions(chat().id, [{ source: 'helper', target: { kind: 'background' }, before: '', after: 'New world' }]);
    await accept(x.id);
    await updateChat({ writing: { ...chat().writing, background: 'New world, and more I typed' } });
    await undo(x.id);
    expect(chat().writing.background).toBe('New world, and more I typed');
    expect(useStore.getState().error).toMatch(/edited/);
  });
  it('a double tap on Accept applies a card once', async () => {
    const e = entry({ id: 'e2', name: 'Mara', keys: ['Mara'] });
    const [x] = await addSuggestions(chat().id, [{ source: 'helper', target: { kind: 'codex-add', bookId: OWN_BOOK, entry: e }, before: '', after: 'Smuggler' }]);
    await Promise.all([accept(x.id), accept(x.id)]);
    expect(useStore.getState().codex.find((b) => b.id === chat().codexId)!.entries).toHaveLength(1);
  });
  it('undoing one summary part keeps the parts added after it', async () => {
    const msgs = ['a', 'b', 'c', 'd'].map((id, i) => ({ id, chatId: chat().id, role: 'assistant', createdAt: 0, order: i, activeSwipe: 0, swipes: [{ content: id, createdAt: 0 }] }) as Message);
    useStore.setState({ messages: msgs });
    const part = (id: string, ids: string[]) => ({ source: 'summary' as const, target: { kind: 'summary' as const, part: { id, messageIds: ids, text: '', createdAt: 0 } }, before: '', after: `sum ${id}` });
    const [p1, p2] = await addSuggestions(chat().id, [part('p1', ['a', 'b']), part('p2', ['c'])]);
    await accept(p1.id);
    await accept(p2.id);
    await undo(p1.id);
    expect(chat().summary!.map((p) => p.id)).toEqual(['p2']);
    const condensed = useStore.getState().messages.filter((m) => m.condensed).map((m) => m.id);
    expect(condensed).toEqual(['c']);
  });
  it('reject leaves things alone', async () => {
    const [x] = await addSuggestions(chat().id, [{ source: 'helper', target: { kind: 'title' }, before: 'New story', after: 'Other' }]);
    await reject(x.id);
    expect(chat().title).toBe('New story');
    expect(useStore.getState().suggestions[0].status).toBe('rejected');
  });
});

describe('model proposals', () => {
  it('turns an add for an existing entry into an edit, and skips no-ops', async () => {
    const book = await ownBook(chat());
    await updateChat({ codexId: book.id });
    useStore.setState({ codex: [{ ...book, entries: [entry({ id: 'r', name: 'Captain Rell', keys: ['Rell'], text: 'Harbourmaster.' })] }] });
    const out = toSuggestions(chat(), [
      { type: 'codex-add', name: 'captain rell', text: 'Harbourmaster with a scar.' },
      { type: 'codex-add', name: 'Tobias Finch', keys: ['Finch'], text: 'Keeps the harbour books.' },
      { type: 'background', text: '' },
      { type: 'length', value: 'scene' },
      { type: 'length', value: 'nonsense' },
      { type: 'codex-remove', entry: 'Nobody' },
    ]);
    expect(out.map((x) => x.target.kind)).toEqual(['codex-edit', 'codex-add', 'length']);
  });
  it('shortens old thinking and wiki pages in a long Helper conversation, never the newest turns', () => {
    const long = 'x'.repeat(5000);
    const msgs = Array.from({ length: 12 }, (_, i) => ({ role: (i % 3 === 1 ? 'tool' : 'assistant') as 'tool' | 'assistant', content: i % 3 === 1 ? `# Lookup results\n## Read A\n${long}\n## Read B\n${long}` : 'Answer.', reasoning: long, createdAt: i }));
    const out = compactThread(msgs);
    expect(out[0].reasoning!.length).toBeLessThan(700);
    expect(out[1].content).toContain('## Read B');
    expect(out[1].content.length).toBeLessThan(1300);
    expect(out.slice(4)).toEqual(msgs.slice(4));
  });
  it('splits a Helper reply into words and a changes block', () => {
    const r = splitReply('Here you go.\n\n```changes\n[{"type":"title","text":"Harbour Lights"}]\n```');
    expect(r.say).toBe('Here you go.');
    expect(r.changes).toEqual([{ type: 'title', text: 'Harbour Lights' }]);
    expect(splitReply('No changes.').changes).toEqual([]);
  });
});

describe('merging summary parts', () => {
  const parts = (n: number, words = 300) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, messageIds: [`m${i}`], text: 'word '.repeat(words), createdAt: 0 }));
  it('waits until the parts outgrow a fifth of the window', () => {
    expect(mergePlan(parts(10), 32768)).toBeUndefined();
  });
  it('on a 32K window, folds only the oldest half into a recap of about a quarter of the room', () => {
    const p = mergePlan(parts(20), 32768)!;
    expect(p.take).toBeGreaterThanOrEqual(2);
    expect(p.take).toBeLessThan(15);
    expect(p.words).toBeGreaterThanOrEqual(1000);
    expect(p.words).toBeLessThanOrEqual(2000);
  });
  it('never merges the newest two', () => {
    expect(mergePlan(parts(3, 3000), 8192)!.take).toBe(1);
  });
});

describe('auto-summary stretch', () => {
  const msg = (i: number, words: number, role: 'user' | 'assistant' = i % 2 ? 'assistant' : 'user'): Message => ({ id: `m${i}`, chatId: 'c', order: i, role, activeSwipe: 0, swipes: [{ content: 'word '.repeat(words), createdAt: 0 }] });
  it('takes the oldest messages up to a reply past ~3,000 words, keeping the newest six', () => {
    const msgs = Array.from({ length: 20 }, (_, i) => msg(i, 500));
    const s = nextStretch(msgs);
    expect(s[0].id).toBe('m0');
    expect(s.at(-1)!.role).toBe('assistant');
    expect(s.length).toBe(6);
  });
  it('keeps fewer than six whole when they are long, so none is dropped unsummarised', () => {
    // An imported story in 2,500-word messages on a 32K window: three fit whole.
    const msgs = Array.from({ length: 10 }, (_, i) => msg(i, 2500, 'assistant'));
    const covered = new Set<string>();
    let rest = msgs;
    for (let s = nextStretch(rest, keepWordsFor(32768)); s.length; s = nextStretch(rest, keepWordsFor(32768))) {
      s.forEach((m) => covered.add(m.id));
      rest = rest.map((m) => (covered.has(m.id) ? { ...m, condensed: true } : m));
    }
    expect(covered.size).toBe(7);
    expect(nextStretch(msgs).at(-1)!.id).toBe('m1'); // without a window: the newest six stay
  });
  it('skips messages already summarised and does nothing when too little is left', () => {
    const msgs = Array.from({ length: 8 }, (_, i) => ({ ...msg(i, 40), condensed: i < 1 }));
    expect(nextStretch(msgs)).toEqual([]);
  });
});

describe('passage cards', () => {
  const put = (content: string) => {
    const m = { id: 'm1', chatId: chat().id, role: 'assistant', createdAt: 0, order: 0, activeSwipe: 0, swipes: [{ content, createdAt: 0 }] } as Message;
    useStore.setState({ messages: [m] });
  };
  const text = () => useStore.getState().messages[0].swipes[0].content;
  const card = (from: number, before: string, after: string) => ({ source: 'proofread' as const, target: { kind: 'passage' as const, messageId: 'm1', swipe: 0, from, to: from + before.length }, before, after });

  it('changes the right copy of repeated text, shifts later cards, and undoes in place', async () => {
    put('its fine. She said its late. its');
    const [a, b] = await addSuggestions(chat().id, [card(0, 'its', 'it is'), card(18, 'its', "it's")]);
    await accept(a.id);
    expect(text()).toBe('it is fine. She said its late. its');
    await accept(b.id);
    expect(text()).toBe("it is fine. She said it's late. its");
    await undo(a.id);
    expect(text()).toBe("its fine. She said it's late. its");
    await undo(b.id);
    expect(text()).toBe('its fine. She said its late. its');
  });

  it('marks a summary part covering the message as out of date', async () => {
    put('She has silver hair.');
    await updateChat({ summary: [{ id: 'p1', messageIds: ['m1'], text: 'Silver hair.', createdAt: 0 }] });
    const [a] = await addSuggestions(chat().id, [card(8, 'silver', 'pink')]);
    await accept(a.id);
    expect(chat().summary![0].stale).toBe(true);
  });

  it('says why when the text is gone', async () => {
    put('Hello there.');
    const [a] = await addSuggestions(chat().id, [card(0, 'Goodbye', 'Bye')]);
    await accept(a.id);
    const x = useStore.getState().suggestions.find((s) => s.id === a.id)!;
    expect(x.status).toBe('rejected');
    expect(x.failed).toMatch(/edited/);
  });
});

describe('story tags', () => {
  it('turns a helper proposal into a card and applies it as a list', async () => {
    const [c] = toSuggestions(chat(), [{ type: 'tags', tags: ['noir', ' slow burn ', 'noir'] }], 'helper');
    expect(c.after).toBe('noir; slow burn');
    const [x] = await addSuggestions(chat().id, [c]);
    await accept(x.id);
    expect(chat().tags).toEqual(['noir', 'slow burn']);
    expect(tagsBlocks(chat().tags)[0].text).toBe('[Tags: noir; slow burn]');
    await undo(x.id);
    expect(chat().tags).toBeUndefined();
  });
});

describe('Codex cards and books that changed since', () => {
  it('a new-entry card for a book deleted since fails with a reason instead of breaking', async () => {
    const [card] = await addSuggestions(chat().id, [{ source: 'helper', target: { kind: 'codex-add', bookId: 'gone-book', entry: entry({ name: 'Mara' }) }, before: '', after: 'A detective.' }]);
    await accept(card.id);
    const now = useStore.getState().suggestions.find((x) => x.id === card.id)!;
    expect(now.status).toBe('rejected');
    expect(now.failed).toContain('no longer exists');
  });

  it("two cards accepted at the same moment share the story's one new book", async () => {
    const cards = await addSuggestions(chat().id, ['Mara', 'Rell'].map((name) => ({ source: 'helper' as const, target: { kind: 'codex-add' as const, bookId: OWN_BOOK, entry: entry({ id: name, name }) }, before: '', after: `${name}'s entry.` })));
    await Promise.all(cards.map((c) => accept(c.id)));
    const own = useStore.getState().codex.filter((b) => b.chatId === chat().id);
    expect(own).toHaveLength(1);
    expect(own[0].id).toBe(chat().codexId);
    expect(own[0].entries.map((e) => e.name).sort()).toEqual(['Mara', 'Rell']);
  });

  describe('edited by hand', () => {
    const rell = () => useStore.getState().codex.find((b) => b.id === chat().codexId)!.entries.find((e) => e.id === 'r');
    const change = async (p: Partial<CodexEntry>) => {
      const b = useStore.getState().codex.find((x) => x.id === chat().codexId)!;
      await putBook({ ...b, entries: b.entries.map((e) => (e.id === 'r' ? { ...e, ...p } : e)) });
    };
    const propose = async (p: object) => (await addSuggestions(chat().id, toSuggestions(chat(), [{ type: 'codex-edit', entry: 'Rell', text: 'Harbourmaster with a scar.', ...p } as never], 'helper')))[0];
    const status = (id: string) => useStore.getState().suggestions.find((x) => x.id === id)!;
    beforeEach(async () => {
      const b = await ownBook(chat());
      await putBook({ ...b, entries: [entry({ id: 'r', name: 'Rell', keys: ['Rell', 'captain'], text: 'Harbourmaster.' })] });
      useStore.setState({ error: undefined });
    });

    it('a card never replaces or removes an entry whose text changed after it was made', async () => {
      const edit = await propose({});
      const [gone] = await addSuggestions(chat().id, toSuggestions(chat(), [{ type: 'codex-remove', entry: 'Rell' }], 'helper'));
      await change({ text: 'Harbourmaster. Owes Mara money.' });
      await accept(edit.id);
      await accept(gone.id);
      expect(status(edit.id).failed).toMatch(/edited after/);
      expect(status(gone.id).failed).toMatch(/edited after/);
      expect(rell()!.text).toBe('Harbourmaster. Owes Mara money.');
    });
    it('a card keeps the name and trigger words set since', async () => {
      const c = await propose({ keys: ['Rell', 'the harbourmaster'] });
      await change({ name: 'Captain Rell', keys: ['Rell', 'captain', 'Old Rell'], alwaysOn: true });
      await accept(c.id);
      expect(rell()).toMatchObject({ name: 'Captain Rell', keys: ['Rell', 'Old Rell', 'the harbourmaster'], alwaysOn: true, text: 'Harbourmaster with a scar.' });
    });
    it('Undo takes back only what the card changed, and says no once the text was edited', async () => {
      const c = await propose({ keys: ['Rell'] });
      await accept(c.id);
      await change({ alwaysOn: true, folder: 'Harbour' });
      await undo(c.id);
      expect(rell()).toMatchObject({ text: 'Harbourmaster.', keys: ['Rell', 'captain'], alwaysOn: true, folder: 'Harbour' });
      await accept(c.id);
      await change({ text: 'Harbourmaster with a scar. Left-handed.' });
      await undo(c.id);
      expect(rell()!.text).toBe('Harbourmaster with a scar. Left-handed.');
      expect(status(c.id).status).toBe('accepted');
      expect(useStore.getState().error).toMatch(/edited after/);
    });
    it('Undo of a new entry leaves it once something was added to it', async () => {
      const [c] = await addSuggestions(chat().id, toSuggestions(chat(), [{ type: 'codex-add', name: 'Pip', text: 'A boy.' }], 'helper'));
      await accept(c.id);
      const b = useStore.getState().codex.find((x) => x.id === chat().codexId)!;
      await putBook({ ...b, entries: b.entries.map((e) => (e.name === 'Pip' ? { ...e, text: 'A boy. Fast.' } : e)) });
      await undo(c.id);
      expect(useStore.getState().codex.find((x) => x.id === chat().codexId)!.entries.map((e) => e.name)).toEqual(['Rell', 'Pip']);
      expect(useStore.getState().error).toMatch(/after it was added/);
    });
  });
});
