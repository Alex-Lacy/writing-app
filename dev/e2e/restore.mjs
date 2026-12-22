// Restoring a backup asks first and says what goes back, can be undone, and never leaves messages
// out of what the AI reads; and a Codex entry changed while its editor was open says so before saving over it.
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await b.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const shot = async (name) => process.env.SHOTS && p.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
const errs = [];
p.on('pageerror', (e) => errs.push(e.message));
p.on('dialog', (d) => d.accept());
const check = (name, ok, got = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : got); if (!ok) process.exitCode = 1; };
const store = (f, a) => p.evaluate(`(async () => { const s = await import('/src/store/store.ts'); const c = await import('/src/store/codexStore.ts'); return (${f})(s, c, ${JSON.stringify(a ?? null)}); })()`);
await p.goto('http://127.0.0.1:5173');
await p.waitForSelector('.modal');
await p.locator('.modal-head .icon').first().click();
await store(async (s) => { await s.newChat(); await s.insertMessage('user', 'One.'); await s.insertMessage('assistant', 'Two.'); });

const data = async () => {
  await store((s) => s.ui.openSettings(true, 'data'));
  await p.getByRole('button', { name: 'Export backup' }).waitFor();
};
await data();
const [file] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Export backup' }).click()]);
const backup = await readFile(await file.path());
await store(async (s) => { await s.editMessage(s.useStore.getState().messages[1].id, 'Two, reworked.'); await s.insertMessage('user', 'Three, written since.'); });
const texts = () => store((s) => s.useStore.getState().messages.map((m) => m.swipes[m.activeSwipe].content));

const pick = () => p.locator('.modal input[type=file]').first().setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: backup });
await pick();
const ask = p.getByRole('alertdialog', { name: 'Restore this backup?' });
await ask.waitFor();
const said = await ask.innerText();
check('says what the backup would take back', /1 message written since will go/.test(said) && /1 changed since/.test(said), said);
check('nothing has changed yet', (await texts()).length === 3);
await shot('restore-ask');
await ask.getByRole('button', { name: 'Restore' }).click();
await p.getByRole('button', { name: 'Undo it' }).waitFor();
check('the story is as it was in the backup', JSON.stringify(await texts()) === '["One.","Two."]', await texts());
await shot('restore-undo');
await p.getByRole('button', { name: 'Undo it' }).click();
await p.waitForSelector('text=Undone: what the import changed');
check('Undo brings the newer text back', JSON.stringify(await texts()) === '["One.","Two, reworked.","Three, written since."]', await texts());
await p.locator('.modal-head .icon').first().click();

// The Codex: a card changes the entry while it's open in the editor.
await store((s) => s.ui.openPanel('codex'));
await store(async (s, c) => {
  const chat = s.currentChat(s.useStore.getState());
  const book = await c.ownBook(chat);
  await c.upsertEntry(book.id, c.newEntry({ name: 'Mara', keys: ['mara'], text: 'A detective.' }));
});
await p.locator('.panel').getByText('Mara', { exact: true }).first().click();
const box = p.locator('.panel textarea', { hasText: 'A detective.' });
await box.fill('A detective with grey eyes.');
await store(async (s, c) => {
  const book = s.useStore.getState().codex.find((x) => x.entries.some((e) => e.name === 'Mara'));
  await c.upsertEntry(book.id, { ...book.entries[0], text: 'A retired detective.' });
});
const clash = p.locator('.cx-clash');
await clash.waitFor();
check('an entry changed underneath an edit says so', (await clash.innerText()).includes('A retired detective.'));
await shot('codex-clash');
await clash.getByRole('button', { name: 'Use that instead of my edit' }).click();
check('and the newer text can be taken', (await clash.count()) === 0 && (await p.locator('.panel textarea', { hasText: 'A retired detective.' }).count()) === 1);
check('no page errors', !errs.length, errs);
await b.close();
