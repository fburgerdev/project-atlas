import test from 'node:test';
import assert from 'node:assert/strict';
import { hestiaHandover } from '../hestia-handover.mjs';

test('Hestia uses the local conversation gate and only its actual configured peer', async () => {
  const config = {port:4317, remote:'https://hub.example.test/'};
  const status = {enabled:true, active:'local', choice:'local', remote:'https://hub.example.test'};
  const choices = [];
  const read = () => hestiaHandover({config,device:'laptop',devices:[{id:'hub',dns:'hub.example.test'}],
    async request(url, options) {
      assert.equal(url,'http://127.0.0.1:4317/api/link');
      if (options.method === 'POST') choices.push(JSON.parse(options.body).choice);
      return Response.json(status);
    }});
  const local = await read();
  assert.deepEqual(local.status.peers,['hub']);
  await assert.rejects(local.move({target:'pi'}),/changed/);
  await local.move({target:'hub'});
  status.choice = 'remote';
  status.step = 'Waiting for an active turn';
  const busy = await read();
  assert.equal(busy.status.progress,status.step);
  await assert.rejects(busy.move({target:'hub'}),/changed/);
  status.active = 'remote';
  const remote = await read();
  assert.equal(remote.owner,'hub');
  await remote.move({acquire:'hub'});
  assert.deepEqual(choices,['remote','local']);
  status.remote = 'https://other.example.test';
  await assert.rejects(read(),/changed/);
});
