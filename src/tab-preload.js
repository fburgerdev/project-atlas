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
