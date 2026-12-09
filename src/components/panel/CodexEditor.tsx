import { useState, type DragEvent } from 'react';
import { bookFolders, normFolder } from '../../context/folders';
import { estimateTokens } from '../../context/tokens';
import { useDraft } from '../useDraft';
import { addFolder, deleteFolder, moveEntry, newEntry, removeEntry, renameBookFolder, upsertEntry } from '../../store/codexStore';
import type { CodexBook, CodexEntry } from '../../types';

const NEW_FOLDER = '\u0000new';

/** A folder picker: no folder, the book's folders, or a new one. */
function FolderSelect({ folders, value, onChange }: { folders: string[]; value: string; onChange: (f: string) => void }) {
  const all = value && !folders.includes(value) ? [...folders, value] : folders;
  return (
    <select title="Folder" value={value} onChange={(x) => {
      if (x.target.value !== NEW_FOLDER) return onChange(x.target.value);
      const name = normFolder(prompt('New folder name (use / for a sub-folder, e.g. Characters/Minor):', value ? `${value}/` : '') ?? '');
      if (name) onChange(name);
    }}>
      <option value="">No folder</option>
      {all.map((f) => <option key={f} value={f}>{'\u00a0\u00a0'.repeat(f.split('/').length - 1)}{f.split('/').at(-1)}</option>)}
      <option value={NEW_FOLDER}>New folder…</option>
    </select>
  );
}

function EntryEditor({ bookId, folders, e, onDone: close }: { bookId: string; folders: string[]; e: CodexEntry; onDone: () => void }) {
  // Unsaved edits are kept as a draft, so switching tabs or reloading doesn't lose them.
  const [draft, setDraft] = useDraft(`codex:${e.id}`);
  const kept = draft ? (JSON.parse(draft) as { d: CodexEntry; keys: string }) : undefined;
  const d = kept?.d ?? e;
  const keys = kept?.keys ?? e.keys.join(', ');
  const setD = (next: CodexEntry) => setDraft(JSON.stringify({ d: next, keys }));
  const setKeys = (k: string) => setDraft(JSON.stringify({ d, keys: k }));
  const onDone = () => { setDraft(''); close(); };
  const save = () => {
    void upsertEntry(bookId, { ...d, name: d.name.trim() || 'Untitled', keys: keys.split(',').map((k) => k.trim()).filter(Boolean) });
    onDone();
  };
  return (
    <div className="cx-entry-edit">
      <input value={d.name} onChange={(x) => setD({ ...d, name: x.target.value })} placeholder="Name (e.g. Mara Voss)" />
      <input value={keys} onChange={(x) => setKeys(x.target.value)} placeholder="Trigger words, separated by commas (e.g. Mara, Voss, the detective)" />
      <textarea rows={5} value={d.text} onChange={(x) => setD({ ...d, text: x.target.value })} placeholder="What the model should know when this comes up." />
      <div className="row">
        <label className="switch small" title="Send this entry every time, whether or not its trigger words appear"><input type="checkbox" checked={!!d.alwaysOn} onChange={(x) => setD({ ...d, alwaysOn: x.target.checked })} /> Always on</label>
        <label className="field num small" title="When too many entries match, higher priority ones are kept">
          <span>Priority</span>
          <input type="number" step={1} value={d.priority ?? 0} onChange={(x) => setD({ ...d, priority: Number(x.target.value) || 0 })} />
        </label>
        <FolderSelect folders={folders} value={normFolder(d.folder)} onChange={(f) => setD({ ...d, folder: f || undefined })} />
      </div>
      <p className="muted small">A trigger word written as /pattern/ is a regular expression.</p>
      <div className="row">
        <button className="small primary" onClick={save}>Save</button>
        <button className="small ghost" onClick={onDone}>Cancel</button>
        <span className="spacer" />
        <button className="small ghost" onClick={() => { if (confirm(`Delete "${e.name}"?`)) { void removeEntry(bookId, e.id); onDone(); } }}>Delete</button>
      </div>
    </div>
  );
}

