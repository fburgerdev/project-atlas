import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';

for (const app of ['agora','athena','chronos','hermes','mnemo','talos']) {
  test(app + ' dispatched paths and operation documentation', async () => {
    const root = new URL('../../../apps/' + app + '/',import.meta.url);
    const athena = app === 'athena';
    const {catalog} = await import(new URL(athena ? 'lib/inspector.mjs' : 'inspector.mjs',root));
    const handlers = await readFile(new URL(athena ? 'lib/http.mjs' : 'server.mjs',root),'utf8');
    const incoming = new Set(catalog.operations.filter(op => op.to === app).map(op => op.route));
    const literals = [...handlers.matchAll(/(?:\bp|pathname|route)\s*===\s*['"](\/api\/[^'"]+)['"]/g)];
    assert.ok(literals.length, 'Expected literal route branches in the handler');
    for (const [,route] of literals) assert.ok(incoming.has(route),'Missing handler '+route);
    for (const op of catalog.operations) {
      for (const key of ['access','inputs','description','title']) assert.ok(op[key]?.trim(),op.id+' needs '+key);
    }
    assert.ok(catalog.operations.some(op => op.sequence?.length >= 3));
  });
}
