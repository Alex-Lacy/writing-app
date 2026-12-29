// Suggested updates: after enough new story, a quick model proposes changes to the Codex and
// Background (a new character, a fact that changed, an entry that's out of date) as cards.
import { notesFit, UPDATES_PARTS } from './helperContext';
import { afterReply, parseJson, runJob } from '../ai/jobs';
import { countWords, LENGTH_ORDER, type LengthBucket } from '../context/length';
import { repo } from '../db/db';
import { cleanKeys } from '../context/codex';
import { normFolder } from '../context/folders';
import { newEntry } from '../store/codexStore';
import { codexBooksFor, DEFAULT_UPDATES_EVERY, replyHooks, updateChat, useStore } from '../store/store';
import { reject, addSuggestions, OWN_BOOK } from '../store/suggestions';
import { partText, readEndings, readPlayer, readStats } from '../context/roleplayParts';
import type { Chat, Message, Roleplay, RpStat, StyleModule, Suggestion } from '../types';
import { transcript } from './storyText';

export type Proposal =
  | { type: 'codex-add'; name: string; keys?: string[]; text: string; folder?: string; reason?: string }
  | { type: 'codex-move'; entries?: string[]; entry?: string; folder: string; reason?: string }
  | { type: 'codex-edit'; entry: string; text: string; keys?: string[]; reason?: string }
  | { type: 'codex-remove'; entry: string; reason?: string }
  | { type: 'background' | 'steering' | 'system' | 'title'; text: string; reason?: string }
  | { type: 'length'; value: string; reason?: string }
  | { type: 'style-add'; name: string; text: string; reason?: string }
  | { type: 'style-edit'; style: string; text: string; reason?: string }
  | { type: 'style-on' | 'style-off'; style: string; reason?: string }
  | { type: 'tags'; tags: string[]; reason?: string }
  | { type: 'canon'; text: string; reason?: string }
  | { type: 'summary-edit'; part: number; text: string; reason?: string }
  | { type: 'outline'; text: string; reason?: string }
  | { type: 'player'; player: unknown; reason?: string }
  | { type: 'stats'; stats: unknown; reason?: string }
  | { type: 'endings'; endings: unknown; reason?: string }
  | { type: 'opening'; text: string; reason?: string };

const SYSTEM = `You maintain the notes for a piece of fiction: a Background (always-true facts) and a Codex (entries for characters, places, items and rules, each with trigger words).
Read the new story text and propose only changes that matter for writing what comes next: a new named character, place or item that will likely come up again; a lasting fact that changed (a relationship, an injury, a location, a secret revealed); an entry that is now wrong. Ignore passing details and anything already covered.
Write entry text in the present tense, as compact notes (1 to 4 sentences). Trigger words are the names and nicknames people would use in the story, lowercase is fine.
Reply with JSON only, no other text:
{"suggestions":[
 {"type":"codex-add","name":"...","keys":["..."],"text":"...","reason":"..."},
 {"type":"codex-edit","entry":"<existing entry name>","text":"<full new text>","keys":["..."],"reason":"..."},
 {"type":"codex-remove","entry":"<existing entry name>","reason":"..."},
 {"type":"background","text":"<full new Background>","reason":"..."}
]}
At most 5 suggestions. If nothing needs changing, reply {"suggestions":[]}.`;

/** Stories being checked now; a reply that finishes meanwhile waits for the next check. */
const checking = new Set<string>();

/** Runs a check on the story since the last one (or on the given messages). Returns how many cards it made. */
export async function checkForUpdates(chatId: string, watched?: boolean): Promise<number> {
  if (checking.has(chatId)) return 0;
  checking.add(chatId);
  try {
    return await check(chatId, watched);
  } finally {
    checking.delete(chatId);
  }
}

