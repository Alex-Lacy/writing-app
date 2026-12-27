// Rewrite with feedback (Proofread is in proofread.ts), for a whole message or a highlighted passage. The model
// always sees the story around the passage (text before and after it, the setup, the Codex
// entries that come up there, and the summary of anything earlier), even when the passage is in
// a part of the story that has already been summarised: the original messages are still stored.
import { incomplete, runJob } from '../ai/jobs';
import { triggeredEntries } from '../context/codex';
import { countWords } from '../context/length';
import { repo } from '../db/db';
import { codexBooksFor, contextLimitFor, markSummaryStale, useStore } from '../store/store';
import { addSuggestions } from '../store/suggestions';
import { activeSwipe, type Chat, type Message, type Suggestion } from '../types';
import { setupText } from './storyText';

const BEFORE_WORDS = 1800;
const AFTER_WORDS = 500;

const label = (m: Message) => (m.role === 'user' ? 'You' : m.role === 'assistant' ? 'Story' : 'Note');

function takeWords(text: string, n: number, fromEnd: boolean): string {
  const words = text.split(/(\s+)/);
  let count = 0;
  const out: string[] = [];
  const seq = fromEnd ? [...words].reverse() : words;
  for (const w of seq) {
    if (w.trim()) count++;
    if (count > n) break;
    out.push(w);
  }
  return (fromEnd ? out.reverse() : out).join('');
}

export async function messagesOf(chatId: string) {
  const s = useStore.getState();
  return chatId === s.currentChatId ? s.messages : repo.messages(chatId);
}

/** The story around a passage, as one prompt block. A passage running on into later messages ends at `end`. */
export async function storyAround(chat: Chat, messageId: string, from: number, to: number, o: { beforeWords?: number; afterWords?: number; end?: { id: string; to: number } } = {}) {
  const beforeWords = o.beforeWords ?? BEFORE_WORDS;
  const afterWords = o.afterWords ?? AFTER_WORDS;
  const msgs = await messagesOf(chat.id);
  const idx = msgs.findIndex((m) => m.id === messageId);
  const msg = msgs[idx];
  const content = activeSwipe(msg).content;
  // Before: earlier messages (newest last) plus this message up to the passage.
  let before = content.slice(0, from);
  let first = idx;
  for (let i = idx - 1; i >= 0 && countWords(before) < beforeWords; i--) {
    before = `${label(msgs[i])}: ${activeSwipe(msgs[i]).content}\n\n${before}`;
    first = i;
  }
  // The oldest message taken in may be cut short: count it as not fully shown.
  if (countWords(before) > beforeWords && first < idx) first++;
  before = takeWords(before, beforeWords, true);
  const last = o.end ? msgs.findIndex((m) => m.id === o.end!.id) : idx;
  let after = o.end ? activeSwipe(msgs[last]).content.slice(o.end.to) : content.slice(to);
  for (let i = last + 1; i < msgs.length && countWords(after) < afterWords; i++) after += `\n\n${label(msgs[i])}: ${activeSwipe(msgs[i]).content}`;
  after = takeWords(after, afterWords, false);
  // Summary parts for all the story that isn't shown in full above (no gap between the two).
  const earlierIds = new Set(msgs.slice(0, first).map((m) => m.id));
  const summary = (chat.summary ?? []).filter((p) => p.messageIds.some((id) => earlierIds.has(id))).map((p) => p.text).join('\n\n');
  const passage = content.slice(from, to);
  const { hits } = triggeredEntries(codexBooksFor(chat), `${before.slice(-3000)}\n${passage}`, Math.floor(contextLimitFor(chat) * 0.1));
  const codex = hits.map((h) => `- ${h.entry.name}: ${h.entry.text}`).join('\n');
  const notes = [setupText(chat, { codex: 'none', summary: false }), codex && `## Codex entries that come up here\n${codex}`, summary && `## Earlier story (summary)\n${summary}`].filter(Boolean).join('\n\n');
  return { msg, content, passage, before, after, notes, summary, earlierShown: first };
}

export type NewSuggestion = Omit<Suggestion, 'id' | 'chatId' | 'status' | 'createdAt'>;

