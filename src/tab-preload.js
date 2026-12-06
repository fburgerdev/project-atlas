'use strict';
// Runs in every tab, in an isolated world the page cannot reach. It does two things
// with login forms: notices a login being sent (to offer saving it) and fills a saved
// login in. The main process decides which logins a page may get, from the page's own
// address, never from what this script claims.

const { ipcRenderer } = require('electron');

const shown = (el) => !!el && !el.disabled && el.getClientRects().length > 0;
const TEXTISH = new Set(['text', 'email', 'tel', '']);

function passwordFields() {
  return [...document.querySelectorAll('input[type="password"]')].filter(shown);
}

function usernameFieldFor(pw) {
  const scope = (pw && pw.form) || document;
  const inputs = [...scope.querySelectorAll('input')].filter(shown);
  const i = pw ? inputs.indexOf(pw) : inputs.length;
  for (let j = i - 1; j >= 0; j--) {
    if (TEXTISH.has((inputs[j].type || '').toLowerCase())) return inputs[j];
  }
  return [...document.querySelectorAll('input[autocomplete~="username"], input[type="email"], input[name*="user" i], input[name*="email" i], input[name*="login" i], input[id*="user" i], input[id*="email" i]')].find(shown) || null;
}

// Sets a value so that frameworks (React, Vue, Angular) notice it.
function setValue(el, value) {
  if (!el || el.value === value) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  el.focus();
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

// ---- filling ----

const filled = new WeakSet();
let asked = false;

async function autofill() {
  const pws = passwordFields().filter((p) => !filled.has(p) && !p.value);
  const lone = pws.length ? null : usernameFieldFor(null);
  if (!pws.length && !(lone && lone.matches('input[autocomplete~="username"], input[type="email"]') && !lone.value && !filled.has(lone))) return;
  if (asked) return;
  asked = true;
  let login;
  try {
    login = await ipcRenderer.invoke('pw:autofill');
  } finally {
    asked = false;
  }
  if (!login) return;
  if (!pws.length) {
    filled.add(lone);
    setValue(lone, login.username);
    return;
  }
  for (const pw of pws) {
    filled.add(pw);
    const user = usernameFieldFor(pw);
    if (user && !user.value && login.username) setValue(user, login.username);
    setValue(pw, login.password);
  }
}

// Filling a chosen login, from the right-click menu.
ipcRenderer.on('pw:fill', (_e, login) => {
  const pw = passwordFields()[0];
  const user = usernameFieldFor(pw || null);
  if (user && login.username) setValue(user, login.username);
  if (pw) setValue(pw, login.password);
});

// ---- noticing a login ----

let lastSent = 0;
function capture() {
  const pw = passwordFields().find((p) => p.value);
  if (!pw) {
    // The first step of a two-step login (Google, Microsoft): remember the username.
    const user = usernameFieldFor(null);
    if (user && user.value && user.matches('input[autocomplete~="username"], input[type="email"], input[name*="user" i], input[name*="email" i], input[name*="login" i], input[id*="user" i], input[id*="email" i]')) {
      ipcRenderer.send('pw:username', user.value.trim());
    }
    return;
  }
  // A sign-up or password change form has several password fields; take the last one.
  const all = passwordFields().filter((p) => p.value);
  const password = all[all.length - 1].value;
  const user = usernameFieldFor(pw);
  const now = Date.now();
  if (now - lastSent < 1500) return;
  lastSent = now;
  ipcRenderer.send('pw:submitted', { username: user ? user.value.trim() : '', password });
}

document.addEventListener('submit', capture, true);
document.addEventListener('click', (e) => {
  const b = e.target instanceof Element && e.target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
  if (b) capture();
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target instanceof HTMLInputElement) capture();
}, true);

// ---- watching for login forms ----

let timer = null;
const soon = () => {
  clearTimeout(timer);
  timer = setTimeout(autofill, 250);
};
window.addEventListener('DOMContentLoaded', () => {
  soon();
  new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true });
});

// ---- looking like a complete Chrome ----
// Plain Electron leaves window.chrome empty, which bot filters (Akamai, Cloudflare)
// read as headless Chromium, the kind scrapers use. Real Chrome fills it with app,
// csi and loadTimes, in every frame; this does the same in the page's own world.
try {
  require('electron').contextBridge.executeInMainWorld({
    func: () => {
      const fill = (w) => {
        try {
          if (!w) return;
          // a new blank frame of this page has none at all
          if (!w.chrome) w.chrome = {};
          if (w.chrome.app) return;
          const c = w.chrome;
          c.app = {
            isInstalled: false,
            InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
            RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
            getDetails() { return null; },
            getIsInstalled() { return false; },
            runningState() { return 'cannot_run'; },
          };
          c.csi = function csi() {
            const t = w.performance.timing;
            return { startE: t.navigationStart, onloadT: t.loadEventEnd, pageT: w.performance.now(), tran: 15 };
          };
          c.loadTimes = function loadTimes() {
            const t = w.performance.timing;
            const nav = w.performance.getEntriesByType('navigation')[0] || {};
            const proto = nav.nextHopProtocol || 'http/1.1';
            return {
              requestTime: t.navigationStart / 1000,
              startLoadTime: t.navigationStart / 1000,
              commitLoadTime: t.responseStart / 1000,
              finishDocumentLoadTime: t.domContentLoadedEventEnd / 1000,
              finishLoadTime: t.loadEventEnd / 1000,
              firstPaintTime: t.responseEnd / 1000,
              firstPaintAfterLoadTime: 0,
              navigationType: 'Other',
              wasFetchedViaSpdy: proto === 'h2',
              wasNpnNegotiated: proto !== 'http/1.1',
              npnNegotiatedProtocol: proto,
              wasAlternateProtocolAvailable: false,
              connectionInfo: proto,
            };
          };
        } catch {
          // a frame of another site: not ours to touch
        }
      };
      fill(window);
      const frameWindow = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
        ...frameWindow,
        get() {
          const w = frameWindow.get.call(this);
          fill(w);
          return w;
        },
      });
    },
  });
} catch {
  // an Electron without executeInMainWorld: pages just see the plain object
}
