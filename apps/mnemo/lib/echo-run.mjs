import fs from 'node:fs/promises';
import path from 'node:path';

export async function renderDataHomeEcho(dataRoot, outputDir) {
  const vaultRoot = path.join(dataRoot, 'apps', 'mnemo');
  if (!(await fs.stat(path.join(vaultRoot, 'Core'))).isDirectory()) throw new Error('Mnemo Core unavailable');
  const { collectEchoSources } = await import('./echo-sources.mjs');
  const { renderEcho } = await import('./echo-render.mjs');
  const projection = await collectEchoSources({ dataRoot });
  await renderEcho({ vaultRoot, outputDir, projection });
}

export function createEchoJob({ publish, intervalMinutes = 60, log = () => {} }) {
  let minutes = Number(intervalMinutes);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 35_790) {
    log('Echo: invalid interval, using 60 minutes');
    minutes = 60;
  }
  let pending;
  let timer;
  const status = { intervalMinutes: minutes, running: false, lastSuccess: null, sha: null, error: null };
  function run() {
    if (pending) return pending;
    status.running = true;
    pending = Promise.resolve().then(publish).then(result => {
      Object.assign(status, result, { lastSuccess: new Date().toISOString(), error: null });
      return result;
    }).catch(error => {
      status.error = error.message;
      log('Echo:', status.error);
      throw error;
    }).finally(() => { pending = null; status.running = false; });
    return pending;
  }
  const tick = () => run().catch(() => {});
  function schedule() {
    timer = setInterval(tick, minutes * 60_000);
    timer.unref();
  }
  function start() {
    if (timer) return;
    schedule();
    tick();
  }
  function setIntervalMinutes(value) {
    minutes = status.intervalMinutes = value;
    if (timer) { clearInterval(timer); schedule(); }
  }
  return { start, run, status, setIntervalMinutes, stop() { clearInterval(timer); timer = null; } };
}
