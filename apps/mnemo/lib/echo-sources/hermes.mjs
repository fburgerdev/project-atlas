import {eligibleMessage,publishedMail} from '../../../hermes/lib/correspondence.mjs';
import {parseFrom} from '../../../hermes/lib/classify.mjs';
import { createHash } from 'node:crypto';
import { extractCode } from '../../../hermes/lib/classify.mjs';
import { whatsAppEchoId } from '../../../hermes/lib/chats.mjs';
import { date } from './io.mjs';

const key = s => createHash('sha256').update(s).digest('hex').slice(0, 20);
const label = s => String(s).replace(/[\r\n\[\]]/g, ' ');
const normalize = s => s.trim().normalize('NFC').toLowerCase();
const mdLink = path => path.split('/').map(encodeURIComponent).join('/');

async function matchingNotes(io) {
  const identities = new Map();
  const lastRecorded = new Map();
  function add(value, path) {
    const id = normalize(value);
    if (!identities.has(id)) identities.set(id, new Set());
    identities.get(id).add(path);
  }
  const directory = await io.json('apps/hermes/contacts.json');
  if (directory?.nodes) {
    for (const person of directory.nodes) {
      if (person.type !== 'person' || !person.aliases?.length) continue;
      const note = 'Core/People/' + person.aliases[0] + '.md';
      if (/[\\/]/.test(person.aliases[0]) || !(await io.text('apps/mnemo/' + note))) continue;
      for (const alias of [...person.aliases, ...person.emails, person.title]) add(alias,note);
      for (const phone of person.phones) add(phone + '@s.whatsapp.net',note);
    }
    return {match,lastRecorded};
  }
  for (const file of await io.names('apps/mnemo/Core/People')) {
    if (!file.endsWith('.md') || /(?: Index|Community Members)\.md$/i.test(file)) continue;
    const path = 'Core/People/' + file;
    const content = await io.text('apps/mnemo/' + path);
    const field = /^[-*\s]*Last contacted:\**[ \t]*([^\r\n]*)/im.exec(content);
    if (!field) continue;
    const previous = /\b(\d{2})-(\d{2})-(\d{4})\b/.exec(field[1]);
    if (previous) lastRecorded.set(path, previous[3] + '-' + previous[2] + '-' + previous[1]);
    add(file.slice(0, -3).split(' (')[0], path);
    for (const line of content.split(/\r?\n/)) {
      if (!/^[-*\s]*(?:e-?mail|mail|contact)\s*\**:/i.test(line)) continue;
      for (const email of line.match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/ig) || []) add(email, path);
    }
  }
  function match(identity, name) {
    const matches = identities.get(normalize(identity)) || identities.get(normalize(name));
    return matches?.size === 1 ? [...matches][0] : null;
  }
  return { match, lastRecorded };
}

// The paired publisher may request only the fields used for WhatsApp
// history. Never include the inbox, scoped mail, credentials or session data.
export function publishedChats(chats) {
  const messages = {};
  for (const m of Object.values(chats?.messages || {})) {
    if (!m?.id || !m.chat || typeof m.text !== 'string' || !m.text.trim() ||
        m.category === 'code' || m.automated || m.generated || m.deleted || extractCode('',m.text)) continue;
    const {id,chat,chatName,from,fromMe,group,date,text,replyContext} = m;
    messages[key(chat + '/' + id)] = {id,chat,chatName,from,fromMe,group,date,text,
      ...(['professional','personal','uncertain'].includes(replyContext) && {replyContext})};
  }
  return { messages, names:chats?.names || {} };
}

