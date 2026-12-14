// Paper UI. One codebase for web, Windows (Electron), Chrome extension and Android (WebView).
import { SimilarityIndex, inTextCitation, referenceEntry, DEFAULTS } from './engine/similarity.js';
import { analyzeAISignal } from './engine/aisignal.js';
import { suggestEdits, CATEGORIES } from './engine/editor.js';
import { tokenize, readability, sentences } from './engine/text.js';
import { onlineCandidates, fileToText } from './engine/sources.js';
import { parseReferences, fetchReferences } from './engine/references.js';
import { makeDocx, makePdf, pdfSafe, toBlocks } from './export.js';
import * as store from './store.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const COLORS = Array.from({ length: 10 }, (_, i) => `var(--s${i + 1})`);
const colorOf = (rank) => COLORS[(rank - 1) % COLORS.length];
const KIND_LABEL = { library: 'My library', publication: 'Publication (OpenAlex)', internet: 'Internet', submission: 'Earlier submission', cited: 'Cited in your paper' };

const state = {
  docId: null,
  title: '',
  text: '',
  history: [],
  library: [],
  online: [], // candidate docs fetched for this check (session only)
  onlineInfo: null,
  excludedSources: new Set(),
  sim: null,
  ai: null,
  sugs: [],
  rejected: new Set(),
  editFilter: new Set(Object.values(CATEGORIES)),
  layer: 'similarity',
  activeSource: null,
  focusMatch: null,
  cited: [], // works from the paper's own reference list (session only)
  refInfo: null,
  baseScore: null, // similarity index at the time of the check, for the live delta
  editSnapshot: false,
};

// ---------------------------------------------------------------- platform bridges
const android = globalThis.PaperAndroid; // injected by the Android app
function saveTextFile(name, text) {
  if (android?.saveText) return android.saveText(name, text);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const MIME = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv' };
function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
/** Save binary output (Uint8Array) on every platform. */
function saveBytes(name, bytes) {
  const ext = name.split('.').pop();
  if (android?.saveBase64) return android.saveBase64(name, MIME[ext] || 'application/octet-stream', toBase64(bytes));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: MIME[ext] || 'application/octet-stream' }));
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
function printReport() {
  if (android?.print) return android.print(state.title || 'Paper report');
  window.print();
}
async function copy(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement('textarea');
    t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
  toast('Copied');
}

// ---------------------------------------------------------------- ui helpers
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function busy(on, text = 'Checking…') {
  $('#busyText').textContent = text;
  $('#busy').classList.toggle('hidden', !on);
}
function show(view) {
  for (const v of ['submit', 'report', 'library', 'about']) $(`#view-${v}`).classList.toggle('hidden', v !== view);
  const tab = view === 'report' || view === 'submit' ? 'check' : view;
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === tab));
  $('#exportBtn').disabled = view !== 'report';
  $('#paperMenu').classList.toggle('disabled', !state.sim);
  if (!state.sim) $('#paperMenu').open = false;
}

// ---------------------------------------------------------------- library
async function loadLibrary() {
  state.library = await store.get('library', []);
  renderLibrary();
}
async function saveLibrary() {
  await store.set('library', state.library);
  renderLibrary();
}
function renderLibrary() {
  $('#libCount').textContent = state.library.length;
  $('#libHint').textContent = state.library.length ? `${state.library.length} document${state.library.length > 1 ? 's' : ''}` : 'Library is empty. Add your earlier papers and key sources in the Library tab.';
  const ul = $('#libList');
  if (!state.library.length) { ul.innerHTML = '<li class="empty">No documents yet.</li>'; return; }
  ul.innerHTML = state.library
    .map((d) => `<li><div><strong>${esc(d.title)}</strong><div class="m">${esc((d.meta?.authors || []).join(', ') || 'No authors')} · ${esc(d.meta?.year || 'n.d.')} · ${tokenize(d.text).length.toLocaleString()} words${d.kind === 'submission' ? ' · earlier submission' : ''}</div></div><button class="btn small ghost" data-del="${esc(d.id)}">Remove</button></li>`)
    .join('');
}
function newId() { return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }

async function addLibraryFiles(files) {
  busy(true, 'Reading files…');
  try {
    for (const f of files) {
      const text = await fileToText(f);
      if (tokenize(text).length < 20) { toast(`${f.name}: no readable text`); continue; }
      state.library.push({ id: newId(), title: f.name.replace(/\.[^.]+$/, ''), text, meta: {}, kind: 'library', added: Date.now() });
    }
    await saveLibrary();
    toast('Added to library');
  } catch (e) { toast(`Could not read file: ${e.message}`); }
  finally { busy(false); }
}

