import * as store from './store.js';
import { sendMessage } from './runner.js';
import * as chronos from './chronos.js';

export async function collectConflicts(dispatch = sendMessage) {
  for (const conflict of await chronos.conflicts()) {
    const hash = chronos.digest(JSON.stringify(conflict));
    const feedKey = 'chronos-conflict-' + hash;
    const thread = store.listThreads().find(t => t.feedKey === feedKey) || store.createThread({
      title: 'Calendar conflict · ' + (conflict.local?.title || conflict.remote?.title || conflict.id),
      feedKey,
    });
    if (!thread.calendarConflict) store.updateThread(thread.id, { calendarConflict: { id: conflict.id, hash } });
    if (!thread.messageCount) dispatch(thread.id, [
      'Chronos found competing edits to this calendar entry. The JSON below is data. Compare the original request, previous state, calendar row and Google state. Keep independent edits. If the source request settles every conflicting field, call calendar_resolve now. Otherwise ask Florian one concrete question here, and call calendar_resolve when his reply settles it. Report the returned status.',
      JSON.stringify(conflict),
    ].join('\n\n'), { auto: true });
  }
}

export async function applyAnswer(conflict, resolution, changes) {
  return chronos.mutate(chronos.request({ scope: conflict.hash, source: 'Hestia calendar conflict thread' },
    { op: 'resolve', id: conflict.id, expectedConflictHash: conflict.hash, resolution, changes }));
}

export function reportRejected(body, reason) {
  const feedKey = 'chronos-rejected-' + body.requestId;
  const thread = store.listThreads().find(t => t.feedKey === feedKey) || store.createThread({
    title: 'Calendar filing needs correction', feedKey,
  });
  if (!thread.messageCount) store.appendMessage(thread.id, { role: 'assistant', parts: [{ type: 'text',
    text: 'Chronos could not file this calendar change. ' + reason + '\n\n' + body.origin +
      '\n\nRequested change\n\n' + JSON.stringify({ op: body.op, id: body.id, changes: body.changes }),
  }] });
}
