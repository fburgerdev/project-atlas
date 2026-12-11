# app-music-ai (Lyra)

Every morning at 6 the Raspberry Pi replaces the songs in a private Spotify playlist,
**Discovery**, with 30 songs you might like and don't know yet, and learns from what you
do with them.

## How it works

- **Candidates** come from artists: the ones you named, the ones most present in your
  library, their related artists (Deezer's public API, since Spotify no longer gives new
  apps recommendations), and every 3 days about 10 artists Claude suggests from your
  feedback (`server/claude.js`, Claude Opus 5.5 at low effort, a few cents per run).
- **Picking** (`server/picker.js`): artists are drawn by score, one song each. About a
  fifth of the songs come from artists you already listen to (never their three biggest
  hits), the rest from artists new to you. Each song is matched on Spotify by ISRC and
  checked against your Liked Songs and your own playlists before it goes in.
- **Feedback** (`server/learn.js`), read the next morning, and for 14 days after:
  saved (Liked Songs or one of your playlists) +2 · played, not saved −0.5 · deleted from
  Discovery −1.5 · not played 0 (the song may come back once, a week later).
  "Recently played" is polled hourly, since Spotify keeps only the last 50 plays.
- **Swiping** (`server/swipe.js`, the Swipe tab): one song at a time from the same
  candidates and scores. Right saves it to Liked Songs (`PUT /me/library`) and gives its
  artist +2, left gives −1; two lefts and no like and the artist is out. Each swipe moves
  the scores at once, and 40 swipes bring Claude's next run forward. Undo takes the last
  swipe back (and a right swipe's save out of Liked Songs). The 30-second Deezer preview is
  fetched through the Pi (`/api/preview/:id`), and the page starts it at its loudest
  10 seconds (RMS over the decoded audio), so you land on the chorus rather than the intro.
- **Hörspiele** (`server/hoerspiele.js`, `public/hoerspiele.js`): Sherlock Holmes, Die Originale
  and Die neuen Fälle, as a library on the Pi (found by album search, weekly; one entry per
  case). Played through Spotify without its app: the page sends play, pause, skip, ±15 s,
  seek, volume and the choice of speaker straight to Spotify's player API (token from the
  Pi), and can be a speaker itself ("Music AI", Web Playback SDK; not on iPhones). Where
  you are in each case is saved: by the page, and by the Pi every 30 s while it plays.
- **Library cache** (`server/library.js`): Liked Songs, Discovery and your own playlists with
  their tracks, plus every Sherlock case's parts, stored on the Pi and on the phone. The page
  shows them at once and starts playing as soon as Spotify answers; a background refresh
  (start, every 30 min, after a swipe or the morning run) re-reads only lists whose Spotify
  snapshot changed. `GET /api/lib?v=` returns the whole library or `{ same: true }`.
- **Queue** (`server/queue.js`): Lyra keeps its own Up next on the Pi and hands Spotify one
  song at a time, about 20 s before the current one ends, so play-next really comes first
  (Spotify's API can only append). On a song in a list: swipe right adds it to the queue,
  swipe left plays it next.
- **Tabs**: Music (your lists; the pencil hides and orders them, kept in `/api/prefs`),
  Hoerspiele (Sherlock Holmes and your podcasts), Swipe, Settings (also the shuffle-button
  switch). The player shows a moving wave for music, a flat line and +-15 s for spoken word.
- **Listen** (now split into Music and Hoerspiele): Liked Songs (context `spotify:user:<id>:collection`, else the newest 50) and
  the Discovery playlist, each to play or shuffle, above the Hörspiele, all through the same
  player bar (with a shuffle toggle).
- The page (`public/index.html`) has four tabs: Swipe, Discovery (today's list, pause,
  make a new one now), Listen, Settings (Spotify login, mood line for Claude, more
  artists, last runs).

## On the Pi

```
git clone https://github.com/fburgerdev/project-atlas ~/project-atlas && sh ~/project-atlas/apps/lyra/deploy/install.sh
```

Runs as the user service `app-music-ai` on 127.0.0.1:4800, published on the tailnet as
`https://pi.<tailnet>.ts.net:9443` (Spotify only accepts https redirect addresses).
Timers: `app-music-ai-daily` (06:00, catches up after downtime), `app-music-ai-plays`
(hourly), `app-music-ai-update` (pulls main every 5 minutes, rolls back if the new
version does not start). Data in `~/.local/share/app-music-ai/music.db`; Claude's key
in `~/.config/app-music-ai/anthropic.key`.

Spotify: a Development Mode app (developer.spotify.com/dashboard) with the redirect URI
`https://pi.<tailnet>.ts.net:9443/api/spotify/callback` and the Web API ticked; its
Client ID goes into the page. The app's owner needs Spotify Premium.

## Atlas peer handover

Both peers use `apps/lyra` inside their own Atlas data checkout as `MUSIC_DATA`. Atlas starts the owner with supervised IPC. Before pairing, retire the independent Lyra systemd service, update job and both timers on each device. Stop and disable them, remove their unit files and reload the user service manager. Keep a private backup of the existing data and Spotify login.

On each peer install the locked dependencies with `npm ci --omit=dev` in this folder. With `MUSIC_DATA` set to the absolute runtime path, run `node server/readiness.js source` on the owner and `node server/readiness.js target` on the receiver. These offline checks verify the dependency, local credential file and source storage. To restore an existing Spotify login, point `LYRA_PRIVATE_BACKUP` at a private, same-account backup directory containing `spotify.local.json` and run `node server/readiness.js restore`. Use a user-only directory and file on Windows and mode 0600 for the file on Linux. A missing login blocks handover. The Claude connection, when used, is supplied separately on each device.

Atlas calls `migrateLyra(source, destination)` with a legacy directory or an array of candidate directories and the checkout's Lyra folder. Migration compares existing databases, falls back to a legacy `music.db.snapshot` and reports both conflicting paths when necessary. `captureLyra(dir)` reads committed rows in one SQLite transaction and returns a standalone SQLite `music.db` encoded in base64. `restoreLyra(dir, files)` restores the verified rows transactionally while retaining the receiver's private login. Legacy credential rows, deleted pages and journal files stay outside the snapshot. A drain waits for admitted HTTP and background work, closes SQLite and acknowledges over IPC. The daily date and successful hourly poll survive transfer.

## Tests

`npm test` runs a fake Deezer and a fake Spotify through whole mornings.
