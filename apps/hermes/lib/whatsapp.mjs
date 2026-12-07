// WhatsApp, receive only: Hermes is linked to Florian's own WhatsApp as a linked device
// (Settings > Linked devices), the way WhatsApp Web is. It never sends, never marks a chat
// read, never shows "online". Messages arrive as items next to the mail; a one-to-one chat
// counts like a mail, a group like a newsletter (greyed).
// This is the unofficial route (Baileys): outside WhatsApp's terms, so a ban is possible
// but unlikely while it only listens.

import path from 'node:path';
import { existsSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';

const SNIPPET = 300;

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

// One received WhatsApp message as a Hermes item, or null if it is not one to show
// (own message, status update, protocol message, reaction, empty).
export function toItem(msg, { groupName = '', now = Date.now() } = {}) {
  const jid = msg?.key?.remoteJid || '';
  if (!msg?.key?.id || msg.key.fromMe || !jid || jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast')) return null;
  const text = textOf(msg.message).trim();
  if (!text) return null;
  const isGroup = jid.endsWith('@g.us');
  const sender = msg.pushName || (msg.key.participant || jid).split('@')[0];
  const date = (Number(msg.messageTimestamp) || now / 1000) * 1000;
  return {
    id: `wa:${msg.key.id}`,
    source: 'whatsapp',
    chat: jid,
    fromName: sender,
    fromEmail: '',
    subject: isGroup ? (groupName || 'WhatsApp group') : 'WhatsApp',
    date,
    category: isGroup ? 'group' : 'whatsapp',
    project: '',
    knownAs: [],
    important: false,
    replyNeeded: false,
    // WhatsApp cannot be fetched again later, so the start of the text is kept here.
    summary: text.slice(0, SNIPPET),
    deadline: '',
    files: [],
    sortedBy: 'rules',
    state: 'new',
    seenAt: now,
  };
}

// The listener. status: off | connecting | qr | open | loggedOut
export function createWhatsApp({ dir, onItem, log = () => {} }) {
  const authDir = path.join(dir, 'whatsapp-auth');
  const flag = path.join(dir, 'whatsapp.on');
  const st = { status: 'off', qr: '', since: 0, error: '' };
  let sock = null;
  let stopped = true;
  let retry = 0;
  const groups = new Map();

  async function connect() {
    const baileys = await import('@whiskeysockets/baileys');
    const makeWASocket = baileys.default;
    const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, Browsers } = baileys;
    const QR = (await import('qrcode')).default;
    mkdirSync(authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    let version;
    try { version = (await fetchLatestBaileysVersion()).version; } catch {}
    st.status = 'connecting';
    sock = makeWASocket({
      auth: state,
      ...(version ? { version } : {}),
      browser: Browsers.macOS('Hermes'),
      markOnlineOnConnect: false,   // never shows him as online
      syncFullHistory: false,
      printQRInTerminal: false,
      logger: quiet,
    });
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
        if (!stopped) setTimeout(() => connect().catch(fail), Math.min(60_000, 2000 * 2 ** retry++));
      }
    });
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return; // not the history the phone replays
      for (const msg of messages) {
        try {
          let groupName = '';
          const jid = msg.key?.remoteJid || '';
          if (jid.endsWith('@g.us')) {
            if (!groups.has(jid)) groups.set(jid, (await sock.groupMetadata(jid).catch(() => null))?.subject || '');
            groupName = groups.get(jid);
          }
          const item = toItem(msg, { groupName });
          if (item) onItem(item);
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
    stop() { stopped = true; try { sock?.end(undefined); } catch {} },
  };
}
