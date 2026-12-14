// Text utilities shared by every Paper engine.
// Everything works on character offsets into the original text, so the UI can
// highlight exactly what the engines found without re-tokenising.

const WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;

/** Split text into word tokens with their character offsets. */
export function tokenize(text) {
  const tokens = [];
  for (const m of text.matchAll(WORD_RE)) {
    tokens.push({ w: normalizeWord(m[0]), raw: m[0], start: m.index, end: m.index + m[0].length });
  }
  return tokens;
}

export function normalizeWord(w) {
  return w.toLowerCase().replace(/’/g, "'");
}

// Abbreviations that end with a dot but do not end a sentence.
const ABBREV = new Set(['e.g', 'i.e', 'et al', 'al', 'fig', 'figs', 'eq', 'eqs', 'vs', 'cf', 'etc', 'dr', 'mr', 'mrs', 'ms', 'prof', 'no', 'vol', 'pp', 'ca', 'approx', 'resp', 'ref', 'refs', 'sec', 'ch']);

/** Split text into sentences with offsets. Conservative about abbreviations and decimals. */
export function sentences(text) {
  const out = [];
  let start = 0;
  const re = /[.!?]+["”’)\]]*\s+|\n{2,}/g;
  let m;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    const chunk = text.slice(start, m.index + 1);
    const lastWord = (chunk.match(/([A-Za-z.]+)\.$/) || [])[1];
    if (lastWord && ABBREV.has(lastWord.toLowerCase().replace(/\.$/, ''))) continue;
    if (/\d\.$/.test(chunk) && /^\d/.test(text.slice(end))) continue;
    pushSentence(out, text, start, m.index + m[0].trimEnd().length);
    start = end;
  }
  pushSentence(out, text, start, text.length);
  return out;
}

function pushSentence(out, text, s, e) {
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  if (e > s) out.push({ start: s, end: e, text: text.slice(s, e) });
}

/**
 * Regions the similarity engine may exclude, Turnitin-style:
 * text in quotation marks and everything after a References/Bibliography heading.
 */
export function exclusionZones(text, { quotes = true, references = true } = {}) {
  const zones = [];
  if (quotes) {
    const qre = /"[^"\n]{3,}?"|“[^”]{3,}?”|«[^»]{3,}?»/g;
    for (const m of text.matchAll(qre)) zones.push({ start: m.index, end: m.index + m[0].length, kind: 'quote' });
  }
  if (references) {
    const rre = /^\s*(references|bibliography|works cited|literature cited|reference list)\s*:?\s*$/gim;
    let last = null;
    for (const m of text.matchAll(rre)) last = m;
    if (last && last.index > text.length * 0.3) zones.push({ start: last.index, end: text.length, kind: 'references' });
  }
  return zones;
}

/** Citations, numbers and quotes that the writing editor must never change. */
export function protectedZones(text) {
  const zones = exclusionZones(text, { quotes: true, references: true });
  const patterns = [
    /\((?:[^()]*?\b(?:19|20)\d{2}[a-z]?\b[^()]*?)\)/g, // (Smith et al., 2021)
    /\[\d+(?:\s*[-–,]\s*\d+)*\]/g, // [3], [4-6]
    /\b\d+(?:[.,]\d+)*\s*(?:%|mg|kg|ml|mL|mm|cm|m|s|ms|h|°C|K|Hz|kDa)?/g,
    /\bdoi:\S+|https?:\/\/\S+/gi,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) zones.push({ start: m.index, end: m.index + m[0].length, kind: 'protected' });
  return zones;
}

export function overlaps(a, zones) {
  return zones.some((z) => a.start < z.end && z.start < a.end);
}

export function inZone(pos, zones) {
  return zones.some((z) => pos >= z.start && pos < z.end);
}

/** 32-bit FNV-1a hash of a string. */
export function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function countSyllables(word) {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const groups = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]{1,2}/g);
  return Math.max(1, groups ? groups.length : 1);
}

export function readability(text) {
  const words = tokenize(text);
  const sents = sentences(text).filter((s) => /[\p{L}]/u.test(s.text));
  const nW = words.length || 1;
  const nS = sents.length || 1;
  const syl = words.reduce((a, t) => a + countSyllables(t.raw), 0);
  const ease = 206.835 - 1.015 * (nW / nS) - 84.6 * (syl / nW);
  const grade = 0.39 * (nW / nS) + 11.8 * (syl / nW) - 15.59;
  return {
    words: words.length,
    sentences: sents.length,
    avgSentence: +(nW / nS).toFixed(1),
    fleschEase: +ease.toFixed(1),
    fkGrade: +grade.toFixed(1),
  };
}
