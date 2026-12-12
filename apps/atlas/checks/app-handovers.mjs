// Run from a checkout with the app dependencies installed. Both devices use
// disposable homes, private ports and a local bare Git repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { once } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunner } from '../runner.mjs';
import { createSecrets } from '../secrets.mjs';
import { createTransferData } from '../transfer-data.mjs';
import { createTransferCoordinator, transferAdapters } from '../transfer-coordinator.mjs';
import { transferApps, lifecycleFor } from '../transfer-contracts.mjs';

const repo = fileURLToPath(new URL('../../../',import.meta.url));
test('each shared HTTP server moves between two real runners and back', {timeout:180000}, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-roundtrip-'));
  const apps = transferApps.filter(name => ['http-ipc-v1','hestia-ipc-v1'].includes(lifecycleFor(name)));
  const runners = {}, nodes = {};
  t.after(async () => {
    await Promise.all(Object.values(runners).map(runner => runner.stopAll()));
    await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const remote = path.join(root,'data.git');
  execFileSync('git',['init','-q','--bare',remote]);
  const key = path.join(root,'identity');
  execFileSync('age-keygen',['-o',key],{stdio:'ignore'});
  process.env.ATLAS_AGE_IDENTITY = key;
  delete process.env.ATLAS_AGE_RECIPIENT;
  const secrets = createSecrets();
  assert.ok((await secrets.init()).available);
  for (const id of ['laptop','hub']) {
    const dir = path.join(root,id);
    const ports = {};
    for (const app of apps) {
      const probe = net.createServer().listen(0,'127.0.0.1');
      await once(probe,'listening');
      ports[app] = probe.address().port;
      await new Promise(resolve => probe.close(resolve));
    }
    const brain = path.join(dir,'brain');
    await fs.mkdir(brain,{recursive:true});
    const dataFor = name => path.join(dir,'data-home','apps',name);
    const activating = new Set();
    const runner = runners[id] = createRunner({repo, ports, brain, dataFor, logDir:dir,
      names:id === 'laptop' ? [...apps] : [], stateFile:path.join(dir,'timers.json'),
      launchAllowed:name => nodes[id].permitsRun(name) || activating.has(name),
      runtimeEnv:() => ({APP_AI_FAKE:'1',APP_AI_BRAIN_REPO:path.join(dir,'empty.git'),APP_AI_DATA_REPO:'',
        HOME:dir,USERPROFILE:dir,LOCALAPPDATA:dir,ATLAS_URL:'off',HERMES_NO_SYNC:'1',
        KTESIOS_DATA:path.join(dir,'private'),MNEMO_DATA:path.join(dir,'reader'),
        CHRONOS_KEY_FILE:path.join(dir,'chronos.key'),MNEMO_PORT:''})});
    const data = createTransferData({repo:remote, stateDir:path.join(dir,'transfer'),dataFor,secrets});
    nodes[id] = createTransferCoordinator({file:path.join(dir,'journal.json'),device:() => id,
      peers:() => ['laptop','hub'].filter(peer => peer !== id),
      request:(peer,op,body) => nodes[peer].receive(id,op,body),
      ...transferAdapters({runner,data,activating,preflight:async (app,role) => {
        if (role === 'target') await runner.transfer.prepare(app);
      },installed:async () => {}})});
    await runner.init();
  }
  for (const app of apps) await t.test(app, async () => {
    await runners.laptop.transfer.verifyStarted(app).catch(async error => {
      t.diagnostic(await fs.readFile(path.join(root,'laptop',app+'.log'),'utf8').catch(() => 'No child log'));
      throw error;
    });
    const record = await nodes.laptop.move(app,'hub');
    assert.equal(record.phase,'away');
    assert.equal(runners.laptop.transfer.inspect(app).running,false);
    assert.ok(await runners.hub.health(app));
    await nodes.hub.move(app,'laptop',null,record.id);
    assert.equal(runners.hub.transfer.inspect(app).running,false);
    assert.ok(await runners.laptop.health(app));
  });
});
