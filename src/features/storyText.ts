// Plain-text views of a story for side jobs (summaries, suggested updates, Helpers, Proofread).
import { statValues, turnsIn, viewReply } from '../context/roleplay';
import { partText, RP_PART_NAME, type RpPart } from '../context/roleplayParts';
import { bookFolders, normFolder } from '../context/folders';
import { codexBooksFor } from '../store/store';
import { activeSwipe, type Chat, type Message } from '../types';
import { useStore } from '../store/store';

export const msgText = (m: Message) => activeSwipe(m).content.trim();

/** "You:" / "Story:" transcript of messages. */
export function transcript(msgs: Message[]): string {
  return msgs
    .filter((m) => msgText(m))
    .map((m) => `${m.role === 'user' ? 'You' : m.role === 'assistant' ? 'Story' : 'Note'}: ${msgText(m)}`)
    .join('\n\n');
}

/** The game as notes: character, stats, endings, opening, and where play stands. */
function gameText(chat: Chat): string {
  const rp = chat.roleplay!;
  const parts = (['player', 'stats', 'endings', 'opening'] as RpPart[]).map((p) => [p === 'player' ? "The player's character" : RP_PART_NAME[p], partText(rp, p, true)]).filter(([, t]) => t);
  const s = useStore.getState();
  const msgs = chat.id === s.currentChatId ? s.messages : [];
  if (turnsIn(msgs)) {
    const values = statValues(rp, msgs);
    const status = msgs.map((m) => viewReply(activeSwipe(m)).status).findLast(Boolean);
    parts.push(['Now', [`Turn ${turnsIn(msgs)}.`, rp.stats.length ? `Stats: ${rp.stats.map((x) => `${x.name} ${values[x.id]}`).join(', ')}.` : '', status ? `Latest status:\n${status}` : ''].filter(Boolean).join('\n')]);
  }
  const aim = rp.endings.find((e) => e.id === rp.aim);
  if (aim) parts.push(['The game is being steered towards', aim.name]);
  return parts.map(([k, t]) => `### ${k}\n${t}`).join('\n');
}

export interface SetupPart {
  id: 'system' | 'roleplay' | 'background' | 'canon' | 'steering' | 'outline' | 'tags' | 'styles' | 'stylesOff' | 'codex' | 'summary';
  label: string;
  text: string;
  /** Codex entries (or Library modules) one by one, so a budget can keep the relevant ones. */
  items?: { text: string; name: string; keys: string[]; always?: boolean }[];
}

/** The story's setup in named parts: system prompt, Background, Steering, Outline, Style, Codex, summary. */
export function setupParts(chat: Chat, opts: { codex?: 'full' | 'names' | 'none'; summary?: boolean; stylesOff?: boolean } = {}): SetupPart[] {
  const parts: SetupPart[] = [];
  const add = (id: SetupPart['id'], label: string, text: string, items?: SetupPart['items']) => { if (text.trim()) parts.push({ id, label, text: text.trim(), items }); };
  add('system', 'System prompt', chat.systemPrompt);
  if (chat.roleplay?.on) add('roleplay', 'Roleplay mode is on: the game', gameText(chat));
  add('background', 'Background (always sent at the top)', chat.writing.background);
  if (chat.canon?.text.trim()) add('canon', `Canon updates${chat.canon.off ? ' (switched off)' : ''} (newer facts; they win over older story text and the summary)`, chat.canon.text);
  add('steering', 'Steering (sent just before each reply)', chat.writing.steering);
  if (chat.outline?.text.trim()) add('outline', `Outline${chat.outline.off ? ' (switched off)' : ''} (the line starting with > is the current beat)`, chat.outline.text);
  if (chat.tags?.length) add('tags', 'Story tags', chat.tags.join('; '));
  const styles = useStore.getState().settings.styles ?? [];
  const on = styles.filter((m) => chat.styleIds?.includes(m.id));
  if (on.length) add('styles', 'Style modules switched on', on.map((m) => `### ${m.name}\n${m.text}`).join('\n\n'));
  const off = styles.filter((m) => !chat.styleIds?.includes(m.id));
  if (off.length && (opts.stylesOff ?? opts.codex === 'full')) add('stylesOff', 'Other Style modules in the Library (off for this story)', off.map((m) => `### ${m.name}\n${m.text}`).join('\n\n'), off.map((m) => ({ name: m.name, keys: [], text: `### ${m.name}\n${m.text}` })));
  const mode = opts.codex ?? 'full';
  if (mode !== 'none') {
    const books = codexBooksFor(chat, useStore.getState());
    const many = books.length > 1;
    // Where an entry sits: its folder, and its book when the story uses more than one.
    const where = (bookName: string, folder?: string) => [many ? `book: ${bookName}` : '', folder ? `folder: ${folder}` : ''].filter(Boolean).join(', ');
    const items: NonNullable<SetupPart['items']> = books.flatMap((b) => b.entries.map((e) => {
      const w = where(b.name, normFolder(e.folder));
      return {
        name: e.name,
        keys: e.keys,
        text: mode === 'names'
          ? `- ${e.name} [${e.keys.join(', ')}]${w ? ` {${w}}` : ''}: ${e.text.slice(0, 160).replace(/\s+/g, ' ')}${e.text.length > 160 ? '…' : ''}`
          : `- ${e.name} (${w ? `${w}; ` : ''}triggers: ${e.keys.join(', ') || 'none'}${e.alwaysOn ? ', always on' : ''}): ${e.text}`,
      };
    }));
    // The folder list goes first and is always kept, so a Helper can file entries into folders that exist.
    const folders = books.map((b) => ({ b, f: bookFolders(b) })).filter((x) => x.f.length);
    if (items.length && folders.length && mode === 'full')
      items.unshift({ name: '', keys: [], always: true, text: `Folders: ${folders.map((x) => (many ? `${x.b.name}: ` : '') + x.f.join(', ')).join('; ')}` });
    if (items.length) add('codex', 'Codex entries', items.map((i) => i.text).join('\n'), items);
  }
  if (opts.summary !== false && chat.summary?.length) add('summary', 'Story so far (summary parts, oldest first)', chat.summary.map((p, i) => `[Part ${i + 1}${p.merged ? ', earlier story' : ''}] ${p.text}`).join('\n\n'));
  return parts;
}

/** The story's setup as one block of text: system prompt, Background, Steering, Codex, summary. */
export function setupText(chat: Chat, opts: { codex?: 'full' | 'names' | 'none'; summary?: boolean } = {}): string {
  return setupParts(chat, opts).map((p) => `## ${p.label}\n${p.text}`).join('\n\n');
}
