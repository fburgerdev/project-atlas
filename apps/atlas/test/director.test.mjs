import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDirector } from '../director.mjs';

function cluster(t, members = ['a','b']) {
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-director-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const nodes = {}, options = {};
  for (const device of members) {
    options[device] = {device, initialDirector:'a', peers:members.filter(id => id !== device),
      file:path.join(dir,device), request:(id,op,body) => nodes[id].receive(device,op,body)};
    nodes[device] = createDirector(options[device]);
  }
  return {nodes,options};
}

test('drain rejects new work and waits for existing work before activation', async t => {
  const {nodes} = cluster(t);
  let release;
  const work = nodes.a.run(() => new Promise(resolve => { release = resolve; }));
  const transfer = nodes.a.move('b');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes.a.status().phase, 'draining');
  assert.equal(nodes.b.status().active, false);
  await assert.rejects(nodes.a.run(() => {}), /draining/);
  release();
  await Promise.all([work, transfer]);
  assert.equal(nodes.a.status().owner, 'b');
  assert.equal(await nodes.b.run(() => 42), 42);
  await nodes.b.move('a');
  assert.equal(nodes.a.status().epoch, 2);
});

test('restart after activation reply loss stays fenced and retries the same transfer', async t => {
  const {nodes,options} = cluster(t,['a','b','c']);
  const request = options.a.request;
  options.a.request = async (...args) => {
    const reply = await request(...args);
    if (args[1] === 'activate') throw new Error('dropped');
    return reply;
  };
  nodes.a = createDirector(options.a);
  await assert.rejects(nodes.a.move('b'), /dropped/);
  assert.equal(nodes.b.status().active,true);
  options.a.request = request;
  nodes.a = createDirector(options.a);
  await assert.rejects(nodes.a.run(() => {}),/inactive/);
  await nodes.b.move('c');
  nodes.b = createDirector(options.b);
  await nodes.a.retry();
  assert.equal(nodes.b.status().active,false);
  await nodes.c.move('a');
  assert.equal(nodes.a.status().epoch,3);
});

test('readiness failure keeps source serving and rejects mismatched configuration and journals', async t => {
  const {nodes,options} = cluster(t);
  let ready = false;
  nodes.b = createDirector({...options.b, ready:() => ready});
  await assert.rejects(nodes.a.move('b'),/ready/);
  assert.equal(nodes.a.status().active,true);
  ready = true;
  await nodes.a.retry();
  await assert.rejects(nodes.b.receive('other','status',{}),/Unpaired/);
  assert.throws(() => createDirector({...options.b,initialDirector:'b'}),/pairing/);
  writeFileSync(options.b.file,'{}');
  assert.throws(() => createDirector(options.b),/journal/);
});

test('standalone joins explicitly configured group once and cannot reset to standalone', t => {
  const {options} = cluster(t,['a']);
  const director = createDirector({...options.a,peers:['b'],initialDirector:'b'});
  assert.equal(director.status().active,false);
  assert.throws(() => createDirector(options.a),/pairing/);
});
