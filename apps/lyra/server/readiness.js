import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkLyraCredentials, captureLyra, restoreLyraCredentials } from './handover.js';

export async function lyraReadiness(data, { role = 'target', env = process.env } = {}) {
  if (!data || !path.isAbsolute(data)) throw new Error('Lyra requires absolute MUSIC_DATA');
  await import('@anthropic-ai/sdk');
  if (role === 'source' && !Object.keys(captureLyra(data)).length) throw new Error('Source MUSIC_DATA has no Lyra database');
  checkLyraCredentials(data);
  return { ready: true };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'restore') restoreLyraCredentials(process.env.MUSIC_DATA, process.env.LYRA_PRIVATE_BACKUP);
    else await lyraReadiness(process.env.MUSIC_DATA, { role: process.argv[2] || 'target' });
    console.log(process.argv[2] === 'restore' ? 'Spotify login restored' : 'Lyra ready');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
