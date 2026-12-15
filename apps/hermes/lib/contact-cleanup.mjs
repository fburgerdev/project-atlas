import {createHash} from 'node:crypto';

export function cleanupKey(plan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

export function validateCleanup(nodes, plan) {
  if (!Array.isArray(plan) || !plan.length) throw Error('Expected contact changes');
  const people = new Map(nodes.filter(n => n.type === 'person').map(n => [n.id,n]));
  const used = new Set();
  for (const change of plan) {
    if (!Array.isArray(change?.sources) || !change.sources.length ||
        !(change.title === null || typeof change.title === 'string' && change.title.trim()) ||
        (change.kind !== undefined && change.kind !== 'organisation')) throw Error('Invalid contact change');
    for (const source of change.sources) {
      if (!people.has(source.id) || people.get(source.id).title !== source.title ||
          used.has(source.id)) throw Error('Contact changed or selected twice');
      used.add(source.id);
    }
    if (change.sources[0].linkOnly) throw Error('Primary contact requires an identity');
  }
}

export function applyCleanup(nodes, plan) {
  const byId = new Map(nodes.map(n => [n.id,n]));
  for (const change of plan) {
    const sources = change.sources.map(s => ({...s, row:byId.get(s.id)}));
    const primary = sources[0].row;
    if (!primary && change.title !== null) continue;
    for (const {id} of sources) byId.delete(id);
    if (change.title === null) continue;
    const rows = sources.filter(s => s.row && !s.linkOnly).map(s => s.row);
    const merged = {...primary, title:change.title};
    if (change.kind) merged.contactKind = change.kind;
    for (const field of ['emails','phones','aliases','parentIds']) {
      merged[field] = [...new Set(rows.flatMap(r => r[field] || []))];
    }
    merged.aliases = [...new Set([...merged.aliases,...rows.map(r => r.title)])];
    merged.previousIds = [...new Set(sources.flatMap(s => [s.id,...(s.row?.previousIds || [])]))]
      .filter(id => id !== merged.id);
    merged.parentId ??= merged.parentIds[0] ?? null;
    const classified = rows.filter(r => r.classification);
    if (classified.length) {
      merged.classification = classified.some(r => r.classification === 'personal') ? 'personal' : classified[0].classification;
      merged.sourceClassifications = Object.assign({},...classified.map(r => ({[r.id]:r.classification,...r.sourceClassifications})));
    }
    for (const r of rows) if (r.lastCorrespondence?.date > (merged.lastCorrespondence?.date ?? -Infinity))
      merged.lastCorrespondence = r.lastCorrespondence;
    byId.set(merged.id,merged);
  }
  return [...byId.values()];
}
