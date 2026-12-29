// The Story helper: requests to tap fill the box without sending and fit the story, a phone has them in one row,
// an earlier chat with one of the Helpers it replaced stays readable, and the Style editor opens from the Library.
import { chromium, devices } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
let failed = 0;
const ok = (what, pass, info = '') => { if (!pass) failed++; console.log(pass ? 'ok  ' : 'FAIL', what, info); };
const { defaultBrowserType: _, ...iphone } = devices['iPhone 13'];
const shots = process.env.SHOTS;

for (const [name, opts] of [['desktop', { viewport: { width: 1440, height: 900 } }], ['tablet', { viewport: { width: 1024, height: 768 } }], ['phone', iphone]]) {
  const p = await (await b.newContext(opts)).newPage();
  p.on('pageerror', (e) => ok(`${name}: no page errors`, false, e.message));
  await p.goto('http://127.0.0.1:5173');
  await p.waitForSelector('.modal');
  await p.locator('.modal-head .icon').first().click();
  await p.evaluate(async () => (await import('/src/store/store.ts')).ui.openLibrary(true, 'styles'));
  ok(`${name}: no Style editor without a story`, await p.getByRole('button', { name: 'Ask the Style editor' }).isDisabled());
  await p.evaluate(async () => (await import('/src/store/store.ts')).ui.openLibrary(false));
  // A story with two messages and an earlier Plot ideas chat, straight into the store.
  await p.evaluate(async () => {
    const st = await import('/src/store/store.ts');
    const { repo } = await import('/src/db/db.ts');
    const chat = await st.newChat();
    const now = Date.now();
    const ms = [['user', 'Open at the docks.'], ['assistant', 'Mara waited under the lamp.']].map(([role, content], i) => ({ id: `m${i}`, chatId: chat.id, role, createdAt: now + i, activeSwipe: 0, swipes: [{ content, createdAt: now }] }));
    for (const m of ms) await repo.put('messages', m);
    const old = { id: 'old', chatId: chat.id, helperId: 'helper-plot', updatedAt: now, messages: [{ role: 'user', content: 'What next?', createdAt: now }, { role: 'assistant', content: 'OLD ANSWER about the docks.', createdAt: now }] };
    await repo.put('helperThreads', old);
    st.useStore.setState({ messages: ms, helperThreads: [old] });
    st.ui.openHelper('helper-story');
  });
  const box = p.locator('.helper-input textarea');
  const chips = p.locator('.helper-starters button:visible');
  await chips.first().waitFor();
  const labels = await chips.allInnerTexts();
  ok(`${name}: requests shown`, labels.length === 5, labels.join(' | '));
  ok(`${name}: no tidying an empty Codex`, !labels.includes('Tidy my Codex'));
  await chips.first().click();
  ok(`${name}: a tap fills the box`, (await box.inputValue()).startsWith('What could happen next?'));
  ok(`${name}: and doesn't send`, (await p.locator('.helper-msg').count()) === 0);
  if (name === 'phone') {
    ok('phone: requests step aside once the box has words', (await chips.count()) === 0);
    await box.fill('');
    const [first, last] = [await chips.first().boundingBox(), await chips.last().boundingBox()];
    ok('phone: requests are finger-sized, in one row', first.height >= 44 && first.y === last.y);
    await chips.last().click();
    ok('phone: the last one is reachable', (await box.inputValue()).startsWith('Help me plan'));
    await p.setViewportSize({ width: 195, height: 422 });
    await box.fill('');
    ok('phone at 200%: still one row, nothing wider than the screen', (await chips.first().boundingBox()).height < 50 && await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (shots) await p.screenshot({ path: `${shots}/phone-200.png` });
    await p.setViewportSize(opts.viewport);
  } else {
    await box.fill('Mara is shy.');
    await chips.nth(1).click();
    ok(`${name}: typed words stay`, (await box.inputValue()) === 'Mara is shy.\nFix how it writes: ', JSON.stringify(await box.inputValue()));
  }
  if (shots) await p.screenshot({ path: `${shots}/${name}.png` });
  await box.fill('');
  const picker = p.locator('.helper-top .row select');
  const names = await picker.locator('option').allInnerTexts();
  ok(`${name}: the list`, names.join('|') === 'Story helper|New story|Research|Canon update|Plot ideas (earlier chat)', names.join('|'));
  await picker.selectOption('helper-plot');
  ok(`${name}: the earlier chat is readable`, await p.getByText('OLD ANSWER about the docks.').isVisible());
  if (shots) await p.screenshot({ path: `${shots}/${name}-old.png` });
  await p.getByRole('button', { name: 'Go to the Story helper' }).click();
  ok(`${name}: and leads to the Story helper`, (await picker.inputValue()) === 'helper-story');
  await p.evaluate(async () => (await import('/src/store/store.ts')).ui.openLibrary(true, 'styles'));
  await p.getByRole('button', { name: 'Ask the Style editor' }).first().click();
  ok(`${name}: the Style editor opens from the Library`, (await picker.inputValue()) === 'helper-style');
  await p.close();
}
await b.close();
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
