// Atlas owns git and process restarts. Only this process knows which work is running.
// A permit names one deployment attempt. A normal stop or transfer never uses it.
export function managedUpdates({channel, gate, busy, status, changed, interval = 1500}) {
  let permit, request, retryAt = 0;
  let seq = 0;
  gate.alsoWhen(() => permit ? 'update' : '');

  function complete(outcome) {
    if (!request) return;
    clearTimeout(request.timer);
    request.resolve(outcome);
    request = undefined;
  }

  function reset(note = '') {
    permit = undefined;
    Object.assign(status, {available:'', target:'', subject:'', applying:false, note});
    if (gate.reason() === 'update') gate.unlock();
    changed();
  }

  function failed() {
    status.error = 'Atlas could not check for updates. It will try again.';
    retryAt = Date.now() + 60000;
    if (gate.reason() === 'update') reset(status.error);
    changed();
  }

  function check(target = '') {
    if (permit) return Promise.resolve('updating');
    if (request) return Promise.resolve('busy');
    if (target && target !== status.target) return Promise.resolve('waiting');
    return new Promise(resolve => {
      const id = ++seq;
      const fail = () => {
        if (request?.id !== id) return;
        failed();
        complete('error');
      };
      request = {id, target, resolve, timer:setTimeout(fail, 30000)};
      try { channel.send({atlas:'update-check', id}, err => { if (err) fail(); }); }
      catch { fail(); }
    });
  }

  channel.on('message', msg => {
    if (msg?.atlas === 'update-result' && request?.id === msg.id) {
      if (msg.outcome === 'current') reset();
      else if (msg.outcome === 'busy') retryAt = Date.now() + 5000;
      else failed();
      complete(msg.outcome);
    }
    if (msg?.atlas === 'update-clear' && !permit && status.target) reset();
    if (msg?.atlas === 'update-cancel' && permit?.id === msg.id) {
      reset('Atlas cancelled the update. Work can continue.');
    }
    if (msg?.atlas !== 'update-offer' || !msg.id || !msg.target || permit) return;
    const force = request?.target === msg.target;
    const ready = !gate.holder() && gate.reason() !== 'handover' && (force || !busy());
    if (ready) permit = {id:msg.id, force};
    Object.assign(status, {checkedAt:Date.now(), target:msg.target, available:msg.target.slice(0,7),
      subject:msg.subject, applying:ready, note:'', error:''});
    changed();
    complete(ready ? 'updating' : 'waiting');
    channel.send({atlas:'update-decision', id:msg.id, ready}, () => {});
  });

  // One retry on becoming idle, even when the user chose not to lock.
  const timer = setInterval(() => {
    if (status.target && !permit && !request && Date.now() >= retryAt && !gate.holder() && gate.reason() !== 'handover' && !busy()) check();
  }, interval);
  timer.unref();
  return {check, forced:id => Boolean(id && permit?.id === id && permit.force),
    close:() => clearInterval(timer)};
}
