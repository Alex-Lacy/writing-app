// Research on a wiki outside Fandom (a MediaWiki at /api.php with index.php?title= links): read straight
// from the browser, remembered for the story; then a wiki that blocks browsers, read through the relay.
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
let cors = true;
const calls = [];
const wiki = (u) => {
  const action = u.searchParams.get('action');
  if (u.searchParams.get('meta') === 'siteinfo') return { query: { general: { server: 'https://lessonsinlove.wiki', articlepath: '/index.php?title=$1', sitename: 'Lessons in Love Wiki' } } };
  if (action === 'parse') return { parse: { title: 'Lilith', text: { '*': '<p>Lilith is a student at the academy.</p>' } } };
  return { query: { search: [{ title: 'Lilith', snippet: 'A student' }] } };
};
await p.route('https://lessonsinlove.wiki/**', (route) => {
  const u = new URL(route.request().url());
  calls.push(`direct ${u.pathname}`);
  if (u.pathname !== '/api.php') return route.fulfill({ status: 404, body: 'no' });
  // A blocked cross-site read looks like a network failure to the page.
  if (!cors) return route.abort('failed');
  route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(wiki(u)) });
});
await p.route('https://relay.test/**', (route) => {
  const u = new URL(new URL(route.request().url()).searchParams.get('api'));
  calls.push(`relay ${u.pathname}`);
  route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(wiki(u)) });
});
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
const ask = async () => {
  await p.locator('.helper-input textarea').fill('What is canon for Lilith now?');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => !document.querySelector('.helper-progress') && document.querySelectorAll('.helper-lookups').length > 0, null, { timeout: 30000 });
  await p.waitForTimeout(800);
};
// 1. Straight from the browser.
await p.locator('.modal-head .icon').click();
await p.getByRole('button', { name: '+ New story' }).click();
await p.waitForSelector('.helper');
await p.locator('.helper select').first().selectOption('helper-canon');
await ask();
console.log('1 lookups:', await p.locator('.helper-lookups summary').last().innerText());
await p.locator('.helper-lookups summary').last().click();
console.log('1 source link:', await p.locator('.helper-lookups a').last().getAttribute('href'));
console.log('1 remembered:', await p.locator('.story-wikis .tag-chip').allInnerTexts());
console.log('1 card:', await p.locator('.helper .sg-card').count(), '| calls:', calls.splice(0).join(', '));
await ask();
console.log('2 told the model about the story wiki:', (await p.locator('.helper-msg.assistant').last().innerText()).includes('WIKIS-LISTED'));
// 2. A wiki that blocks browsers: a clear message without the relay, then through the relay.
cors = false;
await p.getByRole('button', { name: '+ New story' }).click();
await p.locator('.helper select').first().selectOption('helper-canon');
await ask();
await p.locator('.helper-lookups summary').last().click();
console.log('3 no relay:', (await p.locator('.lookup-text').last().innerText()).split('\n').slice(0, 2).join(' | '));
calls.splice(0);
await p.getByRole('button', { name: '⚙ Settings' }).click();
await p.locator('.modal').getByRole('button', { name: 'Models', exact: true }).click();
await p.getByText('Advanced: web search').click();
await p.getByPlaceholder('https://your-search.your-name.workers.dev').fill('https://relay.test');
await p.locator('.modal-head .icon').click();
await p.getByRole('button', { name: '+ New story' }).click();
await p.locator('.helper select').first().selectOption('helper-canon');
await ask();
console.log('4 via relay:', await p.locator('.helper-lookups summary').last().innerText(), '| calls:', calls.join(', '));
await p.locator('.helper').screenshot({ path: '/tmp/research-wiki.png' });
console.log('errors:', errs);
await b.close();
