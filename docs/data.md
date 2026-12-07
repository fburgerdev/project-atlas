# Data: one repo, written only by Atlas

**Abstract.** Every app's data lives in one repo, `fburgerdev/data-project-atlas`, one folder per app (`apps/<app>/`). One machine is the server (the laptop until the mini PC arrives). On it, Atlas holds the only clone and is the only thing that runs git on it. Apps write plain files into their folder. The repo gets about one commit a day instead of one every two minutes. In between, a single checkpoint commit on the branch `checkpoint` is replaced every 15 minutes, so GitHub is at most 15 minutes behind while the history doesn't grow. One app's folder can be restored on its own. Odysseus, the one app that runs on several devices, syncs with Atlas over HTTP instead. Built: the data home and the runner, for Atlas, Chronos, Hermes and Lyra (07-12-2026); Odysseus's sync through Atlas (07-12-2026).

Florian's decisions:
- 06-12-2026: one data repo, Atlas does the pushing, a folder per app, server apps on one server, Odysseus syncing.
- 07-12-2026: `data-project-atlas` as the repo, the laptop as the server for now, a checkpoint every 15 minutes and one commit a day, Atlas's repo service for all repos.
- 07-12-2026: the old repos (`app-ai-data`, `app-browser-data`, `data-atlas` and the old app repos) are only read and are never changed or archived by Atlas. Florian archives them himself once everything works.

## Two kinds of apps

| Kind | Apps | Data |
| --- | --- | --- |
| Server app, one instance | Atlas, Chronos, Hermes, Lyra; Hestia from step 3 | `apps/<app>/` in the server's clone. Other devices reach the app over Tailscale. |
| Client app, one per device | Odysseus | A working copy on each device, synced with Atlas over HTTP (`/api/sync/<app>/…`). Atlas writes the files; the app never runs git. |

## Layout

```
data-project-atlas/
  apps/
    atlas/      registry.json, contracts/, secrets/*.age
    chronos/    entries.json
    hermes/     items.json
    lyra/       music.db.snapshot (the live music.db and spotify.local.json are ignored)
    mnemo/      the brain, with its full history; a mirror of fburgerdev/brain for now
    hestia/     (step 3)
    odysseus/   items/<kind>/<id>.json: space/<id>, settings/main, logins/main (age-encrypted)
  devices/<device>/odysseus/   session.json (open tabs, split, archive, window), history.json
  .gitignore    *.db, *.db-wal, *.log, logs/, cache/ …: what an app can rebuild
```

## Commits

| What | When | Kept |
| --- | --- | --- |
| Checkpoint | every 15 min, only if something changed | **one** commit on `checkpoint`, on top of main, replaced each time (force-push) |
| Day commit | the first tick of a new day (also the first start after midnight), and when Atlas is stopped by a shutdown or logoff | on main, named `07-12-2026: chronos, lyra` |
| Named commit | "Save now" in Atlas, before and after a restore | on main |
| Quarter hours | every checkpoint, also on the local refs `refs/atlas/today` and `refs/atlas/yesterday` | on the server only, never pushed |

- About 400 to 500 commits a year. `app-ai-data` got about 900 a day.
- If the server dies, at most 15 minutes are lost. One app can be restored to any commit on main, or to any quarter hour of the last day or two.
- SQLite files are ignored. Before each checkpoint, Atlas makes a consistent copy with `VACUUM INTO` (`music.db.snapshot`), and a restore copies it back.
- If GitHub refuses a push (someone wrote to the repo by hand), Atlas shows the error in its Data view and never merges. Checkpoints keep being made locally.
- Shutdown on Windows: Atlas commits on the logoff and shutdown signal where it gets one. Where it doesn't, the last checkpoint is on GitHub anyway, and the day commit follows at the next start.

## How it runs (`apps/atlas`)

