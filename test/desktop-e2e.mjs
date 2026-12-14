// Launches the Electron shell (Linux build of the same main.js) and runs a check in it.
import { _electron as electron } from '/opt/node-tools/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { SOURCE, PAPER } from './fixtures.mjs';

writeFileSync('/tmp/paper-draft.txt', PAPER);
const app = await electron.launch({ cwd: 'desktop', args: ['.', '/tmp/paper-draft.txt'], executablePath: new URL('../desktop/node_modules/electron/dist/electron', import.meta.url).pathname });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.waitForSelector('#docText');
assert.match(await win.title(), /^Paper/);
// file passed on the command line lands in the editor and runs a check
await win.waitForSelector('#view-report:not(.hidden)', { timeout: 10000 });
assert.equal(await win.inputValue('#docTitle'), 'paper-draft');
await win.click('.tab[data-view=library]');
await win.click('#libPasteBtn');
await win.fill('#lpTitle', SOURCE.title); await win.fill('#lpAuthors', SOURCE.authors); await win.fill('#lpYear', SOURCE.year);
await win.fill('#lpText', SOURCE.text);
await win.click('#libPasteForm button[type=submit]');
await win.waitForTimeout(800); console.log('libCount', await win.textContent('#libCount'), 'lib view', await win.isVisible('#view-library'));
await win.evaluate((t) => globalThis.paperReceive(t, 'paper-draft'), PAPER);
await win.waitForFunction(() => parseInt(document.querySelector('#simScore').textContent) > 20, null, { timeout: 10000 });
console.log('desktop similarity', await win.textContent('#simScore'));
const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label));
console.log('menu', menu.join(', '));
await win.screenshot({ path: 'test/shots/desktop-electron.png' });
assert.deepEqual(errors, []);
await app.close();
console.log('DESKTOP OK');
