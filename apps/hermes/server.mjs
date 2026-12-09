// Hermes: reads and sorts Florian's Gmail and WhatsApp and shows what it read.
// Google and Claude come from Atlas (lib/atlas-connect.mjs); the look from lib-ui.

import http from 'node:http';
import { createOutlook } from './lib/outlook.mjs';
import { readFile } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as gmail from './lib/gmail.mjs';
import { aiSort, aiAsks, aiAvailable } from './lib/ai.mjs';
import { loadBrain } from './lib/brain.mjs';
import { openStore, syncOnce, sortChats, acknowledge, view, handoffList, markHanded, waitingOpen, waitingDone } from './lib/sync.mjs';
import { openChats, addMessage, conversationText, exactMessage, since as chatsSince, prune as pruneChats } from './lib/chats.mjs';
import { extractCode, CATEGORIES } from './lib/classify.mjs';
import { connection } from './lib/atlas-connect.mjs';
import { createWhatsApp } from './lib/whatsapp.mjs';
import * as mail from './lib/mailread.mjs';
import { readEvidence } from './lib/evidence.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || process.env.HERMES_PORT || 4950);
const HOST = process.env.HOST || '127.0.0.1';
const DATA = process.env.HERMES_DATA || path.join(os.homedir(), '.local', 'share', 'hermes');
// The brain from Atlas ({brain}: apps/mnemo in the data home once Atlas has brain: "mnemo"); run
// without Atlas, Hestia's old clone of fburgerdev/brain.
const BRAIN = process.env.HERMES_BRAIN || path.join(os.homedir(), '.local', 'share', 'app-ai', 'brain');
const EVERY_MIN = Number(process.env.HERMES_EVERY_MIN || 5);
const TOKENS_CACHE = path.join(DATA, 'tokens.css');
const KEY = process.env.HERMES_KEY || '';

const store = openStore(DATA);
const chats = openChats(DATA);
const outlook = createOutlook({ dir: DATA, store, clientId: process.env.HERMES_MICROSOFT_CLIENT_ID || connection('microsoft-client-id')?.key });
const readOriginal = id => id.startsWith('outlook-m-') ? outlook.original(id) : gmail.getMessage(id);
const log = (...a) => console.log(new Date().toISOString(), ...a);

// WhatsApp, receive only; starts once he has linked it (button on the page). Every message
// goes to chats.mjs in full; the settled bursts are sorted by sortWhatsApp below.
const whatsapp = createWhatsApp({
  dir: DATA,
  log,
  onMessage(rec) {
    try { addMessage(store, chats, rec); } catch (e) { log('whatsapp store:', e.message); }
  },
});

let sortingChats = false;
async function sortWhatsApp() {
  if (sortingChats) return;
  sortingChats = true;
  try {
    const ai = aiAvailable();
    await sortChats(store, chats, { ai: ai ? aiSort : null, asks: ai ? aiAsks : null, brain: loadBrain(BRAIN) }, log);
  } catch (e) { log('whatsapp sorting failed:', e.message); }
  finally { sortingChats = false; }
}

let syncing = null;
let nextSync = 0;
async function sync(reason) {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const ai = aiAvailable();
      const deps = { gmail, ai: ai ? aiSort : null, asks: ai ? aiAsks : null, brain: loadBrain(BRAIN) };
      await outlook.sync(deps);
      let r = { unread: 0, added: 0 };
      if (connection('google') || !outlook.status().account) r = await syncOnce(store, deps, log);
      else {
        store.data.lastSync = Date.now();
        store.data.lastError = '';
        store.save();
      }
      pruneChats(chats);
      log(`sync (${reason}): ${r.unread} unread, ${r.added} new`);
    } catch (e) {
      store.data.lastError = e.message;
      store.save();
      log('sync failed:', e.message);
    } finally {
      syncing = null;
      nextSync = Date.now() + EVERY_MIN * 60_000;
    }
  })();
  return syncing;
}

