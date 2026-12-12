import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const assetNames = new Map([
  ['view-switch.js', 'text/javascript'], ['view-switch.css', 'text/css'],
  ['inspector.js', 'text/javascript'], ['inspector.css', 'text/css'],
  ['vendor/mermaid.min.js', 'text/javascript'], ['tokens.css', 'text/css'],
]);
const here = path.dirname(fileURLToPath(import.meta.url));
const safeId = /^[a-z][a-z0-9_-]*$/;
const methods = new Set(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS','CALL']);
const validStatus = status => Number.isInteger(status) && status >= 100 && status <= 599;
const kinds = new Set(['text','number','boolean','object','null','binary']);
const maxFields = 12;
function approvedFields(fields) {
  return (fields || []).filter(key => /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key) &&
    !/secret|passw|token|cookie|authorization|credential|api.?key/i.test(key));
}
function binary(value) {
  return ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value instanceof Blob;
}
function approvedValue(value, rule) {
  if (rule === 'number') return Number.isFinite(value);
  if (rule === 'boolean') return typeof value === 'boolean';
  return typeof value === 'string' && value.length <= 64 &&
    Array.isArray(rule?.enum) && rule.enum.includes(value);
}
function preview(payload, op, side) {
  const value = payload[side];
  const summary = {};
  if (payload[side + 'Truncated'] === true) summary.$truncated = true;
  if (payload[side + 'Binary'] === true || binary(value)) return {...summary,$body:'binary'};
  if (typeof value === 'string') {
    if (value.length > 4096) summary.$truncated = true;
    return {...summary,$body:'text'};
  }
  const fields = approvedFields(op[side + 'Fields']);
  const policies = op[side + 'Policy'];
  for (const [i,key] of fields.entries()) {
    if (!value || !Object.hasOwn(value,key)) continue;
    if (i >= maxFields) { summary.$truncated = true; break; }
    const item = value[key];
    if (binary(item)) summary[key] = 'binary';
    else if (approvedValue(item, policies?.[key])) summary[key] = {value:item};
    else if (Array.isArray(item)) summary[key] = { items:item.length };
    else {
      const kind = item === null ? 'null' : typeof item === 'string' ? 'text' : typeof item;
      if (kinds.has(kind)) summary[key] = kind;
    }
    if (typeof item === 'string' && item.length > 4096) summary.$truncated = true;
  }
  return summary;
}
function restore(summary, op, side) {
  const clean = {};
  if (summary?.$truncated === true) clean.$truncated = true;
  if (['binary','text'].includes(summary?.$body)) return {...clean,$body:summary.$body};
  for (const key of approvedFields(op[side + 'Fields']).slice(0,maxFields)) {
    const item = summary?.[key];
    if (kinds.has(item)) clean[key] = item;
    else if (approvedValue(item?.value,op[side + 'Policy']?.[key])) clean[key] = {value:item.value};
    else if (Number.isSafeInteger(item?.items) && item.items >= 0) clean[key] = {items:item.items};
  }
  return clean;
}