/** List and edit the entries of one Codex book, in folders. */
export function CodexEditor({ book, onAdd }: { book?: CodexBook; onAdd?: () => Promise<CodexBook> }) {
  // The entry being edited stays open across tab switches and reloads.
  const [openId, setOpenId] = useDraft(book ? `codexOpen:${book.id}` : undefined);
  // Closed folders, remembered per book in this browser.
  const [closedRaw, setClosedRaw] = useDraft(book ? `codexClosed:${book.id}` : undefined);
  const closed = new Set<string>(closedRaw ? (JSON.parse(closedRaw) as string[]) : []);
  const toggle = (f: string) => {
    const next = new Set(closed);
    if (!next.delete(f)) next.add(f);
    setClosedRaw(next.size ? JSON.stringify([...next]) : '');
  };
  const [added, setAdded] = useState<string>(); // an entry just added to a book that was only now created
  const [dragOver, setDragOver] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const [tools, setTools] = useState<string>(); // the folder whose actions are showing
  const open = openId || added;
  const setOpen = (id?: string) => { setAdded(undefined); setOpenId(id ?? ''); };
  const [q, setQ] = useState('');
  const entries = book?.entries ?? [];
  const folders = bookFolders(book);
  const add = async (folder = '') => {
    const b = book ?? (await onAdd?.());
    if (!b) return;
    const e = newEntry({ folder });
    // A new book has no open-entry memory yet: write it under the new book's key.
    if (b.id !== book?.id) { localStorage.setItem(`draft:codexOpen:${b.id}`, e.id); setAdded(e.id); }
    else setOpen(e.id);
    if (folder && closed.has(folder)) toggle(folder);
    await upsertEntry(b.id, e);
  };
  const newFolder = async (parent = '') => {
    const b = book ?? (await onAdd?.());
    const name = normFolder(prompt(parent ? `New folder inside “${parent}”:` : 'New folder name (use / for a sub-folder, e.g. Characters/Minor):') ?? '');
    if (b && name) await addFolder(b.id, parent ? `${parent}/${name}` : name);
  };

  // Drag an entry onto a folder (or onto "No folder") to move it.
  const dropProps = (folder: string) => book && {
    onDragOver: (x: DragEvent) => { if (x.dataTransfer.types.includes('text/x-codex-entry')) { x.preventDefault(); setDragOver(folder); } },
    onDragLeave: () => setDragOver((d) => (d === folder ? undefined : d)),
    onDrop: (x: DragEvent) => {
      x.preventDefault();
      setDragOver(undefined);
      const id = x.dataTransfer.getData('text/x-codex-entry');
      if (id) void moveEntry(book.id, id, folder);
    },
  };

  const entryRow = (e: CodexEntry, showFolder = false) =>
    open === e.id && book ? (
      <EntryEditor key={e.id} bookId={book.id} folders={folders} e={e} onDone={() => setOpen(undefined)} />
    ) : (
      <div
        key={e.id} className={`cx-entry${e.enabled ? '' : ' off'}`} onClick={() => setOpen(e.id)}
        draggable={!!book} onDragStart={(x) => { x.dataTransfer.setData('text/x-codex-entry', e.id); x.dataTransfer.effectAllowed = 'move'; setDragging(true); }}
        onDragEnd={() => { setDragging(false); setDragOver(undefined); }}
      >
        <div className="row">
          <b className="grow">{e.name}</b>
          {e.alwaysOn && <span className="chip">always on</span>}
          <span className="muted tiny">~{estimateTokens(e.text)} tokens</span>
          <input
            type="checkbox" title="Use this entry" checked={e.enabled}
            onClick={(x) => x.stopPropagation()}
            onChange={(x) => book && upsertEntry(book.id, { ...e, enabled: x.target.checked })}
          />
        </div>
        <div className="muted small">{showFolder && e.folder ? `${normFolder(e.folder)} · ` : ''}{e.keys.length ? e.keys.join(', ') : 'No trigger words'}</div>
      </div>
    );

  const folderNode = (f: string): React.ReactNode => {
    const kids = folders.filter((x) => x.startsWith(`${f}/`) && !x.slice(f.length + 1).includes('/'));
    const own = entries.filter((e) => normFolder(e.folder) === f);
    const count = entries.filter((e) => { const p = normFolder(e.folder); return p === f || p.startsWith(`${f}/`); }).length;
    const isOpen = !closed.has(f);
    const name = f.split('/').at(-1)!;
    return (
      <div key={f} className="cx-folder">
        <div className={`cx-folder-head${dragOver === f ? ' drop' : ''}`} {...dropProps(f)}>
          <button className="icon cx-fold" aria-expanded={isOpen} onClick={() => toggle(f)} title={isOpen ? 'Close folder' : 'Open folder'}>
            <span className="cx-caret">{isOpen ? '▾' : '▸'}</span> <b>{name}</b> <span className="muted tiny">{count}</span>
          </button>
          <span className="spacer" />
          {book && <button className="icon cx-more" title="Folder actions" aria-expanded={tools === f} onClick={() => setTools(tools === f ? undefined : f)}>⋯</button>}
        </div>
        {book && tools === f && (
          <div className="row cx-folder-tools">
            <button className="small ghost" title="Add an entry in this folder" onClick={() => { setTools(undefined); void add(f); }}>+ Entry</button>
            <button className="small ghost" title="Add a folder inside this one" onClick={() => { setTools(undefined); void newFolder(f); }}>+ Sub-folder</button>
            <button className="small ghost" title="Rename this folder, or move it into another (use / for a sub-folder)" onClick={() => {
              setTools(undefined);
              const to = prompt('Folder name (use / to put it inside another folder):', f);
              if (to !== null) void renameBookFolder(book.id, f, to);
            }}>Rename</button>
            <button className="small ghost" title="Delete this folder; its entries move up a level" onClick={() => {
              setTools(undefined);
              if (!count || confirm(`Delete the folder “${name}”? Its ${count} ${count === 1 ? 'entry moves' : 'entries move'} up a level; nothing is deleted.`)) void deleteFolder(book.id, f);
            }}>Delete folder</button>
          </div>
        )}
        {isOpen && (
          <div className="cx-folder-body">
            {kids.map(folderNode)}
            {own.map((e) => entryRow(e))}
            {!kids.length && !own.length && <p className="muted small">Empty. Drag entries here or pick this folder in an entry.</p>}
          </div>
        )}
      </div>
    );
  };

  const matches = q ? entries.filter((e) => `${e.name} ${e.keys.join(' ')} ${e.text} ${e.folder ?? ''}`.toLowerCase().includes(q.toLowerCase())) : undefined;
  const loose = entries.filter((e) => !normFolder(e.folder));
  return (
    <div className="cx-book">
      {(entries.length > 8 || folders.length > 0) && <input placeholder="Search entries" value={q} onChange={(e) => setQ(e.target.value)} />}
      {matches ? (
        matches.length ? matches.map((e) => entryRow(e, true)) : <p className="muted small">No entries match.</p>
      ) : (
        <>
          {folders.filter((f) => !f.includes('/')).map(folderNode)}
          {folders.length > 0 && loose.length > 0 && <div className={`cx-loose muted tiny${dragOver === '' ? ' drop' : ''}`} {...dropProps('')}>Not in a folder</div>}
          {loose.map((e) => entryRow(e))}
          {folders.length > 0 && !loose.length && dragging && <div className={`cx-loose muted tiny${dragOver === '' ? ' drop' : ''}`} {...dropProps('')}>Drop here to take an entry out of its folder</div>}
        </>
      )}
      <div className="row">
        <button className="small ghost" onClick={() => void add()}>+ Add entry</button>
        <button className="small ghost" title="Folders organise entries here; they aren't sent to the model" onClick={() => void newFolder()}>+ New folder</button>
      </div>
    </div>
  );
}
