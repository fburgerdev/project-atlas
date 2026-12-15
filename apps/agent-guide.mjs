import {createHash} from 'node:crypto';
import {lstatSync,readFileSync} from 'node:fs';
import path from 'node:path';

// Never resolve a model-supplied path. The runner points to this instance's
// data checkout even when the process lives in a separate private profile.
export const guidedApps=Object.freeze(['atlas','athena','chronos','deadalus','hermes','hestia','ktesios','mnemo']);
export const guideEntry='Agent/AGENT.md';
function validate(app) {
  if (!guidedApps.includes(app)) throw Error('Unknown workspace guide');
}
function contents(file,app) {
  const stat=lstatSync(file);
  if (!stat.isFile() || stat.nlink!==1 || stat.size>65536) throw Error('Invalid '+app+' AGENT.md');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file)).trim();
  if (!text || text.includes('\0')) throw Error('Invalid '+app+' AGENT.md');
  return text;
}
export function defaultGuide(app) {
  validate(app);
  return contents(new URL('./'+app+'/agent-default.md',import.meta.url),app);
}

export function readGuide(app,localDir,root=process.env.ATLAS_GUIDE_ROOT) {
  validate(app);
  const dir=root ? path.join(root,app) : localDir;
  let text;
  if (dir) {
    try {
      if (root) {
        const base=lstatSync(root,{throwIfNoEntry:false});
        if (!path.isAbsolute(root) || (base && !base.isDirectory())) throw Error();
      }
      const folder=lstatSync(dir,{throwIfNoEntry:false});
      if (folder && !folder.isDirectory()) throw Error();
      if (folder) {
        const guides=lstatSync(path.join(dir,'Agent'),{throwIfNoEntry:false});
        if (guides && !guides.isDirectory()) throw Error();
        const entry=path.join(dir,guideEntry);
        const file=guides && lstatSync(entry,{throwIfNoEntry:false}) ? entry : path.join(dir,'AGENT.md');
        if (lstatSync(file,{throwIfNoEntry:false})) text=contents(file,app);
      }
    } catch { throw Error('Cannot read '+app+' AGENT.md. Check the workspace guide.'); }
  }
  const source=text?'workspace':'default';
  text??=defaultGuide(app);
  return {app,source,text,revision:createHash('sha256').update(text).digest('hex')};
}

export function guideText(app,localDir) {
  const {text,revision}=readGuide(app,localDir);
  return 'Workspace instructions for '+app+' (AGENT.md '+revision.slice(0,12)+')\n'+text+'\n\n';
}

// A decision based on an outdated guide must not advance a review cursor.
export function guidedReview(app,localDir,review) {
  return async (instructions,...args)=>{
    const guide=guideText(app,localDir);
    const result=await review(guide+instructions,...args);
    if (guide!==guideText(app,localDir)) throw Error(app+' AGENT.md changed during review. Retry with the current guide.');
    return result;
  };
}
