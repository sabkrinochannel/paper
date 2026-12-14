// Export + reference parsing tests. Run: node test/export.test.mjs [outDir]
import { writeFileSync, mkdirSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import { makeDocx, makePdf, pdfSafe, toBlocks } from '../src/export.js';
import { parseReferences, fetchReferences, jatsToText } from '../src/engine/references.js';

const assert = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } };
const out = process.argv[2] || 'test/shots';
mkdirSync(out, { recursive: true });

const title = 'Carbapenem resistance in ICU isolates';
const text = `${title}\nIntroduction\nCarbapenem-resistant Enterobacterales are a growing threat in intensive care units & wards <worldwide>.\n${'Surveillance data from 2019 to 2023 show a steady rise in resistance among isolates. '.repeat(40)}\nMethods\nWe reviewed 1,204 isolates (Smith et al., 2021).\nReferences\n1. Smith J, Doe A. Carbapenem resistance in intensive care units: a cohort study. J Hosp Infect. 2020;104(2):1-9. doi:10.1016/j.jhin.2020.01.002.\n2. Brown KL. Antimicrobial stewardship in practice. Clin Microbiol Rev. 2019;32:e00012-19.`;

const blocks = toBlocks(text, title);
assert(blocks[0].type === 'title' && blocks[1].type === 'heading' && blocks.filter((b) => b.type === 'heading').length === 3, 'blocks ' + JSON.stringify(blocks.map((b) => b.type)));

const docx = makeDocx(title, text);
assert(docx[0] === 0x50 && docx[1] === 0x4b, 'docx is a zip');
writeFileSync(`${out}/export.docx`, docx);
const pdf = makePdf(title, text, jsPDF);
assert(new TextDecoder().decode(pdf.slice(0, 5)) === '%PDF-', 'pdf header');
writeFileSync(`${out}/export.pdf`, pdf);
assert(pdfSafe('Café “quoted” – naïve') && !pdfSafe('عربي') && !pdfSafe('中文'), 'pdfSafe');

const refs = parseReferences(text);
assert(refs.length === 2 && refs[0].doi === '10.1016/j.jhin.2020.01.002' && /Antimicrobial stewardship/.test(refs[1].title), 'refs ' + JSON.stringify(refs));
assert(jatsToText('<body><p>A &amp; B</p></body>') === 'A & B', 'jats');
const J = (o) => ({ ok: true, status: 200, json: async () => o, headers: { get: () => 'application/json' } });
const fake = async (url) => {
  if (url.includes('/works/doi:')) return J({ id: 'https://openalex.org/W1', title: 'Carbapenem resistance in intensive care units: a cohort study', publication_year: 2020, abstract_inverted_index: { Carbapenem: [0], resistance: [1] }, ids: { pmcid: 'PMC1' } });
  if (url.includes('europepmc')) return { ok: true, status: 200, text: async () => `<body><p>${'Surveillance data show a steady rise. '.repeat(60)}</p></body>` };
  if (url.includes('search=')) return J({ results: [{ id: 'https://openalex.org/W9', title: 'Something unrelated entirely', publication_year: 2001 }] });
  return { ok: false, status: 404 };
};
const r = await fetchReferences(refs, { fetchFn: fake });
assert(r.docs.length === 1 && r.docs[0].access === 'full text (Europe PMC)' && r.docs[0].meta.refNo === 1, 'fetch ' + JSON.stringify(r.results.map((x) => x.access || 'nf')));
assert(r.results[1].notFound, 'unrelated title is rejected');
console.log('EXPORT OK');
