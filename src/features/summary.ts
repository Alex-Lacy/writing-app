import { notesFit, SUMMARY_PARTS } from './helperContext';
import { PINNED } from '../ai/budget';
// Auto-summary. When the story nears the context limit, the oldest stretch that is still sent in
// full gets its own short summary, written from the original text. Parts stack like chapter
// recaps; only when the parts themselves fill their budget are the oldest merged into one
// "Earlier story" recap. Original messages are never deleted, only left out of the context.
import { afterReply, incomplete, runJob, type JobResult } from '../ai/jobs';
import { countWords } from '../context/length';
import { estimateTokens } from '../context/tokens';
import { repo } from '../db/db';
import { uid } from '../lib/id';
import { buildFor, contextLimitFor, replyHooks, updateChat, useStore } from '../store/store';
import { accept, addSuggestions } from '../store/suggestions';
import type { Chat, Message, SummaryPart } from '../types';
import { msgText, transcript } from './storyText';

/** Summarise when the prompt uses this share of the room it has. */
export const SUMMARY_TRIGGER = 0.85;
/** Summary parts may use this share of the context window before the oldest are merged. */
export const SUMMARY_SHARE = 0.2;
const STRETCH_MIN = 3000;
const STRETCH_MAX = 5000;
/** Never summarise the newest messages. */
const KEEP_RECENT = 6;

const SYSTEM = `You write recaps of a story for the author's notes. Write in past tense, third person, as plain prose.
Cover who did what, where, what changed, and threads left open. Keep names exact. No commentary, no headings, no quotes from the text unless a line matters later.`;

async function messagesOf(chatId: string): Promise<Message[]> {
  const s = useStore.getState();
  return chatId === s.currentChatId ? s.messages : repo.messages(chatId);
}

/** Words of the newest messages kept whole for a window: about a third of it. */
export const keepWordsFor = (limit: number) => Math.round(limit * 0.35 * 0.75);

/**
 * The oldest stretch of messages not yet covered by a summary, ending at a reply where possible.
 * The newest KEEP_RECENT messages are never summarised, or fewer (at least two) when they are long
 * and wouldn't fit together in `keepWords`: otherwise long imported messages could be dropped from
 * the context without ever being summarised.
 */
export function nextStretch(msgs: Message[], keepWords = Infinity): Message[] {
  const open = msgs.filter((m) => !m.condensed && msgText(m));
  let keep = 0;
  let kept = 0;
  while (keep < Math.min(KEEP_RECENT, open.length)) {
    const w = countWords(msgText(open[open.length - 1 - keep]));
    if (keep >= 2 && kept + w > keepWords) break;
    kept += w;
    keep++;
  }
  const candidates = open.slice(0, Math.max(0, open.length - keep));
  const out: Message[] = [];
  let words = 0;
  for (const m of candidates) {
    out.push(m);
    words += countWords(msgText(m));
    if (words >= STRETCH_MIN && m.role === 'assistant') break;
    if (words >= STRETCH_MAX) break;
  }
  return words >= 300 ? out : [];
}

/** Whether this chat is close enough to its context limit to need a summary. */
export function needsSummary(chat: Chat, msgs: Message[]): boolean {
  const ctx = buildFor(chat, msgs);
  return ctx.droppedIds.length > 0 || ctx.tokens.total > ctx.tokens.budget * SUMMARY_TRIGGER;
}

class UnfinishedSummary extends Error {}

/**
 * Runs a summary job, once more with double the room if it comes back empty or cut off. A summary
 * takes the place of the story text it covers, so one that stops partway is never used.
 */
async function wholeSummary(run: (room: number) => Promise<JobResult>): Promise<string> {
  let why: ReturnType<typeof incomplete>;
  for (const room of [1, 2]) {
    const res = await run(room);
    why = incomplete(res);
    if (!why) return res.text;
  }
  throw new UnfinishedSummary(`The summary came back ${why} twice, so it wasn't used and the messages stay in full. Try again, or pick another model for Auto-summary in Settings, Models.`);
}

const unlessUnfinished = (p: Promise<string>) => p.catch((e) => {
  if (e instanceof UnfinishedSummary) return undefined;
  throw e;
});

