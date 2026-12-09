// Proofread catches a hair colour that contradicts a Codex entry (one with no trigger words, so
// only its name links it to the passage), and suggests a fix to match a ticked Style module.
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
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
await p.getByRole('button', { name: '+ New story' }).click();
await p.waitForTimeout(800);
// A Codex entry with no trigger words.
if (!(await p.locator('.panel-tabs').count())) await p.locator('.panel-btn').click();
await p.locator('.panel-tabs button:has-text("Codex")').click();
await p.getByRole('button', { name: '+ Add entry' }).click();
await p.getByPlaceholder('Name (e.g. Mara Voss)').fill('Mara Voss');
await p.getByPlaceholder('What the model should know when this comes up.').fill('A detective. Her hair is jet black, cut short.');
await p.getByRole('button', { name: 'Save', exact: true }).click();
// Tick the first Style module.
await p.locator('.panel-tabs button:has-text("Setup")').click();
await p.locator('.src-style label.switch input[type=checkbox]').first().check();
await p.locator('.composer textarea').fill('Mara ran a hand through her red hair. She suddenly turned to the door.');
await p.keyboard.press('Enter');
await p.waitForSelector('.composer button:has-text("Send")', { timeout: 20000 });
await p.locator('.msg-user').hover();
await p.locator('.msg-user .msg-actions button:has-text("Rewrite")').click();
await p.locator('.rewrite-box button:has-text("Proofread")').click();
await p.waitForSelector('.msg-user .msg-cards .sg-card', { timeout: 20000 });
await p.waitForTimeout(500);
const cards = await p.locator('.msg-user .msg-cards .sg-card').allInnerTexts();
console.log('cards:', cards.map((c) => c.replace(/\s+/g, ' ').slice(0, 140)));
await p.locator('.msg-user .msg-cards').screenshot({ path: '/tmp/proofhair.png' });
console.log('errors:', errs);
await b.close();
