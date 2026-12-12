// A repository index, built without starting apps or reading live data.
// Keep contracts in the inspectors and ownership in the architecture index.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { consumers } from '../apps/echo-consumers.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const read = file => readFileSync(path.join(root,file),'utf8');
const exists = file => existsSync(path.join(root,file));
const interactions = 'docs/architecture/interactions.md';
const index = 'docs/architecture/README.md';

export async function impact(target='') {
  const overview = read(index).split('\n');
  const apps = [];
  const operations = [];
  for (const id of readdirSync(path.join(root,'apps')).sort()) {
    const base = 'apps/'+id+'/';
    const manifest = base+'atlas.json';
    if (!exists(manifest)) continue;
    const {name} = JSON.parse(read(manifest));
    const vision = exists(base+'VISION.md') ? base+'VISION.md' : null;
    const row = overview.find(s=>s.startsWith('| [') && s.includes('](../../'+base));
    if (!row) throw Error('Missing ownership in '+index+' for '+id);
    const entry = row.match(/\]\(\.\.\/\.\.\/([^)]+)\)/)[1];
    const responsibility = row.split('|')[2].trim().split(/\. /)[0].replace(/\[([^\]]+)\]\([^)]+\)/g,'$1');
    const catalog = [base+'inspector.mjs',base+'lib/inspector.mjs'].find(exists);
    apps.push({id,name,manifest,vision,entry,responsibility,catalog:catalog||null});
    if (catalog) {
      const {catalog: spec} = await import('../'+catalog);
      if (spec.app !== id) throw Error('Mismatched inspector in '+catalog);
      for (const operation of spec.operations) {
        const {id:key,from,to,method,route,title,description,access,inputs} = operation;
        operations.push({from,to,method,route,title,description,access,inputs,catalog,key});
      }
    }
  }
  // Documentation can describe intended interactions alongside implemented
  // ones. Keep references separate from catalog operations and schedules.
  const journeys = read(interactions).split(/^## /m).slice(1).map(section=>{
    const title = section.split('\n')[0].trim();
    const anchor = title.toLowerCase().replace(/[^a-z0-9 -]/g,'').replaceAll(' ','-');
    const files = [...new Set(Array.from(section.matchAll(/\]\(\.\.\/\.\.\/(apps\/[^)#\s]+)/g),m=>m[1]))];
    const prose = section.replace(/\]\([^)]+\)/g,']');
    const related = apps.filter(a=>files.some(f=>f.startsWith('apps/'+a.id+'/')) ||
      new RegExp('\\b'+a.name+'\\b').test(prose)).map(a=>a.id);
    return {title,doc:interactions+'#'+anchor,apps:related,files,tests:files.filter(f=>f.includes('/test/'))};
  });
  const echo = Object.entries(consumers).map(([reader,{minutes,sources}])=>({reader,minutes,sources,config:'apps/echo-consumers.mjs'}));
  const result = {index,apps,operations,echo,journeys};
  if (!target) return result;
  const file = (path.isAbsolute(target)?path.relative(root,target):target).replaceAll('\\','/').replace(/^\.\//,'');
  const match = apps.find(a=>[a.name.toLowerCase(),a.id].includes(file.toLowerCase()) ||
    file==='apps/'+a.id || file.startsWith('apps/'+a.id+'/'));
  if (!match) {
    if (file==='apps/echo-consumers.mjs' || file.startsWith('packages/lib-ui/') || file.startsWith('docs/architecture/'))
      return {...result,scope:'shared'};
    throw Error('Unknown app or path: '+target);
  }
  const id = match.id;
  const relevant = operations.filter(o=>o.from===id || o.to===id);
  const schedules = echo.filter(c=>c.reader===id || c.sources.includes(id) || id==='atlas');
  const adjacent = new Set([id,...relevant.flatMap(o=>[o.to,o.from]),...schedules.flatMap(c=>
    c.reader===id || id==='atlas' ? [c.reader,...c.sources] : [c.reader])]);
  return {index,scope:id,apps:apps.filter(a=>adjacent.has(a.id)),operations:relevant,echo:schedules,
    journeys:journeys.filter(j=>j.apps.includes(id)).sort((a,b)=>Number(b.files.includes(file))-Number(a.files.includes(file)))};
}

function report(graph) {
  console.log('Ownership · '+graph.index);
  for (const app of graph.apps) console.log(app.name+' · '+app.entry+' · '+app.responsibility);
  console.log('\nDeclared calls · inspect each catalog for access rules. Talos execution is retired.');
  const groups = new Map();
  for (const {from,to,method,route} of graph.operations) {
    const key = from+' → '+to;
    if (!groups.has(key)) groups.set(key,new Set());
    groups.get(key).add(method+' '+route);
  }
  for (const [pair,ops] of groups) console.log(pair+' · '+(graph.scope && graph.scope!=='shared' ? [...ops].join(', ') : ops.size+' operations'));
  console.log('\nEcho defaults · verify the running owner and its cursor separately');
  for (const c of graph.echo) console.log(c.reader+' · '+(c.minutes ? c.minutes+' min · '+c.sources.join(', ') : 'disabled'));
  console.log('\nRelated journeys · includes intended behavior and open gaps');
  for (const j of graph.journeys) console.log(j.doc+' · '+j.tests.length+' linked tests');
  console.log('Use --json for source files, tests and individual operations.');
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  try {
    const data=await impact(args.find(arg=>arg!=='--json'));
    if (args.includes('--json')) console.log(JSON.stringify(data,null,2));
    else report(data);
  } catch (error) {
    console.error(error.message);
    process.exitCode=1;
  }
}
