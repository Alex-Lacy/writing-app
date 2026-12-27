import { useDeferredValue, useEffect, useMemo } from 'react';
import { turnsIn, viewReply } from '../context/roleplay';
import { beginGame, newGame } from '../features/roleplay';
import { activeSwipe } from '../types';
import { previewFor, currentChat, modelFor, undoDelete, useStore } from '../store/store';
import { MessageItem } from './MessageItem';
import { useStickyScroll } from './useStickyScroll';
import { Composer } from './Composer';
import { SelectionToolbar } from './MessageTools';

export function ChatView() {
  const messages = useStore((s) => s.messages);
  const chat = useStore((s) => currentChat(s));
  const streamingId = useStore((s) => s.streamingId);
  const error = useStore((s) => s.error);
  const helperOpen = useStore((s) => s.panel === 'chat-settings' && s.panelTab === 'helper');
  const hasModel = useStore((s) => !!modelFor(currentChat(s), s));
  const scroll = useStickyScroll<HTMLDivElement>(messages, chat?.roleplay?.on ? '.msg-assistant.msg-last' : undefined);

  // Which messages fall outside the context window right now.
  const lazyChat = useDeferredValue(chat);
  const dropped = useMemo(() => {
    if (!lazyChat || streamingId) return new Set<string>();
    return new Set(previewFor(lazyChat, messages).droppedIds);
  }, [lazyChat, messages, streamingId]);


  return (
    <div className="chat">
      <div
        className="messages"
        ref={scroll.ref}
        onScroll={scroll.onScroll}
      >
        {messages.length === 0 && (
          <div className="empty">
            <h2>{chat?.roleplay?.on ? 'Ready to play' : chat ? 'Start writing' : 'Writing Studio'}</h2>
            {chat?.roleplay?.on ? (
              <>
                <p>{chat.writing.background.trim() ? 'The world is set. Begin, or write your first move below.' : 'Pick a world and make your character in the Roleplay tab of the Story panel (▤), or begin and be surprised.'}</p>
                {hasModel ? <button className="primary" disabled={!!streamingId} onClick={() => void beginGame()}>▶ Begin the game</button> : <p>Pick a model up top first.</p>}
              </>
            ) : helperOpen && chat ? (
              <p>Describe your story to the Helper on the right, then accept its suggestions. Or just start writing below.</p>
            ) : (
              <p>{hasModel ? 'Just start writing below, or press Send with the box empty to let the AI begin.' : 'Pick a model up top, then start writing.'} For a guided setup, use <b>+ New story</b> or the Helper in the Story panel (▤).</p>
            )}
            {!chat?.roleplay?.on && <p>Rather play than write? <button className="link" onClick={() => void newGame()}>Start a game</button>: you play one character and tap what they do.</p>}
            {!chat && location.protocol === 'https:' && !matchMedia('(display-mode: standalone)').matches && (
              <p className="muted small">
                Tip: install it as an app so it opens full-screen and works offline. On iPhone or iPad: Share, then
                Add to Home Screen. On Android or desktop: the install option in your browser's menu.
              </p>
            )}
          </div>
        )}
        {messages.map((m, i) => (
          <MessageItem key={m.id} m={m} isLast={i === messages.length - 1} outOfContext={dropped.has(m.id)} />
        ))}
        {scroll.away && <button className="jump-latest" onClick={scroll.jump}>{streamingId ? '↓ Follow the reply' : '↓ Latest'}</button>}
      </div>
      {chat?.roleplay?.on && <TurnNews />}
      <UndoBar />
      {error && (
        <div className="error-bar" onClick={() => useStore.setState({ error: undefined })}>
          {error} <span className="muted">(tap to dismiss)</span>
        </div>
      )}
      <SelectionToolbar />
      <Composer scroller={scroll.ref} />
    </div>
  );
}

/** Tells screen readers when a turn has been written. */
function TurnNews() {
  const text = useStore((s) => {
    const last = s.messages.at(-1);
    if (s.streamingId || last?.role !== 'assistant') return '';
    const n = viewReply(activeSwipe(last)).choices?.length ?? 0;
    return activeSwipe(last).ending ? 'The ending is ready.' : `Turn ${turnsIn(s.messages)} is ready.${n ? ` ${n} suggested actions follow it.` : ''}`;
  });
  return <div className="sr-only" role="status">{text}</div>;
}

/** "Message deleted. Undo" for a few seconds after a delete. */
function UndoBar() {
  const d = useStore((s) => s.lastDeleted);
  useEffect(() => {
    if (!d) return;
    const t = setTimeout(() => useStore.getState().lastDeleted === d && useStore.setState({ lastDeleted: undefined }), 12_000);
    return () => clearTimeout(t);
  }, [d]);
  if (!d) return null;
  return (
    <div className="undo-bar" role="status">
      {d.label} <button className="small" onClick={() => void undoDelete()}>Undo</button>
    </div>
  );
}
