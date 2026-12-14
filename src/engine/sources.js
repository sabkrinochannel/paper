// Source providers. Local library first (private, offline); optional online lookups
// send only short phrases from the document, never the whole paper.
import { sentences, tokenize, exclusionZones, inZone } from './text.js';

/** Pick distinctive query phrases from a submission (long sentences, outside quotes/references). */
export function queryPhrases(text, max = 8, wordsPerQuery = 12) {
  const zones = exclusionZones(text);
  const cands = sentences(text)
    .filter((s) => !inZone(s.start, zones))
    .map((s) => ({ s, toks: tokenize(s.text) }))
    .filter((x) => x.toks.length >= wordsPerQuery);
  // spread picks evenly through the document
  const step = Math.max(1, Math.floor(cands.length / max));
  const picks = [];
  for (let i = 0; i < cands.length && picks.length < max; i += step) {
    const t = cands[i].toks;
    const mid = Math.max(0, Math.floor((t.length - wordsPerQuery) / 2));
    picks.push(t.slice(mid, mid + wordsPerQuery).map((x) => x.raw).join(' '));
  }
  return picks;
}

function abstractFromInverted(inv) {
  if (!inv) return '';
  const words = [];
  for (const [w, positions] of Object.entries(inv)) for (const p of positions) words[p] = w;
  return words.filter(Boolean).join(' ');
}

/** OpenAlex: free scholarly index (title + abstract). CORS-enabled, no key. */
export async function searchOpenAlex(phrase, fetchFn = fetch) {
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(phrase)}&per-page=3&select=id,title,authorships,publication_year,doi,abstract_inverted_index,primary_location`;
  const r = await fetchFn(url);
  if (!r.ok) throw new Error(`OpenAlex ${r.status}`);
  const j = await r.json();
  return (j.results || [])
    .map((w) => ({
      id: `openalex:${w.id}`,
      kind: 'publication',
      title: w.title || 'Untitled',
      text: `${w.title || ''}. ${abstractFromInverted(w.abstract_inverted_index)}`,
      meta: {
        authors: (w.authorships || []).map((a) => a.author?.display_name).filter(Boolean),
        year: w.publication_year,
        doi: w.doi ? w.doi.replace('https://doi.org/', '') : undefined,
        venue: w.primary_location?.source?.display_name,
        url: w.doi || w.id,
      },
    }))
    .filter((d) => d.text.length > 80);
}

/** Wikipedia: open web encyclopedia, plain-text extracts. CORS via origin=*. */
export async function searchWikipedia(phrase, fetchFn = fetch, lang = 'en') {
  const s = await fetchFn(`https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(phrase)}&srlimit=2&format=json&origin=*`);
  if (!s.ok) throw new Error(`Wikipedia ${s.status}`);
  const titles = ((await s.json()).query?.search || []).map((x) => x.title);
  if (!titles.length) return [];
  const e = await fetchFn(`https://${lang}.wikipedia.org/w/api.php?action=query&prop=extracts|info&inprop=url&explaintext=1&exlimit=2&titles=${encodeURIComponent(titles.join('|'))}&format=json&origin=*`);
  const pages = Object.values((await e.json()).query?.pages || {});
  return pages
    .filter((p) => p.extract)
    .map((p) => ({ id: `wikipedia:${lang}:${p.pageid}`, kind: 'internet', title: `${p.title} (Wikipedia)`, text: p.extract, meta: { authors: ['Wikipedia contributors'], url: p.fullurl, venue: 'Wikipedia' } }));
}

/** Run all online providers for a document; returns de-duplicated candidate source docs. */
export async function onlineCandidates(text, { providers = ['openalex', 'wikipedia'], onProgress = () => {}, fetchFn = fetch } = {}) {
  const phrases = queryPhrases(text);
  const found = new Map();
  let done = 0;
  const errors = [];
  const total = phrases.length * providers.length;
  for (const p of phrases) {
    const jobs = [];
    if (providers.includes('openalex')) jobs.push(searchOpenAlex(p, fetchFn));
    if (providers.includes('wikipedia')) jobs.push(searchWikipedia(p, fetchFn));
    const res = await Promise.allSettled(jobs);
    for (const r of res) {
      done++;
      if (r.status === 'fulfilled') for (const d of r.value) found.set(d.id, d);
      else errors.push(String(r.reason?.message || r.reason));
    }
    onProgress(done, total);
  }
  return { docs: [...found.values()], errors: [...new Set(errors)], queries: phrases.length };
}

// ---------- File import ----------

/** Read txt/md/docx/pdf into plain text. Uses globals pdfjsLib and mammoth (vendored). */
export async function fileToText(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.docx')) {
    const buf = await file.arrayBuffer();
    const r = await globalThis.mammoth.extractRawText({ arrayBuffer: buf });
    return r.value;
  }
  if (name.endsWith('.pdf')) {
    const buf = await file.arrayBuffer();
    const pdf = await globalThis.pdfjsLib.getDocument({ data: buf }).promise;
    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const c = await page.getTextContent();
      let line = '', lastY = null;
      const lines = [];
      for (const it of c.items) {
        const y = it.transform[5];
        if (lastY !== null && Math.abs(y - lastY) > 2) { lines.push(line); line = ''; }
        line += it.str;
        lastY = y;
      }
      lines.push(line);
      pages.push(lines.join('\n'));
    }
    // join hyphenated line breaks and soft-wrapped lines
    return pages.join('\n\n').replace(/(\w)-\n(\w)/g, '$1$2').replace(/([^\n.!?:])\n(?=[a-z])/g, '$1 ');
  }
  return await file.text();
}
