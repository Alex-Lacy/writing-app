// Roleplay mode: set up a game, a character with a picture, play turns from suggested actions, a reply
// without its blocks gets them written, correct the status, reach an ending and play it, swipe back.
// Screenshots go to /tmp/roleplay-*.png.
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME });
const p = await b.newPage({ viewport: { width: 1360, height: 900 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
const ok = (what, yes) => { console.log(yes ? 'ok  ' : 'FAIL', what); if (!yes) process.exitCode = 1; };
await p.goto('http://127.0.0.1:5173');
await p.waitForSelector('.modal');
const card = p.locator('.card').first();
await card.locator('.provider-more summary').click();
await card.getByLabel('Address (base URL)').fill('http://localhost:8787/v1');
await card.locator('input[type=password]').fill('test-key');
await card.getByText('Test connection').click();
await p.waitForSelector('text=Connected, 2 models');
await card.getByText('Pick models').click();
await p.getByText('Fetch model list').click();
await p.locator('.remote-row button').nth(0).click();
await p.locator('.modal-head .icon').click();

await p.getByRole('button', { name: 'New roleplay' }).click();
await p.locator('.rp-field input').first().fill('Chad Magnum');
await p.getByLabel('Your idea for a game').fill('A magic academy');
await p.getByRole('button', { name: 'Set up this game' }).click();
await p.waitForSelector('.rp-item-edit:has-text("Dragon\'s Fall")');
ok('the setup keeps my name and fills blanks', await p.locator('.rp-field input').first().inputValue() === 'Chad Magnum' && await p.locator('.rp-field input').nth(3).inputValue() === 'late transfer');
const png = await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 300; c.height = 500; const g = c.getContext('2d'); g.fillStyle = '#7a4fb5'; g.fillRect(0, 0, 300, 500); g.fillStyle = '#f2d6b8'; g.beginPath(); g.arc(150, 190, 80, 0, 7); g.fill(); return c.toDataURL('image/png').split(',')[1]; });
await p.locator('.rp-who input[type=file]').setInputFiles({ name: 'chad.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
await p.waitForSelector('.rp-portrait img');
await p.getByRole('button', { name: 'Save character' }).click();
await p.screenshot({ path: '/tmp/roleplay-setup.png' });

await p.locator('.rp-begin button').click();
await p.waitForSelector('.rp-choice');
await p.waitForFunction(() => document.querySelectorAll('.rp-choice').length === 3 && !document.querySelector('.stop'));
ok('the story text has no blocks in it', !/INFO|CHOICES|⌛/.test(await p.locator('.msg-assistant .msg-body').innerText()));
ok('stat moved from its start', (await p.locator('.msg .rp-stat').first().innerText()).includes('−10'));
await p.locator('.rp-choice > button:first-child').nth(1).click();
await p.waitForFunction(() => document.querySelectorAll('.msg-assistant .rp-status').length === 2 && !document.querySelector('.stop'));
ok('an action is sent as my move, under my name and face', (await p.locator('.msg-user').innerText()).includes('I draw the holy sword') && (await p.locator('.msg-user .msg-role').innerText()) === 'Chad Magnum' && await p.locator('.msg-user .rp-face').count() === 1);
ok('only the newest status is open', await p.locator('.msg .rp-status[open]').count() === 1);
ok('turn 2', (await p.locator('.rp-status[open] > summary').innerText()).includes('⌛2'));
await p.locator('.msg-last').scrollIntoViewIfNeeded();
await p.screenshot({ path: '/tmp/roleplay-play.png' });

await p.locator('.rp-choice .icon').nth(2).click();
ok('✎ puts the action in the box', (await p.locator('.composer textarea').inputValue()).startsWith('I ask Cassel'));
await p.locator('.composer textarea').fill('NOBLOCKS I wait.');
await p.getByRole('button', { name: 'Send', exact: true }).click();
await p.waitForFunction(() => document.querySelectorAll('.msg-assistant .rp-status').length === 3 && document.querySelectorAll('.rp-choice').length === 3, null, { timeout: 15000 });
ok('missing blocks are written after', (await p.locator('.rp-status[open] > summary').innerText()).includes('⌛3'));
await p.getByRole('button', { name: 'Other actions' }).click();
await p.waitForSelector('.rp-choice:has-text("I sing.")');

await p.locator('.rp-status[open]').getByRole('button', { name: 'Edit status' }).click();
const ta = p.getByLabel('Status', { exact: true });
await ta.fill((await ta.inputValue()).replace(/HP \d+/, 'HP 42'));
await p.locator('.rp-status-edit').getByRole('button', { name: 'Save' }).click();
await p.waitForSelector('.rp-status[open] .rp-stat:has-text("42/100")');
await p.locator('.composer textarea').fill('WINNOW I strike.');
await p.getByRole('button', { name: 'Send', exact: true }).click();
await p.waitForSelector('.rp-ending');
const sent = await (await fetch('http://localhost:8787/last')).text();
ok('the next turn goes on from the corrected status', sent.includes('HP 42/100'));
await p.locator('.rp-ending').scrollIntoViewIfNeeded();
await p.screenshot({ path: '/tmp/roleplay-ending.png' });
await p.getByRole('button', { name: 'Play this ending' }).click();
await p.waitForSelector('.rp-ending-title');
await p.waitForFunction(() => !document.querySelector('.stop') && document.querySelector('.msg-last .msg-body')?.textContent.includes('Years later'));
ok('the ending is marked as played', (await p.locator('.rp-panel').innerText()).includes('1 of 1 played'));
ok('no status or actions on an ending', await p.locator('.msg-last .rp-choice, .msg-last .rp-status').count() === 0);

await p.getByRole('button', { name: 'New roleplay' }).click();
await p.getByLabel('Use a saved character').selectOption({ label: 'Chad Magnum' });
ok('a saved character comes into another game', await p.locator('.rp-portrait img').count() === 1);
await p.reload();
await p.locator('.chat-item').nth(1).click();
await p.waitForSelector('.rp-ending-title');
ok('all of it survives a reload', await p.locator('.msg-assistant .rp-status').count() === 4);

await p.setViewportSize({ width: 390, height: 844 });
await p.locator('.panel-head .icon').last().click();
await p.locator('.msg').last().hover();
await p.locator('.msg-last .more summary').click();
await p.locator('.msg-last').getByRole('button', { name: 'Delete message' }).click();
await p.waitForSelector('.rp-choice');
await p.waitForTimeout(300);
await p.locator('.rp-choice').last().scrollIntoViewIfNeeded();
await p.screenshot({ path: '/tmp/roleplay-phone.png' });
ok('nothing sticks out sideways on a phone', await p.evaluate(() => document.querySelector('.messages').scrollWidth <= innerWidth));
ok('no errors', errs.length === 0);
if (errs.length) console.log(errs);
await b.close();
