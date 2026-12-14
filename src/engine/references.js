// Read the paper's own reference list, then fetch each cited work where it is openly available
// (OpenAlex metadata + abstract, Europe PMC open-access full text, open-access PDFs) so the
// similarity check can compare the paper against the works it cites.
import { tokenize } from './text.js';

const HEAD_RE = /^\s*(references|bibliography|works cited|literature cited|reference list)\s*:?\s*$/gim;
const NUM_RE = /^\s*(?:\[(\d+)\]|(\d+)[.)])\s+/;
const AUTHOR_START_RE = /^[\p{Lu}][\p{L}'’\-]+(?:\s+[\p{Lu}][\p{L}'’\-]+)?,?\s+(?:[\p{Lu}]\.|[\p{Lu}]{1,3}\b|[\p{Lu}][\p{L}]+,)/u;
const DOI_RE = /\b10\.\d{4,9}\/[^\s"<>]+/i;

/** Text of the reference section (after the last References heading in the back 70% of the paper). */
export function referenceSection(text) {
  let last = null;
  for (const m of text.matchAll(HEAD_RE)) last = m;
  if (!last || last.index <= text.length * 0.3) return null;
  return { start: last.index + last[0].length, text: text.slice(last.index + last[0].length) };
}

function cleanDoi(d) { return d.replace(/[.,;)\]]+$/, ''); }

