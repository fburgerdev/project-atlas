'use strict';
// Saving and filling logins: what the tab script reports, the "Save password?" bar,
// and the Passwords panel. A page only ever gets the logins of its own site, judged
// from the address Chromium reports for it; the panel's calls are answered only for
// the browser's own overlay page.

const fs = require('node:fs');
const { hostOf, baseDomain } = require('./passwords');

function createLogins(ctx) {
  const { store, ipcMain, clipboard, dialog, getWin, getState, changed, openOverlay, closeOverlay, isOverlay, toast } = ctx;
  const seenUsernames = new Map(); // site -> { username, at }, from the first step of two-step logins
  let pending = null; // the login waiting for an answer in the bar

  const pageUrl = (e) => (e.senderFrame && e.senderFrame.url) || e.sender.getURL();
  const never = () => getState().settings.neverSavePasswords || [];

  ipcMain.handle('pw:autofill', (e) => {
    const [login] = store.forUrl(pageUrl(e));
    if (!login) return null;
    store.markUsed(login.id);
    return { username: login.username, password: login.password };
  });

  ipcMain.on('pw:username', (e, username) => {
    const host = hostOf(pageUrl(e));
    if (host && typeof username === 'string' && username) seenUsernames.set(baseDomain(host), { username: username.slice(0, 200), at: Date.now() });
  });

  ipcMain.on('pw:submitted', (e, data) => {
    if (store.state !== 'ready' || !data || typeof data.password !== 'string' || !data.password) return;
    const url = pageUrl(e);
    const host = hostOf(url);
    if (!host || never().includes(host)) return;
    let username = typeof data.username === 'string' ? data.username.slice(0, 200) : '';
    if (!username) {
      const seen = seenUsernames.get(baseDomain(host));
      if (seen && Date.now() - seen.at < 10 * 60e3) username = seen.username;
    }
    const kind = store.check(url, username, data.password);
    if (kind === 'same') return;
    pending = { url, host, username, password: data.password, kind };
    openOverlay('save-password', { host, username, update: kind === 'update' });
  });

  // Only the overlay page may list logins or see a password.
  ipcMain.handle('pw:list', (e) => {
    if (!isOverlay(e.sender)) return null;
    return { status: store.status(), entries: store.list() };
  });
  ipcMain.handle('pw:reveal', (e, id) => {
    if (!isOverlay(e.sender)) return null;
    const login = store.get(id);
    return login ? login.password : null;
  });

  async function saveStore() {
    try {
      await store.save();
      changed();
      return true;
    } catch (err) {
      toast(`Logins not saved: ${err.message}`);
      return false;
    }
  }

  const actions = {
    pwAnswer: async ({ choice }) => {
      const p = pending;
      pending = null;
      closeOverlay();
      if (!p) return;
      if (choice === 'save') {
        store.add(p);
        if (await saveStore()) toast(p.kind === 'update' ? `Password updated for ${p.host}` : `Login saved for ${p.host}`);
      } else if (choice === 'never') {
        const s = getState().settings;
        s.neverSavePasswords = [...new Set([...(s.neverSavePasswords || []), p.host])];
        changed();
      }
    },
    pwCopy: ({ id, field }) => {
      const login = store.get(id);
      if (!login) return;
      clipboard.writeText(field === 'username' ? login.username : login.password);
      toast(field === 'username' ? 'Username copied' : 'Password copied');
      if (field !== 'username') {
        // A copied password does not stay on the clipboard.
        const copied = login.password;
        setTimeout(() => { if (clipboard.readText() === copied) clipboard.clear(); }, 30000);
      }
    },
    pwDelete: async ({ id }) => {
      if (store.remove(id) && (await saveStore())) toast('Login deleted');
    },
    pwImport: async () => {
      if (store.state !== 'ready') return toast('Logins are locked: the age key is missing.');
      const { canceled, filePaths } = await dialog.showOpenDialog(getWin(), {
        title: 'Import passwords (CSV from Chrome, Dia or Edge)',
        filters: [{ name: 'CSV', extensions: ['csv'] }],
        properties: ['openFile'],
      });
      if (canceled || !filePaths[0]) return;
      const c = store.importCsv(fs.readFileSync(filePaths[0], 'utf8'));
      if (await saveStore()) toast(`Imported ${c.added} logins, updated ${c.updated}. You can delete the CSV now.`);
    },
    pwUnlock: async () => {
      await store.load();
      changed();
    },
  };

  // The "Fill login" entries of the right-click menu on a field.
  function menuItems(wc, url) {
    const logins = store.forUrl(url);
    if (!logins.length) return [];
    return [{
      label: 'Fill login',
      submenu: logins.slice(0, 12).map((l) => ({
        label: l.username || '(no username)',
        click: () => {
          store.markUsed(l.id);
          wc.send('pw:fill', { username: l.username, password: l.password });
        },
      })),
    }];
  }

  return { actions, menuItems };
}

module.exports = { createLogins };
