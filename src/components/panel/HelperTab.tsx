import { useEffect, useMemo, useRef, useState } from 'react';
import { answerFromThinking, askHelper, clearThread, helperThinks, deleteHelperMessage, editHelperMessage, helpersFor, isOldHelper, retryHelper, stopHelper } from '../../features/helper';
import { renderMarkdown } from '../../lib/markdown';
import { currentChat, saved, saveSettings, ui, updateChat, useStore } from '../../store/store';
import type { Chat } from '../../types';
import { jobModel, jobModelName, pickableModels } from '../../ai/jobs';
import { SuggestionCard } from './SuggestionCard';
import { useStickyScroll } from '../useStickyScroll';
import { useDraft } from '../useDraft';
import { useHelperContext } from '../../features/helperContext';
import { startersFor, withStarter } from '../../features/helperStarters';
import { codexBooksFor } from '../../store/store';
import type { BudgetResult } from '../../ai/budget';
import { accept } from '../../store/suggestions';
import type { HelperMessage } from '../../types';

/** Talk to a Helper about this story; its proposed changes show as cards right in the conversation. */
export function HelperTab({ popped = false }: { popped?: boolean }) {
  const chat = useStore((s) => currentChat(s));
  const chosen = useStore((s) => s.helperId);
  const threads = useStore((s) => s.helperThreads);
  const suggestions = useStore((s) => s.suggestions);
  const hasStory = useStore((s) => s.messages.length > 0);
  const written = useStore((s) => s.messages.some((m) => m.role === 'assistant'));
  const box = useRef<HTMLTextAreaElement>(null);
  // Same rule as the story box: Enter sends on a keyboard (if that setting is on), but on touch screens it's a new line.
  const enterSends = useStore((s) => s.settings.enterToSend) && !(typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches);
  const anyLive = useStore((s) => s.helperLive);
  const seen = useHelperContext((s) => s.last);
  const fresh = !hasStory && !chat?.writing.background.trim();
  // Each story remembers the Helper you last used with it, through reloads.
  const last = chat ? saved(`lastHelper:${chat.id}`) : undefined;
  // Helpers no longer listed in every story still are where this story has a chat with one.
  const helpers = helpersFor(!!chat?.roleplay?.on, [
    ...threads.filter((t) => t.chatId === chat?.id && t.messages.length).map((t) => t.helperId),
    ...(last === 'helper-style' ? [last] : []),
  ]);
  const helper = helpers.find((h) => h.id === last) ?? helpers.find((h) => h.id === chosen) ?? helpers.find((h) => h.id === (chat?.roleplay?.on ? 'helper-gm' : fresh ? 'helper-new-story' : 'helper-story'))!;
  const picked = useStore((s) => s.settings.helperModels?.[helper.id]);
  const models = useStore((s) => s.models);
  const defaultName = jobModelName('helper', chat);
  const choices = useMemo(() => pickableModels(chat), [chat, models]); // eslint-disable-line react-hooks/exhaustive-deps
  const thinking = useStore((s) => s.settings.helperThinking?.[helper.id]);
  const thinks = useMemo(() => helperThinks(helper.id), [helper.id, thinking, picked]); // eslint-disable-line react-hooks/exhaustive-deps
  const canThink = jobModel('helper', chat, { key: picked })?.thinking;
  const setThinking = (v: 'on' | 'off') => saveSettings({ helperThinking: { ...useStore.getState().settings.helperThinking, [helper.id]: v } });
  const pickModel = (key: string) => saveSettings({ helperModels: { ...useStore.getState().settings.helperModels, [helper.id]: key || undefined } as Record<string, string> });
  // Unsent text is kept per story and Helper, through tab switches and reloads.
  const [text, setText] = useDraft(chat ? `helper:${chat.id}:${helper.id}` : undefined);
  // Grows upward with what's typed, up to a third of the Helper's area, then scrolls inside.
  // Dragging the grip on its top edge sets a fixed height instead (double-click to go back to auto).
  const [fixed, setFixed] = useState(() => Number(saved('ui:helperBox')) || 0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (fixed) { el.style.height = `${fixed}px`; return; }
    const area = el.closest('.helper')?.clientHeight || window.innerHeight;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 64), Math.max(96, area / 3))}px`;
  }, [text, fixed, popped]);
  const grip = (e: React.PointerEvent) => {
    const el = box.current;
    if (!el) return;
    e.preventDefault();
    const y0 = e.clientY, h0 = el.offsetHeight;
    const max = (el.closest('.helper')?.clientHeight || window.innerHeight) * 0.8;
    let h = h0;
    const move = (m: PointerEvent) => { h = Math.round(Math.min(max, Math.max(48, h0 + y0 - m.clientY))); el.style.height = `${h}px`; };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      setFixed(h); try { localStorage.setItem('ui:helperBox', String(h)); } catch { /* ignore */ }
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  };
  const autoSize = () => { setFixed(0); try { localStorage.removeItem('ui:helperBox'); } catch { /* ignore */ } };
  const thread = chat && threads.find((t) => t.chatId === chat.id && t.helperId === helper.id);
  // The reply runs in the background, so it is shown from the store: closing the panel loses nothing.
  const mine = anyLive && chat && anyLive.chatId === chat.id && anyLive.helperId === helper.id ? anyLive : undefined;
  const live = mine && !mine.error ? mine.text : undefined;
  const busy = !!anyLive && !anyLive.error; // one Helper reply at a time
  // Follow the reply only while you're at the bottom, so you can read back or press Accept.
  const scroll = useStickyScroll<HTMLDivElement>(`${thread?.messages.length}:${live?.length}:${mine?.phase}`);
  if (!chat) return null;

  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    setText('');
    void askHelper(chat.id, helper.id, t);
  };
  const edit = async (i: number) => {
    setText(await editHelperMessage(chat.id, helper.id, i));
    requestAnimationFrame(() => box.current?.focus());
  };
  const count = thread?.messages.length ?? 0;
  const starters = helper.id === 'helper-story'
    ? startersFor({
        written, codexEntries: codexBooksFor(chat).reduce((n, b) => n + b.entries.length, 0),
        background: !!chat.writing.background.trim(), outline: !!chat.outline?.text.trim(),
      })
    : [];
  const fill = (x: (typeof starters)[number]) => {
    const next = withStarter(text, x, starters);
    setText(next);
    requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(next.length, next.length); });
  };

  return (
    <div className={`panel-body helper${popped ? ' popped' : ''}`} ref={scroll.ref} onScroll={scroll.onScroll}>
      <div className="helper-top">
        <div className="row">
          <select value={helper.id} onChange={(e) => ui.openHelper(e.target.value)}>
            {helpers.map((h) => <option key={h.id} value={h.id}>{h.name}{isOldHelper(h) ? ' (earlier chat)' : ''}</option>)}
          </select>
          <span className="spacer" />
          {popped
            ? <button className="small ghost" onClick={() => ui.popHelper(false)} title="Put the Helper back in the side panel">⇲ Back to sidebar</button>
            : <button className="small ghost helper-pop" onClick={() => ui.popHelper(true)} title="Trial: open the Helper in a large window">⇱ Pop out</button>}
          {count > 0 && <button className="small ghost" onClick={() => confirm('Clear this conversation? Its open suggestions stay in Suggestions.') && clearThread(chat.id, helper.id)}>Start over</button>}
        </div>
        <label className="helper-model small">
          <span className="muted">Model</span>
          <select value={picked && choices.some((c) => c.key === picked) ? picked : ''} onChange={(e) => void pickModel(e.target.value)} title="The model this Helper uses. Pick a faster one for quick edits; remembered for this Helper.">
            <option value="">{defaultName ? `Default (${defaultName})` : 'Default'}</option>
            {choices.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
          </select>
          <select className="helper-think" value={canThink === 'always' ? 'on' : canThink ? (thinks ? 'on' : 'off') : 'off'} disabled={canThink !== 'optional'} onChange={(e) => void setThinking(e.target.value as 'on' | 'off')}
            title={canThink === 'optional' ? 'Thinking first gives better plans but takes longer. Remembered for this Helper.' : canThink === 'always' ? 'This model always thinks first.' : "This model doesn't think first."}>
            <option value="on">Thinking on</option>
            <option value="off">Thinking off</option>
          </select>
        </label>
      </div>
      <p className="muted small">
        {helper.blurb} It sees this story's setup and recent text, and suggests changes for you to accept.
      </p>
      {isOldHelper(helper) && (
        <p className="muted small">This chat is kept as it was. <button className="link small" onClick={() => ui.openHelper('helper-story')}>Go to the Story helper</button></p>
      )}
      {helper.research && <StoryWikis chat={chat} />}
      {seen && seen.chatId === chat.id && seen.helperId === helper.id && <HelperSees b={seen} />}
      <div className="helper-log">
        {thread?.messages.map((m, i) => (
          m.role === 'tool' ? (
            <details key={i} className="helper-lookups">
              <summary className="muted small">🔎 {m.lookups?.map((l) => l.label).join(' · ') || 'Looked things up'}</summary>
              {m.lookups?.some((l) => l.sources.length) && (
                <ul className="small">
                  {m.lookups.flatMap((l) => l.sources).map((x) => <li key={x.url}><a href={x.url} target="_blank" rel="noreferrer">{x.title}</a></li>)}
                </ul>
              )}
              <pre className="lookup-text small">{m.content.slice(0, 4000)}{m.content.length > 4000 ? '\n…' : ''}</pre>
            </details>
          ) : (
          <div key={i} className={`helper-msg ${m.role}`}>
            {m.reasoning && <Thoughts text={m.reasoning} />}
            {m.role === 'user' ? <p>{m.content}</p> : m.content.trim() && <div className="markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) }} />}
            {m.role === 'assistant' && (m.cut || !m.content.trim()) && (
              <div className="helper-cut small">
                <p>{cutNote(m)}</p>
                {!busy && i === count - 1 && m.reasoning && m.cut !== 'writing' && (
                  <button className="small primary" onClick={() => void answerFromThinking(chat.id, helper.id)}
                    title="Ask again with thinking off, handing it the thinking above to answer from">
                    Answer from its thinking
                  </button>
                )}
              </div>
            )}
            {!busy && (
              <div className="helper-actions">
                <button className="ghost" onClick={() => void navigator.clipboard.writeText(m.content)}>Copy</button>
                {m.role === 'user' && <button className="ghost" onClick={() => void edit(i)} title={i < count - 1 ? 'Edit and send again (the replies after it are removed)' : 'Edit and send again'}>Edit</button>}
                {m.role === 'assistant' && i === count - 1 && <button className="ghost" onClick={() => void retryHelper(chat.id, helper.id)} title="Ask again for this reply">Retry</button>}
                {m.role === 'user' && i === count - 1 && <button className="ghost" onClick={() => void retryHelper(chat.id, helper.id)} title="Send this again">Resend</button>}
                <button className="ghost" onClick={() => void deleteHelperMessage(chat.id, helper.id, i)}>Delete</button>
              </div>
            )}
            {m.role === 'assistant' && helper.id === 'helper-story' && /style modules?\b/i.test(m.content) && (
              <button className="link small" onClick={() => ui.openLibrary(true, 'styles')}>Open Style modules in the Library</button>
            )}
            {m.suggestionIds?.map((id) => {
              const x = suggestions.find((s) => s.id === id);
              return x ? <SuggestionCard key={id} x={x} hideSource /> : null;
            })}
            {(m.suggestionIds?.filter((id) => suggestions.some((s) => s.id === id && s.status === 'pending')).length ?? 0) > 1 && (
              <button className="small primary" onClick={async () => { for (const id of m.suggestionIds!) await accept(id); }}>Accept all</button>
            )}
          </div>
          )
        ))}
        {live !== undefined && mine && (
          <div className="helper-msg assistant">
            {mine.thoughts && <Thoughts text={mine.thoughts} live />}
            {live.replace(/```changes[\s\S]*$/i, '').trim() && <div className="markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(live.replace(/```changes[\s\S]*$/i, '')) }} />}
            <HelperProgress live={mine} />
          </div>
        )}
        {mine?.error && (
          <p className="error small">
            {mine.error} <button className="small ghost" onClick={() => void retryHelper(chat.id, helper.id)}>Try again</button>
          </p>
        )}
      </div>
      <div className="helper-input">
        {scroll.away && <button className="jump-latest" onClick={scroll.jump}>{live !== undefined ? '↓ Follow the reply' : '↓ Latest'}</button>}
        <div className="helper-grip" onPointerDown={grip} onDoubleClick={autoSize} title="Drag to resize the message box. Double-click to size it automatically." />
        {starters.length > 0 && live === undefined && (
          <div className={`helper-starters${text.trim() ? ' typing' : ''}`} role="group" aria-label="Things to ask">
            {starters.map((x) => <button key={x.label} className="small" onClick={() => fill(x)} title="Puts this in the box, to change or send">{x.label}</button>)}
          </div>
        )}
        <textarea
          ref={box}
          rows={2}
          value={text}
          placeholder={helper.id === 'helper-gm' ? 'Describe the game you want, or what should change in it…' : helper.id === 'helper-character' ? 'Who do you want to be in this world?' : helper.id === 'helper-new-story' ? 'Describe the story you want to write…' : helper.id === 'helper-research' ? 'What should we look into? e.g. "The Witcher: Yennefer and Geralt before the books start"' : 'What would you like to change?'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && enterSends && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
        />
        {live !== undefined
          ? <button onClick={stopHelper} title="Stop; what it has written so far is kept">Stop</button>
          : <button className="primary" disabled={!text.trim() || busy} onClick={send} title={busy ? 'Another Helper is replying' : undefined}>Send</button>}
      </div>
    </div>
  );
}

