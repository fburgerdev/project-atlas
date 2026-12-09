import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aiSort, aiAsks, sortPrompt, MODEL, instructions } from '../lib/ai.mjs';

const waiting = [{ n: 1, section: 'KStW', person: '[[Jan Matthes]]', waitingOn: 'Reply to the 10-11 mail', chaseBy: '20-11-2026' }];

test('the sort prompt carries the notes, the goals, Waiting For and what he last wrote', () => {
  const p = sortPrompt({ from: 'Jan <jan@uk-koeln.de>', subject: 'Re: Mensa', text: 'Gern!', notes: ['Jan Matthes: role: doctor'], wroteBefore: true, lastSent: 'Hätten Sie 20 Minuten?', projects: ['KStW Switch'], goals: { 'KStW Switch': 'the Mensen go plant-based' }, waiting, rules: { category: 'reply' } });
  for (const bit of ['KStW Switch: the Mensen go plant-based', '1. [KStW] [[Jan Matthes]]', 'Jan Matthes: role: doctor', 'He wrote in this conversation before: yes', 'Hätten Sie 20 Minuten?', "hint only): reply"]) assert.ok(p.includes(bit), bit);
});

test('the AI answer is checked: unknown project and rows are dropped', async () => {
  let req;
  const create = async (r) => { req = r; return { content: [{ type: 'text', text: JSON.stringify({ category: 'reply', project: 'Nope', important: true, replyNeeded: false, reason: 'answers his question', summary: 'Says yes', deadline: '', answers: [1, 7] }) }] }; };
  const out = await aiSort({ from: 'x', text: 'y', projects: ['KStW Switch'], waiting }, { create });
  assert.equal(req.system, instructions[0].text);
  assert.equal(req.model, MODEL);
  assert.equal(req.output_config.effort, 'medium');
  assert.equal(out.project, '');
  assert.deepEqual(out.answers, [1]);
  const asks = await aiAsks({ text: 'Kaffee?', sections: ['KStW'], waiting }, { create: async () => ({ content: [{ type: 'text', text: JSON.stringify({ asks: true, alreadyListed: 9, person: 'A | B', waitingOn: 'x', section: 'Elsewhere' }) }] }) });
  await aiAsks({ text: 'Private fixture' }, { create: async request => {
    assert.equal(request.system, instructions[1].text);
    assert.ok(!request.system.includes('Private fixture'));
    return { content: [] };
  } });
  assert.equal(asks.section, '');
  assert.equal(asks.alreadyListed, 0);
  assert.equal(asks.person, 'A / B', 'no table breaks');
});
