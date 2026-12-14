// End-to-end test of the built web core loaded from file:// (same as Electron, extension and Android).
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { SOURCE, PAPER } from './fixtures.mjs';
import { readFileSync } from 'node:fs';

const root = process.argv[2] || 'dist/web';
const url = root.startsWith('http') ? root : pathToFileURL(root + '/index.html').href;
const browser = await chromium.launch({ channel: 'chrome', args: ['--allow-file-access-from-files'] });
const shot = (p, n) => p.screenshot({ path: 'test/shots/' + n + '.png' });
const errors = [];
for (const vp of [{ name: 'desktop', width: 1400, height: 900 }, { name: 'phone', width: 412, height: 860 }]) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(url);
  // library
  await page.click('.tab[data-view=library]');
  await page.click('#libPasteBtn');
  await page.fill('#lpTitle', SOURCE.title); await page.fill('#lpAuthors', SOURCE.authors); await page.fill('#lpYear', SOURCE.year); await page.fill('#lpDoi', SOURCE.doi);
  await page.fill('#lpText', SOURCE.text);
  await page.click('#libPasteForm button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#libCount').textContent === '1', null, { timeout: 5000 }).catch(() => {});
  assert.equal(await page.textContent('#libCount'), '1', 'library add; errors: ' + errors.join('; '));
  // persistence across reload
  await page.reload();
  await page.waitForTimeout(400);
  assert.equal(await page.textContent('#libCount'), '1', 'library persisted');
  await page.click('.tab[data-view=check]');
  await page.fill('#docTitle', 'Carbapenem resistance in ICU isolates');
  await page.fill('#docText', PAPER);
  if (vp.name === 'desktop') await shot(page, vp.name + '-1-submit');
  await page.click('#runBtn');
  await page.waitForSelector('#view-report:not(.hidden)');
  const score = parseInt(await page.textContent('#simScore'));
  console.log(vp.name, 'similarity', score);
  assert.ok(score > 20 && score < 70, 'score ' + score);
  assert.equal(await page.locator('.src').count(), 1);
  const excl = await page.locator('#docView mark.excluded').count();
  assert.ok(excl >= 2, 'quote + references excluded: ' + excl);
  await shot(page, vp.name + '-2-report');
  await page.click('.src');
  assert.equal(await page.locator('#matchDetail .match').count(), 2);
  await shot(page, vp.name + '-3-matches');
  // Quote and cite the first match
  await page.click('#matchDetail .match >> nth=0 >> button[data-fix=quote]');
  const score2 = parseInt(await page.textContent('#simScore'));
  console.log(vp.name, 'after quote+cite', score2);
  assert.ok(score2 < score);
  const txt = await page.evaluate(() => document.querySelector('#docView').textContent);
  assert.ok(txt.includes('considerably" (Lopez et al., 2021).'), 'citation inserted');
  // Rewrite the remaining match in own words
  assert.equal(await page.locator('#matchDetail .match').count(), 1, 'source stays selected after a fix');
  await page.click('#matchDetail .match >> nth=0 >> button[data-fix=rewrite]');
  await page.fill('#rwText', 'Across Europe, monitoring data show that carbapenem-resistant K. pneumoniae has become steadily more common over ten years, most of all in the south and east');
  assert.match(await page.textContent('#rwOverlap'), /^\d+% /);
  if (vp.name === 'desktop') await shot(page, vp.name + '-4-rewrite');
  await page.click('#rwOk');
  await page.waitForFunction(() => document.querySelector('#simScore').textContent === '0%', null, { timeout: 3000 }).catch(() => {});
  const score3 = parseInt(await page.textContent('#simScore'));
  console.log(vp.name, 'after rewrite', score3);
  assert.equal(score3, 0);
  const t3 = await page.evaluate(() => document.querySelector('#docView').textContent);
  assert.ok(t3.includes('south and east (Lopez et al., 2021).'), 'rewrite keeps citation');
  // AI tab
  await page.click('.side-tabs button[data-panel=ai]');
  const ai = await page.textContent('#aiScore');
  console.log(vp.name, 'ai signal', ai);
  assert.ok(await page.locator('#aiFlags li').count() >= 1);
  await shot(page, vp.name + '-5-ai');
  // Edits
  await page.click('.side-tabs button[data-panel=edits]');
  const nSug = await page.locator('.sug').count();
  assert.ok(nSug >= 5, 'suggestions ' + nSug);
  await shot(page, vp.name + '-6-edits');
  await page.click('#acceptSafe');
  const t4 = await page.evaluate(() => document.querySelector('#docView').textContent);
  assert.ok(!t4.includes('the the') && !t4.includes('in order to') && t4.includes('8 mg/L') && t4.includes('(Lopez et al., 2021)'), 'safe edits applied, protected text intact');
  await page.click('#undoBtn');
  const t5 = await page.evaluate(() => document.querySelector('#docView').textContent);
  assert.ok(t5.includes('in order to'), 'undo works');
  await page.click('.tab[data-view=about]');
  if (vp.name === 'desktop') await shot(page, vp.name + '-7-about');
  await page.close();
}
// Reference check, sources-checked list, live editing and DOCX/PDF export
{
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const work = { id: 'https://openalex.org/W42', title: SOURCE.title, publication_year: 2021, doi: 'https://doi.org/' + SOURCE.doi, authorships: SOURCE.authors.split(', ').map((n) => ({ author: { display_name: n } })), abstract_inverted_index: { Antibiotic: [0], resistance: [1] }, ids: { pmcid: 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC4242' }, open_access: { is_oa: true } };
  let asked = [];
  await page.route('https://api.openalex.org/**', (r) => { asked.push(r.request().url()); r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ results: [work] }) }); });
  await page.route('https://www.ebi.ac.uk/**', (r) => r.fulfill({ status: 200, contentType: 'application/xml', headers: { 'access-control-allow-origin': '*' }, body: `<article><body><sec><title>Background</title><p>${SOURCE.text}</p><p>${'Further discussion of hospital surveillance methods and results. '.repeat(30)}</p></sec></body></article>` }));
  await page.goto(url);
  await page.fill('#docTitle', 'Carbapenem resistance in ICU isolates');
  await page.fill('#docText', PAPER);
  await page.waitForFunction(() => /1 reference found/.test(document.querySelector('#refHint').textContent), null, { timeout: 3000 });
  await page.check('#optRefs');
  await page.click('#runBtn');
  await page.waitForSelector('#view-report:not(.hidden)');
  assert.ok(asked.some((u) => u.includes('search=Global%20burden')), 'looked up the cited title: ' + asked.join(' '));
  const score = parseInt(await page.textContent('#simScore'));
  console.log('cited-reference similarity', score);
  assert.ok(score > 20, 'matches the cited work');
  assert.match(await page.textContent('.src .k'), /Cited in your paper/);
  assert.match(await page.textContent('#onlineStatus'), /1 reference found, 1 matched in OpenAlex, 1 with open full text/);
  // sources checked list
  await page.click('#checkedBox summary');
  assert.equal(await page.textContent('#checkedCount'), '1');
  assert.match(await page.textContent('#checkedList'), /Cited in your paper \(1\)[\s\S]*ref 1 · full text \(Europe PMC\)/);
  await shot(page, 'desktop-8-sources-checked');
  const [csv] = await Promise.all([page.waitForEvent('download'), page.click('#checkedExport')]);
  const csvText = readFileSync(await csv.path(), 'utf8');
  assert.ok(csvText.startsWith('"group","reference_no","title"') && csvText.includes('"Cited in your paper","1","Global burden'), 'csv');
  await page.uncheck('#checkedList input[type=checkbox]');
  assert.equal(await page.textContent('#simScore'), '0%', 'unticked source leaves the score');
  await page.check('#checkedList input[type=checkbox]');
  assert.equal(parseInt(await page.textContent('#simScore')), score, 'ticked again');
  // live editing
  await page.click('.layer-switch button[data-layer=write]');
  assert.ok(await page.isVisible('#docEdit') && !(await page.isVisible('#docView')));
  const ed = page.locator('#docEdit');
  const orig = await ed.inputValue();
  const cut = orig.replace(/Bacteria evolve mechanisms[^.]*considerably\. /, 'We wrote this opening sentence ourselves. ');
  await ed.fill(cut);
  await page.waitForFunction((s) => parseInt(document.querySelector('#simScore').textContent) < s, score, { timeout: 3000 });
  const live = await page.textContent('#liveScore');
  console.log('live badge:', live);
  assert.match(live, /▼ \d+ points? since the check/);
  await shot(page, 'desktop-9-edit-live');
  // undo returns to the checked text
  await page.click('.side-tabs button[data-panel=edits]');
  await page.click('#undoBtn');
  assert.equal(await ed.inputValue(), orig, 'undo restores the text in the editor');
  assert.match(await page.textContent('#liveScore'), /no change since the check/);
  await ed.fill(cut);
  await page.waitForTimeout(500);
  // exports
  for (const kind of ['docx', 'pdf']) {
    await page.click('#paperMenuBtn');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`#paperMenu [data-export=${kind}]`)]);
    const buf = readFileSync(await dl.path());
    console.log(kind, dl.suggestedFilename(), buf.length, 'bytes');
    assert.equal(dl.suggestedFilename(), `Carbapenem resistance in ICU isolates (edited).${kind}`);
    assert.ok(kind === 'docx' ? buf[0] === 0x50 && buf[1] === 0x4b : buf.slice(0, 5).toString() === '%PDF-');
    await dl.saveAs(`test/shots/e2e-export.${kind}`);
  }
  await page.close();
}
// PDF and DOCX import
{
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  for (const f of ['test/sample.pdf', 'test/sample.docx']) {
    await page.setInputFiles('#fileInput', f);
    await page.waitForFunction(() => document.querySelector('#docText').value.length > 50, null, { timeout: 15000 });
    const v = await page.inputValue('#docText');
    console.log(f, '->', v.slice(0, 70).replace(/\n/g, ' '));
    assert.ok(/resistance/i.test(v));
    await page.fill('#docText', '');
  }
}
await browser.close();
assert.deepEqual(errors, [], 'no page errors: ' + errors.join('; '));
console.log('E2E OK');
