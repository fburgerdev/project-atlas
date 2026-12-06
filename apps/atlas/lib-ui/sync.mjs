// lib-ui sync: keeps an app's copy of lib-ui current without slowing its start (Florian, 06-12-2026:
// "only at start but it should not block the app from loading ... just do it after the initial booting is finished").
//
// An app keeps lib-ui's files in its own repo (its bundled copy, so it always starts, offline too) and
// serves them through path(). Once the app has started, afterBoot() asks GitHub once whether lib-ui has
// changed; if it has, the new files go into the cache folder, and the app serves them from its next load on.
// No dependencies; GitHub is reached through the `gh` command line, logged in on every device.
//
//   import { createLibUi } from './lib-ui/sync.mjs';
//   const libUi = createLibUi({ bundled: <folder with the copy>, cache: <a folder in the app's data>, log });
//   server.listen(port, () => libUi.afterBoot());
//   // serve /lib-ui/<name> from libUi.path(name)

import { execFile } from 'node:child_process';
import { promises as fs, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const FILES = ['tokens.css', 'components.css', 'tokens.json'];

// What a file must contain to be taken; anything else (an error page, an empty answer) is ignored.
const LOOKS_RIGHT = { 'tokens.css': ':root', 'components.css': '.ui', 'tokens.json': '"palette"' };

function ghApi(args) {
  return new Promise((resolve, reject) => {
    execFile('gh', ['api', ...args], { timeout: 15000, windowsHide: true, maxBuffer: 8 << 20 }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

// lib-ui lives in project-atlas, in packages/lib-ui (since 06-12-2026; before in fburgerdev/lib-ui, dir '').
export function createLibUi({ bundled, cache, repo = 'fburgerdev/project-atlas', dir = 'packages/lib-ui', files = FILES, log = () => {}, gh = ghApi }) {
  const shaFile = path.join(cache, '.sha');

  // The newest copy there is: the cache once a check has filled it, else the copy in the app's repo.
  function pathOf(name) {
    if (!files.includes(name)) return null;
    const cached = path.join(cache, name);
    return existsSync(cached) ? cached : path.join(bundled, name);
  }

  // One check: 'current', 'updated' or 'offline'. Never throws; a half-fetched update is never left behind.
  async function refresh() {
    try {
      const sha = (await gh([`repos/${repo}/commits/main`, '--jq', '.sha'])).trim();
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('no commit');
      const had = existsSync(shaFile) ? (await fs.readFile(shaFile, 'utf8')).trim() : '';
      if (had === sha) return 'current';
      const got = {};
      for (const name of files) {
        const body = await gh([`repos/${repo}/contents/${dir ? dir + '/' : ''}${name}?ref=${sha}`, '-H', 'Accept: application/vnd.github.raw']);
        if (!body.includes(LOOKS_RIGHT[name] ?? '')) throw new Error(`${name} looks wrong`);
        got[name] = body;
      }
      mkdirSync(cache, { recursive: true });
      for (const [name, body] of Object.entries(got)) {
        const tmp = path.join(cache, name + '.tmp');
        await fs.writeFile(tmp, body);
        await fs.rename(tmp, path.join(cache, name));
      }
      await fs.writeFile(shaFile, sha + '\n');
      log(`lib-ui: updated to ${sha.slice(0, 7)}, used from the next load`);
      return 'updated';
    } catch (e) {
      log(`lib-ui: could not check ${repo} (${e.message.split('\n')[0]}), keeping the copy`);
      return 'offline';
    }
  }

  // Once, after the app has started: waits a moment so the first page is served before GitHub is asked.
  function afterBoot(delayMs = 3000) {
    return new Promise((resolve) => {
      const t = setTimeout(() => refresh().then(resolve), delayMs);
      t.unref?.();
    });
  }

  return { path: pathOf, refresh, afterBoot };
}
