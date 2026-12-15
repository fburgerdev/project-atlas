# Data: one repo, written only by Atlas

See the [agreed data layout](architecture/data-layout.md) for the migration target and verification steps.

On paired devices the Managing Director owns shared writes. Each device keeps its own `director.json` transfer journal and `director-paired` marker beside Atlas's `config.json`. The app ownership ledger travels with the data-home checkpoint at `apps/atlas/app-owners.json`. A director move verifies the exact Git revision on the receiver. App handovers use their own lifecycle. See the [director architecture](architecture/director.md).

**Abstract.** Every app's data lives in one repo, `fburgerdev/data-project-atlas`, one folder per app (`apps/<app>/`). One machine is the server (the laptop until the mini PC arrives). On it, Atlas holds the only clone and is the only thing that runs git on it. Apps write plain files into their folder. The repo gets about one commit a day instead of one every two minutes. In between, a single checkpoint commit on the branch `checkpoint` is replaced every 15 minutes, so GitHub is at most 15 minutes behind while the history doesn't grow. One app's folder can be restored on its own. Odysseus, the one app that runs on several devices, syncs with Atlas over HTTP instead. Built: the data home and the runner, for Atlas, Chronos, Hermes and Lyra (07-12-2026), the mirror that copies Hestia's data folder in (step 3, 07-12-2026), and Odysseus's sync through Atlas (step 5, 07-12-2026).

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

Atlas checks pending Echo changes every five minutes and uses the same creation timer for manual refresh. Before rendering, it reads Hestia's redacted export of saved turns. Changed content produces a published revision and wakes Athena. Athena pins both ends of a paginated diff and records its progress locally, so it can also catch up after a missed wake. See the [publisher](../apps/atlas/echo-publish.mjs) and [consumer](../apps/athena/lib/echo-client.mjs).

Athena stores the personal GTD tree in `apps/athena/trees/gtd.json`. Its import boundary, consumed Echo revision, evidence receipts and open questions travel with the nodes. Mnemo keeps project context and stable note references. Productivity events live in `apps/athena/calendar.json`. Private events live in `apps/chronos/calendar.json`. Chronos coordinates writes and publishes both lists to Google. Hestia exports redacted conversation evidence independently of Update Brain. Atlas publishes changed snapshots and serves pinned revision diffs. See the [Athena contracts](../apps/athena/README.md), [Hestia integration](../apps/hestia/docs/athena-gtd.md) and [Hermes evidence contract](../apps/hermes/docs/inbox-feed.md).

```
data-project-atlas/
  apps/
    atlas/      registry.json, contracts/, secrets/*.age
    chronos/    calendar.json, calendar-sync.json (entries.json for legacy imports)
    hermes/     items.json
    lyra/       music.db.snapshot (the live music.db and spotify.local.json are ignored)
    mnemo/      the brain, with its full history; a mirror of fburgerdev/brain for now
    hestia/     a copy of %LOCALAPPDATA%\app-ai, slimmed down (see "Hestia: a mirror")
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
  "run": ["chronos", "hermes", "lyra"], "brain": "C:/Users/Florian/AppData/Local/app-ai/brain",
  "mirror": { "hestia": "C:/Users/Florian/AppData/Local/app-ai" } }
```

Without that file, Atlas works as before. `mirror` is optional (step 3); `ATLAS_MIRROR="hestia=C:/…/app-ai"` (several joined by `;`) overrides it, and `"mirrorExclude": { "hestia": [...] }` replaces the default excludes.

## Hestia: a mirror

Hestia keeps its data where it always was, in `%LOCALAPPDATA%\app-ai`. That folder must not move: it also holds machine-local things (`repos/`, `worktrees/` whose git metadata has absolute paths, `shared/`, the `brain/` clone, `config.json` and `google-token.json` with secrets), and every thread's paths point into it. So Atlas copies it in instead (`apps/atlas/mirror.mjs`):

