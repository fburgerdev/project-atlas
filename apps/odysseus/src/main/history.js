'use strict';
// Pages visited, newest first, one entry per address, for the command bar.

const {visible,sensitive}=require('./privacy');
const HISTORY_LIMIT = 3000;

function loadHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e) => visible(e) && typeof e.url === 'string').slice(0, HISTORY_LIMIT);
}

function addVisit(history, url, title, now = Date.now()) {
  if (sensitive(url) || !/^https?:/i.test(url)) return;
  const i = history.findIndex((e) => e.url === url);
  const entry = i >= 0 ? history.splice(i, 1)[0] : { url, title: '', visits: 0 };
  entry.visits += 1;
  entry.lastVisit = now;
  if (title) entry.title = title;
  history.unshift(entry);
  if (history.length > HISTORY_LIMIT) history.length = HISTORY_LIMIT;
}

function setTitle(history, url, title) {
  const entry = history.find((e) => e.url === url);
  if (entry && title) entry.title = title;
}

module.exports = { HISTORY_LIMIT, loadHistory, addVisit, setTitle };
