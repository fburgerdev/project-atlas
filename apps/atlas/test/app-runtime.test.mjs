import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { appRuntimeFolder } from '../app-runtime.mjs';

test('paired Athena adopts existing data once and subsequent writes leave the director checkout clean', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-runtime-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const previous = name => path.join(root, 'home', 'apps', name);
  const folder = name => appRuntimeFolder(root, name, previous);
  await fs.mkdir(previous('athena'), { recursive: true });
  await fs.writeFile(path.join(previous('athena'), 'state.json'), 'before');
  assert.equal(folder('athena'), previous('athena'));
  await fs.writeFile(path.join(root, 'director-paired'), '');
  const runtime = folder('athena');
  assert.equal(await fs.readFile(path.join(runtime, 'state.json'), 'utf8'), 'before');
  await fs.writeFile(path.join(runtime, 'state.json'), 'after');
  assert.equal(await fs.readFile(path.join(folder('athena'), 'state.json'), 'utf8'), 'after');
  assert.equal(await fs.readFile(path.join(previous('athena'), 'state.json'), 'utf8'), 'before');
  await fs.mkdir(previous('chronos'), {recursive:true});
  await fs.writeFile(path.join(previous('chronos'),'entries.json'),'[]');
  const target = appRuntimeFolder(root,'chronos',previous,{seed:false});
  assert.deepEqual(await fs.readdir(target),[]);
  assert.equal(folder('chronos'),target);
  assert.equal(await fs.readFile(path.join(previous('chronos'),'entries.json'),'utf8'),'[]');
  assert.equal(folder('hestia'), previous('hestia'));
});
