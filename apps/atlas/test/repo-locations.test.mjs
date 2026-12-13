import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { githubName, repositoryLocations, desktopOpener } from '../repo-locations.mjs';
import { locationCards } from '../public/repos-view.js';

test('GitHub names exclude authentication, query strings, local paths and unrelated hosts', () => {
  for (const url of ['example/demo','git@github.com:example/demo.git','ssh://git@github.com/example/demo.git',
    'https://login:example-value@github.com/example/demo.git?ref=test#section'])
    assert.equal(githubName(url),'example/demo');
  for (const url of ['https://github.com.invalid/example/demo','https://github.com@other.test/example/demo',
    'https://github.com/example/demo/issues','example/..','file:///folder','/tmp/git','D:\\projects\\code'])
    assert.equal(githubName(url),'');
});

test('working copies and the published Echo ref are inspected independently', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(),'atlas-locations-'));
  t.after(() => fs.rmSync(parent,{recursive:true,force:true}));
  const folders = { app:path.join(parent,'app & tools'), data:path.join(parent,'data'), echo:path.join(parent,'echo.git') };
  const git = (...args) => execFileSync('git',args,{encoding:'utf8',windowsHide:true,stdio:'pipe'}).trim();
  git('init','-b','main',folders.app);
  git('-C',folders.app,'-c','user.name=Atlas','-c','user.email=test@example.test','-c','commit.gpgSign=false','commit','--allow-empty','-m','test');
  git('-C',folders.app,'remote','add','origin','git@github.com:example/app.git');
  git('clone','--bare',folders.app,folders.echo);
  const sha = git('-C',folders.app,'rev-parse','HEAD');
  git('-C',folders.echo,'update-ref','refs/echo/published',sha);
  git('-C',folders.echo,'remote','set-url','origin','https://login:example-value@github.com/example/echo.git');
  const opened = [];
  const api = repositoryLocations({folders,remotes:{data:'example/data'},opener:'desktop',
    run:async (cmd,args) => {
      assert.equal(cmd,'git');
      try { return {ok:true,out:git(...args)}; } catch { return {ok:false}; }
    },
    launch:(command,args,options) => {
      assert.equal(options.shell,false);
      opened.push([command,args]);
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    }});
  const result = await api.list();
  assert.equal(result.app.revision,sha);
  assert.equal(result.app.github,'example/app');
  assert.equal(result.echo.revision,sha);
  assert.equal(result.echo.bare,true);
  assert.equal(result.echo.github,'example/echo');
  assert.equal(result.data.available,false);
  assert.equal(result.data.github,'example/data');
  assert.doesNotMatch(JSON.stringify(result),/example-value/);
  git('-C',folders.echo,'update-ref','-d','refs/echo/published');
  assert.equal((await api.list()).echo.revision,'');
  for (const id of ['data','../foo','constructor',folders.app,'__proto__',null]) assert.equal(await api.open(id),false);
  assert.equal(await api.open('app'),true);
  assert.deepEqual(opened,[['desktop',[folders.app]]]);
  assert.equal(desktopOpener('linux',{}),'');
  assert.equal(desktopOpener('win32',{SystemRoot:'C:\\Windows'}),'C:\\Windows\\explorer.exe');
});

test('show local links while a peer is offline, escape paths, and only open local folders', () => {
  const repos = Object.fromEntries(['app','data','echo'].map(id => [id,{folder:'<demo>/' + id,available:true,github:'example/'+id}]));
  const here = {device:'laptop',canOpen:true,repos,mnemoPort:4730};
  const page = locationCards([here,{device:'hub',director:true,repos,canOpen:true}]);
  assert.equal((page.match(/data-open-repo=/g)||[]).length,3);
  assert.equal((page.match(/data-copy-path=/g)||[]).length,6);
  assert.equal((page.match(/https:\/\/github.com\/example\//g)||[]).length,3);
  assert.doesNotMatch(page,/<demo>/);
  assert.match(page,/&lt;demo&gt;/);
  assert.match(page,/Browse files in Mnemo/);
  const offline = locationCards([here,{device:'hub'}]);
  assert.match(offline,/Device unavailable/);
  assert.match(offline,/https:\/\/github.com\/example\/echo/);
});