// lib-ui's tokens, fetched at start like Atlas does; the bundled copy as fallback.
if (process.env.HERMES_NO_SYNC !== '1') execFile('gh', ['api', 'repos/fburgerdev/project-atlas/contents/packages/lib-ui/tokens.css', '-H', 'Accept: application/vnd.github.raw'], { timeout: 20_000 }, (err, out) => {
  if (!err && String(out).includes(':root')) { writeFileSync(TOKENS_CACHE, out); log('tokens.css taken from lib-ui'); }
});

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => ok(b)); });

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/api/health') return send(res, 200, { ok: true });
    if (p.startsWith('/api/outlook/')) {
      if (p === '/api/outlook/status') return send(res, 200, outlook.status());
      if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json' ||
          req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Use Hermes Outlook settings.' });
      const { kind, mailbox } = JSON.parse(await readBody(req) || '{}');
      if (p === '/api/outlook/connect') return send(res, 200, await outlook.start(kind));
      if (p === '/api/outlook/finish') return send(res, 200, await outlook.finish());
      if (p === '/api/outlook/add') return send(res, 200, await outlook.add(mailbox));
      if (p === '/api/outlook/remove' && typeof mailbox === 'string' && mailbox) return send(res, 200, await outlook.remove(mailbox));
      if (p === '/api/outlook/disconnect') return send(res, 200, await outlook.remove());
      return send(res, 404, { error: 'Unknown Outlook action.' });
    }
    if (p === '/api/state') {
      return send(res, 200, {
        ...view(store), nextSync, syncing: Boolean(syncing), everyMin: EVERY_MIN, categories: CATEGORIES,
        whatsapp: whatsapp.state(),
        connected: { google: Boolean(connection('google')), ai: aiAvailable(), brain: existsSync(path.join(BRAIN, 'Core')) },
      });
    }
    if (p === '/api/whatsapp/link' && req.method === 'POST') { whatsapp.link(); return send(res, 200, { ok: true }); }
    if (p === '/api/sync' && req.method === 'POST') { await sync('by hand'); return send(res, 200, { ok: true }); }
    if (p === '/api/ack' && req.method === 'POST') {
      let ids; try { ids = JSON.parse(await readBody(req)).ids; } catch { return send(res, 400, { error: 'not JSON' }); }
      if (!Array.isArray(ids)) return send(res, 400, { error: 'ids missing' });
      const done = acknowledge(store, ids.map(String));
      const failed = [];
      for (const id of done.filter((i) => !i.startsWith('wa:') && !i.startsWith('outlook-m-'))) { try { await gmail.markRead(id); } catch (e) { failed.push(id); log('mark read failed:', e.message); } }
      return send(res, 200, { done, failed });
    }
    // Mail for the other apps (Hestia): read live from Gmail, never stored. With HERMES_KEY
    // set, only a caller that sends it in x-hermes-key gets an answer.
    if (p.startsWith('/api/mail/')) {
      if (KEY && req.headers['x-hermes-key'] !== KEY) return send(res, 401, { error: 'Hermes wants its key (x-hermes-key).' });
      const q = url.searchParams;
      if (p === '/api/mail/evidence') {
        if (req.method !== 'GET') return send(res, 405, { error: 'GET required' });
        return send(res, 200, await readEvidence(q, {
          outlook: async ({ messageId, mailbox }) => {
            const m = await outlook.original(messageId, mailbox);
            return { mailbox: m.scope.mailboxKey, conversationId: m.threadId, messageId: m.id,
              text: m.text, from: m.from, to: m.to, date: m.date, subject: m.subject, attachments: m.attachments };
          },
          gmail: ({ messageId }) => mail.readMessage(messageId),
          whatsapp: ({ conversationId, messageId }) => exactMessage(chats, conversationId, messageId),
        }));
      }
      if (p === '/api/mail/whatsapp/message') {
        if (req.method !== 'GET') return send(res, 405, { error: 'GET required' });
        const message = exactMessage(chats, q.get('chat'), q.get('id'));
        return message ? send(res, 200, message) : send(res, 404, { error: 'No such incoming message in this chat' });
      }
      if (p === '/api/mail/changes') {
        if (req.method !== 'GET') return send(res, 405, { error: 'GET required' });
        const since = q.get('since');
        if (!/^\d+$/.test(since || '') || !Number.isSafeInteger(Number(since))) {
          return send(res, 400, { error: 'since must be a nonnegative timestamp in milliseconds' });
        }
        return send(res, 200, store.changesSince(Number(since)));
      }
      if (p === '/api/mail/since') {
        const t = Number(q.get('t'));
        if (!Number.isFinite(t) || t <= 0) return send(res, 400, { error: 't (a moment in ms) missing' });
        return send(res, 200, await mail.since(t));
      }
      if (p === '/api/mail/search') {
        if (!q.get('q')) return send(res, 400, { error: 'q missing' });
        return send(res, 200, await mail.search({ query: q.get('q'), max: q.get('max') }));
      }
      if (p === '/api/mail/handoff') return send(res, 200, handoffList(store, chats));
      // WhatsApp since a moment, for the brain update (chats.mjs: one-to-one in full, groups where it mattered).
      if (p === '/api/mail/whatsapp/since') {
        const t = Number(q.get('t'));
        if (!Number.isFinite(t) || t <= 0) return send(res, 400, { error: 't (a moment in ms) missing' });
        return send(res, 200, { chats: chatsSince(store, chats, t), linked: whatsapp.state().status === 'open' });
      }
      // Waiting For events: rows answered, rows to add. Hestia files them and says done.
      if (p === '/api/mail/waiting') return send(res, 200, waitingOpen(store));
      let mw = /^\/api\/mail\/waiting\/([\w-]+)\/done$/.exec(p);
      if (mw && req.method === 'POST') {
        let body = {}; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'not JSON' }); }
        if (!waitingDone(store, mw[1], body.result)) return send(res, 404, { error: 'no such event' });
        log(`waiting for: ${mw[1]} filed by Hestia (${body.result || 'done'})`);
        return send(res, 200, { ok: true });
      }
      // A WhatsApp item's id is "wa:<id>", sent encoded.
      let mm = /^\/api\/mail\/handoff\/((?:wa:)?[\w-]+)\/taken$/.exec(decodeURIComponent(p));
      if (mm && req.method === 'POST') {
        let body = {}; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'not JSON' }); }
        if (!markHanded(store, mm[1], { thread: body.thread })) return send(res, 404, { error: 'no such item' });
        log(`handoff: ${mm[1]} taken by Hestia${body.thread ? ` (thread ${body.thread})` : ''}`);
        return send(res, 200, { ok: true });
      }
      mm = /^\/api\/mail\/thread\/([\w-]+)$/.exec(p);
      if (mm) return send(res, 200, await mail.readThread({ threadId: mm[1] }));
      mm = /^\/api\/mail\/message\/([\w-]+)$/.exec(p);
      if (mm) {
        if (req.method !== 'GET') return send(res, 405, { error: 'GET required' });
        return send(res, 200, await mail.readMessage(mm[1]));
      }
      mm = /^\/api\/mail\/attachment\/([\w-]+)\/([\w.-]+)$/.exec(p);
      if (mm) return send(res, 200, await mail.attachment({ messageId: mm[1], part: mm[2] }));
      return send(res, 404, { error: 'no such mail route' });
    }
    let m = /^\/api\/code\/([\w-]+)$/.exec(p);
    if (m) {
      // Read live from Gmail, never stored.
      const msg = await readOriginal(m[1]);
      return send(res, 200, { code: extractCode(msg.subject, msg.text) || '' });
    }
    m = /^\/api\/code\/([\w-]+)\/copied$/.exec(p);
    if (m && req.method === 'POST') {
      if (m[1].startsWith('outlook-m-')) { acknowledge(store, [m[1]]); return send(res, 200, { ok: true }); }
      await gmail.trash(m[1]);
      delete store.data.items[m[1]];
      store.save();
      return send(res, 200, { ok: true });
    }
    m = /^\/api\/text\/(wa:[\w-]+)$/.exec(decodeURIComponent(p));
    if (m) {
      const it = store.data.items[m[1]];
      if (!it) return send(res, 404, { error: 'gone' });
      const text = it.chat ? conversationText(chats, it.chat, { mark: it.messages, until: it.date }) : '';
      return send(res, 200, { from: it.fromName, to: '', subject: it.subject, text: text || it.summary, files: [] });
    }
    m = /^\/api\/text\/([\w-]+)$/.exec(p);
    if (m) {
      const msg = await readOriginal(m[1]);
      return send(res, 200, { from: msg.from, to: msg.to, subject: msg.subject, text: msg.text.slice(0, 50_000), files: msg.files });
    }
    if (p === '/tokens.css') {
      const file = existsSync(TOKENS_CACHE) ? TOKENS_CACHE : path.join(PUBLIC, 'tokens.css');
      res.writeHead(200, { 'Content-Type': 'text/css' });
      return res.end(await readFile(file));
    }
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch (e) {
    log('error', p, e.message);
    send(res, e.status || 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  log(`Hermes on http://${HOST}:${PORT}/, sorting every ${EVERY_MIN} min, data in ${DATA}`);
  if (process.env.HERMES_NO_SYNC !== '1') {
    whatsapp.autostart();
    sync('start');
    setInterval(() => { if (Date.now() >= nextSync) sync('timer'); sortWhatsApp(); }, 30_000);
  }
});
