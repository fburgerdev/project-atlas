import test from 'node:test';
import assert from 'node:assert/strict';
import { hestiaMovedToTarget } from '../director-readiness.mjs';

test('only an acknowledged Hestia move to this Director target retires the old profile', async () => {
  const record = {phase:'away', from:'a', to:'b'};
  const worker = {supported:true, running:false, fenced:true};
  const peer = {device:'b', runtimeReady:true, workers:['hestia']};
  const good = {device:'a',target:'b',record,owner:'b',worker,report:async () => peer};
  assert.equal(await hestiaMovedToTarget(good),true);
  for (const change of [{target:'c'}, {owner:'a'}, {record:{...record,phase:'sending'}},
    {worker:{...worker,running:true}}, {worker:{...worker,fenced:false}},
    {worker:{...worker,supported:false}}, {report:async()=>({...peer,workers:[]})},
    {report:async()=>({...peer,device:'c'})}, {report:async()=>({...peer,runtimeReady:false})}])
    assert.equal(await hestiaMovedToTarget({...good,...change}),false);
  await assert.rejects(hestiaMovedToTarget({...good, report:async()=>{throw Error('offline');}}),/offline/);
});
