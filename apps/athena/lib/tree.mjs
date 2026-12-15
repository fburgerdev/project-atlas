import {ownerRecords,paired} from './record-store.mjs';
import { guidedTree,treeKey } from './tree-guides.mjs';
import { replaceSnapshot } from './replace.mjs';
import { maintainProjects } from './gtd-projects.mjs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { constants, lstatSync, copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export class CommandError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function requireValue(value, message) {
  if (!value) throw new CommandError(message);
}
function label(value, field) {
  requireValue(typeof value === 'string' && value.trim(), field + ' is required');
  return value.trim();
}

// Commands edit a fresh snapshot. A failed operation never reaches disk.
export function editTree(nodes, definition, command, {manual = false} = {}) {
  const { op, id } = command;
  const find = key => {
    const node = nodes.find(n => n.id === key);
    requireValue(node, 'Unknown node');
    return node;
  };
  const typeOf = key => {
    requireValue(Object.hasOwn(definition.types, key), 'Unknown node type');
    return definition.types[key];
  };
  function place(node, parent, index) {
    const target = parent === null ? null : find(parent);
    requireValue(typeOf(node.type).parents.includes(target?.type ?? null), 'Invalid parent type');
    for (let ancestor = target; ancestor; ancestor = ancestor.parent && find(ancestor.parent)) {
      requireValue(ancestor.id !== node.id, 'Cycle in tree');
    }
    const siblings = nodes.filter(n => n.parent === parent && n.id !== node.id);
    const position = index === undefined ? siblings.length : index;
    requireValue(Number.isInteger(position) && position >= 0 && position <= siblings.length, 'Invalid sibling index');
    const old = nodes.indexOf(node);
    if (old >= 0) nodes.splice(old, 1);
    node.parent = parent;
    const before = siblings[position];
    nodes.splice(before ? nodes.indexOf(before) : nodes.length, 0, node);
  }
  function changeState(node, state, condition) {
    const spec = typeOf(node.type);
    // A project automatically parked for lack of work can still be finished
    // or given a different, explicit pause condition by the user.
    const automatic = node.type === 'project' && node.pausedForAction && node.state === 'paused';
    const allowed = spec.transitions[node.state]?.includes(state) ||
      (manual && spec.manualTransitions?.[node.state]?.includes(state)) ||
      (automatic && spec.transitions.active?.includes(state));
    requireValue(allowed, 'Invalid state transition');
    if (spec.requiresCondition?.includes(state)) node.condition = label(condition, 'Reactivation condition');
    else delete node.condition;
    delete node.pausedForAction;
    node.state = state;
  }
  if (op === 'add') {
    const spec = typeOf(command.type);
    const node = { id: randomUUID(), type: command.type, title: label(command.title, 'Title'), state: spec.initial };
    if (spec.requiresCondition?.includes(node.state)) node.condition = label(command.condition, 'Reactivation condition');
    place(node, command.parent ?? null, command.index);
    return node.id;
  }
  const node = find(id);
  switch (op) {
    case 'due': {
      requireValue(node.type === 'next-action', 'Only a next action has a due date');
      const day = command.day;
      requireValue(day === null || (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
        Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day), 'Invalid due date');
      if (day === null) {
        if (node.details) delete node.details.due;
      } else (node.details ||= {}).due = day;
      break;
    }
    case 'rename':
      node.title = label(command.title, 'Title');
      if (node.details) delete node.details.instruction;
      break;
    case 'move': place(node, command.parent === undefined ? node.parent : command.parent, command.index); break;
    case 'remove':
      requireValue(!nodes.some(n => n.parent === id), 'Move or remove children first');
      nodes.splice(nodes.indexOf(node), 1);
      break;
    case 'transition': {
      changeState(node, command.state, command.condition);
      const rule = typeOf(node.type).advanceNext;
      if (rule && rule.on === node.state) {
        const next = nodes.slice(nodes.indexOf(node) + 1).find(n => n.parent === node.parent && n.type === node.type);
        if (next?.state === rule.from) changeState(next, rule.to);
      }
      break;
    }
    default: throw new CommandError('Unknown operation');
  }
  return id;
}

const bundled = new URL('../workflows/', import.meta.url);