- Before each stage (every tick, "Save now", before a restore or merge), Atlas copies into `apps/hestia/` exactly the files Hestia's own rules let through: `git ls-files -co --exclude-standard` in the folder, i.e. its `.gitignore`, which already says what is data and what is machine-local. The `.gitignore` itself comes along.
- Only changed files are copied (size and modification time; the copy keeps the source's time), each through a temp file and a rename. Files that left the source, or are excluded, leave `apps/hestia/`, and so the tracked set: the copy of 06-12-2026 that was in the repo (with Code Kit's git mirrors) is simply replaced by the first pass.
- The source is only read. Git runs there with `--no-optional-locks`, so not even its index is touched. If the folder is missing or lists nothing, nothing is deleted from the copy, and the error shows in the Data view.
- A file over 95 MB is not copied (GitHub refuses files over 100 MB, and one would stop every push); the Data view names it.
- Measured 07-12-2026 on the laptop: 5,378 files, 854 MB; the first pass takes about 10 seconds, a pass with nothing new about 2.

**Slimmed down.** The tracked set of `%LOCALAPPDATA%\app-ai` on 07-12-2026 was 6,193 files, 864 MB. Left out, because the app rebuilds it or it is a log:

| Excluded | Size | Why |
| --- | --- | --- |
| `codekit-data/mirrors/` | 4.8 MB, 270 files | bare git mirrors of the game repos; Code Kit clones them again, and their packs change with every fetch |
| `codekit-data/runs/` | 5.8 MB, 518 files | Code Kit's checked-out builds of a repo (`client/`, `dist/`), made again from the repo |
| `codekit-data/logs/`, `*.log` | under 0.1 MB | logs |
| `startup.txt` | 0.02 MB | the start log `run.cmd` writes |

Kept, because a restore of Hestia needs it: `threads/` (848 MB on disk, 572 MB as git stores it, since identical files are kept once: conversations 15 MB, artifacts 185 MB, their versions 396 MB, uploads 253 MB), `codekit-data/shelf.json`, `state.json`, `queue/`, `cards/`, `drafts/`, `usage.jsonl`, `plan.jsonl`, `extractions/`, `project-files/`, `reports/` and the small files. The size is in the threads' own files (PDFs, videos, pictures); whether versions or uploads should leave too is Florian's decision, not made here.

**Hestia's own push is off.** With `dataRepo: ""` in Hestia's `config.json` (or `APP_AI_DATA_REPO=""`), Hestia runs no git in its data folder at all and stops pushing `app-ai-data`. It still replaces a secret value typed into a thread by its placeholder, on the same two-minute clock, so the copy Atlas takes never holds one. A handover to the Pi is refused then ("does not save the app's data to GitHub"), since the Pi would take in an old state. The switch is made in the live config by hand, together with `mirror` in Atlas's; a running Hestia reads it again on its next tick and stops pushing without a restart.

**Restoring Hestia** is done by hand: Atlas does not run Hestia and so cannot stop it, and the API refuses with that reason. Atlas → Data → Restore one app → hestia shows the versions as for any app, and for the one picked the steps: stop Hestia, `git -C <data home> archive -o hestia-restore.tar <commit> apps/hestia`, `tar -xf hestia-restore.tar --strip-components=2 -C %LOCALAPPDATA%\app-ai` (files made since stay, machine-local files are not touched), start Hestia again.

## Mnemo: the brain

`apps/mnemo/` holds the brain with its full history: the 544 commits of `brain`'s main, rewritten into that folder with git-filter-repo and merged on 07-12-2026. Florian's decisions, 07-12-2026: the brain belongs in the data repo, each app stores its data its own way, the memory app is called Mnemo for now, and `fburgerdev/brain` must never be touched.

