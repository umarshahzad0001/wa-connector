// WA Connector: WhatsApp Web + wa-js, with a local MCP server for Claude (added in Phase 3). See PLAN.md.
const { app, BrowserWindow, Menu, ipcMain, session, shell, dialog, nativeImage, clipboard, Tray, Notification } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { openStore } = require('./lib/store');
const { confirmSend, handleIpc: handleConfirmIpc } = require('./lib/confirm');
const { createTools } = require('./lib/tools');
const { startApi, loadOrCreateCredentials } = require('./lib/api');
const claude = require('./lib/connect');
const { autoUpdater } = require('electron-updater');

// Images for Claude: at most 1600 px on the long side, as JPEG.
function shrinkImage(dataUrl) {
  const img = nativeImage.createFromDataURL(dataUrl);
  const { width, height } = img.getSize();
  if (!width || Math.max(width, height) <= 1600) return dataUrl;
  const k = 1600 / Math.max(width, height);
  return 'data:image/jpeg;base64,' + img.resize({ width: Math.round(width * k), height: Math.round(height * k), quality: 'good' }).toJPEG(80).toString('base64');
}

// Pin userData before anything reads it, so a productName change never moves the WhatsApp login.
app.setPath('userData', path.join(app.getPath('appData'), 'wa-connector'));
if (!app.requestSingleInstanceLock()) { app.quit(); return; }
app.setAppUserModelId('com.waconnector.app');

const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
// The package defines `exports`, so require.resolve() of the dist file throws: read it by path.
const WPP_FILE = path.join(__dirname, 'node_modules/@wppconnect/wa-js/dist/wppconnect-wa.js');
const WPP_CONFIG = {
  deviceName: false, disableGoogleAnalytics: true, googleAnalyticsId: null, googleAnalyticsUserProperty: {},
  poweredBy: null, linkPreviewApiServers: null, sendStatusToDevice: false, syncAllStatus: false,
};

// mode: starting (page loading / QR shown) | ready | logged_out | error
const state = { mode: 'starting', reason: null, self: [], waVersion: null, wppVersion: null };
let win, settingsWin, welcomeWin, store, tray;
let quitting = false; // closing the main window hides it to the tray unless the user chose Quit
const ICON = path.join(__dirname, 'assets', 'icon.ico');

function setMode(mode, reason = null) {
  state.mode = mode; state.reason = reason;
  console.log(`[state] ${mode}${reason ? ': ' + reason : ''}`);
  if (store) buildTray(!!store.get().killSwitch);
  if (win && !win.isDestroyed()) win.setTitle(`WA Connector — ${mode === 'ready' ? 'ready' : mode.replace('_', ' ')}${reason ? ` (${reason})` : ''}`);
}

// ---------- request/response with bridge.js ----------
const pending = new Map();
let rpcSeq = 0;
function rpc(fn, args = [], timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const reqId = ++rpcSeq;
    const timer = setTimeout(() => { pending.delete(reqId); reject(new Error('WhatsApp did not answer in time')); }, timeoutMs);
    pending.set(reqId, { resolve, reject, timer });
    win.webContents.send('cmd', { reqId, fn, args });
  });
}

function handleWa(type, data) {
  if (type === 'rpc_result') {
    const p = pending.get(data?.reqId);
    if (!p) return;
    pending.delete(data.reqId); clearTimeout(p.timer);
    return data.ok ? p.resolve(data.value) : p.reject(new Error(data.error));
  }
  if (type === 'ready') {
    Object.assign(state, { self: data.self, waVersion: data.waVersion, wppVersion: data.wppVersion });
    return setMode('ready', null);
  }
  if (type === 'logout') { showWin(); return setMode('logged_out', 'Scan the QR code to link again'); } // the QR code needs the window
  if (type === 'error') return setMode('error', String(data));
}

// WhatsApp Web reloads itself (once after linking, and on logout), so inject on every load.
async function onWaLoad() {
  const wc = win.webContents;
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('WhatsApp Web reloaded')); }
  pending.clear();
  setMode('starting', 'Waiting for WhatsApp (scan the QR code if shown)');
  try {
    await wc.executeJavaScript(`window.WPPConfig = ${JSON.stringify(WPP_CONFIG)}; 0`);
    await wc.executeJavaScript(fs.readFileSync(WPP_FILE, 'utf8') + '\n;0');
    await wc.executeJavaScript(fs.readFileSync(path.join(__dirname, 'bridge.js'), 'utf8') + '\n;0');
  } catch (e) {
    setMode('error', 'Injection failed: ' + e.message);
  }
}

const showWin = () => { if (win) { win.show(); win.focus(); } };
app.on('second-instance', showWin);
app.on('before-quit', () => { quitting = true; });

// ---------- start at login (hidden in the tray) ----------
// In development the login item runs electron with this folder, so it can be tried before packaging.
const loginItem = () => ({ path: process.execPath, args: [...(app.isPackaged ? [] : [app.getAppPath()]), '--hidden'] });
const startsAtLogin = () => app.getLoginItemSettings(loginItem()).openAtLogin;

