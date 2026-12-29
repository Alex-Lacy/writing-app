// Room for the story: the list folding away beside an open panel, the title and model in the top bar,
// the context warning, jobs on their own line on narrow screens, and a readable Helper at 200% zoom.
import { chromium, devices } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
let failed = 0;
const ok = (what, pass, info = '') => { if (!pass) failed++; console.log(pass ? 'ok  ' : 'FAIL', what, info); };
const { defaultBrowserType: _, ...iphone } = devices['iPhone 13'];
const start = async (opts) => {
  const p = await (await b.newContext(opts)).newPage();
  p.on('pageerror', (e) => ok('no page errors', false, e.message));
  await p.goto('http://127.0.0.1:5173');
  await p.waitForSelector('.modal');
  await p.evaluate(async () => {
    const { repo } = await import('/src/db/db.ts');
    const s = await import('/src/store/store.ts');
    const key = 'p1::mock/story';
    await repo.put('providers', { id: 'p1', name: 'Mock', baseUrl: 'http://localhost:8787/v1', apiKey: 'x', contextLimit: 16384, billing: 'flat' });
    await repo.put('models', { key, providerId: 'p1', modelId: 'mock/story', nickname: 'Nemo Storyteller', contextLength: 16384 });
    await repo.put('models', { key: 'p1::mock/other', providerId: 'p1', modelId: 'mock/other', nickname: 'Other model', contextLength: 16384 });
    const c = await s.newChat();
    await repo.put('chats', { ...c, title: 'The Harbour of Glass', modelKey: key });
    for (let i = 0; i < 12; i++) await repo.put('messages', { id: `m${i}`, chatId: c.id, order: i, role: i % 2 ? 'assistant' : 'user', activeSwipe: 0, swipes: [{ content: 'Rain fell on the harbour and the lamps went out one at a time. '.repeat(8), createdAt: 1 }] });
    await repo.put('helperThreads', { id: 'h1', chatId: c.id, helperId: 'helper-story', updatedAt: 1, messages: [{ role: 'user', content: 'What next?', createdAt: 1 }, { role: 'assistant', content: 'The water comes back into the tunnels. '.repeat(20), createdAt: 1 }] });
    await repo.putSettings({ ...(await repo.getSettings()), activeProviderId: 'p1', defaultModelKey: key });
    localStorage.setItem('ui:chat', c.id);
  });
  await p.reload();
  await p.waitForSelector('.msg');
  return p;
};
const store = (p, f, arg) => p.evaluate(`import('/src/store/store.ts').then((s) => (${f})(s, ${JSON.stringify(arg ?? null)}))`);
const job = (p, on) => store(p, '(s, on) => s.useStore.setState({ jobs: on ? [{ id: "j", label: "Checking the story for Codex updates" }] : [] })', on);
const box = (p, sel) => p.locator(sel).first().boundingBox();
const listShown = (p) => p.evaluate(() => { const r = document.querySelector('.sidebar').getBoundingClientRect(); return r.width > 0 && r.right > 1; });

const desktop = async () => {
  const p = await start({ viewport: { width: 1024, height: 768 } });
  const settle = () => p.waitForTimeout(350);
  const panel = p.locator('.panel-btn');
  ok('the list shows while the panel is closed', await listShown(p));
  await panel.click();
  await settle();
  ok('1024px, panel open: the list folds away', !(await listShown(p)));
  ok('the story keeps a readable width', (await box(p, '.main')).width >= 480, String((await box(p, '.main')).width));
  ok('still at the end of the story', await p.locator('.messages').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 40));
  await p.locator('.topbar .menu').click();
  await settle();
  ok('☰ opens the list over the story', await listShown(p) && (await box(p, '.main')).x === 0);
  ok('the keyboard is in the list', await p.evaluate(() => !!document.activeElement.closest('.sidebar')));
  await p.keyboard.press('Escape');
  await settle();
  ok('and back on ☰ after Esc', await p.evaluate(() => document.activeElement.matches('.topbar .menu')));
  ok('Esc closes it', !(await listShown(p)));
  await p.locator('.topbar .menu').click();
  await settle();
  await p.setViewportSize({ width: 1440, height: 768 });
  await settle();
  ok('a wider window brings the column back', (await box(p, '.main')).x === 260);
  await p.setViewportSize({ width: 1024, height: 768 });
  await settle();
  ok('narrow again: folded, not left open', !(await listShown(p)));
  await panel.click();
  await settle();
  ok('closing the panel brings the list back', (await box(p, '.main')).x === 260);
  await p.locator('.topbar .menu').click();
  await panel.click();
  await panel.click();
  await settle();
  ok('a list you hid yourself stays hidden', !(await listShown(p)) && await store(p, '(s) => s.useStore.getState().settings.sidebarHidden'));

  ok('the top bar names the story and the model', (await p.locator('.story-title').innerText()) === 'The Harbour of Glass' && (await p.locator('.model-name').innerText()).startsWith('Nemo Storyteller'));
  await p.locator('.model-picker').selectOption({ label: 'Other model' });
  ok('the picker changes the model', (await p.locator('.model-name').innerText()).startsWith('Other model'));
  ok('no context warning with room to spare', !(await p.locator('.meter.warn').count()));
  await store(p, '(s) => s.upsertModel({ ...s.modelFor(s.currentChat()), contextLength: 3600 })');
  await p.waitForSelector('.meter.warn');
  ok('a nearly full context warns in words', /full/i.test(await p.locator('.meter').innerText()), await p.locator('.meter').innerText());
  await p.screenshot({ path: '/tmp/storyroom-desktop.png' });
  for (const theme of ['dark', 'light', 'sepia', 'black']) {
    await store(p, '(s, theme) => s.saveSettings({ theme })', theme);
    await p.waitForTimeout(250);
    const c = await p.evaluate(() => {
      const lum = (v) => { const [r, g, b] = v.match(/[\d.]+/g).slice(0, 3).map((x) => x / 255).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const [x, y] = [lum(getComputedStyle(document.querySelector('.meter')).color), lum(getComputedStyle(document.querySelector('.topbar')).backgroundColor)].sort((m, n) => n - m);
      return (x + 0.05) / (y + 0.05);
    });
    ok(`${theme}: the warning has 4.5 contrast`, c >= 4.5, c.toFixed(2));
  }
  await p.locator('.meter').click();
  ok('the warning opens the context', await p.locator('.modal').isVisible());
};

