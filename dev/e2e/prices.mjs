// Paying per token: the jobs that read a whole story or file say about what they'll cost before they
// start, and short messages are proofread together with the reply after them. On a flat plan no
// prices show. Answers for api.featherless.ai are faked in the browser, so no mock server or key is needed.
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const shot = async (name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
const check = (name, ok, got = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : got); if (!ok) process.exitCode = 1; };
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
let asked = 0;
await p.route('https://api.featherless.ai/**', async (r) => {
  if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
  if (!r.request().url().includes('/chat/completions')) return r.fulfill({ json: { data: [] }, headers });
  asked++;
  const lines = [{ choices: [{ delta: { content: '{"issues":[]}' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
  return r.fulfill({ headers: { ...headers, 'content-type': 'text/event-stream' }, body: lines.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n' });
});
await p.goto('http://127.0.0.1:5173');
await p.waitForSelector('.modal');
await p.locator('.modal-head .icon').first().click();
const setBilling = (billing) => p.evaluate(async (billing) => {
  const { useStore, upsertProvider } = await import('/src/store/store.ts');
  await upsertProvider({ ...useStore.getState().providers[0], apiKey: 'k', billing });
}, billing);
await p.evaluate(async () => {
  const { useStore, upsertModel, newChat, insertMessage } = await import('/src/store/store.ts');
  await upsertModel({ key: 'glm', providerId: useStore.getState().providers[0].id, modelId: 'zai-org/GLM-5.3' });
  await newChat();
  for (let i = 0; i < 8; i++) {
    await insertMessage('user', 'Mara walks to the docks and looks for the captain.');
    await insertMessage('assistant', Array.from({ length: 150 }, (_, k) => `The rain came down on pier ${k} again.`).join(' '));
  }
});

await p.evaluate(async () => (await import('/src/store/store.ts')).ui.openPanel('codex'));
const exportProof = async () => {
  await p.locator('.panel-head button:has-text("Export")').click();
  await p.locator('.story-proof summary').first().click();
  return p.locator('.story-proof button.primary').innerText();
};
await setBilling('flat');
check('flat plan: no price on Proofread', !(await exportProof()).includes('$'));
await p.locator('.modal-head .icon').first().click();

await setBilling('payg');
const label = await exportProof();
check('pay per token: the price is on the Proofread button', /Proofread the whole story · about \$0\.\d\d/.test(label), label);
await shot('proofread-price');
await p.getByRole('button', { name: /Proofread the whole story/ }).click();
await p.waitForFunction(() => /all messages checked/.test(document.querySelector('.story-proof summary').innerText), null, { timeout: 30000 });
check('sixteen messages took eight requests', asked === 8, asked);
check('checking again shows its price too', /again · about \$/.test(await p.getByRole('button', { name: /Check everything again/ }).innerText()));
await p.locator('.modal-head .icon').first().click();

// A file for the Codex: the price first, then a tap to start.
const words = (n) => Array.from({ length: n }, (_, i) => `Rell met the captain at pier ${i}.`).join('\n\n');
await p.getByRole('button', { name: 'Import lorebook…' }).click();
asked = 0;
await p.locator('.lore-import input[type=file]').nth(1).setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from(words(3000)) });
const go = p.getByRole('button', { name: /Find entries in it/ });
await go.waitFor();
check('a file shows its price before anything is sent', /about \$0\.\d\d/.test(await go.innerText()) && asked === 0, await go.innerText());
await shot('extract-price');
await p.getByRole('button', { name: 'Cancel' }).click();
await p.locator('.lore-choose textarea').fill(words(400));
check('pasted text has the price on Extract', / · (under a cent|about \$)/.test(await p.getByRole('button', { name: /^Extract/ }).innerText()));
await p.locator('.modal-head .icon').first().click();

await p.evaluate(async () => (await import('/src/store/store.ts')).ui.openImport(true));
await p.locator('.import-modal input[type=file]').setInputFiles({ name: 'long.txt', mimeType: 'text/plain', buffer: Buffer.from(words(20000)) });
const imp = p.locator('.import-modal button.primary');
await imp.waitFor();
check('importing a story shows what catching up costs', /about \$\d/.test(await imp.innerText()), await imp.innerText());
await shot('import-price');
await p.locator('.modal-head .icon').first().click();

await p.evaluate(async () => (await import('/src/store/store.ts')).ui.openRetcon({}));
await p.locator('.retcon-modal textarea').fill('Mara arrived by train.');
await p.locator('.retcon-opts select').first().selectOption('0');
const rc = await p.locator('.retcon-modal button.primary').innerText();
check('Retcon shows its price', / · (under a cent|about \$)/.test(rc), rc);
check('no page errors', !errs.length, errs);
await b.close();
