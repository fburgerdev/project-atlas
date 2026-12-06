// The AI part of sorting: for a mail a person probably wrote (or one the rules found
// nothing for), Claude Haiku says which project it belongs to, whether it is important,
// whether it needs a reply, and gives a one-line summary. Without an LLM connection from
// Atlas, Hermes runs on the rules alone.

import Anthropic from '@anthropic-ai/sdk';
import { connection } from './atlas-connect.mjs';

export const MODEL = 'claude-haiku-5-5';

const SCHEMA = {
  type: 'object',
  properties: {
    category: { type: 'string', enum: ['project', 'personal', 'reply', 'invoice', 'uni', 'newsletter', 'other'] },
    project: { type: 'string', description: 'Exactly one name from the list of projects and areas, or an empty string' },
    important: { type: 'boolean' },
    replyNeeded: { type: 'boolean' },
    summary: { type: 'string', description: 'One short line, at most 110 characters, in English' },
    deadline: { type: 'string', description: 'A date or deadline the mail names, DD-MM-YYYY, or an empty string' },
  },
  required: ['category', 'project', 'important', 'replyNeeded', 'summary', 'deadline'],
  additionalProperties: false,
};

const SYSTEM = `You sort Florian Burger's incoming mail. He is a student in Cologne who runs campaigns for plant-based food (Plant Based Universities, PBU), effective altruism and personal projects. For one mail, decide:
- category: "project" if it is about one of his projects or areas, "reply" if it answers a mail he sent, "personal" for friends, family and his own affairs, "invoice" for bills and receipts, "uni" for university administration, "newsletter" for mass mailings, "other" otherwise.
- project: the one project or area from the list it belongs to, written exactly as in the list, or "" if none fits. A known sender's file is a strong hint.
- important: true only if he would want to see it today (a person writing to him, a decision, a date, money he owes). Newsletters and notifications are not important.
- replyNeeded: true if the sender expects an answer or action from him.
- summary: what the mail says or wants, one short line.
- deadline: a date the mail sets for him, if any.`;

let client = null;
let clientKey = '';

export const aiAvailable = () => Boolean(getClient());

function getClient() {
  const c = connection('claude') || connection('llm');
  const key = (c && c.type === 'key' && c.key) || process.env.ANTHROPIC_API_KEY || '';
  if (!key) return null;
  if (!client || key !== clientKey) { client = new Anthropic({ apiKey: key }); clientKey = key; }
  return client;
}

export async function aiSort({ from, subject, text, rules, knownAs, projects, areas }, { create } = {}) {
  const c = create ? { messages: { create } } : getClient();
  if (!c) return null;
  const list = [...projects, ...areas];
  const user = [
    `Projects and areas: ${list.join('; ') || '(none known)'}`,
    `Sender: ${from}${knownAs.length ? ` (appears in his notes: ${knownAs.join(', ')})` : ''}`,
    `Rules' guess: ${rules.category}`,
    `Subject: ${subject}`,
    '',
    String(text || '').slice(0, 6000),
  ].join('\n');
  const res = await c.messages.create({
    model: MODEL,
    max_tokens: 1024,
    system: SYSTEM,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: user }],
  });
  if (res.stop_reason === 'refusal') return null;
  const block = (res.content || []).find((b) => b.type === 'text');
  if (!block) return null;
  let out;
  try { out = JSON.parse(block.text); } catch { return null; }
  if (!list.includes(out.project)) out.project = '';
  out.summary = String(out.summary || '').slice(0, 160);
  return out;
}
