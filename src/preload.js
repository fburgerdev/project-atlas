'use strict';
// The bridge for the browser's own pages (sidebar and overlay). Web pages in
// tabs get only tab-preload.js, which cannot reach this.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('browser', {
  send: (type, payload) => ipcRenderer.send('action', type, payload),
  initial: () => ipcRenderer.invoke('initial'),
  suggest: (text) => ipcRenderer.invoke('suggest', text),
  // answered only for the overlay page
  logins: () => ipcRenderer.invoke('pw:list'),
  reveal: (id) => ipcRenderer.invoke('pw:reveal', id),
  on: (channel, fn) => {
    if (!['state', 'toast', 'rename-space', 'open', 'found', 'peek-open'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, data) => fn(data));
  },
});
