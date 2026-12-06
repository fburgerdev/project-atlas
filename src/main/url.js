'use strict';
// Turns what was typed into the command bar into an address: a URL as it
// is, a domain with https:// in front, anything else a search.

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HOST_PORT = /^([\w-]+(\.[\w-]+)*|\[[0-9a-f:]+\]):\d+(\/|$)/i;
const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|\d+\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/i;
const DOMAIN = /^([\w-]+\.)+[a-z][a-z0-9-]{1,62}\.?(:\d+)?([/?#]|$)/i;

function searchUrl(query, engine) {
  const template = engine && engine.includes('%s') ? engine : 'https://www.google.com/search?q=%s';
  return template.replace('%s', encodeURIComponent(query));
}

function resolveInput(input, engine) {
  const text = String(input || '').trim();
  if (!text) return null;
  if (/\s/.test(text)) return searchUrl(text, engine);
  if (LOCAL.test(text) || HOST_PORT.test(text)) return 'http://' + text;
  if (SCHEME.test(text)) {
    // "about:blank", "https://x", "file:///c:/x"; but "word:thing" is a search
    if (/^(https?|file|about|data|chrome|view-source|mailto):/i.test(text)) return text;
    return searchUrl(text, engine);
  }
  if (DOMAIN.test(text)) return 'https://' + text;
  return searchUrl(text, engine);
}

// A short form of a URL for the sidebar: host and path, no scheme or "www."
function displayUrl(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return url;
    const path = u.pathname === '/' ? '' : u.pathname;
    return u.host.replace(/^www\./, '') + path + u.search;
  } catch {
    return url;
  }
}

module.exports = { resolveInput, searchUrl, displayUrl };
