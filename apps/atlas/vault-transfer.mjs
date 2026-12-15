// A Hestia handed to a bootstrap Hub has a sparse vault clone, but its
// Director is still on the original device. Send only reviewable text changes.
// No peer paths, URLs, refs, Git packs or Git commands are accepted. Rebuild
// each object in isolation: Hestia checks the original commit on origin/main.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git } from './datahome.mjs';
import { makeCheck, inspectText, TEXT_LIMIT } from './guard.mjs';

export const VAULT_LIMIT = 16 << 20;
const check = makeCheck();
const hash = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const invalid = reason => { throw Error('Hestia vault: ' + reason); };

async function run(dir, args, input) {
  const result = await git(dir, ['--no-replace-objects', ...args], {input,binary:true});
  if (!result.ok) invalid('cannot verify the Git history. Check that the vault and Director use the same data repository and refresh main.');
  try { return decoder.decode(result.out); }
  catch { invalid('only UTF-8 notes can be transferred. Review the pending commit.'); }
}

function inspect(file, text, limit = TEXT_LIMIT) {
  if (typeof text !== 'string' || text.includes('\0') || !text.isWellFormed() || Buffer.byteLength(text) > limit)
    invalid('review the pending commit for binary files or notes over 2 MB.');
  const bytes = Buffer.from(text);
  const reason = check(file, bytes.length, () => bytes) || (bytes.length > TEXT_LIMIT && inspectText(text));
  if (reason) invalid('review the pending commit before publishing. The data guard blocked a file (' + reason + ').');
}

// A Windows project copy may carry CRLF into an LF vault on Linux.
// Only allow an oversized working document if the parent already has
// exactly the same content. Scan the entire document at both ends.
async function inspectChange(dir, parent, file, text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) <= TEXT_LIMIT ||
      !file.startsWith('apps/mnemo/Work/')) return inspect(file, text);
  inspect(file, text, VAULT_LIMIT);
  const old = await run(dir, ['cat-file','blob',parent + ':' + file]);
  if (old.replaceAll('\r\n','\n') !== text.replaceAll('\r\n','\n'))
    invalid('review the pending working document over 2 MB. Only line-ending changes are supported.');
}

