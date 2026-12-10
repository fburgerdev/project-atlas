import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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
export function editTree(nodes, definition, command) {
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
    requireValue(spec.transitions[node.state].includes(state), 'Invalid state transition');
    if (spec.requiresCondition?.includes(state)) node.condition = label(condition, 'Reactivation condition');
    else delete node.condition;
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
    case 'rename': node.title = label(command.title, 'Title'); break;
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
  return directory;
}

export function treeStore(directory, definitions = bundled) {
  function readDefinition(workflow) {
    requireValue(/^[a-z0-9][a-z0-9-]*$/.test(workflow), 'Invalid workflow name');
    const filename = workflow + '.json';
    const source = definitions instanceof URL ? new URL(filename, definitions) : path.join(definitions, filename);
    try { return JSON.parse(readFileSync(source, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') throw new CommandError('Unknown workflow', 404);
      throw error;
    }
  }
  function read(workflow) {
    const definition = readDefinition(workflow);
    const filename = workflow + '.json';
    let tree;
    try { tree = JSON.parse(readFileSync(path.join(directory, filename), 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      tree = { revision: 0, nodes: [] };
    }
    return { definition, ...tree };
  }
  return {
    workflows: () => readdirSync(definitions, { withFileTypes: true })
      .filter(f => f.isFile() && /^[a-z0-9][a-z0-9-]*\.json$/.test(f.name))
      .map(f => f.name.slice(0, -5)).sort(),
    read,
    readDefinition,
    apply(workflow, command) {
      const { nodes, revision, definition } = read(workflow);
      if (command?.revision !== revision) throw new CommandError('Read the latest revision before editing', 409);
      const id = editTree(nodes, definition, command);
      const file = path.join(directory, workflow + '.json');
      mkdirSync(directory, { recursive: true });
      // One synchronous read/modify/rename in the owning Athena process.
      writeFileSync(file + '.tmp', JSON.stringify({ nodes, revision: revision + 1 }, null, 2));
      renameSync(file + '.tmp', file);
      return { id, revision: revision + 1 };
    },
  };
}
