// Featherless billing: Test connection follows the account's plan, prices and costs show when paying
// per token, and running out of credits is explained.
// Answers for api.featherless.ai are faked in the browser, so no mock server or key is needed.
import { chromium } from 'playwright-core';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
const SHOTS = process.env.SHOTS;
const shot = async (name) => SHOTS && p.screenshot({ path: `${SHOTS}/${name}.png` });
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
let plan = { id: 'feather_pro_plus', name: 'Feather Chat', max_context_length: 32768, concurrency: 4, credits: null };
const payg = (credits) => ({ id: 'feather_request_pricing', name: 'Pay-As-You-Go', max_context_length: null, concurrency: 100, credits });
let broke = false;
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
const sent = [];
await p.route('https://api.featherless.ai/**', async (r) => {
  const url = r.request().url();
  if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
  if (url.endsWith('/plan')) return r.fulfill({ json: plan, headers });
  if (url.includes('/chat/completions')) {
    // Out of credits, refused without CORS headers: the browser only sees a network error.
    if (broke) return r.fulfill({ status: 403, json: { error: { message: 'Blocked' } } });
    const j = JSON.parse(r.request().postData());
    sent.push({ model: j.model, max: j.max_tokens });
    const usage = { prompt_tokens: 9000, completion_tokens: 400, cached_tokens: 6000, ...(plan.credits ? { cost: 0.0081 } : {}) };
    const lines = [{ choices: [{ delta: { content: 'Rain hammered the pier as Mara stepped ashore.' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, { choices: [], usage }];
    return r.fulfill({ headers: { ...headers, 'content-type': 'text/event-stream' }, body: lines.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n' });
  }
  if (/\/models\/./.test(url)) return r.fulfill({ json: { pricing: { input: 1.5, output: 4.5 } }, headers });
  return r.fulfill({ json: { data: [{ id: 'zai-org/GLM-5.3', context_length: 262144, pricing: { input: 1.4, output: 4.4 } }] }, headers });
});
const check = (name, ok, got = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : got); if (!ok) process.exitCode = 1; };

await p.goto('http://127.0.0.1:5173');
await p.waitForSelector('.modal');
const card = p.locator('.card').first();
const billing = card.getByLabel('Billing');
await card.locator('input[type=password]').fill('test-key');
check('starts on the flat plan', (await billing.inputValue()) === 'flat');
await card.getByText('Test connection').click();
await p.waitForSelector('text=Your account is on Feather Chat');
check('flat account stays flat', (await billing.inputValue()) === 'flat');
await card.getByText('Pick models').click();
const glm = p.locator('.rec-group .remote-row', { hasText: 'zai-org/GLM-5.3' }).first();
check('flat: load shown, no prices', /Heavy/.test(await glm.innerText()) && !/\$/.test(await glm.innerText()));
await glm.getByRole('button').click();

plan = payg('50.00');
await p.getByRole('button', { name: 'Providers', exact: true }).click();
await card.getByText('Test connection').click();
await p.waitForSelector('text=Billing was switched to match');
check('switched to pay-per-token', (await billing.inputValue()) === 'payg');
check('credit shown', /\$50\.00 of credit/.test(await card.innerText()));
check('context not raised by itself', (await card.getByLabel('Context size').inputValue()) === '32768');
await card.getByLabel('Context size').selectOption('131072');
await p.waitForSelector('text=sending a full 128K');
await shot('billing-settings');
await p.getByRole('button', { name: 'Models', exact: true }).click();
check('prices shown in the list', /\$1\.40 in \/ \$4\.40 out/.test(await glm.innerText()), await glm.innerText());
check('live price on your model', /\$1\.50 in/.test(await p.locator('.model-row').first().innerText()));
await shot('billing-models');
await p.locator('.modal-head .icon').click();

const box = p.locator('.composer textarea').first();
await box.fill('Begin the story.');
await p.keyboard.press('Enter');
await p.waitForSelector('.msg-cost');
check('reply shows its cost', (await p.locator('.msg-cost').innerText()) === '$0.0081', await p.locator('.msg-cost').innerText());
check('reply length within what Featherless accepts', sent[0].max === 32768, JSON.stringify(sent));
check('price in the model picker', /\$1\.50 in/.test(await p.locator('.model-picker').innerText()));
await shot('billing-reply');
await p.locator('.meter').click();
await p.waitForSelector('text=Sending this costs about');
await shot('billing-context');
await p.locator('.modal-head .icon').click();

broke = true;
plan = payg('0.00');
await box.fill('Go on.');
await p.keyboard.press('Enter');
await p.waitForSelector('text=out of Featherless credits');
await shot('billing-empty');
check('out of credits explained', true);
check('no page errors', !errs.length, errs.join('; '));
await b.close();
