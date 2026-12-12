import { supervised } from '../transfer-contracts.mjs';
import { drainChild, transferReason } from '../transfer-lifecycle.mjs';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';

const descriptions = {
  "agora": "People, teams and permissions",
  "athena": "Productivity management",
  "deadalus": "Artifact improvement",
  "dio": "Video player",
  "ktesios": "File server",
  "talos": "Coding management",
  "atlas": "Workspace management",
  "chronos": "Calendar and time",
  "hermes": "Message centralization",
  "hestia": "Everyday workflow",
  "lyra": "Music player",
  "mnemo": "Knowledge management"
};
const entries = { hestia: 'server/index.js', lyra: 'server/index.js' };

for (const [app, description] of Object.entries(descriptions)) {
  test(app + ' serves an installable manifest and icons', async (t) => {
    const data = await mkdtemp(path.join(tmpdir(), 'atlas-pwa-'));
    t.after(() => rm(data, { recursive: true, force: true, maxRetries: 5 }));
    const socket = net.createServer();
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const port = String(socket.address().port);
    await new Promise(resolve => socket.close(resolve));
    const base = new URL('http://127.0.0.1:' + port + '/');
    const ipc = supervised(app);
    if (ipc) {
      const manifest = JSON.parse(await readFile(new URL('../../'+app+'/atlas.json',import.meta.url)));
      assert.equal(transferReason(app,manifest,{}),null);
    }
    const child = spawn(process.execPath, [entries[app] || 'server.mjs'], {
      cwd: new URL('../../' + app + '/', import.meta.url), windowsHide: true,
      env: { ...process.env, PORT: port, ATLAS_PORT: port, APP_AI_PORT: port, APP_AI_FAKE: '1', ATLAS_MANAGED_HESTIA:'1',
        APP_AI_BRAIN_REPO: path.join(data, 'empty.git'), APP_AI_DATA_REPO: '', APP_AI_DATA: data,
        ATLAS_URL:'off', ATLAS_DATA: data, ATLAS_DATA_HOME: '', ATLAS_RUN: '',
        ATLAS_APP_DATA:data, AGORA_DATA:data, TALOS_DATA:data, CHRONOS_DATA:data, MNEMO_DATA:data,
        MNEMO_VAULT:data, CHRONOS_KEY_FILE:path.join(data,'chronos.key'), HERMES_NO_SYNC:'1',
        ATHENA_DATA: data, HERMES_DATA: data, KTESIOS_DATA: data, MUSIC_DATA: data },
      stdio: ['ignore', 'ignore', 'pipe', ...(ipc ? ['ipc'] : [])],
    });
    let ready = false;
    child.on('message', msg => { if (msg.atlas === 'ready') ready = true; });
    let errors = '';
    child.stderr.on('data', chunk => errors += chunk);
    const exited = once(child, 'exit');
    try {
      let page;
      for (let i = 0; i < 200 && !page; i++) {
        assert.equal(child.exitCode, null, errors);
        page = await fetch(base).catch(() => undefined);
        if (!page) await delay(50);
      }
      assert.equal(page?.status, 200, errors);
      assert.match(page.headers.get('content-type'), /text\/html/);
      const link = (await page.text()).match(/<link rel="manifest" href="([^"]+)"/);
      assert.ok(link);
      const url = new URL(link[1], base);
      const res = await fetch(url);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /application\/manifest\+json/);
      const manifest = await res.json();
      assert.equal(manifest.description, description);
      assert.equal(manifest.display, 'standalone');
      for (const key of ['scope', 'start_url']) assert.equal(new URL(manifest[key], url).href, base.href);
      assert.ok(manifest.id);
      const svg = manifest.icons.find(icon => icon.type === 'image/svg+xml');
      const vector = await fetch(new URL(svg.src, url));
      assert.equal(vector.status, 200);
      assert.match(vector.headers.get('content-type'), /image\/svg\+xml/);
      if (process.env.EDGE_CDP) {
        const { checkEdge } = await import('./edge-install.mjs');
        await checkEdge(base, manifest);
      }
      for (const n of [192, 512]) {
        const icon = manifest.icons.find(icon => icon.sizes === n + 'x' + n);
        assert.equal(icon.type, 'image/png');
        const image = await fetch(new URL(icon.src, url));
        assert.equal(image.status, 200);
        assert.match(image.headers.get('content-type'), /image\/png/);
        const bytes = Buffer.from(await image.arrayBuffer());
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(bytes.readUInt32BE(16), n);
        assert.equal(bytes.readUInt32BE(20), n);
      }
      if (ipc) {
        assert.ok(ready, app+' did not confirm startup');
        await drainChild(child, 15000);
      }
    } finally {
      if (child.exitCode === null) child.kill();
      await exited;
    }
  });
}
