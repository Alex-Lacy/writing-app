// Phones: scrolling through the story folds the message box away for reading; reaching the end
// (or ✎) brings it back. It stays put while it holds words, and on wide screens.
import { chromium, devices } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
const ctx = await b.newContext({ ...devices['iPhone 13'] });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
let bad = 0;
const ok = (name, pass) => { console.log(pass ? 'ok  ' : 'FAIL', name); if (!pass) bad++; };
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
await p.locator('.composer textarea').fill('Mara at the docks');
await p.locator('.composer button.primary').click();
await p.waitForFunction(() => !document.querySelector('.composer button.stop') && document.querySelector('.msg-assistant'));
// A long story to read.
await p.evaluate(async () => {
  const st = await import('/src/store/store.ts');
  await st.insertMessage('assistant', Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}. The rain kept falling on the docks, and Mara kept walking.`).join('\n\n'));
});
await p.waitForTimeout(300);
const cdp = await ctx.newCDPSession(p);
/** A finger swipe on the story: positive reads on (down the page), negative goes back up. */
const swipe = async (px) => {
  const y0 = px > 0 ? 480 : 180;
  let left = px;
  while (left !== 0) {
    const d = Math.sign(left) * Math.min(Math.abs(left), 280);
    left -= d;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 190, y: y0 }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 190, y: y0 - (d * i) / 8 }] });
      await p.waitForTimeout(16);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForTimeout(60);
  }
  await p.waitForTimeout(500);
};
const shown = () => p.locator('.composer-wrap').isVisible();
const toEnd = () => p.evaluate(() => { const el = document.querySelector('.messages'); return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight); });

await p.evaluate(() => { document.querySelector('.messages').scrollTop = 0; });
await p.waitForTimeout(250);
ok('the view moving by itself leaves the box alone', await shown());
await swipe(60);
ok('a small scroll leaves it too', await shown());
await swipe(400);
ok('scrolling for a bit folds the box away', !(await shown()));
ok('with ✎ to bring it back', await p.locator('.composer-unfold').isVisible());
await p.screenshot({ path: '/tmp/readfold-reading.png' });
await swipe(-300);
ok('it stays away while reading back up', !(await shown()));
await swipe(6000);
ok('reaching the end brings it back', await shown());
ok('with the last lines still in view', (await toEnd()) < 4);
await p.screenshot({ path: '/tmp/readfold-end.png' });

// Words in the box: it stays.
await p.locator('.composer textarea').fill('Half a thought');
await p.locator('.composer textarea').blur();
await swipe(-900);
ok('a box with words in it stays put', await shown());
await p.locator('.composer textarea').fill('');
await p.locator('.composer textarea').blur();
await swipe(-500);
ok('empty again, it folds', !(await shown()));
// Let the glide end first: while the story still moves, the browser takes a tap as "stop".
await p.locator('.messages').evaluate(async (e) => { for (let was = -1; was !== e.scrollTop;) { was = e.scrollTop; await new Promise((r) => setTimeout(r, 150)); } });
await p.locator('.composer-unfold').tap();
await p.waitForTimeout(150);
ok('✎ brings it back mid-story', await shown());
await p.reload();
await p.waitForSelector('.msg-assistant');
ok('folding by scroll is not remembered after a reload', await shown());

// Wide screens never fold.
await p.setViewportSize({ width: 1280, height: 900 });
await p.waitForTimeout(200);
await p.evaluate(() => { document.querySelector('.messages').scrollTop = 0; });
await p.mouse.move(640, 400);
await p.mouse.wheel(0, 900);
await p.waitForTimeout(300);
ok('a wide screen keeps the box', await shown());
ok('no page errors', errs.length === 0);
if (errs.length) console.log(errs);
await b.close();
process.exit(bad ? 1 : 0);
