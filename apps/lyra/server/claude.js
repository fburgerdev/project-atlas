// Every few days the selected model reads what you kept and skipped from Discovery, plus who you
// listen to, and names artists the related-artist data would not reach. They join the
// candidates with a good prior. One run costs a few cents; each is logged in `runs`.
import { selectedProvider, runModel } from '../../model-provider.mjs';
import fs from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { getKv, setKv, logRun } from './db.js';
import { addArtist } from './picker.js';
import { artistStats } from './learn.js';
import { connection } from './atlas-connect.mjs';

export const EVERY_DAYS = 3;
const MODEL = 'claude-opus-5-5';

export function apiKey(env = process.env) {
  if (env.ANTHROPIC_API_KEY) return env.ANTHROPIC_API_KEY;
  const file = env.MUSIC_ANTHROPIC_KEY_FILE;
  if (file && fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  // Where Atlas runs Lyra, the key comes from the connection Atlas handed to this device.
  const c = connection('claude') || connection('llm');
  return c && c.type === 'key' && c.key ? c.key : null;
}

export const provider = () => selectedProvider() || (apiKey() ? 'anthropic' : '');
export const enabled = () => Boolean(selectedProvider() || apiKey());
export const EVERY_SWIPES = 40;

// Every 3 days, or sooner after 40 swipes, so swiping a lot steers it faster.
export function due(db, now = Date.now()) {
  const last = getKv(db, 'claude_last_run', 0);
  return now - last >= EVERY_DAYS * 864e5 - 3600e3 || getKv(db, 'swipes_since_claude', 0) >= EVERY_SWIPES;
}

const SCHEMA = {
  type: 'object',
  properties: {
    artists: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, reason: { type: 'string' } },
        required: ['name', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['artists'],
  additionalProperties: false,
};

export function buildPrompt(db) {
  const songs = o => db.prepare(`SELECT artist_name, title FROM tracks WHERE state IN ('delivered', 'swiped') AND outcome = ?
    ORDER BY delivered_on DESC LIMIT 60`).all(o).map(r => `${r.artist_name} – ${r.title}`);
  const library = db.prepare('SELECT name, songs FROM library_artists ORDER BY songs DESC LIMIT 40').all().map(r => `${r.name} (${r.songs})`);
  const seeds = db.prepare("SELECT name FROM artists WHERE source = 'seed'").all().map(r => r.name);
  const known = artistStats(db).map(a => a.name);
  const mood = getKv(db, 'mood');
  return `Every morning a playlist of 30 songs I might like and don't know yet is made for me. Suggest 10 artists to add to its candidates.

Artists I named as my taste: ${seeds.join(', ') || '(none)'}
Artists most present in my Spotify library (number of songs): ${library.join(', ') || '(not read yet)'}
${mood ? `\nWhat I'm in the mood for lately: ${mood}\n` : ''}
From earlier playlists and swipes, songs I saved:
${songs('like').join('\n') || '(none yet)'}

Songs I played but did not save:
${songs('played').join('\n') || '(none yet)'}

Songs I deleted from the playlist:
${songs('removed').join('\n') || '(none yet)'}

Songs I swiped away after hearing the preview:
${songs('skip').join('\n') || '(none yet)'}

Already among the candidates, do not suggest: ${known.join(', ')}

Read the pattern in what I keep and what I drop (sound, mood, language, scene), not just genre labels. About 7 close to what I love, 3 that stretch it in a direction my saves hint at. Only artists that exist on Spotify and Deezer. For each, a reason in English of at most 12 words.`;
}

export async function suggest(db, deezer, { client, log = () => {} } = {}) {
  const provider = client ? '' : selectedProvider();
  const key = (provider || client) ? null : apiKey();
  if (!provider && !client && !key) return { skipped: 'no API key' };
  if (!provider) client ||= new Anthropic({ apiKey: key });

  const res = provider ? { content:[{ type:'text', text:await runModel(buildPrompt(db), {
    provider, instructions:'Suggest artists. Return only JSON matching ' + JSON.stringify(SCHEMA)
  }) }] } : await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: buildPrompt(db) }],
  });
  if (res.stop_reason === 'refusal') throw new Error('Claude declined the request');
  const parsed = JSON.parse(res.content.filter(b => b.type === 'text').map(b => b.text).join(''));

  if (!Array.isArray(parsed.artists) || parsed.artists.some(a => typeof a?.name !== 'string' || typeof a.reason !== 'string'))
    throw new Error('Invalid artist suggestions');
  setKv(db, 'claude_last_run', Date.now());
  setKv(db, 'swipes_since_claude', 0);
  const added = [];
  for (const s of parsed.artists || []) {
    const a = await deezer.findArtist(s.name).catch(() => null);
    if (a && addArtist(db, a, 'claude', 2.5, s.reason)) added.push(a.name);
  }
  const usage = res.usage ? { input: res.usage.input_tokens, output: res.usage.output_tokens } : null;
  logRun(db, 'claude', { added, usage, provider:provider || 'anthropic' });
  log(`claude added ${added.length}: ${added.join(', ')}`);
  return { added, usage };
}