/** Best guess at a reference's title (works for APA, Harvard, Vancouver, IEEE, Chicago). */
export function guessTitle(raw) {
  let s = raw.replace(NUM_RE, '').replace(/https?:\/\/\S+/g, '').replace(/\bdoi:?\s*\S+/gi, '');
  const quoted = s.match(/[“"]([^”"]{12,})[”"]/);
  if (quoted) return quoted[1].replace(/[.,]\s*$/, '').trim();
  s = s.replace(/\(\s*(?:19|20)\d{2}[a-z]?\s*\)\.?/, '. ');
  const segs = s.split(/\.\s+(?=[\p{Lu}\d(])/u).map((x) => x.trim()).filter(Boolean);
  const authorLike = (x) => /\bet al\b/i.test(x) || /^(?:[\p{Lu}][\p{L}'’\-]+,?\s+(?:[\p{Lu}]\.?\s*){1,3}[,;&]?\s*(?:and\s+|&\s+)?)+$/u.test(x + ' ') || (x.split(',').length >= 3 && /(?:^|[\s,])[\p{Lu}]\.(?:\s|,|$)/u.test(x));
  const cand = segs.find((x) => tokenize(x).length >= 4 && !authorLike(x) && !/^(?:19|20)\d{2}/.test(x));
  return (cand || segs[1] || segs[0] || '').replace(/[.,]\s*$/, '').trim();
}

// Unnumbered list without blank lines: a new entry is an unindented line that looks like an author
// or organisation name, following an entry that already has a year and ends like a reference.
function startsEntry(line, cur) {
  if (/^\s/.test(line) || !/^[\p{Lu}]/u.test(line)) return false;
  const c = cur.trim();
  if (!/\b(?:19|20)\d{2}/.test(c) || !/(?:[.)]|\d|\/\S*)$/.test(c)) return false;
  return AUTHOR_START_RE.test(line) || /^[^.]{2,90}\.\s*\(?(?:19|20)\d{2}/.test(line);
}

/** Split the reference section into entries with number, DOI, year, URL and a title guess. */
export function parseReferences(text) {
  const sec = referenceSection(text);
  if (!sec) return [];
  const lines = sec.text.split('\n');
  const numbered = lines.filter((l) => NUM_RE.test(l)).length >= 2;
  const hasBlank = /\n\s*\n/.test(sec.text.trim());
  const entries = [];
  let cur = null;
  const push = () => { if (cur && cur.trim()) entries.push(cur.replace(/\s+/g, ' ').trim()); cur = null; };
  for (const line of lines) {
    if (!line.trim()) { if (hasBlank && !numbered) push(); continue; }
    const starts = numbered ? NUM_RE.test(line) : hasBlank ? cur === null : (cur === null || startsEntry(line, cur));
    if (starts) { push(); cur = line; } else cur = cur === null ? line : `${cur} ${line}`;
  }
  push();
  return entries
    .filter((raw) => tokenize(raw).length >= 4)
    .slice(0, 150)
    .map((raw, i) => {
      const num = raw.match(NUM_RE);
      const doi = raw.match(DOI_RE);
      const year = raw.match(/\b((?:19|20)\d{2})[a-z]?\b/);
      const url = raw.match(/https?:\/\/[^\s<>"]+/);
      return { n: num ? +(num[1] || num[2]) : i + 1, raw, doi: doi ? cleanDoi(doi[0]) : undefined, year: year ? +year[1] : undefined, url: url ? url[0].replace(/[.,;)]+$/, '') : undefined, title: guessTitle(raw) };
    });
}

// ------------------------------------------------------------------ fetching
const SELECT = 'id,title,authorships,publication_year,doi,abstract_inverted_index,primary_location,best_oa_location,ids,open_access';

function abstractText(inv) {
  if (!inv) return '';
  const w = [];
  for (const [word, ps] of Object.entries(inv)) for (const p of ps) w[p] = word;
  return w.filter(Boolean).join(' ');
}
function titleOverlap(a, b) {
  const A = new Set(tokenize(a).map((t) => t.w)), B = new Set(tokenize(b).map((t) => t.w));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.min(A.size, B.size);
}
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');

/** Plain text of a JATS article body (Europe PMC full text XML). */
export function jatsToText(xml) {
  const body = (xml.match(/<body[\s>][\s\S]*<\/body>/i) || [xml])[0];
  return decode(body
    .replace(/<(table-wrap|fig|disp-formula|ref-list|xref)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|title|sec)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

async function findWork(ref, fetchFn) {
  if (ref.doi) {
    const r = await fetchFn(`https://api.openalex.org/works/doi:${encodeURIComponent(ref.doi)}?select=${SELECT}`);
    if (r.ok) return r.json();
    if (r.status !== 404) throw new Error(`OpenAlex ${r.status}`);
  }
  if (tokenize(ref.title).length < 3) return null;
  const q = encodeURIComponent(ref.title.slice(0, 200));
  const r = await fetchFn(`https://api.openalex.org/works?search=${q}&per-page=3&select=${SELECT}`);
  if (!r.ok) throw new Error(`OpenAlex ${r.status}`);
  const res = (await r.json()).results || [];
  return res.find((w) => titleOverlap(w.title || '', ref.title) >= 0.8 && (!ref.year || !w.publication_year || Math.abs(w.publication_year - ref.year) <= 1)) || null;
}

async function pdfText(url, fetchFn) {
  if (!globalThis.pdfjsLib) return '';
  const r = await fetchFn(url);
  if (!r.ok || !/pdf/i.test(r.headers.get('content-type') || 'pdf')) return '';
  const pdf = await globalThis.pdfjsLib.getDocument({ data: await r.arrayBuffer() }).promise;
  const pages = [];
  for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) pages.push((await (await pdf.getPage(i)).getTextContent()).items.map((x) => x.str).join(' '));
  return pages.join('\n');
}

/** Fetch one cited work. Returns a source doc, or { notFound } when it cannot be matched. */
export async function fetchReference(ref, fetchFn = fetch) {
  const w = await findWork(ref, fetchFn);
  if (!w) return { ref, notFound: true };
  const meta = {
    authors: (w.authorships || []).map((a) => a.author?.display_name).filter(Boolean),
    year: w.publication_year,
    doi: w.doi ? w.doi.replace('https://doi.org/', '') : ref.doi,
    venue: w.primary_location?.source?.display_name,
    url: w.doi || w.id,
    refNo: ref.n,
  };
  let text = `${w.title || ref.title}. ${abstractText(w.abstract_inverted_index)}`.trim();
  let access = abstractText(w.abstract_inverted_index) ? 'abstract' : 'title only';
  const pmcid = w.ids?.pmcid ? String(w.ids.pmcid).replace(/^.*\//, '') : null;
  try {
    if (pmcid) {
      const r = await fetchFn(`https://www.ebi.ac.uk/europepmc/webservices/rest/${pmcid}/fullTextXML`);
      if (r.ok) {
        const full = jatsToText(await r.text());
        if (tokenize(full).length > 200) { text = `${text}\n\n${full}`; access = 'full text (Europe PMC)'; }
      }
    }
    const pdf = w.best_oa_location?.pdf_url;
    if (access !== 'full text (Europe PMC)' && pdf) {
      const full = await pdfText(pdf, fetchFn);
      if (tokenize(full).length > 200) { text = `${text}\n\n${full}`; access = 'full text (open-access PDF)'; }
    }
  } catch { /* many publisher hosts block cross-site requests; keep the abstract */ }
  return { id: `ref:${w.id}`, kind: 'cited', title: w.title || ref.title, text, meta, access, ref, openAccess: !!w.open_access?.is_oa };
}

/** Fetch every reference, 4 at a time. */
export async function fetchReferences(refs, { fetchFn = fetch, onProgress = () => {}, limit = 60 } = {}) {
  const list = refs.slice(0, limit);
  const out = new Array(list.length);
  const errors = [];
  let next = 0, done = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      try { out[i] = await fetchReference(list[i], fetchFn); }
      catch (e) { out[i] = { ref: list[i], notFound: true, error: String(e.message || e) }; errors.push(String(e.message || e)); }
      onProgress(++done, list.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  const seen = new Set();
  const docs = out.filter((d) => d && !d.notFound && !seen.has(d.id) && seen.add(d.id));
  return { docs, results: out, skipped: refs.length - list.length, errors: [...new Set(errors)] };
}
