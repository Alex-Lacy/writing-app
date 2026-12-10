// A reply whose connection goes silent with the app in front (no background trip) is noticed
// after two minutes and picks up where it stopped. Takes about two and a half minutes.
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
await p.locator('.composer textarea').fill('And then HANGME');
await p.locator('.composer button.primary').click();
await p.waitForSelector('.msg-assistant:has-text("of the reply arrived")', { timeout: 15000 });
const t0 = Date.now();
await p.waitForSelector('.msg-assistant:has-text("and then it continued")', { timeout: 200000 });
console.log(`silent stream picked up after ${Math.round((Date.now() - t0) / 1000)} s`);
console.log('errors:', errs);
await b.close();
