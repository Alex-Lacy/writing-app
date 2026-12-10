import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

// The model: one entry per part, named after the part; the second call fails as if the app closed.
let calls = 0;
vi.mock('../ai/jobs', async (orig) => ({
  ...(await orig<typeof import('../ai/jobs')>()),
  runJob: async (o: { messages: { content: string }[] }) => {
    calls++;
    if (calls === 2) throw Object.assign(new Error('closed'), { name: 'AbortError' });
    const part = o.messages[1].content.match(/# Part (\d+)/)![1];
    return { text: JSON.stringify([{ name: `Person ${part}`, category: 'character', keys: [], text: `From part ${part}.` }]), reasoning: '' };
  },
}));

const { newChat, useStore } = await import('../store/store');
const { restoreExtract, resumeExtract, startExtract, useExtract } = await import('./extract');

describe('Codex extraction across a reload', () => {
  it('keeps what it found, and Resume reads only the parts it had not reached', async () => {
    useStore.setState({ ready: true, chats: [], codex: [] });
    await newChat();
    const chatId = useStore.getState().chats[0].id;
    const text = ['a', 'b', 'c'].map((c) => c.repeat(10_000)).join('\n\n');
    await startExtract(chatId, 'story.txt', text);
    expect(useExtract.getState().run!.found.map((f) => f.entry.name)).toEqual(['Person 1']);
    // The app restarts.
    useExtract.setState({ run: undefined });
    await restoreExtract();
    const back = useExtract.getState().run!;
    expect(back.found.map((f) => f.entry.name)).toEqual(['Person 1']);
    expect(back.left).toBe(2);
    expect(back.note).toMatch(/after part 1 of 3/);
    await resumeExtract();
    expect(useExtract.getState().run!.found.map((f) => f.entry.name)).toEqual(['Person 1', 'Person 2', 'Person 3']);
    expect(useExtract.getState().run!.left).toBeUndefined();
  });
});
