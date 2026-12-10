import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.setOptions({ gfm: true, breaks: true });

// Pictures from other sites are never loaded: a model reply (or pasted text) with a Markdown image
// would otherwise tell that site you opened it, and could carry text out in the address.
// (No DOM under tests: nothing to sanitise there.)
if (typeof DOMPurify.addHook === 'function') DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName !== 'IMG') return;
  const src = node.getAttribute('src') ?? '';
  if (/^(data:image\/|blob:)/i.test(src)) return;
  node.removeAttribute('src');
  node.removeAttribute('srcset');
  node.setAttribute('alt', `[picture not loaded${node.getAttribute('alt') ? `: ${node.getAttribute('alt')}` : ''}]`);
});
// Tildes are stylistic in fiction ("nya~", "~~~aaahh"): never strikethrough, and never a code
// fence (``` still is). <s> / <del> still strike through.
marked.use({
  tokenizer: {
    del: () => undefined,
    fences(src: string) {
      return /^ {0,3}~/.test(src) ? undefined : false;
    },
  },
});

/** Markdown to HTML, before cleaning (separate so it can be tested without a browser). */
export const markdownHtml = (src: string): string => marked.parse(src, { async: false }) as string;

export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(markdownHtml(src));
}
