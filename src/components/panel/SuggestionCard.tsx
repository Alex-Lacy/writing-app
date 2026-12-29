import { useMemo, useState } from 'react';
import { RP_PART_NAME } from '../../context/roleplayParts';
import { keptShare, wordDiff } from '../../lib/diff';
import { accept, reject, undo, unreject } from '../../store/suggestions';
import { useStore } from '../../store/store';
import type { Suggestion } from '../../types';

const SOURCE: Record<Suggestion['source'], string> = {
  helper: 'Helper',
  updates: 'Suggested update',
  import: 'Imported story',
  summary: 'Auto-summary',
  proofread: 'Proofread',
  rewrite: 'Rewrite',
  filter: 'Cliché Filter',
  retcon: 'Retcon',
};

function title(x: Suggestion, bookName: (id: string) => string, entryName: (bookId: string, entryId: string) => string | undefined): string {
  const t = x.target;
  switch (t.kind) {
    case 'system': return 'System prompt';
    case 'title': return 'Story title';
    case 'background': return 'Background';
    case 'steering': return 'Steering';
    case 'canon': return 'Canon updates';
    case 'roleplay': return RP_PART_NAME[t.part];
    case 'length': return `Length: ${t.value}`;
    case 'codex-add': return `New Codex entry: ${t.entry.name}`;
    case 'codex-edit': return `Update Codex entry: ${t.entry.name}${bookName(t.bookId) ? ` (${bookName(t.bookId)})` : ''}`;
    case 'codex-remove': return `Remove Codex entry${entryName(t.bookId, t.entryId) ? `: ${entryName(t.bookId, t.entryId)}` : ''}${bookName(t.bookId) ? ` (${bookName(t.bookId)})` : ''}`;
    case 'codex-move': return t.moves.length === 1 ? `Move Codex entry: ${t.moves[0].name}` : `Move ${t.moves.length} Codex entries`;
    case 'summary': return t.replaces?.length ? (x.source === 'helper' ? 'Edit to the story summary' : t.part.merged ? 'Merged summary' : 'Refreshed summary part') : 'Summary of older story';
    case 'passage': return x.source === 'proofread' ? (x.reason?.startsWith('Style:') ? 'Style fix' : 'Correction') : x.source === 'filter' ? 'Cliché fix' : x.source === 'retcon' ? 'Retcon edit' : 'Rewrite';
    case 'style-add': return `New Style module: ${t.module.name}`;
    case 'style-edit': return `Update Style module: ${t.name}`;
    case 'tags': return 'Story tags';
    case 'outline': return 'Outline';
    case 'outline-next': return 'Outline: move to the next beat';
    case 'style-toggle': return `${t.on ? 'Turn on' : 'Turn off'} Style module: ${t.name}`;
  }
}

/** One proposed change: before and after, with Accept, Edit and Reject (or Undo once accepted). */
export function SuggestionCard({ x, hideSource }: { x: Suggestion; hideSource?: boolean }) {
  const books = useStore((s) => s.codex);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(x.after);
  // Entries go by their own name; a book is named only when it's a shared Library book.
  const bookName = (id: string) => {
    const b = books.find((x) => x.id === id);
    return !b || b.chatId ? '' : b.name;
  };
  const entryName = (bookId: string, entryId: string) => books.find((b) => b.id === bookId)?.entries.find((e) => e.id === entryId)?.name;
  const t = x.target;
  const keys = t.kind === 'codex-add' || t.kind === 'codex-edit' ? t.entry.keys : undefined;
  const showsAfter = t.kind !== 'codex-remove' && t.kind !== 'style-toggle' && t.kind !== 'length' && t.kind !== 'outline-next';
  // Only what changed, marked inline; a near-total rewrite reads better as old and new in full.
  const diff = useMemo(() => {
    if (editing || !showsAfter || t.kind === 'summary' || t.kind === 'codex-move' || !x.before || !x.after) return;
    const d = wordDiff(x.before, x.after);
    return d && keptShare(d, x.before) >= 0.3 ? d : undefined;
  }, [editing, showsAfter, t.kind, x.before, x.after]);
  return (
    <div className={`sg-card sg-${x.status}`}>
      <div className="sg-head">
        <b>{title(x, bookName, entryName)}</b>
        {!hideSource && <span className="chip">{SOURCE[x.source]}</span>}
      </div>
      {x.reason && <p className="muted small">{x.reason}</p>}
      {keys && keys.length > 0 && <p className="muted small">Triggers: {keys.join(', ')}{t.kind === 'codex-edit' && t.was?.some((k) => !keys.includes(k)) ? ` (was: ${t.was.join(', ') || 'none'})` : ''}</p>}
      {diff ? (
        <div className="sg-diff">{diff.map((p, i) => (p.kind === 'same' ? <span key={i}>{p.text}</span> : p.kind === 'del' ? <del key={i}>{p.text}</del> : <ins key={i}>{p.text}</ins>))}</div>
      ) : x.before && t.kind !== 'summary' && <div className="sg-before">{x.before}</div>}
      {t.kind === 'codex-move' ? (editing ? (
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Folder (e.g. Characters/Minor); empty for no folder" />
      ) : (
        <div className="sg-after">To: {x.after || 'no folder'}</div>
      )) : !diff && showsAfter && (editing ? (
        <textarea rows={Math.min(12, Math.max(3, Math.ceil(text.length / 45)))} value={text} onChange={(e) => setText(e.target.value)} />
      ) : (
        <div className="sg-after">{x.after}</div>
      ))}
      <div className="row">
        {x.status === 'pending' && (
          <>
            <button className="small primary" onClick={() => accept(x.id, editing ? text : undefined)}>{editing ? 'Save and accept' : 'Accept'}</button>
            {t.kind !== 'codex-remove' && t.kind !== 'style-toggle' && t.kind !== 'outline-next' && !(t.kind === 'roleplay' && t.part !== 'opening') && !editing && <button className="small ghost" onClick={() => setEditing(true)}>Edit</button>}
            <button className="small ghost" onClick={() => reject(x.id)}>Reject</button>
          </>
        )}
        {x.status === 'accepted' && (
          <>
            <span className="muted small">Accepted</span>
            <button className="small ghost" onClick={() => undo(x.id)}>Undo</button>
          </>
        )}
        {x.status === 'rejected' && (
          <>
            <span className={x.failed ? 'msg-error small' : 'muted small'}>{x.failed ?? 'Rejected'}</span>
            {!x.failed && <button className="small ghost" onClick={() => void unreject(x.id)} title="Bring this suggestion back">Undo</button>}
          </>
        )}
      </div>
    </div>
  );
}
