import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gmailRoute, gmailSettings } from '../public/gmail-settings.js';

const original = { account: 'original', email: 'personal@example.test', connection: 'google', grants: [
  { app: 'hermes', action: 'inbox-sync', allowed: true }, { app: 'hestia', action: 'read', allowed: true },
] };
const route = gmailRoute('#connections/gmail?app=hermes');
const live = { devices: [{ self: true, id: 'local' }], secrets: { available: true } };
const registry = { apps: [{ id: 'dot', name: 'Hestia', installs: [{ device: 'local', url: 'http://localhost:6789/' }] }],
  connections: [{ id: 'google', name: 'Google', provides: 'google' }] };
const json = accounts => Response.json({ accounts });

test('only known app links are used and onboarding follows the local credential state', async () => {
  assert.equal(gmailRoute('#connections'), null);
  assert.equal(gmailRoute('#connections/gmail?app=https://example.test').from, null);
  const gmail = gmailSettings(() => {}, () => json([]));
  await gmail.refresh();
  const render = (conn, status) => gmail.view(route, { apps: [], connections: conn }, status);
  assert.match(render([], live), /add a connection named Google/);
  assert.match(render(registry.connections, live), /data-cred="google"/);
  assert.match(render([{ id: 'google', secret: true }], live), /data-gmail-device/);
  assert.match(render(registry.connections, { ...live, secrets: { available: false } }), /Enable Atlas credential storage/);
});

test('stale grants reload the account and failed reads remove all grant controls', async () => {
  let response = json([original]), post;
  const gmail = gmailSettings(() => {}, (url, opts) => {
    if (url.endsWith('/grant')) { post = JSON.parse(opts.body); return new Response(null, { status: 409 }); }
    return response;
  });
  await gmail.refresh();
  response = json([{ ...original, account: 'replacement', email: '' }]);
  await gmail.toggle('original', 'hestia');
  assert.deepEqual(post, { account: 'original', app: 'hestia', action: 'read', allowed: false });
  const view = () => gmail.view(route, registry, live);
  assert.match(view(), /account changed/);
  assert.match(view(), /Personal Google account/);
  assert.match(view(), /data-account="replacement"/);
  post = null;
  await gmail.toggle('original', 'hermes');
  assert.equal(post, null);
  response = new Response(null, { status: 503 });
  await gmail.refresh();
  assert.match(view(), /could not load/);
  assert.doesNotMatch(view(), /data-gmail-app/);
});

test('late reads cannot replace a newer snapshot and an unconfirmed write is reconciled once', async () => {
  let finish;
  const results = [new Promise(resolve => { finish = resolve; }), json([original]), new Response(null, { status: 503 }), json([])];
  const gmail = gmailSettings(() => {}, () => results.shift());
  const pending = gmail.refresh();
  await gmail.refresh();
  finish(json([]));
  await pending;
  assert.match(gmail.view(route, registry, live), /personal@example.test/);
  await gmail.toggle('original', 'hermes');
  const html = gmail.view(route, registry, live);
  assert.match(html, /could not confirm/);
  assert.match(html, /Connect personal Gmail/);
  assert.equal(results.length, 0);
});

