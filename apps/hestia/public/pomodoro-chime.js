// The audio thread can play through background timer throttling, but its clock
// can pause. Recheck the wall-to-audio mapping while the first tone is pending.
const CLOCK_TOLERANCE = 0.15; // seconds, above ordinary render-quantum jitter
const LATE_LIMIT = 2000; // ms in which a previously armed alarm can catch up

function ring(context, start) {
  return [[660, 0], [880, 0.35], [990, 0.7]].map(([freq, delay]) => {
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t = start + delay;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
    osc.connect(gain).connect(context.destination);
    osc.start(t);
    osc.stop(t + 1.7);
    return osc;
  });
}

export function createPomodoroChime() {
  let round = null;
  let queued = null;

  function cancel() {
    for (const osc of queued?.nodes || []) {
      osc.disconnect();
      osc.stop();
    }
    queued = null;
  }

  return function sync(phase, until, context, now = Date.now()) {
    if (round?.until !== until || round?.phase !== phase) {
      cancel();
      round = { phase, until, armed: false, finished: false };
    }
    if (!until || !context) return;

    const remaining = until - now;
    const audioNow = context.currentTime;
    if (queued && audioNow > queued.start) round.finished = true;
    if (round.finished) {
      // Let the bells decay, but silence the tail on interruption or replacement.
      if (context.state !== 'running') cancel();
      return;
    }
    if (remaining < -LATE_LIMIT || (remaining <= 0 && !round.armed)) {
      cancel();
      round.finished = true;
      return;
    }
    if (context.state !== 'running') {
      cancel();
      return;
    }
    round.armed = true;
    const start = audioNow + Math.max(0, remaining) / 1000;
    if (queued && Math.abs(queued.start - start) <= CLOCK_TOLERANCE) return;
    cancel();
    queued = { start, nodes: ring(context, start) };
  };
}
