import { memo, useMemo, useRef, useState } from 'react';
import { hideOpenFence, viewReply } from '../context/roleplay';
import { renderMarkdown } from '../lib/markdown';
import {
  currentChat, findModel, modelFor, providerFor,
  ui, continueReply, resumeReply, duplicateChat, deleteFrom, deleteMessage, deleteSwipe, editMessage, modelLabel, regenerate, swipe, useStore,
} from '../store/store';
import { isPayg, money, priceOf, tokenCost } from '../providers/billing';
import { activeSwipe, type Message } from '../types';
import { RoleplayFoot } from './StatusCard';
import { ClicheChip, MessageCards, RewriteBox } from './MessageTools';
import { useCliches, useHighlight } from './messageHooks';

/** Opens a ⋯ menu upward when the message box (or the end of the page) would hide it and there's more room above. */
function placeMenu(d: HTMLDetailsElement) {
  d.classList.remove('up');
  const menu = d.querySelector('.more-menu');
  const view = d.closest('.messages')?.getBoundingClientRect();
  if (!d.open || !menu || !view) return;
  const at = d.getBoundingClientRect();
  const below = view.bottom - at.bottom;
  d.classList.toggle('up', menu.getBoundingClientRect().height + 4 > below && at.top - view.top > below);
}

// A ⋯ menu closes when you tap anywhere else.
if (typeof document !== 'undefined')
  document.addEventListener('pointerdown', (e) => {
    for (const d of document.querySelectorAll<HTMLDetailsElement>('details.more[open]')) if (!d.contains(e.target as Node)) d.open = false;
  });

interface Props {
  m: Message;
  isLast: boolean;
  outOfContext: boolean;
}

