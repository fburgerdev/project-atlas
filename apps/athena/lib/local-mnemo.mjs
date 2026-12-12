import { readdirSync } from 'node:fs';
import path from 'node:path';
import { createVault } from '../../mnemo/lib/vault.mjs';
import { readGtdGraph } from './gtd-graph.mjs';

// The same importer must enforce exactly the same legacy rules on both devices.
// A missing/unreadable checkout must never look like an empty new workspace.
export function localSources(directory) {
  const vault = createVault(directory);
  function refresh(force = false) {
    readdirSync(path.join(directory, 'Core'));
    vault.refresh({force});
  }
  function lookup(url) {
    const query = url.searchParams;
    if (url.pathname === '/api/list') return Response.json({ notes: vault.list(query.get('prefix')) });
    if (url.pathname !== '/api/note') throw new Error('Unsupported Mnemo read');
    const exact = query.get('path');
    const note = vault.note(exact || query.get('link'));
    if (!note || (exact && note.path !== exact)) return new Response(null, {status:404});
    return Response.json(note);
  }
  return {
    async importGraph() {
      refresh(true);
      return readGtdGraph('http://mnemo.local', lookup);
    },
    async context(_record, query) {
      refresh();
      return vault.search(query, {layers:['Core'],limit:5});
    },
  };
}
