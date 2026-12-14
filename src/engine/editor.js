// Writing-quality editor. Produces tracked-change suggestions that the author
// accepts or rejects one at a time. It never touches citations, numbers, quotes or
// the reference list, and it never rewrites someone else's text to hide a match.
import { sentences, tokenize, protectedZones, overlaps } from './text.js';
import { STOCK_PHRASES } from './aisignal.js';

// [pattern, replacement, reason]. Replacement '' deletes; null = flag only.
const WORDY = [
  ['in order to', 'to', 'Wordy'],
  ['due to the fact that', 'because', 'Wordy'],
  ['owing to the fact that', 'because', 'Wordy'],
  ['in spite of the fact that', 'although', 'Wordy'],
  ['despite the fact that', 'although', 'Wordy'],
  ['at this point in time', 'now', 'Wordy'],
  ['at the present time', 'currently', 'Wordy'],
  ['in the event that', 'if', 'Wordy'],
  ['for the purpose of', 'for', 'Wordy'],
  ['with regard to', 'regarding', 'Wordy'],
  ['with respect to', 'regarding', 'Wordy'],
  ['in the case of', 'for', 'Wordy'],
  ['a large number of', 'many', 'Wordy'],
  ['a majority of', 'most', 'Wordy'],
  ['a small number of', 'a few', 'Wordy'],
  ['has the ability to', 'can', 'Wordy'],
  ['is able to', 'can', 'Wordy'],
  ['are able to', 'can', 'Wordy'],
  ['it is important to note that ', '', 'Filler phrase'],
  ['it is worth noting that ', '', 'Filler phrase'],
  ['it should be noted that ', '', 'Filler phrase'],
  ['it is interesting to note that ', '', 'Filler phrase'],
  ['needless to say, ', '', 'Filler phrase'],
  ['utilize', 'use', 'Plain word'],
  ['utilizes', 'uses', 'Plain word'],
  ['utilized', 'used', 'Plain word'],
  ['utilization', 'use', 'Plain word'],
  ['facilitate', 'help', 'Plain word'],
  ['commence', 'begin', 'Plain word'],
  ['prior to', 'before', 'Plain word'],
  ['subsequent to', 'after', 'Plain word'],
  ['in close proximity to', 'near', 'Wordy'],
  ['each and every', 'every', 'Redundant'],
  ['first and foremost', 'first', 'Redundant'],
  ['past history', 'history', 'Redundant'],
  ['future prospects', 'prospects', 'Redundant'],
  ['end result', 'result', 'Redundant'],
  ['basic fundamentals', 'fundamentals', 'Redundant'],
  ['completely eliminate', 'eliminate', 'Redundant'],
  ['very unique', 'unique', 'Redundant'],
  ['delve into', 'examine', 'Stock phrase'],
  ['delves into', 'examines', 'Stock phrase'],
  ['plays a crucial role in', 'is central to', 'Stock phrase'],
  ['plays a pivotal role in', 'is central to', 'Stock phrase'],
  ['in the realm of', 'in', 'Stock phrase'],
  ['a myriad of', 'many', 'Stock phrase'],
  ['shed light on', 'clarify', 'Stock phrase'],
  ['sheds light on', 'clarifies', 'Stock phrase'],
  ['pave the way for', 'enable', 'Stock phrase'],
  ['paves the way for', 'enables', 'Stock phrase'],
  ['leverage', 'use', 'Stock phrase'],
  ['leverages', 'uses', 'Stock phrase'],
];

const HEDGES = ['arguably', 'somewhat', 'quite', 'rather', 'fairly', 'very', 'really', 'basically', 'actually', 'literally'];

export const CATEGORIES = {
  'Wordy': 'concise', 'Filler phrase': 'concise', 'Redundant': 'concise', 'Plain word': 'clarity',
  'Stock phrase': 'style', 'Repeated word': 'correctness', 'Passive voice': 'clarity', 'Long sentence': 'clarity',
  'Hedge word': 'style', 'Double space': 'correctness', 'Sentence start': 'style',
};

function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function matchCase(src, rep) {
  if (!rep) return rep;
  if (src[0] === src[0].toUpperCase() && src[0] !== src[0].toLowerCase()) return rep[0].toUpperCase() + rep.slice(1);
  return rep;
}

let nextId = 1;

/**
 * Returns suggestions: {id, start, end, original, replacement|null, reason, category, note}.
 * replacement === null means "flag only, author rewrites".
 */
