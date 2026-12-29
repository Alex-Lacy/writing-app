import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { startersFor, withStarter } from './helperStarters';

const { useStore } = await import('../store/store');
const { helpersFor, helpersList, isOldHelper } = await import('./helper');
const { toSuggestions } = await import('./updates');
const { setupParts } = await import('./storyText');
const { DEFAULT_WRITING } = await import('../types');

const labels = (o: Partial<Parameters<typeof startersFor>[0]>) => startersFor({ written: true, codexEntries: 0, background: true, outline: false, ...o }).map((x) => x.label);

describe('Story helper requests', () => {
  it('fit the story: no tidying an empty Codex, no feedback before there is a scene', () => {
    expect(labels({})[0]).toBe('What happens next?');
    expect(labels({})).toContain('Build a Codex');
    expect(labels({})).not.toContain('Tidy my Codex');
    expect(labels({ codexEntries: 3 })).toContain('Tidy my Codex');
    expect(labels({ background: false })).not.toContain('Check against my notes');
    expect(labels({ written: false })).toEqual(['Plan the story', 'Check my setup']);
  });
  it('a tap swaps an unchanged request but never loses typed words', () => {
    const all = startersFor({ written: true, codexEntries: 0, background: true, outline: false });
    expect(withStarter('', all[0], all)).toBe(all[0].text);
    expect(withStarter(all[1].text, all[0], all)).toBe(all[0].text);
    expect(withStarter('Rowan is shy.', all[0], all)).toBe(`Rowan is shy.\n${all[0].text}`);
  });
});

describe('The Helper list', () => {
  const ids = (keep?: string[]) => helpersFor(false, keep).map((h) => h.id);
  it('lists the Story helper; the old three and the Style editor only when kept', () => {
    useStore.setState({ settings: { ...useStore.getState().settings, helpers: [] } });
    expect(ids()).toEqual(['helper-story', 'helper-new-story', 'helper-research', 'helper-canon']);
    expect(ids(['helper-codex'])).toContain('helper-codex');
    expect(ids(['helper-style'])).toContain('helper-style');
  });
  it('keeps an old Helper you had edited', () => {
    const plot = helpersList().find((h) => h.id === 'helper-plot')!;
    expect(isOldHelper(plot)).toBe(true);
    useStore.setState({ settings: { ...useStore.getState().settings, helpers: [{ ...plot, instructions: 'Mine' }] } });
    expect(ids()).toContain('helper-plot');
    expect(helpersList().find((h) => h.id === 'helper-plot')!.instructions).toBe('Mine');
    useStore.setState({ settings: { ...useStore.getState().settings, helpers: [] } });
  });
});

describe('Style modules and the Helper', () => {
  const chat = { id: 'c', num: 1, title: 'T', systemPrompt: '', writing: { ...DEFAULT_WRITING }, styleIds: [] } as never;
  it('a new module with a style-on beside it is one card and no warning', () => {
    const skipped: string[] = [];
    const cards = toSuggestions(chat, [{ type: 'style-add', name: 'Distinct voices', text: 'x' }, { type: 'style-on', style: 'distinct voices' }, { type: 'style-on', style: 'Nowhere' }], 'helper', { skipped });
    expect(cards).toHaveLength(1);
    expect(skipped).toEqual(['a change to the Style module "Nowhere", which isn\'t in the Library']);
  });
  it('switched-off modules are readable to the end', () => {
    useStore.setState({ settings: { ...useStore.getState().settings, styles: [{ id: 's', name: 'Moment', text: `${'a '.repeat(300)}LAST RULE` }] } });
    expect(setupParts(chat, { stylesOff: true }).find((p) => p.id === 'stylesOff')!.items![0].text).toContain('LAST RULE');
  });
});

describe('Suggested trigger words', () => {
  const chat = { id: 'c', num: 1, title: 'T', systemPrompt: '', codexId: 'b', writing: { ...DEFAULT_WRITING } } as never;
  const keysOf = (props: unknown[]) => toSuggestions(chat, props as never, 'helper').map((c) => (c.target as unknown as { entry: { keys: string[] } }).entry.keys);
  it('never include pronouns, and fall back to the name', () => {
    expect(keysOf([{ type: 'codex-add', name: 'Priya Nair', keys: ['priya', 'Her', 'she', 'nair', 'Nair'], text: 'x' }])).toEqual([['priya', 'nair']]);
    expect(keysOf([{ type: 'codex-add', name: 'Tomas', keys: ['him'], text: 'x' }])).toEqual([['Tomas']]);
    expect(keysOf([{ type: 'codex-add', name: 'It', keys: ['it', 'the thing'], text: 'x' }])).toEqual([['it', 'the thing']]);
  });
  it('can be fixed on their own, with the text unchanged', () => {
    useStore.setState({ codex: [{ id: 'b', name: 'T', chatId: 'c', createdAt: 0, updatedAt: 0, entries: [{ id: 'e', name: 'Priya', keys: ['her', 'priya'], text: 'A diver.', enabled: true }] }] });
    expect(keysOf([{ type: 'codex-edit', entry: 'Priya', keys: ['priya'], text: 'A diver.' }])).toEqual([['priya']]);
    expect(keysOf([{ type: 'codex-edit', entry: 'Priya', keys: ['Priya', 'her'], text: 'A diver.' }])).toEqual([['Priya']]);
    useStore.setState({ codex: [] });
  });
});
