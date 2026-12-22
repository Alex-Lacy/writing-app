import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUT_SHORT, friendlyError, joinTurns, streamChat, type StreamEvent, type WireMessage } from './openai';

describe('strict-turn models', () => {
  it('joins back-to-back messages from the same side, never the system prompt', () => {
    const ms: WireMessage[] = [
      { role: 'system', content: 'S' },
      { role: 'system', content: 'S2' },
      { role: 'assistant', content: 'One.' },
      { role: 'assistant', content: 'Two.' },
      { role: 'user', content: 'Go on.' },
      { role: 'assistant', content: 'Three.' },
    ];
    expect(joinTurns(ms).map((m) => [m.role, m.content])).toEqual([['system', 'S'], ['system', 'S2'], ['assistant', 'One.\n\nTwo.'], ['user', 'Go on.'], ['assistant', 'Three.']]);
  });
  it('points to the setting when the provider asks for alternating turns', () => {
    const e = Object.assign(new Error('Conversation roles must alternate user/assistant/user/assistant'), { status: 400 });
    expect(friendlyError(e)).toMatch(/Join back-to-back messages/);
  });
});

const provider = { id: 'p', name: 'Test', baseUrl: 'http://localhost/v1', apiKey: 'k', contextLimit: 32768 };

/** A fake server answering with these stream lines, then closing the connection. */
function serve(lines: string[], init: ResponseInit = { status: 200, headers: { 'content-type': 'text/event-stream' } }) {
  vi.stubGlobal('fetch', async () => new Response(lines.join(''), init));
}
async function read(expectThinking = false): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const ev of streamChat(provider, 'm', [{ role: 'user', content: 'Hi' }], { maxTokens: 100 }, undefined, undefined, expectThinking)) out.push(ev);
  return out;
}
const chunk = (delta: object, finish?: string) => `data: ${JSON.stringify({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`;

afterEach(() => vi.unstubAllGlobals());

describe('streamChat', () => {
  it('reads a reply the server finished', async () => {
    serve([chunk({ content: 'Rain ' }), chunk({ content: 'fell.' }), chunk({}, 'stop'), 'data: [DONE]\n\n']);
    const evs = await read();
    expect(evs.filter((e) => e.type === 'content').map((e) => (e as { text: string }).text).join('')).toBe('Rain fell.');
    expect(evs.at(-1)).toMatchObject({ type: 'done', finishReason: 'stop' });
  });

  it('says so when the connection closes before the server finished the reply', async () => {
    serve([chunk({ content: 'Rain fell on the' })]);
    expect((await read()).at(-1)).toMatchObject({ type: 'done', finishReason: CUT_SHORT });
    // Nothing at all before it closed counts the same way.
    serve([]);
    expect((await read()).at(-1)).toMatchObject({ type: 'done', finishReason: CUT_SHORT });
  });

  it('takes a closing [DONE] with no finish reason as finished', async () => {
    serve([chunk({ content: 'Rain fell.' }), 'data: [DONE]\n\n']);
    expect((await read()).at(-1)).toEqual({ type: 'done', finishReason: undefined, usage: undefined });
  });

  it('marks thinking that is only assumed, and says afterwards whether the model did think', async () => {
    serve([chunk({ content: 'Rain fell.' }), chunk({ content: ' Mara ran.' }, 'stop')]);
    const direct = await read(true);
    expect(direct.filter((e) => e.type === 'reasoning').every((e) => (e as { guess?: boolean }).guess)).toBe(true);
    expect(direct).toContainEqual({ type: 'moved', to: 'content', text: 'Rain fell. Mara ran.' });
    expect(direct.at(-1)).toMatchObject({ finishReason: 'stop', thought: false });

    serve([chunk({ content: 'She should run.' }), chunk({ content: '</think>Rain fell.' }, 'stop')]);
    expect((await read(true)).at(-1)).toMatchObject({ thought: true });
    serve([chunk({ reasoning_content: 'She should run.' }), chunk({ content: 'Rain fell.' }, 'stop')]);
    const own = await read(true);
    expect(own[0]).toEqual({ type: 'reasoning', text: 'She should run.' });
    expect(own.at(-1)).toMatchObject({ thought: true });
    // Cut off partway: it can't be told.
    serve([chunk({ content: 'Rain fell on' }, 'length')]);
    expect((await read(true)).at(-1)).not.toHaveProperty('thought');
  });

  it('reads an error given as plain text or as an object', async () => {
    serve([JSON.stringify({ error: 'Model is loading' })], { status: 503, headers: { 'content-type': 'application/json' } });
    await expect(read()).rejects.toMatchObject({ message: 'Model is loading', status: 503 });
    serve([JSON.stringify({ error: { message: 'Bad key' } })], { status: 401, headers: { 'content-type': 'application/json' } });
    await expect(read()).rejects.toMatchObject({ message: 'Bad key', status: 401 });
  });
});
