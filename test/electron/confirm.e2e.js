// Electron end-to-end test of the approval popup (lib/confirm.js + ui/confirm.*). Run:
//   node_modules/electron/dist/electron.exe test/electron/confirm.e2e.js
// Drives each popup with sendInputEvent (no OS focus needed) and checks every way out.
const { app, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { confirmSend, handleIpc, openWindows } = require('../../lib/confirm');

app.setPath('userData', path.join(os.tmpdir(), 'wa-connector-e2e'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const details = { chatId: 'x@lid', chatName: 'E2E chat', text: 'hello <b>not html</b>' };

async function popup(opts) {
  const p = confirmSend(details, opts);
  await wait(50);
  const w = openWindows().at(-1);
  await new Promise((r) => (w.webContents.isLoading() ? w.webContents.once('did-finish-load', r) : r()));
  await wait(150); // confirm.js awaits confirm.get
  return { p, w, js: (s) => w.webContents.executeJavaScript(s) };
}
// A real key press is keyDown, char, keyUp; buttons activate on the char event for Enter.
const key = (w, keyCode) => { for (const type of ['keyDown', 'char', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode: type === 'char' && keyCode === 'Return' ? '\r' : keyCode }); };
async function clickSend(w) {
  const r = await w.webContents.executeJavaScript(`(() => { const b = document.getElementById('send').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  for (const type of ['mouseDown', 'mouseUp']) w.webContents.sendInputEvent({ type, x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
}

const results = [];
const check = async (name, fn) => { try { await fn(); results.push(`ok   ${name}`); } catch (e) { results.push(`FAIL ${name}: ${e.message}`); process.exitCode = 1; } };

app.whenReady().then(async () => {
  ipcMain.handle('ui', (e, name, args) => { const c = handleIpc(e.sender, name, args); if (!c.handled) throw new Error('forbidden'); return c.value; });

  await check('shows chat and text as text, Send disabled at first', async () => {
    const { p, w, js } = await popup();
    assert.equal(await js(`document.getElementById('chat').textContent`), 'E2E chat');
    assert.equal(await js(`document.getElementById('msg').textContent`), details.text);
    assert.equal(await js(`document.getElementById('msg').querySelector('b')`), null, 'message must not render as HTML');
    assert.equal(await js(`document.getElementById('send').disabled`), true);
    assert.equal(await js(`document.activeElement.id`), 'cancel');
    w.close(); assert.equal(await p, 'cancelled');
  });
  await check('Send click in first second is ignored', async () => {
    const { p, w } = await popup({ timeoutMs: 1500 });
    await clickSend(w);
    assert.equal(await p, 'timed out');
  });
  await check('Send click after one second sends', async () => {
    const { p, w } = await popup();
    await wait(1100); await clickSend(w);
    assert.equal(await p, 'sent');
  });
  await check('Enter on open cancels (focus is on Cancel)', async () => {
    const { p, w, js } = await popup({ timeoutMs: 4000 });
    await wait(1100); assert.equal(await js('document.activeElement.id'), 'cancel'); key(w, 'Return');
    assert.equal(await p, 'cancelled');
  });
  await check('Esc cancels', async () => { const { p, w } = await popup(); key(w, 'Escape'); assert.equal(await p, 'cancelled'); });
  await check('closing the window cancels', async () => { const { p, w } = await popup(); w.close(); assert.equal(await p, 'cancelled'); });
  await check('timeout', async () => { const { p } = await popup({ timeoutMs: 800 }); assert.equal(await p, 'timed out'); });
  await check('popup cannot call other UI functions', async () => {
    const { p, w, js } = await popup();
    await assert.rejects(js(`window.wac.call('settings.set', { killSwitch: false })`), /forbidden/);
    w.close(); await p;
  });

  console.log(results.join('\n'));
  app.exit(process.exitCode || 0);
});
