// Isolated world for the WhatsApp view: relays bridge.js messages to main and main's commands to bridge.js.
const { ipcRenderer } = require('electron');

window.addEventListener('message', (e) => {
  if (e.source === window && e.data && e.data.__waconnector === true) ipcRenderer.send('wa', { type: e.data.type, data: e.data.data });
});
ipcRenderer.on('cmd', (_e, cmd) => window.postMessage({ __waconnectorCmd: true, ...cmd }, '*'));
