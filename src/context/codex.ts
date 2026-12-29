import type { Chat, CodexBook, WritingSettings, CodexEntry, StyleModule, SummaryPart } from '../types';
import type { ContextBlock } from './build';
import { estimateTokens } from './tokens';

// Codex: entries are sent only when one of their trigger words shows up in the recent story,
// so a big Codex costs nothing until it's relevant.

/** How many recent messages are scanned for trigger words (more when they are short, see scanText). */
export const CODEX_SCAN = 4;
/** Words of recent story scanned at least, so a run of short messages still finds who's around. */
export const CODEX_SCAN_WORDS = 1500;
/** Share of the context window the Codex may use. */
export const CODEX_SHARE = 0.15;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The text trigger words are looked for in: the newest CODEX_SCAN messages, or more (up to 12)
 * until about CODEX_SCAN_WORDS words, plus what the next reply is asked to write about: the
 * Steering note and the outline's current beat.
 */
export function scanText(recent: string[], extra: (string | undefined)[] = []): string {
  const picked: string[] = [];
  let words = 0;
  for (let i = recent.length - 1; i >= 0 && picked.length < 12; i--) {
    if (picked.length >= CODEX_SCAN && words >= CODEX_SCAN_WORDS) break;
    picked.unshift(recent[i]);
    words += recent[i].split(/\s+/).length;
  }
  return [...picked, ...extra.filter(Boolean)].join('\n');
}

// Compiled trigger patterns, kept between sends (a big Codex has hundreds).
const patterns = new Map<string, RegExp | undefined>();
function patternFor(key: string): RegExp | undefined {
  if (patterns.has(key)) return patterns.get(key);
  const re = key.length > 2 && key.startsWith('/') && key.lastIndexOf('/') > 0
    ? safeRegex(key.slice(1, key.lastIndexOf('/')), (key.slice(key.lastIndexOf('/') + 1) || 'i').replace(/[gy]/g, ''))
    : new RegExp(`(^|[^\\p{L}\\p{N}_])${esc(key)}(?=$|[^\\p{L}\\p{N}_])`, 'iu');
  if (patterns.size > 5000) patterns.clear();
  patterns.set(key, re);
  return re;
}

/** The first key of an entry that appears in the text, or undefined. */
/** Words that come up in any story: as a trigger, one would send its entry nearly every time. */
const NEVER_KEYS = new Set('i me my mine myself we us our ours ourselves you your yours yourself he him his himself she her hers herself it its itself they them their theirs themselves themself this that these those who whom whose the a an and'.split(' '));

/** Suggested trigger words, tidied: no blanks, repeats, pronouns or other everywhere-words (unless that's the entry's name). */
export function cleanKeys(keys: unknown, name = ''): string[] {
  const own = name.trim().toLowerCase();
  const seen = new Set<string>();
  return (Array.isArray(keys) ? keys : []).flatMap((k) => {
    const key = typeof k === 'string' ? k.trim() : '';
    const low = key.toLowerCase();
    if (!key || seen.has(low) || (NEVER_KEYS.has(low) && low !== own)) return [];
    seen.add(low);
    return [key];
  });
}

export function matchKey(entry: CodexEntry, text: string): string | undefined {
  for (const raw of entry.keys) {
    const key = raw.trim();
    if (!key) continue;
    if (patternFor(key)?.test(text)) return key;
  }
  return undefined;
}

function safeRegex(src: string, flags: string): RegExp | undefined {
  try {
    return new RegExp(src, flags.replace(/[^gimsuy]/g, ''));
  } catch {
    return undefined;
  }
}

export interface CodexHit {
  entry: CodexEntry;
  bookName: string;
  /** The trigger word that matched, or 'always on'. */
  why: string;
}

/** Entries to send for this recent text, highest priority first, within the token budget. */
export function triggeredEntries(books: CodexBook[], recentText: string, budgetTokens: number): { hits: CodexHit[]; dropped: CodexHit[] } {
  const all: CodexHit[] = [];
  for (const b of books)
    for (const e of b.entries) {
      if (!e.enabled || !e.text.trim()) continue;
      const why = e.alwaysOn ? 'always on' : matchKey(e, recentText);
      if (why) all.push({ entry: e, bookName: b.name, why });
    }
  all.sort((a, b) => (b.entry.priority ?? 0) - (a.entry.priority ?? 0) || Number(!!b.entry.alwaysOn) - Number(!!a.entry.alwaysOn));
  const hits: CodexHit[] = [];
  const dropped: CodexHit[] = [];
  let used = 0;
  for (const h of all) {
    const t = estimateTokens(h.entry.text) + 8;
    if (used + t > budgetTokens) dropped.push(h);
    else {
      hits.push(h);
      used += t;
    }
  }
  return { hits, dropped };
}

