// WhatsApp, receive only: Hermes is linked to Florian's own WhatsApp as a linked device
// (Settings > Linked devices), the way WhatsApp Web is. It never sends, never marks a chat
// read, never shows "online". Every message, his own too, goes to chats.mjs in full, which
// makes items of them next to the mail; the AI sorts them like mail, groups included.
// This is the unofficial route (Baileys): outside WhatsApp's terms, so a ban is possible
// but unlikely while it only listens.

import path from 'node:path';
import { outgoing } from '../inspector.mjs';
import { existsSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';

// The text of a message, or a tag for what has none. Never throws on an unknown shape.
export function textOf(message) {
  let m = message || {};
  for (const wrap of ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage', 'editedMessage']) {
    if (m[wrap]?.message) m = m[wrap].message;
  }
  const text = m.conversation || m.extendedTextMessage?.text || m.imageMessage?.caption || m.videoMessage?.caption || m.documentMessage?.caption || m.buttonsResponseMessage?.selectedDisplayText || m.listResponseMessage?.title || '';
  if (text) return String(text);
  if (m.imageMessage) return '[photo]';
  if (m.videoMessage) return '[video]';
  if (m.audioMessage) return m.audioMessage.ptt ? '[voice message]' : '[audio]';
  if (m.documentMessage) return `[file ${m.documentMessage.fileName || ''}]`.replace(' ]', ']');
  if (m.stickerMessage) return '[sticker]';
  if (m.locationMessage || m.liveLocationMessage) return '[location]';
  if (m.contactMessage || m.contactsArrayMessage) return '[contact]';
  if (m.pollCreationMessage || m.pollCreationMessageV3) return '[poll]';
  return '';
}

// The context of a message (mentions, the message it replies to), wherever it sits.
function contextOf(message) {
  let m = message || {};
  for (const wrap of ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'documentWithCaptionMessage', 'editedMessage']) {
    if (m[wrap]?.message) m = m[wrap].message;
  }
  for (const v of Object.values(m)) if (v && typeof v === 'object' && v.contextInfo) return v.contextInfo;
  return null;
}

const bare = (jid) => String(jid || '').split('@')[0].split(':')[0];

