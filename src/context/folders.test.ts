import { describe, expect, it } from 'vitest';
import type { CodexEntry } from '../types';
import { bookFolders, matchFolder, normFolder, removeFolder, renameFolder, withFolder } from './folders';

const e = (name: string, folder?: string): CodexEntry => ({ id: name, name, keys: [], text: '', enabled: true, folder });

describe('Codex folders', () => {
  it('tidies typed paths', () => {
    expect(normFolder('  Characters / /  Minor  ')).toBe('Characters/Minor');
    expect(normFolder('/')).toBe('');
    expect(normFolder(undefined)).toBe('');
  });
  it('lists listed and used folders with their parents, as a tree', () => {
    const book = { folders: ['Places', 'Empty'], entries: [e('Mara', 'Characters/Minor'), e('Rell', 'characters'), e('Loose')] };
    expect(bookFolders(book)).toEqual(['Characters', 'characters', 'Characters/Minor', 'Empty', 'Places']);
    expect(matchFolder({ folders: ['Places'], entries: [] }, ' places ')).toBe('Places');
    expect(matchFolder({ folders: ['Places'], entries: [] }, 'Items')).toBe('Items');
  });
  it('renames a folder with its sub-folders and entries', () => {
    const book = { folders: ['People', 'People/Minor', 'Places'], entries: [e('Mara', 'People'), e('Pip', 'People/Minor'), e('Dock', 'Places')] };
    const r = renameFolder(book, 'People', 'Cast');
    expect(r.folders).toEqual(['Cast', 'Cast/Minor', 'Places']);
    expect(r.entries.map((x) => x.folder)).toEqual(['Cast', 'Cast/Minor', 'Places']);
    expect(renameFolder(book, 'Places', 'World/Places').folders).toEqual(['People', 'People/Minor', 'World', 'World/Places']);
  });
  it('deletes a folder by moving what was in it up a level', () => {
    const book = { folders: ['People', 'People/Minor', 'People/Minor/Extras'], entries: [e('Mara', 'People'), e('Pip', 'People/Minor'), e('Bo', 'People/Minor/Extras')] };
    const r = removeFolder(book, 'People/Minor');
    expect(r.folders).toEqual(['People', 'People/Extras']);
    expect(r.entries.map((x) => x.folder)).toEqual(['People', 'People', 'People/Extras']);
    expect(removeFolder(book, 'People').entries.map((x) => x.folder)).toEqual([undefined, 'Minor', 'Minor/Extras']);
  });
  it('adds a folder and its parents', () => {
    expect(withFolder({ entries: [] as CodexEntry[], folders: [] as string[] }, 'A/B').folders).toEqual(['A', 'A/B']);
    expect(withFolder({ entries: [], folders: ['X'] }, '').folders).toEqual(['X']);
  });
});
