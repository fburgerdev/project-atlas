import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validManifest, unitFile, installScript, uninstallScript, parseLine, MARK } from '../deploy-script.mjs';

const m = { name: 'Demo', port: 4711, health: '/api/health', env: { DEMO_PORT: '{port}' }, linux: { install: ['npm ci --omit=dev'], start: 'node server.mjs' } };

test('a manifest needs a port and a linux start command', () => {
  assert.equal(validManifest(m), null);
  assert.match(validManifest({ ...m, port: 80 }), /port/);
  assert.match(validManifest({ ...m, linux: {} }), /linux.start/);
  assert.match(validManifest({ ...m, linux: { start: "node -e 'x'" } }), /linux.start/);
  assert.match(validManifest({ ...m, health: 'nope' }), /health/);
});

test("Atlas's own atlas.json is valid", () => {
  const own = JSON.parse(readFileSync(new URL('../atlas.json', import.meta.url), 'utf8'));
  assert.equal(validManifest(own), null);
});

test('the unit is marked as Atlas\'s and carries port, host and env', () => {
  const u = unitFile({ name: 'app-demo', manifest: m, port: 4712 });
  assert.ok(u.startsWith(MARK));
  assert.match(u, /Environment=PORT=4712/);
  assert.match(u, /Environment=HOST=127\.0\.0\.1/);
  assert.match(u, /Environment=DEMO_PORT=4712/);
  assert.match(u, /WorkingDirectory=%h\/app-demo/);
  assert.match(u, /ExecStart=\/bin\/bash -lc 'exec node server\.mjs'/);
});

test('the install script refuses foreign services and busy ports, and ends with DONE', () => {
  const s = installScript({ repo: 'fburgerdev/project-atlas', path: 'apps/atlas', manifest: m, port: 4712 });
  assert.match(s, /outside Atlas/);
  assert.match(s, /already in use/);
  assert.match(s, /gh repo clone 'fburgerdev\/project-atlas'/);
  assert.match(s, /bash -lc 'npm ci --omit=dev'/);
  assert.match(s, /127\.0\.0\.1:\$port\/api\/health/);
  assert.match(s, /tailscale serve --bg/);
  assert.match(s, /ATLAS:DONE \$port \$serve_port/);
  assert.doesNotMatch(installScript({ repo: 'fburgerdev/project-atlas', path: 'apps/atlas', manifest: { ...m, serve: false }, port: 4712 }), /tailscale serve --bg/);
  assert.throws(() => installScript({ repo: 'bad repo; rm -rf ~', manifest: m, port: 1 }));
});

test('the uninstall script only touches Atlas\'s own services', () => {
  const s = uninstallScript({ repo: 'fburgerdev/app-demo', port: 4712 });
  assert.match(s, /not installed by Atlas/);
  assert.match(s, /disable --now/);
  assert.doesNotMatch(s, /rm -rf/);
});

test('marker lines are read', () => {
  assert.deepEqual(parseLine('ATLAS:DONE 4712 12443'), { kind: 'done', port: 4712, servePort: 12443 });
  assert.deepEqual(parseLine('ATLAS:DONE 4712 -'), { kind: 'done', port: 4712, servePort: null });
  assert.deepEqual(parseLine('ATLAS:FAIL port busy'), { kind: 'fail', text: 'port busy' });
  assert.equal(parseLine('npm WARN x').kind, 'out');
});

test('an app in a folder of project-atlas: one clone, its own service, run from its folder', () => {
  const s = installScript({ repo: 'fburgerdev/project-atlas', path: 'apps/atlas', manifest: m, port: 4720 });
  assert.match(s, /name='app-atlas'/);
  assert.match(s, /dir="\$HOME\/"'project-atlas'/);
  assert.match(s, /app="\$HOME\/"'project-atlas\/apps\/atlas'/);
  assert.match(s, /cd "\$app"/);
  assert.match(s, /WorkingDirectory=%h\/project-atlas\/apps\/atlas/);
  assert.match(uninstallScript({ repo: 'fburgerdev/project-atlas', path: 'apps/chronos', port: 4720 }), /name='app-chronos'/);
  assert.throws(() => installScript({ repo: 'fburgerdev/project-atlas', path: '../etc', manifest: m, port: 4720 }), /bad app folder/);
});

test('raw SSH recipes cannot activate singleton apps', () => {
  for (const dir of ['apps/lyra', 'apps/athena', 'apps/chronos'])
    assert.throws(() => installScript({ repo: 'fburgerdev/project-atlas', path: dir, manifest: m, port: m.port }), /standby/);
});
