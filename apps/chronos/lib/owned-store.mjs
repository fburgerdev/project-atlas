import {ownerRecords,paired} from '../../athena/lib/record-store.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {document,hash} from './calendar.mjs';
import {emptyVersion,version} from './owners.mjs';

export const googleId=id=>hash('chronos:'+id);
const optional=async (file,fallback)=>{
  try {return await fs.readFile(file,'utf8');}
  catch (error) {if (error.code==='ENOENT') return fallback; throw error;}
};

// Chronos serializes calendar commands. A recoverable intent bridges the two
// owners. Replaying a lost reply must not apply a second change or erase a
// newer Athena revision.
export function ownedStore(dir,core,peer) {
  const file=name=>path.join(dir,name+'.json');
  const read=async name=>JSON.parse(await optional(file(name),'null'));
  async function write(name,data) {
    await fs.mkdir(dir,{recursive:true});
    const tmp=file(name)+'.'+randomUUID();
    await fs.writeFile(tmp,JSON.stringify(data),{mode:0o600,flush:true});
    await fs.rename(tmp,file(name));
  }
  async function finish(intent) {
    if (intent.work) {
      if (!peer) throw Error('Connect Athena to complete the work calendar update');
      const result=await peer('save-work',{expected:intent.expected,entries:intent.work});
      if (result.version!==intent.local.workVersion) throw Error('Athena did not confirm the event list');
    }
    await write('calendar',intent.local);
    if(paired(dir)) ownerRecords(dir,'chronos');
    await write('calendar-sync',intent.sync);
    await fs.unlink(file('calendar-transfer'));
  }
  async function commit(state) {
    const work=state.entries.filter(e=>e.assignments?.athena);
    const local={format:2,workVersion:version(work),entries:state.entries.filter(e=>!e.assignments?.athena)};
    const intent={local,sync:state.sync,expected:state.workVersion};
    if (local.workVersion!==state.workVersion) intent.work=work;
    await write('calendar-transfer',intent);
    await finish(intent);
    state.workVersion=local.workVersion;
  }
  async function migrate(old,sync) {
    const legacy=await read('entries');
    const entries=old ? old.entries?.slice() : document(await optional(path.join(core,'Calendar.md'),'# Calendar\n')).entries;
    if (!Array.isArray(entries) || (old && old.format)) throw Error('Unrecognised Chronos calendar format');
    const originals=new Map((legacy?.entries || []).map(e=>[e.id,e]));
    for (const e of originals.values())
      if (!sync.migrated?.includes(e.id) && !entries.some(row=>row.id===e.id) && !e.source?.google)
        entries.push({...e,kind:e.kind==='action'?'task':e.kind});
    if (old || legacy) {
      const backup=JSON.stringify({calendar:old,sync,legacy});
      try { await fs.writeFile(file('calendar-before-outbound'),backup,{flag:'wx',flush:true,mode:0o600}); }
      catch (error) { if (error.code!=='EEXIST') throw error; }
      if (await fs.readFile(file('calendar-before-outbound'),'utf8')!==backup) throw Error('Unverified calendar backup');
    }
    if (new Set(entries.map(e=>e.id)).size!==entries.length || entries.some(e=>!e.id || !e.title))
      throw Error('Check invalid or duplicate calendar entries before migration');
    const kept=[];
    for (const e of entries) {
      const gid=e.source?.google;
      const imported=gid && gid!==googleId(e.id) &&
        (e.id==='google-'+hash(gid).slice(0,32) || originals.get(e.id)?.source?.google===gid);
      if (imported && !sync.pending[e.id] && !sync.conflicts[e.id]) {
        delete sync.bases[e.id];
        continue;
      }
      kept.push(e);
    }
    // Preserve unfinished legacy work for explicit reconciliation. Never
    // transform an inbound edit or invitation into an automatic outbound job.
    for (const [id,job] of Object.entries(sync.pending)) {
      sync.conflicts[id]??={id,fields:['migration'],local:job.target,request:job.request};
    }
    sync.pending={};
    const state={entries:kept,sync,workVersion:emptyVersion};
    await commit(state);
    return state;
  }
  async function load() {
    const intent=await read('calendar-transfer');
    if (intent) await finish(intent);
    const sync=await read('calendar-sync') || {bases:{},pending:{},conflicts:{},done:{}};
    const local=paired(dir)?ownerRecords(dir,'chronos').calendar:await read('calendar');
    if (local?.format!==2) return migrate(local,sync);
    let work=[];
    if (local.workVersion!==emptyVersion) {
      if (!peer) throw Error('Connect Athena to read the work calendar');
      const result=await peer('read-work');
      if (!Array.isArray(result.entries) || version(result.entries)!==local.workVersion)
        throw Error('Athena calendar revision differs. Check both owners in Atlas.');
      work=result.entries;
    }
    const entries=[...local.entries,...work];
    if (new Set(entries.map(e=>e.id)).size!==entries.length) throw Error('Duplicate calendar identity');
    return {entries,sync,workVersion:local.workVersion};
  }
  return {load,commit,readSync:async()=>await read('calendar-sync') || {pending:{},conflicts:{}},saveSync:s=>write('calendar-sync',s)};
}
