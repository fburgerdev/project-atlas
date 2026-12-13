// The morning run (06:00, from a systemd timer): read the feedback on the last playlists,
// refresh what is in your library, let Claude add artists every few days, pick 30 new
// songs and replace the Discovery playlist with them.
import { getKv, setKv, logRun } from './db.js';
import { syncLibrary, pollPlays, evaluate } from './learn.js';
import { grow, pick, markDelivered, PLAYLIST_SIZE } from './picker.js';
import * as claude from './claude.js';
import * as spotify from './spotify.js';

export const PLAYLIST_NAME = 'Discovery';

export const localDate = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });

// Binds the Spotify module to the database, so the rest of the code (and the tests) see
// one small object.
export function spotifyFor(db) {
  return {
    savedTracks: () => spotify.savedTracks(db),
    ownPlaylists: () => spotify.ownPlaylists(db),
    playlistTracks: id => spotify.playlistTracks(db, id),
    recentlyPlayed: () => spotify.recentlyPlayed(db),
    findTrack: q => spotify.findTrack(db, q),
    discoveryPlaylist: () => spotify.discoveryPlaylist(db, PLAYLIST_NAME),
    replacePlaylist: (id, uris, desc) => spotify.replacePlaylist(db, id, uris, desc),
    save: uris => spotify.saveToLibrary(db, uris),
    unsave: uris => spotify.removeFromLibrary(db, uris),
  };
}

let running = null;
export function runDaily(db, opts) {
  running ||= doRun(db, opts).finally(() => { running = null; });
  return running;
}
export const isRunning = () => Boolean(running);

async function doRun(db, { deezer, sp, claudeClient, log = () => {}, today = localDate(), force = false, useClaude = true }) {
  // Paused: the 06:00 run and the first-connection run do nothing; "make a new one now" still works.
  if (!force && getKv(db, 'paused')) return { skipped: 'paused' };
  if (!force && getKv(db, 'last_playlist_on') === today) return { skipped: `already made today (${today})` };
  if (!db.prepare('SELECT 1 FROM artists LIMIT 1').get()) throw new Error('No artists yet: add some first');
  const t0 = Date.now();
  const summary = { today };

  const playlistId = await sp.discoveryPlaylist();
  summary.newPlays = await pollPlays(db, sp).catch(e => { log(`plays: ${e.message}`); return 0; });
  summary.library = await syncLibrary(db, sp, playlistId);
  const current = await sp.playlistTracks(playlistId);
  summary.feedback = evaluate(db, { today, currentIds: current.map(t => t.id) });
  log(`feedback ${JSON.stringify(summary.feedback)}, library ${JSON.stringify(summary.library)}`);

  if (useClaude && claude.due(db) && (claudeClient || claude.enabled())) {
    try { summary.claude = (await claude.suggest(db, deezer, { client: claudeClient, log })).added; }
    catch (e) { log(`claude: ${e.message}`); summary.claudeError = e.message; }
  }

  await grow(db, deezer, log);
  const picked = await pick(db, { deezer, sp, today, log });
  if (picked.length < 10) throw new Error(`Only found ${picked.length} songs; the playlist was left as it was`);

  const desc = `New every morning at 6 · ${today} · ${picked.length} songs you might like and don't know yet. Save what you like, delete what you don't.`;
  await sp.replacePlaylist(playlistId, picked.map(p => p.uri), desc);
  markDelivered(db, picked, today);
  setKv(db, 'last_playlist_on', today);
  setKv(db, 'last_playlist', picked.map(({ title, artist, familiar, source, reason, spotifyId }) => ({ title, artist, familiar, source, reason, spotifyId })));

  summary.songs = picked.length;
  summary.seconds = Math.round((Date.now() - t0) / 1000);
  logRun(db, 'daily', summary);
  log(`playlist ${today}: ${picked.length} songs in ${summary.seconds}s`);
  return summary;
}

export { PLAYLIST_SIZE };
