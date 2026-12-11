import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readGtdGraph } from '../lib/gtd-graph.mjs';

async function fixture(t) {
  const notes = new Map(Object.entries({
    'Core/Horizons/Horizons Index.md': [
      '| Altitude | Holds | File | Review |', '|---|---|---|---|',
      ...[30, 40, 50].map(n => '| ' + n + ',000 ft | level | [[Level ' + n + ']] | annual |')
    ].join('\n'),
    'Core/Projects/Projects Index.md': '## [[Area|An area]]\n- [[Project|Displayed]] — notes\n## Standalone\n- [[Solo]]',
    'Core/Next Actions.md': '## [[Project|Displayed]]\n- [ ] First\n- [ ] First\n## Standalone\n- [ ] [[Project]] is mentioned',
    'Core/Waiting For.md': '# Waiting on a person\n## Area\n| Person | Waiting on | Chase by |\n|---|---|---|\n| [[Person|Supplier]] | Price | Tomorrow |\n# Waiting on a trigger\n| Item | Trigger |\n|---|---|\n| File | Arrival |',
    'Core/Calendar.md': '| When | What | Project |\n|---|---|---|\n| Monday | Deadline | [[Project|Displayed]] |\n| Friday | [[Solo]] mentioned | — |',
    'Core/Someday.md': '- Try it',
    'Core/Projects/Project.md': '**Status:** paused'
  }));
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    assert.equal(req.method, 'GET');
    if (url.pathname === '/api/list') {
      const prefix = url.searchParams.get('prefix');
      const names = prefix.endsWith('/Areas') ? ['Area'] : ['Projects Index', 'Project', 'Solo'];
      return res.end(JSON.stringify({ notes: names.map(name => ({ path: prefix + '/' + name + '.md', title: name })) }));
    }
    const value = notes.get(url.searchParams.get('path'));
    res.writeHead(value === undefined ? 404 : 200);
    res.end(JSON.stringify({ text: value }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { url: 'http://127.0.0.1:' + server.address().port, notes };
}

test('projects the canonical hierarchy, preserves duplicates and does not infer owners from prose', async t => {
  const { url, notes } = await fixture(t);
  const { source, nodes } = await readGtdGraph(url);
  assert.equal(source, 'Mnemo');
  const at = title => nodes.find(n => n.title === title);
  const owner = title => nodes.find(n => n.id === at(title).parent)?.title ?? null;
  assert.equal(owner('Level 50'), null);
  assert.equal(owner('Level 40'), 'Level 50');
  assert.equal(owner('Level 30'), 'Level 40');
  assert.equal(owner('Area'), 'Level 30');
  assert.equal(owner('Project'), 'Area');
  assert.equal(at('Project').state, 'paused');
  assert.equal(owner('Solo'), null);
  assert.equal(at('Solo').state, undefined);
  assert.equal(owner('First'), 'Project');
  assert.equal(owner('Project is mentioned'), null);
  assert.equal(owner('Supplier — Price'), 'Area');
  assert.equal(owner('File — Arrival'), null);
  assert.equal(owner('Monday — Deadline'), 'Project');
  assert.equal(owner('Friday — Solo mentioned'), null);
  assert.equal(at('Try it').state, 'someday');
  assert.equal(nodes.filter(n => n.title === 'First').length, 2);
  assert.equal(new Set(nodes.map(n => n.id)).size, nodes.length);
  notes.set('Core/Waiting For.md', notes.get('Core/Waiting For.md').replace('Tomorrow', 'Friday'));
  const updated = (await readGtdGraph(url)).nodes;
  assert.deepEqual(updated.map(n => n.id), nodes.map(n => n.id));
  assert.equal(updated.find(n => n.type === 'waiting-for').details.fields['chase by'],'Friday');
});

test('rejects missing required notes and invalid dependencies', async t => {
  const { url, notes } = await fixture(t);
  notes.set('Core/Projects/Projects Index.md', '## Area\n- [[Missing project]]');
  await assert.rejects(readGtdGraph(url), /Unresolved project/);
  notes.delete('Core/Calendar.md');
  await assert.rejects(readGtdGraph(url), /404/);
});