// One WhatsApp message as a record for chats.mjs, his own included, or null if it is not a
// message (status update, protocol message, reaction, empty). The whole text is kept:
// WhatsApp cannot be fetched again later. `me` is his own number, to see mentions of him.
export function toMessage(msg, { groupName = '', me = '', company = false, now = Date.now() } = {}) {
  const jid = msg?.key?.remoteJid || '';
  if (!msg?.key?.id || !jid || jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast')) return null;
  const text = textOf(msg.message).trim();
  if (!text) return null;
  const group = jid.endsWith('@g.us');
  const fromMe = Boolean(msg.key.fromMe);
  const ctx = contextOf(msg.message);
  const mine = bare(me);
  const mentionsMe = !fromMe && Boolean(mine) && (
    (ctx?.mentionedJid || []).some((j) => bare(j) === mine)
    || (ctx?.participant && bare(ctx.participant) === mine));
  return {
    id: msg.key.id,
    ...(company && /^\d{5,15}$/.test(mine) && me.endsWith('@s.whatsapp.net') && {account:mine}),
    chat: jid,
    chatName: group ? groupName : '',
    group,
    from: fromMe ? 'Florian' : (msg.pushName || bare(msg.key.participant || jid)),
    fromMe,
    date: (Number(msg.messageTimestamp) || now / 1000) * 1000,
    text,
    mentionsMe,
  };
}

// Messages older than this are not taken from a catch-up batch (after the laptop slept).
export const CATCH_UP_MS = 3 * 864e5;

// The listener. status: off | connecting | qr | open | loggedOut
export function createWhatsApp({ dir, onMessage, chats, log = () => {} }) {
  const authDir = path.join(dir, 'whatsapp-auth');
  const flag = path.join(dir, 'whatsapp.on');
  const st = { status: 'off', qr: '', since: 0, error: '' };
  let sock = null;
  let stopped = true;
  let retry = 0, reconnect;
  const groups = new Map();

  async function connect() {
    if (stopped) return;
    const baileys = await import('@whiskeysockets/baileys');
    const makeWASocket = baileys.default;
    const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, Browsers } = baileys;
    const QR = (await import('qrcode')).default;
    mkdirSync(authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    let version;
    try { version = (await outgoing('wa-version', () => fetchLatestBaileysVersion())).version; } catch {}
    if (stopped) return;
    st.status = 'connecting';
    const options = {
      auth: state,
      ...(version ? { version } : {}),
      browser: Browsers.macOS('Hermes'),
      markOnlineOnConnect: false,   // never shows him as online
      syncFullHistory: false,
      printQRInTerminal: false,
      logger: quiet,
    };
    sock = await outgoing('wa-connect', () => makeWASocket(options),options);
    if (stopped) { sock.end(undefined); return; }
    const filter=chats && archiveFilter(chats);
    if (filter) {
      sock.ev.on('chats.update',filter.update);
      sock.ev.on('chats.upsert',filter.update);
      sock.ev.on('messaging-history.set',({chats})=>filter.update(chats || []));
    }
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (u) => {
      if (u.qr) { st.status = 'qr'; st.qr = await QR.toDataURL(u.qr, { margin: 1, width: 260 }); }
      if (u.connection === 'open') { st.status = 'open'; st.qr = ''; st.error = ''; st.since = Date.now(); retry = 0; log('whatsapp: linked'); }
      if (u.connection === 'close') {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        st.qr = '';
        if (code === DisconnectReason.loggedOut) {
          st.status = 'loggedOut';
          stopped = true;
          rmSync(authDir, { recursive: true, force: true });
          rmSync(flag, { force: true });
          log('whatsapp: logged out from the phone');
          return;
        }
        st.status = 'connecting';
        st.error = u.lastDisconnect?.error?.message || '';
        if (!stopped) reconnect = setTimeout(() => connect().catch(fail), Math.min(60_000, 2000 * 2 ** retry++));
      }
    });
    // 'notify' is what arrives live; 'append' includes what arrived while Hermes was away
    // (the laptop asleep) and what he sent from the phone. Both are taken, the batch only for
    // the last few days; chats.mjs drops a message it already has.
    // Attribute each message to its own receiving connection, even across a reconnect.
    const receiver=sock;
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (receiver!==sock || stopped) return;
      if (type !== 'notify' && type !== 'append') return;
      for (const msg of messages) {
        try {
          const date = Number(msg.messageTimestamp) * 1000 || Date.now();
          if (type === 'append' && Date.now() - date > CATCH_UP_MS) continue;
          let groupName = '';
          const jid = msg.key?.remoteJid || '';
          if (filter && !filter.allow(jid,date)) continue;
          if (jid.endsWith('@g.us')) {
            if (!groups.has(jid)) groups.set(jid, (await outgoing('wa-group', () => sock.groupMetadata(jid),{group:jid}).catch(() => null))?.subject || '');
            groupName = groups.get(jid);
          }
          if(receiver!==sock || stopped) return;
          const rec = toMessage(msg, { groupName, me: receiver.user?.id || '',company:process.env.HERMES_COMPANY==='1' });
          if (rec && (!filter || filter.allow(jid,date))) onMessage(rec);
        } catch (e) { log('whatsapp message:', e.message); }
      }
    });
  }
  const fail = (e) => { st.status = 'off'; st.error = e.message; log('whatsapp failed:', e.message); };
  const quiet = { level: 'silent', child() { return quiet; }, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };

  return {
    state: () => ({ status: st.status, qr: st.qr, since: st.since, error: st.error }),
    // Starts again at launch if he linked it before.
    autostart() { if (existsSync(flag)) this.link(); },
    link() {
      if (!stopped) return;
      stopped = false;
      writeFileSync(flag, new Date().toISOString());
      connect().catch(fail);
    },
    // Stops listening; the link stays, so it resumes at the next start. Unlinking is done on the phone.
    stop() { stopped = true; clearTimeout(reconnect); try { sock?.end(undefined); } catch {} },
  };
}

// An archive event is a collection boundary in both directions. Keep a
// watermark on unarchive so reconnecting cannot import the hidden interval.
export function archiveFilter(chats,now=Date.now) {
  const state=chats.data.archiveState ??= {};
  function update(rows) {
    let changed=false;
    for (const row of rows) {
      const archived=row.archive ?? row.archived;
      if (!row.id || !row.id.includes('@') || typeof archived!=='boolean') continue;
      if (archived && !state[row.id]?.archived) {
        state[row.id]={archived:true}; changed=true;
      } else if (!archived && state[row.id]?.archived) {
        state[row.id]={archived:false,after:now()}; changed=true;
      }
    }
    if (changed) chats.save();
  }
  return {update,allow(jid,date) {
    return !state[jid]?.archived && date>(state[jid]?.after || 0);
  }};
}
