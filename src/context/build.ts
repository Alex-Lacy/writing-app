import type { WireMessage } from '../providers/openai';
import type { WritingSettings } from '../types';
import { estimateTokens, MESSAGE_OVERHEAD } from './tokens';

/**
 * Context assembly pipeline.
 *
 * Every piece of injected text (Background, Steering, the length instruction, and later
 * lorebook entries, the condensed-history summary, search results) is a ContextBlock produced
 * by a contributor. The builder places blocks, fits history into the token budget newest-first,
 * and returns both the wire messages and an annotated copy (which part came from where, in
 * the exact order sent) for the context viewer.
 */

export type Placement =
  /** Joined into the single leading system message, sorted by `order`. */
  | { kind: 'top'; order: number }
  /**
   * `depth` messages from the end of the history (1 = just before the latest message).
   * 'system' adds a system message there; 'inline' folds the text into that message.
   */
  | { kind: 'depth'; depth: number; mode: 'system' | 'inline' }
  /**
   * Reference notes that come and go (Codex entries, paying per token). Close to the end, so the
   * story above them stays word for word what was sent last time and is billed at the cheaper
   * repeated-text rate: in front of the latest user message (before any Steering there), or just
   * before the last reply when the history ends on one.
   */
  | { kind: 'near' }
  /**
   * The very end: appended to the latest user message, or sent as a new user message if the
   * chat ends on a reply. The strongest spot for instructions that must be followed now.
   */
  | { kind: 'tail' };

/** Where a piece of context came from; drives colours in the context viewer. */
export type Source = 'system' | 'global' | 'background' | 'style' | 'tags' | 'steering' | 'outline' | 'length' | 'codex' | 'summary' | 'canon' | 'roleplay' | 'user' | 'assistant' | 'other';

export interface ContextBlock {
  id: string;
  label: string;
  text: string;
  placement: Placement;
  source?: Source;
}

export interface HistoryItem {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: WireMessage['content'];
}

export interface BuildInput {
  systemPrompt: string;
  blocks: ContextBlock[];
  history: HistoryItem[];
  contextLimit: number;
  maxTokens: number;
  safetyMargin: number;
  /** Continue mode: the last history item is a reply the server will keep writing, so it must stay last. */
  continueLast?: boolean;
}

export interface Part {
  source: Source;
  label: string;
  text: string;
  tokens: number;
  messageId?: string;
}

export interface AnnotatedMessage {
  role: WireMessage['role'];
  parts: Part[];
}

export interface SourceTotal {
  source: Source;
  label: string;
  tokens: number;
  count: number;
}

export interface BuildResult {
  messages: WireMessage[];
  /** Same order as `messages`, split into labelled parts. */
  annotated: AnnotatedMessage[];
  /** Token totals per source, in the order each source first appears in the context. */
  totals: SourceTotal[];
  includedIds: string[];
  droppedIds: string[];
  tokens: { top: number; blocks: number; history: number; total: number; budget: number };
  /** The latest message alone exceeds the budget. */
  overflow: boolean;
  /** Codex entries that matched but didn't fit the Codex budget. */
  codexDropped?: string[];
}

export const textOf = (c: WireMessage['content']) =>
  typeof c === 'string' ? c : c.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n');

// Images are billed differently per provider; use a flat rough estimate.
const tokensOf = (c: WireMessage['content']) =>
  estimateTokens(textOf(c)) + (typeof c === 'string' ? 0 : c.filter((p) => p.type === 'image_url').length * 1500);

const SOURCE_LABEL: Record<Source, string> = {
  system: 'System prompt',
  background: 'Background',
  canon: 'Canon updates',
  'steering': 'Steering',
  outline: 'Outline',
  length: 'Length instruction',
  codex: 'Codex',
  summary: 'Story so far',
  global: 'Global notes',
  style: 'Style module',
  tags: 'Story tags',
  user: 'Your message',
  assistant: 'AI reply',
  roleplay: 'Roleplay',
  other: 'Other',
};
/** Chip label: the same name the legend uses, except lore entries keep their own names. */
const labelOf = (b: ContextBlock): string => {
  const src = sourceOf(b);
  return src === 'codex' || src === 'other' ? b.label : SOURCE_LABEL[src];
};
export const sourceLabel = (s: Source) => SOURCE_LABEL[s];

