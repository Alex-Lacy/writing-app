// "Extract from any file or text": the Helper model reads a document (a past story, notes, an odd
// lorebook export) in parts and proposes Codex entries. Mentions across parts merge into one entry,
// and anything already in the story's Codex comes back as an addition to that entry.
import { jobsCost, runJob, parseJson, type JobProgress } from '../ai/jobs';
import { estimateTokens } from '../context/tokens';
import { newEntry, ownBook, upsertEntry } from '../store/codexStore';
import { create } from 'zustand';
import { useStore } from '../store/store';
import { repo } from '../db/db';
import { unzip } from '../lib/zip';
import type { Chat, CodexEntry } from '../types';
import { sameName } from './lorebook';

export interface Found {
  entry: CodexEntry;
  category: string;
  /** The Codex entry this adds to, when the name matches one the story already has. */
  existing?: { bookId: string; entryId: string };
}

/** Plain text from a .txt/.md/.json/.html/.docx/.epub file. */
export async function readSource(f: File): Promise<string> {
  const ext = f.name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'docx' || ext === 'epub') {
    const files = await unzip(await f.arrayBuffer());
    const dec = new TextDecoder();
    if (ext === 'docx') {
      const xml = files.get('word/document.xml');
      if (!xml) throw new Error("Couldn't find the text in this .docx.");
      return paragraphs(new DOMParser().parseFromString(dec.decode(xml), 'application/xml'), 'w:p');
    }
    const pages = [...files].filter(([n]) => /\.x?html?$/i.test(n));
    return pages.map(([, b]) => htmlText(dec.decode(b))).filter(Boolean).join('\n\n');
  }
  const text = await f.text();
  if (ext === 'html' || ext === 'htm') return htmlText(text);
  if (ext === 'json') {
    try {
      return JSON.stringify(JSON.parse(text), null, 1); // line breaks give the chunker places to cut
    } catch {
      /* not valid JSON: read it as text */
    }
  }
  return text;
}

function paragraphs(doc: Document, tag: string) {
  return [...doc.getElementsByTagName(tag)].map((p) => p.textContent?.trim() ?? '').filter(Boolean).join('\n\n');
}

function htmlText(html: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,nav').forEach((x) => x.remove());
  const blocks = paragraphs(doc, 'p');
  return blocks.length > 200 ? blocks : (doc.body?.innerText || doc.body?.textContent || '').trim();
}

