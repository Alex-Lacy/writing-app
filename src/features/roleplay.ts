// Roleplay mode's side jobs: writing the status block or fresh suggestions when a reply came without
// them, filling in the player's character, and setting up a whole game from a sentence. (What the
// story model is told, and reading its blocks back, is in context/roleplay.ts.)
import { incomplete, parseJson, runJob } from '../ai/jobs';
import { blocksAsk, endingsToJudge, itemIn, newRoleplay, playerSheet, splitReply, statusUsable, statValues, tidyStatus, turnsIn, viewReply, withEnding } from '../context/roleplay';
import { repo } from '../db/db';
import { currentChat, isPhone, newChat, replyHooks, send, stop, ui, updateChat, useStore, generate } from '../store/store';
import { activeSwipe, type Chat, type Message, type Roleplay, type Swipe } from '../types';
import { fillPlayer, readEndings, readStats } from '../context/roleplayParts';
import { STARTERS } from './roleplayStarters';

const chatById = (id: string) => useStore.getState().chats.find((c) => c.id === id);

/** Changes a story's roleplay settings, from what they are now. */
export async function updateRoleplay(patch: Partial<Roleplay>, chatId = useStore.getState().currentChatId) {
  const chat = chatId ? chatById(chatId) : undefined;
  if (chat) await updateChat({ roleplay: { ...(chat.roleplay ?? newRoleplay()), ...patch } }, chatId);
}

/** A new story with roleplay mode on, ready to set up. */
export async function newGame() {
  await newChat();
  await updateRoleplay({ on: true });
  ui.openPanel('roleplay');
}

// ---------- After a reply ----------

const GM = `You keep the status panel of a role-playing game. From the game's notes and its latest scene you write only the blocks asked for: no story, no comments.`;

const filling = new Set<string>();

/**
 * Writes the blocks a reply is missing (the model forgot them, or the reply was stopped at its
 * length), or new suggestions in place of the ones it has.
 */
export async function fillBlocks(messageId: string, want: 'missing' | 'status' | 'choices'): Promise<void> {
  const s = useStore.getState();
  const chat = currentChat(s);
  const rp = chat?.roleplay;
  const at = s.messages.findIndex((m) => m.id === messageId);
  const m = s.messages[at];
  if (!chat || !rp?.on || !m || filling.has(messageId)) return;
  const si = m.activeSwipe;
  const view = viewReply(activeSwipe(m));
  const status = want === 'status' || (want === 'missing' && rp.status && !statusUsable(view.status));
  const choices = rp.choices > 0 && (want === 'choices' || (want === 'missing' && !view.choices?.length));
  if ((!status && !choices) || !view.prose.trim()) return;
  filling.add(messageId);
  try {
    const before = s.messages.slice(0, at);
    const upTo = [...before, m];
    const lastStatus = before.findLast((x) => x.role === 'assistant' && viewReply(activeSwipe(x)).status);
    const values = statValues(rp, before);
    const scene = upTo.slice(-3).map((x) => `${x.role === 'user' ? 'Player' : 'Story'}: ${viewReply(activeSwipe(x)).prose}`).join('\n\n');
    const old = lastStatus && viewReply(activeSwipe(lastStatus)).status;
    const res = await runJob({
      job: 'updates',
      chat,
      label: status ? 'Updating the status' : 'Thinking of actions',
      maxTokens: 900,
      temperature: choices && !status ? 0.9 : 0.4,
      messages: [
        { role: 'system', content: GM },
        {
          role: 'user',
          content: [
            chat.writing.background.trim() && `# The game\n${chat.writing.background.trim().slice(0, 4000)}`,
            playerSheet(rp.player) && `# The player's character\n${playerSheet(rp.player)}`,
            rp.stats.length && `# Stats before this scene\n${rp.stats.map((x) => `- ${x.name}: ${values[x.id]} (${x.min} to ${x.max})${x.rule ? `. ${x.rule}` : ''}`).join('\n')}`,
            old && `# Status before this scene\n${old}`,
            view.status && !status && `# Status now\n${view.status}`,
            `# Latest scene\n${scene.slice(-9000)}`,
            want === 'choices' && view.choices?.length && `# Already suggested (don't repeat these)\n${view.choices.map((c) => `- ${c}`).join('\n')}`,
            `# Write this\n${blocksAsk(rp, turnsIn(upTo), { status, choices, item: itemIn(before) })}`,
          ].filter(Boolean).join('\n\n'),
        },
      ],
    });
    const r = splitReply(res.text, rp.layout);
    const patch: Partial<Swipe> = {
      ...(status && r.status ? { status: tidyStatus(r.status, turnsIn(upTo), rp) } : {}),
      ...(choices && r.choices ? { choices: r.choices } : {}),
    };
    if (!Object.keys(patch).length) {
      if (want !== 'missing') throw new Error(incomplete(res) ? 'That came back empty or cut off. Try again.' : 'The model didn’t answer in the right shape. Try again.');
      return;
    }
    const now = useStore.getState().messages.find((x) => x.id === messageId) ?? (await repo.get('messages', messageId));
    // Changed underneath (edited, or a new version written over it): these no longer fit.
    if (!now || now.swipes[si]?.content !== m.swipes[si].content) return;
    await saveSwipe(now, si, patch);
  } finally {
    filling.delete(messageId);
  }
}

