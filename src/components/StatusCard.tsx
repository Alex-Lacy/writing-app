import { useEffect, useState } from 'react';
import { clampStat, endingsReady, statIn, statReason, statusSections, turnsIn, viewReply, tidyStatus, withoutEnding } from '../context/roleplay';
import { editStatus, fillBlocks, keepPlaying, playEnding } from '../features/roleplay';
import { currentChat, isPhone, save, saved, send, useStore } from '../store/store';
import { activeSwipe, type Message, type Roleplay, type RpStat } from '../types';

/** Gauges for the stats a status mentions, with how far each moved since the turn before. */
export function StatBars({ stats, values, before }: { stats: RpStat[]; values: Record<string, number | undefined>; before?: Record<string, number | undefined> }) {
  return (
    <div className="rp-stats">
      {stats.map((s) => {
        const v = values[s.id];
        if (v === undefined) return null;
        const was = before?.[s.id];
        const moved = was === undefined ? 0 : v - was;
        return (
          <div key={s.id} className="rp-stat" title={s.rule}>
            <span className="rp-stat-name">{s.icon} {s.name}</span>
            <span className="rp-stat-num">{v}<span className="muted">/{s.max}</span>{moved !== 0 && <em className={moved > 0 ? 'up' : 'down'}> {moved > 0 ? `+${moved}` : `−${-moved}`}</em>}</span>
            <span className="rp-bar" role="meter" aria-label={s.name} aria-valuemin={s.min} aria-valuemax={s.max} aria-valuenow={v}><span style={{ width: `${(100 * (clampStat(s, v) - s.min)) / Math.max(1, s.max - s.min)}%` }} /></span>
          </div>
        );
      })}
    </div>
  );
}

const OPEN = 'ui:rpStatusOpen';
/** Whether the newest status shows whole: as last left, else open except on a phone. */
const opensWhole = () => { const v = saved(OPEN); return v ? v === '1' : !isPhone(); };

/** The status block at the end of a reply. The newest is open (on a phone: its first line and gauges); older ones fold to one line. */
function Status({ m, rp, status, isLast, streaming }: { m: Message; rp: Roleplay; status: string; isLast: boolean; streaming: boolean }) {
  const [draft, setDraft] = useState<string>();
  const busy = useStore((s) => !!s.streamingId);
  const turn = useStore((s) => turnsIn(s.messages.slice(0, s.messages.findIndex((x) => x.id === m.id) + 1)));
  // The status before this one, for how the stats moved (a string, so the card only redraws when it changes).
  const prev = useStore((s) => {
    const at = s.messages.findIndex((x) => x.id === m.id);
    for (let i = at - 1; i >= 0; i--) {
      const t = s.messages[i].role === 'assistant' ? viewReply(activeSwipe(s.messages[i])).status : undefined;
      if (t) return t;
    }
  });
  const text = withoutEnding(tidyStatus(status, streaming ? turn || 1 : turn, rp));
  const values = Object.fromEntries(rp.stats.map((s) => [s.id, statIn(status, s)]));
  const before = Object.fromEntries(rp.stats.map((s) => [s.id, (prev ? statIn(prev, s) : undefined) ?? s.start]));
  const shown = rp.stats.filter((s) => values[s.id] !== undefined);
  const why = shown.flatMap((s) => {
    const moved = values[s.id]! - before[s.id]!;
    const reason = moved ? statReason(text, s) : undefined;
    return reason ? [{ id: s.id, text: `${s.name} ${moved > 0 ? `+${moved}` : `−${-moved}`}: ${reason}` }] : [];
  });
  const sections = statusSections(text).map((sec) => sec.filter((l) => !(shown.length && /^stats$/i.test(l.label ?? '')))).filter((sec) => sec.length);
  const head = sections[0]?.[0];
  const headText = head ? `${head.label ? `[${head.label}] ` : ''}${head.text}` : 'Status';

  if (draft !== undefined)
    return (
      <div className="rp-status rp-status-edit">
        <textarea autoFocus aria-label="Status" value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(18, draft.split('\n').length + 1)} />
        <div className="row">
          <button className="small" onClick={() => { void editStatus(m.id, draft); setDraft(undefined); }}>Save</button>
          <button className="small ghost" onClick={() => setDraft(undefined)}>Cancel</button>
          <span className="muted small">The next turn goes on from this.</span>
        </div>
      </div>
    );
  return (
    <details className={`rp-status${isLast ? ' newest' : ''}`} open={isLast && opensWhole()}>
      <summary onClick={(e) => isLast && save(OPEN, (e.currentTarget.parentElement as HTMLDetailsElement).open ? '0' : '1')}>
        <span className="rp-head">{headText}</span>
        {shown.length > 0 && <StatBars stats={shown} values={values} before={before} />}
      </summary>
      {why.length > 0 && <div className="rp-sec rp-why">{why.map((w) => <div key={w.id}>{w.text}</div>)}</div>}
      {sections.map((sec, i) => (
        <div key={i} className="rp-sec">
          {sec.slice(i === 0 ? 1 : 0).map((l, j) => <div key={j} className={/^[▸▹►•-]/.test(l.text) && !l.label ? 'rp-line rp-item' : 'rp-line'}>{l.label && <b>{l.label}</b>} {l.text}</div>)}
        </div>
      ))}
      {!streaming && (
        <div className="rp-tools">
          <button className="ghost" disabled={busy} onClick={() => setDraft(status)} title="Correct the status by hand">Edit status</button>
          {isLast && <Redo id={m.id} what="status" label="Write again" title="Have the status written again from the scene" />}
        </div>
      )}
    </details>
  );
}

