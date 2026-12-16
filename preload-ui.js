// Preload for WA Connector's own windows (settings, approval popup). Exposes one call into main.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wac', { call: (name, args) => ipcRenderer.invoke('ui', name, args) });