const sourceOf = (b: ContextBlock): Source =>
  b.source ?? (b.id === 'background' ? 'background' : b.id === 'steering' ? 'steering' : b.id === 'length' ? 'length' : 'other');

/** Contributor for the writing toggle: Background and Steering. */
export function writingBlocks(w: WritingSettings | undefined): ContextBlock[] {
  if (!w) return [];
  const out: ContextBlock[] = [];
  if (!w.backgroundOff && w.background.trim()) out.push({ id: 'background', label: 'Background', text: w.background.trim(), placement: { kind: 'top', order: 10 }, source: 'background' });
  if (!w.steeringOff && w.steering.trim())
    out.push({
      id: 'steering',
      label: 'Steering',
      text: w.steering.trim(),
      placement: { kind: 'depth', depth: Math.max(1, Math.floor(w.steeringDepth || 1)), mode: w.steeringMode === 'system' ? 'system' : 'inline' },
      source: 'steering',
    });
  return out;
}

interface Slot {
  role: WireMessage['role'];
  content: WireMessage['content'];
  parts: Part[];
}

const join = (a: string, b: string) => (a ? `${a}\n\n${b}` : b);

function prepend(slot: Slot, part: Part): Slot {
  const c = slot.content;
  const content = typeof c === 'string' ? join(part.text, c) : [{ type: 'text' as const, text: part.text }, ...c];
  return { ...slot, content, parts: [part, ...slot.parts] };
}

function append(slot: Slot, part: Part): Slot {
  const c = slot.content;
  const content = typeof c === 'string' ? join(c, part.text) : [...c, { type: 'text' as const, text: part.text }];
  return { ...slot, content, parts: [...slot.parts, part] };
}

const mkPart = (source: Source, label: string, text: string, messageId?: string): Part => ({
  source, label, text, tokens: estimateTokens(text), messageId,
});

