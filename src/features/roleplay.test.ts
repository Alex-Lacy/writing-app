import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamEvent } from '../providers/openai';

const calls: string[] = [];
let answers: string[] = [];
let finish = 'stop';
vi.mock('../providers/openai', async (orig) => ({
  ...(await orig<typeof import('../providers/openai')>()),
  streamChat: async function* (_p: unknown, _m: string, messages: unknown) {
    calls.push(JSON.stringify(messages));
    yield { type: 'content', text: answers.shift() ?? 'Nothing more.' } as StreamEvent;
    yield { type: 'done', finishReason: finish } as StreamEvent;
  },
}));

const { swipe, deleteFrom, duplicateChat, editMessage, newChat, send, useStore, updateChat, regenerate, continueReply } = await import('../store/store');
const { updateRoleplay, playEnding, readGame, applyGame, applyStarter, editStatus } = await import('./roleplay');
const { endingsReady, statValues } = await import('../context/roleplay');
const { fillPlayer } = await import('../context/roleplayParts');
const { toSuggestions } = await import('./updates');
const { helpersFor } = await import('./helper');
const { setupText } = await import('./storyText');
const { accept, addSuggestions, undo } = await import('../store/suggestions');
const { repo } = await import('../db/db');

const BLOCKS = '\n\n```INFO\n[⌛9][🟢][ Hall ]\n—\n[Stats]: HP 70/100\n```\n```CHOICES\n1. I bow.\n2. I run.\n```';
const last = () => useStore.getState().messages.at(-1)!;
const settle = () => new Promise((r) => setTimeout(r, 60));

beforeEach(async () => {
  calls.length = 0;
  answers = [];
  finish = 'stop';
  useStore.setState({
    ready: true,
    providers: [{ id: 'p', name: 'Test', baseUrl: 'http://localhost/v1', apiKey: 'k', contextLimit: 32000 } as never],
    models: [{ key: 'm', providerId: 'p', modelId: 'small-model' }],
    settings: { ...useStore.getState().settings, defaultModelKey: 'm', activeProviderId: 'p' },
    chats: [], messages: [], currentChatId: undefined, streamingId: undefined,
  });
  await newChat();
  await updateChat({ autoSummary: false, updatesEvery: 0 });
  await updateRoleplay({ stats: [{ id: 'hp', name: 'HP', min: 0, max: 100, start: 100 }], endings: [{ id: 'e', name: 'The End' }] });
});

describe('a roleplay reply', () => {
  it('keeps the story apart from its blocks, in storage too, and sends them back next turn', async () => {
    answers = [`The hall falls silent.${BLOCKS}`, `She nods.${BLOCKS}`];
    await send('');
    expect(last().swipes[0]).toMatchObject({ content: 'The hall falls silent.', choices: ['I bow.', 'I run.'] });
    expect(last().swipes[0].status).toContain('[⌛1]'); // the app's count, not the model's
    expect((await repo.messages(last().chatId)).at(-1)!.swipes[0].choices).toEqual(['I bow.', 'I run.']);
    await send('I bow.');
    expect(calls[1]).toContain('HP 70/100');
    expect(calls[1]).toContain('Roleplay, turn 2.');
    expect(last().swipes[0].status).toContain('[⌛2]');
    expect(calls.length).toBe(2); // nothing missing: no side job
  });
  it('has the blocks written when the model forgot them', async () => {
    answers = ['Only story.', BLOCKS];
    await send('');
    await settle();
    expect(last().swipes[0]).toMatchObject({ content: 'Only story.', choices: ['I bow.', 'I run.'] });
    expect(last().swipes[0].status).toContain('[⌛1]');
  });
  it('has a status written again when its first line was only copied', async () => {
    answers = ['Story.\n\n```INFO\n[⌛1][🟡][ era and date ｜ weekday ｜ time ｜ place ｜ weather emoji ]\n[Stats]: HP 70/100\n```\n```CHOICES\n1. I bow.\n```', BLOCKS];
    await send('');
    await settle();
    expect(calls).toHaveLength(2);
    expect(last().swipes[0].status).toContain('[ Hall ]');
    expect(last().swipes[0].choices).toEqual(['I bow.']);
  });
  it('goes on mid-block after stopping at the length limit', async () => {
    finish = 'length';
    answers = ['The hall.\n\n```INFO\n[⌛1][🟢][ Hall ]\n[Stats]: HP'];
    await send('');
    expect(last().swipes[0].status).toBeUndefined();
    finish = 'stop';
    answers = [' 55/100\n```\n```CHOICES\n1. I sit.\n```'];
    await continueReply(last().id);
    expect(last().swipes[0]).toMatchObject({ content: 'The hall.', choices: ['I sit.'] });
    expect(last().swipes[0].status).toContain('HP 55/100');
  });
  it('leaves other stories exactly as they were', async () => {
    await updateRoleplay({ on: false });
    answers = [`Text.${BLOCKS}`];
    await send('Hi');
    expect(last().swipes[0].content).toContain('```INFO');
    expect(calls[0]).not.toContain('role-playing game');
  });
});

