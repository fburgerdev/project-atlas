// Deezer's public API: no key, no account. It is where candidates come from: artists,
// related artists, top tracks, and each song's ISRC (getTrack), which finds the very same
// recording on Spotify. Spotify itself no longer offers recommendations to new apps.
const BASE = 'https://api.deezer.com';

// Deezer allows 50 requests per 5 seconds; stay well under it.
let chain = Promise.resolve();
const GAP_MS = 120;

async function call(pathAndQuery, fetchImpl = fetch) {
  const run = chain.then(async () => {
    const res = await fetchImpl(BASE + pathAndQuery, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`Deezer ${res.status} on ${pathAndQuery}`);
    const body = await res.json();
    if (body && body.error) throw new Error(`Deezer error on ${pathAndQuery}: ${body.error.message || body.error.type}`);
    return body;
  });
  chain = run.then(() => new Promise(r => setTimeout(r, GAP_MS)), () => new Promise(r => setTimeout(r, GAP_MS)));
  return run;
}

const artistOf = a => ({ id: a.id, name: a.name, picture: a.picture_medium || a.picture || null });

export function trackOf(t) {
  return {
    id: t.id,
    title: t.title_short || t.title,
    artistId: t.artist?.id,
    artistName: t.artist?.name,
    album: t.album?.title || null,
    cover: t.album?.cover_big || t.album?.cover_medium || null,
    rank: t.rank || 0,
    preview: t.preview || null,
    isrc: t.isrc || null,
    readable: t.readable !== false,
  };
}

export const deezer = {
  async findArtist(name) {
    const body = await call(`/search/artist?q=${encodeURIComponent(name)}&limit=5`);
    const list = body.data || [];
    if (!list.length) return null;
    const exact = list.find(a => a.name.toLowerCase() === name.trim().toLowerCase());
    return artistOf(exact || list[0]);
  },
  async related(artistId) {
    const body = await call(`/artist/${artistId}/related?limit=20`);
    return (body.data || []).map(artistOf);
  },
  async topTracks(artistId, limit = 15) {
    const body = await call(`/artist/${artistId}/top?limit=${limit}`);
    return (body.data || []).map(trackOf);
  },
  async chart() {
    const body = await call('/chart/0/tracks?limit=50');
    return (body.data || []).map(trackOf);
  },
  async getTrack(id) {
    return trackOf(await call(`/track/${id}`));
  },
};
