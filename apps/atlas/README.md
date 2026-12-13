# app-atlas

See the [Atlas vision](VISION.md) for the intended experience and the [interaction map](../../docs/architecture/interactions.md) for known gaps.

Atlas is the workspace: one place for every **device**, every **connection** (an LLM provider, Google, Spotify, Tailscale, GitHub), every **app** and where it runs, and every ground-truth place in a **registry**.

## App discovery and local service calls

Apps can GET `/api/discovery/hermes` on their local Atlas to receive `{ "name": "hermes", "url": "...", "cached": false }`. Use the app's folder name (for example `hestia` for the older registry ID `dot`). GET `/api/discovery` returns the full `apps` name-to-URL map and the same cache indicator. Unknown names return 404. Atlas uses the local runner or loopback relay for managed apps. An unavailable relay can leave the app out of discovery. A registered URL alone does not establish health.

On paired devices, the [relay](app-relay.mjs) authenticates the peer and verifies the active worker. A local service can send `X-Atlas-Client` to select a narrow contract. Hestia reads Athena’s GTD tree, waits and next actions, and posts instructions, wake or defer requests. Chronos reads trees and hierarchies. Both ends check the operation. The label grants no identity, browser calls stay marked as forwarded, and the worker never receives peer credentials. [Contract tests](test/app-service.test.mjs) cover these boundaries.

The headless discovery test runs a second, read-only Atlas discovery process on loopback with a temporary data directory. It fetches the directory at lookup time and persists successful responses. A coordinator outage returns the last saved response with `cached: true`, including after restarting the reader. A reader without a usable snapshot returns 503 during an outage. Only the test launches this extra instance.

## What is live and what is recorded

| | Source |
| --- | --- |
| Devices | live from `tailscale status --json`: every machine in the tailnet, online or not |
| Repos | live from `gh repo list` for `fburgerdev` and `TheOater` (refreshed every 10 min) |
| GitHub, Tailscale connections | checked live (`gh auth status`, Tailscale running) |
| Whether an app answers | each install's URL is probed (up / down) every 20 s while Atlas is open |
| The look | lib-ui (`packages/lib-ui` in project-atlas): its copy in `lib-ui/` is served at `/lib-ui/…`; once Atlas has started, `lib-ui/sync.mjs` checks GitHub once and a newer lib-ui is used from the next load |
| Apps, installs, other connections, places, notes, SSH targets | recorded by you in Atlas, kept in the repo **`fburgerdev/data-atlas`** (`registry.json`): Atlas clones it into its data folder, pulls at start and every 5 min, and commits and pushes every change, so any Atlas on any device starts from the same state. App data stays in each app's own data repo. |

If data-atlas can't be reached at the first start, Atlas works on a local `registry.json` and shows "local only" under the clock. `ATLAS_DATA_REPO` points it at another repo (`owner/name`, a URL or a path); `ATLAS_DATA_REPO=""` keeps it local.

## On the server: the data home, and the apps it runs

With a `config.json` in its data folder (`dataHome`, `repo`, `run`, `brain`), Atlas also does two more jobs:
- **The data home.** It is the only writer of `fburgerdev/data-project-atlas`: a folder per app, a checkpoint every 15 minutes that replaces the previous one, and one commit a day (`datahome.mjs`). Its own registry, contracts and credentials live in `apps/atlas/` there, and no longer in `data-atlas`, which is then only read once, to copy them over.
- **The runner.** It runs the apps named in `run` from the project-atlas clone and deploys what is merged into main (`runner.mjs`).
- **The brain.** `brain` (or `ATLAS_BRAIN`) says where the apps read it: `"mnemo"` is `apps/mnemo` in the data home, the brain's copy in data-project-atlas; a folder is that folder; without it, Hestia's old clone of `fburgerdev/brain`. It fills `{brain}` in the apps' `local.env` (Hermes, Chronos, Mnemo) and is where Connections → Credential takes a key from the brain's secrets. The apps only read it.

The **Data** view shows both: when the last save went out, which apps run and their state, Save now, and Restore one app. The full concept is in [`docs/data.md`](../../docs/data.md) at the repo root. An app takes part through a `local` section in its `atlas.json`:

```json
"local": { "start": ["node", "server.mjs"], "dataEnv": "CHRONOS_DATA",
           "env": { "CHRONOS_PROJECTS_INDEX": "{brain}/Core/Projects/Projects Index.md" },
           "timers": [{ "at": "06:00", "post": "/api/daily" }, { "everyMin": 60, "post": "/api/plays" }] }
```

A desktop app (Odysseus) has `"local": { "install": [...], "installed": "%LOCALAPPDATA%\\...\\App.exe" }` instead: Install runs a full `npm ci` first when its dev dependencies (the packager) are missing, then the install command; at start Atlas records the app as installed here when the `installed` path exists, and shows it up while that program is there. After every deploy check (5 minutes) Atlas compares the app's folder in the clone with the version it was last built from (`desktop.json` in its data folder) and builds and installs it again when it changed: at once if the program is closed, else the first time it finds it closed ("update once closed" on its card).

