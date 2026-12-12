import test from 'node:test';
import assert from 'node:assert/strict';
import { createPomodoroChime } from '../public/pomodoro-chime.js';

// Advance wall time and rendered audio independently, as when a tab stays
// awake while its audio context is interrupted. Keep every queue for inspection.
function fixture() {
  const tones = [];
  const context = {
    currentTime: 10,
    state: 'running',
    createGain() {
      return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
    },
    createOscillator() {
      const tone = {
        frequency: {}, connected: false,
        connect(gain) { this.connected = true; return gain; },
        disconnect() { this.connected = false; },
        start(time) { this.startTime = time; },
        stop(time = context.currentTime) { this.stopTime = time; },
      };
      tones.push(tone);
      return tone;
    },
  };
  const sync = createPomodoroChime();
  return { context, tones, sync: (phase, until, now) => sync(phase, until, context, now) };
}

test('work expiry replaces a queued chime when the audio clock lost a minute', () => {
  const { context, sync, tones } = fixture();
  sync('work', 65000, 1000);
  assert.equal(tones[0].startTime, 74);
  context.currentTime = 14;
  sync('work', 65000, 65000);
  assert.deepEqual(tones.slice(0, 3).map(t => [t.connected, t.stopTime]), Array(3).fill([false, 14]));
  assert.deepEqual(tones.slice(3).map(t => [t.frequency.value, t.startTime]),
    [[660, 14], [880, 14.35], [990, 14.7]]);
  sync('work', 65000, 65000); // visibility and settings refresh at the same deadline
  context.currentTime += 1;
  sync('work', 65000, 66000);
  assert.equal(tones.length, 6);
  assert.ok(tones.slice(3).every(t => t.connected));
});

test('a clock still frozen at the rescheduled onset cannot leave a stale alarm', () => {
  const { sync, tones } = fixture();
  sync('work', 5000, 1000);
  sync('work', 5000, 5000);
  sync('work', 5000, 5001);
  sync('work', 5000, 8000);
  assert.equal(tones.length, 6);
  assert.ok(tones.every(t => !t.connected));
});

test('break interruption cancels the queued sound and re-arms on return near expiry', () => {
  const { context, sync, tones } = fixture();
  sync('break', 7000, 1000);
  context.state = 'suspended';
  sync('break', 7000, 2000);
  assert.ok(tones.every(t => !t.connected));
  context.state = 'running';
  sync('break', 7000, 6500);
  sync('break', 7000, 6500);
  assert.equal(tones[3].startTime, 10.5);
  context.currentTime = 10.5;
  sync('break', 7000, 7000);
  assert.equal(tones.length, 6);
  assert.ok(tones.slice(3).every(t => t.connected));
});

test('replacement and stop silence pending tones even beyond the old wall deadline', () => {
  const { sync, tones } = fixture();
  sync('work', 5000, 1000);
  sync('break', 9000, 5001);
  assert.ok(tones.slice(0, 3).every(t => !t.connected));
  assert.ok(tones.slice(3).every(t => t.connected));
  sync('off', 0, 9001);
  assert.equal(tones.length, 6);
  assert.ok(tones.every(t => !t.connected));
});

test('expired loads, late unlocks and stale interrupted rounds stay silent', () => {
  const { context, sync, tones } = fixture();
  sync('work', 1000, 1001);
  context.state = 'suspended';
  sync('break', 4000, 2000);
  context.state = 'running';
  sync('break', 4000, 4001);
  assert.equal(tones.length, 0);
  sync('work', 9000, 5000);
  context.state = 'interrupted';
  sync('work', 9000, 7000);
  context.state = 'running';
  sync('work', 9000, 12000);
  assert.equal(tones.length, 3);
  assert.ok(tones.every(t => !t.connected));
});
