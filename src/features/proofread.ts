// Proofread: checks a passage (or the whole story, a chunk at a time) against the story's notes
// and the story around it, and offers each problem as a correction card.
//
// What it checks, in order: continuity with the Codex, Background and Canon updates (a character's
// hair colour, eyes, age, names, relationships...), continuity with the story so far (events, who
// is where, what people know), then spelling and grammar (your own messages, and the
// pre-publishing pass), then how well the prose follows the story's Style modules.
//
// The notes are sized to the Proofread model's own window by the shared budgeter, so the Codex
// entries for everyone in the passage are sent whole (entries are matched by name as well as by
// trigger word), and every Codex entry is sent when there's room: a detail can contradict an entry
// whose trigger word isn't in the passage.
import { budget, type Section } from '../ai/budget';
import { jobsCost, parseJson, runJob, type JobProgress } from '../ai/jobs';
import { locate } from '../components/messageHooks';
import { matchKey } from '../context/codex';
import { countWords } from '../context/length';
import { estimateTokens } from '../context/tokens';
import type { WireMessage } from '../providers/openai';
import { updateChat, useStore } from '../store/store';
import { addSuggestions } from '../store/suggestions';
import { activeSwipe, type Chat, type CodexEntry, type Message } from '../types';
import { create } from 'zustand';
import { codexScore } from './helperContext';
import { messagesOf, storyAround, type NewSuggestion } from './rewrite';
import { setupParts } from './storyText';

const ALL = 1e9;

/** One problem as the model reports it. */
export interface ProofIssue {
  type?: string;
  quote: string;
  problem: string;
  fix: string;
  /** Which message the quote is from, when the passage runs over several. */
  message?: number;
}

/** A stretch of one message. */
export interface Span {
  messageId: string;
  from: number;
  to: number;
}

export interface ProofreadOptions {
  /** The pre-publishing pass: spelling, grammar, punctuation and typos in every message too. */
  thorough?: boolean;
  /** Suggest changes that bring the prose in line with the story's Style modules (default: on when any are). */
  style?: boolean;
  /** Something extra to check, typed by the person (the Rewrite box's text). */
  focus?: string;
  signal?: AbortSignal;
  label?: string;
  /** Where a whole-story run is, for the progress line ("message 3 of 12, part 2 of 3"). */
  step?: string;
}

// ---------- progress, so a slow check doesn't look stuck ----------

export interface ProofLive {
  chatId: string;
  messageId: string;
  phase: JobProgress['phase'] | 'queued';
  /** The model's thinking so far. */
  thoughts: string;
  startedAt: number;
  step?: string;
}

/** The check running now, and the thinking of the last one (kept until the next, not saved). */
export const useProofLive = create<{ live?: ProofLive; last?: { chatId: string; messageId: string; thoughts: string; cards: number; at: number } }>(() => ({}));

// ---------- reading the reply ----------

/** Top-level {...} objects in text, read even when the reply was cut off part-way through the list. */
function objectsIn(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}' && depth > 0) {
      depth--;
      if (depth === 0) out.push(text.slice(start, i + 1));
    }
  }
  return out;
}

/**
 * The issues in a Proofread reply: the JSON asked for, a bare list, or (when the reply was cut off
 * or wrapped in chatter) every complete issue that can be read. Undefined if nothing could be read.
 */
