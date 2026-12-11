import test from 'node:test';
import assert from 'node:assert/strict';
import { runningSlide, runningStep } from '../public/model.js';

const web = { appId: 'hestia', key: 'pi/hestia', status: 'running', previewUrl: 'https://pi.example/' };
const laptop = { ...web, key: 'laptop/hestia' };

test('empty list has no selected instance or preview', () => {
  assert.deepEqual(runningSlide([], web.key), { index: 0, row: null, preview: '' });
});

test('keyboard and horizontal swipes traverse instances, vertical gestures keep selection', () => {
  for (const step of [runningStep('ArrowRight'), runningStep('', -70, 5)]) {
    assert.equal(runningSlide([web, laptop], web.key, step).row, laptop);
  }
  assert.equal(runningStep('ArrowLeft'), -1);
  assert.equal(runningStep('', 80, 10), -1);
  assert.equal(runningStep('', 25, 100), 0);
  assert.equal(runningStep('', 5, 0), 0);
});

test('selection follows instance key on reorder, then falls back when removed', () => {
  assert.equal(runningSlide([laptop, web], web.key).row, web);
  assert.equal(runningSlide([laptop], web.key).row, laptop);
});

test('only a reachable web instance can supply an embedded preview', () => {
  assert.equal(runningSlide([web]).preview, web.previewUrl);
  for (const override of [{ native: true }, { appId: 'atlas' }, { status: 'unverified' }, { status: 'unreachable' }]) {
    assert.equal(runningSlide([{ ...web, ...override }]).preview, '');
  }
});
