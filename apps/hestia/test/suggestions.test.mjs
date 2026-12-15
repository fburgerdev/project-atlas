import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as store from '../server/store.js';
import { DATA_DIR } from '../server/config.js';
import { putDraft } from '../server/drafts.js';
import { initHermes } from '../server/hermes.js';
import { inbox, suggestionInbox, suggestionContext } from '../server/suggestions.js';
import { suggestionPanel } from '../public/suggestions.js';

function setup(t, count = 2) {
  t.after(() => { for (const thread of store.listThreads()) store.deleteThread(thread.id); });
  const calendar = {
    title: 'Calendar',
    rows: Array.from({length:count}, (_,i) => ({id:'item-'+i, title:'Event '+i})),
    calls: [],
    async read() { return {rows:this.rows, targets:[{id:'pilot', title:'Pilot'}]}; },
    async apply(ids, decision) {
      this.calls.push({ids, decision});
      this.rows = this.rows.filter(row => !ids.includes(row.id));
    },
  };
  return { calendar, service: suggestionInbox({calendar}) };
}

test('a batch survives restart and partial answers, never absorbs a new request or replays a double click', async t => {
  const { calendar, service } = setup(t);
  await service.refresh('calendar', () => false);
  assert.equal(store.listThreads().length,0);
  await Promise.all([service.refresh('calendar'),service.refresh('calendar')]);
  const [thread] = store.listThreads();
  assert.equal(store.listThreads().length,1);
  assert.equal(thread.kind,'suggestion');
  assert.equal(store.isAppThread(thread),true);
  assert.equal(store.isLater(thread, {scope:'deep'}),true);
  store.loadThreads();
  await service.refresh('calendar');
  calendar.rows.push({id:'new'});
  await assert.rejects(service.answer(thread.id,{ids:['new'],decision:'private'}),/changed/);
  const input = { ids:['item-0'], decision:'pilot', revision:(await service.view(thread.id)).revision };
  const duplicate = await Promise.allSettled([service.answer(thread.id,input),service.answer(thread.id,input)]);
  assert.deepEqual(duplicate.map(r=>r.status),['fulfilled','rejected']);
  assert.deepEqual(calendar.calls,[{ids:input.ids,decision:input.decision}]);
  assert.equal(store.getThread(thread.id).suggestion.history[0].label,'Pilot');
  assert.deepEqual((await service.view(thread.id)).rows.map(r=>r.id),['item-1']);
  await service.answer(thread.id,{ids:['item-1'],decision:':work',revision:(await service.view(thread.id)).revision});
  assert.equal(store.getThread(thread.id).state,'done');
  await service.refresh('calendar');
  assert.deepEqual(store.listThreads().filter(x=>x.state==='ready').map(x=>x.suggestion.ids),[['new']]);
});

test('owner outages preserve work, withdrawal and lost replies never falsely confirm or delete a discussion', async t => {
  const { calendar, service } = setup(t);
  await service.refresh('calendar');
  const [thread] = store.listThreads();
  store.appendMessage(thread.id,{role:'user',text:'Which of these should I move?'});
  const read = calendar.read;
  calendar.read = () => { throw Error('offline'); };
  await assert.rejects(service.refresh('calendar'),/offline/);
  assert.equal(thread.suggestion.ids.length,2);
  calendar.read = read;
  const apply = calendar.apply;
  calendar.apply = async (...args) => { await apply.call(calendar,...args); throw Error('lost'); };
  const input = {ids:['item-0'],decision:'private',revision:(await service.view(thread.id)).revision};
  await assert.rejects(service.answer(thread.id,input),/lost/);
  await assert.rejects(service.answer(thread.id,input),/changed/);
  assert.equal(calendar.calls.length,1);
  calendar.rows=[];
  await service.refresh('calendar');
  assert.deepEqual(thread.suggestion.history,[]);
  assert.equal(thread.state,'ready');
  assert.equal(store.readMessages(thread.id).length,1);
});

