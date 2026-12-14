// Paper desktop shell: loads the shared web core from disk. No server, no network except
// the optional open-source search the user turns on in the app.
const { app, BrowserWindow, Menu, shell, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

if (!app.requestSingleInstanceLock()) app.quit();
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 380, minHeight: 500,
    title: 'Paper', backgroundColor: '#f6f1e7',
    icon: path.join(__dirname, 'web', 'icons', 'icon-256.png'),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  win.loadFile(path.join(__dirname, 'web', 'index.html'));
  // Links open in the user's browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  // Ask where to save exported text, library and revised drafts.
  win.webContents.session.on('will-download', (_e, item) => {
    const target = dialog.showSaveDialogSync(win, { defaultPath: path.join(app.getPath('documents'), item.getFilename()) });
    if (target) item.setSavePath(target); else item.cancel();
  });
  win.webContents.on('did-finish-load', () => openFromArgs(process.argv));
}

// "Open with Paper" / drag onto the exe: pass a .txt or .md file's text into the app.
function openFromArgs(argv) {
  const file = argv.slice(1).find((a) => /\.(txt|md)$/i.test(a) && fs.existsSync(a));
  if (!file || !win) return;
  const text = fs.readFileSync(file, 'utf8');
  win.webContents.executeJavaScript(`globalThis.paperReceive(${JSON.stringify(text)}, ${JSON.stringify(path.basename(file).replace(/\.\w+$/, ''))})`).catch(() => {});
}
app.on('second-instance', (_e, argv) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); openFromArgs(argv); } });

const menu = Menu.buildFromTemplate([
  { label: 'File', submenu: [
    { label: 'New check', accelerator: 'CmdOrCtrl+N', click: () => win?.webContents.executeJavaScript("document.querySelector('#newBtn')?.click()") },
    { label: 'Print or save report as PDF', accelerator: 'CmdOrCtrl+P', click: () => win?.webContents.executeJavaScript("document.querySelector('#exportBtn')?.click()") },
    { type: 'separator' }, { role: 'quit' }] },
  { role: 'editMenu' },
  { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
  { label: 'Help', submenu: [{ label: 'About Paper', click: () => win?.webContents.executeJavaScript("document.querySelector('.tab[data-view=about]')?.click()") }] },
]);

app.whenReady().then(() => { Menu.setApplicationMenu(menu); createWindow(); });
app.on('window-all-closed', () => app.quit());