- `datahome.mjs`: the clone, the ticks, save, restore, history.
- `runner.mjs`: starts the apps in config `run` from the project-atlas clone. It gives each one its folder (the env variable its `atlas.json` names under `local.dataEnv`), restarts crashed ones, runs `local.timers` (Lyra's 06:00 playlist, caught up if the laptop was off at 06:00), and deploys:
  - Every 5 minutes it fast-forwards the clone to main and restarts only the apps whose folder changed.
  - A change to `apps/atlas` restarts Atlas (exit code 75, `run.cmd` starts it again).
  - Hestia notices new code itself and restarts only when `apps/hestia` changed.
- The machine's role is `config.json` in Atlas's data folder (`%LOCALAPPDATA%\atlas`):

```json
{ "dataHome": "fburgerdev/data-project-atlas", "repo": "C:/Users/Florian/project-atlas",
  "run": ["chronos", "hermes", "lyra"], "brain": "C:/Users/Florian/AppData/Local/app-ai/brain" }
```

Without that file, Atlas works as before.

## Mnemo: the brain

`apps/mnemo/` holds the brain with its full history: the 544 commits of `brain`'s main, rewritten into that folder with git-filter-repo and merged on 07-12-2026. Florian's decisions, 07-12-2026: the brain belongs in the data repo, each app stores its data its own way, the memory app is called Mnemo for now, and `fburgerdev/brain` must never be touched.

- Until Hestia moves onto `apps/mnemo`, `brain` stays the live copy and this folder is a mirror.
- `node scripts/mnemo-sync.mjs` brings the mirror up to date. It rewrites a fresh clone of `brain` the same way, so the commits already imported keep their ids, and hands the result to Atlas (`POST /api/data/merge`), which merges and pushes it as the only writer. `--into <clone>` merges into a local clone instead.
- Mnemo's history is the one place in the data repo with commit-by-commit history, since the brain's rules rely on it ("git holds every earlier version"). When Hestia moves onto it, its commits should keep coming through Atlas one per brain update rather than being folded into the day commit. That is part of that later step.

## Client apps: syncing through Atlas

Florian's decisions, 07-12-2026: all app data goes to `data-project-atlas`, written only by Atlas; Odysseus, the one app on several devices (laptop now, phone later), syncs with Atlas over HTTP (Tailscale), not through git; `app-browser-data` is never written again (Florian archives it by hand).

- `apps/atlas/clientsync.mjs`, served by Atlas under `/api/sync/<app>/`, generic by app name:

| Request | What it does |
| --- | --- |
| `GET manifest` | every item's kind, id, `updatedAt`, device, and whether it is deleted |
| `GET items/<kind>/<id>` | one item |
| `PUT items/<kind>/<id>` | `{ updatedAt, device, data }`: the newer `updatedAt` wins (a tie goes to the larger device name); an older one is answered with the winner (`accepted: false`), which the client takes |
| `DELETE items/<kind>/<id>` | a tombstone (`deleted: true`), so a delete wins against an older edit and loses to a newer one |
| `PUT` / `GET devices/<device>/<file>` | this device's own file, stored as sent, never merged |

- Shared items are one file each, `apps/<app>/items/<kind>/<id>.json`; device files are `devices/<device>/<app>/<file>`. Atlas writes them as plain files and commits them in its normal checkpoints, never per request; older versions stay in git history.
- Every name (app, kind, id, device, file) is checked against a strict pattern, so nothing reaches outside those folders. Atlas listens on 127.0.0.1; the phone will reach it through `tailscale serve` later.
- Odysseus keeps its data folder as the working copy (fast start, offline), stamps each changed item with the time and its device, and syncs every 3 minutes and when it closes; what changed offline waits in its `sync.json`. Details: `apps/odysseus/docs/architecture/overview.md`, Saved data.
- The three files imported from `app-browser-data` on 06-12-2026 (`apps/odysseus/state.json`, `history.json`, `logins.age`) are taken away by Atlas once the first item lands; git keeps them.

## Secrets beside data

An app may keep a credential beside its data in a `*.local.json` file. Git ignores these, so they stay on the server. Lyra keeps its Spotify login in `spotify.local.json`: it moved out of `music.db` on 07-12-2026, so the database can be saved.

## Restoring

- One app: Atlas → Data → Restore one app. Atlas saves what is there now, stops the app if it runs it, puts the folder back, commits that, and starts the app again. The other apps are not touched.
- A new server: clone `data-project-atlas` (`checkpoint` is the newest state, `main` the last day), then start Atlas there with the same `config.json`.

## Moving over

| Step | What | State |
| --- | --- | --- |
| 1 | Data home; Atlas, Chronos, Hermes and Lyra on it; their old services on the Pi stopped | built 07-12-2026 |
| 2 | Atlas runs and deploys the apps from project-atlas | built 07-12-2026 |
| 3 | Hestia's data moves in (slimmed down), Hestia only on the laptop, handover off | next |
| 4 | Repo service in Atlas: leases, worktrees, merge queue | |
| 5 | Odysseus sync through Atlas | built 07-12-2026 |

The old data repos keep their history and are never imported.
