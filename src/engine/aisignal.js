// AI-style signal: a transparent, explainable stylometric indicator.
// It is NOT proof of authorship. Every flagged sentence carries its reasons, so a
// writer or reviewer can judge them, and the overall score is reported as a range.
// Heavier zero-shot detectors (Binoculars, Fast-DetectGPT) can be plugged in later
// on a server; they need a language model and a GPU.
import { sentences, tokenize } from './text.js';

// Phrases that are disproportionately common in LLM output (curated, extendable).
export const STOCK_PHRASES = [
  'delve into', 'delves into', 'delving into', 'in today\'s rapidly evolving', 'in the ever-evolving', 'ever-evolving landscape',
  'it is important to note that', 'it is worth noting that', 'it should be noted that', 'plays a crucial role', 'plays a pivotal role',
  'a testament to', 'in the realm of', 'navigate the complexities', 'the intricacies of', 'a nuanced understanding', 'multifaceted',
  'underscores the importance', 'highlights the importance', 'serves as a', 'shed light on', 'sheds light on', 'paving the way',
  'pave the way', 'a myriad of', 'myriad', 'tapestry', 'harness the power', 'unlock the potential', 'seamlessly', 'robust framework',
  'holistic approach', 'cutting-edge', 'game-changer', 'in conclusion,', 'overall,', 'furthermore,', 'moreover,', 'additionally,',
  'notably,', 'crucially,', 'ultimately,', 'in summary,', 'comprehensive overview', 'foster', 'leverage', 'meticulous', 'meticulously',
  'intricate', 'pivotal', 'paramount', 'commendable', 'noteworthy', 'invaluable', 'endeavor', 'realm', 'landscape of',
];

const FUNCTION_WORDS = new Set('the a an of to in and or but is are was were be been being that this these those it its for on with as by at from which who whom whose not no'.split(' '));

function stockHits(s) {
  const low = s.toLowerCase();
  const hits = [];
  for (const p of STOCK_PHRASES) {
    const re = new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z])`, 'g');
    if (re.test(low)) hits.push(p);
  }
  return hits;
}

function mean(a) { return a.reduce((x, y) => x + y, 0) / (a.length || 1); }
function std(a) { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); }
function clamp(x, lo = 0, hi = 1) { return Math.max(lo, Math.min(hi, x)); }

/**
 * Analyse a document. Returns overall score 0..100 with a confidence band and
 * per-sentence signals with human-readable reasons.
 */
export function analyzeAISignal(text) {
  const sents = sentences(text).filter((s) => tokenize(s.text).length >= 4);
  const lens = sents.map((s) => tokenize(s.text).length);
  const words = tokenize(text);
  const nW = words.length;
  if (nW < 120 || sents.length < 5) {
    return { score: null, band: null, reason: 'Needs at least about 120 words and 5 sentences for a meaningful signal.', sentences: [], features: {} };
  }

  // Document-level features
  const cv = std(lens) / (mean(lens) || 1); // burstiness: human prose usually varies more (cv ~0.5+)
  const window = 200; // moving type-token ratio for length-independent lexical variety
  let ttrs = [];
  for (let i = 0; i + window <= nW; i += 50) ttrs.push(new Set(words.slice(i, i + window).map((t) => t.w)).size / window);
  if (!ttrs.length) ttrs = [new Set(words.map((t) => t.w)).size / nW];
  const mattr = mean(ttrs);
  const starts = sents.map((s) => tokenize(s.text)[0]?.w);
  const startRepeat = 1 - new Set(starts).size / starts.length;
  const fnRatio = words.filter((t) => FUNCTION_WORDS.has(t.w)).length / nW;
  const contractions = (text.match(/\b\w+['’](s|t|re|ve|ll|d|m)\b/gi) || []).length / nW;
  const allHits = sents.map((s) => stockHits(s.text));
  const stockRate = allHits.reduce((a, h) => a + h.length, 0) / (nW / 100); // per 100 words

  const f = {
    burstiness: +cv.toFixed(2),
    lexicalVariety: +mattr.toFixed(2),
    stockPhrasesPer100Words: +stockRate.toFixed(2),
    repeatedSentenceOpeners: +startRepeat.toFixed(2),
    functionWordRatio: +fnRatio.toFixed(2),
  };

  // Each component maps to 0..1 "AI-like" evidence. Thresholds are heuristic (see README).
  const cBurst = clamp((0.55 - cv) / 0.35);
  const cStock = clamp(stockRate / 1.2);
  const cOpen = clamp((startRepeat - 0.15) / 0.35);
  const cVar = clamp((0.62 - mattr) / 0.17) * 0.5 + clamp((mattr - 0.78) / 0.1) * 0.2;
  const cContr = contractions > 0.004 ? -0.15 : 0; // contractions are rarer in LLM academic prose
  const raw = 0.38 * cBurst + 0.37 * cStock + 0.15 * cOpen + 0.1 * cVar + cContr;
  const score = Math.round(100 * clamp(raw));
  // Uncertainty shrinks with length; short texts get a wide band.
  const halfBand = Math.round(clamp(30 - nW / 60, 8, 30));
  const band = [Math.max(0, score - halfBand), Math.min(100, score + halfBand)];

  const mLen = mean(lens);
  const perSentence = sents.map((s, i) => {
    const reasons = [];
    let sScore = 0;
    if (allHits[i].length) { reasons.push(`Stock phrasing: ${allHits[i].map((h) => `"${h}"`).join(', ')}`); sScore += 0.35 * Math.min(2, allHits[i].length); }
    const neighbours = lens.slice(Math.max(0, i - 2), i + 3);
    if (neighbours.length >= 4 && std(neighbours) / (mean(neighbours) || 1) < 0.18) { reasons.push('Sentence length nearly identical to its neighbours (low variation)'); sScore += 0.25; }
    if (i > 0 && starts[i] && starts[i] === starts[i - 1]) { reasons.push(`Starts the same way as the previous sentence ("${starts[i]}")`); sScore += 0.15; }
    if (lens[i] > 2 * mLen && lens[i] > 40) { reasons.push('Very long sentence'); }
    const triad = /\b\w+(?:ing|ion|ity|ness)?,\s+\w+(?:ing|ion|ity|ness)?,?\s+and\s+\w+/i.test(s.text);
    if (triad && allHits[i].length) { reasons.push('List of three combined with stock phrasing'); sScore += 0.1; }
    return { start: s.start, end: s.end, score: Math.round(100 * clamp(sScore)), reasons };
  });

  return {
    score,
    band,
    features: f,
    sentences: perSentence,
    reason: null,
    caveat: 'Indicator only. Stylometric signals have false positives, especially for non-native English writers, formulaic sections (methods) and edited text. Never use this score alone to judge authorship.',
  };
}
