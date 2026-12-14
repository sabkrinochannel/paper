// Similarity engine: word n-gram fingerprints (MOSS-style winnowing) + seed extension.
// Original implementation for Paper; design follows Schleimer, Wilkerson & Aiken (2003).
import { tokenize, exclusionZones, inZone, hash32 } from './text.js';

export const DEFAULTS = {
  n: 5, // words per n-gram
  window: 4, // winnowing window over n-gram hashes (library side)
  minWords: 8, // "exclude matches smaller than" (Turnitin default is off; 8 is a sensible academic default)
  excludeQuotes: true,
  excludeReferences: true,
  gapTolerance: 2, // consecutive words that may differ inside a run (catches light word swaps)
};

function ngramHashes(tokens, n) {
  const out = new Array(Math.max(0, tokens.length - n + 1));
  for (let i = 0; i < out.length; i++) {
    let s = tokens[i].w;
    for (let k = 1; k < n; k++) s += ' ' + tokens[i + k].w;
    out[i] = hash32(s);
  }
  return out;
}

/** Winnowing: keep the minimum hash of every window (rightmost on ties). Returns positions. */
export function winnow(hashes, w) {
  if (hashes.length <= w) return hashes.map((_, i) => i);
  const keep = new Set();
  for (let i = 0; i + w <= hashes.length; i++) {
    let min = i;
    for (let j = i + 1; j < i + w; j++) if (hashes[j] <= hashes[min]) min = j;
    keep.add(min);
  }
  return [...keep].sort((a, b) => a - b);
}

/** Pre-process a library document once; store the result with the document. */
export function fingerprintDocument(doc, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const tokens = tokenize(doc.text);
  const hashes = ngramHashes(tokens, o.n);
  const fp = winnow(hashes, o.window).map((p) => [hashes[p], p]);
  return { tokens, fp };
}

export class SimilarityIndex {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.docs = new Map(); // id -> {doc, tokens}
    this.postings = new Map(); // hash -> [[docId, pos], ...]
  }

  add(doc) {
    const { tokens, fp } = fingerprintDocument(doc, this.opts);
    this.docs.set(doc.id, { doc, tokens });
    for (const [h, p] of fp) {
      let list = this.postings.get(h);
      if (!list) this.postings.set(h, (list = []));
      list.push([doc.id, p]);
    }
  }

  get size() {
    return this.docs.size;
  }

  /** Compare a submission with every library document. */
  check(text, overrides = {}) {
    const o = { ...this.opts, ...overrides };
    const zones = exclusionZones(text, { quotes: o.excludeQuotes, references: o.excludeReferences });
    const sub = tokenize(text);
    const excluded = sub.map((t) => inZone(t.start, zones));
    const countable = excluded.filter((x) => !x).length;
    const hashes = ngramHashes(sub, o.n);

    // 1. Seeds: every submission n-gram that hits a library fingerprint.
    const runs = [];
    const covered = new Map(); // docId -> Uint8Array over submission tokens
    for (let i = 0; i < hashes.length; i++) {
      const hits = this.postings.get(hashes[i]);
      if (!hits) continue;
      for (const [docId, p] of hits) {
        const cov = covered.get(docId) || covered.set(docId, new Uint8Array(sub.length)).get(docId);
        if (cov[i]) continue;
        const src = this.docs.get(docId).tokens;
        if (!sameRun(sub, i, src, p, o.n)) continue; // hash collision guard
        const run = extend(sub, i, src, p, o.n, o.gapTolerance);
        for (let k = run.a; k < run.b; k++) cov[k] = 1;
        runs.push({ docId, ...run });
      }
    }

    // 2. Drop excluded tokens from runs, then small matches.
    const clean = [];
    for (const r of runs) {
      let a = r.a;
      while (a < r.b) {
        while (a < r.b && excluded[a]) a++;
        let b = a;
        while (b < r.b && !excluded[b]) b++;
        if (b - a >= o.minWords) {
          const off = a - r.a;
          clean.push({ ...r, a, b, sa: r.sa + off, sb: Math.min(r.sb, r.sa + off + (b - a)) });
        }
        a = b;
      }
    }

    // 3. Attribute each matched word to one source only (highest total first), like a similarity report.
    const totals = new Map();
    for (const r of clean) totals.set(r.docId, (totals.get(r.docId) || 0) + (r.b - r.a));
    const ranked = [...totals.keys()].sort((x, y) => totals.get(y) - totals.get(x));
    const owner = new Array(sub.length).fill(null);
    for (const id of ranked) for (const r of clean) if (r.docId === id) for (let k = r.a; k < r.b; k++) if (owner[k] === null) owner[k] = id;

    const sources = ranked
      .map((id) => {
        const words = owner.filter((x) => x === id).length;
        const { doc } = this.docs.get(id);
        return { id, title: doc.title, meta: doc.meta || {}, kind: doc.kind || 'library', words, percent: countable ? (100 * words) / countable : 0 };
      })
      .filter((s) => s.words > 0);
    sources.forEach((s, i) => (s.rank = i + 1));
    const rankOf = new Map(sources.map((s) => [s.id, s.rank]));

    // 4. Character-level matches for highlighting, split where ownership changes.
    const matches = [];
    for (const r of clean) {
      let a = r.a;
      while (a < r.b) {
        if (owner[a] !== r.docId) { a++; continue; }
        let b = a;
        while (b < r.b && owner[b] === r.docId) b++;
        const srcTok = this.docs.get(r.docId).tokens;
        const sa = r.sa + (a - r.a);
        const sb = Math.min(srcTok.length, sa + (b - a));
        matches.push({
          sourceId: r.docId,
          rank: rankOf.get(r.docId),
          start: sub[a].start,
          end: sub[b - 1].end,
          words: b - a,
          sourceText: this.docs.get(r.docId).doc.text.slice(srcTok[sa].start, srcTok[sb - 1].end),
        });
        a = b;
      }
    }
    matches.sort((x, y) => x.start - y.start);

    const matched = owner.filter((x) => x !== null).length;
    return {
      index: countable ? (100 * matched) / countable : 0,
      totalWords: sub.length,
      countableWords: countable,
      excludedZones: zones,
      sources,
      matches,
      settings: o,
    };
  }
}

