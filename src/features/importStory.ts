// Import story: a story written elsewhere (or long ago) comes in as a chat, split into messages so it
// reads, edits and retcons like one written here. Then, optionally, three passes catch the app up:
// summaries of the older parts (so the story model knows the whole story through Story so far, not
// just the last ~25K tokens), suggested Background, tags and title, and Codex entries read part by part.
import { create } from 'zustand';
import { jobsCost, parseJson, runJob } from '../ai/jobs';
import { countWords } from '../context/length';
import { estimateTokens } from '../context/tokens';
import { repo } from '../db/db';
import { uid } from '../lib/id';
import { contextLimitFor, currentChat, newChat, updateChat, useStore } from '../store/store';
import { accept, addSuggestions } from '../store/suggestions';
import type { Chat, Message } from '../types';
import { chunkText, extractCost, resumeExtract, startExtract, stopExtract, storyEntries, useExtract } from './extract';
import { notesFit } from './helperContext';
import { transcript } from './storyText';
import { keepWordsFor, mergeIfFull, needsSummary, nextStretch, writePart } from './summary';
import { toSuggestions, type Proposal } from './updates';

export interface Piece { role: 'user' | 'assistant'; content: string }

const SCENE_BREAK = /^\s*(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:#\s*){3}|~{3,}|(?:=\s*){3,}|(?:_\s*){3,})\s*$/;
const HEADING = /^\s*(?:#{1,6}\s+\S.*|(?:chapter|part|book|act|episode|prologue|epilogue|interlude)\b[^\n]{0,80})$/i;

/** A SillyTavern chat export (.jsonl): one JSON object per line, the first being the chat's header. */
export function parseSillyTavern(text: string): Piece[] | undefined {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2 || !lines[0].startsWith('{')) return undefined;
  const out: Piece[] = [];
  for (const l of lines) {
    let o: { mes?: unknown; is_user?: unknown; is_system?: unknown };
    try {
      o = JSON.parse(l);
    } catch {
      return undefined;
    }
    if (typeof o.mes !== 'string' || o.is_system === true) continue;
    if (o.mes.trim()) out.push({ role: o.is_user ? 'user' : 'assistant', content: o.mes.trim() });
  }
  return out.length ? out : undefined;
}

/** How many paragraphs start with ">" (a common way to mark the player's own turns). */
export function markedTurns(text: string): number {
  return paragraphsOf(text).filter((p) => /^>\s?\S/.test(p)).length;
}

function paragraphsOf(text: string): string[] {
  const t = text.replace(/\r\n?/g, '\n').trim();
  // Some exports use one newline per paragraph and no blank lines.
  const blank = (t.match(/\n\s*\n/g) ?? []).length;
  const single = (t.match(/\n/g) ?? []).length;
  const sep = blank < single / 10 ? /\n/ : /\n\s*\n/;
  return t.split(sep).map((p) => p.trim()).filter(Boolean);
}

/**
 * Splits prose into story messages of about `words` words, cutting at paragraph breaks and preferring
 * scene breaks and chapter headings. With `userTurns`, paragraphs starting with ">" become your messages.
 */
export function splitStory(text: string, o: { words?: number; userTurns?: boolean } = {}): Piece[] {
  const target = o.words ?? 1000;
  const out: Piece[] = [];
  let cur: string[] = [];
  let n = 0;
  const flush = () => {
    if (cur.length) out.push({ role: 'assistant', content: cur.join('\n\n') });
    cur = [];
    n = 0;
  };
  for (const p of paragraphsOf(text)) {
    if (o.userTurns && /^>\s?\S/.test(p)) {
      flush();
      const said = p.replace(/^>\s?/, '');
      const last = out.at(-1);
      if (last?.role === 'user') last.content += `\n\n${said}`;
      else out.push({ role: 'user', content: said });
      continue;
    }
    const w = countWords(p);
    // A scene break or a chapter heading starts a new message once this one has some length.
    if ((SCENE_BREAK.test(p) && n >= target * 0.4) || (HEADING.test(p) && w <= 14 && n >= target * 0.25)) flush();
    // Don't let one message grow far past the target.
    else if (n && n + w > target * 1.5) flush();
    cur.push(p);
    n += w;
    if (n >= target && !SCENE_BREAK.test(p) && !HEADING.test(p)) flush();
  }
  flush();
  return out;
}

/** The text an import would bring in: SillyTavern turns as they are, prose split into messages. */
export function piecesFor(text: string, fileName: string, o: { words?: number; userTurns?: boolean }): Piece[] {
  if (/\.jsonl$/i.test(fileName) || /^\s*\{[^\n]*"(?:user_name|character_name|mes)"/.test(text)) {
    const st = parseSillyTavern(text);
    if (st) return st;
  }
  return splitStory(text, o);
}

/** Adds the pieces as messages to the open story when it's empty, else to a new story. Returns the story id. */
export async function importStory(pieces: Piece[], o: { title: string; source: string; into: 'current' | 'new' }): Promise<string> {
  const s = useStore.getState();
  const here = currentChat();
  const chat: Chat = o.into === 'current' && here && !s.messages.length ? here : await newChat();
  const now = Date.now();
  const msgs: Message[] = pieces.map((p, i) => ({ id: uid(), chatId: chat.id, order: i + 1, role: p.role, swipes: [{ content: p.content, createdAt: now }], activeSwipe: 0 }));
  for (const m of msgs) await repo.put('messages', m);
  if (useStore.getState().currentChatId === chat.id) useStore.setState({ messages: msgs });
  // Suggested updates start from here, not from the whole imported text.
  await updateChat({ title: o.title.trim() || chat.title, importedFrom: o.source, checkedUpTo: msgs.at(-1)?.id, wordsSinceCheck: 0 }, chat.id);
  return chat.id;
}

// ---------- Catching up: summaries, setup, Codex ----------

export type StepId = 'summary' | 'setup' | 'codex';
export interface Step { id: StepId; label: string; state: 'waiting' | 'running' | 'done' | 'error' | 'stopped'; note?: string }
interface PrepState { chatId?: string; source?: string; steps: Step[]; running: boolean; stopper?: AbortController }
export const usePrep = create<PrepState>(() => ({ steps: [], running: false }));

// Saved as it goes, so a catch-up cut short by closing the app can be continued.
const SAVED = 'catchUp';
type Saved = Pick<PrepState, 'chatId' | 'source' | 'steps'>;
const remember = () => {
  const { chatId, source, steps } = usePrep.getState();
  void repo.kvPut(SAVED, steps.length && steps.some((x) => x.state !== 'done') ? ({ chatId, source, steps } satisfies Saved) : undefined);
};
/** Steps not finished yet (stopped, failed, interrupted or not started). */
export const unfinished = (steps: Step[]) => steps.filter((x) => x.state !== 'done').map((x) => x.id);

/** At start-up: a catch-up the app closed in the middle of comes back, ready to continue. True if so. */
export async function restorePrep(): Promise<boolean> {
  const saved = await repo.kvGet<Saved>(SAVED).catch(() => undefined);
  if (!saved?.chatId || usePrep.getState().steps.length || !chatOf(saved.chatId)) return false;
  const steps = saved.steps.map((x) => (x.state === 'running' ? { ...x, state: 'stopped' as const, note: 'Cut short when the app closed. What was done is kept.' } : x));
  usePrep.setState({ chatId: saved.chatId, source: saved.source, steps, running: false });
  return unfinished(steps).length > 0;
}

/** Puts the catch-up list away (Import another). */
export function clearPrep() {
  usePrep.setState({ steps: [], chatId: undefined, source: undefined });
  void repo.kvPut(SAVED, undefined);
}

/** Runs the steps that didn't finish, on the story as it is now. */
export async function continuePrepare() {
  const { chatId, source, steps } = usePrep.getState();
  const left = unfinished(steps);
  if (!chatId || !left.length) return;
  const text = transcript(await messagesOf(chatId));
  await prepareImported(chatId, left, text, source ?? 'Imported story', steps);
}

const LABEL: Record<StepId, string> = {
  summary: 'Summarise the older parts',
  setup: 'Suggest Background, tags and title',
  codex: 'Find Codex entries',
};
const setStep = (id: StepId, p: Partial<Step>) => {
  usePrep.setState((s) => ({ steps: s.steps.map((x) => (x.id === id ? { ...x, ...p } : x)) }));
  remember();
};
const chatOf = (id: string) => useStore.getState().chats.find((c) => c.id === id);
const messagesOf = async (id: string) => (useStore.getState().currentChatId === id ? useStore.getState().messages : repo.messages(id));
const aborted = (e: unknown) => (e as Error)?.name === 'AbortError';

/** Runs the chosen catch-up steps in order. `text` is the whole story, for the Codex pass. */
export async function prepareImported(chatId: string, steps: StepId[], text: string, source: string, earlier: Step[] = []) {
  if (usePrep.getState().running) return;
  const stopper = new AbortController();
  // Continuing: steps already done stay listed as done.
  const listed = earlier.length ? earlier.map((x) => (steps.includes(x.id) ? { ...x, state: 'waiting' as const, note: undefined } : x)) : steps.map((id) => ({ id, label: LABEL[id], state: 'waiting' as const }));
  usePrep.setState({ chatId, source, running: true, stopper, steps: listed });
  remember();
  try {
    for (const id of steps) {
      if (stopper.signal.aborted) {
        setStep(id, { state: 'stopped', note: 'Not started.' });
        continue;
      }
      setStep(id, { state: 'running' });
      try {
        const note = id === 'summary' ? await catchUpSummary(chatId, stopper.signal) : id === 'setup' ? await suggestSetup(chatId, stopper.signal) : await findCodex(chatId, text, source);
        setStep(id, { state: stopper.signal.aborted ? 'stopped' : 'done', note });
      } catch (e) {
        setStep(id, aborted(e) ? { state: 'stopped', note: 'Stopped. What was done so far is kept.' } : { state: 'error', note: (e as Error).message });
      }
    }
  } finally {
    usePrep.setState({ running: false, stopper: undefined });
  }
}

export function stopPrepare() {
  usePrep.getState().stopper?.abort();
  if (useExtract.getState().run?.running) stopExtract();
}

/** Summarises the oldest stretch, again and again, until the rest of the story fits the context. */
export async function catchUpSummary(chatId: string, signal?: AbortSignal): Promise<string> {
  let parts = 0;
  let words = 0;
  const all = (await messagesOf(chatId)).length;
  for (let i = 0; i < 200; i++) {
    if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
    const chat = chatOf(chatId);
    const msgs = await messagesOf(chatId);
    if (!chat || !needsSummary(chat, msgs)) break;
    const stretch = nextStretch(msgs, keepWordsFor(contextLimitFor(chat)));
    if (!stretch.length) break;
    const done = msgs.findIndex((m) => m.id === stretch.at(-1)!.id) + 1;
    setStep('summary', { note: `Part ${parts + 1}: messages up to ${done} of ${all}…` });
    const part = await writePart(chat, stretch, signal, true);
    const n = countWords(transcript(stretch));
    const [card] = await addSuggestions(chatId, [{ source: 'summary', target: { kind: 'summary', part }, before: '', after: part.text, reason: `Imported story: covers ${stretch.length} messages (about ${n.toLocaleString()} words).` }]);
    await accept(card.id);
    await mergeIfFull(chatId, true);
    parts++;
    words += n;
  }
  return parts
    ? `${parts} summary part${parts === 1 ? '' : 's'} covering about ${words.toLocaleString()} words. The rest is sent word for word. Read or edit them under Setup, Auto-summary.`
    : 'Not needed: the whole story fits in the context.';
}

/** Roughly what each catch-up step costs when paying per token, before the story is imported; undefined on a flat plan. */
export function catchUpCost(chat: Chat | undefined, text: string, sumParts: number): Record<StepId, number | undefined> {
  const words = countWords(text);
  const perWord = estimateTokens(text) / Math.max(1, words);
  const NOTES = 1500; // the instructions, and the notes sent along
  return {
    summary: jobsCost('summary', chat, Array.from({ length: sumParts }, () => ({ prompt: NOTES + 4000 * perWord, reply: 900 }))),
    setup: jobsCost('helper', chat, [{ prompt: NOTES + Math.min(words, 6000) * perWord + sumParts * 450, reply: 2000 }]),
    codex: extractCost(chat, chunkText(text)),
  };
}

const SETUP = `You set up a story that was just imported into a fiction co-writing tool, so the AI writer can pick it up where it left off. You get the tool's current notes, a summary of the story so far and its most recent part.
Propose:
- "background": the always-sent notes. Premise and setting, the main characters in a line or two each (who they are, how they relate now), point of view and tense, tone and style as they show in the prose. Keep it under about 350 words. Don't retell the plot (the summary covers it) and don't repeat what the Codex entries already say. If there is a Background already, give a full revised version that keeps everything in it that is still right.
- "tags": 3 to 8 short tags for genre, tone and content (e.g. fantasy, slow burn, explicit).
- "title": a title, only if the current one looks like a file name or placeholder.
Only state what the text shows; never invent. If a Canon updates note is present, it is newer than the story: follow it where they differ.
Reply with JSON only: {"suggestions":[{"type":"background","text":"…","reason":"…"},{"type":"tags","tags":["…"]},{"type":"title","text":"…"}]}`;

/** One Helper-model pass over the summary and the latest part: Background, tags and title as cards. */
export async function suggestSetup(chatId: string, signal?: AbortSignal): Promise<string> {
  const chat = chatOf(chatId);
  if (!chat) return 'No story.';
  const msgs = (await messagesOf(chatId)).filter((m) => m.role !== 'system');
  const summary = (chat.summary ?? []).map((p) => p.text.trim()).join('\n\n');
  // The newest ~6,000 words, whole messages.
  const recent: Message[] = [];
  let w = 0;
  for (const m of [...msgs].reverse()) {
    if (w > 6000 && recent.length) break;
    recent.unshift(m);
    w += countWords(m.swipes[m.activeSwipe]?.content ?? '');
  }
  const material = `${summary ? `## Story so far (summary of the earlier parts)\n${summary}\n\n` : ''}## Most recent part of the story\n${transcript(recent)}`;
  const res = await runJob({
    job: 'helper',
    chat,
    label: 'Suggesting setup for the imported story',
    temperature: 0.4,
    signal,
    messages: [],
    fit: notesFit({
      head: SETUP, chat, codex: 'names', reply: 2000, replyFloor: 1200,
      parts: { background: [90, 1e9], canon: [80, 2000], codex: [40, 1500], tags: [30, 0], steering: [20, 0], outline: [20, 0], system: [10, 0], styles: [5, 0] },
      material: { label: 'The imported story', text: material, keep: 85, floor: 4000 },
      task: `The story's current title is "${chat.title}". Suggest its setup.`,
    }),
  });
  const props = parseJson<{ suggestions?: Proposal[] }>(res.text)?.suggestions ?? [];
  const cards = toSuggestions(chatOf(chatId) ?? chat, props.filter((p) => p && ['background', 'tags', 'title'].includes(p.type)), 'import');
  const made = await addSuggestions(chatId, cards);
  return made.length ? `${made.length} suggestion${made.length === 1 ? '' : 's'} waiting in Suggestions.` : 'Nothing to suggest: the setup already covers it.';
}

/** The Codex pass: the existing extractor, part by part; results are listed to add one by one. */
async function findCodex(chatId: string, text: string, source: string): Promise<string> {
  // A run for this story that stopped partway carries on from where it got to.
  const was = useExtract.getState().run;
  if (was && was.chatId === chatId && !was.running && was.left) await resumeExtract();
  else await startExtract(chatId, source, text);
  const run = useExtract.getState().run;
  if (run?.note && !run.found.length) return run.note;
  return `${run?.found.length ?? 0} entries found (new ones, and new facts for entries you have). Add the ones you want below.`;
}

/** Whether the Codex pass is worth offering by default: not when a lorebook is already attached. */
export const hasCodex = (chat: Chat | undefined) => !!chat && storyEntries(chat).length > 0;