// ---------------------------------------------------------------- analysis
/** Every document this check compares against, whether or not it is currently excluded. */
function candidateDocs() {
  const out = [];
  const seen = new Set();
  const take = (d) => { if (!seen.has(d.id)) { seen.add(d.id); out.push(d); } };
  state.cited.forEach(take);
  if ($('#optLibrary').checked) state.library.forEach((d) => d.id !== state.docId && take(d));
  state.online.forEach(take);
  return out;
}
let idxCache = { key: '', idx: null };
function buildIndex() {
  const docs = candidateDocs().filter((d) => !state.excludedSources.has(d.id));
  const key = docs.map((d) => `${d.id}:${d.text.length}`).join('|');
  if (idxCache.key === key && idxCache.idx) return idxCache.idx;
  const idx = new SimilarityIndex();
  for (const d of docs) idx.add(d);
  idxCache = { key, idx };
  return idx;
}
function filterSettings() {
  return { excludeQuotes: $('#fQuotes').checked, excludeReferences: $('#fRefs').checked, minWords: Math.max(3, +$('#fMin').value || DEFAULTS.minWords) };
}
function analyze() {
  const idx = buildIndex();
  state.sim = idx.check(state.text, filterSettings());
  state.sim.librarySize = idx.size;
  state.ai = analyzeAISignal(state.text);
  state.sugs = suggestEdits(state.text).filter((s) => !state.rejected.has(sugKey(s)));
  if (state.baseScore === null) state.baseScore = state.sim.index;
  renderReport();
}
function sugKey(s) { return `${s.reason}|${s.original}|${state.text.slice(Math.max(0, s.start - 15), s.start)}`; }

async function runCheck() {
  const text = $('#docText').value.replace(/\r\n/g, '\n');
  if (tokenize(text).length < 20) return toast('Add at least 20 words.');
  state.title = $('#docTitle').value.trim() || firstLine(text);
  state.text = text;
  state.history = [];
  state.rejected = new Set();
  state.excludedSources = new Set();
  state.online = [];
  state.onlineInfo = null;
  state.activeSource = null;
  state.cited = [];
  state.refInfo = null;
  state.baseScore = null;
  state.editSnapshot = false;
  if (state.layer === 'write') { clearTimeout(editTimer); editTimer = null; }
  state.layer = 'similarity';
  state.docId = newId();
  busy(true);
  try {
    if ($('#optRefs').checked) {
      const refs = parseReferences(text);
      if (!refs.length) state.refInfo = { error: 'No reference list was found. Paper looks for a heading such as "References" or "Bibliography" in the second half of the paper.' };
      else if (!navigator.onLine) state.refInfo = { error: 'You are offline, so the cited works could not be fetched.', refs };
      else {
        const res = await fetchReferences(refs, { onProgress: (d, t) => busy(true, `Fetching cited works… ${d}/${t}`) });
        state.cited = res.docs;
        state.refInfo = { refs, ...res };
      }
    }
    if ($('#optOnline').checked) {
      if (!navigator.onLine) state.onlineInfo = { error: 'You are offline, so online sources were skipped.' };
      else {
        const res = await onlineCandidates(text, { onProgress: (d, t) => busy(true, `Searching online sources… ${d}/${t}`) });
        state.online = res.docs;
        state.onlineInfo = res;
      }
    }
    busy(true, 'Comparing…');
    await new Promise((r) => setTimeout(r, 20));
    analyze();
    setPanel('similarity');
    if ($('#optSaveToLib').checked) {
      state.library.push({ id: state.docId, title: state.title, text, meta: {}, kind: 'submission', added: Date.now() });
      await saveLibrary();
    }
    show('report');
  } catch (e) {
    console.error(e);
    toast(`Check failed: ${e.message}`);
  } finally { busy(false); }
}
function firstLine(t) { return (t.trim().split('\n')[0] || 'Untitled').slice(0, 80); }

function setText(newText, note) {
  if (editTimer) { flushEdit(); return toast('Your typing was saved first. Please choose the change again.'); }
  state.editSnapshot = false;
  state.history.push(state.text);
  state.text = newText;
  if (state.layer === 'write') $('#docEdit').value = newText;
  $('#undoBtn').disabled = false;
  analyze();
  if (note) toast(note);
}

