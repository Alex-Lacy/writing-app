// A reply whose connection closes before the server said it was finished is marked as cut short,
// with Continue to pick it up; and windows close on Escape but not when a drag ends outside them.
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
const ok = (name, pass) => { console.log(pass ? 'ok  ' : 'FAIL', name); if (!pass) process.exitCode = 1; };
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
await p.locator('.remote-row:has-text("story-writer") button').click();

// Windows: a drag that starts inside and ends outside doesn't close; Escape does (after leaving a text box).
await p.locator('.modal .tabs button:has-text("General")').click();
const ta = p.locator('.modal textarea').first();
const box = await ta.boundingBox();
await p.mouse.move(box.x + 50, box.y + 20);
await p.mouse.down();
await p.mouse.move(60, 500, { steps: 5 });
await p.mouse.up();
await p.waitForTimeout(150);
ok('selecting text and letting go outside keeps Settings open', (await p.locator('.modal').count()) === 1);
await ta.click();
await p.keyboard.press('Escape');
await p.waitForTimeout(100);
ok('Escape in a text box only leaves the box', (await p.locator('.modal').count()) === 1 && !(await ta.evaluate((el) => el === document.activeElement)));
await p.keyboard.press('Escape');
await p.waitForTimeout(100);
ok('Escape closes Settings', (await p.locator('.modal').count()) === 0);
await p.getByRole('button', { name: /Settings/ }).click();
await p.mouse.click(30, 450);
await p.waitForTimeout(100);
ok('a click outside still closes Settings', (await p.locator('.modal').count()) === 0);

// A reply cut short by the connection closing.
await p.locator('.composer textarea').fill('Write about the docks CUTSHORT');
await p.locator('.composer button.primary').click();
await p.waitForSelector('.msg-assistant .msg-note');
ok('the cut reply says the connection dropped', /connection dropped/.test(await p.locator('.msg-assistant .msg-note').innerText()));
ok('what arrived is kept', (await p.locator('.msg-assistant .msg-body').innerText()).trim() === 'The rain kept falling on the');
await p.locator('.msg-assistant .msg-note button:has-text("Continue")').click();
await p.waitForFunction(() => document.querySelector('.msg-assistant .msg-body')?.textContent?.includes('and then it continued.'));
ok('Continue picks it up where it stopped', (await p.locator('.msg-assistant .msg-body').innerText()).trim() === 'The rain kept falling on the and then it continued.');
ok('and the note is gone', (await p.locator('.msg-assistant .msg-note').count()) === 0);
ok('no page errors', errs.length === 0);
if (errs.length) console.log(errs);
await b.close();
