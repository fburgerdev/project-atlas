// The outbox survives reloads. A newer upload can overtake an older request:
// it includes every change that hasn't yet been acknowledged by SQLite.
export function outbox(store, changed, request = fetch) {
  const key = 'lyra.sync';
  const data = store.get(key) || { client:crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'), seq:0, ops:[], view:{} };
  let timer, generation = 0, uploading = false;
  function refresh() {
    const saved = store.get(key);
    if (saved?.client === data.client && saved.seq > data.seq) {
      generation++;
      Object.assign(data,saved);
      return true;
    }
    return false;
  }
  function persist() {
    if (!store.set(key, data)) {
      // Make room for unsent actions before the replaceable library cache.
      try { localStorage.removeItem('echo.lib'); } catch {}
      if (!store.set(key, data)) data.volatile = true;
    }
  }
  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(flush, ms);
  }
  async function flush() {
    if (refresh()) changed(data);
    if (!data.waiting || data.error) return;
    clearTimeout(timer);
    const token = ++generation;
    const post = data.ops.length > 0;
    let receipt;
    uploading = post;
    const ops = [];
    let bytes = 0;
    for (const op of data.ops) {
      const n = new TextEncoder().encode(JSON.stringify(op)).length;
      if (ops.length && bytes+n > 52000) break;
      bytes += n;
      ops.push(op);
    }
    try {
      const r = await request('/api/player/sync?client='+data.client, {
        method:post?'POST':'GET', cache:'no-store', signal:AbortSignal.timeout(8000),
        ...(post && {keepalive:bytes < 60000, headers:{'content-type':'application/json'}, body:JSON.stringify({client:data.client,ops})}),
      });
      const result = await r.json();
      if (token !== generation || refresh()) return;
      if (!r.ok) {
        if (r.status === 400) data.error = result.error;
        else throw Error('Hub unavailable');
      } else {
        data.ops = data.ops.filter(o => o.seq > result.ack);
        if (!data.ops.length) {
          data.error = result.error;
          data.waiting = result.pending;
          data.offline = false;
          if (!data.waiting) data.view = {};
          receipt = result;
        }
      }
    } catch {
      if (token !== generation) return;
      data.offline = true;
    } finally {
      if (token === generation && !refresh()) {
        uploading = false;
        persist();
        changed(data,receipt);
        if (data.waiting && !data.error) schedule(data.offline ? 2500 : data.ops.length ? 0 : 1100);
      }
    }
  }
  function add(op, view = {}) {
    refresh();
    generation++;
    const seq = ++data.seq;
    if (op.volume != null && data.ops.at(-1)?.volume != null) data.ops.pop();
    if (op.body) data.ops = data.ops.filter(o => !o.body && !o.skip && o.seek == null);
    if (op.like) data.ops = data.ops.filter(o => o.like !== op.like);
    data.ops.push({...op,seq});
    Object.assign(data.view,view);
    data.waiting = true;
    data.error = null;
    persist();
    changed(data);
    if (op.volume != null || uploading) schedule(75);
    else void flush();
  }
  function wake() { clearTimeout(timer); void flush(); }
  return {data,add,wake};
}
