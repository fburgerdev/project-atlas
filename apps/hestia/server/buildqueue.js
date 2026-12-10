// Read-only inspection while a plan is being discussed.
import * as repos from './repos.js';
import { git } from './git.js';

export async function inspect(repo,file='') {
  const {dir,base}=await repos.ensure(repo);
  const ref='origin/'+base;
  if(!file) return (await git(dir,['ls-tree','-r','--name-only',ref])).slice(0,60000);
  return (await git(dir,['show',ref+':'+file])).slice(0,120000);
}