function note(file) {
  const relative = typeof file === 'string' && file.startsWith('apps/mnemo/') && file.slice('apps/mnemo/'.length);
  // Match Hestia's thread, opportunity and working-document exports.
  if (!relative || file.length > 1024 ||
      !(/^(?:Threads|Core|Brain|Archive)\/.+\.md$/.test(relative) ||
        /^(?:Archive\/)?Work\/.+\.(?:md|html?|txt|csv)$/.test(relative) ||
        relative === 'Artifacts/Opportunities/Log.md') ||
      /^(?:Core|Brain)\/(?:Projects|Horizons|Areas|Next Actions\.md|Waiting For\.md|Someday\.md|Projects Index\.md)(?:\/|$)/i.test(relative) ||
      file.split('/').some(part => !part || /^[.]|[ .]$|[\x00-\x1f\x7f\\:*?"<>|]|^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(part) ||
        /^(?:secrets?|credentials?|passwords?|tokens?)(?:\.|$)/i.test(part)))
    invalid('only Mnemo notes, thread and work exports and the opportunity log are supported. Review the pending paths in Hestia.');
  inspect(file,file);
}

function metadata(raw, parent) {
  inspect('apps/mnemo/commit.md',raw);
  const match = /^tree ([a-f0-9]{40})\nparent ([a-f0-9]{40})\nauthor [^<>\r\n]+ <[^<>\r\n]+> \d+ [+-]\d{4}\ncommitter [^<>\r\n]+ <[^<>\r\n]+> \d+ [+-]\d{4}\n\n/.exec(raw);
  if (!match || match[2] !== parent) invalid('refresh the vault and rebase its pending commits on main. A linear history is required.');
  return match[1];
}

// Check every commit, including intermediate edits and deletes. Compare the
// actual tree delta on the receiver too, to catch implicit subtree removals.
async function changes(dir, parent, tree) {
  const rows = (await run(dir,['diff-tree','--raw','-r','--no-renames','--no-abbrev','-z',parent,tree])).split('\0');
  if (rows.length === 1 || rows.length > 4097) invalid('review the pending history for empty or oversized updates.');
  const files = [];
  for (let i=0; i<rows.length-1; i+=2) {
    const row = /^:(?:000000|100644) (000000|100644) [a-f0-9]{40} ([a-f0-9]{40}) [AMD]$/.exec(rows[i]);
    if (!row) invalid('only regular notes can be transferred. Remove links and executable files.');
    const file = rows[i+1];
    note(file);
    files.push({file,blob:row[1] === '000000' ? null : row[2]});
  }
  return files;
}

export async function exportVault(profile, {from,ref}) {
  const dir = path.join(profile,'mnemo');
  if (ref !== 'main' || from !== dir || !(await fs.lstat(dir).catch(()=>null))?.isDirectory() ||
      !(await fs.lstat(path.join(dir,'.git')).catch(()=>null))?.isDirectory() ||
      path.relative(await fs.realpath(profile),await fs.realpath(dir)) !== 'mnemo')
    invalid('use main in the Hestia profile’s own mnemo clone.');
  const readRef = async name => (await run(dir,['rev-parse','--verify',name])).trim();
  const base = await readRef('refs/remotes/origin/main');
  const tip = await readRef('refs/heads/main');
  if (!hash(base) || !hash(tip)) invalid('refresh the main branch.');
  const ids = (await run(dir,['rev-list','--reverse','--max-count=17',base+'..'+tip])).trim().split('\n');
  if (ids.length > 16 || !ids.every(hash)) invalid('review pending main. Expected one to sixteen commits after origin/main.');
  const commits = [];
  let parent = base, size = 0;
  for (const id of ids) {
    const raw = await run(dir,['cat-file','commit',id]);
    const tree = metadata(raw,parent);
    const files = [];
    for (const {file,blob} of await changes(dir,parent,tree)) {
      const text = blob && await run(dir,['cat-file','blob',blob]);
      if (text !== null) await inspectChange(dir,parent,file,text);
      size += Buffer.byteLength(text || '') + file.length;
      if (size > VAULT_LIMIT) invalid('split this large update into smaller batches.');
      files.push({file,text});
    }
    commits.push({id,raw,files});
    parent = id;
  }
  const packet = {base,commits};
  if (Buffer.byteLength(JSON.stringify(packet)) > VAULT_LIMIT - 1024) invalid('split this large update into smaller batches.');
  return packet;
}

export async function acceptVault(home, packet) {
  const {base,commits} = packet || {};
  if (!hash(base) || !Array.isArray(commits) || !commits.length || commits.length > 16)
    invalid('invalid update. Refresh main and retry.');
  if (!(await git(home.dir,['merge-base','--is-ancestor',base,'HEAD'])).ok) await home.syncMain();
  await run(home.dir,['merge-base','--is-ancestor',base,'HEAD']);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'atlas-vault-'));
  try {
    await run(tmp,['init','-q','--bare','-b','main']);
    // Borrow objects only from the Director's own trusted data home.
    await fs.writeFile(path.join(tmp,'objects/info/alternates'),path.join(home.dir,'.git/objects').replaceAll('\\','/')+'\n');
    await run(tmp,['read-tree',base]);
    let parent = base;
    for (const {id,raw,files} of commits) {
      const tree = metadata(raw,parent);
      if (!hash(id) || !Array.isArray(files) || !files.length || files.length > 2048) invalid('invalid change list.');
      const index = [];
      for (const {file,text} of files) {
        note(file);
        if (text === null) index.push('0 ' + '0'.repeat(40) + '\t' + file + '\0');
        else {
          await inspectChange(tmp,parent,file,text);
          const blob = (await run(tmp,['hash-object','-w','--stdin'],text)).trim();
          index.push('100644 ' + blob + '\t' + file + '\0');
        }
      }
      await run(tmp,['update-index','-z','--index-info'],index.join(''));
      if ((await run(tmp,['write-tree'])).trim() !== tree ||
          (await run(tmp,['hash-object','-w','-t','commit','--stdin'],raw)).trim() !== id)
        invalid('commit identity mismatch. Refresh main before retrying.');
      const delta = await changes(tmp,parent,tree);
      if (delta.length !== files.length || delta.some(({file},i) => file !== files[i].file)) invalid('unexpected tree changes.');
      parent = id;
    }
    await run(tmp,['update-ref','refs/heads/main',parent]);
    // The data home also retries an earlier merge that has not reached main.
    return await home.mergeFrom(tmp,'refs/heads/main','Hestia: merge brain update');
  } finally { await fs.rm(tmp,{recursive:true,force:true}); }
}
