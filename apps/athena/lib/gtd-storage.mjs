import { writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';

const plain = text => String(text || '').replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g,(_,name,alias)=>alias||name)
  .replace(/\*\*/g,'').replace(/\s+/g,' ').trim();

// Labels are for scanning. Conditions, delivery evidence and instructions
// must never be reconstructed from a clipped label.
export function shortTitle(n) {
  if (!['waiting-for','next-action','someday'].includes(n.type) || n.title.length<=72) return n.title;
  const d=n.details || {};
  const person=plain(d.person).replace(/\s+\([^)]*\)$/,'');
  const subject=plain(d.waitingOn || d.item || d.fields?.item || n.title);
  const title=(person ? person+' — ' : '')+subject;
  const lead=title.split(/; |\. (?=[A-Z])|, (?:once|after|when|since) /)[0];
  const text=lead.length>=16 ? lead : title;
  if (text.length<=72) return text;
  return (text.slice(0,71).replace(/\s+\S*$/,'').replace(/[,.:;]$/,'') || text.slice(0,71))+'…';
}

function extractFields(n) {
  const d=n.details;
  if (n.type==='horizon-30000') {
    const section=d.text.split(/^##\s+Order\b.*$/im)[1]?.split(/^#{1,2}\s/m)[0] ?? d.text;
    d.order=section.split(/\r?\n/).filter(line=>/^\s*\d+[.)]\s+\**\[\[/.test(line));
  }
  const repo=/^repo:\s*`?([^`\s,]+)`?/im.exec(d.text)?.[1];
  if (repo) d.repo=repo;
  delete d.text;
}

// Match only exact, still recoverable Mnemo material. Never merge a fresh
// import over the living workflow or recalculate the Hermes observation key.
export function compactNodes(nodes, sources) {
  const originals=new Map(sources.map(n=>[n.id,n]));
  const notes=new Map(sources.filter(n=>typeof n.details?.text==='string').map(n=>[n.details.path,n]));
  const sameText=(a,b)=>a.replace(/\r\n/g,'\n')===b.replace(/\r\n/g,'\n');
  let changed=0;
  for (const n of nodes) {
    const d=n.details;
    if (!d?.path) continue;
    const note=notes.get(d.path);
    if (typeof d.text==='string' && note?.type===n.type && sameText(d.text,note.details.text)) {
      extractFields(n);
      changed++;
    }
    const original=originals.get(n.id);
    if (!d.line || original?.type!==n.type || d.path!==original.details?.path ||
        d.line!==original.details.line || n.title!==original.title) continue;
    const title=shortTitle(n);
    if (title!==n.title) {
      if (n.type!=='waiting-for') d.instruction=n.title;
      n.title=title;
      changed++;
    }
    if (n.type==='waiting-for' && d.fields) {
      if (d.fields.item) d.item=d.fields.item;
      for (const [k,v] of Object.entries({item:d.item,trigger:d.trigger,person:d.person,'waiting on':d.waitingOn,'chase by':d.chaseBy}))
        if (d.fields[k]===v) delete d.fields[k];
      if (!Object.keys(d.fields).length) delete d.fields;
      changed++;
    }
  }
  return changed;
}

export async function compactImport(trees,dir,importGraph,stop) {
  const current=trees.read('gtd');
  if (!current.echo || current.compactedImport || !current.nodes.some(n=>n.details?.path)) return;
  const source=await importGraph();
  if (stop?.aborted) return;
  return trees.transaction('gtd',tree=>{
    if (tree.compactedImport || !tree.echo) return;
    const before=JSON.stringify(tree);
    const changed=compactNodes(tree.nodes,source.nodes);
    if (!changed) return;
    const backup=path.join(dir,'gtd-before-compaction.json');
    try { writeFileSync(backup,before,{flag:'wx',mode:0o600,flush:true}); }
    catch (error) { if (error.code!=='EEXIST') throw error; }
    if (readFileSync(backup,'utf8')!==before) throw Error('Cannot verify pre-compaction backup');
    tree.compactedImport={revision:tree.revision,changed};
    return {changed};
  });
}
