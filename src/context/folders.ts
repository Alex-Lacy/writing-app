// Codex folders: a way to organise a book's entries. A folder is a path ("Characters/Minor"),
// kept on each entry; the book also lists folders so empty ones survive. Folders are never sent
// to the story model.
import type { CodexBook, CodexEntry } from '../types';

/** Tidies a typed folder path: trims each level, drops empty levels. '' means no folder. */
export function normFolder(path: string | undefined): string {
  return (path ?? '').split('/').map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean).join('/').slice(0, 120);
}

/** Every folder in a book (listed ones, entries' folders and their parents), sorted as a tree. */
export function bookFolders(book: Pick<CodexBook, 'folders' | 'entries'> | undefined): string[] {
  if (!book) return [];
  const all = new Set<string>();
  for (const raw of [...(book.folders ?? []), ...book.entries.map((e) => e.folder ?? '')]) {
    const parts = normFolder(raw).split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'));
  }
  return [...all].sort(folderOrder);
}

/** Parents before children, then alphabetical by level ("A", "A/B", "B"). */
export function folderOrder(a: string, b: string): number {
  const x = a.toLowerCase().split('/'), y = b.toLowerCase().split('/');
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i].localeCompare(y[i]);
  return x.length - y.length;
}

/** Whether `path` is `folder` or inside it. */
export const inFolder = (path: string | undefined, folder: string) => {
  const p = normFolder(path);
  return p === folder || p.startsWith(`${folder}/`);
};

/** The folder of an entry as a book's own folder name, matched case-insensitively ("characters" finds "Characters"). */
export function matchFolder(book: Pick<CodexBook, 'folders' | 'entries'>, typed: string): string {
  const want = normFolder(typed);
  return bookFolders(book).find((f) => f.toLowerCase() === want.toLowerCase()) ?? want;
}

/** A book with a folder renamed (or moved, e.g. "Minor" -> "Characters/Minor"), sub-folders and entries included. */
export function renameFolder<B extends Pick<CodexBook, 'folders' | 'entries'>>(book: B, from: string, to: string): B {
  const src = normFolder(from), dst = normFolder(to);
  const move = (p: string) => (inFolder(p, src) ? normFolder(dst + normFolder(p).slice(src.length)) : normFolder(p));
  const entries = book.entries.map((e): CodexEntry => (e.folder && inFolder(e.folder, src) ? { ...e, folder: move(e.folder) || undefined } : e));
  return { ...book, folders: bookFolders({ folders: bookFolders(book).map(move), entries }), entries };
}

/** A book with a folder gone: its entries and sub-folders move up to its parent. */
export function removeFolder<B extends Pick<CodexBook, 'folders' | 'entries'>>(book: B, folder: string): B {
  const src = normFolder(folder);
  const parent = src.includes('/') ? src.slice(0, src.lastIndexOf('/')) : '';
  const lift = (p: string) => (inFolder(p, src) ? normFolder(parent + normFolder(p).slice(src.length)) : normFolder(p));
  const entries = book.entries.map((e): CodexEntry => (e.folder && inFolder(e.folder, src) ? { ...e, folder: lift(e.folder) || undefined } : e));
  return { ...book, folders: bookFolders({ folders: bookFolders(book).filter((f) => f !== src).map(lift), entries }), entries };
}

/** A book with a folder listed (and its parents), so it shows even while empty. */
export function withFolder<B extends Pick<CodexBook, 'folders' | 'entries'>>(book: B, folder: string): B {
  const f = normFolder(folder);
  if (!f) return book;
  return { ...book, folders: bookFolders({ folders: [...(book.folders ?? []), f], entries: book.entries }) };
}
