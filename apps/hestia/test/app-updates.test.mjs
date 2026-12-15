import test from 'node:test';
import assert from 'node:assert/strict';
import { appUpdates } from '../server/app-updates.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('one click runs only the selected update and repeated clicks join it', async () => {
  const calls = [];
  const published = [];
  let allowed = true, finish;
  const update = appUpdates({
    hermes: () => { calls.push('hermes'); return new Promise(resolve => { finish = resolve; }); },
    athena: async () => { calls.push('athena'); throw Error('Owner unavailable'); },
  }, { mayRun:() => allowed, publish:states => published.push(structuredClone(states)) });
  await settle();
  assert.deepEqual(calls, []);
  assert.equal(update.start('constructor').code, 404);
  assert.equal(update.start('hermes').code, 202);
  assert.equal(update.start('hermes').code, 202);
  await settle();
  assert.deepEqual(calls, ['hermes']);
  assert.deepEqual(update.running(), ['hermes']);
  allowed = false;
  assert.equal(update.start('athena').code, 409);
  finish(['Contact suggestions were deferred.']);
  await settle();
  assert.deepEqual(update.running(), []);
  assert.equal(published[0].hermes.status, 'running');
  assert.equal(update.states.hermes.status, 'partial');
  allowed = true;
  assert.equal(update.start('athena').code, 202);
  await settle();
  assert.equal(update.states.athena.status, 'failed');
  assert.equal(update.states.athena.error, 'Owner unavailable');
});
