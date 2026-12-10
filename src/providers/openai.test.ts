import { describe, expect, it } from 'vitest';
import { friendlyError, joinTurns, type WireMessage } from './openai';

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
