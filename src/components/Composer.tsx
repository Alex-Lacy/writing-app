import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { LENGTH_BUCKETS, LENGTH_ORDER, type LengthBucket } from '../context/length';
import { isPhone, cancelResume, cancelWait, currentChat, insertMessage, modelFor, readyToWrite, send, stop, ui, updateChat, useStore } from '../store/store';
import type { Attachment, ThinkingMode } from '../types';
import { readAttachment } from '../lib/attach';
import { useDraft } from './useDraft';

/** Phones: this much scrolling through the story (px) folds the message box away for reading. */
const FOLD_AFTER_PX = 240;
/** A flick keeps the story moving for a while after the finger lifts; that still counts as the reader scrolling. */
const MOMENTUM_MS = 1500;
/**
 * The on-screen keyboard covers part of the page, so the reader is writing. Focus alone doesn't say:
 * Android keeps the box focused after the keyboard is put away.
 */
const keyboardUp = () => !!window.visualViewport && window.innerHeight - window.visualViewport.height > 120;

export function Composer({ scroller }: { scroller?: RefObject<HTMLElement | null> }) {
  const streaming = useStore((s) => !!s.streamingId);
  const waiting = useStore((s) => s.waiting);
  const busyWait = useStore((s) => s.busyWait);
  const resuming = useStore((s) => s.resuming);
  const folded = useStore((s) => s.composerHidden);
  // Folded away by itself because the reader is scrolling through the story (phones). Not saved.
  const [away, setAway] = useState(false);
  const hidden = folded || away;
  const enterToSend = useStore((s) => s.settings.enterToSend);
  const chatId = useStore((s) => s.currentChatId);
  const chat = useStore((s) => currentChat(s));
  const model = useStore((s) => modelFor(currentChat(s), s));
  const [text, setText] = useDraft(chatId ? `story:${chatId}` : undefined);
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [width, setWidth] = useState(0);
  // Tapped, and focus hasn't left the message box and its buttons since. Not :focus-within: tapping Hide or
  // Length would then move them from under the finger before the tap lands.
  const [writing, setWriting] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, window.innerHeight * 0.4) + 'px';
  }, [text, width]);
  // Phones: the box goes from one row to full width while it's in use, so its height is worked out again.
  useEffect(() => {
    const el = ta.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(() => setWidth(el.clientWidth));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  // Not on phones: a box in use takes more of the screen, and the story should come first.
  useEffect(() => { if (!isPhone()) ta.current?.focus(); }, [chatId]);
  // A suggested roleplay action to change before sending: added after anything already typed.
  const toCompose = useStore((s) => s.toCompose);
  useEffect(() => {
    if (!toCompose || toCompose.chatId !== chatId) return;
    setText(text.trim() ? `${text.trimEnd()} ${toCompose.text}` : toCompose.text);
    useStore.setState({ toCompose: undefined });
    setAway(false);
    ui.setComposerHidden(false);
    ta.current?.focus();
  }, [toCompose, chatId, text, setText]);
  // Attachments picked in one story must not go out with a message in another.
  const [attsChat, setAttsChat] = useState(chatId);
  if (attsChat !== chatId) {
    setAttsChat(chatId);
    setAtts([]);
    setAway(false);
  }

  // Phones: scroll through the story for a bit and the box gets out of the way; reach the end
  // (or tap ✎) and it comes back. It stays while it holds something: words, a file, a Cancel.
  const state = useRef({ away: false, inUse: false });
  useEffect(() => {
    state.current = { away, inUse: folded || !!text.trim() || atts.length > 0 || !!waiting };
  });
  const pinEnd = useRef(false);
  const show = () => {
    const el = scroller?.current;
    // At the end of the story: keep the last lines in view when the box takes its space back.
    pinEnd.current = !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    state.current.away = false;
    setAway(false);
  };
  useLayoutEffect(() => {
    const el = scroller?.current;
    if (pinEnd.current && el) el.scrollTo({ top: el.scrollHeight });
    pinEnd.current = false;
  }, [hidden, scroller]);
  // The box grew or shrank (typing, tapping into it): someone at the end of the story stays at the end.
  useEffect(() => {
    const el = scroller?.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let was = el.clientHeight;
    const seen = new ResizeObserver(() => {
      if (el.scrollHeight - el.scrollTop - was < 40) el.scrollTop = el.scrollHeight;
      was = el.clientHeight;
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [scroller]);
  useEffect(() => {
    const el = scroller?.current;
    if (!el) return;
    let touching = false;
    let touchEnd = 0;
    let wheel = 0;
    let last = el.scrollTop;
    let travel = 0;
    let lastMove = 0;
    const onTouchStart = () => { touching = true; };
    const onTouchEnd = () => { touching = false; touchEnd = Date.now(); };
    const onWheel = () => { wheel = Date.now(); };
    const onScroll = () => {
      const top = el.scrollTop;
      const moved = Math.abs(top - last);
      last = top;
      const now = Date.now();
      // Only the reader's own scrolling counts, not the view following a reply as it is written.
      if (!(touching || now - touchEnd < MOMENTUM_MS || now - wheel < 300) || !isPhone()) return;
      const toEnd = el.scrollHeight - top - el.clientHeight;
      if (state.current.away) {
        if (toEnd < 8) {
          pinEnd.current = true;
          state.current.away = false;
          setAway(false);
        }
        return;
      }
      if (now - lastMove > 4000) travel = 0;
      lastMove = now;
      travel += moved;
      if (travel < FOLD_AFTER_PX) return;
      if (state.current.inUse || (document.activeElement === ta.current && keyboardUp())) return;
      // Near the end the box would fold and come straight back as the story takes up its space.
      if (toEnd < (wrap.current?.offsetHeight ?? 0) + 60) return;
      travel = 0;
      state.current.away = true;
      setAway(true);
    };
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('scroll', onScroll);
    };
  }, [scroller]);

  const submit = () => {
    if (streaming || waiting || resuming) return;
    // No usable model: keep the text in the box (the error says why) instead of adding it with no reply.
    if (!readyToWrite()) return;
    const t = text;
    const a = atts;
    setText('');
    setAtts([]);
    setWriting(false);
    void send(t, a);
  };

  const coarse = typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
  // Phones: the box is narrow, and a long hint wraps into three lines and makes it that tall.
  const narrow = isPhone();
  const playing = !!chat?.roleplay?.on;

  return (
    <>
    {/* Phones: the message box folded away for reading; these bring it back (or stop a reply). */}
    {hidden && (
      <div className="composer-mini">
        {streaming && <button className="stop small" onClick={stop}>Stop</button>}
        {resuming && !streaming && <span className="muted small composer-mini-note">Picking up…</span>}
        <button className="composer-unfold" title="Show the message box" aria-label="Show the message box" onClick={() => { show(); ui.setComposerHidden(false); }}>✎</button>
      </div>
    )}
    <div ref={wrap} className={`composer-wrap${hidden ? ' folded' : ''}${text || writing ? ' in-use' : ''}`} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setWriting(false); }}>
      {chat && (
        <div className={`composer-opts${model?.thinking ? ' two' : ''}`}>
          <label title="How long replies should be. Sent to the model as a soft instruction; replies that run far past it stop at a clean sentence or paragraph end.">
            <span>Length</span>
            <select value={chat.length ?? 'any'} onChange={(e) => updateChat({ length: e.target.value as LengthBucket })}>
              {LENGTH_ORDER.map((b) => <option key={b} value={b}>{LENGTH_BUCKETS[b].label}</option>)}
            </select>
          </label>
          {model?.thinking && (
            <label title={model.thinking === 'always' ? 'This model always thinks; you can set how hard.' : 'Turn thinking off for speed, or ask for light or deep reasoning.'}>
              <span>Thinking</span>
              <select value={chat.thinking ?? 'default'} onChange={(e) => updateChat({ thinking: e.target.value as ThinkingMode })}>
                <option value="default">Model default</option>
                {model.thinking === 'optional' && <option value="off">Off</option>}
                <option value="light">Light</option>
                <option value="deep">Deep</option>
              </select>
            </label>
          )}
          <button className="icon composer-fold" title="Hide the message box for full-screen reading" aria-label="Hide the message box" onClick={() => { ta.current?.blur(); setWriting(false); ui.setComposerHidden(true); }}><span className="fold-word">Hide </span>⌄</button>
        </div>
      )}
    {atts.length > 0 && (
      <div className="attach-row">
        {atts.map((a) => (
          <span key={a.id} className="attach">
            {a.kind === 'image' ? <img src={a.dataUrl} alt="" /> : <span>📄</span>}
            <span className="attach-name">{a.name}</span>
            <button className="icon" title="Remove" onClick={() => setAtts(atts.filter((x) => x.id !== a.id))}>×</button>
          </span>
        ))}
        {atts.some((a) => a.kind === 'image') && model?.vision !== true && <span className="muted small">This model may not be able to see images; pick one marked Vision.</span>}
      </div>
    )}
    <div className="composer">
      <input
        ref={file} type="file" multiple hidden accept="image/*,text/*,.md,.txt,.json,.csv"
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          for (const f of files) {
            try {
              const a = await readAttachment(f);
              setAtts((x) => [...x, a]);
            } catch (err) {
              useStore.setState({ error: (err as Error).message });
            }
          }
        }}
      />
      <button className="icon attach-btn" title="Attach images or text files" onClick={() => file.current?.click()} disabled={streaming}>📎</button>
      <textarea
        ref={ta}
        value={text}
        rows={1}
        onFocus={() => setWriting(true)}
        placeholder={waiting ?? resuming ?? busyWait ?? (streaming ? 'Writing…' : playing ? 'What do you do?' : narrow ? 'Write the next part…' : 'Write the next part, or send empty to let the AI go on')}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
          if (!imgs.length) return;
          e.preventDefault();
          for (const f of imgs) readAttachment(f).then((a) => setAtts((x) => [...x, a]), (err) => useStore.setState({ error: (err as Error).message }));
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && enterToSend && !coarse && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="composer-buttons">
        {streaming ? (
          <button className="stop" onClick={stop}>Stop</button>
        ) : (
          <>
            <button
              className="ghost small"
              title="Add your text to the story without asking the AI for a reply"
              disabled={!text.trim() || !!waiting || !!resuming}
              onClick={() => { void insertMessage('user', text, atts.length ? atts : undefined); setText(''); setAtts([]); }}
            >Add only</button>
            {waiting
              ? <button onClick={cancelWait} title="Don't send this reply; the side job carries on">Cancel</button>
              : resuming
                ? <button onClick={cancelResume} title="Don't pick the reply up again; it keeps a Continue button">Cancel</button>
                : <button className="primary" onClick={submit}>Send</button>}
          </>
        )}
      </div>
    </div>
    </div>
    </>
  );
}
