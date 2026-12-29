// Helpers: small built-in chats that change a story's setup for you. A Helper reads the story's
// setup and recent text, talks with you, and proposes changes as suggestion cards. It never
// writes story text and never changes anything without your Accept.
import { parseJson, runJob, type JobPartial } from '../ai/jobs';
import { cutText } from '../ai/budget';
import { repo } from '../db/db';
import { uid } from '../lib/id';
import { updateChat, useStore } from '../store/store';
import { addSuggestions, reject } from '../store/suggestions';
import type { HelperDef, HelperMessage, HelperThread } from '../types';
import { isKnownWiki, researchProtocol, runLookup, splitLookups, wikiAddress, wikiHost, type LookupResult } from './research';

type Phase = 'queued' | 'sent' | 'busy' | 'thinking' | 'writing' | 'looking';
/** Rounds of lookups before a research Helper must answer. */
const MAX_LOOKUP_ROUNDS = 4;
import { BUILTIN_HELPERS, PROTOCOL, ROLEPLAY_PROTOCOL } from './starters';
import { helperFit } from './helperContext';
import { toSuggestions, type Proposal } from './updates';

/** Built-in Helpers (or the person's edited copies) followed by their own. */
export function helpersList(): HelperDef[] {
  const mine = useStore.getState().settings.helpers ?? [];
  return [...BUILTIN_HELPERS.map((b) => ({ ...b, ...mine.find((m) => m.id === b.id) })), ...mine.filter((m) => !BUILTIN_HELPERS.some((b) => b.id === m.id))];
}

/** Whether you've edited this built-in Helper. */
const edited = (id: string) => !!useStore.getState().settings.helpers?.some((m) => m.id === id);
/** A Helper that became part of another one, unless you had made it your own by editing it. */
export const isOldHelper = (h: HelperDef) => h.place === 'old' && !edited(h.id);

/**
 * The Helpers to offer for a story: the roleplay ones come first in a game, and only there. Old and
 * Library ones are left out unless `keep` names them (this story has a chat with one, or it's open).
 */
export function helpersFor(roleplay: boolean, keep: string[] = []): HelperDef[] {
  const all = helpersList().filter((h) => keep.includes(h.id) || (h.place !== 'library' && !isOldHelper(h)));
  return roleplay ? [...all.filter((h) => h.roleplay), ...all.filter((h) => !h.roleplay)] : all.filter((h) => !h.roleplay);
}

const CHANGES = /```changes\s*([\s\S]*?)(```|$)/i;

/** Splits a Helper reply into what it says and the changes it proposes. */
export function splitReply(text: string): { say: string; changes: Proposal[] } {
  const m = text.match(CHANGES);
  if (!m) return { say: text.trim(), changes: [] };
  const parsed = parseJson<Proposal[] | { changes?: Proposal[] }>(m[1]);
  const changes = Array.isArray(parsed) ? parsed : (parsed?.changes ?? []);
  return { say: text.replace(m[0], '').trim(), changes };
}

/** The thread from the open story, else from storage (the person may have switched story). */
async function threadFor(chatId: string, helperId: string): Promise<HelperThread> {
  const s = useStore.getState();
  const mine = (t: HelperThread) => t.helperId === helperId;
  const found = chatId === s.currentChatId ? s.helperThreads.find((t) => t.chatId === chatId && mine(t)) : (await repo.byChat('helperThreads', chatId)).find(mine);
  return found ?? { id: uid(), chatId, helperId, messages: [], updatedAt: Date.now() };
}

/** Turns kept exactly as they were; older ones keep only the start of long thinking and wiki pages. */
const KEEP_FULL = 8;
const cutTo = (text: string, n: number, note: string) => (text.length > n ? `${text.slice(0, n).trimEnd()}… ${note}` : text);

/**
 * Older turns' thinking and looked-up page text are shortened, so a long Helper conversation
 * doesn't grow without end in storage, backups and every sync. Exported for tests.
 */
