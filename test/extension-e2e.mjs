// Loads the unpacked Chrome extension, checks the side-panel page works and the
// "Check selection with Paper" handoff (chrome.storage.local paperPending) runs a check.
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { SOURCE, PAPER } from './fixtures.mjs';

const ext = resolve('extension');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'paper-ext-')), {
  channel: 'chrome', headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 400, height: 860 }, // about the width of Chrome's side panel
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 10000 });
const id = new URL(sw.url()).host;
console.log('extension id', id);
const errors = [];
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(`chrome-extension://${id}/web/index.html`);
await page.waitForSelector('#docText');
// seed the library
await page.click('.tab[data-view=library]');
await page.click('#libPasteBtn');
await page.fill('#lpTitle', SOURCE.title); await page.fill('#lpAuthors', SOURCE.authors); await page.fill('#lpYear', SOURCE.year);
await page.fill('#lpText', SOURCE.text);
await page.click('#libPasteForm button[type=submit]');
await page.waitForFunction(() => document.querySelector('#libCount').textContent === '1');
// simulate the context-menu handoff from the service worker
await sw.evaluate((t) => chrome.storage.local.set({ paperPending: { text: t, title: 'From a web page', at: Date.now() } }), PAPER);
await page.waitForSelector('#view-report:not(.hidden)', { timeout: 10000 });
const score = parseInt(await page.textContent('#simScore'));
console.log('extension handoff similarity', score);
assert.ok(score > 20, 'score ' + score);
assert.equal(await page.inputValue('#docTitle'), 'From a web page');
const left = await sw.evaluate(() => chrome.storage.local.get('paperPending'));
assert.ok(!left.paperPending, 'pending text cleared');
const menus = await sw.evaluate(() => new Promise((r) => chrome.contextMenus.update('paper-check', {}, () => r(!chrome.runtime.lastError))));
assert.ok(menus, 'context menu registered');
await page.screenshot({ path: 'test/shots/extension-panel.png' });
assert.deepEqual(errors, [], errors.join('\n'));
await ctx.close();
console.log('EXTENSION OK');
