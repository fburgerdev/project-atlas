# Data: one repo, synced by Atlas

**Abstract.** Every app's data lives in one repo, `fburgerdev/data-atlas`, one folder per app (`apps/<app>/`). The server is the only machine that runs git on it, so git never sees a conflict. Most apps run on the server alone. A client app that runs on several devices, like the browser, keeps a local copy on each device and syncs with the server over Tailscale; the server writes what it receives into the repo. Atlas commits everything in one batch every few minutes and pushes. Restoring is per app folder. Nothing here is built yet: this is the concept for review.

Florian's decisions, 06-12-2026: one data repo, Atlas does the pushing, a subfolder per app, a devices list in Atlas, most apps run alone on the server, and the browser runs on several devices (laptop, later phone) and so needs a sync.

## Two kinds of apps

| Kind | Apps | Data |
| --- | --- | --- |
| Server app, one instance | Hestia, Atlas, Hermes, Chronos, Lyra | A folder in `data-atlas`, written by the server. Devices reach the app in a browser over Tailscale. |
| Client app, one instance per device | Odysseus (laptop; a phone browser would be its own app) | A local copy on each device, synced with the server. |

Atlas's registry already lists the devices (laptop, server, phone). Each app's manifest says which kind it is and where it runs.

## Layout

```
data-atlas/
  apps/
    atlas/       registry, contracts, secrets/*.age (what data-atlas holds today)
    hestia/      threads, queue, settings (today app-ai-data)
    lyra/
    hermes/      what it extracted from mails (today only on the device)
    chronos/     entries (no data repo today)
    odysseus/    shared data: spaces, bookmarks, logins encrypted (after the sync exists)
  devices/
    <device>/odysseus/   what belongs to one device only: open tabs, window layout
  .gitignore     caches, logs, anything an app can rebuild
```

`data-atlas` is reused rather than a new repo: it is already Atlas's data repo, and Atlas's own files move into `apps/atlas/`.

## How server apps work

1. **Atlas holds the one clone** of `data-atlas` on the server and gives each app its folder at start (`APP_DATA=<clone>/apps/<app>`).
2. **Apps write plain files** into their folder and never run git. Each write goes to a temporary file first and is then renamed into place, so a commit never catches half a file.
3. **Atlas commits every few minutes** if anything changed: one commit, named after the apps that changed (`hestia, lyra`), then one push.
4. **Pull only at start.** Only the server writes, so nothing else changes the repo in between.
5. **If a push is refused**, Atlas stops syncing and shows it in its view. It never merges by itself.

## How a client app syncs (Odysseus)

- Each device keeps its data locally, so the browser starts fast and works offline.
- Each device syncs with the server over Tailscale through a small HTTP endpoint in Atlas, not through git. A phone can't run git and `gh`. Changes made offline are sent when the device is back.
- The server writes what it receives into `apps/odysseus/` and commits it with everything else, so it stays the only git writer.
- **Shared data** (spaces, bookmarks, logins) is one file per item. Two devices editing different items never clash. If both edit the same item, the newer edit wins and the older version stays in git.
- **Device-local data** (open tabs, window layout) lives under `devices/<device>/odysseus/` and is never merged.
- A phone can't run the Electron Odysseus. A phone browser is a later project of its own; only this principle is fixed now.

## Restoring

- One app: Atlas stops the app, takes its folder back to a chosen commit (`git checkout <commit> -- apps/<app>`), commits that as a new commit, and starts the app again. The other apps are not touched.
- Everything: the same for all folders. A new server starts by cloning `data-atlas` through Atlas's bootstrapper.

## Secrets and size

- Logins and credentials stay encrypted with age, as today; the key is on the server, never in the repo.
- Hestia writes the most. Caches and anything rebuildable stay out through `.gitignore`. If the repo grows too big, its history can be shortened once; the last state is what matters.

## What changes in the apps

| App | Today | After |
| --- | --- | --- |
| Atlas | `datarepo.mjs` syncs `data-atlas` for its own files | syncs the whole repo for all apps, hands out folders, offers restore, serves the sync endpoint |
| Hestia | pushes `app-ai-data` every 2 minutes; handover with the Pi | writes into its folder, `dataRepo` empty; no handover |
| Odysseus | pushes `app-browser-data` every 5 minutes | keeps this until the sync exists, then syncs with the server |
| Lyra | (to check) | writes into its folder |
| Hermes, Chronos | data on the device only | write into their folders |

## Moving over

One app at a time, Atlas first: stop the app, copy its current data into `apps/<app>/`, start it on the new folder, check it, then archive the old data repo on GitHub. The history of the old data repos is not imported; the archived repos keep it. Odysseus moves last, once the sync endpoint works.

## Left out on purpose

A writer per app, handovers between devices for server apps, sparse checkout and merging conflicts by Atlas. They come back only if a server app has to run on a second device again.