async function saveSwipe(m: Message, si: number, patch: Partial<Swipe>) {
  const next = { ...m, swipes: m.swipes.map((x, i) => (i === si ? { ...x, ...patch } : x)) };
  useStore.setState({ messages: useStore.getState().messages.map((x) => (x.id === m.id ? next : x)) });
  await repo.put('messages', next);
}

/** Saves a status block the person corrected by hand; the next turn goes on from it. */
export async function editStatus(messageId: string, status: string) {
  const m = useStore.getState().messages.find((x) => x.id === messageId);
  if (!m) return;
  // Still inside the text (a reply cut at the length limit): take it out, or the old one would show.
  const { prose, choices } = viewReply(activeSwipe(m));
  await saveSwipe(m, m.activeSwipe, { content: prose, choices, status: status.trim() || undefined });
}

/** Turns between looks at whether an ending has been reached. */
const JUDGE_EVERY = 3;
const JUDGE = `You check whether things have happened in a role-playing game's story. For each numbered condition, answer yes only if all of it has clearly happened in the story you are given: not planned, hinted at, attempted or about to. Reply with JSON only: {"happened":[<numbers of the conditions that have>]}, or {"happened":[]}.`;

/** Marks endings whose conditions the story has met on the reply's status, so they are offered. */
export async function judgeEndings(messageId: string): Promise<void> {
  const { messages } = useStore.getState();
  const chat = currentChat();
  const rp = chat?.roleplay;
  const upTo = messages.slice(0, messages.findIndex((m) => m.id === messageId) + 1);
  const m = upTo.at(-1);
  if (!chat || !rp?.on || !m) return;
  const open = endingsToJudge(rp, upTo);
  if (!open.length) return;
  const story = upTo.map((x) => `${x.role === 'user' ? 'Player' : 'Story'}: ${viewReply(activeSwipe(x)).prose}`).join('\n\n');
  const earlier = chat.summary?.map((p) => p.text).join('\n\n');
  const res = await runJob({
    // The next move waits for this short check: stopping it would hold the plan's slots just as long.
    job: 'updates', watched: true, chat, label: 'Looking for an ending', maxTokens: 200, temperature: 0,
    messages: [
      { role: 'system', content: JUDGE },
      { role: 'user', content: `${playerSheet(rp.player) ? `# The player's character\n${playerSheet(rp.player)}\n\n` : ''}${earlier ? `# Earlier, in short\n${earlier.slice(-6000)}\n\n` : ''}# The story\n${story.slice(-32_000)}\n\n# Conditions\n${open.map((e, i) => `${i + 1}. ${e.when!.trim()}`).join('\n')}` },
    ],
  });
  const got = parseJson<{ happened?: unknown }>(res.text)?.happened;
  const names = open.filter((_, i) => Array.isArray(got) && got.map(Number).includes(i + 1)).map((e) => e.name.trim());
  const now = useStore.getState().messages.find((x) => x.id === messageId);
  // Rewritten, swiped or deleted meanwhile: that was about another version.
  if (!names.length || !now || now.activeSwipe !== m.activeSwipe || activeSwipe(now).content !== activeSwipe(m).content) return;
  await saveSwipe(now, now.activeSwipe, { status: withEnding(activeSwipe(now).status ?? '', names) });
}

replyHooks.push(async ({ chatId, message }) => {
  const sw = activeSwipe(message);
  // Stopped by hand: the person has something else in mind; the card offers a button instead.
  if (useStore.getState().currentChatId !== chatId || !chatById(chatId)?.roleplay?.on || sw.ending || sw.finishReason === 'stopped' || sw.finishReason === 'length') return;
  try {
    await fillBlocks(message.id, 'missing');
    if (turnsIn(useStore.getState().messages) % JUDGE_EVERY === 0) await judgeEndings(message.id);
  } catch (e) {
    if ((e as Error).name !== 'AbortError') console.warn('roleplay blocks', e);
  }
});

// ---------- Playing ----------

/** Plays out an ending as the next message. */
export async function playEnding(id: string) {
  if (useStore.getState().streamingId) stop();
  await generate(undefined, { ending: id });
}

export async function keepPlaying(id: string) {
  const rp = currentChat()?.roleplay;
  if (rp) await updateRoleplay({ passed: [...new Set([...(rp.passed ?? []), id])] });
}

/** Starts the first scene. On a phone the Story panel covers the story, so it closes. */
export function beginGame() {
  if (isPhone() && useStore.getState().panel !== 'none') ui.setPanel('none');
  return send('');
}

// ---------- Setting up ----------
// Someone is waiting to play, so these use the quick side-job model, without thinking first.

const PLAYER_SHAPE = `{"name":"...","gender":"...","age":"...","role":"<class, job or place in the world>","look":"<1 or 2 sentences>","personality":"<1 sentence>","past":"<who they were and how they came to be here, 1 to 3 sentences>","abilities":"<1 to 3, with limits>","gear":"..."}`;
/** Fills in the blanks of the character sheet to fit the game. */
export async function inventPlayer(chatId: string) {
  const chat = chatById(chatId);
  const rp = chat?.roleplay;
  if (!chat || !rp) return;
  const res = await runJob({
    job: 'updates', watched: true, chat, label: 'Filling in your character', maxTokens: 900, temperature: 0.9,
    messages: [
      { role: 'system', content: `You make player characters for role-playing games. Keep everything the player already decided, and invent the rest so it fits the game: interesting, with a weakness as well as strengths, not all-powerful. The character is an adult. Reply with JSON only:\n${PLAYER_SHAPE}` },
      { role: 'user', content: `# The game\n${chat.writing.background.trim() || '(not described yet; assume a fantasy adventure)'}\n\n# Decided so far\n${playerSheet(rp.player) || '(nothing)'}\n\nFill in the rest.` },
    ],
  });
  const got = parseJson(res.text);
  if (!got) throw new Error('That didn’t come back in a usable form. Try again.');
  const now = chatById(chatId)?.roleplay;
  if (now) await updateRoleplay({ player: fillPlayer(now.player, got) }, chatId);
}

const GAME = `You set up role-playing games. From the player's idea, design a game they can start at once: a world with tension in it, a few stats that will matter in play, and endings that are clearly different from each other. Every character is an adult (in a school or academy too). Write to the game master, not the player. Outside "player", never give the player's character a name: write "the player's character" (the player can rename them later).
Reply with JSON only:
{"title":"<2 to 5 words>",
"background":"<the world, the player's situation, 3 to 5 named characters with what they want, and the tone; 150 to 300 words>",
"opening":"<how the first scene opens, 1 or 2 sentences>",
"tags":["<genre and tone, 3 to 6>"],
"player":${PLAYER_SHAPE},
"stats":[{"name":"<one or two words>","icon":"<one emoji>","min":0,"max":100,"start":50,"rule":"<what makes it rise and fall>"}],
"endings":[{"name":"...","rarity":"N, R, SR or SSR","when":"<what has to have happened in the story>","turn":<earliest turn, or 0>,"stats":[{"stat":"<a stat's name>","op":">= or <=","value":60}],"epilogue":"<how it plays out, 1 sentence>","secret":<true for at most one>}]}
Use 3 to 5 stats and 3 to 5 endings. Give characters fresh names that fit the world, not the stock fantasy ones (no Elara, Lyra, Kael or Seraphina).`;

/** A game to put into a story. */
export interface GameSetup extends Pick<Roleplay, 'stats' | 'endings'> { title: string; background: string; opening: string; tags: string[]; player?: unknown }

/** Reads the model's game, leaving out anything malformed. */
export function readGame(raw: unknown): GameSetup | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const g = raw as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const stats = readStats(g.stats);
  const endings = readEndings(g.endings, stats);
  const background = text(g.background);
  if (!background && !stats.length && !endings.length) return undefined;
  return { title: text(g.title), background, opening: text(g.opening), tags: Array.isArray(g.tags) ? g.tags.map(text).filter(Boolean).slice(0, 8) : [], stats, endings, player: g.player };
}

