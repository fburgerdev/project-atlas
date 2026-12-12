import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connectionUp, isMet, unmetRequired, installState, launcherAction, uniqueId, validRegistry } from '../public/model.js';

test('launcher follows probes and the local runner, including legacy registry IDs', () => {
  const live = { devices: [], selfDevice: 'laptop', probes: {} };
  const app = { id: 'dot', path: 'apps/hestia', installs: [] };
  assert.equal(launcherAction(app, live).label, 'Install');
  app.installs.push({ device: 'laptop', url: 'http://localhost:4500/' });
  live.probes['dot@laptop'] = 'down';
  assert.equal(launcherAction(app, live).label, 'Details');
  assert.equal(launcherAction(app, live, [{ name: 'another', state: 'stopped' }]).label, 'Details');
  assert.equal(launcherAction(app, live, [{ name: 'hestia', state: 'stopped' }]).runner, 'hestia');
  live.probes['dot@laptop'] = 'up';
  assert.equal(launcherAction(app, live).url, app.installs[0].url);
  app.installs[0] = { device: 'laptop', desktop: true };
  assert.equal(launcherAction(app, live).desktop, true);
  live.probes['dot@laptop'] = 'down';
  assert.equal(launcherAction(app, live).label, 'Install');
});

test('a removed automatic owner route disappears despite an old registry URL and an up probe', () => {
  const app = {id:'legacy',path:'apps/athena',installs:[{device:'pi',url:'https://pi.test.ts.net:9443/old/'}]};
  const live = {selfDevice:'laptop',probes:{'legacy@pi':'up'},handovers:{autoPaired:['pi'],owners:{athena:'pi'},services:{}}};
  assert.deepEqual(launcherAction(app,live),{label:'Details'});
  const url = 'https://pi.test.ts.net:14443/athena/';
  live.handovers.services.pi = {athena:url};
  assert.deepEqual(launcherAction(app,live),{label:'Open',url,device:'pi'});
  live.handovers = {owners:{athena:'pi'},manualServices:{pi:{athena:url}}};
  assert.deepEqual(launcherAction(app,live),{label:'Open',url,device:'pi'});
});

const reg = {
  apps: [], places: [],
  connections: [
    { id: 'claude', provides: 'llm', status: 'connected' },
    { id: 'chatgpt', provides: 'llm', status: 'off' },
    { id: 'spotify', provides: 'music', status: 'off' },
    { id: 'github', provides: 'git', check: 'github' },
  ],
};

test('a capability is met by any working provider', () => {
  assert.equal(isMet('llm', reg, {}), true);
  assert.equal(isMet('music', reg, {}), false);
});

test('a live check wins over what is recorded', () => {
  assert.equal(connectionUp({ check: 'github', status: 'connected' }, { github: false }), false);
  assert.equal(isMet('git', reg, { github: true }), true);
  assert.equal(isMet('git', reg, { github: false }), false);
});

test('blocked beats the probe, no url means recorded', () => {
  const echo = { id: 'echo', requires: ['music'] };
  const dot = { id: 'dot', requires: ['llm'] };
  assert.deepEqual(unmetRequired(echo, reg, {}), ['music']);
  assert.equal(installState(echo, { device: 'pi', url: 'x' }, reg, {}, { 'echo@pi': 'up' }), 'blocked');
  assert.equal(installState(dot, { device: 'pi', url: 'x' }, reg, {}, { 'dot@pi': 'down' }), 'down');
  assert.equal(installState(dot, { device: 'pi', url: '' }, reg, {}, {}), 'recorded');
  // A desktop app has no url but is checked on its machine (Odysseus).
  assert.equal(installState(dot, { device: 'pi', url: '', desktop: true }, reg, {}, { 'dot@pi': 'up' }), 'up');
});

test('ids are unique slugs', () => {
  assert.equal(uniqueId('Video Kit', []), 'video-kit');
  assert.equal(uniqueId('Dot', ['dot']), 'dot-2');
});

test('the seed registry has the right shape', () => {
  const seed = JSON.parse(readFileSync(new URL('../seed/registry.json', import.meta.url), 'utf8'));
  assert.equal(validRegistry(seed), true);
  assert.equal(validRegistry({ apps: [] }), false);
});

test('apps keep the registry order, Atlas first', async () => {
  const { sortedApps, isSelfApp } = await import('../public/model.js');
  const apps = [{ id: 'browser', name: 'Odysseus' }, { id: 'dot', name: 'Hestia' }, { id: 'atlas', name: 'Atlas' }, { id: 'echo', name: 'Lyra' }];
  assert.deepEqual(sortedApps(apps).map((a) => a.name), ['Atlas', 'Odysseus', 'Hestia', 'Lyra']);
  assert.ok(isSelfApp(apps[2]) && !isSelfApp(apps[0]));
});