const words = (chars: number) => Math.round(chars / 5.5).toLocaleString();

/** Why a Helper reply has no (or only part of an) answer, and what can be done. */
function cutNote(m: HelperMessage): string {
  const thought = m.reasoning ? `about ${words(m.reasoning.length)} words` : '';
  switch (m.cut) {
    case 'thinking':
      return `It ran out of room while thinking (${thought}) and never got to the answer. Its thinking is kept above: answer from it, or Retry.`;
    case 'writing':
      return 'The reply was cut off: it hit the length limit partway through. Retry, or ask it to carry on.';
    case 'stopped':
      return m.reasoning ? `Stopped while thinking (${thought}). Its thinking is kept above.` : 'Stopped before it answered.';
    case 'failed':
      return m.reasoning ? `The reply failed after ${thought} of thinking. Its thinking is kept above.` : 'The reply failed.';
    default:
      return 'It gave no answer.';
  }
}

/** The Helper's thinking, folded away (open while it's still thinking). */
function Thoughts({ text, live = false }: { text: string; live?: boolean }) {
  return (
    <details className="reasoning" open={live || undefined}>
      <summary>{live ? 'Thinking' : 'Thought'} (~{words(text.length)} words)</summary>
      <div className="reasoning-body">{text}</div>
    </details>
  );
}

