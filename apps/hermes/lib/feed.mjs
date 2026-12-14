import {createHash} from 'node:crypto';
import {extractCode} from './classify.mjs';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const fields = ['fromName', 'fromEmail', 'subject', 'date', 'category', 'summary', 'reason', 'project',
  'deadline', 'important', 'replyNeeded', 'replyContext', 'state', 'sortedBy', 'unsorted', 'mentionsMe', 'group', 'files',
  'grey', 'knownAs', 'answers', 'attachments'];

function snapshot(item) {
  const whatsapp = item.source === 'whatsapp';
  const value = {
    id: item.id, source: item.source || 'mail',
    ...(item.provider ? { provider: item.provider, account: item.account, mailbox: item.mailboxKey, mailboxName: item.mailbox } : {}),
    conversationId: whatsapp ? item.chat : item.threadId,
    messageIds: whatsapp ? item.messages || [item.id.slice(3)] : [item.messageId || item.id],
  };
  for (const field of fields) {
    if (item[field] !== undefined) value[field] = item[field];
  }
  if (item.category === 'code') { value.subject = 'Login code'; value.summary = ''; }
  return JSON.stringify(value);
}

// Journal committed inbox versions. Full segments are written before items.json references
// them, so an interrupted save leaves the previous inbox and cursor readable together.
export function inboxFeed(dir, data) {
  const folder = path.join(dir, 'inbox-feed');
  const segmentFile = end => path.join(folder, end + '.json');
  let published = new Map();
  if (data.feed) {
    for (const item of Object.values(data.items)) published.set(item.id, snapshot(item));
  }
  function prepare() {
    const previous = data.feed || { fetchedAt: 0, segments: [], recent: [] };
    const changedAt = Math.max(Date.now(), previous.fetchedAt + 1);
    const next = new Map(), changes = [];
    for (const item of Object.values(data.items)) {
      const json = snapshot(item);
      next.set(item.id, json);
      if (published.get(item.id) !== json) {
        changes.push({ changedAt, type: published.has(item.id) ? 'updated' : 'added', item: JSON.parse(json) });
      }
    }
    for (const [id, previousItem] of published) {
      if (!next.has(id)) {
        const { provider, account, source } = JSON.parse(previousItem);
        changes.push({ changedAt, type: 'removed', id, ...(provider && { provider, account }), source });
      }
    }
    if (!changes.length) return { feed: previous, next };
    const recent = previous.recent.concat(changes);
    if (recent.length < 256) return { feed: { ...previous, fetchedAt: changedAt, recent }, next };
    mkdirSync(folder, { recursive: true });
    const file = segmentFile(changedAt);
    writeFileSync(file + '.tmp', JSON.stringify(recent));
    renameSync(file + '.tmp', file);
    return { feed: { fetchedAt: changedAt, segments: [...previous.segments, changedAt], recent: [] }, next };
  }
  return {
    prepare,
    commit({ feed, next }) { data.feed = feed; published = next; },
    since(time) {
      const { fetchedAt, segments, recent } = data.feed;
      const changes = [];
      for (const end of segments) {
        if (end <= time) continue;
        for (const change of JSON.parse(readFileSync(segmentFile(end), 'utf8'))) {
          if (change.changedAt > time) changes.push(change);
        }
      }
      return { fetchedAt: Math.max(fetchedAt, time), changes: changes.concat(recent.filter(change => change.changedAt > time)) };
    },
  };
}

export function mailIdentity(item,provider=item.provider) {
  return createHash('sha256').update(JSON.stringify([provider,item.account,item.mailbox,item.conversationId,item.messageIds[0]])).digest('hex');
}

// Resolve the digest from the current inbox under the current grant. A
// historical feed page can contain removed or reclassified correspondence.
export function professionalDigest(items, visible) {
  return items.filter(item=>visible(item) && !item.unsorted && !item.sent && !item.fromMe &&
    !item.archived && item.direction!=='outgoing' && item.category!=='code' &&
    item.category!=='personal' && item.replyContext==='professional' &&
    !extractCode(item.subject,item.summary))
    .sort((a,b)=>b.date-a.date).slice(0,30)
    .map(item=>{
      const {provider,account,mailbox,messageIds,conversationId,source,date,fromName,subject,summary}=JSON.parse(snapshot(item));
      return {provider:provider||source,account,date,
        identity:mailIdentity({provider:provider||source,account,mailbox,conversationId,messageIds}),
        from:String(fromName||'').slice(0,100),subject:String(subject||'').slice(0,180),summary:String(summary||'').slice(0,480)};
    });
}
