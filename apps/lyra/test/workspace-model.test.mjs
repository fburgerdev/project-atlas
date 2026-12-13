import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { enabled, provider } from '../server/claude.js';

test('artist suggestions use the workspace provider even without an Anthropic key', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lyra-provider-'));
  const env = process.env;
  t.after(() => { process.env = env; fs.rmSync(dir,{recursive:true,force:true}); });
  process.env = {...env, ATLAS_MODEL_FILE:path.join(dir,'model.json'), ANTHROPIC_API_KEY:''};
  for (const name of ['codex','claude']) {
    fs.writeFileSync(process.env.ATLAS_MODEL_FILE, JSON.stringify({provider:name}));
    assert.equal(provider(),name);
    assert.equal(enabled(),true);
  }
});
