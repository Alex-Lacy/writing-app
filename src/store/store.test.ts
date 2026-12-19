import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '../providers/openai';

// A fake server: each call records its request and streams whatever the test feeds it.
const calls: { messages: { role: string; content: unknown }[]; extra?: Record<string, unknown> }[] = [];
let feed: (signal?: AbortSignal) => AsyncGenerator<StreamEvent>;
vi.mock('../providers/openai', async (orig) => ({
  ...(await orig<typeof import('../providers/openai')>()),
  streamChat: (_p: unknown, _m: string, messages: never, _params: unknown, signal?: AbortSignal, extra?: Record<string, unknown>) => {
    calls.push({ messages, extra });
    return feed(signal);
  },
}));

const { findModel, modelFor, undoDelete, deleteMessage, deleteFrom, deleteSwipe, editMessage, regenerate, init, stop, useStore, newChat, send, continueReply, deleteChat, selectChat, updateChat, SAVE_EVERY_MS, withAttachments, insertMessage, duplicateChat } = await import('./store');
const { repo } = await import('../db/db');

const words = (text: string): (() => AsyncGenerator<StreamEvent>) => async function* () {
  yield { type: 'content', text } as StreamEvent;
  yield { type: 'done', finishReason: 'stop' } as StreamEvent;
};
/** Streams until aborted, one chunk at a time, waiting for `release` between chunks. */
function slow() {
  let release!: () => void;
  let next = new Promise<void>((r) => (release = r));
  const gen = async function* (signal?: AbortSignal) {
    while (!signal?.aborted) {
      await next;
      next = new Promise<void>((r) => (release = r));
      if (signal?.aborted) break;
      yield { type: 'content', text: 'word ' } as StreamEvent;
    }
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  };
  return { gen, tick: () => release() };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  calls.length = 0;
  useStore.setState({
    ready: true,
    providers: [{ id: 'p', name: 'Test', baseUrl: 'http://localhost/v1', apiKey: 'k' } as never],
    models: [{ key: 'm', providerId: 'p', modelId: 'small-model' }],
    settings: { ...useStore.getState().settings, defaultModelKey: 'm', activeProviderId: 'p' },
    chats: [], messages: [], currentChatId: undefined, streamingId: undefined,
  });
  await newChat();
});

describe('Continue', () => {
  it('keeps the half reply last when Length and the Author\'s Note are on', async () => {
    await updateChat({ length: 'scene', writing: { ...useStore.getState().chats[0].writing, enabled: true, steering: 'Dark tone', steeringMode: 'inline', steeringDepth: 1 } });
    feed = words('Half a reply');
    await send('Write a scene.');
    feed = words(' and the rest.');
    const reply = useStore.getState().messages.at(-1)!;
    await continueReply(reply.id);
    const req = calls.at(-1)!;
    expect(req.messages.at(-1)).toEqual({ role: 'assistant', content: 'Half a reply' });
    expect(String(req.messages.at(-2)!.content)).toContain('Dark tone');
    expect(String(req.messages.at(-2)!.content)).toContain('[Length:');
    expect(req.extra).toMatchObject({ continue_final_message: true, add_generation_prompt: false });
    expect(useStore.getState().messages.at(-1)!.swipes[0].content).toBe('Half a reply and the rest.');
  });
});

describe('chat switching and deleting while a reply streams', () => {
  it('tapping the chat you are in does not stop the reply', async () => {
    const s = slow();
    feed = s.gen;
    const done = send('Hi');
    await flush();
    s.tick();
    await flush();
    expect(useStore.getState().streamingId).toBeTruthy();
    await selectChat(useStore.getState().currentChatId!);
    s.tick();
    await new Promise((r) => setTimeout(r, 20));
    expect(useStore.getState().streamingId).toBeTruthy();
    const { stop } = await import('./store');
    stop();
    s.tick();
    await done;
  });

  it('deleting the chat mid-reply leaves nothing behind', async () => {
    const s = slow();
    feed = s.gen;
    const chatId = useStore.getState().currentChatId!;
    const done = send('Hi');
    await flush();
    s.tick();
    // The reply must be under way before the delete, or there is nothing to stop.
    await vi.waitFor(() => expect(useStore.getState().streamingId).toBeTruthy());
    await deleteChat(chatId);
    s.tick();
    await done;
    await flush();
    expect(await repo.messages(chatId)).toEqual([]);
    expect(useStore.getState().streamingId).toBeUndefined();
  });
});

