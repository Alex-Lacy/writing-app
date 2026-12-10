import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { budget } from '../ai/budget';
import { DEFAULT_WRITING, type Chat } from '../types';

const { useStore } = await import('../store/store');
const { findInRange, issueCards, parseIssues, placeChunk, proofCodexScore, proofHead, proofSections, stylesOn } = await import('./proofread');

const words = (n: number, w = 'w') => Array.from({ length: n }, (_, i) => `${w}${i}.`).join(' ');
const chat = { id: 'c', num: 1, title: 'T', systemPrompt: 'Be good.', writing: { ...DEFAULT_WRITING, background: 'A port city.' }, codexId: 'b', styleIds: ['s1'] } as unknown as Chat;
// Many entries, a big high-priority one first: the old 10%-of-story-window budget dropped Mara's.
const filler = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, name: `Thing${i}`, keys: [`thing${i}`], text: words(120), enabled: true, priority: 5 }));
const mara = { id: 'mara', name: 'Mara Voss', keys: [], text: 'A detective. Her hair is jet black, cut short; grey eyes.', enabled: true };
useStore.setState({
  chats: [chat],
  codex: [{ id: 'b', name: 'T (story)', chatId: 'c', entries: [...filler, mara], createdAt: 0, updatedAt: 0 }],
  settings: { ...useStore.getState().settings, styles: [{ id: 's1', name: 'Present tense', text: 'Write in present tense, close third person.' }, { id: 's2', name: 'Off one', text: 'Unused.' }] },
} as never);

describe('Proofread', () => {
  it('reads full, fenced, bare-list and cut-off replies', () => {
    expect(parseIssues('{"issues":[]}')).toEqual([]);
    expect(parseIssues('```json\n{"issues":[{"quote":"a","problem":"p","fix":"b"}]}\n```')).toHaveLength(1);
    expect(parseIssues('[{"quote":"a","problem":"p","fix":"b"}]')).toHaveLength(1);
    // Cut off part-way through the second issue: the first still counts.
    expect(parseIssues('{"issues":[{"type":"continuity","quote":"red hair","problem":"Codex {Mara}: black","fix":"black hair"},{"quote":"she wal')).toEqual([{ type: 'continuity', quote: 'red hair', problem: 'Codex {Mara}: black', fix: 'black hair' }]);
    expect(parseIssues('I could not find anything wrong.')).toBeUndefined();
    expect(parseIssues('No problems found.')).toEqual([]);
  });

  it('finds quotes despite curly quotes, wrapping quote marks and Markdown', () => {
    const text = 'Intro.\n\n“Stay,” she said. Mara ran a hand through her *red* hair — slowly.';
    const r = findInRange(text, '"Stay," she said.', 0, text.length)!;
    expect(text.slice(r.from, r.to)).toBe('“Stay,” she said.');
    const h = findInRange(text, '"her red hair - slowly"', 0, text.length)!;
    expect(text.slice(h.from, h.to)).toContain('red* hair — slowly');
    expect(findInRange(text, 'Intro.', 8, text.length)).toBeUndefined();
  });

  it('makes cards in reading order, continuity before style, without overlaps', () => {
    const text = 'Mara shook out her red hair. She walked to the docks quickly and suddenly.';
    const cards = issueCards(
      [
        { type: 'style', quote: 'She walked to the docks quickly and suddenly.', problem: 'Present tense module.', fix: 'She walks to the docks.' },
        { type: 'continuity', quote: 'red hair', problem: 'Codex (Mara Voss): her hair is jet black.', fix: 'black hair' },
        { type: 'style', quote: 'walked to the docks', problem: 'overlaps the first', fix: 'walks to the docks' },
        { type: 'grammar', quote: 'not in the text', problem: 'x', fix: 'y' },
      ],
      text, 0, text.length, { messageId: 'm', swipe: 0, max: 10, styleMax: 5 },
    );
    expect(cards.map((c) => c.before)).toEqual(['red hair', 'She walked to the docks quickly and suddenly.']);
    expect(cards[0].reason).toBe('Continuity: Codex (Mara Voss): her hair is jet black.');
    expect(cards[1].reason).toMatch(/^Style: /);
    expect(issueCards([{ type: 'style', quote: 'red hair', problem: 'p', fix: 'x' }], text, 0, text.length, { messageId: 'm', swipe: 0, max: 10, styleMax: 0 })).toEqual([]);
  });

  it('scores a Codex entry named in the passage by its first name, even with no trigger words', () => {
    const item = { name: 'Mara Voss', keys: [] };
    expect(proofCodexScore(item, 'Mara tossed her red hair.', '')).toBeGreaterThanOrEqual(1000);
    expect(proofCodexScore(item, 'Nobody here.', 'Earlier, Mara left.')).toBeLessThan(1000);
    expect(proofCodexScore(item, 'Nobody here.', 'Nothing.')).toBe(1);
  });

  it("keeps the character's Codex entry in a tight window and sends the Style modules", () => {
    expect(stylesOn(chat)).toBe(true);
    expect(stylesOn({ ...chat, stylesOff: true })).toBe(false);
    const passage = 'Mara tossed her red hair and walked out.';
    const sections = proofSections(chat, { passage, before: words(3000, 'b'), after: 'Later.', summary: 'She found the ship.' }, true);
    const b = budget({ head: proofHead({ grammar: false, thorough: false, style: true, styleMax: 6 }), sections, turns: [{ role: 'user', content: passage }], keepTurns: 1, reply: { want: 2000, floor: 900 }, limit: 9000 });
    expect(b.error).toBeUndefined();
    expect(b.system).toContain('Her hair is jet black');
    expect(b.system).toContain('Write in present tense');
    expect(b.system).not.toContain('Unused.');
    expect(b.system).toContain('She found the ship.');
    expect(b.system).toContain('A port city.');
    expect(b.system).toMatch(/hair colour/);
    // Without the style check, no Style modules or style instructions.
    const plain = proofSections(chat, { passage, before: '', after: '', summary: '' }, false);
    expect(plain.some((s) => s.id === 'styles')).toBe(false);
    expect(proofHead({ grammar: false, thorough: false, style: false, styleMax: 0 })).not.toContain('Style modules');
  });
});

describe('whole-story proofread after a fix is accepted mid-run', () => {
  it('finds the next part where it moved to', () => {
    const was = 'Alpha one.\n\nBeta two.';
    const piece = 'Beta two.';
    const now = 'Alpha one, longer now.\n\nBeta two.';
    expect(now.slice(placeChunk(now, piece, was.indexOf(piece), 1).from)).toBe('Beta two.');
    // Edited inside the part itself: the part of the text as it is now.
    expect(placeChunk('Alpha one.\n\nBeta 2.', piece, was.indexOf(piece), 0).from).toBe(0);
  });
});
