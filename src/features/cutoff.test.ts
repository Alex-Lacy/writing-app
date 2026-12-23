import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '../providers/openai';

// A fake server that answers each request with the next of these: the text, and why it stopped.
let replies: { text: string; finish?: string }[] = [];
const asked: { maxTokens: number }[] = [];
vi.mock('../providers/openai', async (orig) => ({
  ...(await orig<typeof import('../providers/openai')>()),
  streamChat: async function* (_p: unknown, _m: string, _messages: unknown, params: { maxTokens: number }): AsyncGenerator<StreamEvent> {
    asked.push(params);
    const r = replies.shift() ?? { text: '' };
    if (r.text) yield { type: 'content', text: r.text };
    yield { type: 'done', finishReason: r.finish ?? 'stop' };
  },
}));

const { init, insertMessage, newChat, updateChat, useStore } = await import('../store/store');
const { summariseNext, mergeIfFull } = await import('./summary');
const { rewriteMessage, rewritePassage } = await import('./rewrite');
const { CUT_SHORT } = await import('../providers/openai');

const chat = () => useStore.getState().chats.find((c) => c.id === useStore.getState().currentChatId)!;
const msgs = () => useStore.getState().messages;

beforeEach(async () => {
  replies = [];
  asked.length = 0;
  await init(true);
  useStore.setState({
    providers: [{ id: 'p', name: 'Test', baseUrl: 'http://localhost/v1', apiKey: 'k', contextLimit: 32768 }],
    models: [{ key: 'm', providerId: 'p', modelId: 'small-model' }],
    settings: { ...useStore.getState().settings, defaultModelKey: 'm', activeProviderId: 'p' },
    error: undefined,
  });
  await newChat();
});

describe('summaries', () => {
  // A part already there, so new ones apply by themselves.
  const story = async () => {
    for (let i = 0; i < 12; i++) await insertMessage('assistant', 'word '.repeat(900));
    await updateChat({ summary: [{ id: 'p0', messageIds: ['earlier'], text: 'Before.', createdAt: 1 }] });
  };

  it('asks again with more room when a summary is cut off, and uses the whole one', async () => {
    await story();
    replies = [{ text: 'Mara arrived at the harb', finish: 'length' }, { text: 'Mara arrived at the harbour.' }];
    expect(await summariseNext(chat().id, { force: true })).toBe(true);
    expect(chat().summary!.map((p) => p.text)).toEqual(['Before.', 'Mara arrived at the harbour.']);
    expect(asked[1].maxTokens).toBe(asked[0].maxTokens * 2);
  });
  it('never puts half a summary in place of the story', async () => {
    await story();
    replies = [{ text: 'Mara arrived at the harb', finish: CUT_SHORT }, { text: '' }];
    await expect(summariseNext(chat().id, { force: true })).rejects.toThrow(/came back empty twice/);
    expect(chat().summary).toHaveLength(1);
    expect(msgs().some((m) => m.condensed)).toBe(false);
  });
  it('keeps the older parts when merging them is cut off', async () => {
    const parts = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, messageIds: [`m${i}`], text: 'word '.repeat(400), createdAt: 0 }));
    await updateChat({ summary: parts });
    replies = [{ text: 'Long ago', finish: 'length' }, { text: 'Long ago', finish: 'length' }];
    await mergeIfFull(chat().id);
    expect(asked).toHaveLength(2);
    expect(chat().summary).toEqual(parts);
  });
});

describe('rewrites', () => {
  beforeEach(() => insertMessage('assistant', 'Rain fell on the pier. Mara waited.'));
  const m = () => msgs().at(-1)!;

  it('an empty rewrite of a message leaves the message as it was', async () => {
    replies = [{ text: '' }];
    await expect(rewriteMessage(chat().id, m().id, 'Slower.')).rejects.toThrow(/came back empty/);
    expect(m()).toMatchObject({ activeSwipe: 0, swipes: [{ content: 'Rain fell on the pier. Mara waited.' }] });
    expect(m().swipes).toHaveLength(1);
  });
  it('a rewrite cut off partway is kept beside the original, which stays showing', async () => {
    replies = [{ text: 'Rain fell, slowly, on', finish: 'length' }];
    await rewriteMessage(chat().id, m().id, 'Slower.');
    expect(m().activeSwipe).toBe(0);
    expect(m().swipes.map((s) => s.content)).toEqual(['Rain fell on the pier. Mara waited.', 'Rain fell, slowly, on']);
    expect(useStore.getState().error).toMatch(/cut off/);
  });
  it('a passage rewrite that is cut off makes no card', async () => {
    replies = [{ text: 'Rain', finish: 'length' }];
    await expect(rewritePassage({ chatId: chat().id, messageId: m().id, from: 0, to: 22, feedback: 'Slower.' })).rejects.toThrow(/nothing was changed/);
    expect(useStore.getState().suggestions).toHaveLength(0);
    replies = [{ text: 'Slow rain fell on the pier.' }];
    expect(await rewritePassage({ chatId: chat().id, messageId: m().id, from: 0, to: 22, feedback: 'Slower.' })).toMatchObject({ after: 'Slow rain fell on the pier.' });
  });
});