export function suggestEdits(text, { enabled = Object.keys(CATEGORIES) } = {}) {
  const prot = protectedZones(text);
  const out = [];
  const add = (s) => {
    if (!enabled.includes(s.reason)) return;
    if (overlaps(s, prot)) return;
    if (out.some((o) => s.start < o.end && o.start < s.end)) return;
    out.push({ id: nextId++, category: CATEGORIES[s.reason], ...s });
  };

  for (const [pat, rep, reason] of WORDY) {
    const re = new RegExp(`\\b${esc(pat.trim())}\\b${pat.endsWith(' ') ? '\\s' : ''}`, 'gi');
    for (const m of text.matchAll(re)) {
      let start = m.index, end = m.index + m[0].length;
      let replacement = matchCase(m[0], rep);
      if (rep === '' && end < text.length && /[a-z]/.test(text[end])) {
        // deleting a sentence-initial filler: capitalise the next word
        const prevChar = text.slice(0, start).trimEnd().slice(-1);
        if (start === 0 || /[.!?]/.test(prevChar)) { end += 1; replacement = text[end - 1].toUpperCase(); }
      }
      add({ start, end, original: text.slice(start, end), replacement, reason, note: rep === '' ? 'Remove; the sentence says the same without it.' : `Shorter: "${rep}".` });
    }
  }

  // Repeated words: "the the"
  for (const m of text.matchAll(/\b(\w+)\s+\1\b/gi)) {
    if (/^(that|had|is|was)$/i.test(m[1])) continue;
    add({ start: m.index, end: m.index + m[0].length, original: m[0], replacement: m[1], reason: 'Repeated word', note: 'Word typed twice.' });
  }

  // Double spaces
  for (const m of text.matchAll(/(?<=\S) {2,}(?=\S)/g)) add({ start: m.index, end: m.index + m[0].length, original: m[0], replacement: ' ', reason: 'Double space', note: 'Extra space.' });

  // Hedges / intensifiers (flag + delete option)
  for (const h of HEDGES) {
    for (const m of text.matchAll(new RegExp(`\\b${h}\\s`, 'gi'))) add({ start: m.index, end: m.index + m[0].length, original: m[0], replacement: '', reason: 'Hedge word', note: `"${h}" rarely adds meaning in academic prose.` });
  }

  // Stock phrases without a safe automatic replacement: flag only
  for (const p of STOCK_PHRASES) {
    if (p.endsWith(',') || p.split(' ').length < 2) continue;
    for (const m of text.matchAll(new RegExp(`\\b${esc(p)}\\b`, 'gi'))) add({ start: m.index, end: m.index + m[0].length, original: m[0], replacement: null, reason: 'Stock phrase', note: 'Generic phrasing. Say specifically what you mean.' });
  }

  // Sentence-level: passive voice, long sentences, repeated openers
  const sents = sentences(text);
  let prevOpen = null;
  for (const s of sents) {
    const toks = tokenize(s.text);
    if (toks.length > 40) add({ start: s.start, end: s.end, original: s.text, replacement: null, reason: 'Long sentence', note: `${toks.length} words. Consider splitting into two sentences.` });
    for (const m of s.text.matchAll(/\b(is|are|was|were|be|been|being)\s+(\w+ly\s+)?(\w+ed|known|shown|seen|given|taken|made|done|found|written|chosen)\b(?!\s+(?:to|that))/gi)) {
      add({ start: s.start + m.index, end: s.start + m.index + m[0].length, original: m[0], replacement: null, reason: 'Passive voice', note: 'Passive voice. Fine in methods; elsewhere say who did it.' });
    }
    const open = toks[0]?.w;
    if (open && open === prevOpen && toks[0]) add({ start: s.start + toks[0].start, end: s.start + toks[0].end, original: toks[0].raw, replacement: null, reason: 'Sentence start', note: 'Same opening word as the previous sentence.' });
    prevOpen = open;
  }

  return out.sort((a, b) => a.start - b.start);
}

/** Apply accepted suggestions (by id) to text, right to left so offsets stay valid. */
export function applySuggestions(text, suggestions, acceptedIds) {
  const acc = suggestions.filter((s) => acceptedIds.has(s.id) && s.replacement !== null).sort((a, b) => b.start - a.start);
  let t = text;
  for (const s of acc) t = t.slice(0, s.start) + s.replacement + t.slice(s.end);
  return t;
}
