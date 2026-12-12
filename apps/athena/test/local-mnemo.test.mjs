import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { localSources } from '../lib/local-mnemo.mjs';

test('a Hub with the checkout alone imports the same project and can search its context',async t=>{
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'athena-hub-'));
  t.after(() => fs.rm(dir, {recursive:true,force:true}));
  const source = localSources(dir);
  await assert.rejects(source.importGraph(), /ENOENT/);
  const put = async (file,text) => {
    const name = path.join(dir,'Core',file+'.md');
    await fs.mkdir(path.dirname(name),{recursive:true});
    await fs.writeFile(name,text);
  };
  const levels = [50,40,30];
  await put('Horizons/Horizons Index',levels.map(n => '| '+n+',000 ft | level | [[Level '+n+']] |').join('\n'));
  for (const n of levels) await put('Horizons/Level '+n,'Horizon '+n);
  await put('Projects/Projects Index','## Standalone\n- [[Pilot]]');
  await put('Projects/Pilot','Plan a workshop');
  for (const list of ['Next Actions','Waiting For','Someday']) await put(list,'');
  const graph = await source.importGraph();
  assert.ok(graph.nodes.some(node => node.title === 'Pilot' && node.type === 'project'));
  assert.ok((await source.context({},'workshop')).some(row => row.path === 'Core/Projects/Pilot.md'));
});