// Bind this guard in addition to the application's existing access checks.
export function localInspectorRequest(req) {
  const port = req.socket.localPort;
  return ['::1','127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    ['localhost:' + port,'127.0.0.1:' + port,'[::1]:' + port].includes(req.headers.host) &&
    !req.headers.origin && !req.headers.forwarded && !req.headers['x-forwarded-for'] &&
    !['cross-site','same-site'].includes(req.headers['sec-fetch-site']);
}

export function createInspector({ catalog, directory, children = async () => [], limit = 100, onError = () => {} }) {
  const nodes = new Set(catalog.nodes.map(node => node.id));
  const operations = new Map(catalog.operations.map(op => [op.id, op]));
  if (!nodes.has(catalog.app) || nodes.size !== catalog.nodes.length ||
      operations.size !== catalog.operations.length || [...nodes].some(id => !safeId.test(id)) ||
      catalog.operations.some(op => !safeId.test(op.id) || !nodes.has(op.from) || !nodes.has(op.to) ||
        ![op.from,op.to].includes(catalog.app) || !methods.has(op.method))) throw new Error('Invalid inspector catalog');
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Invalid traffic limit');
  const file = path.join(directory, 'inspector-exchanges.json');
  let rows, queue = Promise.resolve();
  function serial(work) {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  }
  async function load() {
    if (rows) return;
    try {
      const stored = JSON.parse(await fs.readFile(file, 'utf8'));
      rows = stored.filter(row => operations.has(row.operation) && validStatus(row.status) &&
        Number.isFinite(row.at) && Number.isFinite(row.durationMs)).slice(-limit)
        .map(({operation,status,at,durationMs,request,response}) => {
          const op = operations.get(operation);
          return {operation,status,at,durationMs,request:restore(request,op,'request'),response:restore(response,op,'response')};
        });
    } catch (error) {
      if (error.code !== 'ENOENT') onError('Inspector history unavailable');
      rows = [];
    }
  }
  function record(operation, status, start = Date.now(), payload = {}) {
    if (!operations.has(operation)) return Promise.resolve();
    const at = Date.now();
    const op = operations.get(operation);
    const row = { operation, status: validStatus(status) ? status : 503, at,
      request:preview(payload,op,'request'), response:preview(payload,op,'response'),
      durationMs: Number.isFinite(start) ? Math.max(0, at - start) : 0 };
    return serial(async () => {
      await load();
      rows.push(row);
      if (rows.length > limit) rows.shift();
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const tmp = file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(tmp, JSON.stringify(rows), {mode:0o600});
        for (let attempt = 1; ; attempt++) {
          try { await fs.rename(tmp, file); break; }
          catch (error) {
            if (attempt === 3 || !['EBUSY','EACCES','EPERM'].includes(error.code)) throw error;
            await new Promise(resolve => setTimeout(resolve, 25 * attempt));
          }
        }
      } finally { await fs.rm(tmp, {force:true}); }
    }).catch(() => onError('Inspector history write failed'));
  }
  function incoming(operation, res, payload = {}) {
    const start = Date.now();
    let done = false;
    function finish(status) {
      if (!done) void record(operation, status, start, payload);
      done = true;
    }
    res.once('finish', () => finish(res.statusCode));
    res.once('close', () => finish(res.writableFinished ? res.statusCode : 499));
  }
  async function outgoing(operation, action, payload = {}) {
    const start = Date.now();
    try {
      const result = await action();
      await record(operation, result?.status ?? 200, start, payload);
      return result;
    } catch (error) {
      await record(operation, 503, start, payload);
      throw error;
    }
  }
  async function exchanges(operation) {
    return serial(async () => {
      await load();
      return rows.filter(row => !operation || row.operation === operation).reverse().map(row => ({...row}));
    });
  }
  async function handle(req, res) {
    const route = req.url.split('?')[0];
    const asset = route.startsWith('/packages/lib-ui/') && route.slice('/packages/lib-ui/'.length);
    if (!assetNames.has(asset) && !route.startsWith('/api/inspector/')) return false;
    const json = (code, body) => res.writeHead(code, {'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
    try {
      if (req.method !== 'GET') json(405, {error:'GET required'});
      else if (assetNames.has(asset)) {
        const bytes = await fs.readFile(path.join(here,asset));
        res.writeHead(200, {'Content-Type':assetNames.get(asset)}).end(bytes);
      } else if (!localInspectorRequest(req)) json(403, {error:'Local clients only'});
      else {
        const query = new URLSearchParams(req.url.split('?')[1]);
        if (route === '/api/inspector/catalog') json(200,catalog);
        else if (route === '/api/inspector/exchanges') json(200,{rows:await exchanges(query.get('operation'))});
        else if (route === '/api/inspector/data') json(200,{nodes:await children(query.get('parent'))});
        else json(404,{error:'Unknown inspector route'});
      }
    } catch { json(503,{error:'Inspector source unavailable'}); }
    return true;
  }
  return { handle, incoming, outgoing, exchanges, record, flush: () => queue };
}
