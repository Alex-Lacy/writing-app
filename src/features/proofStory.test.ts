import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent, WireMessage } from '../providers/openai';

// A fake Proofread model: what each request was asked, and the issues it answers with.
let answer: (passage: string) => unknown[] = () => [];
const passages: string[] = [];
const systems: string[] = [];
vi.mock('../providers/openai', async (orig) => ({
  ...(await orig<typeof import('../providers/openai')>()),
  streamChat: async function* (_p: unknown, _m: string, messages: WireMessage[]): AsyncGenerator<StreamEvent> {
    systems.push(String(messages[0].content));
    const passage = String(messages.at(-1)!.content).match(/<passage>\n([\s\S]*)\n<\/passage>/)![1];
    passages.push(passage);
    yield { type: 'content', text: JSON.stringify({ issues: answer(passage) }) };
    yield { type: 'done', finishReason: 'stop' };
  },
}));

const { editMessage, init, insertMessage, newChat, useStore } = await import('../store/store');
const { proofBatches, proofreadStory, proofStoryCost, sortIssues } = await import('./proofread');
const { costLabel } = await import('../ai/jobs');

const chat = () => useStore.getState().chats.find((c) => c.id === useStore.getState().currentChatId)!;
const msgs = () => useStore.getState().messages;
const cards = () => useStore.getState().suggestions;
const words = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
const ids = (b: ReturnType<typeof proofBatches>) => b.map((x) => x.map((p) => msgs().findIndex((m) => m.id === p.messageId)));

beforeEach(async () => {
  answer = () => [];
  passages.length = systems.length = 0;
  await init(true);
  useStore.setState({
    providers: [{ id: 'p', name: 'Featherless', baseUrl: 'https://api.featherless.ai/v1', apiKey: 'k', contextLimit: 32768 }],
    models: [{ key: 'm', providerId: 'p', modelId: 'some/model', price: { input: 1, output: 4 } }],
    settings: { ...useStore.getState().settings, defaultModelKey: 'm', activeProviderId: 'p', jobModels: { proofread: 'm' } },
    storyProof: undefined,
  });
  await newChat();
});

describe('Proofread the whole story, in as few requests as it takes', () => {
  it('puts a short message with the reply after it, and long ones on their own', async () => {
    for (const [role, n] of [['user', 20], ['assistant', 900], ['user', 20], ['assistant', 900], ['user', 400], ['assistant', 1300]] as const) await insertMessage(role, words(n, 'w'));
    expect(ids(proofBatches(msgs(), 'all'))).toEqual([[0, 1, 2], [3, 4], [5]]);
    // Only the AI's messages: yours sit between them, so none are put together.
    expect(ids(proofBatches(msgs(), 'story'))).toEqual([[1], [3], [5]]);
  });

  it("never sends a short message of yours in a request of its own when there's a reply after it", async () => {
    await insertMessage('user', words(20, 'a'));
    await insertMessage('assistant', `${words(1250, 'b')}\n\n${words(1250, 'c')}`);
    await insertMessage('user', words(20, 'd'));
    await insertMessage('assistant', words(1490, 'e'));
    expect(ids(proofBatches(msgs(), 'all'))).toEqual([[0, 1], [1, 2], [3]]);
  });

  it('puts each correction on the message it is in, and marks them all checked', async () => {
    await insertMessage('user', 'Mara walk to teh docks.');
    await insertMessage('assistant', 'Rell waited by teh crates. He was cold.');
    answer = () => [
      { type: 'grammar', message: 1, quote: 'teh', problem: 'Typo.', fix: 'the' },
      { type: 'grammar', message: 2, quote: 'teh', problem: 'Typo.', fix: 'the' },
      { type: 'grammar', message: 2, quote: 'Mara walk', problem: 'Agreement (the wrong message named).', fix: 'Mara walks' },
    ];
    await proofreadStory(chat().id, 'all');
    expect(passages).toHaveLength(1);
    expect(passages[0]).toBe('<message n="1">\nMara walk to teh docks.\n</message>\n<message n="2">\nRell waited by teh crates. He was cold.\n</message>');
    const on = (i: number) => cards().filter((x) => x.target.kind === 'passage' && x.target.messageId === msgs()[i].id).map((x) => x.before);
    expect(on(0).sort()).toEqual(['Mara walk', 'teh']);
    expect(on(1)).toEqual(['teh']);
    expect(useStore.getState().storyProof).toMatchObject({ done: 2, total: 2, cards: 3, running: false });

    // Nothing left; then only an edited message (alone, as its neighbours are done).
    await proofreadStory(chat().id, 'all');
    expect(passages).toHaveLength(1);
    await editMessage(msgs()[1].id, 'Rell waited by the crates. He was warm.');
    await proofreadStory(chat().id, 'all');
    expect(passages.slice(1)).toEqual(['Rell waited by the crates. He was warm.']);
  });

  it('sends the story before the first message and after the last, not the passage twice', async () => {
    await insertMessage('assistant', `Long before. ${words(1600, 'x')}`);
    await insertMessage('user', 'A short turn.');
    await insertMessage('assistant', `The reply. ${words(1300, 'y')}`);
    await insertMessage('assistant', `What came next. ${words(1300, 'z')}`);
    await proofreadStory(chat().id, 'all');
    expect(passages[1]).toContain('A short turn.');
    expect(passages[1]).toContain('The reply.');
    expect(systems[1]).toContain('Long before.');
    expect(systems[1]).toContain('What came next.');
    expect(systems[1]).not.toContain('A short turn.');
    expect(systems[1]).not.toContain('The reply.');
  });
});

describe('the price before a big job', () => {
  it('is shown only when paying per token, and grows with the story', async () => {
    for (let i = 0; i < 6; i++) {
      await insertMessage('user', words(20, 'w'));
      await insertMessage('assistant', words(1000, 'w'));
    }
    expect(proofStoryCost(chat(), msgs(), 'all')).toBeUndefined();
    expect(costLabel(undefined)).toBe('');
    useStore.setState({ providers: useStore.getState().providers.map((p) => ({ ...p, billing: 'payg' as const })) });
    const six = proofStoryCost(chat(), msgs(), 'all')!;
    const one = proofStoryCost(chat(), msgs().slice(0, 2), 'all')!;
    expect(one).toBeGreaterThan(0.002);
    // Later messages carry the story before them, so six pairs cost more than six times one.
    expect(six).toBeGreaterThan(one * 6);
    expect(costLabel(six)).toMatch(/^ · about \$0\.\d\d$/);
  });
});

describe('sortIssues', () => {
  it('drops a quote that is in none of the messages', () => {
    expect(sortIssues([{ quote: 'nowhere', problem: '', fix: 'x' }], ['one', 'two'])).toEqual([[], []]);
  });
});