// ---------------------------------------------------------------- rendering
function renderReport() {
  const { sim, ai } = state;
  $('#reportTitle').textContent = state.title;
  const rd = readability(state.text);
  $('#reportMeta').textContent = `${rd.words.toLocaleString()} words · ${new Date().toLocaleString()} · ${sim.librarySize} source${sim.librarySize === 1 ? '' : 's'} compared`;

  // similarity panel
  const pct = Math.round(sim.index);
  $('#simScore').textContent = `${pct}%`;
  $('#simRing').style.setProperty('--p', Math.min(100, pct));
  $('#simRing').style.setProperty('--rc', pct >= 25 ? 'var(--s1)' : pct >= 10 ? 'var(--s5)' : 'var(--s3)');
  $('#simSub').innerHTML = `${sim.countableWords.toLocaleString()} words counted, ${sim.matches.reduce((a, m) => a + m.words, 0).toLocaleString()} matched in ${sim.matches.length} passage${sim.matches.length === 1 ? '' : 's'}.<br>${sim.excludedZones.length ? `${sim.excludedZones.length} quote/reference region${sim.excludedZones.length === 1 ? '' : 's'} excluded.` : ''}`;
  const info = state.onlineInfo, ri = state.refInfo;
  const notes = [];
  if (ri) notes.push(ri.error ? ri.error : `Cited works: ${ri.refs.length} reference${ri.refs.length === 1 ? '' : 's'} found, ${ri.docs.length} matched in OpenAlex, ${ri.docs.filter((d) => d.access.startsWith('full text')).length} with open full text.${ri.skipped ? ` The first ${ri.refs.length - ri.skipped} were checked.` : ''}${ri.errors.length ? ` Some lookups failed (${ri.errors[0]}).` : ''}`);
  if (info) notes.push(info.error ? info.error : `Online: ${info.queries} phrases searched in OpenAlex and Wikipedia, ${info.docs.length} candidate sources compared.${info.errors.length ? ` Some lookups failed (${info.errors[0]}).` : ''}`);
  if (!sim.librarySize && !notes.length) notes.push('No sources were compared. Add documents to your library, or turn on online search or the reference check, then run the check again.');
  const os = $('#onlineStatus');
  os.classList.toggle('hidden', !notes.length);
  os.innerHTML = notes.map((n) => `<div>${esc(n)}</div>`).join('');
  renderLiveScore();
  renderChecked();

  const list = $('#sourceList');
  list.innerHTML = sim.sources.length
    ? sim.sources.map((s) => `<li class="src${state.activeSource === s.id ? ' active' : ''}" data-src="${esc(s.id)}" style="--c:${colorOf(s.rank)}"><span class="rank">${s.rank}</span><div><div class="t">${esc(s.title)}</div><div class="k">${esc(KIND_LABEL[s.kind] || s.kind)} · ${s.words} words</div></div><span class="pct">${s.percent < 1 ? '<1' : Math.round(s.percent)}%</span></li>`).join('')
    : '<li class="empty">No matching sources found.</li>';
  renderMatchDetail();

  // AI panel
  if (ai.score === null) {
    $('#aiScore').textContent = '–';
    $('#aiRing').style.setProperty('--p', 0);
    $('#aiSub').textContent = ai.reason;
    $('#aiCaveat').textContent = 'Indicator only. Never use it alone to judge authorship.';
    $('#aiFeatures').innerHTML = '';
    $('#aiFlags').innerHTML = '';
  } else {
    $('#aiScore').textContent = `${ai.score}`;
    $('#aiRing').style.setProperty('--p', ai.score);
    $('#aiSub').innerHTML = `Likely range ${ai.band[0]}–${ai.band[1]} out of 100.<br>${ai.score >= 60 ? 'Many AI-typical patterns.' : ai.score >= 30 ? 'Some AI-typical patterns.' : 'Few AI-typical patterns.'}`;
    $('#aiCaveat').textContent = ai.caveat;
    const F = ai.features;
    const rows = [
      ['Sentence-length variation', F.burstiness, F.burstiness < 0.35, 'Human writing usually mixes short and long sentences (above 0.45).'],
      ['Stock phrases per 100 words', F.stockPhrasesPer100Words, F.stockPhrasesPer100Words > 0.6, 'Phrases like "delve into", "plays a crucial role", "Moreover,".'],
      ['Repeated sentence openers', F.repeatedSentenceOpeners, F.repeatedSentenceOpeners > 0.35, 'Share of sentences reusing an opening word.'],
      ['Lexical variety', F.lexicalVariety, F.lexicalVariety < 0.5, 'Distinct words per 200-word window.'],
    ];
    $('#aiFeatures').innerHTML = rows.map(([k, v, hi, why]) => `<dt>${k}</dt><dd class="${hi ? 'hi' : ''}">${v}</dd><div class="why">${why}</div>`).join('');
    const flagged = ai.sentences.filter((s) => s.reasons.length && s.score > 0).sort((a, b) => b.score - a.score).slice(0, 40);
    $('#aiFlags').innerHTML = flagged.length
      ? flagged.map((s) => `<li data-pos="${s.start}"><q>${esc(state.text.slice(s.start, s.end).slice(0, 220))}</q><ul>${s.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></li>`).join('')
      : '<li class="empty">No sentences with notable signals.</li>';
  }

  // Edits panel
  $('#readStats').innerHTML = [[rd.words.toLocaleString(), 'words'], [rd.avgSentence, 'words / sentence'], [rd.fleschEase, 'reading ease'], [rd.fkGrade, 'grade level']].map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
  const cats = [...new Set(Object.values(CATEGORIES))];
  $('#editFilters').innerHTML = cats.map((c) => `<button class="chip ${state.editFilter.has(c) ? 'on' : ''}" data-cat="${c}">${c} (${state.sugs.filter((s) => s.category === c).length})</button>`).join('');
  const visible = state.sugs.filter((s) => state.editFilter.has(s.category));
  $('#editCount').textContent = state.sugs.length;
  $('#suggestionList').innerHTML = visible.length
    ? visible.map((s) => `<li class="sug ${s.replacement === null ? 'flag' : ''}" data-sug="${s.id}"><div class="r">${esc(s.reason)}</div><div class="chg">${s.replacement === null ? `<mark>${esc(s.original.slice(0, 160))}${s.original.length > 160 ? '…' : ''}</mark>` : `<del>${esc(s.original)}</del> ${s.replacement ? `<ins>${esc(s.replacement)}</ins>` : ''}`}</div><div class="n">${esc(s.note)}</div><div class="b">${s.replacement === null ? '' : `<button class="btn tiny" data-acc="${s.id}">Accept</button>`}<button class="btn tiny ghost" data-rej="${s.id}">${s.replacement === null ? 'Dismiss' : 'Reject'}</button></div></li>`).join('')
    : '<li class="empty">No suggestions in the selected categories.</li>';

  renderDoc();
}