/** Summarises a stretch of messages. Fails rather than give back half a summary. */
export async function writePart(chat: Chat, stretch: Message[], signal?: AbortSignal, watched?: boolean): Promise<SummaryPart> {
  const words = countWords(stretch.map(msgText).join(' '));
  const target = Math.min(350, Math.max(120, Math.round(words / 12)));
  const text = await wholeSummary((room) => runJob({
    job: 'summary',
    chat,
    label: 'Summarising older story',
    temperature: 0.3,
    signal,
    watched,
    messages: [],
    fit: notesFit({
      head: SYSTEM, chat, codex: 'names', parts: SUMMARY_PARTS, reply: 900 * room, replyFloor: 600,
      material: { label: 'Story stretch to summarise', text: transcript(stretch), keep: PINNED, floor: 0 },
      task: `Summarise only the story stretch above in about ${target} words. The notes are context only: don't summarise them.`,
    }),
  }));
  return { id: uid(), messageIds: stretch.map((m) => m.id), text, createdAt: Date.now() };
}

/** Stories being summarised now: a reply that finishes meanwhile mustn't have the same stretch done twice. */
const summarising = new Set<string>();

/** Summarises the next stretch. Returns true when it made a summary, otherwise why not. */
export async function summariseNext(chatId: string, opts: { force?: boolean; watched?: boolean } = {}): Promise<true | string> {
  if (summarising.has(chatId)) return 'A summary is already being written.';
  summarising.add(chatId);
  try {
    return await writeNext(chatId, opts);
  } finally {
    summarising.delete(chatId);
  }
}

async function writeNext(chatId: string, opts: { force?: boolean; watched?: boolean }): Promise<true | string> {
  let chat = useStore.getState().chats.find((c) => c.id === chatId);
  if (!chat) return 'No story.';
  // Saved cards, not just the open chat's: the person may have switched chats meanwhile.
  const cards = await repo.byChat('suggestions', chatId);
  // One new summary part waiting for review is enough. (A card editing an existing part, such as
  // a Canon update, doesn't hold back summaries of newer story.)
  if (cards.some((x) => x.status === 'pending' && x.target.kind === 'summary' && !x.target.replaces?.length)) return 'A summary is waiting for your review in Suggestions.';
  const msgs = await messagesOf(chatId);
  if (!opts.force && !needsSummary(chat, msgs)) return 'Not needed yet.';
  const stretch = nextStretch(msgs, keepWordsFor(contextLimitFor(chat)));
  if (!stretch.length) return 'Not enough older story to summarise yet (the newest messages are always kept in full).';
  // A summary of this same stretch was rejected: don't keep offering it after every reply.
  if (!opts.force && cards.some((x) => x.status === 'rejected' && x.target.kind === 'summary' && !x.target.replaces && x.target.part.messageIds[0] === stretch[0].id)) return 'Rejected before.';
  // (Lasting details already went to the Codex through suggested updates when this text was new.)
  chat = useStore.getState().chats.find((c) => c.id === chatId) ?? chat;
  const part = await writePart(chat, stretch, undefined, opts.watched);
  const first = !chat.summary?.length;
  const [card] = await addSuggestions(chatId, [{ source: 'summary', target: { kind: 'summary', part }, before: '', after: part.text, reason: `Covers ${stretch.length} older messages (about ${countWords(stretch.map(msgText).join(' ')).toLocaleString()} words).` }]);
  // The first summary in a chat is reviewed; later ones apply quietly unless "always ask" is on.
  if (!first && !chat.summaryAlwaysAsk) await accept(card.id);
  else return true;
  await mergeIfFull(chatId, opts.watched);
  return true;
}

/**
 * Which parts to merge, and how long the merged recap should be, when the parts outgrow their room.
 * Only the oldest parts making up about half the room are merged (never the newest two), into a
 * recap of about a quarter of the room: the older story is folded in steps, not all at once into a
 * few hundred words. Exported for tests.
 */