describe('saving while streaming', () => {
  it('writes the reply to storage before it finishes', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    try {
      const s = slow();
      feed = s.gen;
      const chatId = useStore.getState().currentChatId!;
      const done = send('Hi');
      await vi.waitFor(() => expect(useStore.getState().streamingId).toBeTruthy());
      for (let i = 0; i < 3; i++) {
        vi.advanceTimersByTime(SAVE_EVERY_MS / 2 + 10);
        s.tick();
        await new Promise((r) => setTimeout(r, 0));
      }
      await vi.waitFor(async () => {
        const saved = (await repo.messages(chatId)).find((m) => m.role === 'assistant');
        expect(saved?.swipes[0].content).toContain('word');
      });
      expect(useStore.getState().streamingId).toBeTruthy();
      const { stop } = await import('./store');
      stop();
      s.tick();
      await done;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('attachments', () => {
  const atts = [
    { id: 'a', kind: 'image' as const, name: 'map.jpg', mime: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,AAAA' },
    { id: 'b', kind: 'file' as const, name: 'notes.md', mime: 'text/markdown', text: 'Rell is the captain.' },
  ];
  it('sends images as parts to vision models and text files inline', () => {
    const c = withAttachments('Look', atts, true);
    expect(Array.isArray(c)).toBe(true);
    expect(c).toEqual([{ type: 'text', text: '[Attached file: notes.md]\nRell is the captain.\n[End of notes.md]\n\nLook' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }]);
  });
  it('tells other models an image was left out', () => {
    expect(withAttachments('', atts, false)).toContain('[Image attached earlier: map.jpg, not sent with this request]');
  });
});

describe('branch', () => {
  it('copies the story up to the chosen message into a new chat', async () => {
    const c = await newChat();
    await insertMessage('user', 'one');
    await insertMessage('assistant', 'two');
    await insertMessage('user', 'three');
    const second = useStore.getState().messages[1];
    await duplicateChat(c.id, second.id);
    const s = useStore.getState();
    expect(s.currentChatId).not.toBe(c.id);
    expect(s.chats.find((x) => x.id === s.currentChatId)?.title).toContain('(branch)');
    expect(s.messages.map((m) => m.swipes[0].content)).toEqual(['one', 'two']);
  });
  it('a summary part cut by the branch is dropped and its messages come back', async () => {
    const c = await newChat();
    for (const t of ['one', 'two', 'three']) await insertMessage('user', t);
    const [a, b, d] = useStore.getState().messages;
    for (const m of [a, b, d]) await repo.put('messages', { ...m, condensed: true });
    await updateChat({ summary: [{ id: 's1', messageIds: [a.id, b.id, d.id], text: 'sum', createdAt: 0 }] }, c.id);
    await duplicateChat(c.id, b.id);
    const s = useStore.getState();
    expect(s.chats.find((x) => x.id === s.currentChatId)?.summary).toEqual([]);
    expect(s.messages.some((m) => m.condensed)).toBe(false);
  });
});

describe('a story synced from another device', () => {
  const models = [
    { key: 'pHere::deepseek-chat', providerId: 'pHere', modelId: 'deepseek-chat' },
    { key: 'pHere::other', providerId: 'pHere', modelId: 'other' },
  ];
  it('uses the same model on this device when the saved key is from the other device', () => {
    expect(findModel('pThere::deepseek-chat', models)?.key).toBe('pHere::deepseek-chat');
    expect(findModel('pHere::other', models)?.key).toBe('pHere::other');
  });
  it('falls back to the default model when this device lacks it', () => {
    const s = { ...useStore.getState(), models, settings: { ...useStore.getState().settings, defaultModelKey: 'pHere::other' } };
    expect(modelFor({ modelKey: 'pThere::missing' } as never, s)?.key).toBe('pHere::other');
  });
});

describe('deleting', () => {
  it('Undo puts a deleted message, or a run of them, back in place', async () => {
    for (const t of ['One.', 'Two.', 'Three.']) await insertMessage('assistant', t);
    const ids = useStore.getState().messages.map((m) => m.id);
    await deleteMessage(ids[1]);
    expect(useStore.getState().lastDeleted?.label).toBe('Message deleted.');
    await undoDelete();
    expect(useStore.getState().messages.map((m) => m.swipes[0].content)).toEqual(['One.', 'Two.', 'Three.']);
    await deleteFrom(ids[1]);
    expect(useStore.getState().messages).toHaveLength(1);
    await undoDelete();
    expect(useStore.getState().messages.map((m) => m.id)).toEqual(ids);
    const { repo } = await import('../db/db');
    expect((await repo.messages(useStore.getState().currentChatId!)).length).toBe(3);
  });
});

describe('reloading and switching stories', () => {
  it('a reload after a sync or restore leaves a reply that is being written running, on the same story', async () => {
    const first = useStore.getState().currentChatId!;
    await insertMessage('user', 'Earlier story.');
    // A newer story, so the reloaded list would put it first.
    await newChat();
    await selectChat(first);
    const s = slow();
    feed = s.gen;
    const done = send('Hi');
    await vi.waitFor(() => expect(useStore.getState().streamingId).toBeTruthy());
    s.tick();
    await flush();
    const id = useStore.getState().streamingId!;
    await init(true);
    expect(useStore.getState().currentChatId).toBe(first);
    expect(useStore.getState().streamingId).toBe(id);
    // The copy on screen is the live one, not the older one in storage.
    expect(useStore.getState().messages.find((m) => m.id === id)?.swipes[0].content).toContain('word');
    s.tick();
    await vi.waitFor(() => expect(useStore.getState().messages.find((m) => m.id === id)?.swipes[0].content).toBe('word word '));
    stop();
    s.tick();
    await done;
    expect((await repo.messages(first)).at(-1)?.swipes[0].content).toBe('word word ');
  });

  it('the story picked last is the one shown, even when an earlier pick finishes loading later', async () => {
    const a = useStore.getState().currentChatId!;
    await insertMessage('user', 'In A.');
    const b = (await newChat()).id;
    await insertMessage('user', 'In B.');
    await newChat();
    // A's messages take longer to load than B's.
    const real = repo.messages;
    const spy = vi.spyOn(repo, 'messages').mockImplementation(async (id: string) => {
      if (id === a) await new Promise((r) => setTimeout(r, 30));
      return real(id);
    });
    try {
      const pa = selectChat(a);
      const pb = selectChat(b);
      await Promise.all([pa, pb]);
    } finally {
      spy.mockRestore();
    }
    expect(useStore.getState().currentChatId).toBe(b);
    expect(useStore.getState().messages.map((m) => m.swipes[0].content)).toEqual(['In B.']);
  });

  it('going back to the open story cancels a pick that is still loading', async () => {
    const a = useStore.getState().currentChatId!;
    const b = (await newChat()).id;
    await selectChat(a);
    const real = repo.messages;
    const spy = vi.spyOn(repo, 'messages').mockImplementation(async (id: string) => {
      await new Promise((r) => setTimeout(r, 30));
      return real(id);
    });
    try {
      const pb = selectChat(b);
      await selectChat(a);
      await pb;
    } finally {
      spy.mockRestore();
    }
    expect(useStore.getState().currentChatId).toBe(a);
  });

  it('starting a new story stops the reply being written into the old one', async () => {
    const s = slow();
    feed = s.gen;
    const done = send('Hi');
    await vi.waitFor(() => expect(useStore.getState().streamingId).toBeTruthy());
    await newChat();
    s.tick();
    await done;
    expect(useStore.getState().streamingId).toBeUndefined();
  });
});

describe('undoing a delete after more changes', () => {
  it('a deleted version goes back into the message as it is now, keeping a version made since', async () => {
    feed = words('First version.');
    await send('Write.');
    const id = useStore.getState().messages.at(-1)!.id;
    feed = words('Second version.');
    await regenerate(id);
    await vi.waitFor(() => expect(useStore.getState().streamingId).toBeUndefined());
    expect(useStore.getState().messages.at(-1)!.swipes.map((x) => x.content)).toEqual(['First version.', 'Second version.']);
    await deleteSwipe(id); // deletes "Second version."
    feed = words('Third version.');
    await regenerate(id);
    await vi.waitFor(() => expect(useStore.getState().streamingId).toBeUndefined());
    await editMessage(id, 'Third version, edited.');
    await undoDelete();
    const m = useStore.getState().messages.at(-1)!;
    expect(m.swipes.map((x) => x.content)).toEqual(['First version.', 'Second version.', 'Third version, edited.']);
    expect(m.activeSwipe).toBe(1);
    expect((await repo.get('messages', id))?.swipes).toHaveLength(3);
  });

  it('a new message ends the chance to undo, so old messages never land out of order', async () => {
    for (const t of ['One.', 'Two.']) await insertMessage('assistant', t);
    await deleteMessage(useStore.getState().messages[1].id);
    expect(useStore.getState().lastDeleted).toBeTruthy();
    await insertMessage('user', 'Three.');
    expect(useStore.getState().lastDeleted).toBeUndefined();
    await undoDelete();
    expect(useStore.getState().messages.map((m) => m.swipes[0].content)).toEqual(['One.', 'Three.']);
  });
});
