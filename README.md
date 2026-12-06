# app-atlas

Atlas is the workspace: one place for every **device**, every **connection** (an LLM provider, Google, Spotify, Tailscale, GitHub), every **app** and where it runs, and every ground-truth place in a **registry**.

## What is live and what is recorded

| | Source |
| --- | --- |
| Devices | live from `tailscale status --json`: every machine in the tailnet, online or not |
| Repos | live from `gh repo list` for `fburgerdev` and `TheOater` (refreshed every 10 min) |
| GitHub, Tailscale connections | checked live (`gh auth status`, Tailscale running) |
| Whether an app answers | each install's URL is probed (up / down) every 20 s while Atlas is open |
| The look | `tokens.css` fetched from `fburgerdev/lib-ui` at every start, so a change in lib-ui reaches Atlas on its next start; `public/tokens.css` is the fallback |
| Apps, installs, other connections, places, notes | recorded by you in Atlas, in `%LOCALAPPDATA%\atlas\registry.json` (first filled from `seed/registry.json`; the previous version is kept as `registry.prev.json`) |

"Install on device" records where an app runs and its address; it does not deploy anything yet.

## Install on Windows

```
git clone https://github.com/fburgerdev/app-atlas %USERPROFILE%\app-atlas
powershell -ExecutionPolicy Bypass -File %USERPROFILE%\app-atlas\deploy\windows\install.ps1
```

This starts Atlas at login without a window (it pulls the newest version first), adds "Atlas" to the Start menu and the desktop, opening `http://127.0.0.1:4700/` in its own Edge window, and starts it now. `deploy\windows\uninstall.ps1` takes it out again; the log is `%LOCALAPPDATA%\atlas\atlas.log`.

## Run by hand

```
npm start
```

Port and data folder can be set with `ATLAS_PORT` and `ATLAS_DATA`. No dependencies; Node 20 or newer, `gh` and `tailscale` on the PATH.

## Files

| File | What it is |
| --- | --- |
| `server.mjs` | the server: static files, `/api/state` (registry + live state), `PUT /api/registry`, `/tokens.css` |
| `public/model.js` | pure logic shared by the UI and the tests: capabilities, connection state, install state |
| `public/app.js` | the four views and the dialogs |
| `public/app.css` | Atlas's layout and its meaning layer on top of the palette |
| `public/icon.svg`, `public/icon.ico` | the Atlas icon: a ring of six Moon stars on a leaning axis, two Sea poles, one Amber star at the centre |
| `seed/registry.json` | the first registry |
| `deploy/windows/` | `run.cmd` (start loop), `install.ps1`, `uninstall.ps1` |
| `test/` | `npm test` |

## The model

- Apps declare **capabilities, not providers**: Dot requires `llm` and `git`, optionally `google`; Echo requires `music`. A capability is met when any connection that provides it is up, so Claude or ChatGPT both meet `llm`.
- An app is **installed onto devices**. An app whose required capability has no working connection is shown as blocked.
- Colours (meaning layer in `app.css`): amber for the one thing that matters most on a screen, sea for met and up, lilac for optional, soft red only for danger (blocked, down), moon for headings.