export function parseIssues(text: string): ProofIssue[] | undefined {
  const ok = (x: unknown): x is ProofIssue => !!x && typeof (x as ProofIssue).quote === 'string' && typeof (x as ProofIssue).fix === 'string';
  const whole = parseJson<{ issues?: unknown[] } | unknown[]>(text);
  if (Array.isArray(whole)) return whole.filter(ok);
  if (whole && Array.isArray(whole.issues)) return whole.issues.filter(ok);
  const body = text.replace(/^[\s\S]*?"issues"\s*:\s*\[/, '');
  const found: ProofIssue[] = [];
  for (const o of objectsIn(body)) {
    try {
      const x = JSON.parse(o);
      if (ok(x)) found.push(x);
    } catch {
      /* skip a broken one */
    }
  }
  if (found.length) return found;
  if (/"issues"\s*:\s*\[\s*\]/.test(text) || /^\s*(no (problems|issues|errors)|none)\b/i.test(text)) return [];
  return undefined;
}

// ---------- finding the quote ----------

/** Curly quotes, dashes and odd spaces as their plain forms, one character for one so positions stay put. */
const plain = (s: string) => s.replace(/[‘’‚‛′]/g, "'").replace(/[“”„‟″]/g, '"').replace(/[‐‑‒–—―]/g, '-').replace(/[   ]/g, ' ');

/** Where a quote sits in content[from, to): exactly, then with Markdown marks, then ignoring curly quotes and dashes (nearest to `near` wins). */
export function findInRange(content: string, quote: string, from: number, to: number, near = from): { from: number; to: number } | undefined {
  const q = quote.trim();
  if (!q) return;
  // Models sometimes wrap the quote in quotation marks that aren't in the text.
  const bare = q.replace(/^["'“‘]+|["'”’]+$/g, '').trim();
  const part = content.slice(from, to);
  const at0 = Math.max(0, near - from);
  for (const [src, needle] of [[part, q], [part, bare], [plain(part), plain(q)], [plain(part), plain(bare)]] as const) {
    if (!needle) continue;
    const next = src.indexOf(needle, at0);
    const at = next >= 0 ? next : src.indexOf(needle);
    if (at >= 0) return { from: from + at, to: from + at + needle.length };
    const r = locate(src, needle, at0);
    if (r) return { from: from + r.from, to: from + r.to };
  }
  return undefined;
}

// ---------- what the model sees ----------

/** Words that name a Codex entry: its trigger words, its name, and the parts of a full name ("Mara" for "Mara Voss"). */
function nameWords(name: string): string[] {
  const parts = name.split(/[\s,()]+/).filter((w) => w.length > 2 && /^\p{Lu}/u.test(w) && !/^(The|And|Of|Mr|Mrs|Ms|Dr|Sir|Lady|Lord)\.?$/.test(w));
  return [name, ...parts];
}

/** How much a Codex entry matters to this passage: named in it, then named just before it, then anywhere earlier. */
export function proofCodexScore(item: { name: string; keys: string[]; always?: boolean }, passage: string, before: string): number {
  if (item.always) return 2000;
  if (!item.name && !item.keys.length) return 0;
  const words = { name: '', keys: [...item.keys, ...nameWords(item.name)] };
  const inPassage = !!matchKey({ keys: words.keys } as CodexEntry, passage);
  return (inPassage ? 1000 : 0) + codexScore(words, '', before.slice(-4000), before) + 1;
}

export interface ProofRequest {
  head: string;
  sections: Section[];
  task: string;
  reply: number;
}

/** The instructions: what to check and how to answer. */
export function proofHead(o: { grammar: boolean; thorough: boolean; style: boolean; styleMax: number; focus?: boolean; several?: boolean }): string {
  const steps = [
    `Continuity with the notes. For every character, place and object in the passage, find its Codex entry (and the Background, Canon updates and summary) and compare every concrete detail the passage states with it: appearance (hair colour and style, eye colour, height, build, scars, tattoos, clothing), age, names, nicknames and titles, pronouns, species, relationships, job or rank, abilities, possessions, where they live or come from, what they know. Any mismatch is an error, even a small one such as the wrong hair or eye colour. Canon updates are newer than everything else and win where they disagree.`,
    `Continuity with the story. Compare the passage with the story before and after it and the summary of earlier events: who is present and where, what already happened (or hasn't yet), injuries and deaths, time of day and how much time has passed, weather, objects that were lost, broken, given away or moved, what a character has or hasn't been told, promises and plans, and anything stated earlier that the passage now says differently.`,
  ];
  if (o.grammar) steps.push(`Spelling, grammar, punctuation and typos (doubled or missing words).${o.thorough ? " This is the final check before publishing, so be thorough, but leave deliberate style alone (dialect in dialogue, fragments, the author's punctuation habits)." : ''}`);
  if (o.focus) steps.push('The author\'s own note (after the passage): check whatever it asks about with extra care, and report every place the passage goes against it.');
  if (o.style)
    steps.push(`Style. The Style modules in the notes are the author's own instructions for how the prose should read (tense, point of view, tone, pacing, sentence rhythm, what to show or avoid, words or habits to cut). Find up to ${o.styleMax} places where the passage clearly goes against one of them, and rewrite just that stretch (one or two sentences) so it follows the module while saying the same thing and keeping the facts. Pick the clearest, most useful ones; don't rewrite whole paragraphs or change what happens.`);
  return `You are a careful continuity editor and proofreader for a work of fiction. You check ONE passage (given last, in the person's message) against the story's notes and the story around it.${o.several ? ' The passage runs over several messages, each inside <message n="…"> marks; check all of them, against each other too.' : ''}

Work through these checks in order:
${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}

Only report a detail the passage actually states that disagrees with a source (or a real error); don't flag things the notes simply don't mention, and don't report the same problem twice.${o.style ? '' : ' Ignore style and taste.'}

Reply with JSON only, no other text:
{"issues":[{"type":"continuity|grammar${o.style ? '|style' : ''}",${o.several ? '"message":<the n of the message the quote is in>,' : ''}"quote":"<text copied exactly from the passage: the shortest stretch that holds the problem, a few words up to one sentence>","problem":"<one sentence: what's wrong and where the right version comes from, e.g. Codex (Mara): her hair is black>","fix":"<the replacement for the quote>"}]}
List continuity problems first. If there are no problems, reply {"issues":[]}.`;
}

/** Proofread's priorities: the Codex, Canon and Background stay whole longest; then the story before; style modules when they're being checked. */
export function proofSections(chat: Chat, a: { passage: string; before: string; after: string; summary: string }, style: boolean): Section[] {
  const keep: Record<string, [number, number]> = {
    canon: [96, ALL], codex: [94, 3000], background: [92, ALL], styles: style ? [88, ALL] : [0, 0], outline: [50, 600], steering: [45, 600], tags: [20, 0], system: [15, 0],
  };
  const out: Section[] = [];
  for (const p of setupParts(chat, { codex: 'full', summary: false, stylesOff: false })) {
    const k = keep[p.id];
    if (!k || (p.id === 'styles' && !style)) continue;
    if (p.items)
      out.push({ id: p.id, label: 'Codex entries (the story\'s facts; check every detail against these)', keep: k[0], floor: k[1], items: p.items.filter((i) => i.name).map((i) => ({ text: i.text, short: i.name, score: proofCodexScore(i, a.passage, a.before) })) });
    else out.push({ id: p.id, label: p.id === 'styles' ? 'Style modules switched on (how the prose should read)' : p.label, text: p.text, keep: k[0], floor: k[1] });
  }
  if (a.summary.trim()) out.push({ id: 'summary', label: 'Earlier story (summary of what happened before the story below)', text: a.summary, keep: 75, floor: 2000, keepEnd: 'end' });
  out.push({ id: 'before', label: 'Story before the passage', text: a.before.trim() || '(start of story)', keep: 80, floor: 2500, keepEnd: 'end' });
  out.push({ id: 'after', label: 'Story after the passage', text: a.after.trim() || '(end of story so far)', keep: 35, floor: 400, keepEnd: 'start' });
  return out;
}

/** Whether the story has Style modules switched on to check against. */
export function stylesOn(chat: Chat): boolean {
  if (chat.stylesOff) return false;
  return (useStore.getState().settings.styles ?? []).some((m) => chat.styleIds?.includes(m.id) && m.text.trim());
}

const KIND_LABEL: Record<string, string> = { continuity: 'Continuity', grammar: 'Grammar', style: 'Style' };
const kindOf = (t?: string) => (t && /style/i.test(t) ? 'style' : t && /grammar|spell|typo|punct/i.test(t) ? 'grammar' : 'continuity');

/** Turns issues into cards for content[from, to): located, in reading order, without overlaps; style ones capped. */
export function issueCards(issues: ProofIssue[], content: string, from: number, to: number, o: { messageId: string; swipe: number; max: number; styleMax: number }): NewSuggestion[] {
  const placed: { r: { from: number; to: number }; it: ProofIssue; kind: string }[] = [];
  let styles = 0;
  let cursor = from;
  // Continuity first, so a cap or an overlap never pushes out a real error for a style tweak.
  const order = [...issues].sort((x, y) => Number(kindOf(x.type) === 'style') - Number(kindOf(y.type) === 'style'));
  for (const it of order) {
    if (placed.length >= o.max) break;
    if (!it.quote?.trim() || typeof it.fix !== 'string' || it.fix.trim() === it.quote.trim()) continue;
    const kind = kindOf(it.type);
    if (kind === 'style' && styles >= o.styleMax) continue;
    const r = findInRange(content, it.quote, from, to, cursor);
    if (!r || placed.some((p) => r.from < p.r.to && p.r.from < r.to)) continue;
    if (kind === 'style') styles++;
    else cursor = r.to;
    placed.push({ r, it, kind });
  }
  placed.sort((x, y) => x.r.from - y.r.from);
  return placed.map(({ r, it, kind }) => {
    const before = content.slice(r.from, r.to);
    // Keep the spacing the quote had around it when the model trimmed it from the fix.
    const lead = before.match(/^\s*/)![0];
    const trail = before.match(/\s*$/)![0];
    const after = lead + it.fix.trim() + trail;
    return { source: 'proofread', target: { kind: 'passage', messageId: o.messageId, swipe: o.swipe, from: r.from, to: r.to }, before, after, reason: `${KIND_LABEL[kind]}: ${(it.problem ?? '').trim() || 'Suggested fix.'}` } satisfies NewSuggestion;
  });
}

/** The message each issue is in: the one the model named, if the quote is there, else the first that has it. */
export function sortIssues(issues: ProofIssue[], texts: string[]): ProofIssue[][] {
  const out: ProofIssue[][] = texts.map(() => []);
  for (const it of issues) {
    const has = (i: number) => !!texts[i] && !!it.quote?.trim() && !!findInRange(texts[i], it.quote, 0, texts[i].length);
    const said = Number(it.message) - 1;
    const at = has(said) ? said : texts.findIndex((_, i) => has(i));
    if (at >= 0) out[at].push(it);
  }
  return out;
}

/** What the model sees of the passage: the text, or each message in its own marks when it runs over several. */
const passageText = (texts: string[]) => (texts.length > 1 ? texts.map((t, i) => `<message n="${i + 1}">\n${t.trim()}\n</message>`).join('\n') : texts[0].trim());

const replyRoom = (words: number) => Math.max(1500, Math.min(4000, Math.round(words * 2) + 800));
const BEFORE_WORDS = 6000;
const AFTER_WORDS = 600;

/** Proofreads a message, or part of one, and adds the problems as cards. Returns how many. */
export async function proofread(chatId: string, messageId: string, range?: { from: number; to: number }, o: ProofreadOptions = {}): Promise<number> {
  const m = (await messagesOf(chatId)).find((x) => x.id === messageId);
  return m ? proofreadSpans(chatId, [{ messageId, from: range?.from ?? 0, to: range?.to ?? activeSwipe(m).content.length }], o) : 0;
}

/** Proofreads one stretch of story, which may run over a few messages in a row, in one request. */
async function proofreadSpans(chatId: string, spans: Span[], o: ProofreadOptions): Promise<number> {
  const chat = useStore.getState().chats.find((c) => c.id === chatId);
  const msgs = await messagesOf(chatId);
  // A message deleted since the run was planned drops out.
  const parts = spans.flatMap((s) => {
    const m = msgs.find((x) => x.id === s.messageId);
    return m ? [{ ...s, m, content: activeSwipe(m).content }] : [];
  });
  if (!chat || !parts.length) return 0;
  const first = parts[0];
  const end = parts[parts.length - 1];
  // Progress shows on the last message: the reply, when a short message of yours is checked with it.
  const messageId = end.messageId;
  const texts = parts.map((p) => p.content.slice(p.from, p.to));
  // Plenty of the story before: the budgeter cuts it to the model's window, oldest first.
  const around = await storyAround(chat, first.messageId, first.from, first.to, { beforeWords: BEFORE_WORDS, afterWords: AFTER_WORDS, end: { id: end.messageId, to: end.to } });
  const a = { ...around, passage: passageText(texts) };
  const grammar = parts.some((p) => p.m.role === 'user') || !!o.thorough;
  const style = (o.style ?? true) && stylesOn(chat);
  const styleMax = o.thorough ? 4 : 6;
  const focus = o.focus?.trim();
  const head = proofHead({ grammar, thorough: !!o.thorough, style, styleMax, focus: !!focus, several: parts.length > 1 });
  const sections = proofSections(chat, a, style);
  const task = `# THE PASSAGE TO CHECK\n<passage>\n${a.passage}\n</passage>\n\n${focus ? `# The author's note: also check this\n${focus}\n\n` : ''}Check this passage now, against the Codex entries, the other notes and the story around it. Reply with the JSON only.`;
  const want = replyRoom(countWords(a.passage));
  const fit = (limit: number | undefined, scale: number): { messages: WireMessage[]; maxTokens: number; error?: string } => {
    const b = budget({ head, sections, turns: [{ role: 'user', content: task }], keepTurns: 1, reply: { want, floor: 900 }, limit, scale });
    return { messages: [{ role: 'system', content: b.system }, ...b.turns], maxTokens: b.reply, error: b.error };
  };
  let issues: ProofIssue[] | undefined;
  let reply = '';
  // Thinking from every try, shown live and kept for "Its thinking" afterwards.
  let thoughts = '';
  const live: ProofLive = { chatId, messageId, phase: 'queued', thoughts: '', startedAt: Date.now(), step: o.step };
  let painted = 0;
  const paint = (force = false) => {
    if (!force && Date.now() - painted < 400) return;
    painted = Date.now();
    useProofLive.setState({ live: { ...live } });
  };
  paint(true);
  try {
    // One more try if the reply can't be read (cut off, or the model chatted instead of answering in JSON).
    for (let tries = 0; issues === undefined && tries < 2; tries++) {
      const earlier = thoughts;
      const res = await runJob({
        job: 'proofread', chat, label: o.label ?? 'Proofreading', signal: o.signal, fit, messages: [], temperature: tries ? 0 : 0.2,
        onProgress: (p) => {
          const changed = p.phase !== live.phase;
          live.phase = p.phase;
          if (p.thoughts !== undefined) live.thoughts = earlier ? `${earlier}\n\n${p.thoughts}` : p.thoughts;
          paint(changed);
        },
      });
      if (res.reasoning.trim()) thoughts = earlier ? `${earlier}\n\n${res.reasoning}` : res.reasoning;
      live.thoughts = thoughts;
      reply = res.text;
      issues = parseIssues(res.text);
      if (issues === undefined && !res.text.trim() && res.reasoning.trim() && tries) throw new Error('The Proofread model spent its whole reply thinking and gave no answer. Try again, or pick another model for Proofread in Settings.');
    }
  } finally {
    thoughts = thoughts || live.thoughts;
    useProofLive.setState({ live: undefined, ...(thoughts.trim() ? { last: { chatId, messageId, thoughts, cards: 0, at: Date.now() } } : {}) });
  }
  if (issues === undefined) throw new Error(`The Proofread model's answer couldn't be read${reply ? `: "${reply.slice(0, 80).replace(/\s+/g, ' ')}${reply.length > 80 ? '…' : ''}"` : ''}. Try again, or pick another model for Proofread in Settings.`);
  const cards = sortIssues(issues, texts).flatMap((list, i) => issueCards(list, parts[i].content, parts[i].from, parts[i].to, { messageId: parts[i].messageId, swipe: parts[i].m.activeSwipe, max: o.thorough ? 30 : 16, styleMax }));
  const added = (await addSuggestions(chatId, cards)).length;
  const last = useProofLive.getState().last;
  if (last?.messageId === messageId && last.chatId === chatId) useProofLive.setState({ last: { ...last, cards: added } });
  return added;
}

// ---------- Whole story, before publishing ----------

/** Longest stretch sent in one request; longer messages are split at paragraph breaks. */
const PROOF_CHUNK_WORDS = 1200;

/** Splits a message into ranges of at most ~PROOF_CHUNK_WORDS, ending at paragraph breaks. */
export function proofChunks(text: string, maxWords = PROOF_CHUNK_WORDS): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  let from = 0;
  let words = 0;
  const re = /\n\s*\n/g;
  let last = 0;
  for (let m = re.exec(text); ; m = re.exec(text)) {
    const end = m ? m.index : text.length;
    words += countWords(text.slice(last, end));
    if (words >= maxWords || !m) {
      if (text.slice(from, end).trim()) out.push({ from, to: end });
      from = m ? m.index + m[0].length : text.length;
      words = 0;
    }
    if (!m) break;
    last = m.index + m[0].length;
  }
  return out;
}

/** A short fingerprint of a message's text, so unchanged messages are skipped on the next run. */
export function textHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

export interface StoryProof {
  chatId: string;
  done: number;
  total: number;
  cards: number;
  startedAt: number;
  running: boolean;
  note?: string;
}

let proofAbort: AbortController | undefined;
export const stopStoryProofread = () => proofAbort?.abort();

/**
 * Where a part of a message (cut when the run started) sits in its text now: the same words near
 * where they were, else the nth part of the text as it is now. Exported for tests.
 */
export function placeChunk(now: string, piece: string, was: number, n: number): { from: number; to: number } {
  const near = now.indexOf(piece, Math.max(0, was - 2000));
  const at = near >= 0 ? near : now.indexOf(piece);
  if (at >= 0) return { from: at, to: at + piece.length };
  const parts = proofChunks(now);
  return parts[Math.min(n, parts.length - 1)] ?? { from: 0, to: now.length };
}

/** A part of a message to check: the nth of its parts, and whether it's the last (then the message is done). */
export interface ProofPiece extends Span {
  n: number;
  text: string;
  words: number;
  last: boolean;
}

/** The most words checked in one request when messages are put together. */
const PROOF_BATCH_WORDS = 1500;
/** A stretch this short always goes with what follows: the story and notes sent along cost far more than it does. */
const PROOF_SHORT_WORDS = 300;

/**
 * What a whole-story run checks, one request a batch. Every request carries the story before it and
 * the notes, so a short message (often yours, before a reply) goes with the ones after it instead
 * of in a request of its own. Only messages next to each other in the story are put together.
 */
export function proofBatches(all: Message[], include: 'story' | 'all', checked: Record<string, string> = {}): ProofPiece[][] {
  const out: ProofPiece[][] = [];
  let cur: ProofPiece[] = [];
  let words = 0;
  const flush = () => {
    if (cur.length) out.push(cur);
    cur = [];
    words = 0;
  };
  for (const m of all) {
    const text = activeSwipe(m).content;
    if (m.role === 'system' || !text.trim()) continue;
    if ((include === 'story' && m.role !== 'assistant') || checked[m.id] === textHash(text)) {
      flush(); // the messages on either side of it don't follow on from each other
      continue;
    }
    const ranges = proofChunks(text);
    ranges.forEach((r, n) => {
      const piece: ProofPiece = { ...r, messageId: m.id, n, text: text.slice(r.from, r.to), words: countWords(text.slice(r.from, r.to)), last: n === ranges.length - 1 };
      // Two parts of one message stay apart: a fix in the first moves the second.
      if (cur.at(-1)?.messageId === m.id || (words >= PROOF_SHORT_WORDS && words + piece.words > PROOF_BATCH_WORDS)) flush();
      cur.push(piece);
      words += piece.words;
    });
  }
  flush();
  return out;
}

/** Roughly what a run costs when paying per token; undefined on a flat plan, or when the model's price isn't known. */
export function proofStoryCost(chat: Chat, all: Message[], include: 'story' | 'all', fromStart = false): number | undefined {
  if (jobsCost('proofread', chat, []) === undefined) return undefined;
  const batches = proofBatches(all, include, fromStart ? {} : chat.proofChecked);
  const style = stylesOn(chat);
  const head = proofHead({ grammar: true, thorough: true, style, styleMax: 4 });
  const notes = proofSections(chat, { passage: '', before: '', after: '', summary: '' }, style).map((s) => s.text ?? s.items?.map((i) => i.text).join('\n') ?? '').join('\n');
  const fixed = estimateTokens(head) + estimateTokens(notes);
  // How much story comes before each message, in characters (a word is about 5.7 with its space).
  const start = new Map<string, number>();
  let at = 0;
  for (const m of all) {
    start.set(m.id, at);
    at += activeSwipe(m).content.length;
  }
  const tokens = (words: number) => estimateTokens(' '.repeat(Math.round(words * 5.7)));
  const summary = estimateTokens((chat.summary ?? []).map((p) => p.text).join('\n'));
  return jobsCost('proofread', chat, batches.map((b) => {
    const words = b.reduce((n, p) => n + p.words, 0);
    const before = (start.get(b[0].messageId) ?? 0) + b[0].from;
    const shown = Math.min(BEFORE_WORDS * 5.7, before);
    return { prompt: fixed + tokens(shown / 5.7 + AFTER_WORDS + words) + (before > shown ? summary : 0) + 150, reply: replyRoom(words) };
  }));
}

/**
 * Proofreads every message (or only the AI's), up to about 1,500 words at a time, as cards.
 * Messages checked before and unchanged since are skipped, so a stopped run picks up where it was.
 */
export async function proofreadStory(chatId: string, include: 'story' | 'all', fromStart = false) {
  const s = useStore.getState();
  const chat = s.chats.find((c) => c.id === chatId);
  if (!chat || s.storyProof?.running) return;
  const checked = fromStart ? {} : { ...(chat.proofChecked ?? {}) };
  const batches = proofBatches(await messagesOf(chatId), include, checked);
  const total = new Set(batches.flat().map((p) => p.messageId)).size;
  const show = (p: Partial<StoryProof>) => {
    const cur = useStore.getState().storyProof;
    useStore.setState({ storyProof: { chatId, done: 0, total, cards: 0, startedAt: Date.now(), running: true, ...cur, ...p } as StoryProof });
  };
  useStore.setState({ storyProof: undefined });
  show({ startedAt: Date.now() });
  proofAbort = new AbortController();
  let cards = 0;
  let done = 0;
  try {
    for (const batch of batches) {
      if (proofAbort.signal.aborted) throw new DOMException('Stopped', 'AbortError');
      // A fix accepted meanwhile moves the text after it: find each part where it is now.
      const now = await messagesOf(chatId);
      const spans = batch.flatMap((p) => {
        const m = now.find((x) => x.id === p.messageId);
        return m ? [{ messageId: p.messageId, ...placeChunk(activeSwipe(m).content, p.text, p.from, p.n) }] : [];
      });
      const finished = batch.filter((p) => p.last);
      const step = `${batch.length > 1 ? `messages ${done + 1} to ${done + batch.length}` : `message ${done + 1}`} of ${total}${batch.length === 1 && !(batch[0].n === 0 && batch[0].last) ? `, part ${batch[0].n + 1}` : ''}`;
      cards += await proofreadSpans(chatId, spans, { thorough: true, signal: proofAbort.signal, label: `Proofreading the story (${step})`, step });
      const after = await messagesOf(chatId);
      for (const p of finished) {
        const m = after.find((x) => x.id === p.messageId);
        if (m) checked[p.messageId] = textHash(activeSwipe(m).content);
      }
      done += finished.length;
      show({ cards, done });
      // Saved as it goes, so closing the app or stopping keeps the progress.
      if (finished.length) await updateChat({ proofChecked: checked }, chatId);
    }
    show({ running: false, note: total ? undefined : 'Every message was already checked and hasn\'t changed since.' });
  } catch (e) {
    show({ running: false, note: (e as Error).name === 'AbortError' ? 'Stopped. Run it again to carry on from here.' : (e as Error).message });
  } finally {
    proofAbort = undefined;
  }
}
