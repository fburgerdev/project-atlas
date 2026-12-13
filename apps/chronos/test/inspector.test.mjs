import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {catalog,incomingOperation} from '../inspector.mjs';
import {createServer} from '../server.mjs';
import {assertOperationCoverage} from '../../../packages/lib-ui/inspector-coverage.mjs';

test('calendar handlers and peer clients have directed map operations',()=>{
  const inventory=[];
  function group(from,to,method,routes) {
    for(const route of routes.split(' ')) inventory.push({from,to,method,route});
  }
  group('calendar','chronos','GET','/api/entries/:id /api/status /api/lookups /api/projects /calendar.ics');
  group('hestia','chronos','GET','/api/entries /api/conflicts /api/events');
  group('hestia','chronos','POST','/api/refresh /api/mutate /api/assign');
  group('atlas','chronos','GET','/api/health');
  group('calendar','chronos','POST','/api/view/refresh /api/view/assign');
  group('chronos','hermes','GET','/api/hierarchy');
  group('chronos','athena','GET','/api/trees /api/trees/:workflow /api/calendar');
  group('chronos','athena','POST','/api/calendar /api/calendar/classify');
  group('chronos','atlas','GET','/api/discovery');
  group('chronos','agora','GET','/api/hierarchy');
  group('chronos','google','POST','/token');
  const events='/calendar/v3/calendars/primary/events';
  group('chronos','google','POST',events);
  for(const method of ['PATCH','DELETE']) group('chronos','google',method,events+'/:id');
  assertOperationCoverage(catalog,inventory);
  for(const op of inventory.filter(o=>o.to==='chronos'))
    assert.ok(incomingOperation(op.method,op.route.replace(':id','private-id')));
});

test('local history retains redacted failures across restarts',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'chronos-map-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  async function start(){
    const server=createServer({dataDir:dir,core:dir,atlas:'off',serviceKey:'unit'});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    return {get:(route,init)=>fetch('http://127.0.0.1:'+server.address().port+route,init),
      close:()=>new Promise(resolve=>server.close(resolve))};
  }
  const first=await start();
  try {
    for (const route of ["/","/?view=app","/calendar"]) {
      const page = await (await first.get(route)).text();
      assert.match(page, /id="calendar"/);
      assert.ok(page.includes('<script defer src="/packages/lib-ui/view-switch.js"></script>'));
    }
    assert.match(await (await first.get('/inspector')).text(), /id="inspector"/);
    assert.equal((await first.get('/api/mutate',{method:'POST'})).status,403);
    assert.equal((await first.get('/api/events?query=private-name')).status,400);
    assert.equal((await first.get('/api/inspector/catalog',{headers:{Forwarded:'for=external'}})).status,403);
    await first.get('/api/inspector/exchanges');
  } finally {await first.close();}
  const second=await start();
  try {
    const {rows}=await (await second.get('/api/inspector/exchanges?operation=events')).json();
    assert.deepEqual(rows.map(r=>r.status),[400]);
    assert.doesNotMatch(JSON.stringify(rows),/private-name/);
  } finally {await second.close();}
});
