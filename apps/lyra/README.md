# app-music-ai (Lyra)

Every morning at 6 Lyra replaces the songs in a private Spotify playlist,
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
- **Hörspiele** (`server/hoerspiele.js`, `public/listen.js`): Sherlock Holmes, Die Originale
  and Die neuen Fälle, as a library on the Pi (found by album search, weekly; one entry per
  case). Playback uses the same local controls and Hub worker as music.
  The Web Playback SDK can also play audio in the browser. Where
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

## Local-first playback

Music, Hörspiele and the player sheet share the [player](public/player.js). The phone opens cached lists and tracks from IndexedDB and keeps a small list index in local storage. After the initial sync, navigation and track selection work while the library refreshes. The cache holds metadata. Streaming still requires Spotify.

- **Saved here** means the phone has stored a change in its [outbox](public/sync.js). The page sends unsent changes on reconnect, on reopening and when the page becomes hidden. A phone that sleeps before delivery may need to reopen Lyra.
- **Hub accepted** means the [HTTP handler](server/index.js) has committed the changes and their receipt together in SQLite. The user can close Lyra while the [worker](server/sync.js) applies playback on the Hub. Browser audio still needs a running browser.
- **Applied** means Spotify has reported the requested playback state, a library write succeeded, or the Hub stored a queue edit. The Hub hands queued tracks to Spotify near the end of the current track. A failed operation shows a retry button.

POST /api/player/sync accepts numbered edits, including the unsent prefix, and GET /api/player/sync returns progress. Repeated deliveries are safe. The worker merges the latest track, output, playback, volume, seek and shuffle values and guards against stale responses. It verifies the advertised host and the unique Connect receiver before preparing the speaker. It observes Spotify rate limits, retries transient failures with backoff and resumes after restart. A relative skip with an uncertain result is checked before any further skip. Playback work expires after ten minutes to avoid starting music unexpectedly much later. A rejected request or repeated errors can require a new selection or retry.

Run `npm test` from apps/lyra. The [sync tests](test/sync.test.mjs) use a fake Spotify account and scheduler. On a device, select several songs, switch to Hub and move the volume. Lock the phone once Hub accepted appears. Verify the last song and volume on Spotify Connect, then reopen Lyra to check the controls.

### Android phone playback

On Android phones, selecting This device or starting local playback prefers the native Spotify app via Spotify Connect. Open Spotify once on the same account to make the phone discoverable. Lyra cannot verify which Connect phone runs this browser. It remembers the sole eligible smartphone in browser storage, or you can choose one under Settings → Player. Use Refresh phones and select the phone again if Spotify changes its device ID. Forget phone restores automatic selection.

When the saved phone is offline, the first choice is ambiguous, or Spotify rejects the device, Lyra uses its browser player. The output button shows Spotify app or Browser during local playback. A new play or switch back from the hub checks availability again. Lyra leaves the native app in charge of lock-screen audio. Desktop playback and explicit host selection retain their existing behavior.

### Set up the Debian Hub

