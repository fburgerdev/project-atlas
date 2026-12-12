import { consumer } from '../../echo-consumers.mjs';
import path from 'node:path';

// Use the same batch, held-run recovery and per-thread progress as Update Brain.
// Only completed batches contribute a revision. The extractor owns the writer lock.
export function scheduleKnowledge({directory, extraction, enabled, log}) {
  const tick = consumer('mnemo',path.join(directory,'knowledge'),async revision => {
    const status = extraction.extractionStatus();
    const last = status.last;
    if (status.running || status.held) return revision;
    if (status.waiting || status.notes || status.cards || status.clean || status.mail) extraction.startExtraction();
    return ['updated','nothing'].includes(last?.status) ? last.id : revision;
  });
  const poll = () => {
    if (enabled()) tick().catch(error => log('Mnemo knowledge: ' + error.message));
  };
  const timer = setInterval(poll,30000).unref();
  return () => clearInterval(timer);
}