/** What a setup replaced, for its Undo. */
export type SetupBefore = Pick<Chat, 'title' | 'writing' | 'tags' | 'roleplay'>;

/** Puts a game into the story: world, stats, endings, opening and (blanks of) the character. */
export async function applyGame(chatId: string, g: GameSetup): Promise<SetupBefore | undefined> {
  const chat = chatById(chatId);
  if (!chat) return;
  const before: SetupBefore = { title: chat.title, writing: chat.writing, tags: chat.tags, roleplay: chat.roleplay };
  const rp = chat.roleplay ?? newRoleplay();
  await updateChat({
    ...(chat.title === 'New story' ? { title: g.title || chat.title } : {}),
    writing: { ...chat.writing, background: g.background || chat.writing.background, backgroundOff: undefined },
    tags: g.tags.length ? g.tags : chat.tags,
    roleplay: { ...rp, on: true, world: g.title || undefined, stats: g.stats, endings: g.endings, opening: g.opening, aim: undefined, passed: undefined, player: fillPlayer(rp.player, g.player) },
  }, chatId);
  return before;
}

export const applyStarter = (chatId: string, id: string) => applyGame(chatId, readGame({ ...STARTERS.find((s) => s.id === id)! })!);

/** Designs a game from the person's idea and puts it in. */
export async function inventGame(chatId: string, idea: string) {
  const chat = chatById(chatId);
  if (!chat) return;
  const sheet = chat.roleplay && playerSheet(chat.roleplay.player);
  const res = await runJob({
    job: 'updates', watched: true, chat, label: 'Setting up your game', maxTokens: 3500, temperature: 0.8,
    messages: [
      { role: 'system', content: GAME },
      { role: 'user', content: `# The idea\n${idea.trim()}${sheet ? `\n\n# The player's character so far (keep all of it)\n${sheet}` : ''}` },
    ],
  });
  const g = readGame(parseJson(res.text));
  if (!g) throw new Error(incomplete(res) ? 'The setup came back empty or cut off. Try again.' : 'The setup didn’t come back in a usable form. Try again.');
  return applyGame(chatId, g);
}
