// Builds the shared web core into dist/web, then copies it into each platform shell.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const out = 'dist/web';
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/vendor`, { recursive: true });
cpSync('web', out, { recursive: true });
cpSync('node_modules/pdfjs-dist/build/pdf.min.js', `${out}/vendor/pdf.min.js`);
cpSync('node_modules/pdfjs-dist/build/pdf.worker.min.js', `${out}/vendor/pdf.worker.min.js`);
cpSync('node_modules/mammoth/mammoth.browser.min.js', `${out}/vendor/mammoth.browser.min.js`);
cpSync('node_modules/jspdf/dist/jspdf.umd.min.js', `${out}/vendor/jspdf.umd.min.js`);
await build({ entryPoints: ['src/app.js'], bundle: true, format: 'iife', target: ['chrome100', 'safari15'], outfile: `${out}/app.js`, minify: true, sourcemap: false, legalComments: 'none', define: { __VERSION__: JSON.stringify(pkg.version) } });

// Hosted web build registers the service worker; packaged shells don't need it.
const html = readFileSync(`${out}/index.html`, 'utf8');
writeFileSync(`${out}/index.html`, html.replace('<script src="app.js"></script>', `<script src="app.js"></script>\n<script src="register-sw.js"></script>`));
writeFileSync(`${out}/register-sw.js`, "if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');\n");

// Platform copies
const targets = { 'desktop/app/web': true, 'extension/web': true, 'android/assets/www': true };
for (const t of Object.keys(targets)) {
  if (!existsSync(t.split('/')[0])) continue;
  rmSync(t, { recursive: true, force: true });
  mkdirSync(t, { recursive: true });
  cpSync(out, t, { recursive: true });
  rmSync(`${t}/sw.js`, { force: true });
  rmSync(`${t}/register-sw.js`, { force: true });
  writeFileSync(`${t}/index.html`, readFileSync(`${t}/index.html`, 'utf8').replace('\n<script src="register-sw.js"></script>', ''));
}
console.log('built', out, 'v' + pkg.version);