function sameRun(sub, i, src, p, n) {
  for (let k = 0; k < n; k++) if (!sub[i + k] || !src[p + k] || sub[i + k].w !== src[p + k].w) return false;
  return true;
}

/** Grow an exact n-gram seed left and right, tolerating `gap` isolated differing tokens. */
function extend(sub, i, src, p, n, gap) {
  let a = i, sa = p;
  while (a > 0 && sa > 0 && sub[a - 1].w === src[sa - 1].w) { a--; sa--; }
  let b = i + n, sb = p + n;
  for (;;) {
    while (b < sub.length && sb < src.length && sub[b].w === src[sb].w) { b++; sb++; }
    // allow up to `gap` substituted words if the next 3 words agree again
    let jumped = false;
    for (let k = 1; k <= gap && !jumped; k++) {
      if (b + k + 3 <= sub.length && sb + k + 3 <= src.length && sub[b + k].w === src[sb + k].w && sub[b + k + 1].w === src[sb + k + 1].w && sub[b + k + 2].w === src[sb + k + 2].w) {
        b += k; sb += k; jumped = true;
      }
    }
    if (jumped) continue;
    break;
  }
  return { a, b, sa, sb };
}

/** In-text citation for the "quote and cite" fix. APA-like, falls back gracefully. */
export function inTextCitation(meta = {}, title = '') {
  const authors = meta.authors || [];
  const year = meta.year || 'n.d.';
  let who;
  if (authors.length === 0) who = title ? `"${title.slice(0, 40)}${title.length > 40 ? '…' : ''}"` : 'Source';
  else if (authors.length === 1) who = surname(authors[0]);
  else if (authors.length === 2) who = `${surname(authors[0])} & ${surname(authors[1])}`;
  else who = `${surname(authors[0])} et al.`;
  return `(${who}, ${year})`;
}

function surname(name) {
  const parts = String(name).trim().split(/\s+/);
  return parts[parts.length - 1];
}

/** Reference-list entry for a source. */
export function referenceEntry(meta = {}, title = '') {
  const a = (meta.authors || []).join(', ') || 'Unknown author';
  const parts = [`${a} (${meta.year || 'n.d.'}). ${title || 'Untitled'}.`];
  if (meta.venue) parts.push(`${meta.venue}.`);
  if (meta.doi) parts.push(`https://doi.org/${meta.doi.replace(/^https?:\/\/doi\.org\//, '')}`);
  else if (meta.url) parts.push(meta.url);
  return parts.join(' ');
}
