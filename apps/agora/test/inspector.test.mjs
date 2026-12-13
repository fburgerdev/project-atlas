import {createServer} from '../server.mjs';
import {catalog} from '../inspector.mjs';
import {assertOperationCoverage} from '../../../packages/lib-ui/inspector-coverage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('every API branch has a documented consumer and operation',async () => {
  const source = await fs.readFile(new URL('../server.mjs',import.meta.url),'utf8');
  const peers = {'/api/health':'atlas','/api/hierarchy':'chronos','/api/directory':'operator'};
  const routes = new Set([...source.matchAll(/route === '(\/api\/[^']+)'/g)].map(m=>m[1]));
  const inventory = Array.from(routes,route =>
    ({from:peers[route],to:'agora',method:'GET',route}));
  assertOperationCoverage(catalog,inventory);
});

test('Agora maps service and directory operations and keeps personal records inside the local boundary',async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'agora-test-'));
  const server = createServer({brain:root,ownerLogin:'owner@example.test',directory:path.join(root,'traffic')});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root,{recursive:true,force:true});
  });
  const dir = path.join(root,'Core','People');
  await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'People Index.md'),'## One\n- [[Example]]\n## Two\n- [[Example]]');
  await fs.writeFile(path.join(dir,'Example.md'),'Mail: secret@example.org');
  const get = (route,headers) => fetch('http://127.0.0.1:'+server.address().port+route,{headers});
  for (const op of catalog.operations) assert.equal((await get(op.route+'?private=query')).status,200);
  for (const route of ["/","/?view=app"]) {
    const page = await (await get(route)).text();
    assert.match(page, /id="directory" hidden/);
    assert.match(page, /id="search" type="search"/);
    assert.doesNotMatch(page, /secret@example|Example/);
    assert.ok(page.includes('<script defer src="/packages/lib-ui/view-switch.js"></script>'));
  }
  assert.match(await (await get('/directory.js')).text(),/fetch\('\/api\/directory'/);
  const listing = await (await get('/api/directory')).json();
  assert.equal(listing.nodes.find(n=>n.type==='person').parentIds.length,2);
  assert.doesNotMatch(JSON.stringify(listing),/secret|aliases|phones|emails/);
  assert.equal((await get('/directory.css')).status,200);
  const paired = {forwarded:'for=unknown','tailscale-user-login':'owner@example.test'};
  assert.deepEqual(await (await get('/api/directory',paired)).json(),listing);
  assert.equal((await get('/api/directory',{...paired,'tailscale-user-login':'other@example.test'})).status,403);
  assert.equal((await get('/api/directory',{...paired,origin:'https://remote.test'})).status,403);
  assert.equal((await get('/api/hierarchy',paired)).status,403);
  assert.match(await (await get('/inspector')).text(), /id="inspector"/);
  const json = async route => (await get('/api/inspector/'+route)).json();
  assert.deepEqual((await json('catalog')).operations.map(o=>o.route).sort(),['/api/directory','/api/health','/api/hierarchy']);
  const groups = (await json('data')).nodes;
  assert.equal(groups.length,2);
  const persons = await Promise.all(groups.map(async g => (await json('data?parent='+g.id)).nodes[0]));
  assert.deepEqual(persons[0],persons[1]);
  assert.ok((await json('data?parent='+persons[0].id)).nodes.some(n => n.title.includes('secret@example.org')));
  for (const route of ['/api/hierarchy','/api/directory','/api/inspector/catalog','/api/inspector/data','/api/inspector/exchanges']) {
    assert.equal((await get(route,{origin:'https://remote.test'})).status,403);
    assert.equal((await get(route,{'x-forwarded-for':'127.0.0.1'})).status,403);
  }
  await fs.rm(dir,{recursive:true});
  assert.equal((await get('/api/hierarchy')).status,503);
  const {rows} = await json('exchanges?operation=hierarchy');
  assert.deepEqual(rows.map(row=>row.status),[503,403,403,403,200]);
  assert.deepEqual(rows.at(-1).response,{nodes:{items:3}});
  assert.deepEqual(rows[0].response,{error:'text'});
  assert.doesNotMatch(JSON.stringify(rows),/secret|Example|private=query/);
  const traffic = await json('exchanges');
  assert.equal(traffic.rows.length,13);
  assert.doesNotMatch(JSON.stringify(traffic),/secret|Example/);
});
