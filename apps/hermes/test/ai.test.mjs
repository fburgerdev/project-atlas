import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { aiSort, aiAsks, sortPrompt, createClassifier, classificationProvider, aiAvailable, MODEL } from '../lib/ai.mjs';

const waiting = [{ n: 1, section: 'KStW', person: '[[Jan Matthes]]', waitingOn: 'Reply to the 10-11 mail', chaseBy: '20-11-2026' }];

const decision = {
  category:'project', project:'Unknown', replyContext:'professional', important:true,
  replyNeeded:true, summary:'Test', reason:'Request', deadline:'', answers:[1,2],
};

test('Hermes reads the runner selection on each classification even with an Anthropic key', async t => {
  const dir = mkdtempSync(path.join(tmpdir(),'hermes-selection-'));
  const env = {ATLAS_MODEL_FILE:path.join(dir,'selection.json'), ANTHROPIC_API_KEY:'synthetic'};
  const previous = Object.fromEntries(Object.keys(env).map(key => [key,process.env[key]]));
  t.after(() => {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(dir,{recursive:true,force:true});
  });
  Object.assign(process.env,env);
  assert.equal(classificationProvider(),'anthropic');
  const calls = [];
  const service = createClassifier({model:async (_,options) => {
    calls.push(options.provider);
    return JSON.stringify(decision);
  }});
  for (const provider of ['codex','claude','codex']) {
    writeFileSync(env.ATLAS_MODEL_FILE, JSON.stringify({provider}));
    assert.equal(aiAvailable(),true);
    assert.equal(classificationProvider(),provider);
    assert.equal((await service.ai({})).category,'project');
  }
  assert.deepEqual(calls,['codex','claude','codex']);
});

test('both selected CLIs enforce the same WhatsApp privacy and waiting row rules', async () => {
  for (const provider of ['codex','claude']) {
    for (const context of ['personal','uncertain','professional']) {
      const input = {channel:'whatsapp', text:'Latest test message', waiting, sections:['Work']};
      const options = {provider,model:async (prompt,{timeoutMs}) => {
        assert.ok(timeoutMs > 0 && timeoutMs < 120000);
        assert.match(prompt,/Latest test message/);
        assert.match(prompt,/Never suggest a reply/);
        assert.ok(prompt.includes('"replyContext"'));
        return JSON.stringify(prompt.includes('"alreadyListed"')
          ? {asks:true, replyContext:context, alreadyListed:5, person:'Test', waitingOn:'Answer', section:'Work'}
          : {...decision,replyContext:context});
      }};
      const item = await aiSort(input,options);
      assert.equal(item.replyNeeded,context === 'professional');
      assert.deepEqual(item.answers,[1]);
      assert.equal(item.project,'');
      const ask = await aiAsks(input,options);
      assert.equal(ask.asks,context === 'professional');
      assert.equal(ask.alreadyListed,0);
    }
    const item = await aiSort({channel:'whatsapp'}, {provider,model:async () => JSON.stringify({...decision,category:'personal'})});
    assert.equal(item.replyNeeded,false);
  }
});

test('selection replaces an SDK cooldown immediately, and invalid CLI output cannot fall through to the SDK', async () => {
  let provider = '', result = 'private output';
  const service = createClassifier({
    select:() => provider,
    model:async () => result,
    sort:(input,options) => {
      if (!options.provider) throw Object.assign(Error('credit balance'),{status:400});
      return aiSort(input,options);
    },
  });
  await assert.rejects(service.ai({}),/credit balance/);
  assert.equal(service.ready(),false);
  provider = 'codex';
  assert.equal(service.status(),undefined);
  await assert.rejects(service.ai({}),/ChatGPT classification failed/);
  assert.doesNotMatch(JSON.stringify(service.status()),/private/);
  provider = 'claude';
  result = JSON.stringify(decision);
  assert.equal(service.ready(),true);
  assert.equal((await service.ai({})).replyNeeded,true);
  for (const invalid of [{replyContext:undefined}, {replyNeeded:'yes'}, {category:'unknown'}, {answers:['1']}, {extra:'bad'}]) {
    await assert.rejects(aiSort({}, {provider,model:async () => JSON.stringify({...decision,...invalid})}), /Invalid classification/);
  }
});