export function compactThread(messages: HelperMessage[]): HelperMessage[] {
  const from = messages.length - KEEP_FULL;
  return messages.map((m, i) => {
    if (i >= from) return m;
    let next = m;
    if (m.reasoning && m.reasoning.length > 2000) next = { ...next, reasoning: cutTo(m.reasoning, 600, '(older thinking shortened to save space)') };
    if (m.role === 'tool' && m.content.length > 2000) next = { ...next, content: m.content.split(/\n(?=## )/).map((b) => cutTo(b, 500, '(page text shortened to save space)')).join('\n') };
    return next;
  });
}

async function saveThread(t: HelperThread) {
  const next = { ...t, messages: compactThread(t.messages), updatedAt: Date.now() };
  const s = useStore.getState();
  if (t.chatId === s.currentChatId) useStore.setState({ helperThreads: [...s.helperThreads.filter((x) => x.id !== t.id), next] });
  await repo.put('helperThreads', next);
}

let helperAbort: AbortController | undefined;
/** Set by Start over: the reply being stopped is thrown away, not kept. */
let discard = false;

export async function clearThread(chatId: string, helperId: string) {
  if (busyFor(chatId, helperId)) {
    discard = true;
    stopHelper();
  }
  const t = await threadFor(chatId, helperId);
  useStore.setState({ helperThreads: useStore.getState().helperThreads.filter((x) => x.id !== t.id) });
  await repo.del('helperThreads', t.id);
}

const setLive = (v: ReturnType<typeof useStore.getState>['helperLive']) => useStore.setState({ helperLive: v });
const busyFor = (chatId: string, helperId: string) => {
  const l = useStore.getState().helperLive;
  return !!l && !l.error && l.chatId === chatId && l.helperId === helperId;
};
/** Whether any Helper is replying right now. */
export const helperBusy = () => !!useStore.getState().helperLive && !useStore.getState().helperLive?.error;

/** Sends a message to a Helper; the reply runs in the background and its changes become cards. */
export async function askHelper(chatId: string, helperId: string, text: string) {
  if (!text.trim() || helperBusy()) return;
  const thread = await threadFor(chatId, helperId);
  await saveThread({ ...thread, messages: [...thread.messages, { role: 'user', content: text.trim(), createdAt: Date.now() }] });
  await reply(chatId, helperId);
}

/** Stops the Helper reply; what it wrote so far is kept. */
export function stopHelper() {
  helperAbort?.abort();
}

/** Asks again for the last reply (the old one and its open cards are dropped). */
export async function retryHelper(chatId: string, helperId: string) {
  if (helperBusy()) return;
  const t = await threadFor(chatId, helperId);
  // Everything after your last message (its reply and any lookups) goes.
  const lastUser = t.messages.findLastIndex((m) => m.role === 'user');
  if (lastUser >= 0 && lastUser < t.messages.length - 1) await dropMessages(t, lastUser + 1, t.messages.length);
  await reply(chatId, helperId);
}

/** For a reply that ran out of room (or was stopped) while thinking: asks again with thinking off,
 * handing the model its own thinking so far to answer from. The thinking stays on the new reply. */
export async function answerFromThinking(chatId: string, helperId: string) {
  if (helperBusy()) return;
  const t = await threadFor(chatId, helperId);
  const last = t.messages.at(-1);
  if (last?.role !== 'assistant' || !last.reasoning) return;
  await dropMessages(t, t.messages.length - 1, t.messages.length);
  await reply(chatId, helperId, last.reasoning);
}

/** Deletes one message (an assistant one takes its open cards with it). */
export async function deleteHelperMessage(chatId: string, helperId: string, index: number) {
  if (busyFor(chatId, helperId)) return;
  await dropMessages(await threadFor(chatId, helperId), index, index + 1);
}

/** Removes a message of yours and everything after it, and gives back its text to edit and resend. */
export async function editHelperMessage(chatId: string, helperId: string, index: number): Promise<string> {
  if (busyFor(chatId, helperId)) return '';
  const t = await threadFor(chatId, helperId);
  const text = t.messages[index]?.content ?? '';
  await dropMessages(t, index, t.messages.length);
  return text;
}

async function dropMessages(t: HelperThread, from: number, to: number) {
  for (const m of t.messages.slice(from, to)) for (const id of m.suggestionIds ?? []) await reject(id);
  await saveThread({ ...t, messages: [...t.messages.slice(0, from), ...t.messages.slice(to)] });
}

/** Most of an earlier attempt's thinking that is handed back (its newest part, where it concludes). */
const NOTES_TOKENS = 8000;

async function reply(chatId: string, helperId: string, notes?: string) {
  const s = useStore.getState();
  const chat = s.chats.find((c) => c.id === chatId);
  const helper = helpersList().find((h) => h.id === helperId);
  const thread = await threadFor(chatId, helperId);
  if (!chat || !helper || thread.messages.at(-1)?.role === 'assistant' || !thread.messages.length) return;

  // Everything the Helper might see; helperFit decides what fits the model's window (per Helper).
  const story = chatId === s.currentChatId ? s.messages : await repo.messages(chatId);
  const others = s.chats.filter((c) => c.id !== chatId).slice(0, 30).map((c) => `#${c.num} ${c.title}`).join(', ');

  helperAbort = new AbortController();
  discard = false;
  const startedAt = Date.now();
  let phase: Phase = 'queued';
  let thought = 0;
  let thoughts = '';
  let doing = '';
  const show = (t: string) => setLive({ chatId, helperId, text: t, startedAt, phase, reasoning: thought, thoughts, doing });
  show('');
  const noteBlock = notes
    ? `\n\n# Your thinking so far\nYou already thought this request through (below) but ran out of room before you answered. Don't start over: answer now, building on these notes.\n\n${cutText(notes, NOTES_TOKENS, 'end')}`
    : '';
  const head = `${helper.instructions}\n${PROTOCOL}${chat.roleplay?.on ? ROLEPLAY_PROTOCOL : ''}${helper.research ? researchProtocol(chat.wikis) : ''}\n\n# This story: #${chat.num} "${chat.title}"${noteBlock}`;
  let text = '';
  // Everything it thought this reply (across lookup rounds), kept with the reply.
  let reasoning = notes ?? '';
  let finish: string | undefined;
  let lastPaint = 0;
  try {
    // A research Helper may look things up a few times before it answers.
    for (let round = 0; ; round++) {
      const convo = (await threadFor(chatId, helperId)).messages;
      text = '';
      thoughts = '';
      phase = 'queued';
      const res = await runJob({
        job: 'helper',
        modelKey: useStore.getState().settings.helperModels?.[helper.id],
        // Answering from earlier notes: the thinking is done already.
        think: notes ? false : helperThinks(helper.id),
        // Long plans need room to think; any space the prompt leaves is used too.
        thinkRoom: 6144,
        chat,
        label: `${helper.name} is thinking`,
        temperature: 0.6,
        signal: helperAbort.signal,
        onText: (t) => {
          text = t;
          show(t);
        },
        onProgress: (p) => {
          if (p.phase === phase && p.phase !== 'thinking') return;
          phase = p.phase;
          thought = p.reasoning;
          if (p.thoughts !== undefined) thoughts = p.thoughts;
          doing = '';
          // Thinking streams in tiny pieces; repaint a few times a second at most.
          if (p.phase !== 'thinking' || Date.now() - lastPaint > 400) {
            lastPaint = Date.now();
            show(text);
          }
        },
        messages: [],
        fit: helperFit({
          head: round >= MAX_LOOKUP_ROUNDS ? `${head}\n\nYou've used all your lookups: answer now with what you found.` : head,
          chat, helper, convo, story, others, reply: 8000, replyFloor: 3000,
        }),
      });
      text = res.text;
      finish = res.finish;
      if (res.reasoning.trim()) reasoning = reasoning ? `${reasoning}\n\n${res.reasoning}` : res.reasoning;
      thoughts = '';
      const { say, lookups } = helper.research && round < MAX_LOOKUP_ROUNDS ? splitLookups(text) : { say: text, lookups: [] };
      if (!lookups.length) break;
      // Keep what it said, then run the lookups and hand the results back.
      phase = 'looking';
      const results: LookupResult[] = [];
      for (const l of lookups) {
        doing = l.tool === 'read' ? `Reading “${l.page}”` : l.tool === 'search' ? `Searching for “${l.query}”` : l.tool === 'find_wiki' ? `Finding the ${l.series} wiki` : l.tool === 'web' ? `Searching the web for “${l.query}”` : `Opening ${l.url}`;
        show('');
        const r = await runLookup(l, helperAbort.signal);
        results.push(r);
        // A wiki outside Wikipedia and Fandom that worked is remembered for this story.
        if ('wiki' in l && typeof l.wiki === 'string' && !r.label.startsWith('Lookup failed') && !isKnownWiki(l.wiki)) {
          const cur = useStore.getState().chats.find((c) => c.id === chatId)?.wikis ?? [];
          if (!cur.some((w) => wikiHost(w) === wikiHost(l.wiki))) await updateChat({ wikis: [...cur, wikiAddress(l.wiki)] }, chatId);
        }
      }
      const t = await threadFor(chatId, helperId);
      const extra: HelperMessage[] = [];
      if (say.trim()) extra.push({ role: 'assistant', content: say.trim(), createdAt: Date.now() });
      extra.push({
        role: 'tool',
        content: results.map((r) => `## ${r.label}\n${r.text}`).join('\n\n'),
        lookups: results.map((r) => ({ label: r.label, sources: r.sources })),
        createdAt: Date.now(),
      });
      await saveThread({ ...t, messages: [...t.messages, ...extra] });
      doing = '';
    }
  } catch (e) {
    // Keep whatever it thought before it failed or was stopped.
    const partial = (e as JobPartial).partial;
    if (partial?.reasoning.trim()) reasoning = reasoning ? `${reasoning}\n\n${partial.reasoning}` : partial.reasoning;
    if (partial) text = partial.text || text;
    if ((e as Error).name !== 'AbortError') {
      if (reasoning.trim() && !discard) await keepThinking(chatId, helperId, text, reasoning, 'failed');
      setLive({ chatId, helperId, text: '', error: (e as Error).message });
      return;
    }
    if (discard) return setLive(undefined); // Start over
    if (!text.trim()) {
      // Stopped before it said anything: keep its thinking, if any, to read or answer from.
      if (reasoning.trim()) await keepThinking(chatId, helperId, '', reasoning, 'stopped');
      return setLive(undefined);
    }
  } finally {
    helperAbort = undefined;
  }
  const { say, changes } = splitReply(helper.research ? splitLookups(text).say : text);
  const fresh = useStore.getState().chats.find((c) => c.id === chatId) ?? chat;
  const skipped: string[] = [];
  const cards = await addSuggestions(chatId, toSuggestions(fresh, changes, 'helper', { limit: 40, skipped }));
  // Say what was left out, so nothing the Helper proposed disappears without a word.
  const note = skipped.length ? `\n\n*Not made into cards: ${skipped.join('; ')}.*` : '';
  const t = await threadFor(chatId, helperId);
  // Hit the length limit: with nothing said it ran out while thinking, else partway through writing.
  const cut = finish === 'length' ? (say || cards.length ? 'writing' : 'thinking') : undefined;
  await saveThread({
    ...t,
    messages: [...t.messages, {
      role: 'assistant',
      content: (say || (cards.length ? 'Here are my suggestions.' : cut || reasoning.trim() ? '' : '…')) + note,
      suggestionIds: cards.map((c) => c.id),
      ...(reasoning.trim() ? { reasoning } : {}),
      ...(cut ? { cut } : {}),
      createdAt: Date.now(),
    }],
  });
  const now = useStore.getState();
  const seen = now.panel === 'chat-settings' && now.panelTab === 'helper' && now.currentChatId === chatId && (now.helperId ?? helperId) === helperId;
  useStore.setState({ helperLive: undefined, helperDone: seen ? undefined : { chatId, helperId } });
}

/** Saves a reply that never got to its answer, so its thinking can be read or answered from. */
async function keepThinking(chatId: string, helperId: string, text: string, reasoning: string, cut: HelperMessage['cut']) {
  const t = await threadFor(chatId, helperId);
  await saveThread({ ...t, messages: [...t.messages, { role: 'assistant', content: splitReply(text).say, reasoning, cut, createdAt: Date.now() }] });
}

/** Whether a Helper thinks first (on models where that's optional): your choice, else on with the
 * Helper's default model and off with one you picked (usually picked for speed), and off for a Helper marked quick. */
export function helperThinks(helperId: string): boolean {
  const st = useStore.getState().settings;
  const set = st.helperThinking?.[helperId];
  return set ? set === 'on' : !st.helperModels?.[helperId] && !helpersList().find((h) => h.id === helperId)?.quick;
}
