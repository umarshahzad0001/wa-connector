// Approval popup for one send. confirmSend() resolves 'sent' (user clicked Send), 'cancelled' or 'timed out'.
// details: { chatId, chatName, text } or { chatId, chatName, file, size, caption, preview }
const { BrowserWindow } = require('electron');
const path = require('node:path');

// MCP clients built on the SDK give up on a tool call after 60 s, so the popup must answer before that.
const DEFAULT_MS = 50e3;
const open = new Map(); // webContents.id -> { details, finish }
const prefs = { preload: path.join(__dirname, '..', 'preload-ui.js'), contextIsolation: true, sandbox: true, nodeIntegration: false };

function confirmSend(details, { timeoutMs = DEFAULT_MS } = {}) {
  return new Promise((resolve) => {
    const w = new BrowserWindow({ width: 480, height: 420, title: 'Claude wants to send a WhatsApp message', alwaysOnTop: true,
      minimizable: false, maximizable: false, webPreferences: prefs });
    w.setMenu(null);
    const id = w.webContents.id;
    let done = false;
    const finish = (result) => {
      if (done) return; done = true;
      clearTimeout(timer); open.delete(id); resolve(result);
      if (!w.isDestroyed()) w.close();
    };
    const timer = setTimeout(() => finish('timed out'), timeoutMs);
    open.set(id, { details: { ...details, deadline: Date.now() + timeoutMs }, finish, window: w });
    w.on('closed', () => finish('cancelled'));
    w.loadFile(path.join(__dirname, '..', 'ui', 'confirm.html'));
    w.show(); w.focus();
  });
}

// For the 'ui' IPC handler: returns { handled, value } when the sender is an approval popup.
// A popup may only read its own details and answer.
function handleIpc(sender, name, args) {
  const c = open.get(sender.id);
  if (!c) return { handled: false };
  if (name === 'confirm.get') return { handled: true, value: c.details };
  if (name === 'confirm.answer') { c.finish(args?.ok ? 'sent' : 'cancelled'); return { handled: true, value: true }; }
  throw new Error('forbidden');
}

const openWindows = () => [...open.values()].map((c) => c.window); // for tests

module.exports = { confirmSend, handleIpc, openWindows };
