// A knock to a closed device lingers at the relay. When that device opens again, Sync now still
// works: the stale knock carries the same session, and the relay's 400 for a second knock is handled.
import { chromium } from 'playwright-core';
const RELAY = 'http://localhost:8787/ntfy';
const PIPE = 'http://localhost:8787/pipe';
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
const errs = [];
async function open(ctx, name, first) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
  await p.goto('http://127.0.0.1:5173');
  if (first) {
    await p.waitForSelector('.modal');
    await p.locator('.modal-head .icon').click();
  }
  return p;
}
const openSync = async (p) => {
  await p.getByRole('button', { name: '⇄ Sync devices' }).click();
  await p.locator('.sync details summary').click();
  await p.locator('.sync details input').first().fill(RELAY);
  await p.locator('.sync details input[aria-label="Data relay"]').fill(PIPE);
};
const deskCtx = await b.newContext({ viewport: { width: 1200, height: 850 } });
const phoneCtx = await b.newContext({ viewport: { width: 1200, height: 850 } });
let desk = await open(deskCtx, 'desk', true);
const phone = await open(phoneCtx, 'phone', true);

await openSync(desk);
await desk.getByRole('button', { name: 'Show code' }).click();
const code = (await desk.locator('.sync-code .code').innerText({ timeout: 10000 })).trim();
await openSync(phone);
await phone.locator('.sync-start input').first().fill(code);
await phone.getByRole('button', { name: 'Connect' }).click();
await desk.waitForSelector('.sync .modal-body >> text=Connected to', { timeout: 40000 });
await desk.getByRole('button', { name: /Sync now|Done/ }).click();
await phone.waitForSelector('.sync .modal-body >> text=Close', { timeout: 40000 });
await phone.getByRole('button', { name: 'Close' }).click();
console.log('1 paired');

// 2. The desk closes; the phone knocks and gives up, leaving its knock at the relay.
await desk.close();
await phone.getByRole('button', { name: '⇄ Sync devices' }).click();
await phone.locator('.sync-pair').getByRole('button', { name: 'Sync now' }).click();
await phone.waitForSelector('.sync .error', { timeout: 40000 });
console.log('2 phone error:', await phone.locator('.sync .error').innerText());

// 3. The desk opens again and the phone presses Sync now again: it should connect.
desk = await open(deskCtx, 'desk', false);
// Note any error the desk shows on the way (an old knock's dead session shows one, then recovers).
await desk.evaluate(() => {
  window.__errs = [];
  new MutationObserver(() => document.querySelectorAll('.sync .error').forEach((e) => window.__errs.push(e.textContent))).observe(document.body, { subtree: true, childList: true });
});
await desk.waitForTimeout(1500);
await phone.locator('.sync-pair').getByRole('button', { name: 'Sync now' }).click();
const ok = await phone.waitForSelector('.sync .modal-body >> text=Connected to', { timeout: 70000 }).then(() => true, async () => { console.log('PHONE:', await phone.locator('.sync .modal-body').innerText()); return false; });
const deskErrs = await desk.evaluate(() => [...new Set(window.__errs)]);
console.log('3 connected after a stale knock:', ok, '| desk errors on the way:', deskErrs);
if (deskErrs.length) errs.push('desk detoured through a dead session');
console.log('errors:', errs);
await b.close();
process.exit(ok && !errs.length ? 0 : 1);
