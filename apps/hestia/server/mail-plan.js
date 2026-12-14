import * as store from './store.js';
import { parseMail } from './mail.js';

// One file per intended send. Edits keep the same identity, even after a
// reload. A planned file still counts when the agent has yet to produce it.
export function planDrafts(thread, names) {
  if (thread.state !== 'working' || store.getThread(thread.id) !== thread) throw Error('This turn has ended.');
  if (!Array.isArray(names) || !names.length || names.some(name =>
    typeof name !== 'string' || name !== name.trim() || !/^[^/\\\x00-\x1f]+\.md$/i.test(name)) ||
    new Set(names.map(name => name.toLowerCase())).size !== names.length)
    throw Error('Give each email a distinct Markdown filename in the artifacts folder.');
  if (JSON.stringify(thread.mailPlan) !== JSON.stringify(names))
    store.updateThread(thread.id, { mailPlan: names });
  return mailProgress(thread);
}

export function mailProgress(thread, artifacts = store.listArtifacts(thread.id)) {
  const mails = new Map();
  for (const file of artifacts) {
    if (file.mail?.sentAt) mails.set(file.name, true);
    else if (/\.md$/i.test(file.name) && (file.versions.at(-1)?.isMail ?? parseMail(store.readArtifactText(thread.id, file.name))))
      mails.set(file.name, false);
  }
  // Existing threads and providers without planning support still count
  // separate drafts. Never count unrelated attachments or file versions.
  const names = thread.mailPlan || [...mails.keys()];
  const missing = names.filter(name => !mails.has(name));
  const sent = names.filter(name => mails.get(name)).length;
  return { names, total: names.length, sent, missing };
}