## Repo leases: who works in which repo

Atlas keeps the editing rights for every repo the apps on this machine work in (Florian, 07-12-2026: Atlas manages the repos, all of them, not only project-atlas, data-project-atlas and brain). Step 4 of [`docs/data.md`](../../docs/data.md); this first part moves the **leases** only. Worktrees and the merge queue are still Hestia's (`apps/hestia/server/repos.js`) and move later.

- **A lease**: `{ id, repo, holder: { app, id, label }, kind: shared | exclusive, path, since, lastSeen }`. Many shared leases on a repo at once; an exclusive one only when nobody else holds it, and while one waits, no new shared one is granted (first come, first served). The vault, `fburgerdev/brain`, takes one lease at a time: every lease on it acts exclusive.
- **Heartbeat**: a holder renews every 30 s; a lease, held or waiting, not renewed for 2 minutes expires, so a crashed holder never blocks a repo. The same holder asking again for the same repo gets its own lease back.
- **Kept** in `leases.json` in Atlas's data folder (never in the data repo), so a restart of Atlas loses nothing.
- **API**, on 127.0.0.1 only: `POST /api/leases` (`{ repo, holder, kind, path }` → `{ id, granted }` or `{ id, queued, position }`), `POST /api/leases/:id/renew` (a queued lease is polled this way; 404 = gone, ask again), `DELETE /api/leases/:id`, `GET /api/leases` (every repo with its holders and who waits).
- **Hestia** asks whenever its own lock hands a repo to a thread or the brain update (`apps/hestia/server/atlaslease.js`); a queued lease makes the thread wait as before. When Atlas does not answer within 2 s, Hestia goes on with its own lock alone.
- The **Repos** view shows it: each repo, who holds it, shared or alone, since when, and who waits.

## Connections: credentials in one place

Apps don't log in themselves: Atlas holds the credentials and hands them to the devices that need them.

