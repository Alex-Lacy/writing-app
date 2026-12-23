import { chromium } from 'playwright-core';
// The same browser with Writing Studio in two tabs: the second says so instead of overwriting the
// first, "Use it here" hands over with the reply so far kept, and closing the tab in use frees it.
const b = await chromium.launch({ executablePath: process.env.CHROME });
const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
const errs = [];
const check = (what, ok) => { console.log(ok ? '✓' : '✗', what); if (!ok) process.exitCode = 1; };
const open = async () => {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://127.0.0.1:5173');
  return p;
};
const blocked = (p) => p.getByRole('button', { name: 'Use it here' });
const usable = async (p) => { await p.waitForSelector('.composer textarea'); if (await p.locator('.modal-head .icon').count()) await p.locator('.modal-head .icon').first().click(); };

const one = await open();
await usable(one);
await one.evaluate(async () => {
  const { useStore, upsertProvider, upsertModel, newChat, insertMessage } = await import('/src/store/store.ts');
  await upsertProvider({ ...useStore.getState().providers[0], name: 'Mock', baseUrl: 'http://127.0.0.1:8787/v1', apiKey: 'k' });
  await upsertModel({ key: 'mock', providerId: useStore.getState().providers[0].id, modelId: 'mock/story' });
  await newChat();
  await insertMessage('user', 'Written in the first tab.');
});

const two = await open();
await blocked(two).waitFor();
check('a second tab says the app is open elsewhere', true);
check('the first tab stays usable', await one.locator('.composer textarea').isVisible());

// A reload of the tab in use must not lock itself out.
await one.reload();
await usable(one);
check('reloading the tab in use keeps it', !(await blocked(one).count()));

// Hand over in the middle of a reply.
let sent = false;
await one.route('**/chat/completions', async (r) => { sent = true; await new Promise((x) => setTimeout(x, 600)); await r.continue(); });
await one.evaluate(async () => {
  const s = await import('/src/store/store.ts');
  // A reply that never ends on its own.
  const real = window.fetch;
  window.fetch = async (u, o) => {
    if (!String(u).includes('/chat/completions')) return real(u, o);
    const enc = new TextEncoder();
    let n = 0;
    return new Response(new ReadableStream({ async pull(c) { await new Promise((x) => setTimeout(x, 60)); if (o.signal.aborted) return c.error(new DOMException('x', 'AbortError')); c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: `word${n++} ` } }] })}\n\n`)); } }), { headers: { 'content-type': 'text/event-stream' } });
  };
  void s.send('Go on.');
});
await one.waitForFunction(() => /word9 /.test(document.body.innerText));
await blocked(two).click();
await usable(two);
const text = await two.locator('.messages').innerText();
check('the second tab opens with everything the first one had, the unfinished reply included', /Written in the first tab/.test(text) && /word9 /.test(text));
await blocked(one).waitFor();
check('the first tab steps aside', true);

await two.evaluate(async () => (await import('/src/store/store.ts')).insertMessage('user', 'Written in the second tab.'));
await two.close();
await usable(one);
await one.getByText('Written in the second tab.').waitFor();
check('closing the tab in use lets the other one open by itself, with the newest text', /word9 /.test(await one.locator('.messages').innerText()));
console.log('errors:', errs);
await b.close();
