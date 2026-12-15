import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {directory} from '../lib/contacts.mjs';

test('approved cleanup survives refresh, restart and concurrent retries', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'contact-cleanup-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const imported = ['first','second','relay','drop'].map(id => ({
    id,type:'person',title:id,emails:[id+'@example.org'],aliases:[id],
    classification:id === 'second' ? 'personal' : 'work'
  }));
  await fs.writeFile(path.join(dir,'contacts.json'),JSON.stringify({imported}));
  const open = () => directory(dir,dir,{data:{items:{}}},{data:{messages:{}}});
  const lookup = open();
  const sources = imported.map(({id,title}) => ({id,title}));
  const plan = [{sources:[sources[0],sources[1],{...sources[2],linkOnly:true}],title:'Combined',kind:'organisation'},
    {sources:[sources[3]],title:null}];
  await assert.rejects(lookup.cleanup([{sources:[{id:'first',title:'stale'}],title:null}]));
  await Promise.all([lookup.cleanup(plan),lookup.cleanup(plan)]);
  assert.equal(JSON.parse(await fs.readFile(path.join(dir,'contact-cleanups.json'))).length,1);
  const [person,...others] = await open().forAccount('account');
  assert.equal(others.length,0);
  assert.equal(person.title,'Combined');
  assert.deepEqual(person.emails,['first@example.org','second@example.org']);
  assert.deepEqual(person.previousIds,['second','relay']);
  assert.equal(person.classification,'personal');
  assert.equal(person.contactKind,'organisation');
});
