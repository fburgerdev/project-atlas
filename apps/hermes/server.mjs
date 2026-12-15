import { professionalDigest } from './lib/feed.mjs';
import {suggestedContacts,decideContacts,reviewBatch} from './lib/contact-review.mjs';
import {importPage,progress} from './lib/correspondence.mjs';
import { supervise } from '../atlas/client/supervise.mjs';
// Hermes: reads and sorts Florian's Gmail and WhatsApp and shows what it read.
// Atlas brokers Gmail requests and provides the sorting model connection.

import http from 'node:http';
import { createInspector } from '../../packages/lib-ui/inspector-server.mjs';
import { catalog, match, childrenFor, observe, inspectorRead } from './inspector.mjs';
import { createOutlook } from './lib/outlook.mjs';
import { readFile } from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { verifyActive, currentAccount, readScope, syncScope, withGmail, check, denied, settingsURL } from './lib/gmail-access.mjs';
import * as gmail from './lib/gmail.mjs';
import { createClassifier, aiAvailable, classificationProvider } from './lib/ai.mjs';
import { followEcho } from '../echo-consumers.mjs';
import { directory, collectGmailHistory } from './lib/contacts.mjs';
import { loadBrain } from './lib/brain.mjs';
import { openStore, syncOnce, sortChats, acknowledge, view, handoffList, markHanded, waitingOpen, waitingDone } from './lib/sync.mjs';
import { openChats, addMessage, burstText, conversationText, exactMessage, since as chatsSince } from './lib/chats.mjs';
import { replyContextFor, allowsReply, extractCode, CATEGORIES } from './lib/classify.mjs';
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
const TOKENS_CACHE = path.join(DATA, 'tokens.css');
const KEY = process.env.HERMES_KEY || '';

const store = openStore(DATA);
const chats = openChats(DATA);
const contacts = directory(DATA, BRAIN, store, chats);
const inspector = createInspector({ catalog, directory:DATA, children:childrenFor(async source => {
  if (source === 'whatsapp') return Object.values(chats.data.messages).map(rec => ({
    id:rec.id, chat:rec.chat, subject:chats.data.names[rec.chat] || rec.chatName || rec.chat, summary:rec.text
  }));
  let account;
  if (source === 'gmail') {
    account = await inspectorRead(async () => {
      const current = await currentAccount();
      if (current) await check(syncScope(current));
      return current;
    });
    if (!account) return [];
  }
  return Object.values(store.data.items).filter(item => source === 'gmail' ? item.provider === source && item.account === account : item.source === source || item.provider === source);
}) });
observe(inspector);
const outlook = createOutlook({ dir: DATA, store, clientId: process.env.HERMES_MICROSOFT_CLIENT_ID || connection('microsoft-client-id')?.key });
const otherProvider = item => item?.source === 'whatsapp' || item?.provider === 'outlook' || item?.source === 'outlook';
const visibleTo = (item, account) => otherProvider(item) || Boolean(account && item?.provider === 'gmail' && item.account === account);
async function localMessage(id, action) {
  const item = store.data.items[id];
  if (!item || item.provider !== 'gmail' || !item.account || !item.messageId) throw denied();
  return withGmail(syncScope(item.account), () => action(item.messageId));
}
const readOriginal = id => id.startsWith('outlook-m-') ? outlook.original(id) : localMessage(id, gmail.getMessage);
const log = (...a) => console.log(new Date().toISOString(), ...a);
const classificationStop = new AbortController();
const classifier = createClassifier({ log, signal:classificationStop.signal });
const classification = () => aiAvailable() ? classifier : {};

// WhatsApp, receive only; starts once he has linked it (button on the page). Every message
// goes to chats.mjs in full; the settled bursts are sorted by sortWhatsApp below.
const whatsapp = createWhatsApp({
  chats,
  dir: DATA,
  log,
  onMessage(rec) {
    const start = Date.now();
    try {
      addMessage(store, chats, rec);
      void inspector.record('socket',200,start,{request:rec,response:{stored:true}});
    } catch (e) {
      void inspector.record('socket',503,start,{request:rec,response:{stored:false}});
      log('whatsapp store:', e.message);
    }
  },
});

