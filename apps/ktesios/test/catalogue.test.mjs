import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {catalogue,saveCatalogue,catalogueEntries} from '../catalogue.mjs';

test('current catalogue and Echo use references and summaries without reading files or version storage',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'catalogue-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const row={id:'a',path:'Projects/proposal.docx',revision:'new',versions:[{revision:'old',hash:'OMIT'},{revision:'new',size:12}]};
  await fs.writeFile(path.join(root,'catalogue.json'),JSON.stringify({folder:'/offline',files:[row,
    {...row,id:'b',deleted:true},{...row,id:'c',path:'credentials.txt'}]}));
  await fs.mkdir(path.join(root,'filing'));
  await fs.writeFile(path.join(root,'filing','a'.repeat(36)+'.json'),JSON.stringify({
    located:true,receipt:{fileId:'a',revision:'new'},threadId:'source',file:{id:'attachment',summary:'A useful summary',private:'OMIT'}}));
  const snapshot=await catalogue(root,'hub');
  await saveCatalogue(root,snapshot);
  const entries=catalogueEntries(snapshot);
  assert.equal(entries.length,1);
  assert.equal(entries[0].file,'Catalogue/Projects/proposal.docx.json');
  assert.match(entries[0].markdown.content,/A useful summary[\s\S]*Threads\/source/);
  assert.doesNotMatch(JSON.stringify(entries),/OMIT|credentials/);
});

test('long names with a common prefix retain distinct catalogue entries',()=>{
  const files=['one','two'].map(id=>({id,revision:'new',path:'x'.repeat(90)+id}));
  const [a,b]=catalogueEntries({device:'hub',folder:'/files',files});
  assert.notEqual(a.file,b.file);
});
