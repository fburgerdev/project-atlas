import { refreshQuestions } from './athena.js';
import { log } from './config.js';

const EVERY_MS = 3 * 60_000;
let timer = null;
let firstRound = null;
let busy = false;
let saidDown = false;

// Only the active host reconciles cards. Athena owns incoming and outgoing waiting changes.
export function start({ mayRunHere = () => true, config = {} } = {}) {
  stop();
  const round = async () => {
    if (busy || !mayRunHere()) return;
    busy = true;
    try {
      await refreshQuestions(config);
      saidDown = false;
    } catch (err) {
      if (!saidDown) log(`waiting for: ${err.message}`);
      saidDown = true;
    } finally { busy = false; }
  };
  timer = setInterval(round, EVERY_MS);
  timer.unref?.();
  firstRound = setTimeout(round, 60_000);
  firstRound.unref?.();
}

export function stop() {
  if (timer) clearInterval(timer);
  if (firstRound) clearTimeout(firstRound);
  firstRound = null;
  timer = null;
}