// ---------- auto-update from public GitHub releases ----------
const upd = { status: 'idle', version: null };
function setupUpdater() {
  if (!app.isPackaged) return; // dev builds have no app-update.yml
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableDifferentialDownload = true; // blockmap downloads stalled in WA Desk
  const logFile = path.join(app.getPath('userData'), 'updater.log');
  const w = (lvl) => (m) => fs.appendFile(logFile, `${new Date().toISOString()} [${lvl}] ${m}\n`, () => {});
  autoUpdater.logger = { info: w('info'), warn: w('warn'), error: w('error'), debug: () => {} };
  autoUpdater.on('update-available', (i) => { upd.status = 'downloading'; upd.version = i.version; buildMenus(); });
  autoUpdater.on('update-not-available', () => { upd.status = 'current'; buildMenus(); });
  // A repo with no published release yet is not a failure for the user: there is simply nothing newer.
  autoUpdater.on('error', (e) => { upd.status = /No published versions/.test(e?.message) ? 'current' : 'error'; buildMenus(); });
  autoUpdater.on('update-downloaded', (i) => {
    upd.status = 'ready'; upd.version = i.version; buildMenus();
    const n = new Notification({ title: 'WA Connector update ready', body: `Version ${i.version} is downloaded. Click to restart now, or it installs when you quit.`, icon: ICON });
    n.on('click', () => { quitting = true; autoUpdater.quitAndInstall(true, true); });
    n.show();
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {}); // failures arrive on 'error'
  check(); setInterval(check, 6 * 3600e3);
}
const updateLabel = () => ({ idle: 'Check for updates', current: 'Up to date: check again', downloading: `Downloading ${upd.version}…`, error: 'Update check failed: try again', ready: `Restart to install ${upd.version}` })[upd.status];
const updateClick = () => { if (upd.status === 'ready') { quitting = true; autoUpdater.quitAndInstall(true, true); } else if (app.isPackaged) autoUpdater.checkForUpdates().catch(() => {}); };

// ---------- WA Connector's own windows ----------
const uiPrefs = { preload: path.join(__dirname, 'preload-ui.js'), contextIsolation: true, sandbox: true, nodeIntegration: false };

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) return settingsWin.focus();
  settingsWin = new BrowserWindow({ width: 820, height: 700, title: 'WA Connector settings', parent: win, webPreferences: uiPrefs });
  settingsWin.setMenu(null);
  settingsWin.loadFile(path.join(__dirname, 'ui', 'settings.html'));
}

// First run: the risks must be accepted before WhatsApp is opened. Resolves once accepted; quits on decline.
function showWelcome() {
  return new Promise((resolve) => {
    welcomeWin = new BrowserWindow({ width: 680, height: 600, title: 'Welcome to WA Connector', webPreferences: uiPrefs });
    welcomeWin.setMenu(null);
    welcomeWin.loadFile(path.join(__dirname, 'ui', 'welcome.html'));
    welcomeWin.on('closed', () => { welcomeWin = null; if (!store.get().accepted) app.quit(); });
    welcome.done = resolve;
  });
}
const welcome = {
  'welcome.accept': () => { store.set({ accepted: { at: new Date().toISOString(), version: app.getVersion() } }); welcome.done(); welcomeWin?.close(); },
  'welcome.decline': () => app.quit(),
};

const claudeEntry = () => claude.serverEntry({ packaged: app.isPackaged, execPath: process.execPath, resourcesPath: process.resourcesPath, appDir: __dirname });

async function listChats() { return state.mode === 'ready' ? rpc('listChats') : []; }

