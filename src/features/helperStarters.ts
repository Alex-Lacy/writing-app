// Requests to tap above the Story helper's box, so what it can do is in view. A tap fills the box
// (it doesn't send): a reply takes a while, and most requests are better with a detail added.

export interface Starter {
  label: string;
  /** What goes in the box. */
  text: string;
}

export interface StoryState {
  /** The AI has written something. */
  written: boolean;
  codexEntries: number;
  background: boolean;
  outline: boolean;
}

/** The ones that fit the story now, most useful first (a phone shows them in one row to swipe). */
export function startersFor(s: StoryState): Starter[] {
  const notes = s.background || s.codexEntries > 0;
  const plan: Starter = s.outline
    ? { label: 'Revise the plan', text: 'Look at the outline against the story so far, and suggest what to change in it.' }
    : { label: 'Plan the story', text: 'Help me plan the whole story: chapters, the main turns and the ending.' };
  if (!s.written) {
    return [
      plan,
      ...(notes ? [{ label: 'Check my setup', text: 'Look over my setup before I start. What is missing, unclear or contradictory?' }] : []),
      ...(s.codexEntries > 1 ? [{ label: 'Tidy my Codex', text: 'Tidy my Codex: merge duplicates, fix trigger words and shorten what rambles.' }] : []),
    ];
  }
  return [
    { label: 'What happens next?', text: 'What could happen next? Give me a few different directions.' },
    { label: 'Fix how it writes', text: 'Fix how it writes: ' },
    { label: 'Honest feedback', text: 'Be honest about the last scene: what works, what doesn’t, and why?' },
    ...(notes ? [{ label: 'Check against my notes', text: 'Does anything in the story so far contradict my notes?' }] : []),
    s.codexEntries
      ? { label: 'Tidy my Codex', text: 'Tidy my Codex, and add anything important from the story that’s missing.' }
      : { label: 'Build a Codex', text: 'Make Codex entries for the people, places and things in the story so far.' },
    plan,
  ];
}

/** The box after a tap: words you typed yourself stay, a starter you haven't changed is swapped. */
export function withStarter(box: string, pick: Starter, all: Starter[]): string {
  const typed = box.trim();
  if (!typed || all.some((x) => x.text.trim() === typed)) return pick.text;
  return `${box.trimEnd()}\n${pick.text}`;
}