export function buildContext(input: BuildInput): BuildResult {
  // With no story yet there is no end to be near to: those go at the top like the rest.
  const placed = input.history.length ? input.blocks : input.blocks.map((b) => (b.placement.kind === 'near' ? { ...b, placement: { kind: 'top' as const, order: 20 } } : b));
  const top = placed
    .filter((b): b is ContextBlock & { placement: { kind: 'top'; order: number } } => b.placement.kind === 'top')
    .sort((a, b) => a.placement.order - b.placement.order);
  const depthBlocks = placed.filter((b) => b.placement.kind === 'depth');
  const nearBlocks = placed.filter((b) => b.placement.kind === 'near');
  const tailBlocks = placed.filter((b) => b.placement.kind === 'tail');

  const topParts: Part[] = [
    ...(input.systemPrompt.trim() ? [mkPart('system', SOURCE_LABEL.system, input.systemPrompt.trim())] : []),
    ...top.map((b) => mkPart(sourceOf(b), labelOf(b), b.text)),
  ];
  const topText = topParts.map((p) => p.text).join('\n\n');
  const topTokens = topText ? estimateTokens(topText) + MESSAGE_OVERHEAD : 0;
  const blockTokens = [...depthBlocks, ...nearBlocks, ...tailBlocks].reduce((n, b) => n + estimateTokens(b.text) + MESSAGE_OVERHEAD + 8, 0);
  const budget = input.contextLimit - input.maxTokens - input.safetyMargin;
  let room = budget - topTokens - blockTokens;

  // Fit history newest-first; always keep the latest message.
  const kept: HistoryItem[] = [];
  let historyTokens = 0;
  let overflow = false;
  for (let i = input.history.length - 1; i >= 0; i--) {
    const h = input.history[i];
    const t = tokensOf(h.content) + MESSAGE_OVERHEAD;
    if (t > room && kept.length > 0) break;
    if (t > room) overflow = true;
    kept.unshift(h);
    room -= t;
    historyTokens += t;
  }
  const droppedIds = input.history.slice(0, input.history.length - kept.length).map((h) => h.id);

  let body: Slot[] = kept.map((h) => ({
    role: h.role,
    content: h.content,
    parts: [{ ...mkPart(h.role === 'assistant' ? 'assistant' : h.role === 'user' ? 'user' : 'other', h.role === 'assistant' ? SOURCE_LABEL.assistant : h.role === 'user' ? SOURCE_LABEL.user : 'Earlier system message', textOf(h.content), h.id), tokens: tokensOf(h.content) }],
  }));

  // Blocks at the same depth and mode share one message (strict templates dislike runs of
  // system messages). Insert deepest-first so indices stay valid.
  const groups = new Map<string, { depth: number; mode: 'system' | 'inline'; parts: Part[] }>();
  for (const blk of depthBlocks) {
    const p = blk.placement as { kind: 'depth'; depth: number; mode: 'system' | 'inline' };
    const key = `${p.depth}|${p.mode}`;
    const g = groups.get(key) ?? { depth: p.depth, mode: p.mode, parts: [] };
    const text = p.mode === 'inline' && !blk.text.startsWith('[') ? `[${blk.label}: ${blk.text}]` : blk.text;
    g.parts.push(mkPart(sourceOf(blk), labelOf(blk), text));
    groups.set(key, g);
  }
  const lateParts: Part[] = [];
  for (const g of [...groups.values()].sort((a, b) => b.depth - a.depth)) {
    const idx = Math.max(0, body.length - g.depth);
    if (g.mode === 'inline') {
      // Fold into the first user message at or after that point, never into an AI reply.
      let at = idx;
      while (at < body.length && body[at].role !== 'user') at++;
      if (at < body.length) {
        let slot = body[at];
        for (const part of [...g.parts].reverse()) slot = prepend(slot, part);
        body[at] = slot;
      } else lateParts.push(...g.parts);
    } else {
      body.splice(idx, 0, { role: 'system', content: g.parts.map((p) => p.text).join('\n\n'), parts: g.parts });
    }
  }

  // Notes that come and go: before the text of the latest user message (and its Steering), else
  // just before the last reply, so a reply is never answered by a turn made only of notes.
  if (nearBlocks.length) {
    const parts = nearBlocks.map((b) => mkPart(sourceOf(b), labelOf(b), b.text));
    const last = body.length - 1;
    if (body[last].role === 'user') {
      let slot = body[last];
      for (const part of [...parts].reverse()) slot = prepend(slot, part);
      body[last] = slot;
    } else if (body[last - 1]?.role === 'user') {
      let slot = body[last - 1];
      for (const part of parts) slot = append(slot, part);
      body[last - 1] = slot;
    } else body.splice(last, 0, { role: 'user', content: parts.map((p) => p.text).join('\n\n'), parts });
  }

  // Tail blocks: end of the latest user message, or a new user message after a reply.
  if (tailBlocks.length || lateParts.length) {
    const parts = [...lateParts, ...tailBlocks.map((b) => mkPart(sourceOf(b), labelOf(b), b.text))];
    const keepLast = !!input.continueLast && body.at(-1)?.role === 'assistant';
    // When continuing, the notes go with the user message before the reply being continued.
    const end = keepLast ? body.length - 1 : body.length;
    let at = end - 1;
    if (keepLast) while (at >= 0 && body[at].role !== 'user') at--;
    if (at >= 0 && body[at].role === 'user') {
      let slot = body[at];
      for (const part of parts) slot = append(slot, part);
      body = [...body.slice(0, at), slot, ...body.slice(at + 1)];
    } else {
      body.splice(end, 0, { role: 'user', content: parts.map((p) => p.text).join('\n\n'), parts });
    }
  }

  const slots: Slot[] = topText ? [{ role: 'system', content: topText, parts: topParts }, ...body] : body;

  const totals: SourceTotal[] = [];
  for (const s of slots)
    for (const p of s.parts) {
      const t = totals.find((x) => x.source === p.source);
      if (t) {
        t.tokens += p.tokens;
        t.count++;
      } else totals.push({ source: p.source, label: SOURCE_LABEL[p.source], tokens: p.tokens, count: 1 });
    }

  return {
    messages: slots.map((s) => ({ role: s.role, content: s.content })),
    annotated: slots.map((s) => ({ role: s.role, parts: s.parts })),
    totals,
    includedIds: kept.map((h) => h.id),
    droppedIds,
    tokens: { top: topTokens, blocks: blockTokens, history: historyTokens, total: topTokens + blockTokens + historyTokens, budget },
    overflow,
  };
}