const ui = {
  'settings.get': async () => ({ settings: store.get(), chats: await listChats().catch(() => []), log: store.readLog(), state: { mode: state.mode, reason: state.reason } }),
  'settings.setChat': ({ id, rule }) => {
    if (!['hidden', 'read', 'send'].includes(rule?.access)) throw new Error('bad access level');
    return store.setChat(String(id), { access: rule.access, confirm: rule.confirm !== false });
  },
  'settings.set': (patch) => {
    const allowed = {};
    if ('killSwitch' in patch) allowed.killSwitch = !!patch.killSwitch;
    if (patch.rate) allowed.rate = { perMinute: Math.max(1, patch.rate.perMinute | 0), perHour: Math.max(1, patch.rate.perHour | 0) };
    if ('port' in patch && patch.port >= 1024 && patch.port <= 65535) allowed.port = patch.port | 0;
    const s = store.set(allowed);
    buildMenu();
    return s;
  },
  'claude.status': () => ({ desktop: claude.status(claudeEntry()), code: claude.claudeCodeCommand(claudeEntry()) }),
  'claude.connect': () => { claude.connect(claudeEntry()); return ui['claude.status'](); },
  'claude.diagnose': async () => {
    const claudeExe = await new Promise((r) => require('node:child_process').execFile('powershell.exe', ['-NoProfile', '-Command', '(Get-Process claude -ErrorAction SilentlyContinue | Select-Object -First 1).Path'], { windowsHide: true, timeout: 10e3 }, (_e, out) => r(String(out || '').trim() || null)));
    return `WA Connector ${app.getVersion()}\n` + claude.diagnose(claudeEntry(), { claudeExe });
  },
  'claude.copyText': ({ text }) => { clipboard.writeText(String(text)); return true; },
  'claude.copyCode': () => { clipboard.writeText(claude.claudeCodeCommand(claudeEntry())); return true; },
  'settings.pickOutbox': async () => {
    const r = await dialog.showOpenDialog(settingsWin, { title: 'Choose the outbox folder', properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? store.get() : store.set({ outbox: r.filePaths[0] });
  },
};

function buildMenu() { buildMenus(); }
function buildMenus() {
  const kill = !!store.get().killSwitch;
  buildTray(kill);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'WA Connector', submenu: [
      { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: openSettings },
      { label: 'Kill switch (block all sends)', type: 'checkbox', checked: kill, click: () => ui['settings.set']({ killSwitch: !kill }) },
      { label: 'Reload WhatsApp', click: () => win.webContents.reload() },
      ...(app.isPackaged ? [] : [{ label: 'Test approval popup', accelerator: 'CmdOrCtrl+Shift+T', click: async () => {
        try { console.log('[confirm test]', await confirmSend({ chatId: 'test@lid', chatName: 'Test chat', text: 'Hello from the approval popup test.\nNothing is sent.' })); }
        catch (e) { console.error('[confirm test] error', e); }
      } }]),
      { label: 'Start at login', type: 'checkbox', checked: startsAtLogin(), click: (i) => app.setLoginItemSettings({ ...loginItem(), openAtLogin: i.checked }) },
      { label: updateLabel(), enabled: app.isPackaged && upd.status !== 'downloading', click: updateClick },
      { type: 'separator' },
      { role: 'quit' },
    ] },
  ]));
}

function buildTray(kill) {
  if (!tray) return;
  tray.setToolTip(`WA Connector — ${state.mode === 'ready' ? 'ready' : state.mode.replace('_', ' ')}${kill ? ' · sending blocked' : ''}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open WhatsApp', click: showWin },
    { label: 'Settings…', click: () => { showWin(); openSettings(); } },
    { label: 'Kill switch (block all sends)', type: 'checkbox', checked: kill, click: () => ui['settings.set']({ killSwitch: !kill }) },
    { label: 'Start at login', type: 'checkbox', checked: startsAtLogin(), click: (i) => { app.setLoginItemSettings({ ...loginItem(), openAtLogin: i.checked }); buildMenus(); } },
    { label: updateLabel(), enabled: app.isPackaged && upd.status !== 'downloading', click: updateClick },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}

app.whenReady().then(async () => {
  store = openStore(app.getPath('userData'));
  const tools = createTools({ rpc, store, state, confirmSend, mediaDir: path.join(app.getPath('userData'), 'media'), shrinkImage });
  const creds = loadOrCreateCredentials(app.getPath('userData'), store.get().port);
  startApi({ port: creds.port, token: creds.token, tools, log: (s) => console.log(s) })
    .then(() => console.log(`[api] listening on 127.0.0.1:${creds.port}`))
    .catch((e) => { console.error(`[api] could not start on port ${creds.port}: ${e.message}`); dialog.showErrorBox('WA Connector', `The local connector could not start on port ${creds.port} (${e.code || e.message}). Pick another port in Settings and restart.`); });
  ipcMain.handle('ui', (e, name, args) => {
    const c = handleConfirmIpc(e.sender, name, args);
    if (c.handled) return c.value;
    if (welcomeWin && e.sender === welcomeWin.webContents && Object.hasOwn(welcome, name)) return welcome[name]();
    if (!settingsWin || settingsWin.isDestroyed() || e.sender !== settingsWin.webContents) throw new Error('forbidden');
    if (!Object.hasOwn(ui, name)) throw new Error('unknown ' + name);
    return ui[name](args || {});
  });
  if (!store.get().accepted) await showWelcome();
  const waSession = session.fromPartition('persist:wa');
  waSession.setUserAgent(UA);
  waSession.webRequest.onBeforeRequest({ urls: ['*://*.google-analytics.com/*', '*://*.googletagmanager.com/*'] }, (_d, cb) => cb({ cancel: true }));

  win = new BrowserWindow({
    width: 1200, height: 850, minWidth: 800, minHeight: 600, title: 'WA Connector', icon: ICON, show: !process.argv.includes('--hidden'),
    webPreferences: { partition: 'persist:wa', preload: path.join(__dirname, 'preload-wa.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } }); // keep running in the tray so Claude can reach WhatsApp
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.on('click', showWin);
  win.on('page-title-updated', (e) => e.preventDefault()); // keep our state title, not WhatsApp's "(1) WhatsApp"
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  ipcMain.on('wa', (e, m) => { if (e.sender === win.webContents) handleWa(m.type, m.data); });
  win.webContents.on('did-finish-load', onWaLoad);
  buildMenu();
  win.loadURL('https://web.whatsapp.com/');
  setupUpdater();
  setMode('starting');
});

app.on('window-all-closed', () => { if (win) app.quit(); }); // before the main window exists, the welcome window decides

module.exports = { state, rpc, confirmSend, getStore: () => store }; // used by the local API in Phase 3
