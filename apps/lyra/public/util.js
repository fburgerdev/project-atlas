// Small helpers shared by the page's modules.
export const $ = id => document.getElementById(id);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const mmss = ms => { const s = Math.max(0, Math.round((ms || 0) / 1000)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`; };
export const icon = (name, fill = false, size) => `<svg class="i${fill ? ' fill' : ''}"${size ? ` style="width:${size}px;height:${size}px"` : ''}><use href="#i-${name}"/></svg>`;

export async function api(path, body, method) {
  const r = await fetch(path, body === undefined && !method ? {} : { method: method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}

// The Lyra logo, top left on each main screen; it opens Settings.
export const logo = () => '<button class="logo" data-settings aria-label="Settings"><img src="/icon.svg" alt=""></button>';

let toastTimer;
export function toast(msg, ms = 2200) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

// /api/status, shared and cached for a few seconds.
let statusCache = null, statusAt = 0, statusLoading = null;
export async function getStatus(fresh = false) {
  if (!fresh && statusCache && Date.now() - statusAt < 5000) return statusCache;
  statusLoading ||= api('/api/status').then(s => { statusCache = s; statusAt = Date.now(); return s; }).finally(() => { statusLoading = null; });
  return statusLoading;
}
export const cachedStatus = () => statusCache;

export const store = {
  get(key, fallback = null) { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } },
};
// What the page shows (lists hidden or reordered on the Music screen, the shuffle button),
// kept on the Pi so phone and laptop agree, and on the phone so it is there at once.
let prefsCache = store.get('echo.prefs', {});
export const prefs = () => prefsCache;
let prefRevision = 0, savingPrefs = Promise.resolve();
export async function loadPrefs() {
  const revision = prefRevision;
  try {
    const latest = await api('/api/prefs');
    if (revision === prefRevision) { prefsCache = latest; store.set('echo.prefs',prefsCache); }
  } catch { /* keep the stored ones */ }
  return prefsCache;
}
export async function savePrefs(patch) {
  prefsCache = { ...prefsCache, ...patch };
  store.set('echo.prefs', prefsCache);
  const revision = ++prefRevision;
  savingPrefs = savingPrefs.then(async () => {
    try {
      const latest = await api('/api/prefs',patch);
      if (revision === prefRevision) { prefsCache = latest; store.set('echo.prefs',prefsCache); }
    } catch (e) { toast(e.message); }
  });
  await savingPrefs;
  return prefsCache;
}