const phone = async () => {
  const p = await start(iphone);
  const top = () => p.locator('.messages').evaluate((e) => e.querySelector('.msg-last').getBoundingClientRect().top);
  const before = await top();
  await job(p, true);
  await p.waitForSelector('.jobs');
  ok('a job shows its whole name on a phone', await p.locator('.jobs').evaluate((e) => e.scrollWidth <= e.clientWidth));
  ok('on its own line under the top bar', (await box(p, '.topbar-jobs')).y >= (await box(p, '.panel-btn')).y + 40);
  ok('the story does not move when a job starts', Math.abs((await top()) - before) < 1);
  await p.screenshot({ path: '/tmp/storyroom-phone.png' });
  await p.locator('.messages').evaluate((e) => { e.scrollTop = 0; });
  ok('at the very top, the line covers no text', (await box(p, '.msg')).y >= (await box(p, '.topbar-jobs')).y + 31);
  await job(p, false);
  await store(p, "(s) => s.ui.openHelper('helper-story')");
  ok('no Pop out on a phone', !(await p.locator('.helper-pop').isVisible()));
  for (const [name, size] of [['200% zoom', { width: 195, height: 422 }], ['on its side', { width: 844, height: 390 }]]) {
    await p.setViewportSize(size);
    await p.locator('.helper').evaluate((e) => { e.scrollTop = e.scrollHeight; });
    await p.waitForTimeout(150);
    const room = await p.evaluate(() => {
      const body = document.querySelector('.helper').getBoundingClientRect();
      const head = document.querySelector('.helper-top').getBoundingClientRect();
      return Math.min(document.querySelector('.helper-input').getBoundingClientRect().top, body.bottom) - Math.max(body.top, head.bottom);
    });
    ok(`${name}: room to read the Helper's answer`, room >= 120, `${Math.round(room)}px`);
    const out = await p.evaluate(() => [...document.querySelectorAll('.panel-head button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > innerWidth + 0.5); }).map((e) => e.innerText));
    ok(`${name}: the panel's buttons are all on screen`, !out.length, out.join('; '));
    await p.screenshot({ path: `/tmp/storyroom-${size.width}.png` });
  }
};
const zoomWarn = async () => {
  const p = await start({ viewport: { width: 195, height: 422 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  const was = (await box(p, '.story-head')).width;
  await store(p, '(s) => s.upsertModel({ ...s.modelFor(s.currentChat()), contextLength: 3600 })');
  await p.waitForSelector('.meter.warn');
  const now = (await box(p, '.story-head')).width;
  ok('200% zoom: the warning is ⚠ alone and leaves the title readable', (await box(p, '.meter')).width <= 28 && now >= 40, `${was} -> ${now}`);
  ok('200% zoom: its words are still there to be read out', /full/i.test(await p.locator('.meter').textContent()));
  await p.screenshot({ path: '/tmp/storyroom-warn195.png' });
};
await Promise.all([desktop(), phone(), zoomWarn()]);
console.log(failed ? `${failed} failed` : 'all passed');
await b.close();
process.exit(failed ? 1 : 0);
