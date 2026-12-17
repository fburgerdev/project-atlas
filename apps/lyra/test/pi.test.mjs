import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playbackHost, prepareOutput } from '../server/pi.js';
import { checkWiredOutput } from '../server/wired-output.js';
import { preferredOutput, resolveHost, switchOutput } from '../public/output.js';

test('legacy preference follows the server on the next play, leaving playback alone during handover', async () => {
  const store = new Map([['echo.device', 'Florians Pi']]);
  assert.equal(preferredOutput(store), 'host');
  store.set('echo.out', 'pi');
  assert.equal(preferredOutput(store), 'host');
  let host = playbackHost('hub', {});
  assert.equal(host.label, 'Hub');
  const devices = async () => ['Hub', 'Office', 'Florians Pi'].map(name => ({ name, id: name + '-id' }));
  const transfers = [];
  const resolve = role => role === 'local' ? 'browser-id' : resolveHost(host, devices, async expected => assert.equal(expected.id, host.id));
  const select = role => switchOutput(role, resolve, id => transfers.push(id), store);
  await select('host');
  await select('local');
  assert.equal(preferredOutput(store), 'local');
  host = playbackHost('laptop', { MUSIC_CONNECT_RECEIVER: 'Office' });
  assert.equal(host.label, 'laptop');
  assert.deepEqual(transfers, ['Hub-id', 'browser-id']);
  await select('host');
  assert.equal(transfers.at(-1), 'Office-id');
});

test('missing, restricted, ambiguous and disconnected receivers preserve the current output', async () => {
  const store = new Map([['echo.out', 'local']]);
  const host = playbackHost('hub', {});
  const d = { name: 'Hub', id: 'receiver' };
  const prepare = async () => { throw Error('Disconnected'); };
  for (const [devices, error] of [[[], /running/], [[{ ...d, is_restricted: true }], /running/], [[d, d], /duplicate/], [[d], /Disconnected/]]) {
    await assert.rejects(switchOutput('host', () => resolveHost(host, async () => devices, prepare), assert.fail, store), error);
    assert.equal(preferredOutput(store), 'local');
  }
  await assert.rejects(switchOutput('host', () => d.id, async () => { throw Error('transfer failed'); }, store), /transfer failed/);
  assert.equal(preferredOutput(store), 'local');
});

test('wired and explicitly paired outputs are checked before transfer', async () => {
  await prepareOutput({}, assert.fail);
  const mac = '00:11:22:33:44:55';
  const env = { MUSIC_BT_SPEAKER: mac };
  const calls = [];
  await prepareOutput(env, async (bin, [action, addr]) => {
    assert.equal(bin, 'bluetoothctl');
    assert.equal(addr, mac);
    calls.push(action);
    return { stdout: calls.length === 3 ? 'Connected: yes' : 'Connected: no' };
  });
  assert.deepEqual(calls, ['info', 'connect', 'info']);
  await assert.rejects(prepareOutput(env, async () => ({ stdout: 'Connected: no' })), /paired speaker/);
});

test('wired playback requires a playback PCM on the selected card', async () => {
  const card = { MUSIC_ALSA_CARD: 'PCH' };
  const list = async path => {
    assert.equal(path, '/proc/asound/PCH');
    return ['pcm0c', 'pcm0p', 'pcm3p'];
  };
  await checkWiredOutput(card, list);
  await checkWiredOutput({ ...card, MUSIC_ALSA_DEVICE: '0' }, list);
  await assert.rejects(checkWiredOutput({ ...card, MUSIC_ALSA_DEVICE: '1' }, list), /Reconnect/);
  await assert.rejects(checkWiredOutput(card, async () => ['pcm0c']), /Reconnect/);
});