/** Splits text into parts of about `size` characters, at paragraph breaks where it can. */
export function chunkText(text: string, size = 12000): string[] {
  const out: string[] = [];
  let cur = '';
  for (const para of text.split(/\n\s*\n/)) {
    for (let p = para; p; ) {
      const piece = p.length > size ? p.slice(0, size) : p;
      p = p.slice(piece.length);
      if (cur && cur.length + piece.length + 2 > size) {
        out.push(cur);
        cur = '';
      }
      cur = cur ? `${cur}\n\n${piece}` : piece;
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

const PROMPT = `You build Codex entries (a lorebook) for a fiction co-writing tool from a document the writer gives you: a past story, notes, or a lorebook exported from another app. A Codex entry is sent to the story model whenever one of its trigger words appears in the recent story, so each entry should hold what a writer needs to keep someone or something consistent.

Read the part you're given and pull out the characters, places, groups, objects, and pieces of lore that matter. For each:
- name: the fullest proper name;
- category: one of character, place, group, thing, lore;
- keys: trigger words: the name, first or last name, nicknames, titles used for it. Never common words;
- text: facts stated in the document: who or what it is, appearance, personality, relationships, history, rules. Short clear sentences or lines. Never invent anything.

Skip passing mentions with nothing worth recording. If something is listed under "Already known", use its exact name and give only facts that aren't already covered; leave it out if there's nothing new.

Reply with only a JSON array: [{"name":"…","category":"…","keys":["…"],"text":"…"}]. Return [] if there's nothing to add.`;

/** Every entry the story can see: its own book and its shared books. */
export function storyEntries(chat: Chat) {
  const books = useStore.getState().codex.filter((b) => b.id === chat.codexId || chat.sharedCodexIds?.includes(b.id));
  return books.flatMap((b) => b.entries.map((e) => ({ bookId: b.id, e })));
}

const mergeText = (a: string, b: string) => (!b.trim() || a.includes(b.trim()) ? a : a ? `${a}\n${b.trim()}` : b.trim());
const mergeKeys = (a: string[], b: string[]) => [...a, ...b.filter((k) => !a.some((x) => x.toLowerCase() === k.toLowerCase()))];

/** Folds one part's results into what's been found so far. Exported for tests. */
export function foldFound(found: Found[], items: { name?: string; category?: string; keys?: unknown; text?: string }[], known: { bookId: string; e: CodexEntry }[]) {
  const out = [...found];
  for (const it of items) {
    const name = typeof it.name === 'string' ? it.name.trim() : '';
    const text = typeof it.text === 'string' ? it.text.trim() : '';
    if (!name || !text) continue;
    const keys = Array.isArray(it.keys) ? it.keys.filter((k): k is string => typeof k === 'string' && !!k.trim()).map((k) => k.trim()) : [];
    const i = out.findIndex((f) => sameName(f.entry.name, name));
    if (i >= 0) {
      const f = out[i];
      out[i] = { ...f, entry: { ...f.entry, keys: mergeKeys(f.entry.keys, keys), text: mergeText(f.entry.text, text) } };
      continue;
    }
    const k = known.find((x) => sameName(x.e.name, name));
    out.push({
      entry: newEntry({ name: k?.e.name ?? name, keys: k ? keys.filter((x) => !k.e.keys.some((y) => y.toLowerCase() === x.toLowerCase())) : mergeKeys([name], keys), text }),
      category: (it.category || 'lore').toLowerCase(),
      existing: k && { bookId: k.bookId, entryId: k.e.id },
    });
  }
  return out;
}

const EXTRACT_REPLY = 6000;

/** Roughly what reading these parts costs when paying per token; undefined on a flat plan. */
export function extractCost(chat: Chat | undefined, parts: string[]): number | undefined {
  const names = chat ? estimateTokens(storyEntries(chat).map((x) => x.e.name).join('; ')) : 0;
  return jobsCost('helper', chat, parts.map((p) => ({ prompt: estimateTokens(PROMPT) + names + estimateTokens(p) + 30, reply: EXTRACT_REPLY })));
}
/** The same, for the parts a stopped run didn't get to. */
export const resumeCost = (chat: Chat) => extractCost(chat, place?.parts.slice(place.next) ?? []);

export interface ExtractProgress {
  part: number;
  parts: number;
  found: number;
  phase?: JobProgress['phase'];
}

/**
 * Reads the text part by part with the Helper model. Calls onFound after each part with everything
 * so far. `from` carries on an earlier run: its parts, the next one to read and what it found.
 */
export async function extractEntries(chatId: string, text: string, onFound: (f: Found[], p: ExtractProgress) => void, signal?: AbortSignal, from?: { parts: string[]; next: number; found: Found[] }) {
  const parts = from?.parts ?? chunkText(text);
  let found: Found[] = from?.found ?? [];
  for (let i = from?.next ?? 0; i < parts.length; i++) {
    if (signal?.aborted) break;
    const chat = useStore.getState().chats.find((c) => c.id === chatId);
    if (!chat) break;
    const known = storyEntries(chat);
    const names = [...known.map((x) => x.e.name), ...found.filter((f) => !f.existing).map((f) => f.entry.name)];
    const tell = (phase?: JobProgress['phase']) => onFound(found, { part: i + 1, parts: parts.length, found: found.length, phase });
    tell('sent');
    const res = await runJob({
      job: 'helper',
      chat,
      label: `Extracting Codex entries (part ${i + 1} of ${parts.length})`,
      maxTokens: EXTRACT_REPLY,
      temperature: 0.3,
      signal,
      onProgress: (p) => tell(p.phase),
      messages: [
        { role: 'system', content: PROMPT },
        { role: 'user', content: `${names.length ? `Already known: ${names.join('; ')}\n\n` : ''}# Part ${i + 1} of ${parts.length}\n\n${parts[i]}` },
      ],
    });
    found = foldFound(found, parseJson<Found['entry'][]>(res.text) ?? [], known);
    tell();
    await remember({ parts, next: i + 1 });
  }
  return found;
}

/** Adds a found entry to the story's Codex, or its new facts and trigger words to the entry it matches. */
export async function addFound(chat: Chat, f: Found) {
  if (f.existing) {
    const book = useStore.getState().codex.find((b) => b.id === f.existing!.bookId);
    const e = book?.entries.find((x) => x.id === f.existing!.entryId);
    if (book && e) return upsertEntry(book.id, { ...e, keys: mergeKeys(e.keys, f.entry.keys), text: mergeText(e.text, f.entry.text) });
  }
  const book = await ownBook(chat);
  await upsertEntry(book.id, f.entry);
}

// ---------- The run, kept outside the panel so it carries on when the panel closes ----------

export interface ExtractRun {
  chatId: string;
  source: string;
  found: Found[];
  progress?: ExtractProgress;
  running: boolean;
  startedAt: number;
  /** Ids of found entries already added. */
  added: string[];
  note?: string;
  /** Parts not read yet (stopped, or the app closed partway): Resume reads them. */
  left?: number;
}

export const useExtract = create<{ run?: ExtractRun }>()(() => ({}));
let stopper: AbortController | undefined;
const patch = (p: Partial<ExtractRun>) => useExtract.setState((s) => (s.run ? { run: { ...s.run, ...p } } : s));

// The run is saved after each part and each Add, so what was found (and where it got to) survives
// a reload. The text's parts are saved once, at the start.
const SAVED = 'extractRun';
const PARTS = 'extractParts';
interface Saved { run: ExtractRun; next: number }
let place: { parts: string[]; next: number } | undefined;
async function remember(at?: { parts: string[]; next: number }) {
  if (at) place = at;
  const run = useExtract.getState().run;
  if (run && place) await repo.kvPut(SAVED, { run, next: place.next } satisfies Saved);
}

/** At start-up: a run saved before the app closed comes back, stopped, to add from or resume. */
export async function restoreExtract() {
  const saved = await repo.kvGet<Saved>(SAVED).catch(() => undefined);
  const parts = await repo.kvGet<string[]>(PARTS).catch(() => undefined);
  if (!saved?.run || !parts || useExtract.getState().run) return;
  place = { parts, next: saved.next };
  const left = parts.length - saved.next;
  useExtract.setState({ run: { ...saved.run, running: false, left: left || undefined, note: left ? `Stopped after part ${saved.next} of ${parts.length} when the app closed. What was found is below.` : saved.run.note } });
}

async function go(chatId: string, text: string, from?: { parts: string[]; next: number; found: Found[] }) {
  stopper?.abort();
  const mine = (stopper = new AbortController());
  try {
    const found = await extractEntries(chatId, text, (f, p) => stopper === mine && patch({ found: f, progress: p }), mine.signal, from);
    if (stopper === mine) patch({ found, running: false, left: undefined, note: found.length ? undefined : 'Nothing worth a Codex entry was found.' });
  } catch (e) {
    if (stopper !== mine) return;
    const left = place ? place.parts.length - place.next : 0;
    patch({ running: false, left: left || undefined, note: (e as Error).name === 'AbortError' ? 'Stopped. What was found so far is below.' : (e as Error).message });
  }
  if (stopper === mine) await remember();
}

export async function startExtract(chatId: string, source: string, text: string) {
  place = { parts: chunkText(text), next: 0 };
  useExtract.setState({ run: { chatId, source, found: [], running: true, startedAt: Date.now(), added: [] } });
  await repo.kvPut(PARTS, place.parts);
  await go(chatId, text, { ...place, found: [] });
}

/** Reads the parts a stopped or interrupted run didn't get to. */
export async function resumeExtract() {
  const run = useExtract.getState().run;
  if (!run || run.running || !place || place.next >= place.parts.length) return;
  patch({ running: true, left: undefined, note: undefined, startedAt: Date.now() });
  await go(run.chatId, '', { ...place, found: run.found });
}

export const stopExtract = () => stopper?.abort();
export function closeExtract() {
  stopper?.abort();
  stopper = undefined;
  place = undefined;
  useExtract.setState({ run: undefined });
  void repo.kvPut(SAVED, undefined);
  void repo.kvPut(PARTS, undefined);
}

export async function addExtracted(ids: string[]) {
  const run = useExtract.getState().run;
  const chat = useStore.getState().chats.find((c) => c.id === run?.chatId);
  if (!run || !chat) return;
  for (const f of run.found.filter((x) => ids.includes(x.entry.id) && !run.added.includes(x.entry.id))) {
    await addFound(useStore.getState().chats.find((c) => c.id === chat.id) ?? chat, f);
    patch({ added: [...(useExtract.getState().run?.added ?? []), f.entry.id] });
  }
  await remember();
}
