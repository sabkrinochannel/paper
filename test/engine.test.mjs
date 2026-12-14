import assert from 'node:assert/strict';
import { SimilarityIndex, inTextCitation } from '../src/engine/similarity.js';
import { analyzeAISignal } from '../src/engine/aisignal.js';
import { suggestEdits, applySuggestions } from '../src/engine/editor.js';
import { sentences, readability } from '../src/engine/text.js';

const src = `Antibiotic resistance is one of the most serious threats to global public health. Bacteria evolve mechanisms that allow them to survive exposure to drugs that once killed them, and the overuse of antibiotics in human medicine and agriculture accelerates this process considerably. Surveillance programmes in Europe have documented rising rates of carbapenem resistance in Klebsiella pneumoniae over the past decade.`;
const idx = new SimilarityIndex();
idx.add({ id: 's1', title: 'AMR review', text: src, meta: { authors: ['Ana Lopez', 'B. Chen', 'C. Diaz'], year: 2021 } });
idx.add({ id: 's2', title: 'Unrelated', text: 'The quick brown fox jumps over the lazy dog near the river bank every single morning before breakfast time.' });

const sub = `Introduction. Bacteria evolve mechanisms that allow them to survive exposure to drugs that once killed them, and the overuse of antibiotics in human medicine and agriculture accelerates this process considerably. In our hospital we measured resistance in 412 isolates. As one review put it, "antibiotic resistance is one of the most serious threats to global public health" (Lopez et al., 2021).

References
Lopez A, Chen B, Diaz C. Antibiotic resistance is one of the most serious threats to global public health. 2021.`;
const r = idx.check(sub);
console.log('index', r.index.toFixed(1), 'countable', r.countableWords, 'sources', r.sources.map(s=>[s.id,s.words,s.percent.toFixed(1)]));
console.log('matches', r.matches.map(m=>[m.words, sub.slice(m.start,m.end).slice(0,60)]));
assert.equal(r.sources.length, 1);
assert.equal(r.sources[0].id, 's1');
assert.ok(r.matches[0].words >= 25, 'long copied run detected');
assert.ok(!r.matches.some(m => sub.slice(m.start,m.end).includes('serious threats')), 'quote and references excluded');
// light edit tolerance
const r2 = idx.check('Bacteria evolve mechanisms that allow them to survive contact with drugs that once killed them, and the overuse of antibiotics in human medicine.');
assert.ok(r2.matches.length === 1 && r2.matches[0].words >= 20, 'one-word substitution tolerated: ' + JSON.stringify(r2.matches.map(m=>m.words)));
// no-quote-exclusion option
const r3 = idx.check(sub, { excludeQuotes: false });
assert.ok(r3.index > r.index);
assert.equal(inTextCitation({ authors: ['Ana Lopez','B. Chen','C. Diaz'], year: 2021 }), '(Lopez et al., 2021)');

// sentences & abbreviations
const ss = sentences('We used e.g. PCR. The value was 3.5 mg. Done here now.');
assert.equal(ss.length, 3, JSON.stringify(ss.map(s=>s.text)));

// editor
const t = 'It is important to note that we utilize the the method in order to measure 3.5 mg (Smith, 2020). Results were analyzed by the team.';
const sug = suggestEdits(t);
console.log(sug.map(s => [s.reason, s.original, s.replacement]));
const out = applySuggestions(t, sug, new Set(sug.map(s=>s.id)));
console.log(out);
assert.ok(out.startsWith('We use the method to measure 3.5 mg (Smith, 2020).'), out);
assert.ok(sug.some(s=>s.reason==='Passive voice'));

// AI signal
const human = `I was skeptical at first. We'd tried three protocols and none worked, so when Maria suggested heating the samples longer I shrugged. It worked. Not perfectly — two plates still failed, and we never found out why, though contamination seems likely given the state of the incubator that month. Still, yields doubled. Later we checked against the 2019 data, which were messy, frankly, because the old freezer kept tripping its breaker over the long weekend and nobody noticed for days. That cost us. But the trend held. I'm still not sure the mechanism is what we proposed in the grant; a reviewer pointed out that pH alone could explain it. Maybe. We'll test that next spring when the new reagents arrive and the students are back.`;
const ai = `Furthermore, antimicrobial resistance plays a crucial role in shaping modern healthcare outcomes. Moreover, it is important to note that resistance mechanisms are multifaceted and intricate. Additionally, the overuse of antibiotics underscores the importance of robust stewardship programs. Furthermore, surveillance systems shed light on the evolving landscape of resistance patterns. Moreover, a holistic approach is paramount to navigate the complexities of this challenge. Additionally, interdisciplinary collaboration paves the way for innovative and comprehensive solutions. Ultimately, addressing resistance requires meticulous coordination across sectors and stakeholders.`;
const ha = analyzeAISignal(human + ' ' + human), aa = analyzeAISignal(ai + ' ' + ai);
console.log('human', ha.score, ha.band, ha.features, '\nai', aa.score, aa.band, aa.features);
assert.ok(aa.score > ha.score + 30);
console.log(readability(human));
console.log('ALL OK');
