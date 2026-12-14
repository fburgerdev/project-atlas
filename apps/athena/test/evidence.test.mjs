import test from 'node:test';
import assert from 'node:assert/strict';
import { assessmentFormat, createEvidence } from '../lib/evidence.mjs';
import { exactMessage } from '../../hermes/lib/chats.mjs';
import { readEvidence } from '../../hermes/lib/evidence.mjs';

const item = { source: 'mail', conversationId: 'thread', messageIds: ['a'], summary: 'Plan arrived' };
const rows = [{ id: 'r1', person: 'Sam', waitingOn: 'Signed plan' }];
const source = async () => [{ messageId: 'a', text: 'Plan attached', attachments: [{ name: 'Plan.pdf' }] }];
const ambiguous = { rowId: 'r1', outcome: 'clarify', reason: 'Signature unclear', question: 'Was the plan signed?' };
const delivered = { rowId: 'r1', outcome: 'fulfilled', reason: 'The requested plan arrived.' };
const reply = (data, status = 200) => Response.json(data, { status });

test('a full review binds compact response keys to their own rows and rejects gaps', () => {
  const rows = Array.from({length:52},(_,i)=>({id:'opaque-tree-id-'+i,person:'Supplier '+i}));
  const {input,schema,decode} = assessmentFormat({rows});
  assert.deepEqual(input.rows.map(r=>r.id),schema.required);
  assert.equal(JSON.stringify(input).includes('opaque-tree-id'),false);
  const result = Object.fromEntries([...schema.required].reverse().map(k=>[k,'unrelated']));
  result.w27 = {outcome:'fulfilled',reason:'The requested file arrived',question:''};
  const decisions = decode(result);
  assert.deepEqual(decisions.map(d=>d.rowId),rows.map(r=>r.id));
  assert.deepEqual(decisions.filter(d=>d.outcome==='fulfilled').map(d=>d.rowId),[rows[26].id]);
  delete result.w10;
  assert.throws(()=>decode(result),/Incomplete/);
  assert.throws(()=>decode({...result,wrong:'unrelated'}),/Incomplete/);
  const retry = assessmentFormat({rows:[rows[26]],priorAssessment:decisions[26]});
  assert.equal(retry.input.priorAssessment.rowId,'w1');
  assert.equal(retry.decode({w1:'unrelated'})[0].rowId,rows[26].id);
});

test('exact mail, authenticated via discovered Hermes, metadata available on first pass', async () => {
  const prior = process.env.HERMES_KEY;
  process.env.HERMES_KEY = 'test-key';
  try {
    const adapter = createEvidence({
      fetcher: async (url, opts) => {
        if (url.pathname === '/api/discovery/hermes') return reply({ url: 'http://hermes.local' });
        assert.equal(url.host, 'hermes.local');
        assert.equal(url.pathname, '/api/mail/evidence');
        assert.equal(opts.headers['x-hermes-key'], 'test-key');
        return reply(await readEvidence(url.searchParams, { gmail: async () => ({ ...(await source())[0], conversationId: 'thread' }) }));
      },
      context: () => assert.fail('Clear decision fetched notes'),
      model: async (_, data) => {
        assert.equal(data.messages[0].attachments[0].name, 'Plan.pdf');
        assert.equal(data.summary, item.summary);
        return [delivered];
      },
    });
    assert.deepEqual(await adapter.assessMessage({ item, rows }), [delivered]);
  } finally { if (prior === undefined) delete process.env.HERMES_KEY; else process.env.HERMES_KEY = prior; }
});

