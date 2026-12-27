import { describe, expect, it } from 'vitest';
import type { Message, Roleplay, Swipe } from '../types';
import { attachBlocks, blocksAsk, endingsReady, hideOpenFence, layoutFor, newRoleplay, roleplayBlocks, splitReply, statIn, statusSections, statValues, turnAfter, viewReply, withTurn } from './roleplay';

const INFO = `[⌛2][🟢][ Origin Era March 2, 1247 ｜ Mon ｜ 11:14 AM ｜ Training Grounds ｜ ☀️ ]
—
[Chad Magnum]: Male ｜ 43 ｜ undecided ｜ 1st-yr freshman
—
[Stats]: ❤️ HP 80/100 ｜ Fame: 10 → 15/100
—
[Relations]:
▸Elena · Y1 homeroom · 〈assigned student · disapproval · 😒〉
—
[Goals]: Survive Elena's scrutiny; settle into dorms.`;

const hp = { id: 'hp', name: 'HP', min: 0, max: 100, start: 100 };
const fame = { id: 'fame', name: 'Fame', min: 0, max: 100, start: 10 };
const rp = (p: Partial<Roleplay> = {}): Roleplay => ({ ...newRoleplay(), stats: [hp, fame], ...p });
let n = 0;
const msg = (role: Message['role'], sw: Partial<Swipe>): Message => ({ id: `m${++n}`, chatId: 'c', order: n, role, activeSwipe: 0, swipes: [{ content: 'Text.', createdAt: 0, ...sw }] });

describe('splitReply', () => {
  it('takes both fenced blocks off the end', () => {
    const r = splitReply(`Elena sighs.\n\n"Again."\n\n\`\`\`INFO\n${INFO}\n\`\`\`\n\n\`\`\`CHOICES\n1. "Yes, ma'am."\n2. I look for the exit.\n3) **I draw the sword.**\n\`\`\``);
    expect(r).toEqual({ found: true, prose: 'Elena sighs.\n\n"Again."', status: INFO, choices: ['"Yes, ma\'am."', 'I look for the exit.', 'I draw the sword.'] });
  });
  it('copes with missing fences, both blocks in one fence, and an unclosed end', () => {
    for (const t of [`Story.\n\nINFO\n${INFO}\n\n**CHOICES**\n- One\n- Two`, `Story.\n\`\`\`INFO\n${INFO}\nCHOICES\n1. One\n2. Two\n\`\`\``, `Story.\n\n\`\`\`info\n${INFO}\n\`\`\`\n\`\`\`choices\n1. One\n2. Two`, `Story.\n\n${INFO}\n\n[CHOICES]\n1. One\n2. Two`, `Story.\n\n\`\`\`\n${INFO}\n\`\`\`\n\`\`\`CHOICES\n1. One\n2. Two\n\`\`\``]) {
      expect(splitReply(t)).toEqual({ found: true, prose: 'Story.', status: INFO, choices: ['One', 'Two'] });
    }
  });
  it('keeps story written after a status at the top, and leaves ordinary text alone', () => {
    expect(splitReply(`\`\`\`INFO\n${INFO}\n\`\`\`\nThe gate opens.`)).toMatchObject({ prose: 'The gate opens.', status: INFO });
    const plain = 'She had choices.\n\nThe status of the info was unclear.\n\n```\ncode\n```';
    expect(splitReply(plain)).toEqual({ found: false, prose: plain });
  });
  it('holds back a fence that is still being written', () => {
    expect(hideOpenFence('Story.\n\n```IN')).toBe('Story.\n\n');
    expect(hideOpenFence('Story.\n\n``')).toBe('Story.\n\n');
    expect(hideOpenFence('Story.')).toBe('Story.');
  });
  it('drops braces a model left around what it filled in', () => expect(splitReply('```INFO\n[Bag]: {rope} ｜ {torch}\n```').status).toBe('[Bag]: rope ｜ torch'));
  it('corrects the turn number', () => expect(withTurn(INFO, 7)).toContain('[⌛7]['));
});

describe('stats', () => {
  it('reads values in the shapes models write', () => {
    expect(statIn(INFO, hp)).toBe(80);
    expect(statIn(INFO, fame)).toBe(15);
    expect(statIn('[Stats]: HP: 999/100', hp)).toBe(100);
    expect(statIn('[HPX]: 4', hp)).toBeUndefined();
  });
  it('carries on from the newest status that has the stat, else the start', () => {
    const msgs = [msg('assistant', { status: '[Stats]: HP 60/100 ｜ Fame 20/100' }), msg('user', {}), msg('assistant', { status: '[Stats]: HP 40/100' })];
    expect(statValues(rp(), msgs)).toEqual({ hp: 40, fame: 20 });
    expect(statValues(rp(), [])).toEqual({ hp: 100, fame: 10 });
  });
});

