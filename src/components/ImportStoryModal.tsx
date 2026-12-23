import { useMemo, useRef, useState } from 'react';
import { costLabel } from '../ai/jobs';
import { countWords } from '../context/length';
import { estimateTokens } from '../context/tokens';
import { catchUpCost, clearPrep, continuePrepare, hasCodex, importStory, markedTurns, piecesFor, prepareImported, stopPrepare, unfinished, usePrep, type StepId } from '../features/importStory';
import { chunkText, readSource } from '../features/extract';
import { contextLimitFor, currentChat, selectChat, ui, useStore } from '../store/store';
import { ExtractResults } from './panel/ExtractResults';
import { Scrim } from './Scrim';

const SIZES = [600, 1000, 1500, 2500];

/** Import story: a long story from a file or pasted text becomes a chat, then optional catch-up passes. */
export function ImportStoryModal() {
  const here = useStore((s) => currentChat(s));
  const herEmpty = useStore((s) => !!currentChat(s) && s.messages.length === 0);
  const chats = useStore((s) => s.chats);
  const prep = usePrep();
  const file = useRef<HTMLInputElement>(null);
  const [src, setSrc] = useState<{ name: string; text: string }>();
  const [paste, setPaste] = useState('');
  const [title, setTitle] = useState('');
  const [words, setWords] = useState(1000);
  const [userTurns, setUserTurns] = useState(true);
  const [into, setInto] = useState<'current' | 'new'>(herEmpty ? 'current' : 'new');
  const [steps, setSteps] = useState<Set<StepId>>(() => new Set<StepId>(['summary', 'setup', ...(hasCodex(here) ? [] : ['codex' as const])]));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const pieces = useMemo(() => (src ? piecesFor(src.text, src.name, { words, userTurns }) : []), [src, words, userTurns]);
  const marked = useMemo(() => (src ? markedTurns(src.text) : 0), [src]);
  const total = useMemo(() => countWords(src?.text ?? ''), [src]);
  const tokens = useMemo(() => estimateTokens(src?.text ?? ''), [src]);
  const limit = contextLimitFor(here);
  const close = () => ui.openImport(false);
  const prepChat = chats.find((c) => c.id === prep.chatId);

  const load = async (name: string, text: Promise<string> | string) => {
    setError('');
    try {
      const t = (await text).trim();
      if (!t) throw new Error('There is no text in that to import.');
      setSrc({ name, text: t });
      setTitle(name.replace(/\.(txt|md|markdown|docx|epub|html?|jsonl|json)$/i, '').replace(/[_]+/g, ' ').trim() || 'Imported story');
    } catch (e) {
      setError((e as Error).message);
    }
    if (file.current) file.current.value = '';
  };

  const run = async () => {
    if (!src || !pieces.length) return;
    setBusy(true);
    try {
      const id = await importStory(pieces, { title, source: src.name, into: into === 'current' && herEmpty ? 'current' : 'new' });
      await selectChat(id);
      const chosen = (['summary', 'setup', 'codex'] as StepId[]).filter((x) => steps.has(x));
      setSrc(undefined);
      if (chosen.length) void prepareImported(id, chosen, src.text, src.name);
      else close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: StepId, on: boolean) => {
    const next = new Set(steps);
    if (on) next.add(id); else next.delete(id);
    setSteps(next);
  };
  const codexParts = src ? chunkText(src.text).length : 0;
  // Roughly half the window's tokens in words stays word for word; the rest goes in ~4,000-word parts.
  const sumParts = Math.ceil(Math.max(0, total - limit / 2) / 4000);
  // Paying per token: what each step costs, and all the ticked ones on the button.
  const cost = useMemo(() => (src ? catchUpCost(here, src.text, sumParts) : undefined), [here, src, sumParts]);
  const costAll = cost && [...steps].reduce((n, id) => n + (cost[id] ?? 0), 0);

  return (
    <Scrim close={close}>
      <div className="modal lore-modal import-modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>Import story</h2>
          <button className="icon" onClick={close} title="Close (catching up keeps going)">✕</button>
        </header>
        <div className="modal-body">
          {prep.steps.length > 0 && prepChat && !src ? (
            <>
              <p className="small"><b>{prepChat.title}</b> is in. {prep.running ? 'Catching the app up on it; you can close this and keep reading meanwhile.' : unfinished(prep.steps).length ? 'Catching up stopped before the end.' : 'Done catching up.'}</p>
              <ul className="import-steps">
                {prep.steps.map((s) => (
                  <li key={s.id} className={`step-${s.state}`}>
                    <span className="step-mark">{s.state === 'done' ? '✓' : s.state === 'running' ? <span className="spinner" /> : s.state === 'error' ? '!' : s.state === 'stopped' ? '–' : '○'}</span>
                    <span><b>{s.label}</b>{s.note && <span className="muted small"> · {s.note}</span>}</span>
                  </li>
                ))}
              </ul>
              {prep.steps.some((s) => s.id === 'codex' && s.state !== 'waiting') && <ExtractResults chat={prepChat} />}
              <div className="row">
                {prep.running && <button onClick={stopPrepare}>Stop</button>}
                {!prep.running && unfinished(prep.steps).length > 0 && <button className="primary" onClick={() => void continuePrepare()}>Continue catching up</button>}
                {!prep.running && <button className={unfinished(prep.steps).length ? '' : 'primary'} onClick={() => { ui.openPanel('suggestions'); close(); }}>Open Suggestions</button>}
                {!prep.running && <button className="ghost" onClick={clearPrep}>Import another</button>}
              </div>
              {!prep.running && (
                <div className="card">
                  <b>Picking it up again</b>
                  <ul className="small">
                    <li>Canon moved on since you wrote it? Ask the <button className="link small" onClick={() => { ui.openHelper('helper-canon'); close(); }}>Canon update Helper</button>. It works through it with you, character by character, and suggests Codex edits and edits to the summary parts, so the old text doesn't need rewriting.</li>
                    <li>Only the last few scenes are sent word for word; everything before reaches the model as the summary. If a recent scene clashes with the new canon, run <b>Retcon</b> on just those messages.</li>
                    <li>Had the next scenes planned? Paste them into <b>Setup → Outline</b>, one beat per line, with <code>&gt;</code> on the one you're on.</li>
                  </ul>
                </div>
              )}
            </>
          ) : !src ? (
            <div className="lore-choose">
              <div className="card">
                <b>From a file</b>
                <p className="muted small">txt, md, docx, epub or html, or a SillyTavern chat (.jsonl). Any length: it's split into messages, and the parts that don't fit the context are summarised.</p>
                <button className="small" onClick={() => file.current?.click()}>Choose file…</button>
              </div>
              <div className="card">
                <b>Paste it</b>
                <textarea rows={5} placeholder="Paste the story here" value={paste} onChange={(e) => setPaste(e.target.value)} />
                {paste.trim() && <button className="small" onClick={() => { void load('Pasted story', paste); setPaste(''); }}>Next</button>}
              </div>
            </div>
          ) : (
            <>
              <p className="small"><b>{src.name}</b> · {total.toLocaleString()} words · about {tokens.toLocaleString()} tokens{tokens > limit ? ` (the context holds ${limit.toLocaleString()})` : ''} · {pieces.length} message{pieces.length === 1 ? '' : 's'}{pieces.some((p) => p.role === 'user') ? `, ${pieces.filter((p) => p.role === 'user').length} of them yours` : ''}</p>
              <div className="grid2">
                <label className="field"><span>Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
                <label className="field"><span>Import into</span>
                  <select value={into} onChange={(e) => setInto(e.target.value as 'current' | 'new')}>
                    {herEmpty && <option value="current">This story: #{here!.num} {here!.title} (empty, keeps its setup and Codex)</option>}
                    <option value="new">A new story</option>
                  </select>
                </label>
                {!/\.jsonl$/i.test(src.name) && (
                  <label className="field"><span>Split into messages of about</span>
                    <select value={words} onChange={(e) => setWords(Number(e.target.value))}>
                      {SIZES.map((n) => <option key={n} value={n}>{n.toLocaleString()} words</option>)}
                    </select>
                  </label>
                )}
                {marked >= 3 && (
                  <label className="switch small" title="Paragraphs starting with > become your own messages, as in text adventures"><input type="checkbox" checked={userTurns} onChange={(e) => setUserTurns(e.target.checked)} /> {marked} paragraphs start with "&gt;": make them my messages</label>
                )}
              </div>
              <p className="muted small">Cuts fall at scene breaks and chapter headings where possible. You can edit, split or delete messages afterwards like any other.</p>
              <b className="small">Then catch the app up on it</b>
              <label className="switch small"><input type="checkbox" checked={steps.has('summary')} onChange={(e) => toggle('summary', e.target.checked)} /> Summarise the older parts, so the story model knows the whole story, not just the end <span className="muted">({sumParts ? `quick model, about ${sumParts} part${sumParts === 1 ? '' : 's'}${costLabel(cost?.summary)}` : 'probably not needed: it fits'})</span></label>
              <label className="switch small"><input type="checkbox" checked={steps.has('setup')} onChange={(e) => toggle('setup', e.target.checked)} /> Suggest Background, tags and title from it <span className="muted">(one Helper call, as cards you accept{costLabel(cost?.setup)})</span></label>
              <label className="switch small"><input type="checkbox" checked={steps.has('codex')} onChange={(e) => toggle('codex', e.target.checked)} /> Find Codex entries in it <span className="muted">({codexParts} part{codexParts === 1 ? '' : 's'}, about a minute each{costLabel(cost?.codex)}{hasCodex(here) && into === 'current' ? '; this story already has a Codex, so only new people and new facts are listed' : ''})</span></label>
              <div className="row">
                <button className="primary" disabled={busy || !pieces.length} onClick={() => void run()}>{busy ? 'Importing…' : `Import ${pieces.length} message${pieces.length === 1 ? '' : 's'}${costLabel(costAll)}`}</button>
                <button className="ghost" onClick={() => setSrc(undefined)}>Back</button>
              </div>
            </>
          )}
          {error && <p className="error small">{error}</p>}
          <input ref={file} type="file" accept=".txt,.md,.markdown,.docx,.epub,.html,.htm,.jsonl,.json,text/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f.name, /\.jsonl$/i.test(f.name) ? f.text() : readSource(f)); }} />
        </div>
      </div>
    </Scrim>
  );
}
