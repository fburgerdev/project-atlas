import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validManifest} from '../deploy-script.mjs';

test('Atlas installs from its own manifest without runtime architecture management',()=>{
  const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
  assert.equal(validManifest(JSON.parse(read('atlas.json'))),null);
  for (const file of ['public/index.html','public/app.js','server.mjs'])
    assert.doesNotMatch(read(file), /#contracts|api\/contracts|checkContracts|seed\/contracts/);
});