test('only the ambiguous row gets targeted context and a second pass', async () => {
  const seen = [];
  const keep = { rowId: 'other', outcome: 'keep', reason: 'Only a promise' };
  const adapter = createEvidence({ source, fetcher: async url => {
    if (url.pathname === '/api/discovery/mnemo') return reply({ url: 'http://mnemo.local' });
    seen.push(url.searchParams.get('link'));
    return reply({ path: 'Core/People/Sam.md', text: 'The plan must be signed' });
  }, model: (_, data) => {
    seen.push(data.rows.map(row => row.id));
    if (!data.notes) return [keep, ambiguous];
    assert.equal(data.notes[0].text, 'The plan must be signed');
    return [ambiguous];
  } });
  assert.deepEqual(await adapter.assessMessage({ item, rows: [...rows, { id: 'other' }] }), [keep, ambiguous]);
  assert.deepEqual(seen, [['r1', 'other'], 'Sam', ['r1']]);
});

test('a different topic from the same sender cannot recycle a quoted delivery', async () => {
  for (const quote of [
    '> The signed plan arrived.\n>> The previous request.',
    'On Wednesday, Sam wrote:\nThe signed plan arrived.',
    'Am Mittwoch schrieb Sam:\nThe signed plan arrived.',
    '-----Original Message-----\nThe signed plan arrived.',
    'From: Sam <sam@example.test>\nSent: Wednesday\nThe signed plan arrived.',
  ]) {
    let calls = 0;
    const adapter = createEvidence({
      source:async()=>[{text:'New proposal attached.\r\n\r\n'+quote,subject:'Re: signed plan',from:'Sam'}],
      model:async (_,data)=>{
        assert.equal(data.messages[0].text,'New proposal attached.');
        assert.equal(data.summary,undefined);
        assert.equal(data.priorAssessment,undefined);
        if (++calls===1) return [delivered];
        assert.equal(data.messages[0].subject,undefined);
        return [{rowId:'r1',outcome:'keep',reason:'Separate subject'}];
      },
    });
    const [result] = await adapter.assessMessage({item,rows});
    assert.equal(calls,2);
    assert.equal(result.outcome,'keep');
  }
});

test('a quote alone cannot satisfy a wait, a current confirmed delivery still can', async () => {
  let text = '> Plan delivered', calls = 0;
  const adapter = createEvidence({source:async()=>[{text}],model:async (_,data)=>{
    calls++;
    assert.equal(data.messages[0].text,'Here is the signed plan.');
    return [delivered];
  }});
  const outlook = {...item,provider:'outlook'};
  assert.deepEqual(await adapter.assessMessage({item:outlook,rows}),[]);
  assert.equal(calls,0);
  text = 'Here is the signed plan.\n> Which file?';
  assert.deepEqual(await adapter.assessMessage({item:outlook,rows}),[delivered]);
  assert.equal(calls,2);
});

test('WhatsApp reads only published burst IDs, in order, and checks chat membership', async () => {
  const chats = { data: { messages: Object.fromEntries(['a','b','c'].map(id => [id, { id, chat: 'group', from: 'Sam', text: id }])) } };
  assert.equal(exactMessage(chats, 'wrong', 'a'), null);
  const adapter = createEvidence({ fetcher: async url => {
    if (url.pathname.startsWith('/api/discovery')) return reply({ url: 'http://hermes.local' });
    assert.equal(url.pathname, '/api/mail/evidence');
    return reply(await readEvidence(url.searchParams, { whatsapp: ({ conversationId, messageId }) => exactMessage(chats, conversationId, messageId) }));
  }, model: (_, data) => {
    assert.deepEqual(data.messages.map(m => m.text), ['a','b']);
    return [delivered];
  } });
  await adapter.assessMessage({ item: { source: 'whatsapp', conversationId: 'group', messageIds: ['a','b'] }, rows });
});

test('unavailable originals, unavailable context and invalid decisions reject', async () => {
  for (const options of [
    { source: async () => [] },
    { source, model: () => [ambiguous], context: () => { throw Error('unavailable'); } },
    { source, model: () => [{ ...delivered, rowId: 'absent' }] },
    { source, model: () => [] },
    { source, model: () => [{ ...ambiguous, question: '' }] },
  ]) await assert.rejects(createEvidence(options).assessMessage({ item, rows }));
});