- Since the switch-over on 07-12-2026 (14:05) this folder is the live brain: Hestia writes it through Atlas, and `brain` stopped at `b043c13`, the last commit synced in.
- `node scripts/mnemo-sync.mjs` brings the mirror up to date. It rewrites a fresh clone of `brain` the same way, so the commits already imported keep their ids, and hands the result to Atlas (`POST /api/data/merge`), which merges and pushes it as the only writer. `--into <clone>` merges into a local clone instead.
- Mnemo's history is the one place in the data repo with commit-by-commit history, since the brain's rules rely on it ("git holds every earlier version"). When Hestia moves onto it, its commits should keep coming through Atlas one per brain update rather than being folded into the day commit. That is part of that later step.
- Before a vault merge or checkpoint, Atlas fetches shared main and combines compatible remote and unpublished local edits. It takes managed Lyra data from the published owner and retains the original vault commit in main so Hestia can verify publication after a retry. Conflicting edits stay intact and Atlas reports their paths. The [data-home tests](../apps/atlas/test/datahome.test.mjs) cover a concurrent guide edit, Lyra publication and unpublished local data.

**The takeover** (Florian, 07-12-2026: every app works from `data-project-atlas/apps/mnemo`, so nobody needs `brain` any more). Prepared, and off until the switch:

- Atlas's `config.json` takes `"brain": "mnemo"` (or `ATLAS_BRAIN=mnemo`): the brain is then `<data home>/apps/mnemo`. It fills `{brain}` for Hermes (`HERMES_BRAIN`), Chronos (`CHRONOS_PROJECTS_INDEX`) and Mnemo (`MNEMO_VAULT`), and is where Connections takes a key from `Core/Secrets.md.age`. `/api/brain/areas` (Odysseus's spaces) already reads the data home. Without the setting everything reads Hestia's clone of `brain`, as before.
- The apps only read the brain. Run without Atlas they still fall back to Hestia's old clone. Mnemo finds the history in the data repo's git (the vault is a folder inside it, not a repo of its own).
- Atlas's seed contracts name `apps/mnemo/…` in `data-project-atlas`: Hestia writes Core, Threads, Work and the opportunities log there; Mnemo, Hermes, Chronos and Atlas read it. The registry lists the brain as Mnemo's data; `fburgerdev/brain` stays only as the old repo.
- `node scripts/dev.mjs --brain=mnemo` (or `--brain=<folder>`) points the dev apps at it.
- Hestia's own switch to the new vault is its own step (`apps/hestia`).

The switch-over, in this order:

1. Hestia idle: no thread working, no brain update running, nothing left to merge into `brain`.
2. A last `node scripts/mnemo-sync.mjs`, so `apps/mnemo` holds every commit of `brain`.
3. Set `"brain": "mnemo"` in Atlas's `config.json`, and Hestia's vault switch to `apps/mnemo`.
4. Restart Atlas (it restarts Hermes, Chronos and Mnemo with the new `{brain}`) and Hestia.

`fburgerdev/brain` is left untouched: nothing writes to it from then on, and Florian archives it by hand.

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

## The guard: nothing sensitive reaches the repo

Florian, 07-12-2026, after two Chrome password exports and signed documents from Hestia's uploads were pushed to GitHub for about 20 minutes: "there shall be a proper mechanism in the future so this doesnt lead to huge problems in the late game". Excluding folders by hand (the mirror's list) only works for what someone thought of, so the data home checks content as well.

- `apps/atlas/guard.mjs` runs inside the data home between `git add -A` and every commit, on every file that is new or changed since main. Checkpoints, day commits, "Save now" and restores all pass through it, for every app, every mirror and every app added later. It is the one place nothing gets around.
- It stops, by **name**: password and login exports, key and certificate files, `.env`, SSH keys. By **type**: documents and media (PDF, images, office files, CSV, archives, audio, video) in any app folder except `mnemo`, whose own rules decide what the brain keeps. By **content**, in text files up to 2 MB: private keys, age keys, Anthropic, GitHub, AWS, Slack and Google tokens, German IBANs. By **size**: over 95 MB.
- Encrypted `.age` files always pass.
- A file it stops leaves the index and goes on the clone's local `.git/info/exclude` (never pushed), so it is not tried again; it stays on disk. The rest of the commit goes on. The file is listed in the Data view with its reason and remembered in `datahome.json`.
- To save a flagged file anyway, add its path (gitignore-like) to `guardAllow` in Atlas's `config.json`.
- The guard looks at what goes in. A commit already made is not rewritten: what an earlier run committed before the guard existed stays in history.
- It is the last of three layers: the app (Hestia redacts secret values and keeps uploads in `threads/*/uploads/`), the mirror's exclude list (so they are not even copied), and the guard.

