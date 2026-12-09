import { describe, expect, it } from 'vitest';
import { reminderText, styleReminderBlocks } from './codex';
describe('style reminders', () => {
  const w = { enabled: true, background: '', steering: '', steeringDepth: 1, steeringMode: 'inline' as const };
  it('sends one reminder where Steering goes, only for reminded modules that are on', () => {
    const mods = [
      { id: 'a', name: 'A', text: '[Style: a]\n- Short sentences.\n- No metaphors.', remind: true },
      { id: 'b', name: 'B', text: 'x', remind: true, reminder: 'Name things plainly.' },
      { id: 'c', name: 'C', text: 'y' },
    ];
    expect(reminderText(mods[0])).toBe('Short sentences. No metaphors.');
    const [b] = styleReminderBlocks(mods, ['a', 'b', 'c'], w);
    expect(b.placement).toEqual({ kind: 'depth', depth: 1, mode: 'inline' });
    expect(b.text).toContain('Short sentences. No metaphors. Name things plainly.');
    expect(styleReminderBlocks(mods, ['c'], w)).toEqual([]);
  });
});