test('Outlook reads are scoped to the primary or delegated mailbox, including opaque IDs', async () => {
  for (const mailbox of ['me', 'team@example.org']) {
    const identity = { mailbox, conversationId: 'convo/+=', messageId: 'id/+=&' };
    const item = { source: 'mail', provider: 'outlook', mailbox, conversationId: identity.conversationId, messageIds: [identity.messageId] };
    const adapter = createEvidence({ fetcher: async url => {
      if (url.pathname.startsWith('/api/discovery')) return reply({ url: 'http://hermes.local' });
      assert.equal(url.pathname, '/api/mail/evidence');
      return reply(await readEvidence(url.searchParams, { outlook: args => {
        assert.deepEqual(args, identity);
        return { ...identity, text: 'It arrived.' };
      } }));
    }, model: () => [delivered] });
    assert.deepEqual(await adapter.assessMessage({ item, rows }), [delivered]);
    const query = new URLSearchParams({ provider: 'outlook', ...identity });
    await assert.rejects(readEvidence(query, { outlook: () => ({ ...identity, mailbox: 'other' }) }), /matching message/);
  }
});

test('login codes never enter the assessment, including in an ordinary burst', async () => {
  const adapter = createEvidence({ model: () => assert.fail(), source: async () => [{ text: 'Your verification code is 123456' }] });
  assert.deepEqual(await adapter.assessMessage({ item: { category: 'code' }, rows }), []);
  assert.deepEqual(await adapter.assessMessage({ item, rows }), []);
});

test('HTTP failures, missing message IDs and wrong conversations stop before the model', async () => {
  for (const response of [reply({}, 401), reply({}, 404), reply({}, 503),
    reply({ messageId: 'other', conversationId: 'thread', text: 'Wrong' }),
    reply({ messageId: 'a', conversationId: 'other', text: 'Wrong' })]) {
    let calls = 0;
    const adapter = createEvidence({
      fetcher: async url => url.pathname.startsWith('/api/discovery') ? reply({ url: 'http://hermes.local' }) : response,
      model: () => { calls++; return [delivered]; },
    });
    await assert.rejects(adapter.assessMessage({ item, rows }));
    assert.equal(calls, 0);
  }
});

test('a roster snippet resolves an ambiguity when the person has no dedicated note', async () => {
  const adapter = createEvidence({ source, fetcher: async url => {
    if (url.pathname.startsWith('/api/discovery')) return reply({ url: 'http://mnemo.local' });
    if (url.pathname === '/api/note') return reply({}, 404);
    assert.equal(url.pathname, '/api/search');
    assert.equal(url.searchParams.get('q'), 'Sam');
    return reply({ results: [{ path: 'Core/People/Roster.md', snippet: { text: 'Only a draft was requested.' } }] });
  }, model: (_, data) => data.notes?.[0]?.text ? [delivered] : [ambiguous] });
  assert.deepEqual(await adapter.assessMessage({ item, rows }), [delivered]);
});

test('edited guidance preserves the structured contract and row decoding on both providers',async()=>{
  const {reviewJSON}=await import('../../model-provider.mjs');
  for(const provider of ['claude','codex']){
    const model=(text,data,format)=>reviewJSON(text,data,format,{provider,run:async(prompt,opts)=>{
      assert.match(opts.instructions,/Check signatures/);
      assert.deepEqual(opts.schema.required,['w1']);
      assert.equal(JSON.parse(prompt).rows[0].id,'w1');
      return '{"w1":"unrelated"}';
    }});
    const result=await createEvidence({model,source:async()=>[{text:'hi'}]}).assessMessage({
      item:{source:'mail'},rows:[{id:'owner-id'}],guide:'Check signatures'
    });
    assert.equal(result[0].rowId,'owner-id');
  }
});
