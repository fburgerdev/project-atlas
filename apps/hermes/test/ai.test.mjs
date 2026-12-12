import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiSort, aiAsks, sortPrompt, MODEL } from '../lib/ai.mjs';

const waiting = [{ n: 1, section: 'KStW', person: '[[Jan Matthes]]', waitingOn: 'Reply to the 10-11 mail', chaseBy: '20-11-2026' }];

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