// Runs inside headless Chromium against the real Atlas page and its hash/click handlers.
async function exercisePage(account, registry, live) {
  live.probes = { 'dot@local': 'up' };
  let accounts = [account];
  const get = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    if (!url.startsWith('/api/')) return get(url, opts);
    if (url === '/api/state') return Response.json({ registry, live });
    if (url === '/api/workspace') return Response.json({ name: 'Oater', root: '/oater', port: 5700,
      repositories: { App: { folder: '/oater/apps', origin: 'example/actual', configured: 'example/intended', mismatch: true } } });
    if (url === '/api/conn/google/import' && JSON.parse(opts.body).source === 'dot') {
      registry.connections[0].secret = true;
      return Response.json({});
    }
    if (url === '/api/conn/google/handover' && JSON.parse(opts.body).device === 'local') {
      accounts = [{ ...account, account: 'new-handover', grants: account.grants.map(g => ({ ...g, allowed: false })) }];
      return Response.json({ job: 'fixture' });
    }
    if (url === '/api/jobs/fixture') return Response.json({ state: 'done', lines: ['Handed over'] });
    if (url === '/api/gmail-access/grant') {
      const { account: id, app, action, allowed } = JSON.parse(opts.body);
      if (id !== account.account || opts.method !== 'POST') throw Error('Wrong grant request');
      account.grants.find(g => g.app === app && g.action === action).allowed = allowed;
    }
    return Response.json(url.startsWith('/api/gmail-access') ? { accounts } : {});
  };
  const find = id => document.getElementById(id);
  const content = () => find('view').innerText;
  async function until(f, description) {
    for (let i = 0; i < 250; i++) {
      if (f()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error(description);
  }
  try {
    await until(() => document.activeElement?.id === 'gmail-hermes', 'Hermes link did not focus inbox sync');
    find('gmail-change-hermes').click();
    await until(() => content().includes('Enabled · blocked by Hermes'), 'Revoking Hermes did not block Hestia');
    find('gmail-change-hermes').click();
    await until(() => content().includes('Hermes inbox sync enabled.'), 'Hermes enable failed');
    location.hash = 'connections/gmail?app=hestia';
    await until(() => document.activeElement?.id === 'gmail-hestia', 'Hestia link did not focus reads');
    if (find('gmail-back').href !== 'http://localhost:6789/') throw Error('Wrong return link');
    find('gmail-hestia-link').click();
    await until(() => document.querySelector('h1')?.textContent === 'Hestia access', 'Missing Hestia access view');
    find('gmail-change-hestia').click();
    await until(() => content().includes('Hestia mail reads revoked.'), 'Hestia revoke failed');
    if (!content().includes('Hermes inbox sync is enabled.')) throw Error('Hermes grant changed with Hestia');
    find('gmail-account-link').click();
    await until(() => find('gmail-change-hermes'), 'Account navigation failed');
    accounts = [];
    find('gmail-refresh').click();
    await until(() => find('gmail-setup'), 'Missing onboarding after takeback');
    find('gmail-setup').click();
    if (!find('dlg').open || !find('dlg-body').innerText.includes('Sign in with Google')) throw Error('Missing credential dialog');
    find('dlg-ok').click();
    await until(() => find('gmail-setup')?.hasAttribute('data-gmail-device'), 'Import did not offer handover');
    find('gmail-setup').click();
    if (document.querySelector('[name=device]').value !== 'local' || document.querySelector('[name=action]').value !== 'handover')
      throw Error('Wrong handover defaults');
    find('dlg-ok').click();
    await until(() => find('gmail-change-hermes')?.dataset.account === 'new-handover', 'Handover did not reload grants');
    if (['hermes', 'hestia'].some(app => find('gmail-change-' + app).textContent !== 'Enable')) throw Error('New account inherited old grants');
    location.hash = 'apps';
    await until(() => document.querySelector('.launcher-card .launch-action'), 'Launcher did not open');
    if (find('manage').open || document.querySelector('.launch-action').href !== 'http://localhost:6789/')
      throw Error('Wrong launch target or expanded management navigation');
    document.querySelector('.launcher-card a[href="#app/dot"]').click();
    await until(() => content().includes('Answered · http://localhost:6789/'), 'Details omitted the probe result');
    find('workspace-link').click();
    await until(() => content().includes('differs from configuration'), 'Repository mismatch missing');
    if (document.title !== 'Atlas (Oater)' || !content().includes('/oater/apps')) throw Error('Wrong workspace identity');
    document.body.dataset.result = 'passed';
  } catch (e) { document.body.dataset.result = e.message + ' / ' + document.body.innerText; }
  finally { await get('/finished'); }
}

const browser = [process.env.CHROME_BIN, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));

test('Atlas deep links, grant buttons, app access, return navigation and credential dialog', { skip: !browser && 'Chromium unavailable' }, async t => {
  const dir = new URL('../public/', import.meta.url);
  const index = (await readFile(new URL('index.html', dir), 'utf8')).replace(/<link[^>]*https:\/\/[^>]*>/g, '');
  // Hold the page load event (and --dump-dom) until the last real dialog close event.
  const runner = `<img hidden src="/pending"><script>(${exercisePage})(${[original, registry, live].map(x => JSON.stringify(x)).join(',')});</script>`;
  let release;
  const finished = new Promise(resolve => { release = resolve; });
  const server = createServer(async (req, res) => {
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html');
      res.end(index.replace('<script type="module"', runner + '<script type="module"'));
    } else if (req.url === '/pending') { await finished; res.end(); }
    else if (req.url === '/finished') { release(); res.end(); }
    else if (['/app.css', '/lib-ui/tokens.css', '/lib-ui/components.css'].includes(req.url)) {
      res.setHeader('content-type', 'text/css');
      res.end(await readFile(new URL((req.url.startsWith('/lib-ui/') ? '../' : '') + req.url.slice(1), dir)));
    } else if (/^\/[\w-]+\.js$/.test(req.url)) {
      res.setHeader('content-type', 'text/javascript');
      res.end(await readFile(new URL(req.url.slice(1), dir)));
    } else { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { release(); server.closeAllConnections(); server.close(); });
  const profile = await mkdtemp(join(tmpdir(), 'atlas-gmail-ui-'));
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const { stdout } = await promisify(execFile)(browser, ['--headless', '--disable-gpu', '--disable-background-networking',
    '--no-first-run', '--no-default-browser-check', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
    '--user-data-dir=' + profile, '--dump-dom',
    `http://127.0.0.1:${server.address().port}/#connections/gmail?app=hermes`], { windowsHide: true, timeout: 90000 });
  assert.equal(stdout.match(/<body[^>]*data-result="([^"]+)"/)?.[1], 'passed');
});
