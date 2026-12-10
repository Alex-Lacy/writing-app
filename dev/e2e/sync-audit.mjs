// Device sync faults found in the December audit, against the dev server and the mock relays.
// A: a synced story's model on the other device. B: Undo on one device, then sync again.
// C: "Sync now" through the relay with a long story. D: an edit on the phone during the review is kept.
import { chromium } from 'playwright-core';
const RELAY = 'http://localhost:8787/ntfy';
const PIPE = 'http://localhost:8787/pipe';
const errs = [];

(async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME, args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--no-proxy-server'] });
  async function device(name) {
    const ctx = await b.newContext({ viewport: { width: 1200, height: 850 } });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errs.push(`${name}: ${e.message}`));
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
    return p;
  }
  const add = async (p, text) => {
    await p.locator('.composer textarea').fill(text);
    await p.getByRole('button', { name: 'Add only' }).click();
    await p.waitForTimeout(300);
  };
  const newStory = async (p, text) => {
    await p.getByRole('button', { name: '+ New story' }).click();
    await p.waitForTimeout(400);
    await add(p, text);
  };
  const stories = (p) => p.locator('.chat-item').count();
  const openStory = async (p, i) => { await p.locator('.chat-item').nth(i).click(); await p.waitForTimeout(300); };
  const texts = (p) => p.locator('.msg .markdown, .msg-body').allInnerTexts();
  const findStory = async (p, word) => {
    const n = await stories(p);
    for (let i = 0; i < n; i++) { await openStory(p, i); if ((await texts(p)).join(' ').includes(word)) return i; }
    return -1;
  };
  const picker = (p) => p.locator('.model-picker').evaluate((s) => s.options[s.selectedIndex].textContent);
  const openSync = async (p) => {
    await p.getByRole('button', { name: '⇄ Sync devices' }).click();
    await p.locator('.sync details summary').click();
    await p.locator('.sync details input').first().fill(RELAY);
    await p.locator('.sync details input[aria-label="Data relay"]').fill(PIPE);
  };
  async function sync(host, guest) {
    await openSync(host);
    await host.getByRole('button', { name: 'Show code' }).click();
    const code = (await host.locator('.sync-code .code').innerText({ timeout: 10000 })).trim();
    await openSync(guest);
    await guest.locator('.sync-start input').first().fill(code);
    await guest.getByRole('button', { name: 'Connect' }).click();
    await host.waitForSelector('.sync .modal-body >> text=Connected to', { timeout: 60000 });
    const items = (await host.locator('.sync-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 110));
    const how = await host.locator('.sync .modal-body p').first().innerText();
    await host.getByRole('button', { name: /Sync now|Done/ }).click();
    await host.waitForSelector('.sync .modal-body >> text=/Done|Nothing to change/', { timeout: 60000 });
    await guest.waitForSelector('.sync .modal-body >> text=/Done|Nothing to change/', { timeout: 60000 });
    await host.getByRole('button', { name: 'Close' }).click();
    await guest.getByRole('button', { name: 'Close' }).click();
    return { items, how: how.slice(0, 70) };
  }

  const desk = await device('desk');
  const phone = await device('phone');

  // ---------- A: the model of a synced story ----------
  await newStory(desk, 'Alpha one.');
  console.log('A desk model for Alpha:', await picker(desk));
  console.log('A first sync:', JSON.stringify(await sync(desk, phone)));
  await findStory(phone, 'Alpha');
  console.log('A phone model for Alpha after sync:', await picker(phone));
  // Send on the phone without picking a model.
  await phone.locator('.composer textarea').fill('Go on.');
  await phone.getByRole('button', { name: 'Send' }).click();
  await phone.waitForTimeout(1500);
  console.log('A phone error bar after Send:', await phone.locator('.error-bar').innerText().catch(() => '(none)'));
  // Clean up the test message so B starts from matching devices.
  // (The "Go on." message was added on the phone; sync it across.)
  console.log('A tidy sync:', JSON.stringify((await sync(desk, phone)).items));

  // ---------- B: undo on one device, then sync again ----------
  await findStory(phone, 'Alpha');
  await add(phone, 'Alpha two, written on the phone.');
  console.log('B sync 1 (desk takes the phone\'s new text):', JSON.stringify((await sync(desk, phone)).items));
  await findStory(desk, 'Alpha');
  console.log('B desk Alpha after sync 1:', (await texts(desk)).join(' | '));
  await desk.getByRole('button', { name: '⇄ Sync devices' }).click();
  desk.once('dialog', (d) => d.accept());
  await desk.getByRole('button', { name: 'Undo it' }).click();
  await desk.waitForSelector('text=Undone');
  await desk.getByRole('button', { name: 'Close' }).click();
  await findStory(desk, 'Alpha');
  console.log('B desk Alpha after Undo:', (await texts(desk)).join(' | '));
  console.log('B sync 2 plan:', JSON.stringify((await sync(desk, phone)).items));
  await findStory(phone, 'Alpha');
  console.log('B phone Alpha after sync 2:', (await texts(phone)).join(' | '));

  // ---------- C: Sync now through the relay, small then long ----------
  const vocab = Array.from({ length: 3000 }, (_, i) => { let s = ''; let n = i * 7919 + 13; for (let k = 0; k < 2 + (i % 8); k++) { s += 'etaoinshrdlucmfwypvbgkqjxz'[n % 26]; n = Math.floor(n / 3) + i + k * 31; } return s; });
  const prose = (words) => { const out = []; for (let i = 0; i < words; i++) { const r = Math.random(); out.push(vocab[Math.floor(r * r * r * vocab.length)]); if (i % 14 === 13) out[out.length - 1] += '.'; if (i % 120 === 119) out[out.length - 1] += '\n\n'; } return out.join(' '); };
  async function syncNow(caller, other, label) {
    await caller.getByRole('button', { name: '⇄ Sync devices' }).click();
    await caller.locator('.sync-pair').getByRole('button', { name: 'Sync now' }).first().click();
    const got = await Promise.race([
      caller.waitForSelector('.sync .modal-body >> text=Connected to', { timeout: 90000 }).then(() => 'review'),
      caller.waitForSelector('.sync .error', { timeout: 90000 }).then(() => 'error'),
    ]).catch(() => 'timeout');
    if (got !== 'review') {
      console.log(`C ${label}: ${got}:`, (await caller.locator('.sync .modal-body').innerText()).replace(/\s+/g, ' ').slice(0, 260));
      console.log(`C ${label}: other device says:`, (await other.locator('.sync .modal-body').innerText().catch(() => '(sync window closed)')).replace(/\s+/g, ' ').slice(0, 200));
      return false;
    }
    const items = (await caller.locator('.sync-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 90));
    await caller.getByRole('button', { name: /Sync now|Done/ }).last().click();
    const end = await Promise.race([
      caller.waitForSelector('.sync .modal-body >> text=/Done|Nothing to change/', { timeout: 90000 }).then(() => 'done'),
      caller.waitForSelector('.sync .error', { timeout: 90000 }).then(() => 'error'),
    ]).catch(() => 'timeout');
    console.log(`C ${label}: plan ${JSON.stringify(items)} -> ${end}:`, (await caller.locator('.sync .modal-body').innerText()).replace(/\s+/g, ' ').slice(0, 200));
    return end === 'done';
  }
  const closeSync = async (p) => { await p.locator('.sync .modal-head .icon').click().catch(() => {}); await p.waitForTimeout(300); };

  await newStory(desk, `Small story. ${prose(3000)}`);
  await syncNow(phone, desk, 'small story (3,000 words), phone pulls from desk');
  await closeSync(phone); await closeSync(desk);
  for (const words of [40000, 90000]) {
    await newStory(desk, `Long story ${words}. ${prose(words)}`);
    await desk.waitForTimeout(1000);
    const ok = await syncNow(phone, desk, `long story (${words.toLocaleString()} words), phone pulls from desk`);
    await closeSync(phone); await closeSync(desk);
    console.log(`C phone has the ${words}-word story:`, (await findStory(phone, `Long story ${words}`)) >= 0, '| synced ok:', ok);
  }
  // ---------- D: the phone edits the story while the desk is reviewing ----------
  await findStory(desk, 'Alpha one.');
  await add(desk, 'Delta desk.');
  await findStory(phone, 'Alpha one.');
  await openSync(desk);
  await desk.getByRole('button', { name: 'Show code' }).click();
  const dcode = (await desk.locator('.sync-code .code').innerText({ timeout: 10000 })).trim();
  await openSync(phone);
  await phone.locator('.sync-start input').first().fill(dcode);
  await phone.getByRole('button', { name: 'Connect' }).click();
  await desk.waitForSelector('.sync .modal-body >> text=Connected to', { timeout: 60000 });
  console.log('D plan:', JSON.stringify((await desk.locator('.sync-item').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 90))));
  await phone.evaluate(async () => {
    // The app's own copy of the store module (the URL it was loaded with).
    const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => n.includes('/src/store/store.ts'));
    const st = await import(url);
    const m = st.useStore.getState().messages.at(-1);
    await st.editMessage(m.id, `${m.swipes[m.activeSwipe].content} Edited on the phone during the review.`);
  });
  await desk.getByRole('button', { name: /Sync now/ }).click();
  await desk.waitForSelector('.sync .modal-body >> text=/Done|Nothing/', { timeout: 60000 });
  await phone.waitForSelector('.sync .modal-body >> text=/Done|Nothing/', { timeout: 60000 });
  console.log('D desk says:', (await desk.locator('.sync .modal-body p').first().innerText()).slice(0, 220));
  console.log('D phone says:', (await phone.locator('.sync .modal-body p').first().innerText()).slice(0, 220));
  await desk.getByRole('button', { name: 'Close' }).click();
  await phone.getByRole('button', { name: 'Close' }).click();
  await findStory(phone, 'Alpha one.');
  const pt = (await texts(phone)).join(' | ');
  console.log('D phone kept its edit:', pt.includes('Edited on the phone during the review'), '| desk change not forced over it:', !pt.includes('Delta desk.'));

  console.log('page errors:', errs);
  await b.close();
})().catch((e) => { console.error('SCRIPT ERROR', e); process.exit(1); });
