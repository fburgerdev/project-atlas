// All operations that may outlive their HTTP response enter the same drain.
export function lifecycle() {
  const pending = new Set();
  const timers = new Set();
  let closed = false;
  function run(task) {
    if (closed) return Promise.resolve();
    const work = Promise.resolve().then(task);
    pending.add(work);
    work.then(() => pending.delete(work), () => pending.delete(work));
    return work;
  }
  function later(task, delay) {
    if (closed) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      void run(task);
    }, delay);
    timers.add(timer);
    return timer;
  }
  function cancel(timer) {
    clearTimeout(timer);
    timers.delete(timer);
  }
  return { run, later, cancel, get closed() { return closed; }, async drain() {
    closed = true;
    for (const timer of timers) cancel(timer);
    await Promise.allSettled([...pending]);
  } };
}