async function check(chatId: string, watched?: boolean): Promise<number> {
  const s = useStore.getState();
  const chat = s.chats.find((c) => c.id === chatId);
  if (!chat) return 0;
  const all = chatId === s.currentChatId ? s.messages : await repo.messages(chatId);
  const from = chat.checkedUpTo ? all.findIndex((m) => m.id === chat.checkedUpTo) + 1 : 0;
  const msgs = all.slice(Math.max(0, from));
  // Keep the newest ~8,000 words.
  let words = 0;
  const picked: Message[] = [];
  for (const m of [...msgs].reverse()) {
    words += countWords(m.swipes[m.activeSwipe]?.content ?? '');
    if (words > 8000 && picked.length) break;
    picked.unshift(m);
  }
  const text = transcript(picked);
  if (!text) return 0;
  const res = await runJob({
    job: 'updates',
    chat,
    watched,
    label: 'Checking for note updates',
    temperature: 0.3,
    messages: [],
    fit: notesFit({
      head: SYSTEM, chat, codex: 'full', parts: UPDATES_PARTS, reply: 1500, replyFloor: 1000,
      material: { label: 'New story text', text, keep: 90, floor: 3000 },
      task: 'Compare the new story text with the current notes above and suggest updates.',
    }),
  });
  // Words from replies that finished during the check still count towards the next one.
  const since = (useStore.getState().chats.find((c) => c.id === chatId)?.wordsSinceCheck ?? 0) - (chat.wordsSinceCheck ?? 0);
  await updateChat({ checkedUpTo: all.at(-1)?.id, wordsSinceCheck: Math.max(0, since) }, chat.id);
  const props = parseJson<{ suggestions?: Proposal[] }>(res.text)?.suggestions ?? [];
  const cards = toSuggestions(useStore.getState().chats.find((c) => c.id === chatId) ?? chat, props);
  // A newer suggestion for the same entry replaces an older one still waiting.
  const edited = new Set(cards.flatMap((c) => (c.target.kind === 'codex-edit' ? [c.target.entryId] : [])));
  for (const x of await repo.byChat('suggestions', chatId)) if (x.status === 'pending' && x.target.kind === 'codex-edit' && edited.has(x.target.entryId)) await reject(x.id);
  return (await addSuggestions(chat.id, cards)).length;
}

/** The card's "before": each entry and the folder it's in now. */
export const moveBefore = (moves: { name: string; from: string }[]) => moves.map((m) => `${m.name} (${m.from || 'no folder'})`).join('\n');

type NewSuggestion = Omit<Suggestion, 'id' | 'chatId' | 'status' | 'createdAt'>;

/**
 * Turns model proposals into suggestion cards, skipping duplicates and anything malformed. At most
 * `limit` proposals are read (automatic checks stay short; a Helper asked for a batch gets more).
 * Proposals that name something that isn't there are listed in `skipped`, to tell the person.
 */