export function workflowDirectory(dataHome, override) {
  if (override) return override;
  const directory = path.join(dataHome, 'workflows');
  mkdirSync(directory, { recursive: true });
  for (const name of readdirSync(bundled).filter(name => name.endsWith('.json'))) {
    try { copyFileSync(new URL(name, bundled), path.join(directory, name), constants.COPYFILE_EXCL); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const file = path.join(directory,'gtd.json');
  const original = readFileSync(file,'utf8');
  const active = JSON.parse(original);
  const defaults = JSON.parse(readFileSync(new URL('gtd.json',bundled),'utf8'));
  // The first shipped definition allowed actions and waits only at the
  // root or under projects. Some installs later acquired the someday type.
  // Upgrade only those exact defaults, never a customized workflow.
  const previous = structuredClone(defaults);
  if (!active.types.cause) delete previous.types.cause;
  delete previous.types['waiting-for'].manualTransitions;
  const legacy = structuredClone(previous);
  if (!Object.hasOwn(active.types,'someday')) delete legacy.types.someday;
  for (const type of ['next-action','waiting-for']) legacy.types[type].parents = [null,'project'];
  const initial = isDeepStrictEqual(active,legacy);
  const upgrade = initial || isDeepStrictEqual(active,previous);
  if (upgrade) {
    const backup = path.join(dataHome,initial ? 'gtd-before-area-parents.json' : 'gtd-before-wait-correction.json');
    try { writeFileSync(backup,original,{flag:'wx',mode:0o600,flush:true}); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (readFileSync(backup,'utf8') !== original) throw Error('Cannot verify the original GTD workflow backup');
    for (const type of ['next-action','waiting-for']) active.types[type].parents = defaults.types[type].parents;
    active.types['waiting-for'].manualTransitions = defaults.types['waiting-for'].manualTransitions;
  }
  const missing = Object.keys(defaults.types).filter(type => !Object.hasOwn(active.types,type));
  if (upgrade || missing.length || Object.hasOwn(active.types, 'calendar')) {
    delete active.types.calendar;
    for (const type of missing) active.types[type] = defaults.types[type];
    writeFileSync(file+'.tmp',JSON.stringify(active,null,2)+'\n',{flush:true});
    replaceSnapshot(file);
  }
  return directory;
}

export function treeStore(directory, definitions = bundled, guideRoot) {
  const root=path.dirname(directory);
  const native=path.basename(directory)==='trees' && paired(root);
  function scanGuides(folder) {
    const guides=new Map();
    if (!lstatSync(folder,{throwIfNoEntry:false})?.isDirectory()) return guides;
    for (const entry of readdirSync(folder,{withFileTypes:true})) {
      const key=treeKey(entry.name);
      if (!key || !entry.isDirectory()) continue;
      const file=path.join(folder,entry.name,'AGENT.md');
      if (!lstatSync(file,{throwIfNoEntry:false})) continue;
      if (guides.has(key)) throw new CommandError('Ambiguous tree name');
      guides.set(key,file);
    }
    return guides;
  }
  function guideFiles() {
    const guides=scanGuides(directory);
    if (!guideRoot) return guides;
    const owner=path.join(guideRoot,'athena'), trees=path.join(owner,'trees');
    requireValue(path.isAbsolute(guideRoot),'Invalid guide directory');
    for (const folder of [guideRoot,owner,trees]) {
      const stat=lstatSync(folder,{throwIfNoEntry:false});
      if (!stat) return guides;
      requireValue(stat.isDirectory(),'Invalid guide directory');
    }
    for (const [key,file] of scanGuides(trees)) guides.set(key,file);
    return guides;
  }
  function readDefinition(workflow) {
    requireValue(/^[a-z0-9][a-z0-9-]*$/.test(workflow), 'Invalid workflow name');
    const filename = workflow + '.json';
    const file=guideFiles().get(workflow);
    let instructions;
    if (file) {
      const stat=lstatSync(file);
      requireValue(stat.isFile() && stat.nlink===1 && stat.size<=65536,'Invalid tree AGENT.md');
      instructions=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file)).trim();
      requireValue(instructions && !instructions.includes('\0'),'Invalid tree AGENT.md');
    }
    const source = definitions instanceof URL ? new URL(filename, definitions) : path.join(definitions, filename);
    try {
      const definition = JSON.parse(readFileSync(source, 'utf8'));
      if (workflow === 'gtd') {
        const defaults = JSON.parse(readFileSync(new URL(filename, bundled), 'utf8'));
        delete definition.types.calendar;
        for (const [type, spec] of Object.entries(defaults.types)) definition.types[type] ??= spec;
      }
      if (instructions) definition.instructions=instructions;
      return definition;
    }
    catch (error) {
      if (error.code === 'ENOENT' && instructions && workflow!=='gtd') return guidedTree(instructions);
      if (error.code === 'ENOENT') throw new CommandError('Unknown workflow', 404);
      throw error;
    }
  }
  function read(workflow) {
    const definition = readDefinition(workflow);
    const filename = workflow + '.json';
    let tree;
    try {
      tree = native && workflow==='gtd' ? ownerRecords(root,'athena').tree ?? {revision:0,nodes:[]} :
        JSON.parse(readFileSync(path.join(directory, filename), 'utf8'));
    }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      tree = { revision: 0, nodes: [] };
    }
    if (workflow === 'gtd') tree.nodes = tree.nodes.filter(node => node.type !== 'calendar');
    return { definition, ...tree };
  }
  function transaction(workflow, fn) {
    const { definition, ...snapshot } = read(workflow);
    const result = fn(snapshot, definition);
    if (result === undefined) return;
    if (workflow === 'gtd') maintainProjects(snapshot, definition);
    snapshot.revision++;
    const file = path.join(directory, workflow + '.json');
    mkdirSync(directory, { recursive: true });
    writeFileSync(file + '.tmp', JSON.stringify(snapshot), { mode: 0o600, flush: true });
    replaceSnapshot(file);
    if(native && workflow==='gtd') ownerRecords(root,'athena');
    return { ...result, revision: snapshot.revision };
  }
  return {
    transaction,
    workflows: () => [...new Set([...guideFiles().keys(),...readdirSync(definitions, { withFileTypes: true })
      .filter(f => f.isFile() && /^[a-z0-9][a-z0-9-]*\.json$/.test(f.name))
      .map(f => f.name.slice(0, -5))])].sort(),
    read,
    readDefinition,
    apply(workflow, command) {
      return transaction(workflow, (tree, definition) => {
        const {nodes,revision} = tree;
        if (command?.revision !== revision) throw new CommandError('Read the latest revision before editing', 409);
        // Only this local, revision-checked command path may manually reopen
        // a resolved wait. A model-supplied "manual" field grants nothing.
        const correction = workflow === 'gtd' && command.op === 'transition' && command.state === 'waiting' &&
          nodes.some(n=>n.id===command.id && n.type==='waiting-for' && n.state==='resolved');
        const id = editTree(nodes,definition,command,{manual:correction});
        if (correction) (tree.waitReopenedAt ||= {})[id] = Date.now();
        return {id};
      });
    },
  };
}
