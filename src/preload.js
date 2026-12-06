'use strict';
// The bridge for the browser's own pages (sidebar and overlay). Web pages in
// tabs get no preload and no access to it.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  send: (type, payload) => ipcRenderer.send('action', type, payload),
  initial: () => ipcRenderer.invoke('initial'),
  suggest: (text) => ipcRenderer.invoke('suggest', text),
  on: (channel, fn) => {
    if (!['state', 'toast', 'rename-space', 'open', 'found'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
