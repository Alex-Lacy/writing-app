// Codex folders: imported categories become folders, add / drag / rename / delete folders, and a
// Helper move and a filed new entry come back as cards.
import { chromium } from 'playwright-core';
import { writeFileSync } from 'node:fs';
const file = '/tmp/Folders.lorebook';
writeFileSync(file, JSON.stringify({
  lorebookVersion: 5,
  entries: [
    { displayName: 'Rell', keys: ['Rell'], text: 'A smuggler.', category: 'c1' },
    { displayName: 'Mara', keys: ['Mara'], text: 'The detective.', category: 'c1' },
    { displayName: 'Old docks', keys: ['docks'], text: 'Rotting piers.', category: 'c2' },
  ],
  categories: [{ id: 'c1', name: 'Characters', enabled: true }, { id: 'c2', name: 'Places', enabled: true }],
}));
const b = await chromium.launch({ executablePath: process.env.CHROME });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
p.on('dialog', (d) => d.accept(d.message().startsWith('New folder') ? 'Items' : d.message().startsWith('Folder name') ? 'World/Places' : undefined));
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
await p.locator('.panel-tabs button:has-text("Codex")').click();
await p.locator('.lore-import input[type=file]').nth(0).setInputFiles(file);
await p.waitForSelector('.lore-entry');
await p.locator('.lore-entry input').nth(2).check();
await p.getByRole('button', { name: /Import 3 entries/ }).click();
await p.waitForSelector('text=Imported: 3 added');
await p.locator('.lore-modal .modal-head .icon').click();
const heads = async () => (await p.locator('.cx-folder-head .cx-fold b').allInnerTexts()).join(', ');
console.log('folders after import:', await heads());
// New empty folder, then drag Mara into it.
await p.getByRole('button', { name: '+ New folder' }).click();
await p.waitForSelector('.cx-folder-head:has-text("Items")');
await p.locator('.cx-entry:has-text("Mara")').dragTo(p.locator('.cx-folder-head:has-text("Items")'));
await p.waitForFunction(() => [...document.querySelectorAll('.cx-folder')].some((f) => f.querySelector('.cx-fold b')?.textContent === 'Items' && f.textContent.includes('Mara')));
console.log('dragged Mara into Items');
// Pick a folder in the entry editor: Mara back to Characters.
await p.locator('.cx-entry:has-text("Mara")').click();
await p.locator('.cx-entry-edit select[title=Folder]').selectOption('Characters');
await p.locator('.cx-entry-edit button:has-text("Save")').click();
// Close a folder; rename Places to World/Places.
await p.locator('.cx-folder-head:has-text("Items") .cx-fold').click();
await p.locator('.cx-folder-head:has-text("Places") .cx-more').click();
await p.screenshot({ path: '/tmp/folders-tools.png' });
await p.locator('.cx-folder-tools button:has-text("Rename")').click();
await p.waitForSelector('.cx-folder-head:has-text("World")');
console.log('folders after rename:', await heads());
await p.screenshot({ path: '/tmp/folders-panel.png' });
// Delete World/Places: Old docks moves up into World.
await p.locator('.cx-folder-head:has-text("Places") .cx-more').click();
await p.locator('.cx-folder-tools button:has-text("Delete folder")').click();
await p.waitForFunction(() => ![...document.querySelectorAll('.cx-fold b')].some((x) => x.textContent === 'Places'));
console.log('folders after delete:', await heads());
const st = () => p.evaluate(async () => { const s = await import('/src/store/store.ts'); const c = s.currentChat(s.useStore.getState()); const bk = s.useStore.getState().codex.find((x) => x.id === c.codexId); return JSON.stringify({ folders: bk.folders, entries: bk.entries.map((e) => [e.name, e.folder ?? '']) }); });
console.log('book:', await st());
// Helper: a move and a filed entry.
await p.locator('.panel-tabs button:has-text("Helper")').click();
await p.locator('.helper-input textarea').fill('FOLDERS please sort these');
await p.keyboard.press('Enter');
await p.waitForSelector('.helper .sg-card', { timeout: 20000 });
console.log('helper says:', (await p.locator('.helper .helper-msg.assistant').last().innerText()).split('\n')[0]);
console.log('cards:', await p.locator('.helper .sg-card .sg-head b').allInnerTexts());
await p.locator('.helper .sg-card').first().screenshot({ path: '/tmp/folders-card.png' });
for (const _c of await p.locator('.helper .sg-card button:has-text("Accept")').all()) await p.locator('.helper .sg-card button:has-text("Accept")').first().click();
await p.waitForTimeout(300);
console.log('after accept:', await st());
await p.locator('.helper .sg-card').first().locator('button:has-text("Undo")').click();
await p.waitForTimeout(300);
console.log('after undo move:', await st());
console.log('errors:', errs);
await b.close();