/**
 * Codex entries as context. Normally all at the top. With `near` (paying per token), only the ones
 * that are always on stay there; entries that come and go with their trigger words are sent close
 * to the end instead. At the top, each new one would shift the whole story after it, which would
 * then count as new text and be billed at the full price.
 */
export function codexBlocks(hits: CodexHit[], near = false): ContextBlock[] {
  return hits.map((h, i) => {
    const late = near && !h.entry.alwaysOn;
    return {
      id: `codex-${h.entry.id}`,
      label: `${h.entry.name} (${h.why})`,
      text: late ? `[Background note on ${h.entry.name}: ${h.entry.text.trim()}]` : `[${h.entry.name}: ${h.entry.text.trim()}]`,
      placement: late ? { kind: 'near' } : { kind: 'top', order: 20 + i / 1000 },
      source: 'codex',
    };
  });
}

export function globalNotesBlocks(notes: string | undefined, on: boolean | undefined): ContextBlock[] {
  return on !== false && notes?.trim() ? [{ id: 'global', label: 'Global notes', text: notes.trim(), placement: { kind: 'top', order: 5 }, source: 'global' }] : [];
}

export function summaryBlocks(parts: SummaryPart[] | undefined): ContextBlock[] {
  const text = (parts ?? []).map((p) => p.text.trim()).filter(Boolean).join('\n\n');
  return text ? [{ id: 'summary', label: 'Story so far', text: `[Story so far:\n${text}]`, placement: { kind: 'top', order: 30 }, source: 'summary' }] : [];
}

/** Splits typed or edited tags ("noir; slow burn, explicit") into a clean list. */
export const parseTags = (text: string): string[] => [...new Set(text.split(/[;,\n]/).map((t) => t.trim()).filter(Boolean))];

/** Story tags as one compact line, after Background and Style modules. */
export function tagsBlocks(tags: string[] | undefined): ContextBlock[] {
  const t = (tags ?? []).map((x) => x.trim()).filter(Boolean);
  return t.length ? [{ id: 'tags', label: 'Story tags', text: `[Tags: ${t.join('; ')}]`, placement: { kind: 'top', order: 15 }, source: 'tags' }] : [];
}

/** Style modules switched on for a chat, right after Background. */
export function styleBlocks(all: StyleModule[] | undefined, ids: string[] | undefined): ContextBlock[] {
  return (all ?? []).filter((m) => ids?.includes(m.id) && m.text.trim()).map((m, i) => ({ id: `style-${m.id}`, label: m.name, text: m.text.trim(), placement: { kind: 'top', order: 12 + i / 100 }, source: 'style' }));
}

/** Canon updates, right after Story so far: newer facts that win over anything older that disagrees. */
export function canonBlocks(canon: Chat['canon']): ContextBlock[] {
  const t = canon && !canon.off ? canon.text.trim() : '';
  return t
    ? [{ id: 'canon', label: 'Canon updates', text: `[Canon updates. These are true now. Where earlier story text, the story so far or the notes say otherwise, follow these from here on:\n${t}]`, placement: { kind: 'top', order: 32 }, source: 'canon' }]
    : [];
}

/** A module's reminder: its own short text, else its first rules (up to ~50 words), without a "[Style: …]" heading. */
export function reminderText(m: StyleModule): string {
  if (m.reminder?.trim()) return m.reminder.trim().replace(/\s+/g, ' ');
  const lines = m.text.split('\n').map((l) => l.trim()).filter((l) => l && !/^\[style:[^\]]*\]$/i.test(l));
  const out: string[] = [];
  let words = 0;
  for (const l of lines) {
    const w = l.split(/\s+/).length;
    if (out.length && words + w > 50) break;
    out.push(l.replace(/^[-*•]\s*/, ''));
    words += w;
  }
  return out.join(' ').trim();
}

/** Style reminders for modules switched on with "remind near the reply": one short note where Steering goes. */
export function styleReminderBlocks(all: StyleModule[] | undefined, ids: string[] | undefined, w: WritingSettings): ContextBlock[] {
  const texts = (all ?? []).filter((m) => m.remind && ids?.includes(m.id)).map(reminderText).filter(Boolean);
  return texts.length
    ? [{ id: 'style-reminder', label: 'Style reminder', text: `[Style reminder, keep to this all the way through the reply: ${texts.join(' ')}]`, placement: { kind: 'depth', depth: Math.max(1, Math.floor(w.steeringDepth || 1)), mode: w.steeringMode === 'system' ? 'system' : 'inline' }, source: 'style' }]
    : [];
}
