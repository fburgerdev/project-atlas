import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readGtdGraph } from '../lib/gtd-graph.mjs';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { treeStore, workflowDirectory } from '../lib/tree.mjs';
import { gtdOwner } from '../lib/gtd-owner.mjs';
import { dashboardService } from '../lib/dashboard.mjs';

async function fixture(t) {
  const notes = new Map(Object.entries({
    'Core/Horizons/Horizons Index.md': [
      '| Altitude | Holds | File | Review |', '|---|---|---|---|',
      ...[30, 40, 50].map(n => '| ' + n + ',000 ft | level | [[Level ' + n + ']] | annual |')
    ].join('\n'),
    'Core/Projects/Projects Index.md': '## [[Area|An area]]\n- [[Project|Displayed]] — notes\n## Standalone\n- [[Solo]]',
    'Core/Next Actions.md': '## [[Project|Displayed]]\n- [ ] First\n- [ ] First\n## Standalone\n- [ ] [[Project]] is mentioned',
    'Core/Waiting For.md': '# Waiting on a person\n## Area\n| Person | Waiting on | Chase by |\n|---|---|---|\n| [[Person|Supplier]] | Price | Tomorrow |\n# Waiting on a trigger\n| Item | Trigger |\n|---|---|\n| File | Arrival |',
    'Core/Areas/Area.md': 'goal: Help',
    'Core/Projects/Solo.md': 'goal: Finish',
    ...Object.fromEntries([30,40,50].map(n => ['Core/Horizons/Level ' + n + '.md', 'Horizon text'])),
    'Core/Someday.md': '- Try it',
    'Core/Projects/Project.md': '**Status:** paused'
  }));
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://local');
    assert.equal(req.method, 'GET');
    if (url.pathname === '/api/list') {
      const prefix = url.searchParams.get('prefix');
      const paths = [...notes.keys()].filter(path => path.startsWith(prefix + '/')).sort();
      return res.end(JSON.stringify({ notes: paths.map(path => ({ path })) }));
    }
    const path = url.searchParams.get('path') || 'Core/Horizons/' + url.searchParams.get('link') + '.md';
    const value = notes.get(path);
    res.writeHead(value === undefined ? 404 : 200);
    res.end(JSON.stringify({ path, text: value }));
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
  assert.ok(nodes.every(n => n.type !== 'calendar'));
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
  notes.delete('Core/Waiting For.md');
  await assert.rejects(readGtdGraph(url), /404/);
});

test('cutover follows horizon and project order and upgrades matching nodes and workflow data', async t => {
  const { url, notes } = await fixture(t);
  notes.set('Core/Horizons/Level 30.md', '## Order\n1. [[Zoo]]\n2. [[Area]]');
  notes.set('Core/Areas/Zoo.md', 'goal: Wildlife');
  notes.set('Core/Projects/Projects Index.md', '## [[Area]]\n- [[Solo]]\n- [[Project]]\n## [[Zoo]]');
  notes.set('Core/Waiting For.md', '## Waiting on a person\n### [[Project|Pilot]]\n| Person | Waiting on | Chase by |\n|---|---|---|\n| Ana | Signed quote | 15-12-2026 |');
  const dir = mkdtempSync(path.join(tmpdir(), 'athena-migrate-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const definitions = workflowDirectory(dir);
  const file = path.join(definitions,'gtd.json');
  const old = JSON.parse(readFileSync(file, 'utf8'));
  old.instructions = 'Local instructions';
  delete old.types.someday;
  old.types.calendar = old.types.project;
  writeFileSync(file, JSON.stringify(old));
  const trees = treeStore(path.join(dir,'trees'), workflowDirectory(dir));
  const project = 'preexisting-identity', contextPath = 'Core/Projects/Project.md';
  trees.transaction('gtd', snapshot => {
    snapshot.nodes.push({id:project, title:'Project', parent:null, type:'project', state:'active', details:{path:contextPath}},
      {id:'local', title:'Local action', type:'next-action', parent:project, state:'active'});
    return {};
  });
  const owner = gtdOwner({trees, boundary:async () => 'cutover', importGraph:() => readGtdGraph(url)});
  await owner.ready();
  const {nodes,definition,revision} = trees.read('gtd');
  assert.equal(definition.instructions, 'Local instructions');
  assert.ok(definition.types.someday);
  assert.deepEqual(nodes.filter(n => n.type === 'area').map(n => n.title), ['Zoo','Area']);
  assert.deepEqual(nodes.filter(n => n.type === 'project').map(n => n.title), ['Solo','Project']);
  const current = nodes.find(n => n.id === project);
  assert.equal(current.parent,'Core/Areas/Area.md');
  assert.equal(current.state,'paused');
  assert.equal(nodes.find(n => n.id === 'local').parent,project);
  const wait = nodes.find(n => n.type === 'waiting-for');
  assert.equal(wait.parent, project);
  assert.equal(wait.details.chaseBy, '15-12-2026');
  assert.throws(() => trees.apply('gtd',{revision,op:'add',type:'calendar',title:'Deadline'}));
  trees.apply('gtd',{revision, op:'rename', id:project, title:'Renamed'});
  assert.equal(trees.read('gtd').nodes.find(n => n.id === project).details.path,contextPath);
  let title = 'Visit';
  const dashboard = dashboardService({dir,trees,service:owner,readCalendar:async () => ({
    entries:[{id:'date',title,kind:'task',when:'Friday',assignments:{athena:project}}]})});
  const first = (await dashboard.read()).graph.nodes.find(n => n.type === 'calendar');
  assert.equal(first.parent,project);
  title = 'Visit postponed';
  assert.equal((await dashboard.read()).graph.nodes.find(n => n.id === first.id).title,'Friday — Visit postponed');
  assert.ok(!readFileSync(path.join(dir,'dashboard-history.json'),'utf8').includes('chronos/date'));
  assert.ok(trees.read('gtd').nodes.every(n => n.type !== 'calendar'));
});

test('a responsive, empty Mnemo starts without legacy GTD files, a partial vault stays recoverable', async t => {
  const { url, notes } = await fixture(t);
  notes.clear();
  assert.deepEqual((await readGtdGraph(url)).nodes, []);
  notes.set('Core/Projects/Pilot.md','An existing project');
  await assert.rejects(readGtdGraph(url), /Incomplete Mnemo GTD import/);
});