async function sortWhatsApp() {
  if (!aiAvailable() || !classifier.ready()) return;
  await sortChats(store, chats, { ...classifier, brain: loadBrain(BRAIN, await contacts()) }, log);
}

const echoReview = process.env.HERMES_NO_SYNC !== '1' ? followEcho('hermes',DATA,contacts.correct) : null;
let draining = false;
function beginDrain() {
  draining = true;
  void echoReview?.stop();
}
if (process.send) {
  process.on('message', msg => { if (msg?.atlas === 'drain') beginDrain(); });
  process.once('disconnect', beginDrain);
}
let syncing = null;
async function sync() {
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      const warnings = [];
      try { await echoReview?.run(); }
      catch (error) {
        log('Contact corrections:', error.message);
        warnings.push('Echo contact corrections could not be checked.');
      }
      if (draining) throw Error('Hermes is draining.');
      const deps = { gmail, ...classification(), brain: loadBrain(BRAIN, await contacts()) };
      await outlook.sync({...deps,history:true});
      let r = { unread: 0, added: 0 };
      const account = await currentAccount();
      if (account) r = await withGmail(syncScope(account), async () => {
        try { await collectGmailHistory(store,gmail,account); }
        catch {
          log('Gmail correspondence page deferred');
          warnings.push('Gmail correspondence history was deferred.');
        }
        const scoped = await contacts.forAccount(account);
        const result=await syncOnce(store, { ...deps, account, brain:loadBrain(BRAIN,scoped) }, log);
        try {
          await importPage({root:DATA,provider:'Gmail',account,read:gmail.getMessage,
            records:store.data.gmailHistory?.[account]?.messages || {},verify:verifyActive,save:()=>store.save()});
        } catch {
          log('Gmail body import deferred. Will retry on next sync.');
          warnings.push('Gmail message body import was deferred.');
        }
        return result;
      });
      else {
        store.data.lastSync = Date.now();
        store.data.lastError = '';
        store.save();
      }
      await sortWhatsApp();
      await contacts();
      if (outlook.status().mailboxes.some(box => box.error)) warnings.push('An Outlook mailbox reported a sync error.');
      if(process.env.ATLAS_RETIREMENT_HOME) {
        const {expireMail}=await import('./lib/retention.mjs');
        await expireMail(DATA,store,process.env.ATLAS_RETIREMENT_HOME)
          .catch(()=>log('Mail retention deferred until backup verification.'));
      }
      log(`manual sync: ${r.unread} unread, ${r.added} new`);
      return { ok: true, warnings };
    } catch (e) {
      store.data.lastError = e.message;
      store.save();
      log('sync failed:', e.message);
      throw Object.assign(Error('Hermes sync failed. Check its inbox status.'), {status:503});
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

// lib-ui's tokens, fetched at start like Atlas does; the bundled copy as fallback.
const tokenStart = Date.now();
if (!process.env.ATLAS_INSTANCE && process.env.HERMES_NO_SYNC !== '1') execFile('gh', ['api', 'repos/fburgerdev/project-atlas/contents/packages/lib-ui/tokens.css', '-H', 'Accept: application/vnd.github.raw'], { timeout: 20_000 }, (err, out) => {
  void inspector.record('tokens',err ? 503 : 200,tokenStart,{response:{bytes:Buffer.byteLength(out || '')}});
  if (!err && String(out).includes(':root')) { writeFileSync(TOKENS_CACHE, out); log('tokens.css taken from lib-ui'); }
});

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const send = (res, code, body) => {
  if (res.inspectorPayload) res.inspectorPayload.response = body;
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};
const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => ok(b)); });
async function readJson(req, empty = '') {
  const body = JSON.parse(await readBody(req) || empty);
  if (req.inspectorPayload) req.inspectorPayload.request = body;
  return body;
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    const serviceRequest = ['authorization', 'x-atlas-account', 'x-atlas-delegate', 'x-atlas-athena'].some(h => req.headers[h] !== undefined);
    const operation = match(req.method,p,req.headers);
    if (operation) {
      req.inspectorPayload = res.inspectorPayload = {request:Object.fromEntries(url.searchParams)};
      inspector.incoming(operation,res,res.inspectorPayload);
    }
    // The browser identifies its local UI calls explicitly. A service request with
    // missing credentials must never acquire sync authority on a UI route.
    const localUI = req.headers['x-hermes-ui'] === '1' && !serviceRequest && !req.headers['x-hermes-key'] &&
      req.headers['sec-fetch-site'] !== 'cross-site' &&
      (!req.headers.origin || new URL(req.headers.origin).host === req.headers.host);
    if (serviceRequest && !p.startsWith('/api/mail/') && !decodeURIComponent(p).startsWith('/api/text/wa:')) throw denied();
    if (await inspector.handle(req,res)) return;
    if ((p === '/api/hierarchy' && req.method === 'GET') ||
        (p === '/api/hierarchy/cleanup' && req.method === 'POST')) {
      const port = req.socket.localPort;
      if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
          !['localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port].includes(req.headers.host) ||
          req.headers.origin || req.headers.forwarded || req.headers['x-forwarded-for']) return send(res,403,{error:'Local clients only'});
      if (req.method === 'POST') {
        if (!localUI || req.headers['content-type'] !== 'application/json') throw denied();
        try { return send(res,200,{nodes:await contacts.cleanup(await readJson(req))}); }
        catch (error) { return send(res,409,{error:error.message}); }
      }
      return send(res,200,{ nodes:await contacts() });
    }
    if (p === '/api/health') return send(res, 200, { ok: true });
    if (p.startsWith('/api/outlook/')) {
      if (p === '/api/outlook/status') return send(res, 200, outlook.status());
      if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json' ||
          req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Use Hermes Outlook settings.' });
      const { kind, mailbox } = await readJson(req,'{}');
      if (p === '/api/outlook/connect') return send(res, 200, await outlook.start(kind));
      if (p === '/api/outlook/finish') return send(res, 200, await outlook.finish());
      if (p === '/api/outlook/add') return send(res, 200, await outlook.add(mailbox));
      if (p === '/api/outlook/remove' && typeof mailbox === 'string' && mailbox) return send(res, 200, await outlook.remove(mailbox));
      if (p === '/api/outlook/disconnect') return send(res, 200, await outlook.remove());
      return send(res, 404, { error: 'Unknown Outlook action.' });
    }
    if (p === '/api/state') {
      const account = localUI && await currentAccount().catch(() => null);
      const allowed = account && await check(syncScope(account)).then(() => true, () => false);
      return send(res, 200, {
        ...view(store, item => visibleTo(item, allowed && account)),
        ...(localUI && {history:progress([...Object.values(store.data.outlookHistory || {}),
          ...Object.values(allowed && store.data.gmailHistory?.[account]?.messages || {})])}),
        spam: allowed && store.data.spamAccount === account ? store.data.spam : 0, syncing: Boolean(syncing), categories: CATEGORIES,
        whatsapp: whatsapp.state(),
        classification: classifier.status(),
        classificationProvider: classificationProvider(),
        connected: { google: Boolean(allowed), ai: aiAvailable(), brain: existsSync(path.join(BRAIN, 'Core')) },
      });
    }
    if (p === '/api/whatsapp/link' && req.method === 'POST') { whatsapp.link(); return send(res, 200, { ok: true }); }
    if (p === '/api/sync' && req.method === 'POST') {
      if (!localUI || req.headers['content-type']?.split(';')[0] !== 'application/json') throw denied();
      return send(res, 200, await sync());
    }
    if (p === '/api/ack' && req.method === 'POST') {
      let ids; try { ids = (await readJson(req)).ids; } catch { return send(res, 400, { error: 'not JSON' }); }
      if (!Array.isArray(ids)) return send(res, 400, { error: 'ids missing' });
      const marked = [], failed = [];
      for (const id of ids.map(String)) {
        const item = store.data.items[id];
        if (!item || item.state !== 'new') continue;
        if (!otherProvider(item)) {
          if (!localUI) { failed.push(id); continue; }
          try { await localMessage(id, gmail.markRead); } catch { failed.push(id); continue; }
        }
        marked.push(id);
      }
      const done = acknowledge(store, marked);
      return send(res, 200, { done, failed });
    }
    // Mail for the other apps (Hestia): read live from Gmail, never stored. With HERMES_KEY
    // set, only a caller that sends it in x-hermes-key gets an answer.
    if (p.startsWith('/api/mail/')) {
      if (KEY && req.headers['x-hermes-key'] !== KEY) return send(res, 401, { error: 'Hermes wants its key (x-hermes-key).' });
      const q = url.searchParams;
      const athenaKey = req.headers['x-atlas-athena'];
      if (req.headers['x-atlas-delegate'] !== undefined) throw denied();
      let scope = readScope(req.headers);
      if (athenaKey !== undefined) {
        if (req.headers.authorization !== undefined || req.headers['x-atlas-account'] !== undefined ||
            !(req.method === 'GET' && ['/api/mail/changes', '/api/mail/evidence', '/api/mail/waiting'].includes(p)) &&
            !(req.method === 'POST' && /^\/api\/mail\/waiting\/[\w-]+\/done$/.test(p))) throw denied();
        scope = { ...syncScope(p.endsWith('/changes') ? await currentAccount().catch(() => null) : q.get('account')), athena: athenaKey };
      }
      const managed = work => withGmail(scope, work);
      const readableAccount = async () => {
        try { await check(scope); return scope.account; } catch { return null; }
      };
      const report = account => {
        res.setHeader('X-Atlas-Gmail-Read', account ? 'allowed' : 'denied');
        return { allowed: Boolean(account), account: account || null };
      };
      if (p === '/api/mail/contact-review') {
        if (!['GET','POST'].includes(req.method) || athenaKey!==undefined) throw denied();
        await check(scope);
        const input=req.method==='POST'?await readJson(req):null;
        await contacts();
        const {imported}=JSON.parse(await readFile(path.join(DATA,'contacts.json'),'utf8'));
        await check(scope);
        try {
          const rows=input?.batch !== undefined
            ? reviewBatch(store.data,chats.data,imported,scope.account,input.batch)
            : suggestedContacts(store.data,chats.data,imported,scope.account);
          if(req.method==='GET' || input?.review === true) return send(res,200,{rows,total:rows.length});
          decideContacts(store,rows,input,Date.now(),scope.account);
        } catch {return send(res,409,{error:'Reload the contact suggestions.'});}
        await contacts();
        return send(res,200,{ok:true});
      }
      if (p === '/api/mail/evidence') {
        if (req.method !== 'GET') return send(res, 405, { error: 'GET required' });
        return send(res, 200, await readEvidence(q, {
          outlook: async ({ messageId, mailbox }) => {
            const m = await outlook.original(messageId, mailbox);
            return { mailbox: m.scope.mailboxKey, conversationId: m.threadId, messageId: m.id,
              text: m.text, from: m.from, to: m.to, date: m.date, subject: m.subject, attachments: m.attachments };
          },
          gmail: ({ messageId, conversationId }) => {
            if (q.has('account') && q.get('account') !== scope.account) throw denied();
            if (athenaKey !== undefined) {
              const item = store.data.items['gmail-' + scope.account + '-' + messageId];
              if (!item || item.account !== scope.account || item.threadId !== conversationId)
                throw Object.assign(new Error('No matching published Gmail message'), { status: 404 });
            }
            return managed(async () => ({ ...await mail.readMessage(messageId), account: scope.account }));
          },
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
        const gmailSince = q.get('gmailSince') ?? since;
        if (!/^\d+$/.test(gmailSince) || !Number.isSafeInteger(Number(gmailSince))) return send(res, 400, { error: 'Invalid Gmail cursor' });
        const batch = store.changesSince(Math.min(Number(since), Number(gmailSince)));
        const account = await readableAccount();
        const gmailRead = report(account);
        let withheld = false;
        const changes = batch.changes.filter(change => {
          const item = change.item || change;
          if (otherProvider(item) || (change.type === 'removed' && /^(wa:|outlook-m-)/.test(item.id)))
            return change.changedAt > Number(since);
          if (!account && item.provider === 'gmail') withheld = true;
          return visibleTo(item, account) && change.changedAt > Number(gmailSince);
        });
        return send(res, 200, { changes, gmailRead,
          ...(athenaKey===undefined && q.get('digest')==='1' && {digest:professionalDigest(Object.values(store.data.items),item=>visibleTo(item,account))}),
          fetchedAt: !withheld || q.has('gmailSince') ? Math.max(Number(since), batch.fetchedAt) : Number(since),
          gmailFetchedAt: account ? Math.max(Number(gmailSince), batch.fetchedAt) : Number(gmailSince) });
      }
      if (p === '/api/mail/since') {
        const t = Number(q.get('t'));
        if (!Number.isFinite(t) || t <= 0) return send(res, 400, { error: 't (a moment in ms) missing' });
        return send(res, 200, await managed(() => mail.since(t)));
      }
      if (p === '/api/mail/search') {
        if (!q.get('q')) return send(res, 400, { error: 'q missing' });
        return send(res, 200, await managed(() => mail.search({ query: q.get('q'), max: q.get('max') })));
      }
      if (p === '/api/mail/handoff' || p === '/api/mail/waiting') {
        const account = await readableAccount();
        report(account);
        const visible = item => visibleTo(item, account);
        return send(res, 200, p.endsWith('/waiting') ? waitingOpen(store).filter(item =>
          visible(item) && (athenaKey === undefined || item.kind === 'asked')) : handoffList(store, chats, visible));
      }
      // WhatsApp since a moment, for the brain update (chats.mjs: one-to-one in full, groups where it mattered).
      if (p === '/api/mail/whatsapp/since') {
        const t = Number(q.get('t'));
        if (!Number.isFinite(t) || t <= 0) return send(res, 400, { error: 't (a moment in ms) missing' });
        return send(res, 200, { chats: chatsSince(store, chats, t), linked: whatsapp.state().status === 'open' });
      }
      // Waiting For events: rows answered, rows to add. Hestia files them and says done.
      let mw = /^\/api\/mail\/waiting\/([\w-]+)\/done$/.exec(p);
      if (mw && req.method === 'POST') {
        let body; try { body = await readJson(req,'{}'); } catch { return send(res, 400, { error: 'not JSON' }); }
        const event = store.data.waiting.find(e => e.id === mw[1]);
        if (athenaKey !== undefined && event?.kind !== 'asked') throw denied();
        if (event && !otherProvider(event) && !visibleTo(event, await readableAccount())) throw denied();
        if (!waitingDone(store, mw[1], body.result)) return send(res, 404, { error: 'no such event' });
        log(`waiting for: ${mw[1]} filed by ${athenaKey !== undefined ? 'Athena' : 'Hestia'} (${body.result || 'done'})`);
        return send(res, 200, { ok: true });
      }
      // A WhatsApp item's id is "wa:<id>", sent encoded.
      let mm = /^\/api\/mail\/handoff\/((?:wa:)?[\w-]+)\/taken$/.exec(decodeURIComponent(p));
      if (mm && req.method === 'POST') {
        let body; try { body = await readJson(req,'{}'); } catch { return send(res, 400, { error: 'not JSON' }); }
        const item = store.data.items[mm[1]];
        if (item && !otherProvider(item) && !visibleTo(item, await readableAccount())) throw denied();
        if (!markHanded(store, mm[1], { thread: body.thread })) return send(res, 404, { error: 'no such item' });
        log(`handoff: ${mm[1]} taken by Hestia${body.thread ? ` (thread ${body.thread})` : ''}`);
        return send(res, 200, { ok: true });
      }
      mm = /^\/api\/mail\/thread\/([\w-]+)$/.exec(p);
      if (mm) return send(res, 200, await managed(() => mail.readThread({ threadId: mm[1] })));
      mm = /^\/api\/mail\/message\/([\w-]+)$/.exec(p);
      if (mm) {
        if (req.method !== 'GET') return send(res, 405, { error: 'GET required' });
        return send(res, 200, await managed(() => mail.readMessage(mm[1])));
      }
      mm = /^\/api\/mail\/attachment\/([\w-]+)\/([\w.-]+)$/.exec(p);
      if (mm) {
        const messageId=mm[1],part=mm[2];
        const attachment=await managed(()=>mail.attachment({messageId,part}));
        const item=store.data.items['gmail-'+scope.account+'-'+messageId];
        if(item?.provider==='gmail' && item.account===scope.account && item.messageId===messageId &&
          !item.classificationPending && replyContextFor(item)==='professional') attachment.workMail=true;
        return send(res,200,attachment);
      }
      return send(res, 404, { error: 'no such mail route' });
    }
    let m = /^\/api\/code\/([\w-]+)$/.exec(p);
    if (m) {
      // Read live from Gmail, never stored.
      if (!m[1].startsWith('outlook-m-') && !localUI) throw denied();
      const msg = await readOriginal(m[1]);
      return send(res, 200, { code: extractCode(msg.subject, msg.text) || '' });
    }
    m = /^\/api\/code\/([\w-]+)\/copied$/.exec(p);
    if (m && req.method === 'POST') {
      if (m[1].startsWith('outlook-m-')) { acknowledge(store, [m[1]]); return send(res, 200, { ok: true }); }
      if (!localUI) throw denied();
      await localMessage(m[1], gmail.trash);
      delete store.data.items[m[1]];
      store.save();
      return send(res, 200, { ok: true });
    }
    m = /^\/api\/text\/(wa:[\w-]+)$/.exec(decodeURIComponent(p));
    if (m) {
      const forReply = url.searchParams.get('reply') === '1';
      if ((serviceRequest || forReply) && KEY && req.headers['x-hermes-key'] !== KEY) throw denied();
      const it = store.data.items[m[1]];
      if (forReply) {
        if (!it?.replyNeeded || !allowsReply(it)) return send(res, 200, { replyNeeded: false });
        return send(res, 200, { replyNeeded: true, replyContext: it.replyContext, conversationId: it.chat,
          messageIds: it.messages, text: burstText(chats, it) });
      }
      if (!it) return send(res, 404, { error: 'gone' });
      const text = it.chat ? conversationText(chats, it.chat, { mark: it.messages, until: it.date }) : '';
      return send(res, 200, { from: it.fromName, to: '', subject: it.subject, text: text || it.summary, files: [] });
    }
    m = /^\/api\/text\/([\w-]+)$/.exec(p);
    if (m) {
      if (!m[1].startsWith('outlook-m-') && !localUI) throw denied();
      const msg = await readOriginal(m[1]);
      return send(res, 200, { from: msg.from, to: msg.to, subject: msg.subject, text: msg.text.slice(0, 50_000), files: msg.files });
    }
    if (p === '/settings/gmail') { res.writeHead(302, { Location: settingsURL() }); return res.end(); }
    if (p === '/tokens.css') {
      const file = existsSync(TOKENS_CACHE) ? TOKENS_CACHE : path.join(PUBLIC, 'tokens.css');
      res.writeHead(200, { 'Content-Type': 'text/css' });
      return res.end(await readFile(file));
    }
    const rel = p === '/inspector' ? 'inspector.html' : p === '/' ? 'index.html' : p.slice(1);
    const file = path.join(PUBLIC, path.normalize(rel));
    if (!file.startsWith(PUBLIC) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch (e) {
    log('error', p, e.message);
    send(res, e.status || 500, { error: e.message });
  }
});

server.once('close', () => classificationStop.abort());
supervise(server, async () => {
  whatsapp.stop();
  await echoReview?.stop();
}).listen(PORT, HOST, () => {
  log(`Hermes on http://${HOST}:${PORT}/, manual sync, data in ${DATA}`);
  if (process.env.HERMES_NO_SYNC !== '1') whatsapp.autostart();
});
