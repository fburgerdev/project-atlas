import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import {acceptGoogle,sealGoogle} from '../hestia-google.mjs';

test('Google connection is tied to one Hestia move and never replaces an existing client or grant',async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'hestia-pair-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const record = {id:'transfer',from:'a',to:'b'};
  const secrets = {encrypt:JSON.stringify,decrypt:JSON.parse};
  const config = path.join(dir,'config.json');
  const file = path.join(dir,'google-token.json');
  assert.equal(await sealGoogle(dir,record,secrets),null);
  await fs.writeFile(config,JSON.stringify({google:{clientId:'test',clientSecret:'fixture'},other:'omitted'}));
  await fs.writeFile(file,JSON.stringify({refresh_token:'fixture-refresh',access_token:'omitted'}));
  const envelope = await sealGoogle(dir,record,secrets);
  assert.equal(envelope.includes('omitted'),false);
  await assert.rejects(acceptGoogle(dir,{...record,id:'another'},envelope,secrets),/Wrong Google delivery/);
  await fs.writeFile(file,'local');
  assert.equal(await acceptGoogle(dir,record,envelope,secrets),'existing');
  assert.equal(await fs.readFile(file,'utf8'),'local');
  await fs.unlink(file);
  await fs.writeFile(config,JSON.stringify({google:{clientId:'different'}}));
  assert.equal(await acceptGoogle(dir,record,envelope,secrets),'different-client');
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
});