/** What the Helper is doing and for how long, so a slow reply doesn't look stuck. */
function HelperProgress({ live }: { live: NonNullable<ReturnType<typeof useStore.getState>['helperLive']> }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const secs = Math.max(0, Math.floor((now - (live.startedAt ?? now)) / 1000));
  const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  // Suggestions are written as a block after the words; count them as they arrive.
  const block = live.text.match(/```changes([\s\S]*)$/i)?.[1];
  const cards = block ? (block.match(/"type"\s*:/g) ?? []).length : 0;
  const words = Math.round((live.reasoning ?? 0) / 5.5);
  const what =
    block !== undefined ? `Writing suggestions${cards ? ` (${cards} so far)` : ''}`
    : live.phase === 'writing' ? 'Writing'
    : live.phase === 'thinking' ? `Thinking it through (~${words.toLocaleString()} words)`
    : live.phase === 'sent' ? 'Waiting for the model to start'
    : live.phase === 'looking' ? (live.doing || 'Looking things up')
    : live.phase === 'busy' ? 'Your plan is busy with another request; trying again shortly'
    : 'Queued behind another job';
  return (
    <p className="helper-progress muted small">
      <span className="spinner" /> {what} · {time}
      {secs > 20 && live.phase !== 'writing' && block === undefined && <span> · You can close this panel; the reply will wait here.</span>}
    </p>
  );
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** What went into the Helper's last request, and what had to give way to fit the model's window. */
function HelperSees({ b }: { b: BudgetResult }) {
  const cut = b.report.filter((r) => r.status !== 'full');
  return (
    <details className="helper-ctx small">
      <summary className="muted">
        Last request: {k(b.total)}{b.limit ? ` of ${k(b.limit)}` : ''} tokens, {k(b.reply)} for the reply
        {cut.length || b.folded ? ` · ${[cut.length && `${cut.length} part${cut.length === 1 ? '' : 's'} shortened`, b.folded && `${b.folded} older message${b.folded === 1 ? '' : 's'} recapped`].filter(Boolean).join(', ')}` : ' · nothing left out'}
      </summary>
      <table>
        <tbody>
          {b.report.map((r) => (
            <tr key={r.id} className={r.status === 'full' ? '' : 'cut'}>
              <td>{r.label.replace(/ \(.*\)$/, '')}</td>
              <td>{r.status === 'full' ? k(r.tokens) : `${k(r.tokens)} of ${k(r.full)}`}</td>
              <td className="muted">{r.status === 'full' ? '' : r.status}</td>
            </tr>
          ))}
          {b.folded > 0 && <tr className="cut"><td>Earlier chat</td><td>{b.folded} message{b.folded === 1 ? '' : 's'}</td><td className="muted">recapped</td></tr>}
        </tbody>
      </table>
    </details>
  );
}

/** The wikis a research Helper uses for this story, besides Wikipedia and Fandom. One that worked is added by itself. */
function StoryWikis({ chat }: { chat: Chat }) {
  const [adding, setAdding] = useState('');
  const wikis = chat.wikis ?? [];
  const add = () => {
    const w = adding.trim();
    if (w && !wikis.includes(w)) void updateChat({ wikis: [...wikis, w] }, chat.id);
    setAdding('');
  };
  return (
    <div className="story-wikis small">
      <span className="muted" title="Wikipedia and Fandom wikis work without adding them. Add a series' own wiki (any MediaWiki site) so lookups use it.">Wikis:</span>
      {wikis.map((w) => (
        <span key={w} className="tag-chip">{w.replace(/^https?:\/\//, '').replace(/\/$/, '')} <button className="icon small" title="Remove" onClick={() => void updateChat({ wikis: wikis.filter((x) => x !== w) }, chat.id)}>✕</button></span>
      ))}
      <input value={adding} placeholder={wikis.length ? 'Add another' : 'Wikipedia and Fandom; add another, e.g. lessonsinlove.wiki'} onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} onBlur={add} />
    </div>
  );
}
