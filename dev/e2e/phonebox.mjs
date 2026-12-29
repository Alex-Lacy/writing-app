// The phone message box (one row while empty, full width in use, usable at 200% zoom), the ⋯ menu
// opening in view, ▤ reopening the last tab, finger-sized buttons, and heading contrast in every theme.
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
  const card = p.locator('.card').first();
  await card.locator('.provider-more summary').click();
  await card.getByLabel('Address (base URL)').fill('http://localhost:8787/v1');
  await card.getByLabel('Name', { exact: true }).fill('Mock');
  await card.locator('input[type=password]').fill('test-key');
  await card.getByText('Test connection').click();
  await p.waitForSelector('text=Connected, 2 models');
  await card.getByText('Pick models').click();
  await p.getByText('Fetch model list').click();
  await p.locator('.remote-row button').nth(0).click();
  await p.locator('.modal-head .icon').click();
  for (const t of ['Mara at the docks', 'She asks about the map']) {
    await p.locator('.composer textarea').fill(t);
    await p.locator('.composer button.primary').click();
    await p.waitForSelector('.composer button.stop', { state: 'detached' });
    await p.waitForSelector('.msg-last.msg-assistant .msg-actions', { state: 'attached' });
  }
  return p;
};
const box = (p, sel) => p.locator(sel).last().boundingBox();
const menuInView = async (p, name) => {
  await p.locator('.messages').evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await p.locator('.msg-last').hover();
  await p.locator('.msg-last .more summary').click();
  await p.waitForTimeout(100);
  const [m, v] = [await box(p, '.msg-last .more-menu'), await box(p, '.messages')];
  ok(`${name}: the whole ⋯ menu is in view`, m.y >= v.y && m.y + m.height <= v.y + v.height && m.x >= 0, `${Math.round(m.y)}-${Math.round(m.y + m.height)} in ${Math.round(v.y)}-${Math.round(v.y + v.height)}`);
  await p.mouse.click(5, v.y + 5);
};

