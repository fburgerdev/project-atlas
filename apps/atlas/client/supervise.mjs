// Wrap the single HTTP handler before listen(). An aborted socket can close
// while an async handler is still writing, so also wait for its promise.
export function supervise(server, stopBackground, parent = process) {
  if (!parent.send) return server;
  const handlers = server.listeners('request');
  if (handlers.length !== 1 || server.listening) throw Error('Expected one HTTP handler before listen');
  const [handler] = handlers;
  const pending = new Set();
  let closing = false;
  server.off('request', handler);
  server.on('request', function (req, res) {
    if (closing) return res.writeHead(503, { Connection:'close' }).end();
    const task = Promise.resolve(handler.call(this, req, res));
    pending.add(task);
    task.finally(() => pending.delete(task));
  });
  async function drain() {
    if (closing) return;
    closing = true;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await Promise.all(pending);
    await stopBackground?.();
    // Allow outstanding filesystem callbacks to finish naturally. Atlas
    // requires both the receipt and clean process exit before publication.
    if (parent.connected) parent.send({ atlas:'drained' }, () => parent.disconnect?.());
  }
  parent.on('message', msg => { if (msg?.atlas === 'drain') void drain(); });
  parent.once('disconnect', drain);
  server.once('listening', () => {
    if (parent.connected) parent.send({ atlas:'ready' });
    else void drain();
  });
  return server;
}