- **Stored** encrypted with age to your key, in data-atlas under `secrets/<connection>.age`; the registry only says a credential exists and where it was handed. Atlas finds the age key at `ATLAS_AGE_IDENTITY`, else where Dot keeps it (`secretsKey` in Dot's config); without it the Connections view says credentials are off. Needs the `age` and `age-keygen` tools on the PATH.
- **Getting one in** (Connections → Credential): an API key is pasted or taken from the brain's `Core/Secrets.md.age` by name (e.g. `api_claude_music_ai`); Google is taken over from Dot's sign-in on this machine, or signed in fresh in the browser (the Google client needs `http://127.0.0.1:4700/api/conn/google/callback` as a redirect URI).
- **Handed over** (Connections → Devices, and automatically when Atlas installs an app that needs it): written to `~/.config/atlas/connections/<connection>.json` on the device, readable only by your user, with `index.json` mapping each capability to the connections there. Over SSH, or directly on this machine. Taking it back deletes the file; "Forget" takes it back everywhere and deletes the stored credential.
- **Used by apps** through `client/atlas-connect.mjs` (copy the file into the app): `apiKey('llm')`, `await accessToken('google')` (renews Google's token when needed), `connection(name)`. Spotify comes next.

## Contracts

Contracts are Atlas's ground truth: every app, device and connection has to match them. When one breaks, the app is what gets repaired, never the contract; only Florian changes a contract, as work on Atlas. The **Contracts** view shows them as a graph (devices | apps | connections and repo paths), each line one contract, coloured by its state; clicking a node lights everything a change to it touches.

| Kind | Where it comes from | Checked by |
| --- | --- | --- |
| Manifest | every app with a repo | `atlas.json` is in the repo, has `"atlas": 1` and the name Atlas knows the app by |
| Connection | the app's required and optional capabilities | a working connection provides it |
| Device | each install with an address | the address answers |
| Repo path | written in Atlas (Add contract), kept in data-atlas `contracts/contracts.json` | the folder or file exists in the repo; each has its intent in plain words |

The checks are deterministic, no AI: at start, every 10 minutes (a push is seen at the next sweep, since a repo is read again only when it was pushed), after a registry change, and on "Check now". When GitHub can't be reached a contract shows "not checked" rather than broken. Pure logic in `public/contracts.js`; the first contracts come from `seed/contracts.json` and go into data-atlas at the first start.

The smallest manifest an app carries:

```json
{ "atlas": 1, "name": "Hestia", "about": "Threads, inbox and the brain" }
```

## Installing apps on a device

**On the machine Atlas runs on** (the laptop, Windows included), "Install on device" needs no SSH. An app whose `atlas.json` has a `local.start` is run by Atlas itself from the project-atlas clone: it joins `run` in Atlas's `config.json`, starts, restarts when it stops, and gets every new version (see Data). An app with `local.install` (Odysseus: `npm run install-local`) is a desktop app that Atlas builds and installs. Removing it stops the app and takes it off `run`; its data stays. Hestia starts itself and Atlas already runs, so both are refused with a reason. Apps Atlas runs here are recorded as installed on this device at every start.

"Install on device" installs the app itself when three things hold: the app's repo has an `atlas.json`, the device has an SSH target (Devices → Edit, e.g. `pi`, a host alias from `~/.ssh/config`), and the device runs Linux. Atlas then runs a script there over SSH:

1. clones the repo into `~/<repo name>` (or pulls it), runs the install steps;
2. writes a systemd user service `<repo name>.service`, marked as Atlas's, and starts it;
3. waits until it answers on `127.0.0.1:<port><health>`;
4. publishes it on the tailnet with `tailscale serve` on a free HTTPS port (12443, 13443, …), and records that address.

It never touches a service it did not write (Dot, Piano and the other apps set up by hand stay as they are) and refuses a port that is in use. Removing an app Atlas installed stops and removes its service and takes it off the tailnet; its files stay. Otherwise the dialog records where the app runs, as before. Windows devices come later.

`atlas.json` (see this repo's own):

```json
{
  "name": "Atlas",
  "port": 4710,
  "health": "/api/health",
  "serve": true,
  "env": { "ATLAS_PORT": "{port}" },
  "linux": { "install": [], "start": "node server.mjs" }
}
```

Atlas always sets `PORT` and `HOST=127.0.0.1`; `{port}` in `env` is replaced. The device needs `git`, `gh` logged in (for private repos), lingering user services and passwordless `sudo` for `tailscale serve`.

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

Port and data folder can be set with `ATLAS_PORT` and `ATLAS_DATA`, the state repo with `ATLAS_DATA_REPO`. No dependencies; Node 20 or newer, `git`, `gh`, `ssh` and `tailscale` on the PATH.

## Files

| File | What it is |
| --- | --- |
| `server.mjs` | the server: static files, `/api/state` (registry + live state), `PUT /api/registry`, `/api/plan`, `/api/install`, `/api/uninstall`, `/api/jobs/:id`, `/lib-ui/…` |
| `leases.mjs` | the repo leases: pure rules, the table in `leases.json`, the `/api/leases` routes |
| `public/repos-view.js` | the Repos view |
| `datarepo.mjs` | the registry in the data-atlas repo: clone, pull, commit, push; local file as fallback |
| `deploy-script.mjs` | pure builders for the install and removal scripts and the systemd unit |
| `atlas.json` | how Atlas installs Atlas |
| `secrets.mjs` | age encryption of credentials (the `age` tool) |
| `connections.mjs` | the broker's pure parts: credential shapes, device files, the handover script, Google's sign-in URL |
| `client/atlas-connect.mjs` | what apps copy to read their connections |
| `public/model.js` | pure logic shared by the UI and the tests: capabilities, connection state, install state |
| `public/app.js` | the four views and the dialogs |
| `public/app.css` | Atlas's layout and its meaning layer on top of the palette |
| `public/icon.svg`, `public/icon.ico` | the Atlas icon: a ring of six Moon stars on a leaning axis, two Sea poles, one Amber star at the centre |
| `seed/registry.json` | the first registry |
| `deploy/windows/` | `run.cmd` (start loop), `install.ps1`, `uninstall.ps1` |
| `test/` | `npm test` |

## The model

- Apps declare **capabilities, not providers**: Dot requires `llm` and `git`, optionally `google`; Echo requires `music`. A capability is met when any connection that provides it is up, so Claude or ChatGPT both meet `llm`.
- Apps are shown in the registry's order, **Atlas first** and outlined in amber; Atlas can't be removed from Atlas, nor from the device it runs on.
- An app is **installed onto devices**. An app whose required capability has no working connection is shown as blocked.
- Colours (meaning layer in `app.css`): amber for the one thing that matters most on a screen, sea for met and up, lilac for optional, soft red only for danger (blocked, down), moon for headings.

## App handover

Use **Set up** in Devices to pair two Atlas services. On the active app card, choose **Hand over** and select the destination. Atlas prepares the destination, checks the required connections and route, drains the source, then waits for the destination to report healthy. The stopped source remains available for recovery. **Bring here** moves the app back. For interrupted transfers, **Retry to** keeps the recorded destination and transfer ID.

Agora, Athena, Chronos, Daedalus, Dio, Hermes, Hestia, Ktesios, Lyra, Mnemo and Talos use the runner. Both devices need current app code and access to the same data repository. The [transfer contracts](transfer-contracts.mjs) define portable files per app. Encrypted snapshots use the same age identity and an independent `atlas-transfer/<app>` branch for each app. Lyra keeps its existing database publication and login checks. Set up a standalone library from Details if needed.

* Hermes moves mail and chat history. Sign-ins and WhatsApp device links stay local. Traffic inspector logs stay local across all apps.
* Ktesios moves the service only. Its files, versions and selected folder stay on each disk. Mnemo and Agora use the destination’s brain. Talos moves the dashboard while Hestia keeps its plan ledger.
* Private Daedalus, Ktesios and Talos routes require an owner login. Atlas verifies a matching personal Tailscale account on both devices or uses an explicit `DAEDALUS_OWNER_LOGIN`, `KTESIOS_OWNER_LOGIN` or `TALOS_OWNER_LOGIN` on the destination.
* For Hestia, update and restart the desktop server before its first handover. Choose **Hand over** when idle. Atlas verifies the local profile, takes over startup and moves the conversations and text artifacts. Uploads, media and worktrees stay on each device. For automatic pairs on the same personal Tailscale account, Atlas sends the Hestia Google connection separately with age encryption after handover. This also runs when older transfers reconnect. An existing grant or different OAuth client is left alone. To sign in to ChatGPT on the active host, open **Settings → Connections → ChatGPT** in Hestia and approve the device code. Each host keeps its own Codex session. An existing Hestia remote continues to use its original sync controls. Atlas itself uses the Managing Director control. Odysseus is a desktop installation on each device.

On a paired Linux destination, **Retry to** can migrate a matching user service from the original Atlas installer. Atlas checks its unit and settings before stopping anything. For a running service, automatic migration requires a service-only app and a verified process. Finish any uploads first. Atlas disables the old service, saves the unit alongside it as `app-<name>.service.atlas-retired` and checks the port before stopping the source. Custom units and overrides need manual review on the destination. For Ktesios, inspect them with `systemctl --user cat app-ktesios.service`.

When Hestia runs on an automatically paired standby Hub, the original Director still publishes brain updates. Both devices must be online and signed in to the same personal Tailscale account. The Hub submits the checked changes from its private `mnemo` clone on `main`. The [vault bridge](vault-transfer.mjs) rebuilds the exact commit chain in a temporary repository before the Director merges it. It accepts regular text notes under Core, Brain, Archive and Threads, working documents, and the opportunity log. It rejects protected paths, links, detected secrets, non-linear history, files over 2 MB, and submissions over 16 MiB. An existing Work document over 2 MB may change line endings only. Both devices verify its parent content and scan the entire document. Hestia keeps the commit if a reply is lost. The [handover test](test/handover-http.test.mjs) exercises replay with a real sparse clone when Hestia dependencies and age are installed.

Use the existing reciprocal `deviceSsh` mappings, with each host key already trusted and Node on the remote SSH path. Each mapping uses the device ID reported by Atlas. Set `handoverDevice` in the local Atlas configuration if the host requires an explicit stable ID. A remote SSH session must resolve the same Atlas data directory as the running server. The helper uses that server's loopback port.

On either paired device, **Open** and discovery keep each managed app on its normal local port. For example, Ktesios still opens at `http://127.0.0.1:4780/` on Laptop while Hub runs it. Atlas proxies HTTP requests and Hestia’s Walk WebSocket over the existing private Atlas connection. Both devices must be online. Atlas releases the listener before starting the local worker again. Local-only operations and device credentials stay restricted to their original device. Manually configured peers can use `handoverPeers.<device>.services.<app>` and an HTTPS URL or loopback tunnel with `tokenEnv` naming a pair-specific `ATLAS_HANDOVER_*` environment variable of at least 32 characters on both devices. Restart Atlas after changing device configuration.

The running-app inventory includes live runner processes after a handover even if their device has no install row. The displayed commit is the checkout at process startup. A later fast-forward can leave an unaffected app on its original startup revision. An unavailable peer does not provide revision evidence.

On an automatically paired standby, Athena, Chronos and Daedalus provide their current Echo projections through the same authenticated owner check as Hestia. The Director skips those apps' stale local copies. A missing owner response delays publication until a retry.

### Workspace repository locations

Open **Repos** in the Atlas sidebar for app code, workspace data and Echo. Each entry links to its GitHub repository when available and shows the path and revision on this computer and each reachable paired Director device. Copy paths from either device. Open folders on the computer serving the local dashboard. The Director label identifies the publisher. Standby data and Echo copies can lag. Echo is a bare Git cache. Browse its published Markdown through Mnemo.

The local dashboard reads `GET /api/repo-locations`. The optional device query accepts a paired Director ID. Each device inspects its own repositories. Folder opening requires a same-origin JSON POST to `/api/repo-locations/open` with a fixed app, data or echo ID. The caller cannot supply a path or launch a folder on another device. Active leases remain below the locations.