test('a late failure cannot block the newly selected provider and shutdown cancels CLI work', async () => {
  let provider = 'codex', fail;
  const stop = new AbortController();
  const service = createClassifier({select:() => provider, signal:stop.signal, model:(_, {signal}) =>
    new Promise((resolve,reject) => {
      fail = reject;
      signal.addEventListener('abort', () => reject(signal.reason), {once:true});
    })});
  const old = service.ai({});
  provider = 'claude';
  fail(Error('old CLI error'));
  await assert.rejects(old,/ChatGPT/);
  assert.equal(service.ready(),true);
  const pending = service.asks({});
  stop.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(service.ready(),false);
  assert.equal(service.status(),undefined);
});

test('the sort prompt carries the notes, the goals, Waiting For and what he last wrote', () => {
  const p = sortPrompt({ from: 'Jan <jan@uk-koeln.de>', subject: 'Re: Mensa', text: 'Gern!', notes: ['Jan Matthes: role: doctor'], wroteBefore: true, lastSent: 'Hätten Sie 20 Minuten?', projects: ['KStW Switch'], goals: { 'KStW Switch': 'the Mensen go plant-based' }, waiting, rules: { category: 'reply' } });
  for (const bit of ['KStW Switch: the Mensen go plant-based', '1. [KStW] [[Jan Matthes]]', 'Jan Matthes: role: doctor', 'He wrote in this conversation before: yes', 'Hätten Sie 20 Minuten?', "hint only): reply"]) assert.ok(p.includes(bit), bit);
});

test('the AI answer is checked: unknown project and rows are dropped', async () => {
  let req;
  const create = async (r) => { req = r; return { content: [{ type: 'text', text: JSON.stringify({ category: 'reply', project: 'Nope', important: true, replyNeeded: false, reason: 'answers his question', summary: 'Says yes', deadline: '', answers: [1, 7] }) }] }; };
  const out = await aiSort({ from: 'x', text: 'y', projects: ['KStW Switch'], waiting }, { create });
  assert.equal(req.model, MODEL);
  assert.equal(req.output_config.effort, 'medium');
  assert.equal(out.project, '');
  assert.deepEqual(out.answers, [1]);
  const asks = await aiAsks({ text: 'Kaffee?', sections: ['KStW'], waiting }, { create: async () => ({ content: [{ type: 'text', text: JSON.stringify({ asks: true, alreadyListed: 9, person: 'A | B', waitingOn: 'x', section: 'Elsewhere' }) }] }) });
  assert.equal(asks.section, '');
  assert.equal(asks.alreadyListed, 0);
  assert.equal(asks.person, 'A / B', 'no table breaks');
});

test('professional context is independent of importance or a request for an answer', async () => {
  for (const [category, replyContext, expect] of [
    ['personal', 'professional', 'personal'],
    ['reply', 'personal', 'personal'],
    ['project', 'uncertain', 'uncertain'],
    ['project', undefined, 'uncertain'],
    ['project', 'professional', 'professional'],
  ]) {
    const create = async req => {
      assert.ok(req.output_config.format.schema.required.includes('replyContext'));
      assert.match(req.messages[0].content, /latest message/);
      return {content: [{ type: 'text', text: JSON.stringify({
        category, replyContext, important: true, replyNeeded: true, asks: true,
      }) }]};
    };
    const input = { channel: 'whatsapp', text: 'older history '.repeat(700) + 'latest message' };
    const item = await aiSort(input, { create });
    assert.equal(item.replyContext, expect);
    assert.equal(item.replyNeeded, expect === 'professional');
    assert.equal(item.important, true);
    assert.equal((await aiAsks(input, { create })).asks, expect === 'professional');
  }
});

test('the classifier re-reads this workspace guide on each call',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'hermes-guide-'));
  const previous=process.env.HERMES_DATA;
  t.after(()=>{
    if(previous===undefined) delete process.env.HERMES_DATA; else process.env.HERMES_DATA=previous;
    rmSync(dir,{recursive:true,force:true});
  });
  process.env.HERMES_DATA=dir;
  for(const guide of ['Check invoices first','Prioritize suppliers']) {
    writeFileSync(path.join(dir,'AGENT.md'),guide);
    const out=await aiSort({}, {provider:'codex',model:async prompt=>{
      assert.ok(prompt.includes(guide));
      return JSON.stringify(decision);
    }});
    assert.equal(out.category,'project');
  }
});
