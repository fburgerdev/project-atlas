import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const fields = ['fromName', 'fromEmail', 'subject', 'date', 'category', 'summary', 'reason', 'project',
  'deadline', 'important', 'replyNeeded', 'state', 'sortedBy', 'unsorted', 'mentionsMe', 'group', 'files',
  'grey', 'knownAs', 'answers', 'attachments'];

export function publishedItem(item) {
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
  return value;
}

const snapshot = item => JSON.stringify(publishedItem(item));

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
    page(before, visible, limit = 50) {
      const { segments, recent } = data.feed;
      let segment = segments.length, offset = null;
      const invalid = () => Object.assign(new Error('Invalid changelog cursor'), { status: 400 });
      if (before !== null) {
        const decoded = Buffer.from(before, 'base64url').toString();
        if (!/^\d+:\d+$/.test(decoded) || Buffer.from(decoded).toString('base64url') !== before) throw invalid();
        [segment, offset] = decoded.split(':').map(Number);
        if (!Number.isSafeInteger(segment) || segment > segments.length || !Number.isSafeInteger(offset)) throw invalid();
      }
      const changes = [];
      for (; segment >= 0; segment--) {
        let batch = recent;
        if (segment < segments.length) {
          try { batch = JSON.parse(readFileSync(segmentFile(segments[segment]), 'utf8')); }
          catch { throw Object.assign(new Error('Changelog segment unavailable'), { status: 503 }); }
        }
        if (offset !== null && offset >= batch.length) throw invalid();
        for (let i = offset ?? batch.length - 1; i >= 0; i--) {
          if (!visible(batch[i])) continue;
          if (changes.length === limit) return { changes, nextBefore: Buffer.from(segment + ':' + i).toString('base64url') };
          changes.push(batch[i]);
        }
        offset = null;
      }
      return { changes, nextBefore: null };
    },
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