export function mergePlan(parts: SummaryPart[], limit: number): { take: number; words: number } | undefined {
  if (parts.length < 3) return undefined;
  const room = limit * SUMMARY_SHARE;
  const used = estimateTokens(parts.map((p) => p.text).join('\n\n'));
  if (used <= room) return undefined;
  let take = 0;
  let sum = 0;
  while (take < parts.length - 2 && sum < room / 2) sum += estimateTokens(parts[take++].text);
  take = Math.max(1, Math.min(Math.max(take, 2), parts.length - 2));
  // About a quarter of the room, in words (~0.75 a token), between 400 and 2,000.
  const words = Math.round(Math.min(2000, Math.max(400, room * 0.25 * 0.75)) / 50) * 50;
  return { take, words };
}

/**
 * Merges the oldest parts into one "Earlier story" recap when the parts use too much room. When the
 * recap comes back unfinished the parts stay as they are, and the next new part tries again.
 */
export async function mergeIfFull(chatId: string, watched?: boolean) {
  const chat = useStore.getState().chats.find((c) => c.id === chatId);
  const parts = chat?.summary ?? [];
  const p = chat && mergePlan(parts, contextLimitFor(chat));
  if (!chat || !p) return;
  const old = parts.slice(0, p.take);
  const text = await unlessUnfinished(wholeSummary((room) => runJob({
    job: 'summary',
    chat,
    label: 'Merging older summaries',
    watched,
    maxTokens: Math.max(1200, p.words * 2) * room,
    temperature: 0.3,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `Merge these consecutive recaps into one recap of about ${p.words} words. Keep every name and every fact that could matter later; drop moment-to-moment detail.\n\n${old.map((x, i) => `## Part ${i + 1}\n${x.text}`).join('\n\n')}` },
    ],
  })));
  if (!text) return;
  const part: SummaryPart = { id: uid(), messageIds: old.flatMap((x) => x.messageIds), text, merged: true, createdAt: Date.now() };
  const [card] = await addSuggestions(chatId, [{ source: 'summary', target: { kind: 'summary', part, replaces: old.map((x) => x.id) }, before: old.map((x) => x.text).join('\n\n'), after: part.text, reason: `Merged ${old.length} older summary parts to save room.` }]);
  await accept(card.id);
}

/** Rewrites a stale part from its (edited) original messages, as a card. */
export async function refreshPart(chatId: string, partId: string) {
  const chat = useStore.getState().chats.find((c) => c.id === chatId);
  const part = chat?.summary?.find((p) => p.id === partId);
  if (!chat || !part) return;
  const msgs = (await messagesOf(chatId)).filter((m) => part.messageIds.includes(m.id));
  if (!msgs.length) return;
  const fresh = await writePart(chat, msgs);
  await addSuggestions(chatId, [{ source: 'summary', target: { kind: 'summary', part: { ...fresh, merged: part.merged }, replaces: [part.id] }, before: part.text, after: fresh.text, reason: 'A message in this part was edited.' }]);
}

/** Puts a part's messages back into the context and drops the part. */
export async function unsummarise(chatId: string, partId: string) {
  const chat = useStore.getState().chats.find((c) => c.id === chatId);
  const part = chat?.summary?.find((p) => p.id === partId);
  if (!chat || !part) return;
  const s = useStore.getState();
  for (const m of await messagesOf(chatId)) {
    if (!part.messageIds.includes(m.id) || !m.condensed) continue;
    const next = { ...m, condensed: false };
    await repo.put('messages', next);
    if (chatId === s.currentChatId) useStore.setState({ messages: useStore.getState().messages.map((x) => (x.id === m.id ? next : x)) });
  }
  await updateChat({ summary: chat.summary!.filter((p) => p.id !== partId) }, chatId);
}

export async function editPart(chatId: string, partId: string, text: string) {
  const chat = useStore.getState().chats.find((c) => c.id === chatId);
  if (chat?.summary) await updateChat({ summary: chat.summary.map((p) => (p.id === partId ? { ...p, text, stale: false } : p)) }, chatId);
}

replyHooks.push(async ({ chatId }) => {
  const chat = useStore.getState().chats.find((c) => c.id === chatId);
  if (!chat || chat.autoSummary === false) return;
  // A long story can need a few parts at once; stop after three.
  // Nothing to do yet: don't count a game's replies towards it.
  if (!needsSummary(chat, await messagesOf(chatId))) return;
  await afterReply('summary', chatId, async (watched) => {
    for (let i = 0; i < 3; i++) if ((await summariseNext(chatId, { watched })) !== true) break;
  });
});
