'use strict';
// Saves the browser's data folder to GitHub, the way Dot saves its own (app-ai-data).
// The data folder is a git repository of its own; every few minutes, and when the
// browser closes, what changed is committed and pushed to fburgerdev/app-browser-data.
// It holds spaces and tabs, history, settings and the age-encrypted logins; never the
// key, and never Chromium's profile (cookies), which stays on this laptop.
// If GitHub has something this laptop has not (a second computer), it is merged in and
// this laptop's version wins where both changed the same file.

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const IGNORE = ['# Never saved to GitHub', '*.tmp', '*.agekey', 'AGE-SECRET-KEY*', ''].join('\n');

function git(cwd, args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.message = `git ${args[0]}: ${(stderr || err.message).trim()}`;
        reject(err);
      } else resolve(stdout);
    });
  });
}
const ok = (cwd, args) => git(cwd, args).then(() => true, () => false);

function stamp(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(now.getDate())}-${p(now.getMonth() + 1)}-${now.getFullYear()} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

class DataSync {
  constructor({ dir, remote, branch = 'main', log = () => {} }) {
    this.dir = dir;
    this.remote = remote;
    this.branch = branch;
    this.log = log;
    this.chain = Promise.resolve();
    this.status = { enabled: !!remote, lastPush: 0, error: '' };
  }

  // One git operation at a time.
  serial(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  async hasHead() {
    return ok(this.dir, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  }

  async remoteHead() {
    return ok(this.dir, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${this.branch}`]);
  }

  // Makes the folder a repository and, on a computer that has none of the data yet,
  // takes what GitHub has. Returns true when files on disk came from GitHub.
  init() {
    return this.serial(async () => {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(path.join(this.dir, '.gitignore'), IGNORE);
      if (!this.remote) return false;
      if (!fs.existsSync(path.join(this.dir, '.git'))) {
        await git(this.dir, ['init', '--quiet', '-b', this.branch]);
        await git(this.dir, ['remote', 'add', 'origin', this.remote]);
      } else {
        await git(this.dir, ['remote', 'set-url', 'origin', this.remote]);
      }
      await git(this.dir, ['config', 'user.name', 'Browser']);
      await git(this.dir, ['config', 'user.email', 'app-browser@localhost']);
      if (await this.hasHead()) return false;
      if (!(await ok(this.dir, ['fetch', '--quiet', 'origin', this.branch])) || !(await this.remoteHead())) return false;
      const local = fs.readdirSync(this.dir).filter((f) => !['.git', '.gitignore'].includes(f));
      if (!local.length) {
        await git(this.dir, ['reset', '--quiet', '--hard', `origin/${this.branch}`]);
        return true;
      }
      // Files here already: build on GitHub's history, keep what is on disk.
      await git(this.dir, ['reset', '--quiet', `origin/${this.branch}`]);
      return false;
    }).catch((err) => {
      this.status.error = err.message;
      this.log(err.message);
      return false;
    });
  }

  // Commits what changed and pushes it.
  sync() {
    if (!this.remote) return Promise.resolve(this.status);
    return this.serial(async () => {
      await git(this.dir, ['add', '-A']);
      const changed = !(await ok(this.dir, ['diff', '--cached', '--quiet']));
      if (changed) await git(this.dir, ['commit', '--quiet', '-m', `Browser data ${stamp()}`]);
      if (!(await this.hasHead())) return this.status;
      await git(this.dir, ['fetch', '--quiet', 'origin', this.branch]).catch(() => {});
      if (await this.remoteHead()) {
        const behind = !(await ok(this.dir, ['merge-base', '--is-ancestor', `origin/${this.branch}`, 'HEAD']));
        if (behind) await git(this.dir, ['merge', '--quiet', '--no-edit', '-X', 'ours', `origin/${this.branch}`]);
        const ahead = (await git(this.dir, ['rev-list', '--count', `origin/${this.branch}..HEAD`])).trim() !== '0';
        if (!ahead) { this.status.error = ''; return this.status; }
      }
      await git(this.dir, ['push', '--quiet', 'origin', `HEAD:${this.branch}`]);
      this.status.lastPush = Date.now();
      this.status.error = '';
      return this.status;
    }).catch((err) => {
      this.status.error = err.message;
      this.log(err.message);
      return this.status;
    });
  }
}

module.exports = { DataSync, IGNORE };