export function toSuggestions(chat: Chat, props: Proposal[], source: Suggestion['source'] = 'updates', o: { limit?: number; skipped?: string[] } = {}): NewSuggestion[] {
  const limit = o.limit ?? 8;
  const skip = (why: string) => o.skipped?.push(why);
  const s = useStore.getState();
  const books = codexBooksFor(chat, s);
  const find = (name: string) => {
    const n = name?.trim().toLowerCase();
    for (const b of books) for (const e of b.entries) if (e.name.trim().toLowerCase() === n) return { b, e };
    return undefined;
  };
  const pendingNames = new Set(s.suggestions.filter((x) => x.chatId === chat.id && x.status === 'pending' && x.target.kind === 'codex-add').map((x) => (x.target as { entry: { name: string } }).entry.name.toLowerCase()));
  const out: NewSuggestion[] = [];
  const list = Array.isArray(props) ? props : [];
  // Accepting a new module switches it on too, so a style-on beside it is already covered.
  const adding = new Set(list.flatMap((p) => (p?.type === 'style-add' && typeof p.name === 'string' ? [p.name.trim().toLowerCase()] : [])));
  // Read once and first: endings in the same reply may name new stats, whichever comes first.
  const statsProp = list.find((p) => p?.type === 'stats') as { stats: unknown } | undefined;
  const newStats: RpStat[] | undefined = statsProp && readStats(statsProp.stats, chat.roleplay?.stats);
  if (list.length > limit) skip(`${list.length - limit} more suggestion${list.length - limit === 1 ? '' : 's'} past the first ${limit} (ask again for the rest)`);
  for (const p of list.slice(0, limit)) {
    if (!p || typeof p !== 'object') continue;
    const keys = cleanKeys((p as { keys?: unknown }).keys, 'name' in p ? String(p.name) : 'entry' in p ? String(p.entry) : '');
    if (p.type === 'codex-add' && p.name && p.text) {
      const hit = find(p.name);
      if (hit) {
        if (hit.e.text.trim() !== p.text.trim()) out.push({ source, target: { kind: 'codex-edit', bookId: hit.b.id, entryId: hit.e.id, entry: { ...hit.e, keys: keys.length ? keys : hit.e.keys }, was: hit.e.keys }, before: hit.e.text, after: p.text, reason: p.reason });
      } else if (!pendingNames.has(p.name.toLowerCase())) {
        pendingNames.add(p.name.toLowerCase());
        const folder = typeof p.folder === 'string' ? p.folder : undefined;
        out.push({ source, target: { kind: 'codex-add', bookId: OWN_BOOK, entry: newEntry({ name: p.name.trim(), keys: keys.length ? keys : [p.name.trim()], text: p.text, folder }) }, before: '', after: p.text, reason: p.reason });
      }
    } else if (p.type === 'codex-edit' && p.entry && p.text) {
      const hit = find(p.entry);
      // A Helper may be asked to fix only the trigger words, leaving the text as it is.
      const newKeys = source === 'helper' && keys.length > 0 && hit && [...keys].map((k) => k.toLowerCase()).sort().join('\n') !== [...hit.e.keys].map((k) => k.trim().toLowerCase()).sort().join('\n');
      if (!hit) skip(`an edit to "${p.entry}", which isn't in the Codex`);
      else if (newKeys || hit.e.text.trim() !== p.text.trim()) out.push({ source, target: { kind: 'codex-edit', bookId: hit.b.id, entryId: hit.e.id, entry: { ...hit.e, keys: keys.length ? keys : hit.e.keys }, was: hit.e.keys }, before: hit.e.text, after: p.text, reason: p.reason });
    } else if (p.type === 'codex-remove' && p.entry) {
      const hit = find(p.entry);
      if (!hit) skip(`removing "${p.entry}", which isn't in the Codex`);
      else out.push({ source, target: { kind: 'codex-remove', bookId: hit.b.id, entryId: hit.e.id }, before: hit.e.text, after: '', reason: p.reason });
    } else if (p.type === 'codex-move' && typeof p.folder === 'string') {
      // One card per destination folder; entries already there are skipped.
      const to = normFolder(p.folder);
      const names = [...(Array.isArray(p.entries) ? p.entries : []), ...(p.entry ? [p.entry] : [])].filter((n) => typeof n === 'string');
      const missing = names.filter((n) => !find(n));
      if (missing.length) skip(`moving ${missing.map((n) => `"${n}"`).join(', ')}, not in the Codex`);
      const moves = names.flatMap((n) => {
        const hit = find(n);
        const from = normFolder(hit?.e.folder);
        return hit && from.toLowerCase() !== to.toLowerCase() ? [{ bookId: hit.b.id, entryId: hit.e.id, name: hit.e.name, from }] : [];
      }).filter((m, i, all) => all.findIndex((x) => x.entryId === m.entryId) === i);
      if (moves.length) out.push({ source, target: { kind: 'codex-move', moves }, before: moveBefore(moves), after: to, reason: p.reason });
    } else if ((p.type === 'background' || p.type === 'steering') && p.text && p.text.trim() !== chat.writing[p.type].trim()) {
      out.push({ source, target: { kind: p.type }, before: chat.writing[p.type], after: p.text, reason: p.reason });
    } else if (p.type === 'summary-edit' && typeof p.text === 'string' && p.text.trim()) {
      const old = chat.summary?.[Number(p.part) - 1];
      if (!old) skip(`an edit to summary part ${p.part}, which doesn't exist`);
      else if (old.text.trim() !== p.text.trim()) out.push({ source, target: { kind: 'summary', part: { ...old, id: newEntry().id, text: p.text.trim(), stale: false, createdAt: Date.now() }, replaces: [old.id] }, before: old.text, after: p.text.trim(), reason: p.reason });
    } else if (p.type === 'canon' && typeof p.text === 'string' && p.text.trim() && p.text.trim() !== (chat.canon?.text ?? '').trim()) {
      out.push({ source, target: { kind: 'canon' }, before: chat.canon?.text ?? '', after: p.text.trim(), reason: p.reason });
    } else if (p.type === 'player' || p.type === 'stats' || p.type === 'endings' || p.type === 'opening') {
      const rp = chat.roleplay;
      if (!rp?.on) {
        skip(`a change to the game's ${p.type}: Roleplay mode is off in this story`);
        continue;
      }
      const stats = newStats ?? rp.stats;
      const set: Partial<Roleplay> = p.type === 'player' ? { player: { ...rp.player, ...readPlayer(p.player) } }
        : p.type === 'stats' ? { stats }
        : p.type === 'endings' ? { endings: readEndings(p.endings, stats, rp.endings) }
        : { opening: typeof p.text === 'string' ? p.text.trim() : '' };
      const next = { ...rp, stats, ...set };
      const before = partText(rp, p.type);
      const after = partText(next, p.type);
      if (after && JSON.stringify(rp[p.type]) !== JSON.stringify(set[p.type])) out.push({ source, target: { kind: 'roleplay', part: p.type, set, was: JSON.stringify(rp[p.type] ?? null) }, before, after, reason: p.reason });
    } else if (p.type === 'system' && p.text && p.text.trim() !== chat.systemPrompt.trim()) {
      out.push({ source, target: { kind: 'system' }, before: chat.systemPrompt, after: p.text, reason: p.reason });
    } else if (p.type === 'title' && p.text && p.text.trim() !== chat.title) {
      out.push({ source, target: { kind: 'title' }, before: chat.title, after: p.text.trim().slice(0, 80), reason: p.reason });
    } else if (p.type === 'style-add' && p.name && p.text) {
      out.push({ source, target: { kind: 'style-add', module: { id: newEntry().id, name: p.name.trim() } as StyleModule }, before: '', after: p.text, reason: p.reason });
    } else if ((p.type === 'style-edit' || p.type === 'style-on' || p.type === 'style-off') && p.style) {
      const mod = (s.settings.styles ?? []).find((m) => m.name.trim().toLowerCase() === p.style.trim().toLowerCase());
      if (!mod) {
        if (p.type !== 'style-on' || !adding.has(p.style.trim().toLowerCase())) skip(`a change to the Style module "${p.style}", which isn't in the Library`);
        continue;
      }
      if (p.type === 'style-edit' && p.text && p.text.trim() !== mod.text.trim()) out.push({ source, target: { kind: 'style-edit', styleId: mod.id, name: mod.name }, before: mod.text, after: p.text, reason: p.reason });
      if (p.type !== 'style-edit' && (p.type === 'style-on') !== !!chat.styleIds?.includes(mod.id)) out.push({ source, target: { kind: 'style-toggle', styleId: mod.id, name: mod.name, on: p.type === 'style-on' }, before: '', after: '', reason: p.reason });
    } else if (p.type === 'outline' && typeof p.text === 'string' && p.text.trim() && p.text.trim() !== (chat.outline?.text ?? '').trim()) {
      out.push({ source, target: { kind: 'outline' }, before: chat.outline?.text ?? '', after: p.text.trim(), reason: p.reason });
    } else if (p.type === 'tags' && Array.isArray(p.tags)) {
      const tags = [...new Set(p.tags.filter((t) => typeof t === 'string' && t.trim()).map((t) => t.trim().slice(0, 40)))].slice(0, 20);
      if (tags.length && tags.join('; ') !== (chat.tags ?? []).join('; ')) out.push({ source, target: { kind: 'tags', tags }, before: (chat.tags ?? []).join('; '), after: tags.join('; '), reason: p.reason });
    } else if (p.type === 'length' && LENGTH_ORDER.includes(p.value as LengthBucket) && p.value !== chat.length) {
      out.push({ source, target: { kind: 'length', value: p.value }, before: '', after: p.value, reason: p.reason });
    }
  }
  return out;
}

// After each reply: count new words and check once enough story has built up.
replyHooks.push(async ({ chatId, newText }) => {
  const chat = useStore.getState().chats.find((c) => c.id === chatId);
  if (!chat) return;
  const every = chat.updatesEvery ?? DEFAULT_UPDATES_EVERY;
  if (every <= 0) return;
  const words = (chat.wordsSinceCheck ?? 0) + countWords(newText);
  if ((every === 1 || words >= every) && !checking.has(chatId)) {
    // Counted now, in case the check is put off or cut short; finishing it starts the count again.
    if (chat.roleplay?.on) await updateChat({ wordsSinceCheck: words }, chatId);
    await afterReply('updates', chatId, (mustFinish) => checkForUpdates(chatId, mustFinish));
  } else await updateChat({ wordsSinceCheck: words }, chatId);
});