test('drafts stay open and manually closed batches do not immediately return',async t=>{
  const {calendar,service}=setup(t,51);
  await service.refresh('calendar');
  const [first]=store.listThreads();
  assert.equal(first.suggestion.ids.length,50);
  store.updateThread(first.id,{state:'done'});
  await service.refresh('calendar');
  const [,second]=store.listThreads();
  assert.deepEqual(second.suggestion.ids,['item-50']);
  putDraft(second.id,'I am still typing');
  await service.answer(second.id,{ids:['item-50'],decision:'private',revision:(await service.view(second.id)).revision});
  await service.refresh('calendar');
  assert.equal(second.state,'ready');
  assert.equal(store.listThreads().length,2);
  assert.equal(calendar.calls.length,1);
});

test('the inbox speaks to Hermes under the original grant and submits only the checked choice',async t=>{
  setup(t);
  process.env.ATLAS_GMAIL_ACCESS_DIR=DATA_DIR;
  await writeFile(path.join(DATA_DIR,'hestia.key'),'key');
  let account='original', applied;
  initHermes({}, {fetch:async(url,options)=>{
    if(url.endsWith('/api/gmail-access')) return Response.json({accounts:[{account,grants:[
      {app:'hestia',action:'read',allowed:true},{app:'hermes',action:'inbox-sync',allowed:true}]}]});
    assert.equal(options.headers['X-Atlas-Account'],account);
    assert.equal(options.headers.Authorization,'Bearer key');
    if(url.includes('/api/mail/changes')) return Response.json({gmailRead:{account,allowed:true}});
    assert.ok(url.endsWith('/api/mail/contact-review'));
    if(options.method==='POST') {applied=JSON.parse(options.body);return Response.json({ok:true});}
    return Response.json({rows:[{id:'a',title:'Anna',identity:'private@example.org',count:3},{id:'b',title:'Bob',count:1}]});
  }});
  await inbox.refresh('contacts');
  const [thread]=store.listThreads();
  assert.doesNotMatch(JSON.stringify(thread),/Anna|private@example.org/);
  assert.match(await suggestionContext(thread),/Anna/);
  account='changed';
  await assert.rejects(inbox.answer(thread.id,{ids:['a'],decision:'personal'}),/changed/);
  assert.equal(applied,undefined);
  account='original';
  const nodes=[];
  const rendered=Promise.withResolvers();
  function h(tag,attrs,...children) {
    const node={tag,...attrs,children,append(...more){this.children.push(...more);},replaceChildren(...more){this.children=more;}};
    if(tag==='button') rendered.resolve();
    nodes.push(node);
    return node;
  }
  const api=async(method,url,body)=>{
    assert.equal(url,'/api/threads/'+thread.id+'/suggestions');
    return method==='GET'?inbox.view(thread.id):{thread:await inbox.answer(thread.id,body)};
  };
  suggestionPanel(h,thread,api,()=>{},assert.fail);
  await rendered.promise;
  const select=nodes.find(n=>n.tag==='select'), button=nodes.find(n=>n.tag==='button');
  assert.equal(button.disabled,true);
  select.value='personal';
  select.onchange();
  assert.equal(button.disabled,true);
  nodes.find(n=>n.tag==='input').onchange({target:{checked:true}});
  assert.equal(button.disabled,false);
  await button.onclick();
  assert.deepEqual(applied,{ids:['a'],decision:'personal'});
  assert.deepEqual(thread.suggestion.ids,['b']);
});

test('deleting a contact review suppresses only those outstanding senders on that account',async t=>{
  const { dismiss } = await import('../server/dismissals.js');
  const {calendar:contacts} = setup(t);
  let scope = 'first';
  contacts.read = async () => ({scope, rows:contacts.rows});
  const service = suggestionInbox({contacts});
  const refresh = () => service.refresh('contacts');
  await refresh();
  const [thread] = store.listThreads();
  dismiss(thread);
  store.deleteThread(thread.id);
  store.loadThreads();
  await refresh();
  assert.equal(store.listThreads().length,0);
  scope = 'second';
  await refresh();
  assert.deepEqual(store.listThreads()[0].suggestion.ids,['item-0','item-1']);
  scope = 'first';
  contacts.rows.push({id:'new'});
  await refresh();
  assert.deepEqual(store.listThreads().find(t=>t.suggestion.scope===scope).suggestion.ids,['new']);
  contacts.rows = [];
  await refresh();
  contacts.rows = [{id:'item-0'}];
  await refresh();
  assert.ok(store.listThreads().some(t=>t.suggestion.scope===scope && t.suggestion.ids.includes('item-0')));
  assert.deepEqual(contacts.calls,[]);
});
