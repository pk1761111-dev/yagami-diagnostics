// YAGAMI AI – Sales & Payment Control: laptop (Windows) app.
// A thin window around the same CRM server the phones use, so all data stays in one place.
const { app, BrowserWindow, Menu, ipcMain, shell, net } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { return {}; } };
const writeCfg = (c) => { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(c)); };

let win;

function normalise(raw) {
  let v = String(raw || '').trim().replace(/\/+$/, '');
  if (!v) return null;
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  try { const u = new URL(v); return u.origin; } catch { return null; }
}

function offlinePage(server) {
  const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a1020;color:#e8edf7;font-family:system-ui;text-align:center;padding:24px">
  <div><h2>Server se connect nahi ho paya</h2><p style="color:#8d9bb8">Internet check kariye. Free server so raha ho to 1 minute lag sakta hai.<br>${server}</p>
  <button onclick="location.href='${server}'" style="min-height:48px;padding:0 28px;border:0;border-radius:12px;background:#ffc400;font-weight:700;font-size:16px;cursor:pointer">Dobara try karein</button>
  <p><a href="#" onclick="YG.changeServer();return false" style="color:#8d9bb8">Server link badlein</a></p></div></body>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
}

function openServer() {
  const { server } = readCfg();
  if (!server) return win.loadFile(path.join(__dirname, 'setup.html'));
  win.loadURL(server);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'YAGAMI AI',
    backgroundColor: '#0a1020',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });

  // Links outside the CRM (WhatsApp, phone, websites) open in the normal browser.
  const isOwn = (url) => {
    const { server } = readCfg();
    return url.startsWith('file:') || url.startsWith('data:') || (server && url.startsWith(server));
  };
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!isOwn(url)) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => {
    if (isMain && code !== -3 && readCfg().server && url.startsWith(readCfg().server)) win.loadURL(offlinePage(readCfg().server));
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'YAGAMI', submenu: [
      { label: 'Server link badlein', click: () => { writeCfg({}); openServer(); } },
      { role: 'reload', label: 'Refresh' },
      { type: 'separator' },
      { role: 'zoomIn', label: 'Bada karo' }, { role: 'zoomOut', label: 'Chhota karo' }, { role: 'resetZoom', label: 'Normal size' },
      { type: 'separator' },
      { role: 'quit', label: 'Band karo' },
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ]));

  openServer();
}

ipcMain.handle('yg:save-server', async (_e, raw) => {
  const server = normalise(raw);
  if (!server) return 'Sahi link daaliye, jaise yagami-crm.onrender.com';
  try {
    const res = await net.fetch(server + '/api/health', { signal: AbortSignal.timeout(90_000) });
    const j = await res.json();
    if (!j || j.ok !== true) throw new Error('bad');
  } catch {
    return 'Is link par YAGAMI server nahi mila. Link check kariye.';
  }
  writeCfg({ server });
  openServer();
  return '';
});
ipcMain.on('yg:change-server', () => { writeCfg({}); openServer(); });

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