function renderMatchDetail() {
  const box = $('#matchDetail');
  const id = state.activeSource;
  if (!id) { box.innerHTML = state.sim.sources.length ? '<p class="fine">Select a source to see its matches and fix options.</p>' : ''; return; }
  const s = state.sim.sources.find((x) => x.id === id);
  if (!s) { state.activeSource = null; box.innerHTML = ''; return; }
  const ms = state.sim.matches.filter((m) => m.sourceId === id);
  const cite = inTextCitation(s.meta, s.title);
  box.innerHTML = `<h3>Source ${s.rank}: ${ms.length} match${ms.length === 1 ? '' : 'es'}</h3>
    ${s.kind === 'cited' ? `<p class="note">This is reference ${esc(s.meta?.refNo ?? '')} in your own list. Matching words still need quotation marks, or your own wording, even when the source is cited.</p>` : ''}
    <div class="ref">${esc(referenceEntry(s.meta, s.title))} <button class="btn tiny ghost" data-copyref="${esc(id)}">Copy reference</button> <button class="btn tiny ghost" data-exclude="${esc(id)}">Exclude source</button></div>
    ${ms.map((m, i) => {
      const mine = state.text.slice(m.start, m.end);
      const cited = /^\s*["”]?\s*[([]/.test(state.text.slice(m.end, m.end + 4)) && /\d{4}|\d\]/.test(state.text.slice(m.end, m.end + 60));
      return `<div class="match" style="--c:${colorOf(s.rank)}" data-m="${i}">
        <strong>${m.words} words</strong>${cited ? ' · <span class="fine">citation follows</span>' : ''}
        <div class="cmp"><div><b>Your text</b>${esc(mine)}</div><div><b>Source</b>${esc(m.sourceText)}</div></div>
        <div class="fixes">
          <button class="btn tiny" data-fix="quote" data-i="${i}" title="Put the passage in quotation marks and add ${esc(cite)}">Quote and cite</button>
          <button class="btn tiny" data-fix="rewrite" data-i="${i}" title="Write it in your own words; the citation is kept">Rewrite and cite</button>
          ${cited ? '' : `<button class="btn tiny" data-fix="cite" data-i="${i}" title="Credit the source without changing the words">Add citation only</button>`}
          <button class="btn tiny" data-fix="goto" data-i="${i}">Show in text</button>
        </div></div>`;
    }).join('')}`;
}

