import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDevices } from '../server/pi.js';

test('paired Bluetooth devices are read from bluetoothctl', () => {
  assert.deepEqual(parseDevices('Device 00:45:D5:14:2B:30 MD 43917\nDevice AA:BB:CC:DD:EE:FF Kopfhörer\n'), [
    { mac: '00:45:D5:14:2B:30', name: 'MD 43917' }, { mac: 'AA:BB:CC:DD:EE:FF', name: 'Kopfhörer' }]);
  assert.deepEqual(parseDevices('No default controller available'), []);
});
