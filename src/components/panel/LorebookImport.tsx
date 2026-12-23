import { useMemo, useRef, useState } from 'react';
import { importEntries, NotALorebook, parseLorebook, sameName, tidyEntries, type DuplicateMode, type ParsedLorebook } from '../../features/lorebook';
import { costLabel } from '../../ai/jobs';
import { chunkText, extractCost, readSource, startExtract, useExtract } from '../../features/extract';
import { ExtractResults } from './ExtractResults';
import { ui, useStore } from '../../store/store';
import type { Chat, CodexEntry } from '../../types';
import { Scrim } from '../Scrim';

/** Codex → Import lorebook: either read a NovelAI / SillyTavern file directly (no AI), or have the Helper
 * model extract entries from any file or pasted text. */
export function LorebookImport({ chat }: { chat: Chat }) {
  const books = useStore((s) => s.codex);
  const file = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<ParsedLorebook & { fileName: string }>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [to, setTo] = useState<'story' | 'book'>('story');
  const [bookName, setBookName] = useState('');
  const [dupes, setDupes] = useState<DuplicateMode>('skip');
  const [error, setError] = useState('');
  const [show, setShow] = useState(false);
  const extractRun = useExtract((x) => x.run);
  const [paste, setPaste] = useState('');
  const pasteCost = useMemo(() => (paste.trim() ? extractCost(chat, chunkText(paste.trim())) : undefined), [chat, paste]);
  const [ready, setReady] = useState<{ source: string; text: string; parts: number; cost: number }>();
  const [failed, setFailed] = useState<File>();
  const anyFile = useRef<HTMLInputElement>(null);
  const [done, setDone] = useState<{ text: string; entries: CodexEntry[] }>();
  const [tidy, setTidy] = useState<{ note: string; running: boolean }>();
  const stopTidy = useRef<AbortController>(undefined);

  const own = books.find((b) => b.id === chat.codexId);
  const groups = useMemo(() => {
    const m = new Map<string, ParsedLorebook['entries']>();
    for (const x of parsed?.entries ?? []) m.set(x.category, [...(m.get(x.category) ?? []), x]);
    return [...m];
  }, [parsed]);
  const isDupe = (e: CodexEntry) => to === 'story' && !!own?.entries.some((x) => sameName(x.name, e.name));
  const chosen = parsed?.entries.filter((x) => picked.has(x.entry.id)) ?? [];
  const dupeCount = chosen.filter((x) => isDupe(x.entry)).length;

  const open = async (f?: File) => {
    if (!f) return;
    setShow(true);
    setError('');
    setDone(undefined);
    setTidy(undefined);
    setFailed(undefined);
    try {
      const p = parseLorebook(await f.text());
      if (!p.entries.length) throw new Error('This lorebook has no entries.');
      const name = f.name.replace(/\.(lorebook|scenario|json)$/i, '');
      setParsed({ ...p, fileName: name });
      setBookName(name);
      setPicked(new Set(p.entries.filter((x) => !x.off && x.entry.text).map((x) => x.entry.id)));
    } catch (e) {
      setParsed(undefined);
      setError((e as Error).message);
      if (e instanceof NotALorebook) setFailed(f);
    }
    if (file.current) file.current.value = '';
  };

  /** Reads it straight away, unless it costs money and the price wasn't on the button: then it's shown first. */
  const extract = async (source: string, text: Promise<string> | string, priced = false) => {
    setError('');
    setFailed(undefined);
    setReady(undefined);
    try {
      const t = (await text).trim();
      if (!t) throw new Error('There is no text in that to read.');
      setShow(true);
      const cost = extractCost(chat, chunkText(t));
      if (cost && !priced) return setReady({ source, text: t, parts: chunkText(t).length, cost });
      setPaste('');
      void startExtract(chat.id, source, t);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (anyFile.current) anyFile.current.value = '';
    }
  };

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    setPicked(next);
  };

  const run = async () => {
    const entries = chosen.map((x) => x.entry);
    const r = await importEntries(chat, entries, to === 'story' ? 'story' : { newBook: bookName.trim() || parsed!.fileName }, dupes);
    const parts = [`${r.added} added`, r.replaced && `${r.replaced} replaced`, r.skipped && `${r.skipped} skipped as duplicates`].filter(Boolean);
    const kept = r.book.entries.filter((e) => entries.some((x) => sameName(x.name, e.name)));
    setDone({ text: `Imported: ${parts.join(', ')}.`, entries: kept });
    setParsed(undefined);
  };

  const runTidy = async () => {
    if (!done) return;
    stopTidy.current = new AbortController();
    setTidy({ note: 'Starting…', running: true });
    try {
      const n = await tidyEntries(chat.id, done.entries, (d, t, c) => setTidy({ note: `Checked ${d} of ${t} · ${c} suggestion${c === 1 ? '' : 's'} so far`, running: d < t }), stopTidy.current.signal);
      setTidy({ note: n ? `Done: ${n} suggested clean-up${n === 1 ? '' : 's'}, waiting in Suggestions.` : 'Done: nothing needed tidying.', running: false });
    } catch (e) {
      setTidy({ note: (e as Error).name === 'AbortError' ? 'Stopped. Suggestions so far are in Suggestions.' : (e as Error).message, running: false });
    }
  };

  return (
    <section className="lore-import">
      <div className="row">
        <button className="small" onClick={() => setShow(true)}>Import lorebook…</button>
        {!show && extractRun?.chatId === chat.id && (
          <span className="muted small">
            {extractRun.running ? <><span className="spinner" /> Extracting from {extractRun.source}…</> : `${extractRun.found.length} found in ${extractRun.source}`}{' '}
            <button className="small ghost" onClick={() => setShow(true)}>Open</button>
          </span>
        )}
      </div>
      <input ref={file} type="file" accept=".lorebook,.scenario,.json,application/json" hidden onChange={(e) => void open(e.target.files?.[0])} />
      <input ref={anyFile} type="file" accept=".txt,.md,.json,.html,.htm,.docx,.epub,.lorebook,text/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void extract(f.name, readSource(f)); }} />
      {show && (
        <Scrim close={() => setShow(false)}>
          <div className="modal lore-modal" onClick={(e) => e.stopPropagation()}>
            <header className="modal-head">
              <h2>Import lorebook</h2>
              <button className="icon" onClick={() => setShow(false)}>✕</button>
            </header>
            <div className="modal-body lore-import">
      {!parsed && !done && extractRun?.chatId !== chat.id && (
        <div className="lore-choose">
          <div className="card">
            <b>NovelAI / SillyTavern file</b>
            <p className="muted small">A .lorebook, .scenario, world info or character card. Read straight in, no AI, so it's instant.</p>
            <button className="small" onClick={() => file.current?.click()}>Choose file…</button>
          </div>
          <div className="card">
            <b>Extract from any file or text</b>
            <p className="muted small">A past story, notes, or another app's export (txt, md, json, html, docx, epub). The Helper reads it in parts, about a minute each, and lists entries to add.</p>
            <button className="small" onClick={() => anyFile.current?.click()}>Choose file…</button>
            <textarea rows={3} placeholder="…or paste text here" value={paste} onChange={(e) => setPaste(e.target.value)} />
            {paste.trim() && <button className="small" onClick={() => void extract('Pasted text', paste, true)}>Extract{costLabel(pasteCost)}</button>}
          </div>
        </div>
      )}
      {ready && (
        <div className="card">
          <p className="small"><b>{ready.source}</b> · {ready.parts} part{ready.parts === 1 ? '' : 's'}, about a minute each. You're paying per token, so here's the price before it starts.</p>
          <div className="row">
            <button className="small primary" onClick={() => void extract(ready.source, ready.text, true)}>Find entries in it{costLabel(ready.cost)}</button>
            <button className="small ghost" onClick={() => setReady(undefined)}>Cancel</button>
          </div>
        </div>
      )}
      {error && (
        <p className="error small">
          {error}{' '}
          {failed && <button className="small" onClick={() => void extract(failed.name, readSource(failed))}>Extract entries from it with Helper instead</button>}
        </p>
      )}
      <ExtractResults chat={chat} />

      {parsed && (
        <div className="card">
          <p className="small"><b>{parsed.fileName}</b> · {parsed.format} · {parsed.entries.length} entries. Untick any you don't want; entries switched off in the file start unticked.</p>
          <div className="lore-list">
            {groups.map(([cat, xs]) => {
              const ids = xs.map((x) => x.entry.id);
              const all = ids.every((id) => picked.has(id));
              return (
                <div key={cat}>
                  {groups.length > 1 && (
                    <label className="lore-cat"><input type="checkbox" checked={all} onChange={(e) => toggle(ids, e.target.checked)} /> <b>{cat}</b> <span className="muted small">({xs.length})</span></label>
                  )}
                  {xs.map((x) => (
                    <label key={x.entry.id} className="lore-entry">
                      <input type="checkbox" checked={picked.has(x.entry.id)} onChange={(e) => toggle([x.entry.id], e.target.checked)} />
                      <span>
                        <b>{x.entry.name}</b>
                        {isDupe(x.entry) && <span className="tag-dupe"> already in Codex</span>}
                        {x.entry.alwaysOn && <span className="muted small"> · always on</span>}
                        <span className="muted small"> · {x.entry.keys.length ? x.entry.keys.slice(0, 5).join(', ') : 'no trigger words'}</span>
                        <span className="lore-text muted small">{x.entry.text.slice(0, 140) || '(empty)'}{x.entry.text.length > 140 ? '…' : ''}</span>
                      </span>
                    </label>
                  ))}
                </div>
              );
            })}
          </div>
          <div className="grid2">
            <label className="field" title="A shared book lives in the Library and can be used by other stories too"><span>Import into</span>
              <select value={to} onChange={(e) => setTo(e.target.value as 'story' | 'book')}>
                <option value="story">This story</option>
                <option value="book">New shared book</option>
              </select>
            </label>
            {to === 'book' ? (
              <label className="field"><span>Book name</span><input value={bookName} onChange={(e) => setBookName(e.target.value)} /></label>
            ) : dupeCount > 0 ? (
              <label className="field"><span>{dupeCount} with the same name as an entry you have</span>
                <select value={dupes} onChange={(e) => setDupes(e.target.value as DuplicateMode)}>
                  <option value="skip">Keep mine, skip these</option>
                  <option value="replace">Replace mine with these</option>
                  <option value="both">Keep both</option>
                </select>
              </label>
            ) : <span />}
          </div>
          <div className="row">
            <button className="primary" disabled={!chosen.length} onClick={() => void run()}>Import {chosen.length} entr{chosen.length === 1 ? 'y' : 'ies'}</button>
            <button className="ghost" onClick={() => setParsed(undefined)}>Cancel</button>
          </div>
        </div>
      )}

      {done && (
        <div className="card">
          <p className="small">{done.text}</p>
          {done.entries.length > 0 && (
            <>
              <p className="muted small">Optional: have the quick model look over them, a few at a time, for leftover formatting from the other app and weak trigger words. Its changes come as cards you accept or reject.</p>
              <div className="row">
                {!tidy?.running && <button className="small" onClick={() => void runTidy()}>Tidy with Helper</button>}
                {tidy?.running && <button className="small" onClick={() => stopTidy.current?.abort()}>Stop</button>}
                {tidy && !tidy.running && <button className="small ghost" onClick={() => ui.openPanel('suggestions')}>Open Suggestions</button>}
                <button className="small ghost" onClick={() => { setDone(undefined); setTidy(undefined); }}>Close</button>
              </div>
              {tidy && <p className="muted small">{tidy.running && <span className="spinner" />} {tidy.note}</p>}
            </>
          )}
        </div>
      )}
            </div>
          </div>
        </Scrim>
      )}
    </section>
  );
}