export const MessageItem = memo(function MessageItem({ m, isLast, outOfContext }: Props) {
  const streaming = useStore((s) => s.streamingId === m.id);
  const busy = useStore((s) => !!s.streamingId);
  const resuming = useStore((s) => !!s.resuming);
  const model = useStore((s) => findModel(activeSwipe(m).modelKey, s.models));
  // Paying per token, a dropped reply isn't tried again for ever: what sending the story again costs.
  const cutOff = !!activeSwipe(m).finishReason?.startsWith('interrupted');
  const payg = useStore((s) => cutOff && isPayg(providerFor(modelFor(currentChat(s), s), s)));
  const again = useStore((s) => {
    const price = payg && s.lastContext ? priceOf(modelFor(currentChat(s), s)) : undefined;
    return price ? tokenCost(price, s.lastContext!.tokens.total, 0) : 0;
  });
  const busyWait = useStore((s) => (s.streamingId === m.id ? s.busyWait : undefined));
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const sw = activeSwipe(m);
  // Roleplay: the status block and suggested actions are shown on their own, below the story text.
  const playing = useStore((s) => !!currentChat(s)?.roleplay?.on);
  const player = useStore((s) => (m.role === 'user' && currentChat(s)?.roleplay?.on ? currentChat(s)?.roleplay?.player : undefined));
  const endingName = useStore((s) => (sw.ending ? currentChat(s)?.roleplay?.endings.find((e) => e.id === sw.ending)?.name : undefined));
  const prose = useMemo(() => (playing && m.role === 'assistant' ? viewReply({ content: streaming ? hideOpenFence(sw.content) : sw.content }).prose : sw.content), [playing, m.role, streaming, sw.content]);
  const html = useMemo(() => renderMarkdown(prose), [prose]);
  const body = useRef<HTMLDivElement>(null);
  const hits = useCliches(m, !streaming && !editing);
  useHighlight(body, hits, html);

  const startEdit = () => {
    setDraft(sw.content);
    setEditing(true);
  };
  const saveEdit = async (andRegen = false) => {
    await editMessage(m.id, draft);
    setEditing(false);
    if (andRegen) await regenerate(m.id);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(prose);
    } catch {
      // No clipboard access (an older browser, or the page isn't allowed): the old way still works.
      const ta = document.createElement('textarea');
      ta.value = prose;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) return useStore.setState({ error: 'Couldn’t copy: the browser didn’t allow it. Select the text and copy it by hand.' });
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <div className={`msg msg-${m.role}${outOfContext ? ' msg-out' : ''}${isLast ? ' msg-last' : ''}`} data-mid={m.id} tabIndex={-1}>
      <div className="msg-head">
        {player?.picture && <img className="rp-face" src={player.picture} alt="" />}
        <span className="msg-role" title={playing && m.role === 'assistant' ? modelLabel(model) : undefined}>{m.role === 'assistant' ? (playing ? 'Narrator' : modelLabel(model)) : m.role === 'user' ? player?.name.trim() || 'You' : 'System'}</span>
        {sw.usage?.cost !== undefined && !streaming && (
          <span className="muted tiny msg-cost" title={`What this version cost to write${sw.usage.costEstimated ? ' (an estimate from the list price; the real charge can be lower)' : ''}.${sw.usage.prompt ? ` ${sw.usage.prompt.toLocaleString()} tokens sent${sw.usage.cached ? ` (${sw.usage.cached.toLocaleString()} at the cheaper repeated-text rate)` : ''}, ${(sw.usage.completion ?? 0).toLocaleString()} written.` : ''}`}>
            {sw.usage.costEstimated ? '~' : ''}{money(sw.usage.cost)}
          </span>
        )}
        {outOfContext && <span className="badge" title="Older than what fits in the context window">out of context</span>}
        {m.swipes.length > 1 || (m.role === 'assistant' && isLast) ? (
          <span className="swipes">
            <button className="icon" disabled={busy || m.activeSwipe === 0} onClick={() => swipe(m.id, -1)} title="Previous version">‹</button>
            <span>{m.activeSwipe + 1}/{m.swipes.length}</span>
            <button
              className="icon"
              disabled={busy || (m.activeSwipe >= m.swipes.length - 1 && !(m.role === 'assistant' && isLast))}
              onClick={() => swipe(m.id, 1)}
              title={m.activeSwipe >= m.swipes.length - 1 ? 'Generate another version' : 'Next version'}
            >›</button>
          </span>
        ) : null}
      </div>

      {sw.reasoning && (
        <details className="reasoning" open={streaming && !sw.content}>
          <summary>{streaming && !sw.content ? 'Thinking…' : 'Reasoning'}</summary>
          <div className="reasoning-body">{sw.reasoning}</div>
        </details>
      )}

      {busyWait && <p className="muted small" role="status"><span className="spinner" /> {busyWait}</p>}

      {endingName && <div className="rp-ending-title">Ending: {endingName}</div>}

      {editing ? (
        <div className="edit">
          <textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(20, draft.split('\n').length + 2)} />
          <div className="row">
            <button onClick={() => saveEdit()}>Save</button>
            {m.role === 'user' && <button onClick={() => saveEdit(true)} disabled={busy}>Save &amp; regenerate</button>}
            <button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div ref={body} className="msg-body markdown" dangerouslySetInnerHTML={{ __html: html || (streaming && !sw.reasoning ? '<span class="cursor">▍</span>' : '') }} />
      )}

      {m.attachments?.length ? (
        <div className="attach-row">
          {m.attachments.map((a) => (
            a.kind === 'image'
              ? <a key={a.id} href={a.dataUrl} target="_blank" rel="noreferrer" className="attach big"><img src={a.dataUrl} alt={a.name} /></a>
              : <details key={a.id} className="attach file"><summary>📄 {a.name}</summary><pre>{a.text?.slice(0, 4000)}</pre></details>
          ))}
        </div>
      ) : null}
      {sw.error && <div className="msg-error">⚠ {sw.error}</div>}
      {sw.finishReason === 'length-soft' && !streaming && (
        <div className="msg-note">
          Stopped at a clean break because it ran well past your length setting.{' '}
          {isLast && <button className="small" disabled={busy} onClick={() => continueReply(m.id)}>Continue</button>}
        </div>
      )}
      {sw.finishReason?.startsWith('interrupted') && !streaming && !resuming && (
        <div className="msg-note">
          {sw.finishReason === 'interrupted-bg' ? 'Interrupted when the app went to the background.' : 'The connection dropped before this reply finished.'}{' '}
          {payg && <>Going on sends the story again{again ? `, which costs up to ${money(again)} plus what it writes` : ', at the usual cost'}.{' '}</>}
          <button className="small" disabled={busy} onClick={() => resumeReply(m.id)}>{sw.content.trim() ? 'Continue' : 'Try again'}</button>
        </div>
      )}
      {sw.finishReason === 'length' && !streaming && (
        sw.content.trim() ? (
          <div className="msg-note">
            Stopped at the length limit.{' '}
            {isLast && <button className="small" disabled={busy} onClick={() => continueReply(m.id)}>Continue</button>}
          </div>
        ) : (
          <div className="msg-note">
            Ran out of room while thinking, before writing a reply. Press Retry: replies can now use all the space left in
            the context. If it keeps happening, set a hard cap in the Story panel, Setup, Generation settings.
          </div>
        )
      )}

      {!editing && <RoleplayFoot m={m} isLast={isLast} streaming={streaming} />}
      {!editing && !streaming && <ClicheChip m={m} hits={hits} />}
      {!editing && !streaming && <MessageCards m={m} />}
      {!editing && !streaming && <RewriteBox m={m} />}

      {!editing && !streaming && (
        <div className="msg-actions">
          <button className="ghost" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          <button className="ghost" onClick={startEdit} disabled={busy}>Edit</button>
          {m.role !== 'system' && <button className="ghost" onClick={() => ui.openRewrite({ messageId: m.id })} disabled={busy} title="Rewrite with your feedback, or proofread. Highlight text to work on just part of it.">Rewrite</button>}
          <button className="ghost" onClick={() => regenerate(m.id)} disabled={busy} title={m.role === 'assistant' ? 'New version of this reply' : 'Regenerate the reply to this'}>Retry</button>
          <details className="more" onToggle={(e) => placeMenu(e.currentTarget)} onClick={(e) => { if ((e.target as HTMLElement).tagName === 'BUTTON') (e.currentTarget as HTMLDetailsElement).open = false; }}>
            <summary title="More">⋯</summary>
            <div className="more-menu">
              <button className="ghost" onClick={() => ui.openRetcon({ fromId: m.id })} disabled={busy} title="Change a fact from here on: only the sentences that contradict it are rewritten">Retcon from here…</button>
              {!isLast && <button className="ghost" onClick={() => duplicateChat(m.chatId, m.id)} disabled={busy} title="Copy the story up to here into a new story, to try a different direction">Branch from here</button>}
              {m.swipes.length > 1 && <button className="ghost" onClick={() => deleteSwipe(m.id)} disabled={busy}>Delete this version</button>}
              <button className="ghost" onClick={() => deleteMessage(m.id)} disabled={busy}>Delete message</button>
              {!isLast && (
                <button className="ghost danger" disabled={busy} onClick={() => confirm('Delete this message and everything after it?') && deleteFrom(m.id)}>
                  Delete from here to the end
                </button>
              )}
            </div>
          </details>
        </div>
      )}
    </div>
  );
});