it('plays an ending, and another version of it is still the ending', async () => {
  answers = [`Start.${BLOCKS}`, 'And so it ends.', 'It ends otherwise.'];
  await send('');
  await playEnding('e');
  expect(last().swipes[0]).toMatchObject({ content: 'And so it ends.', ending: 'e' });
  await regenerate(last().id);
  await settle();
  expect(last().swipes[1]).toMatchObject({ content: 'It ends otherwise.', ending: 'e' });
  expect(calls[2]).toContain('The game ends here');
  expect(calls.length).toBe(3);
});

it('goes on from a status corrected by hand', async () => {
  answers = [`Start.${BLOCKS}`, `Next.${BLOCKS}`];
  await send('');
  await editStatus(last().id, '[Stats]: HP 12/100');
  await send('I rest.');
  expect(calls[1]).toContain('Stats before this turn: HP 12/100');
});

describe('setting up', () => {
  it('reads a made game, dropping what is malformed, and points endings at its stats', async () => {
    const g = readGame({ title: 'Dawn', background: 'A world.', stats: [{ name: 'Luck', min: 0, max: 10, start: 99 }, { nope: 1 }], endings: [{ name: 'Win', rarity: 'UR', stats: [{ stat: 'luck', op: '>=', value: '8' }, { stat: 'gone', op: '<', value: 1 }] }, 'x'] })!;
    const chat = useStore.getState().chats[0];
    const before = await applyGame(chat.id, g);
    const now = useStore.getState().chats[0];
    expect(now.title).toBe('Dawn');
    expect(now.writing.background).toBe('A world.');
    expect(now.roleplay!.stats).toMatchObject([{ name: 'Luck', start: 10 }]);
    expect(now.roleplay!.endings).toMatchObject([{ name: 'Win', rarity: 'R', stats: [{ statId: now.roleplay!.stats[0].id, op: '>=', value: 8 }] }]);
    await updateChat(before!);
    expect(useStore.getState().chats[0].roleplay!.stats[0].id).toBe('hp');
    expect(readGame({})).toBeUndefined();
  });
  it('applies a starter with every stat limit resolved', async () => {
    const id = useStore.getState().chats[0].id;
    await applyStarter(id, 'academy');
    const rp = useStore.getState().chats[0].roleplay!;
    expect(rp.endings.find((e) => e.name === 'Champion of Caer Lunaris')!.stats!.every((c) => rp.stats.some((s) => s.id === c.statId))).toBe(true);
  });
  it('never overwrites what the player wrote about their character', () => {
    expect(fillPlayer({ id: '1', name: 'Chad Magnum' }, { name: 'Bob', age: 43, extra: 'x' })).toEqual({ id: '1', name: 'Chad Magnum', age: '43' });
  });
});