export async function collectHermes(io, out, liveChats) {
  const inbox = await io.json('apps/hermes/items.json');
  const chats = liveChats ?? await io.json('apps/hermes/messages.json');
  if (!inbox && !chats) return;
  for(const person of Object.values(inbox?.approvedContacts || {})) {
    if(!/^person-[a-f0-9]{32}$/.test(person.id) || !person.title) continue;
    out.ownerRecords.push({source:'hermes',kind:'approved-contact',author:'system',id:'hermes/'+person.id,
      title:person.title,note:person.aliases?.[0]});
  }
  const { match, lastRecorded } = await matchingNotes(io);
  const contacts = new Map();
  function contact(channel, identity, name, group) {
    const notePath = group ? null : match(identity, name);
    const contactKey = notePath || channel + '/' + identity;
    if (!contacts.has(contactKey)) contacts.set(contactKey, { name, notePath, events: [] });
    return contacts.get(contactKey);
  }
  for (const [chat, name] of Object.entries(chats?.names || {})) {
    if (name) contact('WhatsApp', chat, name, chat.endsWith('@g.us'));
  }
  function record({ channel, id, title, content, identity, name, when, group }) {
    const safeId = key(channel + '/' + id);
    out.messages.push({ channel, id: safeId, title, content });
    if (identity && name) contact(channel, identity, name, group).events.push({ when: date(when), title, channel, id: safeId });
  }
  const mail=liveChats ? liveChats.mail || [] : await publishedMail(io,'apps/hermes/');
  for (const m of mail) {
    if (!['Gmail','Outlook'].includes(m.provider) || !/^[a-f0-9]{64}$/.test(m.key) || !eligibleMessage(m))
      throw Error('Invalid correspondence export');
    const title=m.subject || 'Mail';
    const channel=m.provider, id=key(channel+'/'+m.key);
    out.messages.push({channel,id,title,content:[date(m.date),m.sent?'Sent':'Received',
      'From '+m.from,'To '+m.to,m.cc && 'Cc '+m.cc,m.text].filter(Boolean).join('\n\n')});
    const participants=m.sent ? [m.to,m.cc].filter(Boolean).join(', ') : m.from;
    const seen=new Set();
    for (const value of String(participants||'').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
      const {email,name}=parseFrom(value);
      if (!email || seen.has(email)) continue;
      seen.add(email);
      contact(channel,email,name||email).events.push({when:date(m.date),title,channel,id});
    }
  }
  for (const m of Object.values(inbox?.items || {})) {
    // All legacy unscoped mail, as well as scoped Gmail, is withheld by Hermes.
    if (inbox?.outlookHistory?.[m?.id]?.receipt || !(m?.provider === 'outlook' || m?.source === 'outlook') || !m.id || m.category === 'code') continue;
    const identity = normalize(m.fromEmail || '');
    record({ channel: 'Mails', id: m.id, title: m.subject || 'Outlook mail', name: m.fromName || identity,
      identity, when: m.date, content: [date(m.date), m.fromName, identity, m.summary && 'Hermes summary: ' + m.summary].filter(Boolean).join('\n\n') });
  }
  for (const m of Object.values(publishedChats(chats).messages)) {
    const name = m.chatName || chats.names?.[m.chat] || (!m.fromMe && m.from) || m.chat.split('@')[0];
    const sender = m.fromMe ? 'Florian' : m.from;
    if (typeof m.fromMe === 'boolean' && Number.isFinite(m.date)) {
      out.chatRecords.push({source:'whatsapp',kind:'message',id:whatsAppEchoId(m),
        author:m.fromMe ? 'user' : 'contact', text:m.text, ts:m.date, replyContext:m.replyContext,
        conversationId:key(m.chat), title:name, sender:sender || name, group:!!m.group});
    }
    record({ channel: 'WhatsApp', id: m.chat + '/' + m.id, title: name, identity: m.chat, name, group: m.group,
      when: m.date, content: [date(m.date), sender, m.text].filter(Boolean).join('\n\n') });
  }

  const index = [];
  for (const [id, c] of [...contacts].sort((a,b) => a[1].name.localeCompare(b[1].name) || a[0].localeCompare(b[0]))) {
    const folder = label(c.name).replace(/[^\p{L}\p{N} -]/gu, '').trim().slice(0, 60) || 'Contact';
    const historyPath = 'Contacts/' + folder + '-' + key(id) + '/History.md';
    c.events.sort((a,b) => b.when.localeCompare(a.when) || a.id.localeCompare(b.id));
    const links = c.events.map(e => '- ' + e.when + ' [' + label(e.title) + '](../../Messages/' + e.channel + '/' + e.id + '.md)');
    out.files.push({ path: historyPath, content: '# ' + c.name + '\n\n' + links.join('\n') + '\n' });
    index.push('- [' + label(c.name) + '](' + mdLink(historyPath.slice('Contacts/'.length)) + ')');
    const day = c.events[0]?.when.slice(0, 10);
    if (c.notePath) {
      const lastContact = day && day >= (lastRecorded.get(c.notePath) || '') ? day.split('-').reverse().join('-') : '';
      out.people.push({ notePath: c.notePath, lastContact, historyPath });
    }
  }
  out.files.push({ path: 'Contacts/Index.md', content: '# Contacts\n\n' + index.join('\n') + '\n' });
}
