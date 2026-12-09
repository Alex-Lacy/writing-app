// A reply whose connection drops (phone switching apps) picks up where it stopped, and the
// message box folds away on phones.
import { chromium, devices } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await b.newContext({ ...devices['iPhone 13'] });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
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

// 1. The connection is cut mid-reply: the reply keeps its text and carries on.
await p.locator('.composer textarea').fill('Mara at the docks DROPME');
await p.locator('.composer button.primary').click();
await p.waitForSelector('.msg-assistant:has-text("and then it continued")', { timeout: 15000 });
const t1 = await p.locator('.msg-assistant').last().innerText();
console.log('drop:', t1.includes('The first half of the reply arrived and then it continued') ? 'OK' : t1);

// 2. The app goes to the background and the stream is left hanging: on return it picks up.
const vis = (state) => p.evaluate((s) => {
  Object.defineProperty(document, 'visibilityState', { get: () => s, configurable: true });
  Object.defineProperty(document, 'hidden', { get: () => s === 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, state);
await p.locator('.composer textarea').fill('And then HANGME');
await p.locator('.composer button.primary').click();
const lastHas = (t, timeout = 15000) => p.waitForFunction((t) => [...document.querySelectorAll('.msg-assistant')].at(-1)?.innerText.includes(t), t, { timeout });
await p.waitForFunction(() => document.querySelectorAll('.msg-assistant').length === 2);
await lastHas('of the reply arrived');
await vis('hidden');
await p.waitForTimeout(5000);
await vis('visible');
await lastHas('and then it continued', 25000);
console.log('hang: OK');

// 3. The app goes to the background while the model is still thinking and the connection is
// cut: no rate-limit error, and the reply is written once the app is back.
await p.locator('.composer textarea').fill('Then DROPTHINK');
await p.locator('.composer button.primary').click();
await p.waitForFunction(() => document.querySelectorAll('.msg-assistant').length === 3);
await vis('hidden');
await p.waitForTimeout(3500);
console.log('while away:', await p.locator('.composer textarea').getAttribute('placeholder'));
await vis('visible');
await lastHas('You said', 15000);
console.log('thinkdrop:', (await p.locator('.msg-error').count()) === 0 ? 'OK' : await p.locator('.msg-error').first().innerText());

// 4. Fold the message box away and bring it back.
await p.locator('.composer-fold').click();
console.log('folded:', await p.locator('.composer-wrap').isHidden(), await p.locator('.composer-unfold').isVisible());
await p.screenshot({ path: '/tmp/bg-folded.png' });
await p.locator('.composer-unfold').click();
console.log('unfolded:', await p.locator('.composer-wrap').isVisible());
await p.screenshot({ path: '/tmp/bg-unfolded.png' });
console.log('errors', errs);
await b.close();