describe('endings', () => {
  const win = { id: 'win', name: 'Hero of Aurelith', when: 'the dragon falls', turn: 2, stats: [{ statId: 'hp', op: '>=' as const, value: 50 }] };
  const play = (status: string) => [msg('assistant', {}), msg('user', {}), msg('assistant', { status })];
  it('needs every condition: turn, stat and the mark in the status', () => {
    const r = rp({ endings: [win] });
    const good = '[Stats]: HP 70/100\n[Ending]: Hero of Aurelith';
    expect(endingsReady(r, play(good)).map((e) => e.id)).toEqual(['win']);
    expect(endingsReady(r, play('[Stats]: HP 70/100'))).toEqual([]);
    expect(endingsReady(r, play(good.replace('70', '30')))).toEqual([]);
    expect(endingsReady(r, play(good).slice(2))).toEqual([]);
    expect(endingsReady({ ...r, passed: ['win'] }, play(good))).toEqual([]);
  });
  it('is not offered again once played, and one with no condition never comes up by itself', () => {
    const r = rp({ endings: [{ id: 'low', name: 'Down', stats: [{ statId: 'hp', op: '<=' as const, value: 0 }] }, { id: 'free', name: 'Free' }] });
    const down = play('[Stats]: HP 0/100');
    expect(endingsReady(r, down).map((e) => e.id)).toEqual(['low']);
    expect(endingsReady(r, [msg('assistant', { ending: 'low' }), ...down])).toEqual([]);
  });
});

describe('what the model is told', () => {
  it('fills in the layout: turn, stats and name, without a stats line when there are none', () => {
    const r = rp({ player: { id: 'p', name: 'Chad' } });
    expect(layoutFor(r, 4)).toMatch(/^\[⌛4\][\s\S]*\[Chad\]:[\s\S]*\[Stats\]: HP \{value now\}\/100 ｜ Fame \{value now\}\/100/);
    expect(layoutFor({ ...r, stats: [] }, 4)).not.toMatch(/stats|—\n—/i);
    expect(layoutFor({ ...r, layout: '[Mood]: {mood}' }, 1)).toContain('[Stats]: HP');
  });
  it('says nothing when it is off, and drops the blocks for an ending', () => {
    expect(roleplayBlocks(undefined, [])).toEqual([]);
    expect(roleplayBlocks({ ...rp(), on: false }, [])).toEqual([]);
    const r = rp({ endings: [{ id: 'e', name: 'The End', epilogue: 'Snow falls.' }] });
    const tail = roleplayBlocks(r, [], { ending: 'e' }).at(-1)!.text;
    expect(tail).toContain('Snow falls.');
    expect(tail).not.toContain('```');
  });
  it('opens on turn 1 and steers towards the chosen ending', () => {
    const r = rp({ opening: 'A hay cart.', endings: [{ id: 'e', name: 'The Inn' }], aim: 'e', pull: 'strong' });
    const [top, tail] = roleplayBlocks(r, []);
    expect(tail.text).toContain('A hay cart.');
    expect(top.text).toContain('Steer the game towards "The Inn". Bring it closer');
    expect(roleplayBlocks(r, [msg('assistant', {})]).at(-1)!.text).not.toContain('A hay cart.');
  });
  it('asks for as many actions as set', () => expect(blocksAsk(rp({ choices: 2 }), 1)).toMatch(/1\. .*\n2\. .*\n```/));
  it('sends the newest two replies back with their blocks, but never on one being continued', () => {
    const msgs = [1, 2, 3].map((i) => msg('assistant', { status: `S${i}`, choices: ['Go'] }));
    expect([...attachBlocks(rp(), msgs).keys()]).toEqual([msgs[1].id, msgs[2].id]);
    expect([...attachBlocks(rp(), msgs, true).keys()]).toEqual([msgs[0].id, msgs[1].id]);
  });
});

it('splits the status into sections with labels', () => {
  const s = statusSections(INFO);
  expect(s.length).toBe(5);
  expect(s[1][0]).toEqual({ label: 'Chad Magnum', text: 'Male ｜ 43 ｜ undecided ｜ 1st-yr freshman' });
  expect(s[3][1].text).toMatch(/^▸Elena/);
});
it('counts turns from the replies, not endings', () => {
  expect(turnAfter([msg('assistant', {}), msg('user', {}), msg('assistant', { ending: 'x' })])).toBe(2);
  expect(viewReply({ content: 'Hi', status: 'S' })).toEqual({ prose: 'Hi', status: 'S', choices: undefined });
});
it('drops a stray fence between the story and the blocks', () => {
  expect(splitReply('She nods.\n\n```\n\n```INFO\n[⌛2]\n```').prose).toBe('She nods.');
  expect(splitReply('```\na sign\n```\nShe nods.\n```INFO\n[⌛2]\n```').prose).toBe('```\na sign\n```\nShe nods.');
});
it('fills the item label in itself', () => {
  expect(layoutFor(rp({ player: { id: 'p', name: 'Chad', gear: 'Holy sword (crownslayer): anti-structure burst' } }), 1)).toContain('[Holy sword]: ');
  expect(layoutFor(rp(), 1)).toContain('[Best item or skill]: ');
});
it('keeps a turn limit out of what the story model has to judge', async () => {
  const { readEndings } = await import('./roleplayParts');
  expect(readEndings([{ name: 'Quiet', when: 'turn 40 or later', turn: 40 }], [])[0]).toMatchObject({ turn: 40, when: undefined });
  expect(readEndings([{ name: 'Truth', when: 'the bell rings on turn 40', turn: 40 }], [])[0].when).toBe('the bell rings on turn 40');
});
