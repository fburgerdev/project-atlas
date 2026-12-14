// Some browsers permanently close EventSource on an HTTP error from the Atlas
// relay. Own the retry loop so a failed stream or snapshot gets a fresh pair.
export function watchEvents({ listen, refresh, ready, lost }) {
  let attempt;
  let delay = 1500;

  function reconnect() {
    if (!attempt) return; // already waiting to retry
    const { source, controller, timeout } = attempt;
    attempt = null;
    clearTimeout(timeout);
    controller.abort();
    source.close();
    setTimeout(open, delay);
    delay = Math.min(delay * 2, 5000);
    lost();
  }

  function open() {
    const source = new EventSource('/api/events');
    const controller = new AbortController();
    const { signal } = controller;
    const fail = () => { if (!signal.aborted) reconnect(); };
    const timeout = setTimeout(fail, 20_000);
    attempt = { source, controller, timeout };
    listen(source);
    source.onerror = fail;
    source.onopen = async () => {
      if (signal.aborted) return;
      try { await refresh(signal); }
      catch { fail(); return; }
      if (signal.aborted) return;
      clearTimeout(timeout);
      delay = 1500;
      ready();
    };
  }

  open();
  return reconnect;
}