## Paired Lyra data on shared main

Version 1 keeps the runnable SQLite file at `apps/lyra/music.db` and the ownership record at `atlas/ownership/lyra.json`. The record's `owner` names the device. Its `epoch` increases on handover, its `revision` increases on every accepted publication, and `snapshot` names the Git blob of the exact SQLite capture. A release stores its `transferId` for acknowledgement replay. A bootstrap without a capture reserves ownership and leaves the previous folder available for migration. Exact restoration requires a published snapshot.

Both Atlas peers use the [publication API](../apps/atlas/app-publication.mjs) through `home.publication`. Read the record **before capturing**. Pass its owner, epoch, revision and layout version together with the closed, immutable SQLite capture to `publish`, or to `release` with the destination and transfer ID. Release publishes the final file and the next owner in one commit. A fresh private Git index starts at the latest main tree and replaces the Lyra folder with the single allowed file. The publisher checks SQLite integrity and the Lyra credential keys before writing the blob. Credentials, sidecars and obsolete files stay outside that tree. Both main and checkpoint advance in one atomic conditional push. A changed unrelated tree causes a fresh comparison. A changed ownership or snapshot revision requires a fresh capture.

`restore({app, revision, file})` retrieves that exact published revision into a new staging file. The coordinator installs it with the local worker stopped. Director snapshots overlay the authoritative Lyra folder and ownership record in a private index before publication. Director checkout updates leave the live database in place. Historical restores of migrated Lyra go through the app coordinator.

The [local publication queue](../apps/atlas/app-publication-queue.mjs) stores the pending capture and its expected revision beside the data clone in `pending-lyra-publication/`. Atlas retries it after a restart or connection failure. The data home's `status.publication` exposes the pending base revision, last observed published revision and any error. Both devices must run the updated Atlas writer before migration. An older process with unrestricted remote credentials can force-write its old checkpoint.

## Secrets beside data

An app may keep a credential beside its data in a `*.local.json` file. Git ignores these, so they stay on the server. Lyra keeps its Spotify login in `spotify.local.json`: it moved out of `music.db` on 07-12-2026, so the database can be saved.

## Restoring

The Atlas dashboard reports the last successful Git push and any current checkpoint or push error. The Hermes inspector writes each device-local exchange journal through atomic replacement. Atlas stages each journal from a single read and retries transient Git indexing failures. A failed push retains its target for the next checkpoint tick, including after restart. Each successful retry clears the error for that target.

Device pairing credentials and Lyra launch grants live in the device-local Atlas directory outside the data checkout. The Lyra data-home publication contains the portable library and its owner record. Each device provisions its own Spotify login.

- One app: Atlas → Data → Restore one app. Atlas saves what is there now, stops the app if it runs it, puts the folder back, commits that, and starts the app again. The other apps are not touched. Hestia, a mirror, is restored by hand (above).
- A new server: clone `data-project-atlas` (`checkpoint` is the newest state, `main` the last day), then start Atlas there with the same `config.json`.

## Moving over

| Step | What | State |
| --- | --- | --- |
| 1 | Data home; Atlas, Chronos, Hermes and Lyra on it; their old services on the Pi stopped | built 07-12-2026 |
| 2 | Atlas runs and deploys the apps from project-atlas | built 07-12-2026 |
| 3 | Hestia's data moves in (slimmed down), Hestia only on the laptop, handover off | mirror built 07-12-2026; the switch in the live configs is next |
| 4 | Repo service in Atlas: leases, worktrees, merge queue | |
| 5 | Odysseus sync through Atlas | built 07-12-2026 |
| 6 | The brain moves to `apps/mnemo`: every app reads it there, Hestia writes it there, `brain` is archived | switched 07-12-2026: both live configs on, `brain` untouched since `b043c13`; archiving `brain` and the vault's own texts are next |

The old data repos keep their history and are never imported.
