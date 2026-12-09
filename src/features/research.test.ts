import { describe, expect, it } from 'vitest';
import { apiCandidates, isKnownWiki, wikiAddress, splitLookups, wikiHost } from './research';

describe('research lookups', () => {
  it('reads a lookup block and keeps what the Helper said', () => {
    const r = splitLookups('Checking the wiki.\n```lookup\n[{"tool":"search","wiki":"witcher","query":"Yennefer"}]\n```');
    expect(r.say).toBe('Checking the wiki.');
    expect(r.lookups).toEqual([{ tool: 'search', wiki: 'witcher', query: 'Yennefer' }]);
  });
  it('caps lookups per round and ignores broken blocks', () => {
    const many = JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ tool: 'search', wiki: 'x', query: String(i) })));
    expect(splitLookups('```lookup\n' + many + '\n```').lookups).toHaveLength(4);
    expect(splitLookups('```lookup\nnot json\n```').lookups).toEqual([]);
    expect(splitLookups('No block here.').lookups).toEqual([]);
  });
  it('turns wiki names into hosts', () => {
    expect(wikiHost('wikipedia')).toBe('en.wikipedia.org');
    expect(wikiHost('witcher')).toBe('witcher.fandom.com');
    expect(wikiHost('https://witcher.fandom.com/wiki/Geralt')).toBe('witcher.fandom.com');
    expect(wikiHost('de.wikipedia.org')).toBe('de.wikipedia.org');
  });
  it('finds where any MediaWiki wiki keeps its API', () => {
    expect(wikiHost('https://lessonsinlove.wiki/index.php?title=Main_Page')).toBe('lessonsinlove.wiki');
    expect(apiCandidates('https://lessonsinlove.wiki/index.php?title=Main_Page')).toEqual(['https://lessonsinlove.wiki/api.php', 'https://lessonsinlove.wiki/w/api.php']);
    expect(apiCandidates('example.org/mywiki/index.php/Page')[0]).toBe('https://example.org/mywiki/api.php');
    expect(apiCandidates('witcher')).toEqual(['https://witcher.fandom.com/api.php']);
    expect(apiCandidates('wikipedia')).toEqual(['https://en.wikipedia.org/w/api.php']);
    expect(wikiAddress('https://lessonsinlove.wiki/index.php?title=Main_Page')).toBe('lessonsinlove.wiki');
    expect(wikiAddress('example.org/mywiki/index.php/Page')).toBe('example.org/mywiki');
    expect(isKnownWiki('witcher')).toBe(true);
    expect(isKnownWiki('lessonsinlove.wiki')).toBe(false);
  });
});