describe('Helpers in a game', () => {
  const chat = () => useStore.getState().chats[0];
  const card = (id: string) => useStore.getState().suggestions.find((s) => s.id === id)!;
  it('suggest stats and endings as cards that can be accepted and undone', async () => {
    const cards = await addSuggestions(chat().id, toSuggestions(chat(), [
      { type: 'endings', endings: [{ name: 'Rich', stats: [{ stat: 'Gold', op: '>=', value: 90 }] }, { name: 'Hidden Truth', when: 'the king confesses', secret: true }] },
      { type: 'stats', stats: [{ name: 'hp', max: 50 }, { name: 'Gold', start: 5 }] },
      { type: 'player', player: { role: 'late transfer' } },
      { type: 'opening', text: 'A bell rings.' },
    ], 'helper'));
    expect(cards.length).toBe(4);
    expect(cards[0].after).toContain('???');
    expect(cards[0].after).not.toContain('king'); // the card must not give a secret ending away
    for (const c of cards) await accept(c.id);
    const rp = chat().roleplay!;
    expect(rp.stats).toMatchObject([{ id: 'hp', max: 50 }, { name: 'Gold', start: 5 }]);
    expect(rp.endings[0].stats).toEqual([{ statId: rp.stats[1].id, op: '>=', value: 90 }]);
    expect(rp).toMatchObject({ opening: 'A bell rings.', player: { role: 'late transfer' } });
    for (const c of cards) await undo(c.id);
    expect(chat().roleplay).toMatchObject({ stats: [{ id: 'hp', max: 100 }], endings: [{ id: 'e' }] });
    expect(chat().roleplay!.opening).toBeUndefined();
  });
  it('don\'t overwrite what was changed by hand since', async () => {
    const [c] = await addSuggestions(chat().id, toSuggestions(chat(), [{ type: 'player', player: { name: 'Bob' } }], 'helper'));
    await updateRoleplay({ player: { ...chat().roleplay!.player, name: 'Chad' } });
    await accept(c.id);
    expect(card(c.id).failed).toContain('your character was changed');
    expect(chat().roleplay!.player.name).toBe('Chad');
  });
  it('are offered first in a game and not elsewhere, and see the game', () => {
    expect(helpersFor(true).slice(0, 2).map((h) => h.id)).toEqual(['helper-gm', 'helper-character']);
    expect(helpersFor(false).some((h) => h.roleplay)).toBe(false);
    expect(setupText(chat())).toContain('The End');
  });
});

describe('the state of the game follows the messages', () => {
  const blocks = (hp: number) => `\n\n\`\`\`INFO\n[⌛9][🟢][ Hall ]\n[Stats]: HP ${hp}/100\n\`\`\`\n\`\`\`CHOICES\n1. I go on.\n\`\`\``;
  const hp = () => statValues(useStore.getState().chats.find((c) => c.id === useStore.getState().currentChatId)!.roleplay!, useStore.getState().messages).hp;
  const turnOf = () => last().swipes[last().activeSwipe].status!.match(/⌛(\d+)/)![1];
  it('through retry, swipe, edit, branch and delete', async () => {
    answers = [90, 60, 75, 50].map((n) => `HP ${n}.${blocks(n)}`);
    await send('');
    await send('I fight.');
    expect([hp(), turnOf()]).toEqual([60, '2']);
    await regenerate(last().id);
    expect([hp(), turnOf()]).toEqual([75, '2']);
    expect(calls[2]).toContain('Stats before this turn: HP 90/100'); // not what the retried version made of it
    await swipe(last().id, -1);
    expect(hp()).toBe(60);
    await editMessage(last().id, 'Reworded.');
    expect(hp()).toBe(60);
    const [first] = useStore.getState().messages;
    await duplicateChat(first.chatId, first.id);
    expect([hp(), turnOf()]).toEqual([90, '1']);
    await send('I hide.');
    expect(calls[3]).toContain('Roleplay, turn 2.');
    expect(hp()).toBe(50);
    await deleteFrom(useStore.getState().messages[1].id);
    expect(hp()).toBe(90);
  });
});

it('looks for endings the story has reached every third turn, and offers them', async () => {
  await updateRoleplay({ endings: [{ id: 'e', name: 'The Locked Room', when: 'the room is opened' }, { id: 'f', name: 'War', when: 'the war is won' }] });
  answers = [`One.${BLOCKS}`, `Two.${BLOCKS}`, `The door opens.${BLOCKS}`, '{"happened":[1]}'];
  for (const move of ['', 'I look.', 'I open the room.']) await send(move);
  await settle();
  expect(calls).toHaveLength(4);
  expect(calls[3]).toContain('1. the room is opened');
  expect(last().swipes[0].status).toContain('[Ending]: The Locked Room');
  expect(endingsReady(useStore.getState().chats[0].roleplay, useStore.getState().messages).map((e) => e.id)).toEqual(['e']);
});
