import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {safeFile} from './record-files.mjs';

// Never trust HEAD or a rolling checkpoint for retirement. Atlas fetches
// publication-main from origin before updating the permanent branch.
export async function publishedFiles(home,app) {
  if(!home || !['hestia','hermes'].includes(app)) return;
  const git=async args=>(await promisify(execFile)('git',['--no-optional-locks','-C',home,...args],
    {maxBuffer:32<<20,timeout:15000})).stdout.trimEnd();
  const sha=await git(['rev-parse','--verify','refs/atlas/publication-main^{commit}']);
  const prefix='apps/'+app+'/';
  const paths=app==='hermes'?['Junk','Conversations','items.json']:['reports'];
  const files=new Map();
  for(const entry of (await git(['ls-tree','-rz',sha,'--',...paths.map(p=>prefix+p)])).split('\0')) {
    const [,id,file]=/^100(?:644|755) blob ([a-f0-9]{40})\t([\s\S]+)$/.exec(entry)||[];
    if(file?.startsWith(prefix)) files.set(file.slice(prefix.length),id);
  }
  return {sha, matches:(file,bytes)=>files.get(file)===createHash('sha1')
    .update('blob '+bytes.length+'\0').update(bytes).digest('hex')};
}

export async function retireReports(root,home) {
  const reports=await fs.readdir(root+'/reports',{withFileTypes:true}).catch(e=>{if(e.code!=='ENOENT')throw e;return [];});
  if(!reports.length) return;
  const published=await publishedFiles(home,'hestia');
  if(!published) return;
  for(const entry of reports) {
    if(!entry.isFile() || !/\.(?:jsonl?|md)$/.test(entry.name)) continue;
    const relative='reports/'+entry.name;
    const file=await safeFile(root,relative);
    if(published.matches(relative,await fs.readFile(file))) await fs.unlink(file);
  }
}
