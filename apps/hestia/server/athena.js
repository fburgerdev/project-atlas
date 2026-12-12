import { reconcile } from './clarifications.js';

export async function baseUrl(config) {
  if (config.athena?.url || process.env.ATHENA_URL) return config.athena?.url || process.env.ATHENA_URL;
  const atlas = process.env.ATLAS_URL || config.atlas?.url || config.vault?.atlasUrl || 'http://127.0.0.1:4700';
  if (atlas === 'off') return 'http://127.0.0.1:4760';
  let lookup;
  try { lookup = await fetch(new URL('/api/discovery/athena', atlas), { redirect: 'error', signal: AbortSignal.timeout(3000) }); }
  catch (error) {
    if (process.env.ATLAS_URL || config.atlas?.url || config.vault?.atlasUrl) throw error;
    return 'http://127.0.0.1:4760';
  }
  if (!lookup.ok) throw new Error('Atlas cannot resolve the Athena owner (' + lookup.status + ')');
  return (await lookup.json()).url;
}

// Athena commits its own resolutions. Hestia only presents outstanding questions.
let issued = 0, applied = 0;
export async function refreshQuestions(config) {
  const sequence = ++issued;
  const url = new URL('api/waiting/work', (await baseUrl(config)).replace(/\/?$/, '/'));
  const result = await fetch(url, { headers: { 'X-Atlas-Client': 'hestia' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!result.ok) throw new Error('Athena waiting work returned ' + result.status);
  const { requests } = await result.json();
  if (!Array.isArray(requests)) throw new Error('Invalid Athena waiting work');
  // A slow poll started before a write must not withdraw its new card.
  if (sequence < applied) return;
  reconcile('athena', requests);
  applied = sequence;
}