const phone = async () => {
  const p = await start(iphone);
  const ta = p.locator('.composer textarea');
  await ta.blur();
  await p.locator('.messages').evaluate((e) => { e.scrollTop = e.scrollHeight; });
  const idle = await box(p, '.composer-wrap');
  const send0 = await box(p, '.composer button.primary');
  await p.screenshot({ path: '/tmp/phonebox-idle.png' });
  await ta.tap();
  await p.waitForTimeout(100);
  const send1 = await box(p, '.composer button.primary');
  ok('in use: the text is full width', (await ta.boundingBox()).width > 350, JSON.stringify(await ta.boundingBox()));
  ok('Send stays where it was', Math.abs(send0.x - send1.x) < 3 && Math.abs(send0.y - send1.y) < 3, JSON.stringify([send0, send1]));
  const text = 'Mara takes the map from him and holds it up to the last lamp, and sees that the ink is still wet. She asks him who drew it and he does not answer.';
  await ta.fill(text);
  await p.waitForTimeout(100);
  await p.screenshot({ path: '/tmp/phonebox-typed.png' });
  ok('the end of the story stays in view as the box grows', await p.locator('.messages').evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight < 2));
  ok('the box fits its text', await ta.evaluate((e) => e.scrollHeight <= e.clientHeight + 2));
  await p.setViewportSize({ width: 390, height: 360 });
  await p.waitForTimeout(100);
  await p.screenshot({ path: '/tmp/phonebox-keyboard.png' });
  ok('with a keyboard-sized screen some story still shows', (await box(p, '.messages')).height >= 99, String((await box(p, '.messages')).height));
  await p.setViewportSize({ width: 390, height: 664 });
  await ta.fill('');
  await ta.blur();
  await p.waitForTimeout(100);
  ok('empty again: back to one row', Math.abs((await box(p, '.composer-wrap')).height - idle.height) < 2, `${idle.height}`);
  await p.locator('.composer-fold').tap();
  ok('Hide leaves ✎ to bring the box back', await p.locator('.composer-unfold').isVisible() && !(await ta.isVisible()));
  await p.locator('.composer-unfold').tap();
  ok('✎ brings it back', await ta.isVisible());
  await menuInView(p, 'phone');
  const small = await p.evaluate(() => [...document.querySelectorAll('.topbar button, .topbar select, .msg-last .msg-actions > button, .msg-last .more > summary, .msg-last .swipes button, .composer-wrap button, .composer-wrap select')]
    .filter((e) => e.offsetWidth && (e.getBoundingClientRect().height < 43.5)).map((e) => `${e.title || e.innerText} ${e.getBoundingClientRect().height}`));
  ok('buttons on the writing screen are 44px tall', !small.length, small.join('; '));
  // A model that can think adds a second choice beside Length.
  await p.evaluate(async () => {
    const s = await import('/src/store/store.ts');
    const m = s.modelFor(s.currentChat());
    await s.upsertModel({ ...m, thinking: 'optional' });
  });
  await ta.fill('Mara runs.');
  await p.waitForTimeout(100);
  await p.screenshot({ path: '/tmp/phonebox-thinking.png' });
  const two = await p.evaluate(() => [...document.querySelectorAll('.composer-opts select')].map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.right <= innerWidth]; }));
  ok('Length and Thinking both fit and are readable', two.length === 2 && two.every(([w, fits]) => w > 80 && fits), JSON.stringify(two));
  await ta.fill('');
  await ta.blur();
  await p.waitForTimeout(100);
  await p.screenshot({ path: '/tmp/phonebox-thinking-idle.png' });
  ok('empty, with Thinking: no taller than without it', (await box(p, '.composer-wrap')).height <= idle.height + 1, String((await box(p, '.composer-wrap')).height));
  // ▤ reopens the last tab, also with suggestions waiting.
  await p.locator('.panel-btn').tap();
  await p.locator('.panel-tabs button:has-text("Codex")').tap();
  await p.locator('.panel-head button[title=Close]').tap();
  await p.evaluate(async () => {
    const s = await import('/src/store/store.ts');
    const { addSuggestions } = await import('/src/store/suggestions.ts');
    await addSuggestions(s.useStore.getState().currentChatId, [{ source: 'helper', target: { kind: 'steering' }, before: '', after: 'Slow and tense.' }]);
  });
  await p.waitForSelector('.panel-btn .badge');
  await p.locator('.panel-btn').tap();
  ok('▤ opens the last tab while suggestions wait', (await p.locator('.panel-tabs .active').innerText()) === 'Codex');
  await p.locator('.panel-head button[title=Close]').tap();
  // Roleplay adds a sixth tab, which pushes Suggestions off the row: its count stays in sight.
  const rp = (on) => p.evaluate(async (v) => (await import('/src/features/roleplay.ts')).updateRoleplay({ on: v }), on);
  await rp(true);
  await p.evaluate(async () => (await import('/src/store/store.ts')).ui.openPanel('roleplay'));
  await p.waitForTimeout(200);
  await p.screenshot({ path: '/tmp/phonebox-count.png' });
  const seen = await p.locator('.panel-tab-row .badge').evaluateAll((all) => all.some((e) => { const r = e.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === e; }));
  ok('roleplay: the suggestions count is on screen', seen);
  await p.locator('.tab-count').tap();
  await p.waitForTimeout(150);
  ok('tapping it opens Suggestions', (await p.locator('.panel-tabs .active').innerText()).startsWith('Suggestions') && !(await p.locator('.tab-count').count()));
  await p.locator('.panel-head button[title=Close]').tap();
  await rp(false);
  // 200% zoom on a phone is a 195px-wide page.
  await p.setViewportSize({ width: 195, height: 332 });
  for (const t of ['', 'Mara takes the map and runs.']) {
    await ta.fill(t);
    if (!t) await ta.blur();
    await p.waitForTimeout(150);
    await p.screenshot({ path: `/tmp/phonebox-zoom${t ? '-typed' : ''}.png` });
    const w = (await ta.boundingBox()).width;
    ok(`200% zoom, ${t ? 'typing' : 'empty'}: the box is wide enough to write in`, w > 150, `${w}px`);
    const out = await p.evaluate(() => [...document.querySelectorAll('.topbar button, .topbar select, .composer-wrap button, .composer-wrap select')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5); }).map((e) => e.title || e.innerText));
    ok(`200% zoom, ${t ? 'typing' : 'empty'}: Send and ▤ are on screen`, !out.length, out.join('; '));
  }
};

const desktop = async () => {
  const p = await start({ viewport: { width: 1280, height: 800 } });
  await menuInView(p, 'desktop');
  ok('desktop: the message box is still one row', Math.abs((await box(p, '.composer textarea')).y - (await box(p, '.composer button.primary')).y) < 3);
  await p.locator('.panel-btn').click();
  await p.locator('.panel-tabs button:has-text("Setup")').click();
  for (const theme of ['dark', 'light', 'sepia', 'black']) {
    const low = await p.evaluate(async (t) => {
      const s = await import('/src/store/store.ts');
      await s.saveSettings({ theme: t });
      await new Promise((r) => setTimeout(r, 100));
      const rgb = (c) => c.match(/[\d.]+/g).map(Number);
      const lum = (c) => { const [r, g, b] = rgb(c).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const back = (e) => { for (; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; const v = rgb(c); if (v.length < 4 || v[3] === 1) return c; } return 'rgb(255,255,255)'; };
      return [...document.querySelectorAll('.wt-head b, .panel-body .muted')].filter((e) => e.offsetWidth && !e.closest('.off')).map((e) => {
        const [x, y] = [lum(getComputedStyle(e).color), lum(back(e))].sort((m, n) => n - m);
        return [e.innerText.slice(0, 24), (x + 0.05) / (y + 0.05)];
      }).filter(([, c]) => c < 4.5).map(([n, c]) => `${n} ${c.toFixed(2)}`);
    }, theme);
    ok(`${theme}: Setup headings and notes have 4.5 contrast`, !low.length, low.join('; '));
    await p.screenshot({ path: `/tmp/phonebox-${theme}.png` });
  }
};
await Promise.all([phone(), desktop()]);
console.log(failed ? `${failed} failed` : 'all passed');
await b.close();
process.exit(failed ? 1 : 0);
