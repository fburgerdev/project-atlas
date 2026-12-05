# app-music-ai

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
- A small page (`public/index.html`) holds the Spotify login, today's list, a mood line
  for Claude, more artists, and a button to make a new playlist right away.

## On the Pi

```
git clone https://github.com/fburgerdev/app-music-ai ~/app-music-ai && sh ~/app-music-ai/deploy/install.sh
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

## Tests

`npm test` runs a fake Deezer and a fake Spotify through whole mornings.
