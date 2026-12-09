// A Helper that runs out of room while thinking: its thinking is kept and shown, the reply says
// why there's no answer, and "Answer from its thinking" asks again with thinking off and the notes.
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
await p.getByRole('button', { name: '+ New story' }).dispatchEvent('click');
// New story opens its own Helper a moment later; make the model think-optional and switch to the
// Codex editor until both stick.
await p.waitForFunction(async () => {
  const st = await import('/src/store/store.ts');
  const s = st.useStore.getState();
  for (const m of s.models) if (m.thinking !== 'optional') await st.upsertModel({ ...m, thinking: 'optional' });
  if (document.querySelector('.helper-top select')?.value !== 'helper-codex') st.ui.openHelper('helper-codex');
  return s.models.length > 0 && s.models.every((m) => m.thinking === 'optional') && document.querySelector('.helper-top select')?.value === 'helper-codex' && document.querySelector('.helper-think')?.value === 'on';
}, null, { polling: 500, timeout: 15000 });
await p.waitForTimeout(1500);
const sent = [];
p.on('request', (r) => { if (r.url().includes('/chat/completions')) sent.push(JSON.parse(r.postData() || '{}').max_tokens); });
await p.locator('.helper-input textarea').fill('THINKOUT which characters need entries?');
await p.keyboard.press('Enter');
await p.waitForSelector('.helper-cut', { timeout: 15000 });
const last = p.locator('.helper-msg.assistant').last();
console.log('thinking kept:', await last.locator('.reasoning summary').innerText(), '| has text:', /Step 39/.test(await last.locator('.reasoning-body').textContent()));
console.log('note:', await last.locator('.helper-cut p').innerText());
await p.screenshot({ path: process.env.SHOT || '/tmp/thinkout.png' });
await last.getByText('Answer from its thinking').click();
await p.waitForSelector('text=Answer from notes', { timeout: 15000 });
const again = p.locator('.helper-msg.assistant').last();
console.log('answer:', await again.locator('.markdown').innerText(), '| thinking still there:', await again.locator('.reasoning').count());
console.log('max_tokens sent:', sent);
// Stopped while thinking: the thinking so far is kept too.
await p.locator('.helper-input textarea').fill('OVERTHINK and stop');
await p.keyboard.press('Enter');
await p.waitForSelector('.helper-msg.assistant .reasoning[open]');
await p.waitForTimeout(1500);
await p.locator('.helper-input button', { hasText: 'Stop' }).click();
await p.waitForTimeout(800);
const stopped = p.locator('.helper-msg.assistant').last();
console.log('after stop:', await stopped.locator('.reasoning summary').innerText(), '|', await stopped.locator('.helper-cut p').innerText());
console.log('errors:', errs);
await b.close();
