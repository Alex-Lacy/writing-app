// The "new version available" banner: build, open, rebuild (vite preview serves the new files),
// then come back to the app. Needs `npx vite preview --port 4173 --host localhost` on a build.
import { chromium } from 'playwright-core';
import { execSync } from 'node:child_process';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const p = await (await b.newContext()).newPage();
await p.goto('http://localhost:4173/');
await p.waitForSelector('.app, .modal');
await p.evaluate(() => navigator.serviceWorker.ready);
const before = await (await fetch('http://localhost:4173/version.json')).json();
console.log('no banner on the current version:', (await p.$('.update-banner')) === null);
await p.evaluate(() => localStorage.setItem('draft:test', 'unsent words'));
await new Promise((r) => setTimeout(r, 1100));
execSync('npm run build', { stdio: 'ignore' });
const after = await (await fetch('http://localhost:4173/version.json')).json();
// As if the app was brought back to the front an hour later.
await p.evaluate(() => { Date.now = ((n) => () => n() + 3600_000)(Date.now); dispatchEvent(new Event('focus')); });
await p.waitForSelector('.update-banner', { timeout: 5000 });
console.log('banner shown:', await p.textContent('.update-go'));
await Promise.all([p.waitForEvent('load'), p.click('.update-go')]);
await p.waitForSelector('.app, .modal');
const now = await p.evaluate(async () => (await fetch('./version.json', { cache: 'no-store' })).json());
console.log('versions', before.build, '->', after.build);
console.log('draft kept:', await p.evaluate(() => localStorage.getItem('draft:test')));
await p.waitForTimeout(1500);
// The reloaded app checks again on start; no banner means it's running the new version.
console.log('running the new version:', (await p.$('.update-banner')) === null && now.build === after.build);
await b.close();
