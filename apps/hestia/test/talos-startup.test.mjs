import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { freePort, until } from './helpers.mjs';
import { git } from '../server/git.js';

process.env.TALOS_LEGACY_EXECUTION = '1';

test('real startup fences held legacy retries on two restarts; HTTP build hands off a displayed proposal once', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'talos-startup-'));
  const root = fileURLToPath(new URL('../', import.meta.url));
  const data = process.env.APP_AI_DATA = path.join(temp, 'data');
  const store = await import('../server/store.js');
  const talos = await import('../server/talos.js');
  const repo = 'fburgerdev/project-atlas';
  const source = store.createThread({ title: 'Planning' });
  talos.propose(source, { repo, title: 'Independent', markdown: '# Independent\n\nImplement a clock.', scopes: ['apps/chronos'] });
  const held = store.createThread({ title: 'Interrupted builder', kind: 'batch-builder' });
  const q = store.createThread({ title: 'Queue', kind: 'build-queue' });
  store.updateThread(held.id, { repo, batchQueue: q.id, state: 'working', turnPrompt:'legacy prompt',
    held:{kind:'retry',until:1}, remerge:{at:1}, repoBranch:'legacy', repoMain:'main' });
  store.updateThread(q.id, { queueRepo: repo,
    waitingItems:[{ id:'parked', title:'Old plan', brief:'Old Markdown', source:source.id }],
    activeBatch:{ builder:held.id, items:[{id:'active', title:'Old batch', brief:'Partly built'}] } });
  const seed = path.join(temp, 'seed');
  await git(temp,['init','-b','main',seed]);
  await git(seed,['-c','user.name=Test','-c','user.email=test@example.com','commit','--allow-empty','-m','vault']);
  const port = await freePort();
  await fs.writeFile(path.join(data, 'config.json'), JSON.stringify({ port, brainRepo:seed, dataRepo:'',
    cards:{auto:false}, repair:{enabled:false}, limits:{checkMs:200} }));
  const base = 'http://127.0.0.1:' + port;
  let child;
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const exited = once(child, 'exit');
    child.kill(); await exited;
  }
  t.after(async () => { await stop(); await fs.rm(temp,{recursive:true,force:true,maxRetries:5}); });
  async function start() {
    child = spawn(process.execPath, ['server/index.js'], { cwd:root, stdio:'ignore',
      env:{...process.env, APP_AI_FAKE:'1',APP_AI_FAKE_SPEED:'0.04'} });
    // The listener opens before the startup clone and refresh finish. Restarting
    // mid-checkout can leave the next process with an unusable vault.
    await until(async () => {
      const { brain } = (await (await fetch(base + '/api/state')).json()).brain;
      if (brain.error) throw Error(brain.error);
      return brain.ready && brain.refreshedAt;
    }, 'Hestia startup vault refresh');
  }
  const inventory = async () => (await (await fetch(base + '/api/talos/plans')).json()).plans;
  for (let boot = 0; boot < 3; boot++) {
    await start();
    const plans = await inventory();
    assert.deepEqual(plans.filter(p => p.status !== 'draft').map(p => p.id).sort(), ['active','parked']);
    assert.equal(plans.find(p => p.status === 'draft')?.id, source.talosDraft.id);
    assert.equal(plans.find(p => p.id === 'parked').status,'preserved');
    const original = JSON.parse(await fs.readFile(path.join(data,'threads',held.id,'thread.json')));
    assert.equal(original.held,null);
    assert.equal(original.remerge,null);
    assert.equal(original.messageCount,0);
    if (boot < 2) await stop();
  }
  const build = async () => {
    const res = await fetch(base + '/api/threads/' + source.id + '/messages', {
      method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'build'}),
    });
    assert.equal(res.status,200);
    return (await res.json()).thread;
  };
  const accepted = await build();
  assert.ok(accepted.talosWaiting);
  assert.equal((await build()).talosLatest, accepted.talosLatest);
  const started = await until(async () => (await inventory()).find(p => p.id === accepted.talosLatest && p.builder), 'new builder starts independently');
  assert.equal(started.markdown,'# Independent\n\nImplement a clock.');
  assert.equal((await inventory()).filter(p => !p.legacy).length,1);
  assert.equal((await fetch(base + '/talos/')).status,200);
});