/** Rewrites a passage (a highlighted part, or a whole message) and offers it as a card. */
export async function rewritePassage(o: { chatId: string; messageId: string; from: number; to: number; feedback: string; source?: 'rewrite' | 'filter'; reason?: string; signal?: AbortSignal }) {
  const chat = useStore.getState().chats.find((c) => c.id === o.chatId);
  if (!chat) return;
  const a = await storyAround(chat, o.messageId, o.from, o.to);
  const res = await runJob({
    job: o.source === 'filter' ? 'filter' : 'rewrite',
    chat,
    label: o.source === 'filter' ? 'Rewriting a cliché' : 'Rewriting',
    signal: o.signal,
    maxTokens: Math.max(800, Math.round(countWords(a.passage) * 4)),
    temperature: 0.7,
    messages: [
      // The passage goes last, right before the instruction: with it in the middle (tested live),
      // small story models carried on writing the story that follows instead of revising it.
      { role: 'system', content: `You are revising one passage of an ongoing piece of fiction. You get the story before it, the story after it, the passage itself and an instruction. Rewrite ONLY the passage, following the instruction. The new version must cover the same moment as the passage: it starts where the passage starts and ends where it ends, so the text after it still follows on. Don't repeat or add events from the text before or after it. Keep the voice, tense, point of view, facts and formatting. Output only the new passage: no quotes around it, no comments, no notes.${a.notes ? `\n\n# Story notes\n${a.notes}` : ''}` },
      { role: 'user', content: `# Story before the passage\n${a.before || '(start of story)'}\n\n# Story after the passage\n${a.after.trim() || '(end of story so far)'}\n\n# THE PASSAGE TO REWRITE\n<passage>\n${a.passage.trim()}\n</passage>\n\n# Instruction\n${o.feedback}\n\nWrite the new version of the passage now.` },
    ],
  });
  const why = incomplete(res);
  if (why) throw new Error(`The rewrite came back ${why}, so nothing was changed. Try again.`);
  const after = res.text.replace(/^\s*<\/?passage>|<\/?passage>\s*$/g, '').trim();
  if (!after || after === a.passage.trim()) return;
  const lead = a.passage.match(/^\s*/)![0];
  const trail = a.passage.match(/\s*$/)![0];
  const card: NewSuggestion = { source: o.source ?? 'rewrite', target: { kind: 'passage', messageId: o.messageId, swipe: a.msg.activeSwipe, from: o.from, to: o.to }, before: a.passage, after: lead + after + trail, reason: o.reason ?? o.feedback };
  return (await addSuggestions(o.chatId, [card]))[0];
}

/** Rewrites a whole message as a new version (swipe), streaming, so the original is one arrow away. */
export async function rewriteMessage(chatId: string, messageId: string, feedback: string) {
  const s = useStore.getState();
  const chat = s.chats.find((c) => c.id === chatId);
  const m0 = (await messagesOf(chatId)).find((m) => m.id === messageId);
  if (!chat || !m0) return;
  const content = activeSwipe(m0).content;
  const a = await storyAround(chat, messageId, 0, content.length);
  // Always work on the newest copy of the message: other edits can land while the job waits.
  const slot = m0.swipes.length;
  const latest = async () => useStore.getState().messages.find((x) => x.id === messageId) ?? (await repo.get('messages', messageId));
  const write = async (change: (m: Message) => Message, persist: boolean) => {
    const cur = await latest();
    if (!cur) return;
    const next = change(cur);
    useStore.setState({ messages: useStore.getState().messages.map((x) => (x.id === next.id ? next : x)) });
    if (persist) await repo.put('messages', next);
  };
  // Same events in new words: a roleplay status and suggested actions still hold.
  const { modelKey, status, choices, ending } = activeSwipe(m0);
  const fresh = () => ({ content: '', createdAt: Date.now(), modelKey, status, choices, ending });
  const setText = (m: Message, text: string) => {
    const swipes = m.swipes.length > slot ? m.swipes : [...m.swipes, fresh()];
    return { ...m, swipes: swipes.map((x, i) => (i === slot ? { ...x, content: text } : x)) };
  };
  // Saved straight away, so switching story while it runs doesn't lose the new version.
  await write((m) => ({ ...m, swipes: [...m.swipes, fresh()], activeSwipe: m.swipes.length }), true);
  try {
    const res = await runJob({
      job: 'rewrite',
      chat,
      label: 'Rewriting the message',
      maxTokens: Math.max(1500, Math.round(countWords(content) * 4)),
      temperature: 0.8,
      onText: (t) => void write((m) => setText(m, t), false),
      messages: [
        { role: 'system', content: `${chat.systemPrompt}\n\nYou are revising one message of an ongoing story. Rewrite it following the instruction, keeping what the instruction doesn't ask to change. Cover the same events: don't carry on into what happens next. Output only the new message.${a.notes ? `\n\n# Story notes\n${a.notes}` : ''}` },
        { role: 'user', content: `# Story before this message\n${a.before || '(start of story)'}\n\n# Story after it\n${a.after.trim() || '(nothing yet)'}\n\n# THE MESSAGE TO REWRITE\n<message>\n${content}\n</message>\n\n# Instruction\n${feedback}\n\nWrite the new version of the message now.` },
      ],
    });
    const why = incomplete(res);
    if (why === 'empty') throw new Error('The rewrite came back empty, so your message is as it was. Try again.');
    if (why) {
      // Half a message must not stand in for the whole one: the original shows again, with the
      // unfinished version kept beside it.
      await write((m) => {
        const next = setText(m, res.text);
        return { ...next, activeSwipe: m0.activeSwipe, swipes: next.swipes.map((x, i) => (i === slot ? { ...x, finishReason: res.finish } : x)) };
      }, true);
      useStore.setState({ error: 'The rewrite was cut off before the end, so your original is showing. The unfinished version is kept as the last one (the › arrow).' });
      return;
    }
    await write((m) => setText(m, res.text), true);
    await markSummaryStale(chatId, messageId);
  } catch (e) {
    // Leave the original showing if the rewrite failed or was stopped.
    await write((m) => ({ ...m, swipes: m.swipes.filter((_, i) => i !== slot), activeSwipe: Math.min(m0.activeSwipe, m.swipes.length - 2) }), true);
    if ((e as Error).name === 'AbortError') return;
    useStore.setState({ error: (e as Error).message });
    throw e;
  }
}