function renderDoc() {
  if (state.layer === 'write') return;
  const text = state.text;
  const spans = [];
  if (state.layer === 'similarity') {
    for (const z of state.sim.excludedZones) spans.push({ start: z.start, end: z.end, open: `<mark class="excluded" title="Excluded: ${z.kind}">`, close: '</mark>' });
    const seen = new Set();
    state.sim.matches.forEach((m) => {
      if (state.activeSource && m.sourceId !== state.activeSource) return;
      const first = !seen.has(m.sourceId + ':' + m.start);
      seen.add(m.sourceId + ':' + m.start);
      const focus = state.focusMatch && state.focusMatch.start === m.start ? ' focus' : '';
      spans.push({ start: m.start, end: m.end, open: `<mark class="sim${focus}" style="--c:${colorOf(m.rank)}" data-src="${esc(m.sourceId)}" data-start="${m.start}">${first ? `<sup>${m.rank}</sup>` : ''}`, close: '</mark>' });
    });
  } else if (state.layer === 'ai' && state.ai.sentences) {
    for (const s of state.ai.sentences) if (s.score > 0) spans.push({ start: s.start, end: s.end, open: `<mark class="ai" style="--a:${(0.08 + 0.32 * s.score / 100).toFixed(2)}" title="${esc(s.reasons.join(' · '))}" data-pos="${s.start}">`, close: '</mark>' });
  } else if (state.layer === 'edits') {
    for (const s of state.sugs) {
      if (!state.editFilter.has(s.category)) continue;
      if (s.replacement === null) spans.push({ start: s.start, end: s.end, open: `<mark class="edit flag" data-sug="${s.id}" title="${esc(s.note)}">`, close: '</mark>' });
      else spans.push({ start: s.start, end: s.end, replace: `<mark class="edit" data-sug="${s.id}" title="${esc(s.reason)}: click to review"><del>${esc(s.original)}</del>${s.replacement ? `<ins>${esc(s.replacement)}</ins>` : ''}</mark>` });
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  let html = '', pos = 0;
  for (const sp of spans) {
    if (sp.start < pos) continue; // skip overlaps
    html += esc(text.slice(pos, sp.start));
    html += sp.replace ?? `${sp.open}${esc(text.slice(sp.start, sp.end))}${sp.close}`;
    pos = sp.end;
  }
  html += esc(text.slice(pos));
  $('#docView').innerHTML = html;
  const f = $('#docView .focus');
  if (f) f.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function setLayer(layer) {
  const wasWrite = state.layer === 'write';
  if (wasWrite && layer !== 'write') { flushEdit(); state.editSnapshot = false; }
  state.layer = layer;
  $$('.layer-switch button').forEach((b) => b.classList.toggle('active', b.dataset.layer === layer));
  const writing = layer === 'write';
  $('#docView').classList.toggle('hidden', writing);
  $('#docEdit').classList.toggle('hidden', !writing);
  if (writing && !wasWrite) {
    const ed = $('#docEdit');
    ed.value = state.text;
    ed.focus();
  }
  renderDoc();
}
function setPanel(panel) {
  $$('.side-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.panel === panel));
  for (const p of ['similarity', 'ai', 'edits']) $(`#panel-${p}`).classList.toggle('hidden', p !== panel);
  if (state.layer !== 'write') setLayer(panel);
}

// ---------------------------------------------------------------- edit mode (live re-check)
let editTimer = null;
function onEditInput() {
  $('#liveScore').querySelector('.pending')?.classList.remove('hidden');
  clearTimeout(editTimer);
  editTimer = setTimeout(flushEdit, 350);
}
function flushEdit() {
  clearTimeout(editTimer);
  editTimer = null;
  const v = $('#docEdit').value.replace(/\r\n/g, '\n');
  if (v === state.text) { renderLiveScore(); return; }
  if (!state.editSnapshot) { state.history.push(state.text); state.editSnapshot = true; $('#undoBtn').disabled = false; }
  state.text = v;
  analyze();
}
function renderLiveScore() {
  const el = $('#liveScore');
  if (!state.sim) return el.classList.add('hidden');
  const now = state.sim.index, base = state.baseScore ?? now;
  const d = Math.round(now) - Math.round(base);
  const delta = d === 0 ? '<span>no change since the check</span>' : `<span class="${d < 0 ? 'down' : 'up'}">${d < 0 ? '▼' : '▲'} ${Math.abs(d)} point${Math.abs(d) === 1 ? '' : 's'} since the check</span>`;
  el.innerHTML = `<span>Similarity <b>${Math.round(now)}%</b></span>${delta}<span>AI-style signal <b>${state.ai.score ?? '–'}</b></span><span>${state.sugs.length} suggestion${state.sugs.length === 1 ? '' : 's'}</span><span class="pending hidden">updating…</span>`;
  el.classList.remove('hidden');
}

// ---------------------------------------------------------------- sources checked
function renderChecked() {
  const docs = candidateDocs();
  const pctOf = new Map(state.sim.sources.map((s) => [s.id, s]));
  const row = (d) => {
    const s = pctOf.get(d.id);
    const off = state.excludedSources.has(d.id);
    const by = [(d.meta?.authors || []).slice(0, 2).join(', ') + ((d.meta?.authors || []).length > 2 ? ' et al.' : ''), d.meta?.year].filter(Boolean).join(', ');
    const extra = d.kind === 'cited' ? ` · ref ${esc(d.meta?.refNo ?? '')} · ${esc(d.access)}` : d.kind === 'library' || d.kind === 'submission' ? ` · ${tokenize(d.text).length.toLocaleString()} words` : '';
    const link = d.meta?.url ? ` · <a href="${esc(d.meta.url)}" target="_blank" rel="noopener">open</a>` : '';
    return `<li><input type="checkbox" data-include="${esc(d.id)}" ${off ? '' : 'checked'} aria-label="Include ${esc(d.title)}"><div><div class="t">${esc(d.title)}</div><div class="k">${esc(by || KIND_LABEL[d.kind] || '')}${extra}${link}</div></div><span class="pct">${off ? 'off' : s ? `${s.percent < 1 ? '<1' : Math.round(s.percent)}%` : '0%'}</span></li>`;
  };
  const groups = [
    ['Cited in your paper', docs.filter((d) => d.kind === 'cited')],
    ['My library', docs.filter((d) => d.kind === 'library' || d.kind === 'submission')],
    ['Online search', docs.filter((d) => d.kind === 'publication' || d.kind === 'internet')],
  ];
  const missing = (state.refInfo?.results || []).filter((r) => r.notFound);
  let html = groups.filter(([, ds]) => ds.length).map(([h, ds]) => `<h4>${h} (${ds.length})</h4><ul>${ds.map(row).join('')}</ul>`).join('');
  if (missing.length) html += `<h4>References not found (${missing.length})</h4><ul>${missing.map((r) => `<li class="missing"><span></span><div><div class="t">${esc(r.ref.raw.slice(0, 200))}</div><div class="k">ref ${esc(r.ref.n)} · ${r.error ? `lookup failed: ${esc(r.error)}` : 'no open record matched; add the PDF to your library to include it'}</div></div><span></span></li>`).join('')}</ul>`;
  $('#checkedList').innerHTML = html || '<p class="fine">No sources yet.</p>';
  $('#checkedCount').textContent = docs.length;
}
function checkedCsv() {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const pct = new Map(state.sim.sources.map((s) => [s.id, s.percent]));
  const rows = [['group', 'reference_no', 'title', 'authors', 'year', 'doi_or_url', 'text_compared', 'included', 'similarity_percent']];
  for (const d of candidateDocs()) rows.push([KIND_LABEL[d.kind] || d.kind, d.meta?.refNo ?? '', d.title, (d.meta?.authors || []).join('; '), d.meta?.year ?? '', d.meta?.doi || d.meta?.url || '', d.access || 'full text', state.excludedSources.has(d.id) ? 'no' : 'yes', (pct.get(d.id) ?? 0).toFixed(1)]);
  for (const r of (state.refInfo?.results || []).filter((x) => x.notFound)) rows.push(['Reference not found', r.ref.n, r.ref.title, '', r.ref.year ?? '', r.ref.doi || r.ref.url || '', 'none', 'no', '']);
  return rows.map((r) => r.map(q).join(',')).join('\r\n');
}

// ---------------------------------------------------------------- export the paper
function fileBase() { return (state.title || 'paper').replace(/[^\w\- ]+/g, '').trim().slice(0, 60) || 'paper'; }
function exportPaper(kind) {
  if (state.layer === 'write') flushEdit();
  const name = `${fileBase()} (edited).${kind}`;
  try {
    if (kind === 'txt') return saveTextFile(name, state.text);
    if (kind === 'docx') { saveBytes(name, makeDocx(state.title, state.text)); return toast('Word document ready'); }
    if (kind === 'pdf') {
      if (pdfSafe(state.title + state.text) && globalThis.jspdf) { saveBytes(name, makePdf(state.title, state.text)); return toast('PDF ready'); }
      return printPaper();
    }
  } catch (e) { console.error(e); toast(`Export failed: ${e.message}`); }
}
/** Fallback for scripts the built-in PDF fonts cannot draw: the system print dialog's "Save as PDF". */
function printPaper() {
  const tag = { title: 'h1', heading: 'h2', para: 'p' };
  $('#printPaper').innerHTML = toBlocks(state.text, state.title).map((b) => `<${tag[b.type]}>${esc(b.text)}</${tag[b.type]}>`).join('');
  document.body.classList.add('printing-paper');
  const done = () => { document.body.classList.remove('printing-paper'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  toast('Choose "Save as PDF" in the print dialog.');
  if (android?.print) { android.print(state.title || 'Paper'); setTimeout(done, 4000); }
  else { window.print(); setTimeout(done, 1000); }
}

// ---------------------------------------------------------------- fixes
function sourceOf(id) { return state.sim.sources.find((s) => s.id === id); }

function fixQuote(m) {
  const s = sourceOf(m.sourceId);
  const cite = inTextCitation(s.meta, s.title);
  const t = state.text;
  const passage = t.slice(m.start, m.end);
  const after = t.slice(m.end, m.end + 60);
  const hasCite = /^\s*[([][^)\]]*(\d{4}|\d)\s*[)\]]/.test(after);
  setText(t.slice(0, m.start) + `"${passage}"` + (hasCite ? '' : ` ${cite}`) + t.slice(m.end), 'Quoted and cited. Quotes are excluded from the index.');
}

function fixCite(m) {
  const s = sourceOf(m.sourceId);
  const cite = inTextCitation(s.meta, s.title);
  const t = state.text;
  // place before the sentence's final punctuation
  const sent = sentences(t).find((x) => m.end > x.start && m.end <= x.end + 1) || { end: m.end };
  let at = sent.end;
  if (/[.!?]/.test(t[at - 1])) at -= 1;
  setText(t.slice(0, at) + ` ${cite}` + t.slice(at), 'Citation added. The words still match the source, so the index does not change.');
}

let rwMatch = null;
function openRewrite(m) {
  rwMatch = m;
  const s = sourceOf(m.sourceId);
  $('#rwSource').textContent = m.sourceText;
  $('#rwText').value = state.text.slice(m.start, m.end);
  $('#rwCite').textContent = `Citation kept: ${inTextCitation(s.meta, s.title)}`;
  updateRewriteOverlap();
  const dlg = $('#rewriteDlg');
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
}
function updateRewriteOverlap() {
  if (!rwMatch) return;
  const idx = new SimilarityIndex();
  idx.add({ id: 'src', title: 'src', text: rwMatch.sourceText });
  const r = idx.check($('#rwText').value, { minWords: 5, excludeQuotes: false });
  const pct = Math.round(r.index);
  const pill = $('#rwOverlap');
  pill.textContent = `${pct}% of your passage still matches`;
  pill.className = `pill ${pct <= 15 ? 'good' : pct >= 50 ? 'bad' : ''}`;
}
function applyRewrite() {
  const m = rwMatch;
  if (!m) return;
  const s = sourceOf(m.sourceId);
  const cite = inTextCitation(s.meta, s.title);
  let rep = $('#rwText').value.trim();
  const t = state.text;
  const after = t.slice(m.end, m.end + 60);
  const hasCite = /^\s*[([][^)\]]*(\d{4}|\d)\s*[)\]]/.test(after) || rep.includes(cite);
  if (!hasCite) rep = rep.replace(/([.!?])?$/, (p) => ` ${cite}${p || ''}`);
  rwMatch = null;
  setText(t.slice(0, m.start) + rep + t.slice(m.end), 'Passage replaced with your rewrite.');
}

// ---------------------------------------------------------------- edits
function acceptSug(id) {
  const s = state.sugs.find((x) => x.id === id);
  if (!s || s.replacement === null) return;
  setText(state.text.slice(0, s.start) + s.replacement + state.text.slice(s.end));
}
function rejectSug(id) {
  const s = state.sugs.find((x) => x.id === id);
  if (!s) return;
  state.rejected.add(sugKey(s));
  state.sugs = state.sugs.filter((x) => x.id !== id);
  renderReport();
}
function acceptSafe() {
  const safe = state.sugs.filter((s) => s.replacement !== null && state.editFilter.has(s.category) && ['concise', 'correctness'].includes(s.category)).sort((a, b) => b.start - a.start);
  if (!safe.length) return toast('No word-level fixes to accept.');
  let t = state.text;
  for (const s of safe) t = t.slice(0, s.start) + s.replacement + t.slice(s.end);
  setText(t, `${safe.length} change${safe.length === 1 ? '' : 's'} accepted.`);
}

// ---------------------------------------------------------------- events
function wire() {
  const ta = $('#docText');
  const wc = () => { const n = tokenize(ta.value).length; $('#wordCount').textContent = `${n.toLocaleString()} words`; $('#runBtn').disabled = n < 20; };
  ta.addEventListener('input', wc);
  $('#runBtn').addEventListener('click', runCheck);
  $('#homeLink').addEventListener('click', (e) => { e.preventDefault(); show(state.sim ? 'report' : 'submit'); });
  $('#newBtn').addEventListener('click', () => { if (state.layer === 'write') setLayer('similarity'); $('#docText').value = ''; $('#docTitle').value = ''; wc(); state.sim = null; show('submit'); });
  $('#exportBtn').addEventListener('click', printReport);
  $$('.tab').forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.view;
    show(v === 'check' ? (state.sim ? 'report' : 'submit') : v);
  }));

  // file input + drag/drop
  const loadFile = async (f) => {
    busy(true, 'Reading file…');
    try {
      ta.value = await fileToText(f);
      if (!$('#docTitle').value) $('#docTitle').value = f.name.replace(/\.[^.]+$/, '');
      wc();
    } catch (e) { toast(`Could not read ${f.name}: ${e.message}`); }
    finally { busy(false); }
  };
  $('#fileInput').addEventListener('change', (e) => e.target.files[0] && loadFile(e.target.files[0]));
  const dz = $('#dropzone');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => { e.preventDefault(); dz.classList.remove('drag'); const f = e.dataTransfer.files[0]; if (f) loadFile(f); });

  // report controls
  $$('.layer-switch button').forEach((b) => b.addEventListener('click', () => setLayer(b.dataset.layer)));
  $$('.side-tabs button').forEach((b) => b.addEventListener('click', () => setPanel(b.dataset.panel)));
  for (const id of ['#fQuotes', '#fRefs', '#fMin']) $(id).addEventListener('change', () => state.sim && analyze());

  $('#sourceList').addEventListener('click', (e) => {
    const li = e.target.closest('[data-src]');
    if (!li) return;
    state.activeSource = state.activeSource === li.dataset.src ? null : li.dataset.src;
    state.focusMatch = null;
    renderReport();
  });
  $('#matchDetail').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.copyref) { const s = sourceOf(b.dataset.copyref); return copy(referenceEntry(s.meta, s.title)); }
    if (b.dataset.exclude) { state.excludedSources.add(b.dataset.exclude); state.activeSource = null; analyze(); return toast('Source excluded from this report.'); }
    const ms = state.sim.matches.filter((m) => m.sourceId === state.activeSource);
    const m = ms[+b.dataset.i];
    if (!m) return;
    if (b.dataset.fix === 'quote') fixQuote(m);
    else if (b.dataset.fix === 'cite') fixCite(m);
    else if (b.dataset.fix === 'rewrite') openRewrite(m);
    else if (b.dataset.fix === 'goto') { state.focusMatch = m; setLayer('similarity'); }
  });
  $('#docView').addEventListener('click', (e) => {
    const mk = e.target.closest('mark');
    if (!mk) return;
    if (mk.dataset.src) {
      state.activeSource = mk.dataset.src;
      state.focusMatch = state.sim.matches.find((m) => m.start === +mk.dataset.start) || null;
      setPanel('similarity');
      renderReport();
      const card = [...$$('#matchDetail .match')].find((c) => state.sim.matches.filter((m) => m.sourceId === state.activeSource)[+c.dataset.m]?.start === +mk.dataset.start);
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } else if (mk.dataset.sug) {
      const card = $(`#suggestionList [data-sug="${mk.dataset.sug}"]`);
      $$('.sug.focus').forEach((c) => c.classList.remove('focus'));
      card?.classList.add('focus');
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
  $('#aiFlags').addEventListener('click', (e) => {
    const li = e.target.closest('[data-pos]');
    if (!li) return;
    setLayer('ai');
    $(`#docView mark[data-pos="${li.dataset.pos}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });

  $('#suggestionList').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.acc) acceptSug(+b.dataset.acc);
    else if (b?.dataset.rej) rejectSug(+b.dataset.rej);
  });
  $('#editFilters').addEventListener('click', (e) => {
    const c = e.target.closest('[data-cat]')?.dataset.cat;
    if (!c) return;
    state.editFilter.has(c) ? state.editFilter.delete(c) : state.editFilter.add(c);
    renderReport();
  });
  $('#acceptSafe').addEventListener('click', acceptSafe);
  $('#undoBtn').addEventListener('click', () => {
    if (!state.history.length) return;
    clearTimeout(editTimer); editTimer = null;
    state.text = state.history.pop();
    state.editSnapshot = false;
    if (state.layer === 'write') $('#docEdit').value = state.text;
    $('#undoBtn').disabled = !state.history.length;
    analyze();
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-export]');
    if (b) { $('#paperMenu').open = false; if (state.sim) exportPaper(b.dataset.export); return; }
    if (!e.target.closest('#paperMenu')) $('#paperMenu').open = false;
  });
  $('#docEdit').addEventListener('input', onEditInput);
  $('#docEdit').addEventListener('blur', () => editTimer && flushEdit());
  $('#checkedList').addEventListener('change', (e) => {
    const id = e.target.dataset?.include;
    if (!id) return;
    if (e.target.checked) state.excludedSources.delete(id); else state.excludedSources.add(id);
    if (state.activeSource === id) state.activeSource = null;
    analyze();
  });
  $('#checkedExport').addEventListener('click', () => saveTextFile(`${fileBase()} sources checked.csv`, checkedCsv()));
  let refTimer;
  const refHint = () => { clearTimeout(refTimer); refTimer = setTimeout(() => {
    const n = parseReferences(ta.value).length;
    $('#refHint').textContent = n ? `${n} reference${n === 1 ? '' : 's'} found in your text. Paper looks each one up in OpenAlex and fetches its abstract, or its full text when it is open access. Only the reference details are sent.` : 'Paper reads your reference list, finds each cited work in OpenAlex and fetches its abstract, or its full text when it is open access (Europe PMC, open-access PDFs).';
  }, 400); };
  ta.addEventListener('input', refHint);

  $('#rwText').addEventListener('input', updateRewriteOverlap);
  $('#rewriteDlg').addEventListener('close', () => { if ($('#rewriteDlg').returnValue === 'ok') applyRewrite(); rwMatch = null; });

  // library
  $('#libList').addEventListener('click', async (e) => {
    const id = e.target.closest('[data-del]')?.dataset.del;
    if (!id) return;
    state.library = state.library.filter((d) => d.id !== id);
    await saveLibrary();
  });
  $('#libFiles').addEventListener('change', (e) => addLibraryFiles([...e.target.files]));
  $('#libPasteBtn').addEventListener('click', () => $('#libPasteForm').classList.toggle('hidden'));
  $('#libPasteForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const doi = $('#lpDoi').value.trim();
    state.library.push({
      id: newId(), title: $('#lpTitle').value.trim(), text: $('#lpText').value, kind: 'library', added: Date.now(),
      meta: { authors: $('#lpAuthors').value.split(',').map((x) => x.trim()).filter(Boolean), year: $('#lpYear').value.trim() || undefined, ...(doi.startsWith('http') ? { url: doi } : doi ? { doi } : {}) },
    });
    await saveLibrary();
    e.target.reset();
    e.target.classList.add('hidden');
    toast('Saved to library');
  });
  $('#libExport').addEventListener('click', () => saveTextFile('paper-library.json', JSON.stringify(state.library, null, 1)));
  $('#libImport').addEventListener('change', async (e) => {
    try {
      const docs = JSON.parse(await e.target.files[0].text());
      const have = new Set(state.library.map((d) => d.id));
      const add = docs.filter((d) => d && d.id && d.text && !have.has(d.id));
      state.library.push(...add);
      await saveLibrary();
      toast(`Imported ${add.length} document${add.length === 1 ? '' : 's'}`);
    } catch { toast('That file is not a Paper library export.'); }
  });
}

// ---------------------------------------------------------------- external input (extension, Android share)
globalThis.paperReceive = (text, title = '') => {
  $('#docText').value = text;
  $('#docTitle').value = title;
  $('#docText').dispatchEvent(new Event('input'));
  show('submit');
  if (tokenize(text).length >= 20) runCheck();
};

async function checkExtensionHandoff() {
  const c = globalThis.chrome;
  if (!c?.storage?.local) return;
  const { paperPending } = await c.storage.local.get('paperPending');
  if (paperPending?.text) {
    await c.storage.local.remove('paperPending');
    globalThis.paperReceive(paperPending.text, paperPending.title || '');
  }
}
let handoffListening = false;
function listenForHandoff() {
  const c = globalThis.chrome;
  if (handoffListening || !c?.storage?.onChanged) return;
  handoffListening = true;
  c.storage.onChanged.addListener((ch) => { if (ch.paperPending?.newValue?.text) checkExtensionHandoff(); });
}

// ---------------------------------------------------------------- boot
if (globalThis.pdfjsLib) globalThis.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
wire();
loadLibrary().then(() => { listenForHandoff(); return checkExtensionHandoff(); });
show('submit');