1. On the Hub, check `cat /etc/os-release` and `dpkg --print-architecture`. For Debian 13 stable, download the matching .deb from the [Raspotify releases](https://github.com/dtcooper/raspotify/releases). Install it with `sudo apt install ./raspotify-latest_amd64.deb alsa-utils` (substitute the actual filename). Check `command -v librespot aplay speaker-test`.
2. Connect a USB audio output. Run `aplay -l` for its card ID and device number and `aplay -L` for its PCM name. For a card called USB and device 0, test with `sudo -u raspotify speaker-test -D plughw:CARD=USB,DEV=0 -c 2 -t wav -l 1`. Proceed once both channels are audible.
3. In `/etc/raspotify/conf`, set `LIBRESPOT_NAME="Hub"`, `LIBRESPOT_BACKEND="alsa"` and `LIBRESPOT_DEVICE="plughw:CARD=USB,DEV=0"`, substituting the tested output. Run `sudo systemctl restart raspotify`, then `systemctl is-active raspotify`. If it fails, inspect `journalctl -u raspotify -n 40`. See the [upstream configuration](https://github.com/dtcooper/raspotify/blob/master/raspotify/etc/raspotify/conf).
4. In the Lyra service user's `~/.config/app-music-ai/playback.env`, set `MUSIC_ALSA_CARD` and `MUSIC_ALSA_DEVICE` to the card ID and playback device number used by the receiver. For an onboard AUX output reported as `PCH` device 0, use `MUSIC_ALSA_CARD=PCH` and `MUSIC_ALSA_DEVICE=0`. Set `MUSIC_CONNECT_RECEIVER` to the exact Spotify Connect name when it differs from the display label. Lyra checks the selected PCM before transfer. On a Bluetooth installation set `MUSIC_BT_SPEAKER` to the paired speaker's MAC and leave the ALSA settings unset. Service environment variables take precedence over the file.
5. Restart Lyra through its existing runner. Check that `/api/status` reports the expected host and receiver. Using the same Premium account on the LAN, verify Hub appears exactly once in Spotify Connect and plays a track audibly. Verify Lyra transfers a paused Hörspiel to Hub and back to This device at the same position. Unplug the USB output and repeat a host selection to check the error. A powered-down analogue amplifier behind a connected sound card requires a listening check.

Receiver installation and listening checks are operator actions. The receiver uses its own device-local discovery/login and service cache. Keep credentials and the playback environment outside the repository and the transferred data checkout. If the receiver is visible but Spotify refuses to stream, check its service log and the [upstream Audio Key Error notice](https://github.com/dtcooper/raspotify#regarding-audio-key-error-and-similar-messages).

## Standalone deployment on the Pi

```
git clone https://github.com/fburgerdev/project-atlas ~/project-atlas && sh ~/project-atlas/apps/lyra/deploy/install.sh
```

Runs as the user service `app-music-ai` on 127.0.0.1:4800, published on the tailnet as
`https://pi.<tailnet>.ts.net:9443` (Spotify only accepts https redirect addresses).
Timers: `app-music-ai-daily` (06:00, catches up after downtime), `app-music-ai-plays`
(hourly), `app-music-ai-update` (checks main every 10 minutes, rolls back if the new
version does not start). Data in `~/.local/share/app-music-ai/music.db`; Claude's key
in `~/.config/app-music-ai/anthropic.key`.

Spotify: a Development Mode app (developer.spotify.com/dashboard) with the redirect URI
`https://pi.<tailnet>.ts.net:9443/api/spotify/callback` and the Web API ticked; its
Client ID goes into the page. The app's owner needs Spotify Premium.

## Atlas peer handover

Both peers use `apps/lyra` inside their own Atlas data checkout as `MUSIC_DATA`. Atlas starts the owner with supervised IPC. On Linux, preparation checks the user service manager, retires the known legacy Lyra timers and services, and verifies they are inactive. Their unit files can remain installed. Keep a private backup of the existing data and Spotify login.

On each peer install the locked dependencies with `npm ci --omit=dev` in this folder. With `MUSIC_DATA` set to the absolute runtime path, run `node server/readiness.js source` on the owner and `node server/readiness.js target` on the receiver. These offline checks verify the dependency, local credential file and source storage. To restore an existing Spotify login, point `LYRA_PRIVATE_BACKUP` at a private, same-account backup directory containing `spotify.local.json` and run `node server/readiness.js restore`. Use a user-only directory and file on Windows and mode 0600 for the file on Linux. A missing login blocks handover. The Claude connection, when used, is supplied separately on each device.

Atlas calls `migrateLyra(source, destination)` with a legacy directory or an array of candidate directories and the checkout's Lyra folder. Migration compares existing databases, falls back to a legacy `music.db.snapshot` and reports both conflicting paths when necessary. `captureLyra(dir)` reads committed rows in one SQLite transaction and returns a standalone SQLite `music.db` encoded in base64. `restoreLyra(dir, files)` restores the verified rows transactionally while retaining the receiver's private login. Legacy credential rows, deleted pages and journal files stay outside the snapshot. A drain waits for admitted HTTP and background work, closes SQLite and acknowledges over IPC. The daily date and successful hourly poll survive transfer.

## Tests

`npm test` runs a fake Deezer and a fake Spotify through whole mornings.