function Redo({ id, what, label, title }: { id: string; what: 'status' | 'choices'; label: string; title: string }) {
  const [on, setOn] = useState(false);
  const busy = useStore((s) => !!s.streamingId);
  const run = async () => {
    setOn(true);
    try {
      await fillBlocks(id, what);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') useStore.setState({ error: (e as Error).message });
    } finally {
      setOn(false);
    }
  };
  return <button className="ghost" disabled={busy || on} onClick={() => void run()} title={title}>{on ? <><span className="spinner" /> Working…</> : label}</button>;
}

/** What a roleplay reply ends with: the status, an ending that has been reached, and suggested actions. */
export function RoleplayFoot({ m, isLast, streaming }: { m: Message; isLast: boolean; streaming: boolean }) {
  const chat = useStore((s) => currentChat(s));
  const rp = chat?.roleplay;
  const messages = useStore((s) => (isLast ? s.messages : undefined));
  const waiting = useStore((s) => !!s.waiting || !!s.resuming || !!s.streamingId);
  const on = !!rp?.on && isLast && m.role === 'assistant' && !waiting;
  // Alt+1, Alt+2… play a suggested action without leaving the message box.
  useEffect(() => {
    if (!on) return;
    const key = (e: KeyboardEvent) => {
      const n = e.altKey && !e.ctrlKey && !e.metaKey && !e.repeat ? /^Digit([1-9])$/.exec(e.code)?.[1] : undefined;
      const text = n && viewReply(activeSwipe(m)).choices?.[Number(n) - 1];
      if (!text || document.querySelector('.modal')) return;
      e.preventDefault();
      void send(text);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [on, m]);
  if (!rp?.on || m.role !== 'assistant') return null;
  const sw = activeSwipe(m);
  const { status, choices, prose } = viewReply(sw);
  if (sw.ending) return null;
  const ready = messages && !streaming ? endingsReady(rp, messages) : [];
  const done = !streaming && isLast && !!prose.trim();
  return (
    <>
      {rp.status && status && <Status key={m.activeSwipe} m={m} rp={rp} status={status} isLast={isLast} streaming={streaming} />}
      {ready.map((e) => (
        <div key={e.id} className={`rp-ending rar-${e.rarity ?? 'R'}`}>
          <div><span className="rp-rarity">{e.rarity ?? 'R'}</span> <b>Ending reached: {e.name}</b></div>
          <div className="row">
            <button className="primary small" disabled={waiting} onClick={() => void playEnding(e.id)}>Play this ending</button>
            <button className="small ghost" onClick={() => void keepPlaying(e.id)}>Keep playing</button>
          </div>
        </div>
      ))}
      {isLast && rp.choices > 0 && choices?.length ? (
        <div className="rp-choices">
          {choices.map((c, i) => (
            <div key={i} className="rp-choice">
              <button disabled={waiting} title={`Alt+${i + 1}`} aria-keyshortcuts={`Alt+${i + 1}`} onClick={() => void send(c)}>{c}</button>
              <button className="icon" disabled={streaming} title="Put it in the message box to change it first" aria-label={`Edit action ${i + 1} first`} onClick={() => useStore.setState({ toCompose: { chatId: m.chatId, text: c } })}>✎</button>
            </div>
          ))}
        </div>
      ) : null}
      {done && (
        <div className="rp-tools">
          {rp.status && !status && <Redo id={m.id} what="status" label="Write the status" title="This reply came without a status block" />}
          {rp.choices > 0 && <Redo id={m.id} what="choices" label={choices?.length ? 'Other actions' : 'Suggest actions'} title="Suggest different things to do next" />}
        </div>
      )}
    </>
  );
}
