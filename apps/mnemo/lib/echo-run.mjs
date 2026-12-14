import {companyEcho} from './company-echo.mjs';
import {assembleSnapshot} from './echo-layout.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

export async function renderDataHomeEcho(dataRoot, outputDir, ownerExport, liveChats, owners) {
  const vaultRoot = path.join(dataRoot, 'apps', 'mnemo');
  if (!(await fs.stat(path.join(vaultRoot, 'Core'))).isDirectory()) throw new Error('Mnemo Core unavailable');
  const { collectEchoSources } = await import('./echo-sources.mjs');
  const { renderEcho } = await import('./echo-render.mjs');
  const projection = await collectEchoSources({ dataRoot, liveChats, owners });
  if (ownerExport) {
    const snapshot = await ownerExport();
    if (!Array.isArray(snapshot?.records)) throw new Error('Invalid Hestia Echo export');
    projection.records = snapshot.records;
  }
  await assembleSnapshot(dataRoot,projection);
  await renderEcho({ vaultRoot, outputDir, projection });
  await companyEcho(dataRoot,outputDir);
}

export function createEchoJob({ publish, wake = async () => {}, stateFile, now = Date.now, enabled = () => true, epoch = () => 0,
  intervalMinutes = 60, log = () => {} }) {
  let minutes = Number(intervalMinutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 35_790) {
    log('Echo: invalid interval, using 60 minutes');
    minutes = 60;
  }
  const slot = 120_000;
  let state = { dirty: true, started: null, reconciled: null, sha: null };
  function reload() {
    if (!stateFile) return;
    try { state = JSON.parse(readFileSync(stateFile, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  reload();
  function save(changes) {
    const updated = { ...state, ...changes };
    if (stateFile) {
      writeFileSync(stateFile + '.tmp', JSON.stringify(updated), { mode: 0o600 });
      renameSync(stateFile + '.tmp', stateFile);
    }
    state = updated;
  }
  let pending;
  let timer;
  let manualTimer;
  const status = { intervalMinutes: minutes, running: false, lastSuccess: state.lastSuccess ?? null, sha: state.sha, error: null,
    get queued() { return state.dirty; }, get nextEligibleAt() { return state.started === null ? null : new Date(state.started + slot).toISOString(); } };
  function changed() {
    reload();
    if (!state.dirty) save({ dirty: true });
    return { queued: true, nextEligibleAt: status.nextEligibleAt };
  }
  function tick() {
    if (pending) return pending;
    if (!enabled()) return Promise.resolve({ idle: true });
    reload();
    const at = now();
    if (state.started !== null && at - state.started < slot) return Promise.resolve({ queued: state.dirty, nextEligibleAt: status.nextEligibleAt });
    const ownerEpoch = epoch();
    const reconcile = state.epoch !== ownerEpoch || state.reconciled === null || at - state.reconciled >= minutes * 60_000;
    if (!reconcile && !state.dirty && !state.inFlight) return Promise.resolve({ idle: true });
    save({ started: at, dirty: false, inFlight: true });
    status.running = true;
    pending = Promise.resolve().then(publish).then(async result => {
      const lastSuccess = new Date(now()).toISOString();
      save({ sha: result.sha, lastSuccess, epoch: ownerEpoch, inFlight: false, ...(reconcile && { reconciled: at }) });
      Object.assign(status, result, { lastSuccess, error: null });
      if (!result.same) {
        try { await wake(result.sha); }
        catch (error) { log('Echo consumer wake:', error.message); } // Consumers reconcile from their own cursors.
      }
      return result;
    }).catch(error => {
      save({ dirty: true, inFlight: false });
      status.error = error.message;
      log('Echo:', status.error);
      throw error;
    }).finally(() => { pending = null; status.running = false; });
    return pending;
  }
  function run() {
    if (pending) return pending;
    changed();
    const delay = state.started === null ? 0 : state.started + slot - now();
    if (delay > 0 && !manualTimer) {
      manualTimer = setTimeout(() => { manualTimer = null; automatic(); }, delay);
      manualTimer.unref();
    }
    return tick();
  }
  const automatic = () => Promise.resolve().then(tick).catch(error => log('Echo:', error.message));
  function schedule() {
    timer = setInterval(automatic, slot);
    timer.unref();
  }
  function start() {
    if (timer) return;
    schedule();
    automatic();
  }
  function setIntervalMinutes(value) {
    minutes = status.intervalMinutes = value;
  }
  return { start, run, changed, tick, status, setIntervalMinutes, async drain() {
    if (pending) await pending.catch(() => {}); // Failure is already recorded for retry.
  }, stop() {
    clearInterval(timer); clearTimeout(manualTimer); timer = manualTimer = null;
  } };
}
