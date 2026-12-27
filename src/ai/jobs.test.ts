import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '../providers/openai';

// A fake server: each call is counted, and answers whatever the test set up.
let calls = 0;
let answer: (signal?: AbortSignal) => AsyncGenerator<StreamEvent>;
vi.mock('../providers/openai', async (orig) => ({
  ...(await orig<typeof import('../providers/openai')>()),
  streamChat: (_p: unknown, _m: string, _messages: never, _params: unknown, signal?: AbortSignal) => {
    calls++;
    return answer(signal);
  },
}));

const { afterReply, PLAY_PAUSE_MS, jobRunning, makeRoomForStory, parseJson, runJob, stopJob, storyStarted } = await import('./jobs');
const { useStore } = await import('../store/store');

const says = (text: string) => async function* (): AsyncGenerator<StreamEvent> {
  yield { type: 'content', text };
  yield { type: 'done', finishReason: 'stop' };
};
const busy = async function* (): AsyncGenerator<StreamEvent> {
  yield* [];
  throw Object.assign(new Error('Too many requests'), { status: 429 });
};
/** Never answers until it is stopped. */
const hangs = async function* (signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  yield* [];
  await new Promise<void>((_, rej) => signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
};

beforeEach(() => {
  calls = 0;
  useStore.setState({
    providers: [{ id: 'p', name: 'Test', baseUrl: 'http://localhost/v1', apiKey: 'k', contextLimit: 32768 }],
    models: [{ key: 'p::m', providerId: 'p', modelId: 'm' }],
    settings: { ...useStore.getState().settings, defaultModelKey: 'p::m', activeProviderId: 'p' },
    jobs: [], streamingId: undefined,
  });
});
const job = (label: string) => runJob({ job: 'updates', label, messages: [{ role: 'user', content: 'Hi' }] });
const listed = () => useStore.getState().jobs.map((j) => j.label);

describe('parseJson', () => {
  it('reads plain and fenced JSON', () => {
    expect(parseJson('{"a":1}')).toEqual({ a: 1 });
    expect(parseJson('Here you go:\n```json\n{"fixes":[{"n":1}]}\n```\nDone.')).toEqual({ fixes: [{ n: 1 }] });
    expect(parseJson('["one","two"]')).toEqual(['one', 'two']);
    expect(parseJson('no json here')).toBeUndefined();
  });
  it('gets past words around the JSON that have brackets of their own', () => {
    expect(parseJson('See note [1] below.\n{"suggestions":[{"type":"title","text":"Docks"}]}')).toEqual({ suggestions: [{ type: 'title', text: 'Docks' }] });
    expect(parseJson('{"reached":true,"reason":"done"}\n(That covers beat {3}.)')).toEqual({ reached: true, reason: 'done' });
    expect(parseJson('{"edits":[{"quote":"She said \\"wait}\\" and left."}]} trailing ]')).toEqual({ edits: [{ quote: 'She said "wait}" and left.' }] });
  });
});

describe('stopping a side job', () => {
  it('a job stopped while it waits to try a busy provider again sends nothing more', async () => {
    vi.useFakeTimers();
    try {
      answer = busy;
      const p = job('Checking notes');
      const failed = expect(p).rejects.toMatchObject({ name: 'AbortError' });
      await vi.waitFor(() => expect(calls).toBe(1));
      const id = useStore.getState().jobs[0].id;
      answer = says('late');
      stopJob(id);
      await vi.advanceTimersByTimeAsync(60_000);
      await failed;
      expect(calls).toBe(1);
      expect(listed()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a job stopped while it waits behind another ends at once, and the one ahead carries on', async () => {
    answer = hangs;
    const first = job('First');
    first.catch(() => undefined);
    await vi.waitFor(() => expect(calls).toBe(1));
    const second = job('Second');
    expect(listed()).toEqual(['First', 'Second']);
    stopJob(useStore.getState().jobs[1].id);
    await expect(second).rejects.toMatchObject({ name: 'AbortError' });
    expect(listed()).toEqual(['First']);
    expect(calls).toBe(1);
    // The next job still runs in its turn.
    stopJob(useStore.getState().jobs[0].id);
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    answer = says('{"ok":true}');
    expect((await job('Third')).text).toBe('{"ok":true}');
    expect(listed()).toEqual([]);
  });
});

describe('paying per token', () => {
  const setup = (billing: 'flat' | 'payg') => useStore.setState({
    providers: [{ id: 'p', name: 'Featherless', baseUrl: 'https://api.featherless.ai/v1', apiKey: 'k', contextLimit: 32768, billing }],
    streamingId: 'reply being written',
    settings: { ...useStore.getState().settings, spend: undefined },
  });
  const run = (kind: 'updates' | 'helper' | 'summary' | 'rewrite', label: string = kind) => {
    const p = runJob({ job: kind, label, messages: [{ role: 'user', content: 'Hi' }] });
    p.catch(() => undefined);
    return p;
  };
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const stopAll = async (ps: Promise<unknown>[]) => {
    useStore.setState({ streamingId: undefined });
    for (const j of useStore.getState().jobs) stopJob(j.id);
    await Promise.allSettled(ps);
  };

  it('runs different jobs alongside the story, one of each kind at a time, and rewrites still wait', async () => {
    setup('payg');
    answer = hangs;
    const ps = [run('updates'), run('helper'), run('updates', 'second'), run('rewrite')];
    await settle();
    expect(calls).toBe(2);
    // The story doesn't wait for them, or stop them.
    await makeRoomForStory();
    storyStarted();
    expect(jobRunning()).toBeUndefined();
    expect(listed()).toHaveLength(4);
    await stopAll(ps);
  });

  it('keeps everything waiting for the story on the flat plan', async () => {
    setup('flat');
    answer = hangs;
    const ps = [run('updates'), run('helper')];
    await settle();
    expect(calls).toBe(0);
    await stopAll(ps);
  });

  it('adds what a job cost to the running total', async () => {
    setup('payg');
    answer = async function* () {
      yield { type: 'content', text: 'ok' };
      yield { type: 'done', finishReason: 'stop', usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.25 } };
    };
    await run('summary');
    expect(useStore.getState().settings.spend).toMatchObject({ jobs: 0.25, replies: 0 });
  });

  it('says at once when the credits have run out, without trying again', async () => {
    setup('payg');
    answer = async function* () {
      yield* [];
      throw Object.assign(new Error('Insufficient credits'), { status: 429 });
    };
    await expect(run('helper')).rejects.toThrow(/out of Featherless credits/);
    expect(calls).toBe(1);
  });
});

it('work a reply cut short sits out the next few replies, in that story only', async () => {
  let ran = 0;
  const cut = async () => { ran++; throw Object.assign(new Error('aborted'), { name: 'AbortError' }); };
  const fine = async () => { ran++; };
  await expect(afterReply('updates', 'a', cut)).rejects.toThrow('aborted');
  await afterReply('updates', 'b', fine);
  await afterReply('summary', 'a', fine);
  expect(ran).toBe(3);
  for (let i = 0; i < 3; i++) await afterReply('updates', 'a', fine);
  expect(ran).toBe(3);
  await afterReply('updates', 'a', fine);
  expect(ran).toBe(4);
});

it('in a game, waits until play pauses, and finishes regardless after eight replies', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  useStore.setState({ chats: [{ id: 'g', roleplay: { on: true } } as never] });
  try {
    const runs: boolean[] = [];
    const work = async (mustFinish: boolean) => { runs.push(mustFinish); };
    await afterReply('updates', 'g', work);
    await vi.advanceTimersByTimeAsync(PLAY_PAUSE_MS - 1000);
    await afterReply('updates', 'g', work); // played on: the wait starts again
    await vi.advanceTimersByTimeAsync(PLAY_PAUSE_MS - 1000);
    expect(runs).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(runs).toEqual([false]);
    for (let i = 0; i < 8; i++) await afterReply('updates', 'g', work);
    expect(runs).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(PLAY_PAUSE_MS * 2);
    expect(runs).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    useStore.setState({ chats: [] });
  }
});
