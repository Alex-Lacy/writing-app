import { describe, expect, it } from 'vitest';
import { markedTurns, parseSillyTavern, piecesFor, splitStory } from './importStory';
import { canonBlocks } from '../context/codex';

const para = (n: number, w = 'word') => Array.from({ length: n }, () => w).join(' ');

describe('splitting an imported story', () => {
  it('cuts at paragraph breaks near the target size', () => {
    const text = Array.from({ length: 30 }, () => para(100)).join('\n\n');
    const out = splitStory(text, { words: 1000 });
    expect(out).toHaveLength(3);
    expect(out.every((p) => p.role === 'assistant')).toBe(true);
    expect(out.map((p) => p.content.split(/\s+/).length)).toEqual([1000, 1000, 1000]);
  });
  it('starts a new message at a scene break or chapter heading once there is enough', () => {
    const text = [para(500), '* * *', para(300), 'Chapter 2', para(450), para(100)].join('\n\n');
    const out = splitStory(text, { words: 1000 });
    expect(out.map((p) => p.content.split('\n\n')[0].slice(0, 9))).toEqual(['word word', '* * *', 'Chapter 2']);
  });
  it('reads one-newline-per-paragraph text as paragraphs', () => {
    const text = Array.from({ length: 20 }, () => para(100)).join('\n');
    expect(splitStory(text, { words: 1000 })).toHaveLength(2);
  });
  it('makes ">" paragraphs your own messages when asked', () => {
    const text = `${para(50)}\n\n> I open the door.\n\n> Then I wait.\n\n${para(40)}`;
    expect(markedTurns(text)).toBe(2);
    expect(splitStory(text, { userTurns: true }).map((p) => [p.role, p.content.slice(0, 10)])).toEqual([['assistant', 'word word '], ['user', 'I open the'], ['assistant', 'word word ']]);
    expect(splitStory(text, { userTurns: false })).toHaveLength(1);
  });
  it('reads a SillyTavern chat export as turns', () => {
    const jsonl = [JSON.stringify({ user_name: 'You', character_name: 'Narrator' }), JSON.stringify({ name: 'You', is_user: true, mes: 'Hi' }), JSON.stringify({ name: 'Narrator', is_user: false, mes: 'The sea was calm.' }), JSON.stringify({ is_system: true, mes: 'hidden' })].join('\n');
    expect(parseSillyTavern(jsonl)).toEqual([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'The sea was calm.' }]);
    expect(piecesFor(jsonl, 'chat.jsonl', {})).toHaveLength(2);
    expect(parseSillyTavern('just prose\nmore prose')).toBeUndefined();
  });
});

describe('Canon updates', () => {
  it('is sent after the story so far, and not when off or empty', () => {
    const [b] = canonBlocks({ text: 'Emilia: knows her past.' });
    expect(b.placement).toEqual({ kind: 'top', order: 32 });
    expect(b.text).toContain('Emilia: knows her past.');
    expect(canonBlocks({ text: 'x', off: true })).toEqual([]);
    expect(canonBlocks({ text: '  ' })).toEqual([]);
    expect(canonBlocks(undefined)).toEqual([]);
  });
});
